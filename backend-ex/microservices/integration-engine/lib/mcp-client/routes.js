/**
 * HTTP surface of the MCP client (gateway: /api/integrations/mcp-servers/* -> /api/v2/integrations/mcp-servers/*).
 *
 *   tenant administrators (adminOnly: requireAdmin, service callers excluded)
 *     GET    /api/v2/integrations/mcp-servers                 servers of the tenant (never any secret)
 *     POST   /api/v2/integrations/mcp-servers                 add a server
 *     PUT    /api/v2/integrations/mcp-servers/:id             edit / enable / disable
 *     DELETE /api/v2/integrations/mcp-servers/:id             remove
 *     POST   /api/v2/integrations/mcp-servers/:id/test        connect, list the tools, cache them with their schemas
 *     GET    /api/v2/integrations/mcp-servers/:id/tools       cached tools with schemas and enabled flags
 *     PUT    /api/v2/integrations/mcp-servers/:id/tools       choose which tools are enabled
 *     GET    /api/v2/integrations/mcp-servers/:id/activity    recent calls (audit trail rows of this server)
 *   staff (agents, admins) and the workflow engine (service key + tenant)
 *     GET    /api/v2/integrations/mcp-servers/tools           enabled tools of enabled servers (for forms)
 *     POST   /api/v2/integrations/mcp-servers/:id/call        run an enabled tool
 *
 * Tenant identity always comes from the verified token (or the service key's tenant header), never from the body.
 * Remote servers only: there is no way to start a local command.
 */
import express from 'express';
import { describeServer, describeTool, redactSecrets } from './redact.js';
import { createMcpStore, DuplicateServerNameError } from './store.js';
import { createMcpRuntime, McpClientError, MAX_CALL_TIMEOUT_MS } from './client.js';
import { assertMcpUrl } from './guarded-fetch.js';
import { SsrfError } from '../../../../shared/ssrf-guard.js';
import { coerceArguments, validateArguments, isPlainObject } from '../../../../shared/mcp-tool-schema.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSPORTS = ['auto', 'http', 'sse'];
const AUTH_TYPES = ['none', 'bearer', 'header'];
const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,100}$/;
const RESERVED_HEADERS = new Set([
  'host', 'content-length', 'content-type', 'accept', 'connection', 'transfer-encoding', 'upgrade', 'cookie', 'proxy-authorization',
  'mcp-session-id', 'mcp-protocol-version', 'last-event-id', 'x-service-key', 'x-tenant-id', 'x-actor-user-id'
]);
const MAX_SECRET_LENGTH = 4096;

class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.statusCode = status;
  }
}

/** Per-tenant sliding window so a runaway workflow cannot hammer an external server. */
function createCallLimiter(limitPerMinute) {
  const hits = new Map();
  return (tenantId, now = Date.now()) => {
    const recent = (hits.get(tenantId) || []).filter((t) => now - t < 60_000);
    if (recent.length >= limitPerMinute) { hits.set(tenantId, recent); return false; }
    recent.push(now);
    hits.set(tenantId, recent);
    return true;
  };
}

const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** Whatever was thrown, as an McpClientError whose message is guaranteed free of the credential (defence in depth). */
function asClientError(error, secret) {
  const message = redactSecrets(error?.message || 'The MCP server could not be used', secret);
  if (error instanceof McpClientError) return new McpClientError(message, { statusCode: error.statusCode, code: error.code });
  return new McpClientError(message);
}

/** Validate the writable fields of a server. `existing` (a row) is given for edits; absent keys keep their stored value. */
async function readServerInput(body, env, existing = null) {
  const b = isPlainObject(body) ? body : {};
  const out = {};
  if (!existing || b.name !== undefined) {
    const name = text(b.name);
    if (!name) throw new InputError('Name is required');
    if (name.length > 100) throw new InputError('Name can be at most 100 characters');
    out.name = name;
  }
  if (!existing || b.url !== undefined) {
    const url = text(b.url);
    if (!url) throw new InputError('Server URL is required');
    if (url.length > 2048) throw new InputError('Server URL is too long');
    try {
      const parsed = await assertMcpUrl(url, env);
      out.url = parsed.href;
    } catch (error) {
      if (error instanceof SsrfError) throw new InputError(`${error.message}. Private and local addresses are blocked unless the server sets MCP_CLIENT_ALLOW_PRIVATE_HOSTS=true.`);
      throw error;
    }
  }
  if (!existing || b.transport !== undefined) {
    const transport = text(b.transport) || 'auto';
    if (!TRANSPORTS.includes(transport)) throw new InputError(`Transport must be one of: ${TRANSPORTS.join(', ')}. Local command (stdio) servers are not supported.`);
    out.transport = transport;
  }
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') throw new InputError('enabled must be true or false');
    out.enabled = b.enabled;
  } else if (!existing) out.enabled = true;

  const authType = b.authType !== undefined ? text(b.authType) : existing ? existing.auth_type : 'none';
  if (!AUTH_TYPES.includes(authType)) throw new InputError(`Authentication must be one of: ${AUTH_TYPES.join(', ')}`);
  if (!existing || b.authType !== undefined) out.authType = authType;
  const secret = typeof b.secret === 'string' && b.secret.trim() !== '' ? b.secret.trim() : undefined;
  if (secret !== undefined) {
    if (secret.length > MAX_SECRET_LENGTH) throw new InputError('The token or header value is too long');
    if (/[\r\n\0]/.test(secret)) throw new InputError('The token or header value cannot contain line breaks');
  }
  if (authType === 'header') {
    const headerName = b.authHeaderName !== undefined ? text(b.authHeaderName) : existing?.auth_header_name || '';
    if (!HEADER_NAME_RE.test(headerName)) throw new InputError('Header name may only contain letters, digits and dashes');
    if (RESERVED_HEADERS.has(headerName.toLowerCase())) throw new InputError(`The header ${headerName} cannot be used for authentication`);
    out.authHeaderName = headerName;
  }
  if (authType !== 'none') {
    const hasStored = Boolean(existing?.encrypted_secret) && existing.auth_type !== 'none';
    if (secret === undefined && !hasStored) throw new InputError(authType === 'bearer' ? 'Bearer token is required' : 'Header value is required');
    if (secret !== undefined) out.secret = secret;
  }
  return out;
}

/**
 * @param {object} deps
 * @param {{query: Function}} deps.pool
 * @param {Function} deps.authenticate  JWT or service key (sets req.user = { id, tenantId, role })
 * @param {Function} deps.requireAdmin  tenant administrators (also lets the service principal through)
 * @param {Function} deps.requireStaff  agents and administrators (also the service principal)
 */
export function createMcpClientRoutes({ pool, env = process.env, authenticate, requireAdmin, requireStaff, runtime = createMcpRuntime({ env }) }) {
  const router = express.Router();
  const store = createMcpStore({ pool, env });
  const allowCall = createCallLimiter(Number.parseInt(env.MCP_CLIENT_CALLS_PER_MINUTE, 10) || 60);

  // Managing servers is for tenant administrators only; the service key (workflow engine) may call tools but not manage servers.
  const noService = (req, res, next) => (req.user?.role === 'service' ? res.status(403).json({ success: false, error: 'Tenant administrator access required' }) : next());
  const adminOnly = [authenticate, requireAdmin, noService];
  const staff = [authenticate, requireStaff];

  const actorOf = (req) => {
    if (req.user.id) return req.user.id;
    const header = String(req.header('x-actor-user-id') || '');
    return UUID_RE.test(header) ? header : null;
  };

  const fail = (res, error, fallback) => {
    if (error instanceof InputError) return res.status(error.statusCode).json({ success: false, error: error.message });
    if (error instanceof DuplicateServerNameError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof McpClientError) return res.status(error.statusCode).json({ success: false, error: error.message, code: error.code });
    if (error?.code === '42P01') return res.status(503).json({ success: false, error: 'MCP servers are not set up yet: run the database migrations (380_mcp_client_servers)' });
    if (error?.name === 'EncryptionKeyMissingError') return res.status(503).json({ success: false, status: 'not_configured', error: 'MCP servers with credentials are disabled: INTEGRATION_ENCRYPTION_KEY is not set on the server' });
    console.error(`${fallback}: ${redactSecrets(error?.message)}`);
    return res.status(500).json({ success: false, error: fallback });
  };

  const needEncryptionFor = (authType) => {
    if (authType !== 'none' && !store.canEncrypt()) throw new InputError('Servers with a token or header are disabled: INTEGRATION_ENCRYPTION_KEY is not set on the server', 503);
  };

  const loadServer = async (req) => {
    const id = req.params.id;
    const row = UUID_RE.test(id) ? await store.get(req.user.tenantId, id) : null;
    if (!row) throw new InputError('MCP server not found', 404);
    return row;
  };

  /** Decrypt the stored credential; a key change or a tampered row is a configuration problem, not a server error. */
  const readSecret = (row) => {
    try {
      return store.secretOf(row);
    } catch (error) {
      if (error?.name === 'EncryptionKeyMissingError') throw error;
      throw new InputError('The stored credential cannot be decrypted. Edit the server and enter the token or header value again.', 409);
    }
  };

  const viewOf = (row) => ({ ...describeServer(row) });

  // ---------------------------------------------------------------------------------------------- management
  router.get('/api/v2/integrations/mcp-servers', ...adminOnly, async (req, res) => {
    try {
      const rows = await store.list(req.user.tenantId);
      res.json({
        success: true,
        data: rows.map(viewOf),
        policy: { encryption: store.canEncrypt() ? 'configured' : 'not_configured', privateHostsAllowed: env.MCP_CLIENT_ALLOW_PRIVATE_HOSTS === 'true' }
      });
    } catch (error) {
      fail(res, error, 'Failed to list MCP servers');
    }
  });

  // Enabled tools of enabled servers: what the workflow designer and the ticket "Run tool" menu offer.
  router.get('/api/v2/integrations/mcp-servers/tools', ...staff, async (req, res) => {
    try {
      const rows = await store.list(req.user.tenantId);
      res.json({
        success: true,
        data: rows
          .filter((r) => r.enabled)
          .map((r) => ({ serverId: r.id, serverName: r.name, tools: (Array.isArray(r.tools) ? r.tools : []).filter((t) => t.enabled).map(describeTool) }))
          .filter((s) => s.tools.length > 0)
      });
    } catch (error) {
      fail(res, error, 'Failed to list MCP tools');
    }
  });

  router.post('/api/v2/integrations/mcp-servers', ...adminOnly, async (req, res) => {
    try {
      const input = await readServerInput(req.body, env);
      needEncryptionFor(input.authType);
      const row = await store.create(req.user.tenantId, req.user.id, input);
      res.status(201).json({ success: true, data: viewOf(row) });
    } catch (error) {
      fail(res, error, 'Failed to add the MCP server');
    }
  });

  router.put('/api/v2/integrations/mcp-servers/:id', ...adminOnly, async (req, res) => {
    try {
      const existing = await loadServer(req);
      const patch = await readServerInput(req.body, env, existing);
      needEncryptionFor(patch.authType ?? existing.auth_type);
      const row = await store.update(req.user.tenantId, req.user.id, existing, patch);
      if (!row) throw new InputError('MCP server not found', 404);
      res.json({ success: true, data: viewOf(row) });
    } catch (error) {
      fail(res, error, 'Failed to update the MCP server');
    }
  });

  router.delete('/api/v2/integrations/mcp-servers/:id', ...adminOnly, async (req, res) => {
    try {
      const existing = await loadServer(req);
      await store.remove(req.user.tenantId, existing.id);
      res.json({ success: true, data: null, message: 'MCP server removed' });
    } catch (error) {
      fail(res, error, 'Failed to remove the MCP server');
    }
  });

  router.post('/api/v2/integrations/mcp-servers/:id/test', ...adminOnly, async (req, res) => {
    const startedAt = Date.now();
    let row;
    try {
      row = await loadServer(req);
      const secret = readSecret(row);
      const base = { tenantId: req.user.tenantId, serverId: row.id, serverName: row.name, operation: 'list_tools', source: 'test', actorUserId: actorOf(req) };
      let listed;
      try {
        listed = await runtime.listTools(describeForRuntime(row), secret);
      } catch (error) {
        const err = asClientError(error, secret);
        await store.recordFailure(req.user.tenantId, row.id, err.message).catch(() => {});
        await store.logCall({ ...base, status: 'failure', errorMessage: err.message, durationMs: Date.now() - startedAt });
        throw err;
      }
      const saved = await store.saveTools(req.user.tenantId, row, listed);
      await store.logCall({ ...base, status: 'success', durationMs: Date.now() - startedAt });
      res.json({
        success: true,
        data: { server: viewOf(saved), transport: listed.transport, tools: (saved.tools || []).map(describeTool), durationMs: Date.now() - startedAt },
        message: `Connected. ${listed.tools.length} tool${listed.tools.length === 1 ? '' : 's'} found.`
      });
    } catch (error) {
      fail(res, error, 'Connection test failed');
    }
  });

  router.get('/api/v2/integrations/mcp-servers/:id/tools', ...adminOnly, async (req, res) => {
    try {
      const row = await loadServer(req);
      res.json({ success: true, data: (Array.isArray(row.tools) ? row.tools : []).map(describeTool) });
    } catch (error) {
      fail(res, error, 'Failed to load the tools');
    }
  });

  router.put('/api/v2/integrations/mcp-servers/:id/tools', ...adminOnly, async (req, res) => {
    try {
      const row = await loadServer(req);
      const names = req.body?.enabled;
      if (!Array.isArray(names) || names.some((n) => typeof n !== 'string')) throw new InputError('enabled must be a list of tool names');
      const known = new Set((row.tools || []).map((t) => t.name));
      const unknown = names.filter((n) => !known.has(n));
      if (unknown.length > 0) throw new InputError(`Unknown tool: ${unknown.slice(0, 3).join(', ')}. Test the connection to refresh the tool list.`);
      const saved = await store.setEnabledTools(req.user.tenantId, row, names);
      res.json({ success: true, data: { server: viewOf(saved), tools: (saved.tools || []).map(describeTool) } });
    } catch (error) {
      fail(res, error, 'Failed to save the enabled tools');
    }
  });

  router.get('/api/v2/integrations/mcp-servers/:id/activity', ...adminOnly, async (req, res) => {
    try {
      const row = await loadServer(req);
      const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 10, 1), 50);
      res.json({ success: true, data: await store.recentCalls(req.user.tenantId, row.id, limit) });
    } catch (error) {
      fail(res, error, 'Failed to load the activity');
    }
  });

  // ---------------------------------------------------------------------------------------------- calling a tool
  router.post('/api/v2/integrations/mcp-servers/:id/call', ...staff, async (req, res) => {
    const startedAt = Date.now();
    const tenantId = req.user.tenantId;
    const body = isPlainObject(req.body) ? req.body : {};
    const source = req.user.role === 'service' ? (body.workflowId ? 'workflow' : 'api') : body.ticketId ? 'ticket' : 'api';
    let row;
    let toolName = typeof body.tool === 'string' ? body.tool.slice(0, 200) : '';
    let args = {};
    let secret = null;
    const audit = (status, extra = {}) => store.logCall({
      tenantId, serverId: row?.id, serverName: row?.name, toolName, operation: 'call_tool', source, actorUserId: actorOf(req),
      ticketId: body.ticketId, workflowId: body.workflowId, status, durationMs: Date.now() - startedAt, argumentNames: Object.keys(args), ...extra
    });
    try {
      row = await loadServer(req);
      if (!row.enabled) throw new InputError('This MCP server is turned off', 409);
      if (!toolName) throw new InputError('tool is required');
      const tool = (Array.isArray(row.tools) ? row.tools : []).find((t) => t.name === toolName);
      if (!tool) throw new InputError(`The server has no tool "${toolName}" in its tool list. An administrator can refresh it with "Test connection".`, 404);
      if (tool.enabled !== true) throw new InputError(`The tool "${toolName}" is not enabled. An administrator can enable it in Integrations, MCP servers.`, 403);
      if (body.arguments !== undefined && !isPlainObject(body.arguments)) throw new InputError('arguments must be an object');
      args = coerceArguments(tool.inputSchema, body.arguments || {});
      const problems = validateArguments(tool.inputSchema, args);
      if (problems.length > 0) throw new InputError(`Invalid arguments: ${problems.slice(0, 5).join('; ')}`);
      if (JSON.stringify(args).length > 200_000) throw new InputError('The arguments are too large');
      if (!allowCall(tenantId)) throw new InputError('Too many MCP tool calls in the last minute, try again shortly', 429);
      secret = readSecret(row);

      let result;
      try {
        const timeoutMs = Math.min(Number.parseInt(body.timeoutMs, 10) || 0, MAX_CALL_TIMEOUT_MS) || undefined;
        result = await runtime.callTool(describeForRuntime(row), secret, toolName, args, { timeoutMs });
      } catch (error) {
        const err = asClientError(error, secret);
        await audit('failure', { errorMessage: err.message });
        await store.touchLastCall(tenantId, row.id, { tool: toolName, status: 'failure', durationMs: Date.now() - startedAt });
        throw err;
      }
      const durationMs = Date.now() - startedAt;
      const status = result.isError ? 'failure' : 'success';
      // A server could echo the credential back; make sure it never reaches the caller, the ticket or the audit trail.
      const textOut = redactSecrets(result.text, secret);
      await audit(status, { errorMessage: result.isError ? textOut : null, resultBytes: Buffer.byteLength(textOut) });
      await store.touchLastCall(tenantId, row.id, { tool: toolName, status, durationMs });
      res.json({
        success: true,
        data: { server: row.name, tool: toolName, isError: result.isError, text: textOut, structuredContent: result.structuredContent, truncated: result.truncated, durationMs, transport: result.transport }
      });
    } catch (error) {
      if (!(error instanceof McpClientError) && row) {
        await audit('failure', { errorMessage: redactSecrets(error?.message, secret) });
      }
      fail(res, error, 'The tool call failed');
    }
  });

  return router;
}

function describeForRuntime(row) {
  return { url: row.url, transport: row.transport, authType: row.auth_type, authHeaderName: row.auth_header_name };
}
