/**
 * Role-based exemption from the gateway's general rate limiter.
 *
 * The role is trusted ONLY when it comes from a token whose signature and expiry
 * were verified. (Previously the JWT payload was base64-decoded without verification, so
 * anyone could send an unsigned `{"role":"global_admin"}` token to disable throttling,
 * and any URL containing the word "dashboard" - including in the query string - was exempt.)
 */
export const RATE_LIMIT_EXEMPT_ROLES = Object.freeze(['global_admin', 'tenant_admin']);
const DASHBOARD_PATH_RE = /^\/api\/dashboards?(\/|$)/;

export function createSkipRateLimitByRole({ jwt, jwtConfig, secret }) {
  return function skipRateLimitByRole(req) {
    const authHeader = req.headers?.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return false; // anonymous traffic is never exempt (dashboards included)
    }
    try {
      const decoded = jwtConfig.verifyJwt(jwt, authHeader.slice(7).trim(), secret);
      if (RATE_LIMIT_EXEMPT_ROLES.includes(decoded.role)) return true;
      // Authenticated users loading dashboards fan out into many panel requests.
      // Match on the path only, never on the query string.
      const path = (req.originalUrl || req.url || req.path || '').split('?')[0];
      return DASHBOARD_PATH_RE.test(path);
    } catch (e) {
      return false;
    }
  };
}
