/**
 * API keys: generation, hashing and the gateway middleware that turns a key into a tenant-scoped principal.
 *
 * One system: the `api_keys` table (managed by api-security, migration 202).
 *   - A key looks like `ft_<64 hex>`. Only its SHA-256 is stored; the plaintext is shown once, at creation.
 *   - Clients send it as `X-API-Key: ft_...` or `Authorization: Bearer ft_...`.
 *   - The gateway looks the key up on every request (so revocation, expiry and the IP allow-list take effect
 *     immediately), then forwards the request with a short-lived (2 minute) signed token for a tenant-scoped
 *     principal. Downstream services keep verifying ordinary JWTs and never see the key.
 *   - Scopes: `tickets:read` (GET/HEAD on /api/tickets...) and `tickets:write` (POST/PUT/PATCH/DELETE there), and
 *     `workflows:run` (only POST /api/workflows/<id>/trigger, the "API call" workflow trigger).
 *     A key cannot reach anything outside /api/tickets and that one workflow route. The principal is a tenant `agent` (never an admin); read-only
 *     keys are limited to GET/HEAD by the gateway.
 *   - The MCP server (`/mcp`, see microservices/mcp-service) accepts the same keys and adds the scopes `kb:read`,
 *     `users:read` and `metrics:read`, which only mean something there. The gateway turns the key into the same kind
 *     of short-lived token (surface 'mcp'); the MCP server checks the scope of every tool call.
 *   - Rate limit: every key has its own requests-per-minute limit (api_keys.rate_limit_per_minute, default 600, see
 *     key-rate-limit.js). Over the limit: 429 + Retry-After; every answer carries the RateLimit-* headers.
 *   - Writes are attributed to the user who created the key (tickets.created_by must be a real user), or to
 *     `acts_as_user_id` when a tenant admin made the key for a specific member (for example a customer: the key then
 *     acts with that member's role and only sees what that member sees).
 */
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { createKeyRateLimiter, effectiveKeyLimit, rateLimitHeaders } from './key-rate-limit.js';

const roles = createRequire(import.meta.url)('./roles.cjs');

export const API_KEY_PREFIX = 'ft_';
// Scopes that exist on the REST surface (/api/tickets, workflow trigger) ...
export const REST_API_KEY_SCOPES = Object.freeze(['tickets:read', 'tickets:write', 'workflows:run']);
// ... and the ones that only the MCP server understands.
export const MCP_ONLY_SCOPES = Object.freeze(['kb:read', 'users:read', 'metrics:read']);
export const API_KEY_SCOPES = Object.freeze([...REST_API_KEY_SCOPES, ...MCP_ONLY_SCOPES]);
export const MCP_SCOPES = API_KEY_SCOPES;
const WORKFLOW_TRIGGER_PATH_RE = /^\/api\/workflows\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/trigger\/?$/i;
const API_KEY_RE = /^ft_[0-9a-f]{64}$/;
const TOKEN_TTL = '2m';

export function generateApiKey() {
  return API_KEY_PREFIX + crypto.randomBytes(32).toString('hex');
}

export function hashApiKey(apiKey) {
  return crypto.createHash('sha256').update(String(apiKey)).digest('hex');
}

/** First characters of a key, safe to display (`ft_1a2b3c4d`). */
export function keyPrefix(apiKey) {
  return String(apiKey).slice(0, API_KEY_PREFIX.length + 8);
}

/** The API key a request carries (X-API-Key or Bearer ft_...), or null. Does not validate it. */
export function extractApiKey(req) {
  const header = req.headers?.['x-api-key'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const auth = req.headers?.authorization;
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(ft_\S+)$/.exec(auth.trim());
    if (m) return m[1];
  }
  return null;
}

/** Scope a request needs, or null when API keys may not call this route at all. `path` is the full path (/api/...). */
export function requiredScope(method, path) {
  if (WORKFLOW_TRIGGER_PATH_RE.test(path)) return String(method).toUpperCase() === 'POST' ? 'workflows:run' : null;
  if (!/^\/api\/tickets(\/|$)/.test(path)) return null;
  const m = String(method).toUpperCase();
  if (m === 'GET' || m === 'HEAD') return 'tickets:read';
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) return 'tickets:write';
  return null;
}

/** Does a key with `scopes` satisfy `scope`? (write implies read.) */
export function scopeAllows(scopes, scope) {
  const list = Array.isArray(scopes) ? scopes : [];
  if (list.includes(scope)) return true;
  return scope === 'tickets:read' && list.includes('tickets:write');
}

/**
 * The member a key acts as in its tenant: `acts_as_user_id` when set, else the key's creator. Returns
 * { id, name, email, storedRole, role } or null when the person is gone, deactivated or no longer a member of the tenant.
 * `role` is what the key may use: customers (viewer) stay customers, every staff role is capped at `agent` because a
 * key never becomes an admin.
 */
export async function resolveKeyActor(pool, key) {
  const actorId = key.acts_as_user_id || key.created_by;
  if (!actorId || !key.tenant_id) return null;
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email, tm.role::text AS role
       FROM users u
       JOIN tenant_memberships tm ON tm.user_id = u.id AND tm.tenant_id = $2
      WHERE u.id = $1 AND COALESCE(u.is_active, true) AND COALESCE(tm.is_active, true)
      LIMIT 1`,
    [actorId, key.tenant_id]
  );
  const row = rows[0];
  if (!row) return null;
  const storedRole = roles.normalizeRole(row.role);
  return { id: row.id, name: row.name, email: row.email, storedRole, role: storedRole === 'viewer' ? 'viewer' : 'agent' };
}

const asArray = (v) => {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; } }
  return [];
};

/**
 * Sets the RateLimit-* headers now and again right before the response head is written: the gateway copies the upstream
 * service's headers onto the response, and a service's own limiter must not replace the key's numbers.
 */
function applyRateLimitHeaders(res, headers) {
  const set = () => { for (const [name, value] of Object.entries(headers)) res.setHeader?.(name, value); };
  set();
  if (typeof res.writeHead === 'function' && !res.__keyRateLimitHooked) {
    res.__keyRateLimitHooked = true;
    const original = res.writeHead;
    res.writeHead = function patched(...args) {
      if (!this.headersSent) set();
      return original.apply(this, args);
    };
  }
}

const normalizeIp = (ip) => String(ip || '').replace(/^::ffff:/, '');

/**
 * Express middleware for the gateway. Requests without an API key pass through untouched.
 * @param {object} o
 * @param {{query: Function}} o.pool   pg pool
 * @param {object} o.jwt               jsonwebtoken
 * @param {string} o.secret            JWT signing secret (the one downstream services verify with)
 * @param {'api'|'mcp'} [o.surface]    'api' (default): /api/tickets + the workflow trigger, scope by route.
 *                                     'mcp': the MCP endpoint; any key with at least one scope is accepted and the
 *                                     token carries the scopes, the MCP server checks them per tool. The key's member
 *                                     is always resolved so the role (customer or agent) comes from the person.
 */
export function createApiKeyMiddleware({ pool, jwt, secret, log = console, surface = 'api', rateLimiter = null, env = process.env }) {
  const limiter = rateLimiter || createKeyRateLimiter({ log });
  const reject = (res, status, code, message) => res.status(status).json({ success: false, code, message });

  return async function apiKeyAuth(req, res, next) {
    if (req.method === 'OPTIONS') return next();
    const presented = extractApiKey(req);
    if (!presented) {
      // never let a client smuggle the header through to the services
      delete req.headers['x-api-key'];
      return next();
    }
    if (!API_KEY_RE.test(presented)) return reject(res, 401, 'INVALID_API_KEY', 'Invalid API key.');

    let key;
    try {
      const { rows } = await pool.query(
        `SELECT id, tenant_id, name, scopes, ip_whitelist, created_by, acts_as_user_id, key_prefix, rate_limit_per_minute
           FROM api_keys
          WHERE key_hash = $1 AND is_active = true AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > NOW())`,
        [hashApiKey(presented)]
      );
      key = rows[0];
    } catch (error) {
      log.error?.('GATEWAY: API key lookup failed:', error.message);
      return reject(res, 503, 'API_KEY_UNAVAILABLE', 'API key authentication is temporarily unavailable.');
    }
    if (!key || !key.tenant_id) return reject(res, 401, 'INVALID_API_KEY', 'Invalid, expired or revoked API key.');

    const whitelist = asArray(key.ip_whitelist);
    if (whitelist.length > 0 && !whitelist.map(normalizeIp).includes(normalizeIp(req.ip))) {
      return reject(res, 403, 'IP_NOT_ALLOWED', 'This API key cannot be used from this network address.');
    }

    // Per-key rate limit: counted per key id (not per address), before anything else is looked up for the request.
    try {
      const decision = await limiter.hit(key.id, effectiveKeyLimit(key.rate_limit_per_minute, env));
      applyRateLimitHeaders(res, rateLimitHeaders(decision));
      if (!decision.allowed) {
        return res.status(429).json({
          success: false,
          code: 'API_KEY_RATE_LIMITED',
          message: `This API key has used all ${decision.limit} requests it may make per minute. Wait ${decision.resetSeconds} second${decision.resetSeconds === 1 ? '' : 's'} and try again.`,
          retry_after_seconds: decision.resetSeconds,
        });
      }
    } catch (error) {
      log.error?.('GATEWAY: API key rate limit check failed (request allowed):', error.message);
    }

    const scopes = asArray(key.scopes);
    if (surface === 'mcp') {
      if (!scopes.some((s) => MCP_SCOPES.includes(s))) return reject(res, 403, 'API_KEY_SCOPE', 'This API key has no scope the MCP server can use.');
    } else {
      const scope = requiredScope(req.method, req.originalUrl.split('?')[0]);
      if (!scope) return reject(res, 403, 'API_KEY_SCOPE', 'API keys can only be used with /api/tickets and POST /api/workflows/<id>/trigger.');
      if (!scopeAllows(scopes, scope)) return reject(res, 403, 'API_KEY_SCOPE', `This API key lacks the ${scope} scope.`);
    }
    if (!key.created_by && !key.acts_as_user_id) return reject(res, 403, 'API_KEY_NO_OWNER', 'This API key has no owner; create a new key.');

    // Who the key acts as. Keys made for a specific member (and everything on the MCP surface) use that member's
    // current role: customers stay customers. Plain REST keys keep acting as an agent, as they always did.
    let actor = null;
    if (surface === 'mcp' || key.acts_as_user_id) {
      try {
        actor = await resolveKeyActor(pool, key);
      } catch (error) {
        log.error?.('GATEWAY: API key owner lookup failed:', error.message);
        return reject(res, 503, 'API_KEY_UNAVAILABLE', 'API key authentication is temporarily unavailable.');
      }
      if (!actor) return reject(res, 403, 'API_KEY_OWNER_INACTIVE', 'The person this API key acts as is no longer an active member of the organization.');
    }

    pool.query('UPDATE api_keys SET last_used_at = NOW(), usage_count = COALESCE(usage_count, 0) + 1 WHERE id = $1', [key.id])
      .catch((error) => log.error?.('GATEWAY: could not record API key usage:', error.message));

    // `viewer` means "customer" downstream and only sees tickets it requested. Read-only keys are held to GET/HEAD by the
    // scope check above; a key never becomes an admin.
    const role = actor ? actor.role : 'agent';
    const userId = actor ? actor.id : key.created_by;
    const token = jwt.sign(
      {
        userId,
        id: userId,
        tenantId: key.tenant_id,
        role,
        email: actor ? actor.email : `api-key:${key.key_prefix || key.id}`,
        name: actor ? actor.name : `API key: ${key.name}`,
        authType: 'api_key',
        apiKeyId: key.id,
        apiKeyName: key.name,
        scopes,
        jti: `ak:${key.id}:${crypto.randomBytes(6).toString('hex')}`,
      },
      secret,
      { algorithm: 'HS256', expiresIn: TOKEN_TTL }
    );

    delete req.headers['x-api-key'];
    req.headers.authorization = `Bearer ${token}`;
    req.headers['x-tenant-id'] = String(key.tenant_id); // a key only ever speaks for its own tenant
    req.apiKey = { id: key.id, tenantId: key.tenant_id, scopes };
    return next();
  };
}
