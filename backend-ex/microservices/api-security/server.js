/**
 * API Security Service
 * Handles secure external API access, rate limiting, and authentication
 */

import express from 'express';
import rateLimit from 'express-rate-limit';
import { createRequire as createRequireForLimiter } from 'module';
const { rateLimitUserKey } = createRequireForLimiter(import.meta.url)('../../shared/service-rate-limit.cjs');
import helmet from 'helmet';
import cors from 'cors';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { createRequire } from 'module';
import { pool } from '../shared/database.js';
import { authenticateToken, requireTenantAdmin, isGlobalAdmin } from '../shared/auth.js';
import { generateApiKey, hashApiKey, keyPrefix, API_KEY_SCOPES } from '../../shared/api-key-auth.js';
import { recordTenantAudit } from '../../shared/tenant-audit.js';
import { defaultKeyRateLimit, readKeyRateLimit, MIN_KEY_RATE_LIMIT, MAX_KEY_RATE_LIMIT } from '../../shared/key-rate-limit.js';
import { mountWebhookRoutes } from './webhooks/routes.js';
import { createErrorHandler, uuidParams } from '../../shared/validate.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const jwtConfig = require('../../shared/jwt-config.cjs');

// Third-party (OAuth / API client) tokens use a domain-separated signing key so they can never
// be replayed as first-party user session tokens. Also fails fast if JWT_SECRET is unsafe.
const OAUTH_TOKEN_SECRET = jwtConfig.getDerivedSecret('oauth-access-token');

const app = express();
const port = process.env.API_SECURITY_PORT || 3014;
app.disable('x-powered-by');
app.set('trust proxy', process.env.API_SECURITY_TRUST_PROXY ?? 'loopback');

// Security middleware
app.use(helmet());
// CORS: explicit allow-list only (never "*" with credentials). Server-to-server API clients
// send no Origin header and are unaffected.
const corsOrigins = (process.env.CORS_ORIGINS || (jwtConfig.isProductionLike() ? '' : 'http://localhost:8080,http://localhost:5173'))
  .split(',').map((o) => o.trim()).filter((o) => o && o !== '*');
app.use(cors({
  origin: (origin, cb) => cb(null, !origin || corsOrigins.includes(origin)),
  credentials: true,
}));
app.use(express.json({ limit: '1mb' }));
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'api-security-service');
app.use(metricsMiddleware);

// Rate limiting configuration
const createRateLimit = (windowMs, max, message) => rateLimit({
  // Per signed-in user, not per IP: behind the gateway every user shares one address
  keyGenerator: rateLimitUserKey,
  validate: false,
  windowMs,
  max,
  message: { error: message },
  standardHeaders: true,
  legacyHeaders: false
});

// Different rate limits for different endpoints
const standardLimit = createRateLimit(15 * 60 * 1000, 100, 'Too many requests');
const authLimit = createRateLimit(15 * 60 * 1000, 5, 'Too many authentication attempts');
const oauthTokenLimit = createRateLimit(15 * 60 * 1000, 30, 'Too many token requests');

// Apply rate limiting
app.use('/api/auth', authLimit);
app.use('/api/v2/oauth/token', oauthTokenLimit);
app.use('/api', standardLimit);

// ========================================
// API KEY MANAGEMENT
// ========================================

/** Hash an OAuth client secret for storage (secrets are 256-bit random, so SHA-256 is sufficient). */
function hashClientSecret(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest('hex');
}

function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** JSONB columns come back already parsed from pg; tolerate legacy JSON strings too. */
function asArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  }
  return [];
}

const SCOPE_RE = /^[a-z0-9][a-z0-9:_\-.]{0,63}$/;
/** Only a platform operator may mint the cross-tenant 'admin' scope. */
function validateScopes(scopes, user) {
  if (!Array.isArray(scopes) || scopes.length === 0 || scopes.length > 50) return 'scopes must be a non-empty array';
  if (!scopes.every((s) => typeof s === 'string' && SCOPE_RE.test(s))) return 'invalid scope name';
  if (scopes.includes('admin') && !isGlobalAdmin(user)) return "only a global admin can grant the 'admin' scope";
  return null;
}

/** API keys can carry exactly the scopes the gateway understands (anything else would be a key that silently does nothing). */
function validateApiKeyScopes(scopes) {
  if (!Array.isArray(scopes) || scopes.length === 0) return `scopes must be a non-empty array of: ${API_KEY_SCOPES.join(', ')}`;
  const unknown = scopes.filter((s) => !API_KEY_SCOPES.includes(s));
  return unknown.length ? `unknown scope(s): ${unknown.join(', ')}. Allowed: ${API_KEY_SCOPES.join(', ')}` : null;
}

function validateRedirectUris(uris) {
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 20) return 'redirect_uris must be a non-empty array';
  for (const u of uris) {
    let parsed;
    try { parsed = new URL(u); } catch { return 'invalid redirect_uri'; }
    const localhost = ['localhost', '127.0.0.1'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && localhost)) return 'redirect_uris must use https';
    if (parsed.hash) return 'redirect_uris must not contain fragments';
  }
  return null;
}

/**
 * Create new API key (tenant admins only; the key is bound to the caller's verified tenant)
 */
app.post('/api/v2/api-keys', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    const { name, description, scopes, expires_at, ip_whitelist, acts_as_user_id: actsAsUserId, rate_limit_per_minute: rateLimitInput } = req.body;
    const tenantId = req.tenantId;

    if (typeof name !== 'string' || !name.trim() || name.length > 255) {
      return res.status(400).json({ error: 'name is required' });
    }
    if (description !== undefined && description !== null && (typeof description !== 'string' || description.length > 1000)) {
      return res.status(400).json({ error: 'description must be text of up to 1000 characters' });
    }
    const scopeError = validateApiKeyScopes(scopes);
    if (scopeError) return res.status(400).json({ error: scopeError });
    if (expires_at && (Number.isNaN(Date.parse(expires_at)) || Date.parse(expires_at) <= Date.now())) {
      return res.status(400).json({ error: 'expires_at must be a date in the future' });
    }
    const whitelist = ip_whitelist === undefined ? [] : ip_whitelist;
    if (!Array.isArray(whitelist) || !whitelist.every((ip) => typeof ip === 'string' && ip.length <= 64)) {
      return res.status(400).json({ error: 'ip_whitelist must be an array of IP strings' });
    }

    const rate = readKeyRateLimit(rateLimitInput);
    if (rate.error) return res.status(400).json({ error: rate.error });

    // Optional: make the key act as a specific member of THIS tenant (e.g. a customer, so the key only sees that
    // customer's tickets). Without it the key acts as the admin creating it.
    let actsAs = null;
    if (actsAsUserId !== undefined && actsAsUserId !== null && actsAsUserId !== '') {
      if (typeof actsAsUserId !== 'string' || !UUID_RE.test(actsAsUserId)) {
        return res.status(400).json({ error: 'acts_as_user_id must be a user id' });
      }
      const member = await pool.query(
        `SELECT u.id, u.name, u.email, tm.role::text AS role
           FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id AND tm.tenant_id = $2
          WHERE u.id = $1 AND COALESCE(u.is_active, true) AND COALESCE(tm.is_active, true)`,
        [actsAsUserId, tenantId]
      );
      if (member.rows.length === 0) {
        return res.status(400).json({ error: 'acts_as_user_id must be an active member of this organization' });
      }
      actsAs = member.rows[0];
    }

    // Generate API key
    const apiKey = generateApiKey();
    const hashedKey = hashApiKey(apiKey);
    
    // Store in database
    const result = await pool.query(`
      INSERT INTO api_keys (
        id, name, description, key_hash, key_prefix, scopes, expires_at,
        ip_whitelist, created_at, is_active, tenant_id, created_by, acts_as_user_id, rate_limit_per_minute
      ) VALUES (
        gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP, true, $8, $9, $10, $11
      ) RETURNING id, name, description, key_prefix, scopes, expires_at, ip_whitelist, created_at, acts_as_user_id, rate_limit_per_minute
    `, [name.trim(), description, hashedKey, keyPrefix(apiKey), JSON.stringify(scopes), expires_at || null, JSON.stringify(whitelist), tenantId, req.user.userId || req.user.id, actsAs ? actsAs.id : null, rate.value ?? null]);
    
    await recordTenantAudit(pool, { tenantId, user: { id: req.user.userId || req.user.id, email: req.user.email }, action: 'api_key_created', entityType: 'api_key', details: { keyId: result.rows[0].id, name: result.rows[0].name, scopes, rateLimitPerMinute: rate.value ?? null, actsAs: Boolean(actsAs) }, ip: req.ip });
    const keyRecord = { ...result.rows[0], effective_rate_limit: result.rows[0].rate_limit_per_minute ?? defaultKeyRateLimit(), acts_as_name: actsAs?.name ?? null, acts_as_email: actsAs?.email ?? null, acts_as_role: actsAs?.role ?? null };
    
    // Return the plain API key (only time it's visible)
    res.json({
      ...keyRecord,
      api_key: apiKey, // Only returned once
      message: 'API key created successfully. Store this key securely - it will not be shown again.'
    });
    
  } catch (error) {
    console.error('Error creating API key:', error);
    res.status(500).json({ error: 'Failed to create API key' });
  }
});

/**
 * List API keys (only the caller's tenant)
 */
app.get('/api/v2/api-keys', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT k.id, k.name, k.description, k.key_prefix, k.scopes, k.ip_whitelist, k.expires_at, k.created_at,
             k.last_used_at, k.usage_count, k.is_active, k.revoked_at, k.acts_as_user_id, k.rate_limit_per_minute,
             au.name AS acts_as_name, au.email AS acts_as_email, atm.role::text AS acts_as_role
      FROM api_keys k
      LEFT JOIN users au ON au.id = k.acts_as_user_id
      LEFT JOIN tenant_memberships atm ON atm.user_id = k.acts_as_user_id AND atm.tenant_id = k.tenant_id
      WHERE k.tenant_id = $1
      ORDER BY (k.revoked_at IS NULL) DESC, k.created_at DESC
      LIMIT 200
    `, [req.tenantId]);
    
    res.json({
      data: result.rows.map((row) => ({ ...row, effective_rate_limit: row.rate_limit_per_minute ?? defaultKeyRateLimit() })),
      rate_limit: { default_per_minute: defaultKeyRateLimit(), min: MIN_KEY_RATE_LIMIT, max: MAX_KEY_RATE_LIMIT },
    });
  } catch (error) {
    console.error('Error listing API keys:', error);
    res.status(500).json({ error: 'Failed to list API keys' });
  }
});

/**
 * Change a key's requests-per-minute limit (null or an empty value = the default). Takes effect on the next request.
 */
app.patch('/api/v2/api-keys/:keyId', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    const rate = readKeyRateLimit(req.body?.rate_limit_per_minute);
    if (rate.error) return res.status(400).json({ error: rate.error });
    if (rate.value === undefined) return res.status(400).json({ error: 'rate_limit_per_minute is required (a number, or null for the default)' });
    const updated = await pool.query(
      `UPDATE api_keys SET rate_limit_per_minute = $3
        WHERE id = $1 AND tenant_id = $2 AND revoked_at IS NULL
        RETURNING id, name, rate_limit_per_minute`,
      [req.params.keyId, req.tenantId, rate.value]
    );
    if (updated.rows.length === 0) return res.status(404).json({ error: 'API key not found' });
    const row = updated.rows[0];
    await recordTenantAudit(pool, { tenantId: req.tenantId, user: { id: req.user.userId || req.user.id, email: req.user.email }, action: 'api_key_rate_limit_changed', entityType: 'api_key', details: { keyId: row.id, name: row.name, rateLimitPerMinute: row.rate_limit_per_minute }, ip: req.ip });
    res.json({ ...row, effective_rate_limit: row.rate_limit_per_minute ?? defaultKeyRateLimit(), message: 'Rate limit saved.' });
  } catch (error) {
    console.error('Error updating API key:', error);
    res.status(500).json({ error: 'Failed to update API key' });
  }
});

/**
 * Revoke API key
 */
app.delete('/api/v2/api-keys/:keyId', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    const { keyId } = req.params;
    
    const revoked = await pool.query(`
      UPDATE api_keys 
      SET is_active = false, revoked_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND tenant_id = $2
      RETURNING id
    `, [keyId, req.tenantId]);

    if (revoked.rows.length === 0) {
      return res.status(404).json({ error: 'API key not found' });
    }
    
    res.json({ message: 'API key revoked successfully' });
  } catch (error) {
    console.error('Error revoking API key:', error);
    res.status(500).json({ error: 'Failed to revoke API key' });
  }
});

// ========================================
// OAUTH 2.0 IMPLEMENTATION
// ========================================

/**
 * Register OAuth application
 */
app.post('/api/v2/oauth/applications', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    const { name, description, redirect_uris, scopes } = req.body;

    if (typeof name !== 'string' || !name.trim() || name.length > 255) {
      return res.status(400).json({ error: 'name is required' });
    }
    if (description !== undefined && description !== null && (typeof description !== 'string' || description.length > 1000)) {
      return res.status(400).json({ error: 'description must be text of up to 1000 characters' });
    }
    const uriError = validateRedirectUris(redirect_uris);
    if (uriError) return res.status(400).json({ error: uriError });
    const scopeError = validateScopes(scopes, req.user);
    if (scopeError) return res.status(400).json({ error: scopeError });
    
    const clientId = 'app_' + crypto.randomBytes(16).toString('hex');
    const clientSecret = 'secret_' + crypto.randomBytes(32).toString('hex');
    
    // Only a hash of the client secret is stored; the plaintext is shown once.
    const result = await pool.query(`
      INSERT INTO oauth_applications (
        id, client_id, client_secret, name, description, 
        redirect_uris, scopes, created_at, is_active, tenant_id
      ) VALUES (
        gen_random_uuid(), $1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP, true, $7
      ) RETURNING id, client_id, name, description, redirect_uris, scopes
    `, [clientId, hashClientSecret(clientSecret), name.trim(), description, JSON.stringify(redirect_uris), JSON.stringify(scopes), req.tenantId]);
    
    res.json({
      ...result.rows[0],
      client_secret: clientSecret // Only returned once
    });
    
  } catch (error) {
    console.error('Error creating OAuth application:', error);
    res.status(500).json({ error: 'Failed to create OAuth application' });
  }
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * List the tenant's OAuth applications (never the client secret: only a hash is stored).
 */
app.get('/api/v2/oauth/applications', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT a.id, a.client_id, a.name, a.description, a.redirect_uris, a.scopes, a.is_active, a.created_at, a.updated_at,
             (SELECT MAX(t.created_at) FROM oauth_refresh_tokens t WHERE t.client_id = a.client_id) AS last_token_issued_at,
             (SELECT COUNT(*) FROM oauth_refresh_tokens t
               WHERE t.client_id = a.client_id AND t.revoked_at IS NULL AND t.expires_at > CURRENT_TIMESTAMP)::int AS active_tokens
        FROM oauth_applications a
       WHERE a.tenant_id = $1
       ORDER BY a.created_at DESC
       LIMIT 200
    `, [req.tenantId]);
    res.json({ data: result.rows.map((r) => ({ ...r, redirect_uris: asArray(r.redirect_uris), scopes: asArray(r.scopes) })) });
  } catch (error) {
    console.error('Error listing OAuth applications:', error);
    res.status(500).json({ error: 'Failed to list OAuth applications' });
  }
});

/**
 * Update an OAuth application: name, description, redirect URIs, scopes or enable / disable it.
 */
app.put('/api/v2/oauth/applications/:id', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'OAuth application not found' });
    const { name, description, redirect_uris: redirectUris, scopes, is_active: isActive } = req.body || {};
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 255)) return res.status(400).json({ error: 'name is required' });
    if (redirectUris !== undefined) {
      const uriError = validateRedirectUris(redirectUris);
      if (uriError) return res.status(400).json({ error: uriError });
    }
    if (scopes !== undefined) {
      const scopeError = validateScopes(scopes, req.user);
      if (scopeError) return res.status(400).json({ error: scopeError });
    }
    if (isActive !== undefined && typeof isActive !== 'boolean') return res.status(400).json({ error: 'is_active must be true or false' });

    const result = await pool.query(`
      UPDATE oauth_applications SET
        name = COALESCE($3, name),
        description = COALESCE($4, description),
        redirect_uris = COALESCE($5::jsonb, redirect_uris),
        scopes = COALESCE($6::jsonb, scopes),
        is_active = COALESCE($7, is_active),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND tenant_id = $2
      RETURNING id, client_id, name, description, redirect_uris, scopes, is_active, created_at, updated_at
    `, [req.params.id, req.tenantId, name === undefined ? null : name.trim(), description === undefined ? null : description,
        redirectUris === undefined ? null : JSON.stringify(redirectUris), scopes === undefined ? null : JSON.stringify(scopes),
        isActive === undefined ? null : isActive]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'OAuth application not found' });
    // Disabling an application also ends the sessions it already holds
    if (isActive === false) {
      await pool.query('UPDATE oauth_refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE client_id = $1 AND revoked_at IS NULL', [result.rows[0].client_id]);
    }
    res.json({ ...result.rows[0], redirect_uris: asArray(result.rows[0].redirect_uris), scopes: asArray(result.rows[0].scopes) });
  } catch (error) {
    console.error('Error updating OAuth application:', error);
    res.status(500).json({ error: 'Failed to update OAuth application' });
  }
});

/**
 * New client secret (the old one stops working at once). Returned once.
 */
app.post('/api/v2/oauth/applications/:id/rotate-secret', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'OAuth application not found' });
    const clientSecret = 'secret_' + crypto.randomBytes(32).toString('hex');
    const result = await pool.query(
      `UPDATE oauth_applications SET client_secret = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND tenant_id = $2 RETURNING id, client_id`,
      [req.params.id, req.tenantId, hashClientSecret(clientSecret)]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'OAuth application not found' });
    res.json({ ...result.rows[0], client_secret: clientSecret });
  } catch (error) {
    console.error('Error rotating OAuth client secret:', error);
    res.status(500).json({ error: 'Failed to rotate the client secret' });
  }
});

/**
 * Delete an OAuth application together with its authorization codes and tokens.
 */
app.delete('/api/v2/oauth/applications/:id', authenticateToken, requireTenantAdmin, async (req, res) => {
  const client = await pool.connect();
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'OAuth application not found' });
    await client.query('BEGIN');
    const found = await client.query('SELECT client_id FROM oauth_applications WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [req.params.id, req.tenantId]);
    if (found.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'OAuth application not found' });
    }
    const clientId = found.rows[0].client_id;
    await client.query('DELETE FROM oauth_authorization_codes WHERE client_id = $1', [clientId]);
    await client.query('DELETE FROM oauth_refresh_tokens WHERE client_id = $1', [clientId]);
    await client.query('DELETE FROM oauth_applications WHERE id = $1', [req.params.id]);
    await client.query('COMMIT');
    res.json({ message: 'OAuth application deleted' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error deleting OAuth application:', error);
    res.status(500).json({ error: 'Failed to delete OAuth application' });
  } finally {
    client.release();
  }
});

/**
 * OAuth authorization endpoint
 */
app.get('/oauth/authorize', async (req, res) => {
  try {
    const { client_id, redirect_uri, response_type, scope, state } = req.query;
    
    // Validate client
    const clientResult = await pool.query(`
      SELECT * FROM oauth_applications 
      WHERE client_id = $1 AND is_active = true
    `, [client_id]);
    
    if (clientResult.rows.length === 0) {
      return res.status(400).json({ error: 'Invalid client_id' });
    }
    
    const client = clientResult.rows[0];
    const redirectUris = asArray(client.redirect_uris);
    
    // Exact string match only (no prefix / wildcard matching).
    if (typeof redirect_uri !== 'string' || !redirectUris.includes(redirect_uri)) {
      return res.status(400).json({ error: 'Invalid redirect_uri' });
    }

    // A client can never obtain more than the scopes it was registered with.
    const requestedScopes = typeof scope === 'string' && scope.trim() ? scope.trim().split(/\s+/) : [];
    const registeredScopes = asArray(client.scopes);
    if (!requestedScopes.every((sc) => registeredScopes.includes(sc))) {
      return res.status(400).json({ error: 'invalid_scope' });
    }
    
    // For this example, auto-approve (in production, show consent screen)
    const authCode = crypto.randomBytes(32).toString('hex');
    
    // Store authorization code
    await pool.query(`
      INSERT INTO oauth_authorization_codes (
        code, client_id, redirect_uri, scope, expires_at, created_at
      ) VALUES (
        $1, $2, $3, $4, CURRENT_TIMESTAMP + INTERVAL '10 minutes', CURRENT_TIMESTAMP
      )
    `, [authCode, client_id, redirect_uri, scope]);
    
    // Redirect with authorization code
    const redirectUrl = new URL(redirect_uri);
    redirectUrl.searchParams.set('code', authCode);
    if (state) redirectUrl.searchParams.set('state', state);
    
    res.redirect(redirectUrl.toString());
    
  } catch (error) {
    console.error('Error in OAuth authorization:', error);
    res.status(500).json({ error: 'Authorization failed' });
  }
});

/**
 * OAuth token endpoint
 */
app.post('/api/v2/oauth/token', async (req, res) => {
  try {
    const { grant_type, code, client_id, client_secret, redirect_uri } = req.body;
    
    if (grant_type !== 'authorization_code') {
      return res.status(400).json({ error: 'Unsupported grant type' });
    }
    
    if (typeof client_id !== 'string' || typeof client_secret !== 'string') {
      return res.status(401).json({ error: 'Invalid client credentials' });
    }

    // Validate client credentials (hash compare, constant time)
    const clientResult = await pool.query(`
      SELECT * FROM oauth_applications 
      WHERE client_id = $1 AND is_active = true
    `, [client_id]);
    
    if (clientResult.rows.length === 0 || !safeEqualHex(clientResult.rows[0].client_secret, hashClientSecret(client_secret))) {
      return res.status(401).json({ error: 'Invalid client credentials' });
    }
    const oauthClient = clientResult.rows[0];
    
    // Validate authorization code
    const codeResult = await pool.query(`
      SELECT * FROM oauth_authorization_codes 
      WHERE code = $1 AND client_id = $2 AND redirect_uri = $3 
      AND expires_at > CURRENT_TIMESTAMP AND used_at IS NULL
    `, [code, client_id, redirect_uri]);
    
    if (codeResult.rows.length === 0) {
      return res.status(400).json({ error: 'Invalid or expired authorization code' });
    }
    
    const authCode = codeResult.rows[0];
    
    // Mark code as used
    await pool.query(`
      UPDATE oauth_authorization_codes 
      SET used_at = CURRENT_TIMESTAMP 
      WHERE code = $1
    `, [code]);
    
    // Generate tokens
    const accessToken = jwt.sign(
      { 
        client_id,
        tenantId: oauthClient.tenant_id,
        scope: authCode.scope,
        type: 'access_token',
        jti: crypto.randomUUID()
      },
      OAUTH_TOKEN_SECRET,
      { algorithm: jwtConfig.JWT_ALGORITHM, expiresIn: '1h' }
    );
    
    // Refresh tokens are opaque random values, stored hashed.
    const refreshToken = crypto.randomBytes(48).toString('base64url');
    await pool.query(`
      INSERT INTO oauth_refresh_tokens (
        token, client_id, scope, expires_at, created_at
      ) VALUES (
        $1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '30 days', CURRENT_TIMESTAMP
      )
    `, [hashApiKey(refreshToken), client_id, authCode.scope]);
    
    res.json({
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: 'Bearer',
      expires_in: 3600,
      scope: authCode.scope
    });
    
  } catch (error) {
    console.error('Error generating OAuth token:', error);
    res.status(500).json({ error: 'Token generation failed' });
  }
});

// ========================================
// AUTHENTICATION MIDDLEWARE
// ========================================

/**
 * Verify API key or OAuth token
 */
async function authenticateRequest(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader) {
      return res.status(401).json({ error: 'Authorization header required' });
    }
    
    if (authHeader.startsWith('ApiKey ')) {
      // API Key authentication
      const apiKey = authHeader.replace('ApiKey ', '');
      const hashedKey = hashApiKey(apiKey);
      
      const result = await pool.query(`
        SELECT * FROM api_keys 
        WHERE key_hash = $1 AND is_active = true 
        AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
      `, [hashedKey]);
      
      if (result.rows.length === 0) {
        return res.status(401).json({ error: 'Invalid or expired API key' });
      }
      
      const keyRecord = result.rows[0];
      
      // Check IP whitelist
      const allowedIPs = asArray(keyRecord.ip_whitelist);
      if (allowedIPs.length > 0) {
        const clientIP = req.ip || req.connection.remoteAddress;
        
        if (!allowedIPs.includes(clientIP)) {
          return res.status(403).json({ error: 'IP address not whitelisted' });
        }
      }
      
      // Update usage stats
      await pool.query(`
        UPDATE api_keys 
        SET usage_count = usage_count + 1, last_used_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [keyRecord.id]);
      
      req.auth = {
        type: 'api_key',
        keyId: keyRecord.id,
        tenantId: keyRecord.tenant_id,
        scopes: asArray(keyRecord.scopes)
      };
      
    } else if (authHeader.startsWith('Bearer ')) {
      // OAuth token authentication
      const token = authHeader.replace('Bearer ', '');
      
      try {
        const decoded = jwtConfig.verifyJwt(jwt, token, OAUTH_TOKEN_SECRET);
        
        if (decoded.type !== 'access_token') {
          return res.status(401).json({ error: 'Invalid token type' });
        }
        
        req.auth = {
          type: 'oauth',
          clientId: decoded.client_id,
          tenantId: decoded.tenantId,
          scopes: decoded.scope ? decoded.scope.split(' ') : []
        };
        
      } catch (jwtError) {
        return res.status(401).json({ error: 'Invalid or expired token' });
      }
      
    } else {
      return res.status(401).json({ error: 'Invalid authorization format' });
    }
    
    next();
    
  } catch (error) {
    console.error('Authentication error:', error);
    res.status(500).json({ error: 'Authentication failed' });
  }
}

/**
 * Check if request has required scope
 */
function requireScope(requiredScope) {
  return (req, res, next) => {
    const userScopes = req.auth?.scopes || [];
    
    if (!userScopes.includes(requiredScope)) {
      return res.status(403).json({ 
        error: `Insufficient permissions. Required scope: ${requiredScope}` 
      });
    }
    
    next();
  };
}

// ========================================
// WEBHOOK SECURITY
// ========================================

/**
 * Verify webhook signature
 */
function verifyWebhookSignature(payload, signature, secret) {
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  
  const provided = Buffer.from(String(signature || ''));
  const expected = Buffer.from(expectedSignature);
  // timingSafeEqual throws on length mismatch; treat that as a plain mismatch.
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

// Outbound webhook subscriptions (CRUD, delivery log, test send) live in ./webhooks/.
mountWebhookRoutes(app, { pool, authenticateToken, requireTenantAdmin });

// ========================================
// SECURITY MONITORING
// ========================================

/**
 * Log security events
 */
async function logSecurityEvent(eventType, details, req) {
  try {
    await pool.query(`
      INSERT INTO security_audit_log (
        id, event_type, details, ip_address, user_agent, 
        auth_type, auth_client_id, created_at
      ) VALUES (
        gen_random_uuid(), $1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP
      )
    `, [
      eventType,
      JSON.stringify(details),
      req.ip || req.connection.remoteAddress,
      req.headers['user-agent'],
      req.auth?.type,
      req.auth?.clientId || req.auth?.keyId
    ]);
  } catch (error) {
    console.error('Failed to log security event:', error);
  }
}

/**
 * Security metrics endpoint
 */
app.get('/api/v2/security/metrics', authenticateRequest, requireScope('admin'), async (req, res) => {
  try {
    const metrics = await pool.query(`
      SELECT 
        COUNT(*) FILTER (WHERE event_type = 'failed_auth') as failed_auth_count,
        COUNT(*) FILTER (WHERE event_type = 'rate_limit_exceeded') as rate_limit_count,
        COUNT(*) FILTER (WHERE event_type = 'invalid_scope') as invalid_scope_count,
        COUNT(DISTINCT ip_address) as unique_ips,
        MAX(created_at) as last_activity
      FROM security_audit_log 
      WHERE created_at > CURRENT_TIMESTAMP - INTERVAL '24 hours'
    `);
    
    res.json({ data: metrics.rows[0] });
  } catch (error) {
    console.error('Error getting security metrics:', error);
    res.status(500).json({ error: 'Failed to get security metrics' });
  }
});

// ========================================
// HEALTH CHECK
// ========================================

app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'api-security',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// Error handling middleware
uuidParams(app, 'id', 'keyId'); // a malformed id is a 404, not a database error
watchPool(pool);
app.use(createErrorHandler({ service: 'api-security' }));

app.listen(port, () => {
  console.log(`🔐 API Security Service running on port ${port}`);
  console.log(`🔍 Health check: http://localhost:${port}/health`);
});

export { app, authenticateRequest, requireScope, verifyWebhookSignature };