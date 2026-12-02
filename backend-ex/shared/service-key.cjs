'use strict';
/**
 * Service-to-service authentication for internal endpoints (`/internal/...`).
 *
 * The caller (workflow-service, ...) sends the shared secret in `X-Service-Key` and the tenant it acts for in
 * `X-Tenant-Id`. The key is compared in constant time and must be at least 32 characters. A service principal
 * never carries a user identity; the optional `X-Actor-User-Id` header is only used for attribution (audit rows).
 *
 * Internal routes are listed as `public` in service-permissions.cjs (the route guard does not authenticate them)
 * and mount `requireServiceKey` themselves. They live under `/internal/`, which the API gateway never proxies
 * (it forwards `/api/...` only), so they are reachable by other services only.
 */
const crypto = require('node:crypto');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 'ok' | 'invalid' | 'missing' | 'unconfigured' */
function checkServiceKey(req, env = process.env) {
  const expected = env.SERVICE_KEY;
  if (!expected || expected.length < 32) return 'unconfigured';
  const given = req.headers?.['x-service-key'] ?? (typeof req.header === 'function' ? req.header('x-service-key') : undefined);
  if (!given) return 'missing';
  const a = Buffer.from(String(given));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? 'ok' : 'invalid';
}

/** Express middleware: 503 when SERVICE_KEY is not configured, 401/403 for a missing/wrong key, 400 without a tenant. */
function requireServiceKey(req, res, next) {
  const verdict = checkServiceKey(req);
  if (verdict === 'unconfigured') return res.status(503).json({ success: false, error: 'Service authentication is not configured' });
  if (verdict === 'missing') return res.status(401).json({ success: false, error: 'Service key required' });
  if (verdict !== 'ok') return res.status(403).json({ success: false, error: 'Service authentication failed' });
  const tenantId = String(req.headers['x-tenant-id'] || '');
  if (!UUID_RE.test(tenantId)) return res.status(400).json({ success: false, error: 'X-Tenant-Id header (tenant uuid) is required for service calls' });
  const actor = String(req.headers['x-actor-user-id'] || '');
  req.serviceCall = { tenantId, actorUserId: UUID_RE.test(actor) ? actor : null };
  return next();
}

/** Headers a caller sends to an internal endpoint. Throws when SERVICE_KEY is not configured. */
function serviceHeaders({ tenantId, actorUserId } = {}, env = process.env) {
  if (!env.SERVICE_KEY) throw new Error('SERVICE_KEY is not configured, so this service cannot call other services');
  const headers = { 'Content-Type': 'application/json', 'X-Service-Key': env.SERVICE_KEY };
  if (tenantId) headers['X-Tenant-Id'] = String(tenantId);
  if (actorUserId) headers['X-Actor-User-Id'] = String(actorUserId);
  return headers;
}

module.exports = { checkServiceKey, requireServiceKey, serviceHeaders, UUID_RE };
