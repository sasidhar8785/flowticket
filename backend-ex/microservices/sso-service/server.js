import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createRequire as createRequireForLimiter } from 'module';
const { rateLimitUserKey } = createRequireForLimiter(import.meta.url)('../../shared/service-rate-limit.cjs');
import session from 'express-session';
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { Strategy as JwtStrategy, ExtractJwt } from 'passport-jwt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { body, validationResult } from 'express-validator';
import { createRequire } from 'module';
import { pool, initializeDatabase } from '../shared/database.js';
import { errorHandler, successResponse } from '../shared/utils.js';
import { isTokenRevoked } from '../shared/token-revocation.js';
import { createSsoCore, publicProviders } from './sso-core.js';
import { BINDER_COOKIE, ConfigError, createOidcSso } from './oidc-sso.js';
import { authenticateToken, requireTenantAdmin } from '../shared/auth.js';
import { OidcError } from '../../shared/oidc.js';
import { resolveTrustProxy } from '../../shared/trust-proxy.js';
import { createErrorHandler } from '../../shared/validate.js';

// shared/utils.js#errorResponse THROWS (for next(errorResponse(..))); these handlers build JSON bodies,
// so they need a value-returning variant (the throwing one caused unhandled rejections).
const errorResponse = (message, details) => ({
  success: false,
  error: message,
  ...(details ? { details } : {}),
  timestamp: new Date().toISOString()
});

// Import simple metrics + central JWT configuration (no hardcoded fallback secrets in production)
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const jwtConfig = require('../../shared/jwt-config.cjs');

const app = express();
const PORT = process.env.SSO_SERVICE_PORT || 3030;

// The gateway sets X-Forwarded-For: trust it from loopback / private peers so rate limiting and the tenant IP
// allowlist see the real client address. Override with SSO_TRUST_PROXY.
app.set('trust proxy', resolveTrustProxy(process.env.SSO_TRUST_PROXY));

// Initialize database connection
await initializeDatabase();

// Security middleware
app.use(helmet());
app.use(cors({
  origin: process.env.CORS_ORIGINS?.split(',') || ['http://localhost:8080', 'http://localhost:5173'],
  credentials: true
}));

// Rate limiting
const limiter = rateLimit({
  // Per signed-in user, not per IP: behind the gateway every user shares one address
  keyGenerator: rateLimitUserKey,
  validate: false,
  windowMs: 15 * 60 * 1000, // 15 minutes
  // Sign-in traffic is anonymous and reaches this service from the gateway address, so this bucket is shared by the whole install
  max: Number(process.env.SSO_RATE_LIMIT) || 1000,
  message: { success: false, error: 'Too many authentication attempts' }
});
app.use(limiter);

// Body parsing
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'sso-service');
app.use(metricsMiddleware);

// Session configuration
function resolveSessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (jwtConfig.isProductionLike()) {
    throw new Error('[security] SESSION_SECRET is not set. Refusing to start the SSO service without it.');
  }
  console.warn('SSO: SESSION_SECRET is not set; using a random per-process secret (sessions reset on restart)');
  return crypto.randomBytes(32).toString('hex');
}

app.use(session({
  secret: resolveSessionSecret(),
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000 // 24 hours
  }
}));

// Initialize Passport
app.use(passport.initialize());
app.use(passport.session());

// Environment variables for OAuth providers
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const JWT_SECRET = jwtConfig.getJwtSecret();
const FRONTEND_URL = (process.env.FRONTEND_URL || process.env.APP_URL || 'http://localhost:5173').replace(/\/+$/, '');
const GOOGLE_CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL || '/auth/google/callback';

// Everything database related (account lookup / provisioning, tenant memberships, sessions, 2FA hand-off) lives in
// sso-core.js. Sessions are the auth-service's own (access token + rotating refresh token in auth_refresh_tokens).
//
// Provisioning policy for first-time SSO users (read there):
//   SSO_ALLOWED_DOMAINS   comma separated e-mail domains allowed to sign in with SSO (empty = any verified account
//                         that already exists in the system; new accounts are never created unless SSO_AUTO_PROVISION=true)
//   SSO_AUTO_PROVISION    "true" to create users/tenants on first login (off by default)
const core = createSsoCore({ pool, jwt, jwtConfig });
try {
  await core.ensureSchema(); // users.google_id (migration 093) - idempotent
} catch (error) {
  console.error('SSO: could not ensure users.google_id (run database/migrations/093_sso_google_id.sql):', error.message);
}
// Per-tenant OpenID Connect (Entra ID, Okta, Keycloak, Auth0, Google Workspace, ...): see oidc-sso.js
const oidc = createOidcSso({
  pool,
  core,
  usageLimit: async (tenantId) => {
    const { checkUsageLimit } = await import('../../shared/feature-gating.js');
    return checkUsageLimit(tenantId, 'users');
  },
});
try {
  await oidc.ensureSchema(); // migration 120 - idempotent
} catch (error) {
  console.error('SSO: could not ensure the OIDC tables (run database/migrations/120_tenant_security_enforcement_and_oidc_sso.sql):', error.message);
}
const SSO_ALLOWED_DOMAINS = core.policy.allowedDomains;
const SSO_AUTO_PROVISION = core.policy.autoProvision;

// SAML 2.0 is not supported (no SAML library is a declared dependency). OIDC covers Entra ID / Azure AD, Okta, Keycloak, Auth0.
const SSO_PROVIDERS_NOT_IMPLEMENTED = ['saml'];

// Passport serialization (sessions are not used for sign-in itself: the callback issues tokens)
passport.serializeUser((user, done) => {
  done(null, user.id);
});

passport.deserializeUser(async (id, done) => {
  try {
    const result = await pool.query('SELECT id, email, name FROM users WHERE id = $1', [id]);
    done(null, result.rows[0]);
  } catch (error) {
    done(error, null);
  }
});

// Google OAuth Strategy
if (GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET) {
  passport.use(new GoogleStrategy({
    clientID: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    callbackURL: GOOGLE_CALLBACK_URL,
    proxy: true
  }, async (accessToken, refreshToken, profile, done) => {
    try {
      const result = await core.resolveGoogleUser(profile);
      if (!result.ok) return done(null, false, { message: result.message });
      return done(null, result.user);
    } catch (error) {
      console.error('SSO: Google OAuth error:', error.message);
      return done(error, null);
    }
  }));
}

// JWT Strategy for API authentication: the access tokens are the auth-service's (claims userId / tenantId / jti / sid)
passport.use(new JwtStrategy({
  jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
  secretOrKey: JWT_SECRET,
  algorithms: [jwtConfig.JWT_ALGORITHM]
}, async (payload, done) => {
  try {
    if (!payload.userId) return done(null, false);
    if (await isTokenRevoked(payload.jti, payload.sid, { uid: payload.userId, iat: payload.iat })) {
      return done(null, false);
    }
    const user = await core.loadProfile(payload.userId, payload.tenantId);
    return done(null, user || false);
  } catch (error) {
    return done(error, false);
  }
}));

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    service: 'sso-service', 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    providers: {
      google: !!GOOGLE_CLIENT_ID && !!GOOGLE_CLIENT_SECRET,
      saml: false,
      oidc: true,
      azure: true // through the generic OIDC provider (Entra ID preset)
    }
  });
});

// SSO Provider Configuration endpoint (drives the login screen and the settings page)
app.get('/sso/config', async (req, res) => {
  const googleConfigured = !!GOOGLE_CLIENT_ID && !!GOOGLE_CLIENT_SECRET;
  const oidcActive = await oidc.anyEnabled();
  const notImplemented = Object.fromEntries(
    SSO_PROVIDERS_NOT_IMPLEMENTED.map((id) => [id, { enabled: false, implemented: false, status: 'not_implemented', loginUrl: null }])
  );
  res.json(successResponse({
    providers: {
      google: {
        enabled: googleConfigured,
        implemented: true,
        status: googleConfigured ? 'configured' : 'not_configured',
        loginUrl: googleConfigured ? '/auth/google' : null
      },
      oidc: {
        enabled: oidcActive,
        implemented: true,
        status: oidcActive ? 'configured' : 'not_configured',
        loginUrl: oidcActive ? '/auth/oidc/start' : null,
        perTenant: true
      },
      // Entra ID / Azure AD is an OIDC provider preset (enter the directory id in the tenant SSO settings)
      azure: { enabled: oidcActive, implemented: true, status: 'via_oidc', loginUrl: null },
      ...notImplemented
    },
    policy: {
      autoProvision: SSO_AUTO_PROVISION,
      allowedDomains: SSO_ALLOWED_DOMAINS
    }
  }));
});

// Minimal public endpoint for the login screen: {google: boolean}. Reachable through the gateway as GET /auth/sso/providers
// (the gateway forwards every /auth* path to this service and does not require a tenant for it).
app.get('/auth/sso/providers', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(publicProviders(process.env, { oidc: await oidc.anyEnabled() }));
});

// Google OAuth routes
const requireGoogleConfigured = (req, res, next) => {
  if (GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET) return next();
  return res.status(501).json(errorResponse('Google sign-in is not configured on this server'));
};

app.get('/auth/google', requireGoogleConfigured,
  passport.authenticate('google', { scope: ['profile', 'email'] })
);

app.get('/auth/google/callback', requireGoogleConfigured,
  passport.authenticate('google', { session: false, failureRedirect: `${FRONTEND_URL}/login?error=google_auth_failed` }),
  async (req, res) => {
    try {
      // Either a session (tokens) or - when the account has two-factor enabled - an mfa_token that the
      // frontend must exchange via POST /api/auth/2fa/login before any session exists.
      const result = await core.completeLogin(req.user, req);
      res.redirect(core.callbackRedirect(FRONTEND_URL, result));
    } catch (error) {
      console.error('SSO: Token generation error:', error.message);
      res.redirect(`${FRONTEND_URL}/login?error=token_generation_failed`);
    }
  }
);


// ---------------------------------------------------------------------------
// OpenID Connect (per tenant). Public browser routes are served through the gateway as /auth/oidc/*; the tenant
// administrator API is /api/sso/oidc/* (gateway) -> /sso/oidc/* here.
// ---------------------------------------------------------------------------
const loginRedirect = (code) => `${FRONTEND_URL}/login?error=${encodeURIComponent(code)}`;
const readCookie = (req, name) => {
  const header = String(req.headers.cookie || '');
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
};
const binderCookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax', // the IdP redirects back with a top-level GET, which Lax cookies accompany
  secure: jwtConfig.isProductionLike(),
  path: '/auth/oidc',
});

// "Is there SSO for this address?" - drives the "Sign in with SSO" form. Answers only yes/no (plus the tenant to start with).
app.get('/auth/oidc/discover', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const tenantId = await oidc.findTenant(req.query.email || req.query.domain);
    res.json(successResponse({ available: Boolean(tenantId), tenant_id: tenantId }));
  } catch (error) {
    console.error('SSO: OIDC discover error:', error.message);
    res.status(500).json(errorResponse('Could not look up single sign-on'));
  }
});

app.get('/auth/oidc/start', async (req, res) => {
  try {
    const hint = typeof req.query.email === 'string' ? req.query.email : undefined;
    const tenantId = typeof req.query.tenant === 'string' && req.query.tenant
      ? req.query.tenant
      : await oidc.findTenant(req.query.email || req.query.domain);
    if (!tenantId) return res.redirect(loginRedirect('sso_not_configured'));
    const { url, binder } = await oidc.startAuthorization({ tenantId, loginHint: hint });
    res.cookie(BINDER_COOKIE, binder, { ...binderCookieOptions(), maxAge: 10 * 60 * 1000 });
    res.set('Cache-Control', 'no-store');
    return res.redirect(url);
  } catch (error) {
    if (error instanceof ConfigError) return res.redirect(loginRedirect(error.code === 'sso_not_configured' ? 'sso_not_configured' : 'sso_failed'));
    if (error instanceof OidcError) {
      console.warn(`SSO: OIDC start failed (${error.code})`);
      return res.redirect(loginRedirect('sso_failed'));
    }
    console.error('SSO: OIDC start error:', error.message);
    return res.redirect(loginRedirect('sso_failed'));
  }
});

app.get('/auth/oidc/callback', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const binder = readCookie(req, BINDER_COOKIE);
  res.clearCookie(BINDER_COOKIE, binderCookieOptions());
  if (typeof req.query.error === 'string') {
    // The provider refused (user cancelled, consent required, ...). Nothing from the query is echoed back.
    return res.redirect(loginRedirect(req.query.error === 'access_denied' ? 'access_denied' : 'sso_failed'));
  }
  try {
    const outcome = await oidc.handleCallback({ state: req.query.state, code: req.query.code, binder, req });
    if (!outcome.ok) return res.redirect(loginRedirect(outcome.code));
    return res.redirect(core.callbackRedirect(FRONTEND_URL, outcome.result));
  } catch (error) {
    console.error('SSO: OIDC callback error:', error.message);
    return res.redirect(loginRedirect('sso_failed'));
  }
});

// Tenant administrator API (the secret is write-only: it is never returned).
const sendOidcError = (res, error) => {
  if (error instanceof ConfigError) return res.status(error.status).json({ success: false, code: error.code, error: error.message });
  console.error('SSO: OIDC settings error:', error.message);
  return res.status(500).json(errorResponse('Single sign-on settings request failed'));
};

app.get('/sso/oidc/config', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(successResponse(await oidc.getPublicConfig(req.tenantId)));
  } catch (error) { sendOidcError(res, error); }
});

app.put('/sso/oidc/config', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    res.json(successResponse(await oidc.saveConfig(req.tenantId, req.user.id, body)));
  } catch (error) { sendOidcError(res, error); }
});

app.delete('/sso/oidc/config', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    await oidc.deleteConfig(req.tenantId);
    res.json(successResponse({ deleted: true }));
  } catch (error) { sendOidcError(res, error); }
});

app.post('/sso/oidc/test', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    res.json(successResponse(await oidc.testConnection(body)));
  } catch (error) { sendOidcError(res, error); }
});

// Token refresh endpoint: same rotating refresh tokens (and reuse detection) as POST /api/auth/refresh
app.post('/auth/refresh', [
  body('refreshToken').notEmpty().withMessage('Refresh token is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json(errorResponse('Validation failed', errors.array()));
    }

    const rotated = await core.sessions.rotateRefreshToken(req.body.refreshToken, req);
    if (!rotated) {
      return res.status(401).json(errorResponse('Invalid refresh token'));
    }
    if (rotated.denied) {
      // tenant security policy (IP allowlist, maximum session age, required two-factor)
      return res.status(rotated.denied === 'IP_NOT_ALLOWED' ? 403 : 401).json({ success: false, code: rotated.denied, error: 'Sign-in is not allowed for this session. Please sign in again.' });
    }
    res.json(successResponse({
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
      user: rotated.user
    }));
  } catch (error) {
    console.error('SSO: Token refresh error:', error.message);
    res.status(500).json(errorResponse('Token refresh failed'));
  }
});

// Email/password login is NOT served here. It used to duplicate the auth-service login without its
// throttling, generic errors, tenant-membership resolution and refresh-token rotation, and stored the
// refresh token in plaintext. Use POST /api/auth/login (auth-service).
app.post('/auth/login', (req, res) => {
  res.status(410).json({
    success: false,
    error: 'Password login is handled by the auth service (POST /api/auth/login).'
  });
});

// User profile endpoint
app.get('/auth/profile', 
  passport.authenticate('jwt', { session: false }),
  (req, res) => {
    res.json(successResponse({
      user: {
        id: req.user.id,
        email: req.user.email,
        name: req.user.name,
        role: req.user.role,
        tenantId: req.user.tenant_id,
        avatar: req.user.avatar_url,
        lastLogin: req.user.last_login
      }
    }));
  }
);

// Logout endpoint: revokes the access token, its session and its refresh-token family (same as POST /api/auth/logout)
app.post('/auth/logout', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7);

      try {
        const decoded = jwtConfig.verifyJwt(jwt, token, JWT_SECRET);
        await core.sessions.logoutToken(decoded);
      } catch (jwtError) {
        console.log('SSO: JWT verification failed during logout:', jwtError.message);
      }
    }

    if (typeof req.logout === 'function') {
      req.logout((err) => {
        if (err) {
          console.error('SSO: Session logout error:', err);
        }
      });
    }

    res.json(successResponse({ message: 'Logged out successfully' }));
  } catch (error) {
    console.error('SSO: Logout error:', error);
    res.status(500).json(errorResponse('Logout failed'));
  }
});

// Error handling middleware
app.use(errorHandler);

// Start server
// Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
app.use(createErrorHandler({ service: 'sso' }));

const server = app.listen(PORT, () => {
  console.log('🔐 === FlowTicket SSO Service ===');
  console.log(`📍 Service running on port ${PORT}`);
  console.log(`🌐 Health check: http://localhost:${PORT}/health`);
  console.log(`🔑 SSO Config: http://localhost:${PORT}/sso/config`);
  console.log(`🎫 Google OAuth: ${GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET ? 'Enabled' : 'Not configured (set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)'}`);
  console.log('🎫 OpenID Connect (Entra ID, Okta, Keycloak, Auth0, ...): per-tenant, configured in the app. SAML: not supported');
  console.log(`⏰ Started at: ${new Date().toISOString()}`);
  console.log('======================================');
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SSO: Received SIGTERM, shutting down gracefully');
  server.close(() => {
    process.exit(0);
  });
});

export default app;