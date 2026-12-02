import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import jwtConfig from '../../shared/jwt-config.cjs';
import { isTokenRevoked } from './token-revocation.js';
import { createRequire } from 'node:module';

// tenant_isolation_violations_total: shared/business-metrics.cjs
const { businessMetrics } = createRequire(import.meta.url)('../../shared/business-metrics.cjs');

const { getJwtSecret, verifyJwt } = jwtConfig;

// Fail fast at start-up (production without a strong JWT_SECRET must not boot).
getJwtSecret();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Roles that may administer a tenant. `admin` is a legacy alias of tenant_admin. */
export const TENANT_ADMIN_ROLES = Object.freeze(['tenant_admin', 'admin', 'global_admin']);

export const isGlobalAdmin = (user) => user?.role === 'global_admin';
export const isTenantAdmin = (user) => TENANT_ADMIN_ROLES.includes(user?.role);

/** Pull a bearer token out of the Authorization header (strictly). */
export function extractBearerToken(req) {
  const header = req.headers?.authorization || req.header?.('Authorization');
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+([A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*)$/.exec(header.trim());
  return match ? match[1] : null;
}

/**
 * Resolve the effective tenant for a request.
 *  - The tenant ALWAYS originates from the verified token.
 *  - Only a global_admin may select another tenant through x-tenant-id.
 *  - Everybody else sending a different tenant header is rejected.
 * Returns { tenantId } or { error: { status, message } }.
 */
export function resolveEffectiveTenant(decoded, headerValue) {
  const tokenTenant = decoded.tenantId || null;
  const requested = typeof headerValue === 'string'
    ? headerValue.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  if (requested.length === 0) return { tenantId: tokenTenant };

  if (decoded.role === 'global_admin') {
    const valid = requested.find((id) => UUID_RE.test(id));
    if (!valid) return { error: { status: 400, message: 'Invalid x-tenant-id header.' } };
    return { tenantId: valid };
  }

  if (requested.some((id) => id !== tokenTenant)) {
    businessMetrics.recordTenantIsolationViolation();
    return { error: { status: 403, message: 'Access denied. Cannot access data from other tenants.' } };
  }
  return { tenantId: tokenTenant };
}

// JWT authentication middleware for microservices
export const authenticateToken = async (req, res, next) => {
  const token = extractBearerToken(req);

  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'Access denied. No token provided.'
    });
  }

  let decoded;
  try {
    decoded = verifyJwt(jwt, token);
  } catch (error) {
    const expired = error.name === 'TokenExpiredError';
    return res.status(401).json({
      success: false,
      error: expired ? 'Token expired.' : 'Invalid token.',
      ...(expired && { code: 'TOKEN_EXPIRED' })
    });
  }

  try {
    if (await isTokenRevoked(decoded.jti, decoded.sid, { uid: decoded.userId, iat: decoded.iat })) {
      return res.status(401).json({ success: false, error: 'Token has been revoked.' });
    }
  } catch (error) {
    // isTokenRevoked handles its own errors; reaching here is unexpected.
    console.error('Token revocation check error:', error.message);
  }

  const tenant = resolveEffectiveTenant(decoded, req.headers['x-tenant-id']);
  if (tenant.error) {
    console.warn(`SECURITY: ${decoded.userId} (tenant ${decoded.tenantId}) denied tenant switch: ${tenant.error.message}`);
    return res.status(tenant.error.status).json({ success: false, error: tenant.error.message });
  }

  req.user = {
    ...decoded,
    id: decoded.userId || decoded.id,
    homeTenantId: decoded.tenantId,
    tenantId: tenant.tenantId,
    effectiveTenantId: tenant.tenantId
  };
  // Verified tenant for handlers; never read the tenant from raw headers/body.
  req.tenantId = tenant.tenantId;
  req.token = token;
  next();
};

/** Require one of the given roles (after authenticateToken). */
export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, error: 'Authentication required' });
  }
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ success: false, error: 'Insufficient permissions' });
  }
  next();
};

export const requireTenantAdmin = requireRole(...TENANT_ADMIN_ROLES);
export const requireGlobalAdmin = requireRole('global_admin');

// Service authentication for inter-service communication.
// SERVICE_KEY must be configured explicitly; there is no built-in default.
export const authenticateService = (req, res, next) => {
  const expectedKey = process.env.SERVICE_KEY;
  if (!expectedKey || expectedKey.length < 32) {
    console.error('SERVICE_KEY is not configured (min 32 chars); rejecting service-to-service request');
    return res.status(503).json({ success: false, error: 'Service authentication is not configured' });
  }

  const provided = Buffer.from(String(req.header('X-Service-Key') || ''));
  const expected = Buffer.from(expectedKey);
  const ok = provided.length === expected.length && crypto.timingSafeEqual(provided, expected);

  if (!ok) {
    return res.status(403).json({ success: false, error: 'Service authentication failed' });
  }

  next();
};

export default {
  authenticateToken,
  authenticateService,
  requireRole,
  requireTenantAdmin,
  requireGlobalAdmin,
  isGlobalAdmin,
  isTenantAdmin,
  resolveEffectiveTenant,
  extractBearerToken,
  TENANT_ADMIN_ROLES
};
