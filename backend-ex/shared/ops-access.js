/**
 * Access control for operational endpoints (/metrics, /api/circuit-breakers):
 *  - Prometheus: `Authorization: Bearer <METRICS_TOKEN>` (constant-time compare; METRICS_TOKEN must be >= 16 chars), or
 *  - a verified JWT of a global_admin.
 * Anything else is rejected, so the endpoints are never anonymously readable.
 */
import crypto from 'crypto';

export function createOpsAccessMiddleware({ jwt, jwtConfig, secret, env = process.env }) {
  return function requireOpsAccess(req, res, next) {
    const header = req.headers?.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    const presented = header.slice(7).trim();

    const metricsToken = env.METRICS_TOKEN;
    if (metricsToken && metricsToken.length >= 16) {
      const a = Buffer.from(presented);
      const b = Buffer.from(metricsToken);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return next();
    }

    try {
      const decoded = jwtConfig.verifyJwt(jwt, presented, secret);
      if (decoded.role === 'global_admin') return next();
      return res.status(403).json({ success: false, message: 'Administrator access required' });
    } catch (e) {
      return res.status(401).json({ success: false, message: 'Invalid token' });
    }
  };
}
