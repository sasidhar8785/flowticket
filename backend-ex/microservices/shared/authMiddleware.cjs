// Authentication middleware (CommonJS) used by notification-service and
// knowledge-base-service. Real JWT verification only: algorithm pinned, expiry
// required, revoked tokens rejected, tenant taken from the verified token.

const jwt = require('jsonwebtoken');
const jwtConfig = require('../../shared/jwt-config.cjs');

// Fails fast at require() time in production without a strong JWT_SECRET.
const JWT_SECRET = jwtConfig.getJwtSecret();

const BEARER_RE = /^Bearer\s+([A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*)$/;
const TENANT_ADMIN_ROLES = ['admin', 'tenant_admin', 'global_admin'];

function extractToken(req) {
    const header = req.headers['authorization'];
    if (typeof header !== 'string') return null;
    const m = BEARER_RE.exec(header.trim());
    return m ? m[1] : null;
}

function normalizeUser(decoded) {
    const userId = decoded.userId || decoded.user_id || decoded.id;
    const tenantId = decoded.tenantId || decoded.tenant_id;
    const role = decoded.role || decoded.user_role || 'viewer';
    return {
        // Primary format (camelCase)
        userId,
        tenantId,
        role,
        email: decoded.email,
        // Alternative format (snake_case) for backwards compatibility
        user_id: userId,
        id: userId,
        tenant_id: tenantId,
        user_role: role,
        full_name: decoded.name || decoded.fullName || decoded.full_name || decoded.email || 'User',
        jti: decoded.jti,
        // Present on the short-lived token the gateway mints for an API key (authType 'api_key'): routes that API keys
        // may reach check `scopes` themselves.
        authType: decoded.authType,
        scopes: Array.isArray(decoded.scopes) ? decoded.scopes : undefined
    };
}

let revocationModule;
async function isRevoked(jti, sid, user) {
    if (!jti && !sid && !user?.uid) return false;
    try {
        if (!revocationModule) revocationModule = await import('./token-revocation.js');
        return await revocationModule.isTokenRevoked(jti, sid, user);
    } catch (e) {
        return false; // fail open, see token-revocation.js
    }
}

/**
 * Middleware to authenticate JWT tokens
 */
const authenticateToken = async (req, res, next) => {
    const token = extractToken(req);

    if (!token) {
        return res.status(401).json({
            success: false,
            error: 'Access token required'
        });
    }

    let decoded;
    try {
        decoded = jwtConfig.verifyJwt(jwt, token, JWT_SECRET);
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            return res.status(401).json({
                success: false,
                error: 'Token expired',
                code: 'TOKEN_EXPIRED'
            });
        }
        return res.status(401).json({
            success: false,
            error: 'Invalid or malformed token'
        });
    }

    if (await isRevoked(decoded.jti, decoded.sid, { uid: decoded.userId || decoded.user_id, iat: decoded.iat })) {
        return res.status(401).json({ success: false, error: 'Token has been revoked' });
    }

    req.user = normalizeUser(decoded);
    next();
};

/**
 * Middleware to require admin role (tenant admin or global admin)
 */
const requireAdmin = (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({
            success: false,
            error: 'Authentication required'
        });
    }

    const userRole = req.user.role || req.user.user_role;

    if (!TENANT_ADMIN_ROLES.includes(userRole)) {
        return res.status(403).json({
            success: false,
            error: 'Admin access required'
        });
    }

    next();
};

/**
 * Middleware to require global admin role only
 */
const requireGlobalAdmin = (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({
            success: false,
            error: 'Authentication required'
        });
    }

    const userRole = req.user.role || req.user.user_role;

    if (userRole !== 'global_admin') {
        return res.status(403).json({
            success: false,
            error: 'Global admin access required'
        });
    }

    next();
};

/**
 * Middleware to extract tenant info and ensure tenant isolation
 */
const ensureTenantAccess = (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({
            success: false,
            error: 'Authentication required'
        });
    }

    const userTenantId = req.user.tenant_id || req.user.tenantId;
    const requestedTenantId = req.query?.tenantId || req.body?.tenantId || req.params?.tenantId;
    const userRole = req.user.role || req.user.user_role;

    // Global admins can access any tenant: an explicit tenantId parameter wins, then the x-tenant-id
    // header (this is how the UI's tenant switcher selects a tenant), then their own tenant.
    if (userRole === 'global_admin') {
        const headerTenantId = String(req.headers['x-tenant-id'] || '').split(',')[0].trim();
        const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const selectedTenantId = requestedTenantId || (uuidRe.test(headerTenantId) ? headerTenantId : null) || userTenantId;
        req.tenantId = selectedTenantId;
        // Handlers read the tenant from either place, keep them consistent
        req.user.tenantId = selectedTenantId;
        req.user.tenant_id = selectedTenantId;
        next();
        return;
    }

    // Other users can only access their own tenant
    if (requestedTenantId && requestedTenantId !== userTenantId) {
        return res.status(403).json({
            success: false,
            error: 'Access denied to this tenant'
        });
    }

    req.tenantId = userTenantId;
    next();
};

/**
 * Optional authentication - anonymous requests pass through with req.user = null.
 * A token that is PRESENT but invalid is rejected (never silently downgraded to
 * an identity), and a valid token is verified exactly like authenticateToken.
 */
const optionalAuth = async (req, res, next) => {
    const header = req.headers['authorization'];

    if (!header) {
        req.user = null;
        return next();
    }

    return authenticateToken(req, res, next);
};

module.exports = {
    authenticateToken,
    requireAdmin,
    requireGlobalAdmin,
    ensureTenantAccess,
    optionalAuth
};
