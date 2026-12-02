// Centralized token validation for all microservices
// This ensures token blacklisting works across all services

import axios from 'axios';
import { createRequire } from 'node:module';

// tenant_isolation_violations_total: shared/business-metrics.cjs
const { businessMetrics } = createRequire(import.meta.url)('./business-metrics.cjs');

const AUTH_SERVICE_URL = process.env.AUTH_SERVICE_URL ||
  (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://auth-service:3001' : 'http://localhost:3001');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Cache for recently validated tokens to avoid excessive API calls
const tokenCache = new Map();
const CACHE_TTL = 10000; // 10s cache: keeps logout/revocation latency low

/**
 * Validates a token with the central auth service
 * Returns user data if valid, null if invalid
 */
export async function validateTokenCentrally(token) {
  if (!token) return null;
  
  // Check cache first
  const cached = tokenCache.get(token);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.valid ? cached.user : null;
  }
  
  try {
    const response = await axios.get(`${AUTH_SERVICE_URL}/verify`, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      timeout: 5000 // 5 second timeout
    });
    
    if (response.data.success && response.data.user) {
      // Cache the valid result
      tokenCache.set(token, {
        valid: true,
        user: response.data.user,
        timestamp: Date.now()
      });
      
      return response.data.user;
    } else {
      // Cache the invalid result
      tokenCache.set(token, {
        valid: false,
        timestamp: Date.now()
      });
      
      return null;
    }
  } catch (error) {
    console.warn('Central token validation failed:', error.message);
    
    // Cache the failure for a shorter time
    tokenCache.set(token, {
      valid: false,
      timestamp: Date.now()
    });
    
    return null;
  }
}

/**
 * Express middleware for centralized token validation
 * Replaces local JWT verification with auth service check
 */
export function createCentralAuthMiddleware(serviceName) {
  return async (req, res, next) => {
    const token = req.header('Authorization')?.replace('Bearer ', '');
    
    if (!token) {
      return res.status(401).json({ 
        success: false,
        message: 'Access denied. No token provided.',
        service: serviceName
      });
    }

    const user = await validateTokenCentrally(token);
    
    if (!user) {
      return res.status(401).json({ 
        success: false,
        message: 'Invalid or expired token.',
        service: serviceName
      });
    }

    req.user = user;
    req.token = token;
    
    // P0 SECURITY FIX: Enforce tenant isolation
    const headerTenantId = req.headers['x-tenant-id'];
    
    if (user.role === 'global_admin') {
      // Global admins (role verified by the auth service) can switch tenant context
      if (headerTenantId && !UUID_RE.test(String(headerTenantId).trim())) {
        return res.status(400).json({
          success: false,
          message: 'Invalid x-tenant-id header.',
          service: serviceName
        });
      }
      req.effectiveTenantId = headerTenantId ? String(headerTenantId).trim() : user.tenantId;
    } else {
      // Non-global users MUST only access their own tenant
      if (headerTenantId && headerTenantId !== user.tenantId) {
        businessMetrics.recordTenantIsolationViolation();
        console.log(`🚨 SECURITY VIOLATION: User ${user.email} (tenant: ${user.tenantId}) attempted to access tenant: ${headerTenantId}`);
        return res.status(403).json({ 
          success: false,
          message: 'Access denied. Cannot access data from other tenants.',
          service: serviceName
        });
      }
      req.effectiveTenantId = user.tenantId;
    }
    
    // Handlers must use the verified tenant, never the raw header/body.
    req.tenantId = req.effectiveTenantId;
    req.user = { ...user, id: user.userId || user.id, tenantId: req.effectiveTenantId, homeTenantId: user.tenantId };
    next();
  };
}

/**
 * Clear token from cache (called on logout)
 */
export function invalidateTokenCache(token) {
  tokenCache.delete(token);
}

/**
 * Clear old cache entries periodically
 */
setInterval(() => {
  const now = Date.now();
  for (const [token, data] of tokenCache.entries()) {
    if (now - data.timestamp > CACHE_TTL * 2) {
      tokenCache.delete(token);
    }
  }
}, CACHE_TTL);

export default {
  validateTokenCentrally,
  createCentralAuthMiddleware,
  invalidateTokenCache
};