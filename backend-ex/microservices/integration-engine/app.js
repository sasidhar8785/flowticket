/**
 * Integration Engine Service
 * Per-tenant third-party integrations (chat, ticketing/ITSM, source control, alerting, SIEM, automation; see lib/providers.js).
 *
 * - Credentials are stored AES-256-GCM encrypted and are never returned to clients.
 * - Tenant identity always comes from the verified JWT, never from the request body.
 * - "Test connection" performs a real vendor call; "not configured" is reported honestly.
 * - Outbound calls use timeouts, bounded retries and an SSRF guard for user-supplied URLs.
 */

import express from 'express';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pool as defaultPool } from '../shared/database.js';
import { authenticateToken, TENANT_ADMIN_ROLES } from '../shared/auth.js';
import { providers, describeProvider, summarizeCredentials, credentialsComplete, CATEGORIES, ProviderError } from './lib/providers.js';
import { buildEventMessage } from './lib/events.js';
import { sanitizeSettings, runTicketAction, actionCatalog, loadTicket } from './lib/ticket-actions.js';
import { encryptCredentials, decryptCredentials, isEncryptionConfigured, EncryptionNotConfiguredError } from './lib/credentials.js';
import { createContext } from './lib/http.js';
import { createInboundStore } from './lib/inbound/store.js';
import { createInboundProcessor } from './lib/inbound/processor.js';
import { createInboundRoutes } from './lib/inbound/routes.js';
import { createTicketClient } from './lib/inbound/ticket-client.js';
import { createDataImportRoutes } from './lib/data-import/routes.js';
import { createMcpClientRoutes } from './lib/mcp-client/routes.js';
import { createMailer } from '../../shared/mailer.js';
import { recordTenantAudit } from '../../shared/tenant-audit.js';
import { deliverSetPassword as defaultDeliverSetPassword } from '../../shared/invitations.js';
import { createErrorHandler } from '../../shared/validate.js';

const ADMIN_ROLES = new Set(TENANT_ADMIN_ROLES);
const ENV_NAME_RE = /^[a-z0-9_-]{1,50}$/;

function timingSafeStringEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function createApp({ pool = defaultPool, ctx = createContext(), env = process.env, metrics = true, ticketClient = createTicketClient({ env }), dataImport = {}, mcpRuntime } = {}) {
  const app = express();
  // Inbound receivers (/api/inbound/*) parse their own bodies: signature checks need the raw bytes and e-mail providers
  // post multipart/form-data, so the global JSON parser must stay out of their way.
  const jsonBody = express.json({ limit: '1mb' });
  // The data import router has its own, larger body limit (chunks of up to 500 records).
  app.use((req, res, next) => (req.path.startsWith('/api/inbound/') || req.path.startsWith('/api/v2/data-import') ? next() : jsonBody(req, res, next)));

  if (metrics) {
    const require = createRequire(import.meta.url);
    const { setupMetrics } = require('../../shared/simple-metrics.cjs');
    app.use(setupMetrics(app, 'integration-engine'));
  }

  // ------------------------------------------------------------------
  // Auth: user JWT, or the shared SERVICE_KEY (>= 32 chars) for service-to-service callers.
  // ------------------------------------------------------------------
  const authenticate = (req, res, next) => {
    const serviceKey = env.SERVICE_KEY;
    const presented = req.header('x-service-key');
    if (serviceKey && serviceKey.length >= 32 && presented && timingSafeStringEqual(presented, serviceKey)) {
      const tenantId = req.header('x-tenant-id') || req.body?.tenant_id;
      if (!tenantId) return res.status(400).json({ success: false, error: 'x-tenant-id header required for service calls' });
      req.user = { id: null, tenantId, role: 'service' };
      return next();
    }
    return authenticateToken(req, res, () => {
      if (!req.user.tenantId) return res.status(403).json({ success: false, error: 'Token has no tenant' });
      next();
    });
  };

  const requireAdmin = (req, res, next) => {
    if (req.user.role === 'service' || ADMIN_ROLES.has(req.user.role)) return next();
    return res.status(403).json({ success: false, error: 'Admin access required' });
  };

  // Agents may run ticket actions ("create Jira issue from this ticket") but never see or change credentials.
  const requireStaff = (req, res, next) => {
    if (req.user.role === 'service' || req.user.role === 'agent' || ADMIN_ROLES.has(req.user.role)) return next();
    return res.status(403).json({ success: false, error: 'Staff access required' });
  };
  const requireService = (req, res, next) => (req.user.role === 'service' ? next() : res.status(403).json({ success: false, error: 'Service access only' }));

  const resolveProvider = (req, res, next) => {
    const name = req.params.integrationName;
    const provider = ENV_NAME_RE.test(name) ? providers[name] : null;
    if (!provider) return res.status(404).json({ success: false, error: `Unknown integration "${String(name).slice(0, 50)}"` });
    req.provider = provider;
    next();
  };

  const requireEncryption = (req, res, next) => {
    if (isEncryptionConfigured(env)) return next();
    return res.status(503).json({
      success: false,
      status: 'not_configured',
      error: 'Integrations are disabled: INTEGRATION_ENCRYPTION_KEY is not set on the server'
    });
  };

  // ------------------------------------------------------------------
  // Data access
  // ------------------------------------------------------------------
  async function loadActive(integrationName, tenantId) {
    const result = await pool.query(
      `SELECT id, encrypted_credentials, created_at, updated_at
         FROM integration_credentials
        WHERE integration_name = $1 AND tenant_id = $2 AND is_active = true
        ORDER BY created_at DESC LIMIT 1`,
      [integrationName, tenantId]
    );
    return result.rows[0] || null;
  }

  async function logUsage({ integrationName, operation, data, status, tenantId, userId, errorMessage = null, startedAt, responseStatus }) {
    try {
      await pool.query(
        `INSERT INTO integration_usage_log
           (integration_name, operation_type, request_data, response_data, status, execution_time_ms, error_message, tenant_id, triggered_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          integrationName,
          operation,
          // Never persist message bodies or credentials; keep only the shape of the request.
          JSON.stringify({ fields: Object.keys(data || {}) }),
          responseStatus ? JSON.stringify({ status: responseStatus }) : null,
          status,
          Date.now() - startedAt,
          errorMessage,
          tenantId,
          userId
        ]
      );
    } catch (error) {
      console.error(`Failed to log integration usage: ${error.message}`);
    }
  }

  async function checkRateLimit(integrationName, tenantId) {
    try {
      const result = await pool.query('SELECT check_api_rate_limit($1, $2, $3) AS allowed', [integrationName, '*', tenantId]);
      return result.rows[0].allowed !== false;
    } catch (error) {
      if (error.code === '42883') return true; // rate-limit function not installed: do not block sends
      console.error(`Rate limit check failed: ${error.message}`);
      return false;
    }
  }

  async function loadAllSettings(tenantId) {
    try {
      const result = await pool.query('SELECT integration_name, settings FROM integration_settings WHERE tenant_id = $1', [tenantId]);
      return new Map(result.rows.map((r) => [r.integration_name, { events: [], ...r.settings }]));
    } catch (error) {
      if (error.code === '42P01') return new Map(); // migration 260 not applied yet
      throw error;
    }
  }

  async function loadSettings(integrationName, tenantId) {
    return (await loadAllSettings(tenantId)).get(integrationName) || { events: [] };
  }

  /** Run one provider operation with the tenant's stored credentials: rate limit, usage log, no secrets in the log. */
  async function executeOperation({ provider, operation, data, tenantId, userId }) {
    const startedAt = Date.now();
    const base = { integrationName: provider.id, operation: String(operation).slice(0, 100), data, tenantId, userId, startedAt };
    try {
      const handler = Object.hasOwn(provider.operations, operation) ? provider.operations[operation] : null;
      if (!handler) throw new ProviderError(`Unsupported ${provider.name} operation`);
      const row = await loadActive(provider.id, tenantId);
      if (!row) throw Object.assign(new ProviderError(`${provider.name} is not configured`, 404), { notConfigured: true });
      if (!(await checkRateLimit(provider.id, tenantId))) throw new ProviderError(`Rate limit exceeded for ${provider.name}`, 429);
      const credentials = decryptCredentials(row.encrypted_credentials, env);
      const response = await handler(ctx, credentials, data);
      await logUsage({ ...base, status: 'success', responseStatus: response.status });
      return { credentials, response };
    } catch (error) {
      await logUsage({ ...base, status: 'failure', errorMessage: error.message });
      throw error;
    }
  }

  const alreadyActioned = async (ticketId, providerId, actionName) => {
    const r = await pool.query(
      `SELECT 1 FROM ticket_activities WHERE ticket_id = $1 AND action = 'integration_action' AND details->>'provider' = $2 AND details->>'action' = $3 LIMIT 1`,
      [ticketId, providerId, actionName]
    );
    return r.rows.length > 0;
  };

  /**
   * With `keepSecrets: true` a secret the admin did not retype keeps its stored value, so non-secret fields can be edited
   * without pasting every token again. Secrets never leave the server; this only merges them for validation and storage.
   */
  async function keepStoredSecrets(provider, req, submitted) {
    if (req.body?.keepSecrets !== true) return;
    const row = await loadActive(provider.id, req.user.tenantId);
    if (!row) return;
    let stored;
    try {
      stored = decryptCredentials(row.encrypted_credentials, env);
    } catch {
      return; // undecryptable: the admin has to enter the secrets again
    }
    for (const field of provider.fields.filter((f) => f.secret)) {
      if (!submitted[field.name] && stored[field.name]) submitted[field.name] = stored[field.name];
    }
  }

  /** Required fields, then at least one of the provider's alternative credential sets. */
  function assertComplete(provider, credentials) {
    for (const field of provider.fields.filter((f) => f.required)) {
      if (!credentials[field.name]) throw new ProviderError(`${field.label} is required`);
    }
    if (!credentialsComplete(provider, credentials)) {
      const label = (name) => provider.fields.find((f) => f.name === name)?.label || name;
      const options = (provider.requiredOneOf || []).map((group) => group.map(label).join(' and '));
      throw new ProviderError(`Provide ${options.join(' or ')}`);
    }
  }

  function sendError(res, error, fallback = 'Request failed') {
    if (error instanceof ProviderError || error instanceof EncryptionNotConfiguredError) {
      return res.status(error.statusCode).json({ success: false, error: error.message });
    }
    console.error(`${fallback}: ${error.message}`);
    return res.status(500).json({ success: false, error: fallback });
  }

  // ------------------------------------------------------------------
  // MCP client: remote MCP servers of the tenant and their tools (see lib/mcp-client/routes.js). Mounted before the generic
  // /api/v2/integrations/:integrationName routes so that "mcp-servers" is never mistaken for a provider id.
  // ------------------------------------------------------------------
  app.use(createMcpClientRoutes({ pool, env, authenticate, requireAdmin, requireStaff, ...(mcpRuntime ? { runtime: mcpRuntime } : {}) }));

  // ------------------------------------------------------------------
  // Routes
  // ------------------------------------------------------------------
  app.get('/health', (req, res) => {
    res.json({
      status: 'healthy',
      service: 'integration-engine',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      encryption: isEncryptionConfigured(env) ? 'configured' : 'not_configured',
      integrations: Object.keys(providers)
    });
  });

  app.get('/api/v2/integrations/templates', authenticate, requireAdmin, (req, res) => {
    res.json({ success: true, data: Object.values(providers).map(describeProvider) });
  });

  // List every supported integration with this tenant's connection status.
  app.get('/api/v2/integrations', authenticate, requireAdmin, async (req, res) => {
    try {
      const encryptionReady = isEncryptionConfigured(env);
      const rows = await pool.query(
        `SELECT DISTINCT ON (integration_name) integration_name, encrypted_credentials, created_at, updated_at
           FROM integration_credentials
          WHERE tenant_id = $1 AND is_active = true
          ORDER BY integration_name, created_at DESC`,
        [req.user.tenantId]
      );
      const byName = new Map(rows.rows.map((r) => [r.integration_name, r]));
      const settingsByName = await loadAllSettings(req.user.tenantId);
      const data = Object.values(providers).map((provider) => {
        const row = byName.get(provider.id);
        const entry = { ...describeProvider(provider), status: 'not_configured', config: {}, secretFields: [], settings: settingsByName.get(provider.id) || { events: [] } };
        if (!encryptionReady) return { ...entry, status: 'unavailable', reason: 'INTEGRATION_ENCRYPTION_KEY is not set on the server' };
        if (!row) return entry;
        try {
          const summary = summarizeCredentials(provider, decryptCredentials(row.encrypted_credentials, env));
          return { ...entry, status: 'connected', connectedAt: row.created_at, ...summary };
        } catch {
          return { ...entry, status: 'error', reason: 'Stored credentials cannot be decrypted; reconnect this integration' };
        }
      });
      res.json({ success: true, encryption: encryptionReady ? 'configured' : 'not_configured', categories: CATEGORIES, data });
    } catch (error) {
      console.error(`Error listing integrations: ${error.message}`);
      res.status(503).json({ success: false, error: 'Integration storage is unavailable' });
    }
  });

  // Save (connect / replace) an integration for the tenant.
  const saveIntegration = async (req, res) => {
    const provider = req.provider;
    const credentials = req.body?.credentials;
    if (!credentials || typeof credentials !== 'object') {
      return res.status(400).json({ success: false, error: 'credentials object is required' });
    }
    try {
      // Only keep fields the provider declares, and let blank optional fields fall away.
      const clean = {};
      for (const field of provider.fields) {
        const value = credentials[field.name];
        if (typeof value === 'string' && value.trim() !== '') clean[field.name] = value.trim();
      }
      await keepStoredSecrets(provider, req, clean);
      assertComplete(provider, clean);
      await provider.validate(clean, ctx);

      const encrypted = encryptCredentials(clean, env);
      const client = typeof pool.connect === 'function' ? await pool.connect() : pool;
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE integration_credentials SET is_active = false, updated_at = CURRENT_TIMESTAMP
            WHERE integration_name = $1 AND tenant_id = $2 AND is_active = true`,
          [provider.id, req.user.tenantId]
        );
        const inserted = await client.query(
          `INSERT INTO integration_credentials (integration_name, credential_type, encrypted_credentials, encryption_key_id, tenant_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`,
          [provider.id, provider.authType, encrypted, 'v1', req.user.tenantId, req.user.id]
        );

        if (provider.rateLimits) {
          const updated = await client.query(
            `UPDATE external_api_rate_limits SET requests_per_minute = $3, requests_per_hour = $4
              WHERE integration_name = $1 AND tenant_id = $2 AND endpoint_pattern = '*'`,
            [provider.id, req.user.tenantId, provider.rateLimits.requestsPerMinute || null, provider.rateLimits.requestsPerHour || null]
          );
          if (updated.rowCount === 0) {
            await client.query(
              `INSERT INTO external_api_rate_limits (integration_name, endpoint_pattern, requests_per_minute, requests_per_hour, tenant_id)
               VALUES ($1, '*', $2, $3, $4)`,
              [provider.id, provider.rateLimits.requestsPerMinute || null, provider.rateLimits.requestsPerHour || null, req.user.tenantId]
            );
          }
        }
        await client.query('COMMIT');
        const summary = summarizeCredentials(provider, clean);
        res.status(201).json({
          success: true,
          id: inserted.rows[0].id,
          integration: provider.id,
          status: 'connected',
          connectedAt: inserted.rows[0].created_at,
          ...summary
        });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        if (client !== pool) client.release();
      }
    } catch (error) {
      sendError(res, error, 'Failed to save integration');
    }
  };

  app.put('/api/v2/integrations/:integrationName', authenticate, requireAdmin, resolveProvider, requireEncryption, saveIntegration);

  // Back-compat with the original create endpoint.
  app.post('/api/v2/integrations', authenticate, requireAdmin, requireEncryption, (req, res, next) => {
    req.params.integrationName = req.body?.integration_name;
    resolveProvider(req, res, () => saveIntegration(req, res, next));
  });

  // Disconnect.
  app.delete('/api/v2/integrations/:integrationName', authenticate, requireAdmin, resolveProvider, async (req, res) => {
    try {
      const result = await pool.query(
        `UPDATE integration_credentials SET is_active = false, updated_at = CURRENT_TIMESTAMP
          WHERE integration_name = $1 AND tenant_id = $2 AND is_active = true`,
        [req.provider.id, req.user.tenantId]
      );
      res.json({ success: true, status: 'not_configured', disconnected: result.rowCount > 0 });
    } catch (error) {
      sendError(res, error, 'Failed to disconnect integration');
    }
  });

  // Test connection: a real vendor call, using submitted (unsaved) credentials or the stored ones.
  app.post('/api/v2/integrations/:integrationName/test', authenticate, requireAdmin, resolveProvider, requireEncryption, async (req, res) => {
    const provider = req.provider;
    const startedAt = Date.now();
    try {
      let credentials;
      let usedStored = false;
      if (req.body?.credentials && typeof req.body.credentials === 'object') {
        credentials = {};
        for (const field of provider.fields) {
          const value = req.body.credentials[field.name];
          if (typeof value === 'string' && value.trim() !== '') credentials[field.name] = value.trim();
        }
        await keepStoredSecrets(provider, req, credentials);
        assertComplete(provider, credentials);
        await provider.validate(credentials, ctx);
      } else {
        const row = await loadActive(provider.id, req.user.tenantId);
        if (!row) return res.status(404).json({ success: false, status: 'not_configured', error: `${provider.name} is not configured` });
        credentials = decryptCredentials(row.encrypted_credentials, env);
        usedStored = true;
      }

      const outcome = await provider.test(ctx, credentials);
      if (usedStored) {
        await logUsage({ integrationName: provider.id, operation: 'test', data: {}, status: 'success', tenantId: req.user.tenantId, userId: req.user.id, startedAt });
      }
      res.json({ success: true, status: 'connected', message: outcome.message, details: outcome.details || {}, tested: usedStored ? 'stored' : 'submitted' });
    } catch (error) {
      if (error instanceof ProviderError && error.statusCode >= 500) {
        // Vendor-side failure: report it inline as a failed test rather than a server error.
        return res.json({ success: false, status: 'error', error: error.message });
      }
      if (error instanceof ProviderError) return res.status(error.statusCode).json({ success: false, status: 'error', error: error.message });
      sendError(res, error, 'Connection test failed');
    }
  });

  // Execute an operation.
  app.post('/api/v2/integrations/:integrationName/execute', authenticate, requireAdmin, resolveProvider, requireEncryption, async (req, res) => {
    const provider = req.provider;
    const { operation, data = {} } = req.body || {};
    const startedAt = Date.now();
    const base = { integrationName: provider.id, operation: String(operation).slice(0, 100), data, tenantId: req.user.tenantId, userId: req.user.id, startedAt };
    try {
      const handler = typeof operation === 'string' && Object.hasOwn(provider.operations, operation) ? provider.operations[operation] : null;
      if (!handler) throw new ProviderError(`Unsupported ${provider.name} operation. Supported: ${Object.keys(provider.operations).join(', ')}`);

      const row = await loadActive(provider.id, req.user.tenantId);
      if (!row) return res.status(404).json({ success: false, status: 'not_configured', error: `${provider.name} is not configured` });
      if (!(await checkRateLimit(provider.id, req.user.tenantId))) {
        return res.status(429).json({ success: false, error: `Rate limit exceeded for ${provider.name}` });
      }

      const credentials = decryptCredentials(row.encrypted_credentials, env);
      const response = await handler(ctx, credentials, data);
      await logUsage({ ...base, status: 'success', responseStatus: response.status });
      res.json({ success: true, data: response.data, message: `${provider.name} ${operation} executed successfully` });
    } catch (error) {
      await logUsage({ ...base, status: 'failure', errorMessage: error.message });
      sendError(res, error, 'Integration execution failed');
    }
  });

  // Usage statistics.
  app.get('/api/v2/integrations/:integrationName/stats', authenticate, requireAdmin, resolveProvider, async (req, res) => {
    try {
      const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 365);
      const stats = await pool.query(
        `SELECT COUNT(*) AS total_requests,
                COUNT(*) FILTER (WHERE status = 'success') AS successful_requests,
                COUNT(*) FILTER (WHERE status = 'failure') AS failed_requests,
                AVG(execution_time_ms) AS avg_execution_time,
                DATE_TRUNC('day', created_at) AS date
           FROM integration_usage_log
          WHERE integration_name = $1 AND tenant_id = $2
            AND created_at > CURRENT_TIMESTAMP - make_interval(days => $3)
          GROUP BY DATE_TRUNC('day', created_at)
          ORDER BY date DESC`,
        [req.provider.id, req.user.tenantId, days]
      );
      res.json({ success: true, data: stats.rows });
    } catch (error) {
      sendError(res, error, 'Failed to get integration statistics');
    }
  });

  // Non-secret settings: subscribed ticket events and provider defaults.
  app.put('/api/v2/integrations/:integrationName/settings', authenticate, requireAdmin, resolveProvider, async (req, res) => {
    try {
      const settings = sanitizeSettings(req.provider, req.body || {});
      await pool.query(
        `INSERT INTO integration_settings (tenant_id, integration_name, settings, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (tenant_id, integration_name) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [req.user.tenantId, req.provider.id, JSON.stringify(settings), req.user.id]
      );
      res.json({ success: true, settings });
    } catch (error) {
      sendError(res, error, 'Failed to save integration settings');
    }
  });

  // Recent activity (usage log) of one integration; messages never contain credentials or message bodies.
  app.get('/api/v2/integrations/:integrationName/activity', authenticate, requireAdmin, resolveProvider, async (req, res) => {
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);
      const rows = await pool.query(
        `SELECT operation_type, status, error_message, execution_time_ms, created_at
           FROM integration_usage_log WHERE integration_name = $1 AND tenant_id = $2 ORDER BY created_at DESC LIMIT $3`,
        [req.provider.id, req.user.tenantId, limit]
      );
      res.json({ success: true, data: rows.rows });
    } catch (error) {
      sendError(res, error, 'Failed to load integration activity');
    }
  });

  // Ticket actions: what an agent can do with the connected integrations from a ticket.
  app.get('/api/v2/integrations/ticket-actions', authenticate, requireStaff, async (req, res) => {
    try {
      if (!isEncryptionConfigured(env)) return res.json({ success: true, data: [] });
      const connected = await pool.query(
        `SELECT DISTINCT integration_name FROM integration_credentials WHERE tenant_id = $1 AND is_active = true`,
        [req.user.tenantId]
      );
      const settingsByName = await loadAllSettings(req.user.tenantId);
      const data = connected.rows
        .map((r) => providers[r.integration_name])
        .filter((provider) => provider && Object.keys(provider.ticketActions || {}).length > 0)
        .map((provider) => ({ id: provider.id, name: provider.name, icon: provider.icon || provider.id, actions: actionCatalog(provider, settingsByName.get(provider.id) || {}) }));
      res.json({ success: true, data });
    } catch (error) {
      sendError(res, error, 'Failed to list ticket actions');
    }
  });

  // External objects (Jira issues, incidents, pages ...) that were created from a ticket.
  app.get('/api/v2/integrations/ticket-links/:ticketId', authenticate, requireStaff, async (req, res) => {
    try {
      const ticket = await loadTicket(pool, req.user.tenantId, req.params.ticketId);
      if (!ticket) return res.status(404).json({ success: false, error: 'Ticket not found' });
      const rows = await pool.query(
        `SELECT details, created_at FROM ticket_activities WHERE ticket_id = $1 AND action = 'integration_action' ORDER BY created_at DESC LIMIT 50`,
        [ticket.id]
      );
      res.json({ success: true, data: rows.rows.filter((r) => r.details?.link).map((r) => ({ provider: r.details.provider, providerName: r.details.providerName, action: r.details.action, ...r.details.link, createdAt: r.created_at })) });
    } catch (error) {
      sendError(res, error, 'Failed to load ticket links');
    }
  });

  app.post('/api/v2/integrations/:integrationName/ticket-actions', authenticate, requireStaff, resolveProvider, requireEncryption, async (req, res) => {
    const provider = req.provider;
    try {
      const { ticketId, action, input } = req.body || {};
      if (typeof ticketId !== 'string' || typeof action !== 'string') throw new ProviderError('ticketId and action are required');
      const ticket = await loadTicket(pool, req.user.tenantId, ticketId);
      if (!ticket) return res.status(404).json({ success: false, error: 'Ticket not found' });
      const settings = await loadSettings(provider.id, req.user.tenantId);
      const result = await runTicketAction({
        pool, env, provider, actionName: action, ticket, input, settings, userId: req.user.id, tenantId: req.user.tenantId,
        exec: (operation, data) => executeOperation({ provider, operation, data, tenantId: req.user.tenantId, userId: req.user.id })
      });
      res.json({ success: true, ...result });
    } catch (error) {
      if (error?.notConfigured) return res.status(404).json({ success: false, status: 'not_configured', error: error.message });
      sendError(res, error, 'Ticket action failed');
    }
  });

  // Ticket events pushed by ticket-service (service key only; not exposed through the gateway). Fire and forget: the
  // caller gets 202 immediately, delivery to each subscribed integration happens in the background.
  async function processTicketEvent({ tenantId, event, ticketId, previousStatus, comment }) {
    if (!isEncryptionConfigured(env)) return;
    const subs = await pool.query(
      `SELECT integration_name, settings FROM integration_settings WHERE tenant_id = $1 AND settings -> 'events' ? $2`,
      [tenantId, event]
    );
    if (subs.rows.length === 0) return;
    const ticket = await loadTicket(pool, tenantId, ticketId);
    if (!ticket) return;
    const extra = { previousStatus, comment };
    const msg = buildEventMessage(event, ticket, extra, String(env.APP_URL || env.FRONTEND_URL || ''));
    if (!msg) return;
    for (const sub of subs.rows) {
      const provider = providers[sub.integration_name];
      if (!provider || !(provider.events || []).includes(event) || !(sub.settings?.events || []).includes(event)) continue;
      const settings = { events: [], ...sub.settings };
      try {
        const autoAction = Object.entries(provider.ticketActions || {}).find(([, a]) => a.isDefault);
        if (event === 'ticket.created' && settings.auto_create && autoAction && !provider.notify) {
          if (await alreadyActioned(ticket.id, provider.id, autoAction[0])) continue;
          await runTicketAction({
            pool, env, provider, actionName: autoAction[0], ticket, input: {}, settings, userId: null, tenantId,
            exec: (operation, data) => executeOperation({ provider, operation, data, tenantId, userId: null })
          });
        } else if (provider.notify) {
          const row = await loadActive(provider.id, tenantId);
          if (!row || !(await checkRateLimit(provider.id, tenantId))) continue;
          const startedAt = Date.now();
          const credentials = decryptCredentials(row.encrypted_credentials, env);
          try {
            const response = await provider.notify(ctx, credentials, msg, settings, { event, ticket, extra, tenantId });
            if (response) await logUsage({ integrationName: provider.id, operation: `event:${event}`, data: {}, status: 'success', tenantId, userId: null, startedAt, responseStatus: response.status });
          } catch (error) {
            await logUsage({ integrationName: provider.id, operation: `event:${event}`, data: {}, status: 'failure', tenantId, userId: null, startedAt, errorMessage: error.message });
          }
        }
      } catch (error) {
        console.error(`Ticket event ${event} for ${provider.id} failed: ${error.message}`);
      }
    }
  }

  app.post('/internal/events', authenticate, requireService, (req, res) => {
    const { event, ticketId, previousStatus, comment } = req.body || {};
    if (typeof ticketId !== 'string' || !/^ticket\.(created|assigned|status_changed|commented)$/.test(String(event))) {
      return res.status(400).json({ success: false, error: 'event and ticketId are required' });
    }
    res.status(202).json({ success: true, accepted: true });
    processTicketEvent({ tenantId: req.user.tenantId, event, ticketId, previousStatus: previousStatus || null, comment: comment || null }).catch((error) =>
      console.error(`Ticket event processing failed: ${error.message}`)
    );
  });

  // ------------------------------------------------------------------
  // Inbound channels: e-mail-to-ticket, inbound webhooks, Slack slash command
  // ------------------------------------------------------------------
  const inboundStore = createInboundStore({ pool, env });
  // AWS SNS asks the endpoint to open a one-time confirmation link; only ever called for a verified SNS host, through the SSRF guard.
  const confirmSubscription = (url) => ctx.userUrlRequest({ method: 'GET', url, timeout: 8000 });
  const inboundProcessor = createInboundProcessor({ store: inboundStore, ticketClient, env, confirmSubscription });
  const inboundAudit = (req, action, entityType, details) =>
    recordTenantAudit(pool, { tenantId: req.user.tenantId, user: req.user, action, entityType, details, ip: req.ip });
  const inbound = createInboundRoutes({ store: inboundStore, processor: inboundProcessor, ticketClient, env, authenticate, requireAdmin, requireEncryption, pool, audit: inboundAudit });
  app.use(inbound.publicRouter);
  app.use(inbound.adminRouter);

  // ------------------------------------------------------------------
  // Data import / export (tenant administrators): tickets, comments, users, CMDB, knowledge base, agent assignments
  // ------------------------------------------------------------------
  app.use(createDataImportRoutes({
    pool,
    authenticate,
    env,
    mailer: dataImport.mailer ?? createMailer({ env }),
    deliverSetPassword: dataImport.deliverSetPassword ?? defaultDeliverSetPassword,
    checkUsageLimit: dataImport.checkUsageLimit ?? (async (tenantId, kind) => (await import('../../shared/feature-gating.js')).checkUsageLimit(tenantId, kind))
  }));

  // Last handler: bad JSON / oversized bodies get a plain 400/413, database complaints about input 400/409, anything else a generic 500.
  app.use(createErrorHandler({ service: 'integration-engine' }));

  return app;
}
