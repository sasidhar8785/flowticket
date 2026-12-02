/**
 * Tenant IP allowlist for every authenticated API request (mounted by the API gateway).
 *
 * The client address is Express' `req.ip`, i.e. it honours the gateway's configured `trust proxy`
 * (GATEWAY_TRUST_PROXY); X-Forwarded-For is never read directly. Rules:
 *   - only requests carrying a VALID access token are judged (anonymous / invalid tokens are rejected downstream);
 *   - global_admin is exempt (platform administrators cannot be locked out by a tenant's mistake);
 *   - an empty allowlist allows everything; otherwise the caller's address must match an entry;
 *   - the policy is cached for up to 60 seconds (createPolicyStore).
 *
 * This guards the gateway. Service ports must not be reachable from outside (they are not in the shipped
 * docker-compose / Kubernetes manifests); a request that bypasses the gateway bypasses the allowlist too.
 */
import pg from 'pg';
import { createPolicyStore, isIpAllowed, normalizeIp } from './security-policy.js';

const BEARER = /^Bearer\s+([A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*)$/;

/** Small pg pool for policy lookups (same connection settings as every other service). */
export function createPolicyPool(env = process.env) {
  const config = env.DATABASE_URL
    ? { connectionString: env.DATABASE_URL }
    : {
      host: env.DB_HOST || 'localhost',
      port: env.DB_PORT || 5434,
      database: env.DB_NAME || 'flowticket',
      user: env.DB_USER || 'flowticket',
      password: env.DB_PASSWORD,
    };
  return new pg.Pool({ ...config, max: 3, idleTimeoutMillis: 30000, connectionTimeoutMillis: 3000 });
}

export function createIpAllowlistMiddleware({ jwt, jwtConfig, secret, policyStore, log = console, skipPaths = [] }) {
  return async function ipAllowlist(req, res, next) {
    if (req.method === 'OPTIONS' || skipPaths.includes(req.path)) return next();
    const match = BEARER.exec(String(req.headers.authorization || '').trim());
    if (!match) return next();

    let decoded;
    try {
      decoded = jwtConfig.verifyJwt(jwt, match[1], secret);
    } catch {
      return next(); // the downstream service answers 401
    }
    if (decoded.role === 'global_admin' || !decoded.tenantId) return next();

    try {
      const policy = await policyStore.get(decoded.tenantId);
      if (isIpAllowed(req.ip, policy.ip_whitelist)) return next();
    } catch (error) {
      log.error?.('GATEWAY: IP allowlist lookup failed:', error.message);
      return next(); // policyStore already falls back to the last known policy; never turn a lookup error into an outage
    }
    log.warn?.(`SECURITY: request from ${normalizeIp(req.ip) || 'unknown address'} blocked by the IP allowlist of tenant ${decoded.tenantId}`);
    return res.status(403).json({
      success: false,
      code: 'IP_NOT_ALLOWED',
      message: 'Access from this network address is not allowed for your organization.',
    });
  };
}

export { createPolicyStore };
