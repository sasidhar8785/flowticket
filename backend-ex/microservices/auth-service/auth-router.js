/**
 * Auth service HTTP routes (login / refresh / logout / verify).
 *
 * Kept separate from server.js and fully dependency-injected so it can be unit
 * tested without PostgreSQL.
 *
 * Security properties:
 *  - Access tokens: HS256 (pinned), short lived, carry jti + sid, tenant/role
 *    come from the database membership, never from the client.
 *  - Refresh tokens: opaque 256-bit random values, stored only as SHA-256
 *    hashes, rotated on every use (single use) with reuse detection that
 *    revokes the whole session family.
 *  - Logout revokes the access token (jti), its whole session (sid) and the
 *    refresh-token family in PostgreSQL, so the revocation is honoured by every
 *    service (see microservices/shared/token-revocation.js), not just this one.
 *  - Login: constant-ish time (dummy bcrypt compare), one generic error message
 *    for unknown user / wrong password / disabled account (no enumeration),
 *    per-IP and per-account throttling of failed attempts.
 *  - Two-factor (TOTP): see two-factor-routes.js. When enabled, a correct password only yields a
 *    short-lived single-use mfa_token; tokens are issued by POST /2fa/login after a valid code.
 */
import crypto from 'crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { createSessionStore, sha256, POLICY_DENIAL, SESSION_MARKER_TTL_SECONDS } from './session-store.js';
import { createPlatformSettings } from '../../shared/platform-settings.js';
import { registerTwoFactorRoutes, TWO_FACTOR_SCHEMA_SQL } from './two-factor-routes.js';
import { issueMfaChallenge, issueMfaEnrollmentToken, verifyMfaEnrollmentToken } from '../../shared/two-factor.js';
import {
  checkNewPassword,
  createPolicyStore,
  mergePolicy,
  rememberPasswordHash,
  validatePasswordAgainstPolicy,
} from '../../shared/security-policy.js';
import { createRequire } from 'node:module';

// Sign-in metrics (auth_attempts_total): shared/business-metrics.cjs
const { businessMetrics, init: initMetrics } = createRequire(import.meta.url)('../../shared/business-metrics.cjs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BEARER_RE = /^Bearer\s+([A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*)$/;
const GENERIC_LOGIN_ERROR = 'Invalid credentials';

export { sha256 };

export const AUTH_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     tenant_id UUID,
     family_id UUID NOT NULL,
     token_hash VARCHAR(64) NOT NULL UNIQUE,
     expires_at TIMESTAMPTZ NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     used_at TIMESTAMPTZ,
     revoked_at TIMESTAMPTZ,
     ip_address TEXT,
     user_agent TEXT
   )`,
  'CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_user ON auth_refresh_tokens(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_family ON auth_refresh_tokens(family_id)',
  `CREATE TABLE IF NOT EXISTS auth_revoked_tokens (
     jti TEXT PRIMARY KEY,
     user_id UUID,
     expires_at TIMESTAMPTZ NOT NULL,
     revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  'CREATE INDEX IF NOT EXISTS idx_auth_revoked_tokens_expires ON auth_revoked_tokens(expires_at)',
  `CREATE TABLE IF NOT EXISTS auth_password_resets (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     token_hash VARCHAR(64) NOT NULL UNIQUE,
     expires_at TIMESTAMPTZ NOT NULL,
     used_at TIMESTAMPTZ,
     requested_ip TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  'CREATE INDEX IF NOT EXISTS idx_auth_password_resets_user ON auth_password_resets(user_id)',
  // tenant security policy enforcement (migration 120)
  'ALTER TABLE auth_refresh_tokens ADD COLUMN IF NOT EXISTS session_started_at TIMESTAMPTZ',
  `CREATE TABLE IF NOT EXISTS user_password_history (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     password_hash TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  'CREATE INDEX IF NOT EXISTS idx_user_password_history_user ON user_password_history(user_id, created_at DESC)',
  ...TWO_FACTOR_SCHEMA_SQL,
];

export const PASSWORD_RESET_TTL_SECONDS = 30 * 60;
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;
export const SIGNUP_MODES = Object.freeze(['open', 'invite_only', 'first_user_bootstrap']);
const SIGNUP_RECEIVED_MESSAGE =
  'Request received. If this email address can be registered you can now sign in with your password; '
  + 'if you already have an account, use "Forgot password?" on the sign-in page.';
const SIGNUP_PENDING_MESSAGE =
  'Request received. An administrator will review it; once it is approved you will get an e-mail with a link to set your password.';
export const TEAM_SIZES = Object.freeze(['1-5', '6-20', '21-50', '51-200', '200+']);
const SIGNUP_DISABLED_MESSAGE = 'Self-service sign-up is disabled on this server. Ask an administrator to invite you.';

/**
 * SIGNUP_MODE (default: first_user_bootstrap):
 *   open                  anyone may register; creates a new tenant + a tenant_admin user
 *   invite_only           self-service sign-up is rejected (403); users are created by administrators
 *   first_user_bootstrap  while there are NO users, the first sign-up becomes global_admin of a new
 *                         tenant; afterwards it behaves exactly like invite_only
 * An unknown value fails closed (invite_only).
 */
export function getSignupMode(env = process.env) {
  const raw = String(env.SIGNUP_MODE || 'first_user_bootstrap').trim().toLowerCase();
  return SIGNUP_MODES.includes(raw) ? raw : 'invite_only';
}

export function slugifyTenantDomain(company) {
  const slug = String(company).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return slug || 'workspace';
}

const cleanText = (value, max) => {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const v = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length >= 1 && v.length <= max ? v : null;
};

const FORGOT_PASSWORD_MESSAGE = 'If an account exists for that email address, a password reset link has been sent.';
const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Sends the reset e-mail through a mailer ({ sendEmail({to, subject, text, html}) } - the
 * notification-service EmailService fits). Returns the mailer's result; never throws.
 */
export async function sendPasswordResetEmail(mailer, { to, name, link, ttlMinutes }) {
  const subject = 'Reset your password';
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const text = `${greeting}\n\nUse the link below to choose a new password. It can be used once and expires in ${ttlMinutes} minutes.\n\n${link}\n\nIf you did not request this, you can ignore this email - your password will not change.`;
  const html = `<p>${escapeHtml(greeting)}</p><p>Use the link below to choose a new password. It can be used once and expires in ${ttlMinutes} minutes.</p><p><a href="${escapeHtml(link)}">Reset password</a></p><p>If you did not request this, you can ignore this email - your password will not change.</p>`;
  try {
    return await mailer.sendEmail({ to, subject, text, html });
  } catch (error) {
    return { success: false, error: error.message };
  }
}

export async function ensureAuthSchema(pool) {
  for (const sql of AUTH_SCHEMA_SQL) {
    await pool.query(sql);
  }
}

export function parseBcryptRounds(env = process.env) {
  const n = parseInt(env.BCRYPT_ROUNDS || '12', 10);
  if (!Number.isFinite(n)) return 12;
  return Math.min(14, Math.max(10, n)); // never weaker than 10
}

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !email.includes('@')) return null;
  return email;
}

/**
 * @param {object} deps
 * @param {{query: Function}} deps.pool
 * @param {object} deps.jwt        jsonwebtoken module
 * @param {object} deps.bcrypt     bcryptjs module
 * @param {object} deps.jwtConfig  shared/jwt-config.cjs
 * @param {object} [deps.env]
 */
export function createAuthRouter({ pool, jwt, bcrypt, jwtConfig, mailer = null, env = process.env, log = console, policyStore = createPolicyStore({ pool, log }) }) {
  const router = express.Router();
  initMetrics.auth(); // start the auth_* counters at 0 so rate() and absent() work before the first sign-in

  const bcryptRounds = parseBcryptRounds(env);
  // Platform switches (Admin > Settings): auto_approve_users decides whether open sign-ups wait in User approvals.
  const platformSettings = createPlatformSettings({ pool, ttlMs: 2000, log: { warn() {} } });
  const dummyHash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), bcryptRounds);

  // ---------- rate limiting (failed attempts only) ----------
  const limiterBase = {
    windowMs: 15 * 60 * 1000,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: { success: false, error: 'Too many attempts, please try again later.' },
  };
  // A request refused by the failure limit is counted as auth_attempts_total{result="locked"}.
  const lockedHandler = (req, res, next, options) => {
    businessMetrics.recordAuthAttempt('locked', 'password');
    res.status(options.statusCode).send(options.message);
  };
  const loginIpLimiter = rateLimit({
    ...limiterBase,
    handler: lockedHandler,
    max: parseInt(env.LOGIN_MAX_FAILURES_PER_IP || '20', 10),
    keyGenerator: (req) => req.ip || 'unknown',
  });
  const loginAccountLimiter = rateLimit({
    ...limiterBase,
    handler: lockedHandler,
    max: parseInt(env.LOGIN_MAX_FAILURES_PER_ACCOUNT || '10', 10),
    // Same limiter state whether or not the account exists (no enumeration).
    keyGenerator: (req) => `acct:${sha256(normalizeEmail(req.body?.email) || 'invalid')}`,
  });
  const refreshLimiter = rateLimit({
    ...limiterBase,
    skipSuccessfulRequests: false,
    max: parseInt(env.REFRESH_MAX_PER_IP || '120', 10),
    keyGenerator: (req) => req.ip || 'unknown',
  });

  // Password reset: 10 requests / 15 min per IP (429); 3 requests / hour per address are silently
  // suppressed with the same generic 202 (so throttling reveals nothing about the account).
  const forgotIpLimiter = rateLimit({
    ...limiterBase,
    skipSuccessfulRequests: false,
    max: parseInt(env.FORGOT_PASSWORD_MAX_PER_IP || '10', 10),
    keyGenerator: (req) => req.ip || 'unknown',
  });
  const forgotEmailLimiter = rateLimit({
    ...limiterBase,
    windowMs: 60 * 60 * 1000,
    skipSuccessfulRequests: false,
    max: parseInt(env.FORGOT_PASSWORD_MAX_PER_EMAIL || '3', 10),
    keyGenerator: (req) => `reset:${sha256(normalizeEmail(req.body?.email) || 'invalid')}`,
    handler: (req, res) => res.status(202).json({ success: true, message: FORGOT_PASSWORD_MESSAGE }),
  });
  // Sign-up: every attempt counts (it is an expensive write path); same 202/201 body either way.
  const signupIpLimiter = rateLimit({
    ...limiterBase,
    windowMs: 60 * 60 * 1000,
    skipSuccessfulRequests: false,
    max: parseInt(env.SIGNUP_MAX_PER_IP_PER_HOUR || '10', 10),
    keyGenerator: (req) => req.ip || 'unknown',
  });
  const resetIpLimiter = rateLimit({
    ...limiterBase,
    max: parseInt(env.RESET_PASSWORD_MAX_FAILURES_PER_IP || '10', 10),
    keyGenerator: (req) => req.ip || 'unknown',
  });

  // ---------- helpers (shared with the sso-service through session-store.js) ----------
  const sessions = createSessionStore({ pool, jwt, jwtConfig, env, log, policyStore });
  const { secret, signAccessToken, issueRefreshToken, revokeSession, loadMembership, publicUser } = sessions;

  // Access-token authentication for this service's own protected endpoints.
  async function authenticate(req, res, next) {
    const match = BEARER_RE.exec(String(req.headers.authorization || '').trim());
    if (!match) {
      return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
    }
    let decoded;
    try {
      decoded = jwtConfig.verifyJwt(jwt, match[1], secret);
    } catch (error) {
      return res.status(401).json({
        success: false,
        message: error.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid token.',
        ...(error.name === 'TokenExpiredError' && { code: 'TOKEN_EXPIRED' }),
      });
    }

    try {
      const ids = [decoded.jti, decoded.sid ? `sid:${decoded.sid}` : null].filter(Boolean);
      if (ids.length || decoded.userId) {
        const revoked = await pool.query(
          `SELECT 1 FROM auth_revoked_tokens
            WHERE expires_at > NOW()
              AND (jti = ANY($1::text[]) OR (jti = $2 AND revoked_at > to_timestamp($3)))
            LIMIT 1`,
          [ids, decoded.userId ? `uid:${decoded.userId}` : null, Number.isFinite(decoded.iat) ? decoded.iat : 0]
        );
        if (revoked.rows.length > 0) {
          return res.status(401).json({ success: false, message: 'Token has been invalidated. Please login again.' });
        }
      }
    } catch (error) {
      log.error('AUTH: revocation lookup failed:', error.message);
      return res.status(503).json({ success: false, message: 'Authentication temporarily unavailable.' });
    }

    req.user = decoded;
    req.token = match[1];

    // Only a global_admin (role from the verified token) may target another tenant.
    let effective = decoded.tenantId;
    const header = req.headers['x-tenant-id'];
    if (decoded.role === 'global_admin' && typeof header === 'string') {
      const candidate = header.split(',').map((s) => s.trim()).find((id) => UUID_RE.test(id));
      if (candidate) effective = candidate;
    }
    req.effectiveTenantId = effective;
    next();
  }

  // Accepts a normal access token OR the limited enrollment token that sign-in hands out when the tenant requires
  // two-factor and the user has none yet. Used ONLY by /2fa/setup and /2fa/verify.
  async function authenticateOrEnroll(req, res, next) {
    const match = BEARER_RE.exec(String(req.headers.authorization || '').trim());
    const enrollment = match ? verifyMfaEnrollmentToken({ jwt, jwtConfig, env, token: match[1] }) : null;
    if (!enrollment) return authenticate(req, res, next);
    req.user = { userId: enrollment.userId, email: enrollment.email, tenantId: enrollment.tenantId };
    req.enrollment = { tenantId: enrollment.tenantId };
    return next();
  }

  const DENIAL_BODY = {
    [POLICY_DENIAL.IP_NOT_ALLOWED]: { status: 403, error: 'Sign-in is not allowed from this network address. Ask your administrator.' },
    [POLICY_DENIAL.SESSION_EXPIRED]: { status: 401, error: 'Your session has reached its maximum age. Please sign in again.' },
    [POLICY_DENIAL.MFA_ENROLLMENT_REQUIRED]: { status: 401, error: 'Your organization requires two-step verification. Please sign in again to set it up.' },
  };
  const sendDenial = (res, code) => {
    const d = DENIAL_BODY[code] || { status: 403, error: 'Not allowed' };
    return res.status(d.status).json({ success: false, code, error: d.error });
  };

  // ---------- routes ----------
  router.get('/health', (req, res) => {
    res.json({ status: 'healthy', service: 'Auth Service', timestamp: new Date().toISOString() });
  });

  router.post('/login', loginIpLimiter, loginAccountLimiter, async (req, res) => {
    try {
      const email = normalizeEmail(req.body?.email);
      const password = req.body?.password;

      if (!email || typeof password !== 'string' || password.length === 0 || password.length > 1024) {
        // Still burn the same CPU as a real attempt.
        await bcrypt.compare(typeof password === 'string' ? password.slice(0, 72) : 'x', dummyHash);
        return res.status(400).json({ success: false, error: 'Email and password are required' });
      }

      const result = await pool.query(
        `SELECT u.id, u.email, u.name, u.password_hash, tm.role, tm.tenant_id,
                (tf.user_id IS NOT NULL) AS two_factor_enabled
           FROM users u
           JOIN tenant_memberships tm ON tm.user_id = u.id
           JOIN tenants tn ON tn.id = tm.tenant_id
           LEFT JOIN user_two_factor tf ON tf.user_id = u.id AND tf.status = 'enabled'
          WHERE LOWER(u.email) = $1 AND u.is_active = true
            AND (tn.is_active = true OR tm.role = 'global_admin')
          ORDER BY (tm.role = 'global_admin') DESC, tm.joined_at ASC NULLS LAST
          LIMIT 1`,
        [email]
      );
      const user = result.rows[0];

      // Always run exactly one bcrypt comparison, whatever the account state.
      const hash = user?.password_hash || dummyHash;
      const passwordOk = await bcrypt.compare(password, hash);

      if (!user || !user.password_hash || !passwordOk) {
        businessMetrics.recordAuthAttempt('failure', 'password');
        return res.status(401).json({ success: false, error: GENERIC_LOGIN_ERROR });
      }

      // Transparently upgrade hashes created with a weaker cost factor.
      try {
        if (bcrypt.getRounds(user.password_hash) < bcryptRounds) {
          const upgraded = await bcrypt.hash(password, bcryptRounds);
          await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [upgraded, user.id]);
        }
      } catch (e) {
        log.warn('AUTH: post-login housekeeping failed:', e.message);
      }

      // Tenant security policy (only evaluated after the password was right, so it reveals nothing to guessers):
      // IP allowlist, then a required-but-missing second factor.
      const verdict = await sessions.evaluatePolicy(user, req);
      if (verdict.denial) {
        businessMetrics.recordAuthAttempt('failure', 'password');
        return sendDenial(res, verdict.denial);
      }
      businessMetrics.recordAuthAttempt('success', 'password'); // credentials accepted (a second factor may still follow)

      // Second factor enabled: the password alone never yields a session. Hand out a 5-minute,
      // single-use challenge that only POST /2fa/login accepts (it is not an access token).
      if (user.two_factor_enabled) {
        const mfaToken = await issueMfaChallenge({ pool, jwt, jwtConfig, env, userId: user.id, tenantId: user.tenant_id });
        return res.json({ success: true, data: { mfa_required: true, mfa_token: mfaToken } });
      }

      // The tenant requires two-factor and this user has not set it up: no session yet, only a limited token that
      // opens POST /2fa/setup and /2fa/verify (verify then returns the session).
      if (verdict.needsMfaEnrollment) {
        const enrollmentToken = issueMfaEnrollmentToken({ jwt, jwtConfig, env, userId: user.id, tenantId: user.tenant_id, email: user.email });
        return res.json({ success: true, data: { mfa_enrollment_required: true, enrollment_token: enrollmentToken } });
      }

      pool.query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id]).catch(() => {});
      const session = await sessions.startSession(user, req, verdict.policy);

      return res.json({
        success: true,
        data: { user: session.user, accessToken: session.accessToken, refreshToken: session.refreshToken },
      });
    } catch (error) {
      log.error('AUTH: login error:', error.message);
      return res.status(500).json({ success: false, error: 'Authentication service error' });
    }
  });

  router.post('/refresh', refreshLimiter, async (req, res) => {
    const invalid = () => res.status(401).json({ success: false, error: 'Invalid refresh token' });
    try {
      const rotated = await sessions.rotateRefreshToken(req.body?.refreshToken, req);
      if (!rotated) return invalid();
      if (rotated.denied) return sendDenial(res, rotated.denied);
      return res.json({
        success: true,
        data: { accessToken: rotated.accessToken, refreshToken: rotated.refreshToken, user: rotated.user },
      });
    } catch (error) {
      log.error('AUTH: refresh error:', error.message);
      return invalid();
    }
  });

  router.post('/logout', authenticate, async (req, res) => {
    try {
      await sessions.logoutToken(req.user);
      return res.json({ success: true, message: 'Logged out successfully.' });
    } catch (error) {
      log.error('AUTH: logout error:', error.message);
      return res.status(500).json({ success: false, error: 'Logout failed' });
    }
  });

  // Active sessions of the signed-in user (Profile > Security). `current` marks the session of this access token.
  router.get('/sessions', authenticate, async (req, res) => {
    try {
      const list = await sessions.listSessions(req.user.userId);
      return res.json({ success: true, data: list.map((s) => ({ ...s, current: s.id === req.user.sid })) });
    } catch (error) {
      log.error('AUTH: list sessions error:', error.message);
      return res.status(500).json({ success: false, error: 'Could not load your sessions' });
    }
  });

  // Sign out every other session (the current one stays).
  router.delete('/sessions', authenticate, async (req, res) => {
    try {
      const ended = await sessions.revokeOtherSessions(req.user.userId, req.user.sid);
      return res.json({ success: true, data: { ended } });
    } catch (error) {
      log.error('AUTH: revoke other sessions error:', error.message);
      return res.status(500).json({ success: false, error: 'Could not sign out your other sessions' });
    }
  });

  router.delete('/sessions/:id', authenticate, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ success: false, error: 'Session not found' });
      if (req.params.id === req.user.sid) {
        return res.status(400).json({ success: false, error: 'This is the session you are using. Sign out from the user menu instead.' });
      }
      const ended = await sessions.revokeUserSession(req.user.userId, req.params.id);
      if (!ended) return res.status(404).json({ success: false, error: 'Session not found' });
      return res.json({ success: true });
    } catch (error) {
      log.error('AUTH: revoke session error:', error.message);
      return res.status(500).json({ success: false, error: 'Could not sign out that session' });
    }
  });

  router.post('/register', signupIpLimiter, async (req, res) => {
    const mode = getSignupMode(env);
    if (mode === 'invite_only') {
      return res.status(403).json({ success: false, code: 'SIGNUP_DISABLED', error: SIGNUP_DISABLED_MESSAGE });
    }

    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const password = body.password;
    const company = cleanText(body.company, 100);
    const fullName = cleanText(
      body.name ?? [cleanText(body.first_name, 100), cleanText(body.last_name, 100)].filter(Boolean).join(' '),
      200
    );

    // normalizeEmail only needs an "@" (it is also used to look accounts up at login); a new account needs a real-looking address
    const emailLooksValid = !!email && /^[^\s@<>;,"]+@[^\s@<>;,"]+\.[^\s@<>;,"]{2,}$/.test(email);
    if (!email || !emailLooksValid || !fullName || !company || company.length < 2) {
      return res.status(400).json({ success: false, error: 'Name, a valid email address and organization name are required.' });
    }
    // A new organization starts with the default tenant password policy.
    const weakPassword = validatePasswordAgainstPolicy(password, mergePolicy(null), { email, name: fullName });
    if (weakPassword) return res.status(400).json({ success: false, error: weakPassword });

    // Always pay the hashing cost first so "email already registered" is not detectable by timing.
    const passwordHash = await bcrypt.hash(password, bcryptRounds);

    // Sign-up profile: the plan picked on the pricing page (?plan=), team size and industry. Stored on the tenant.
    const requestedPlan = typeof body.plan === 'string' && /^[a-z0-9_-]{1,40}$/i.test(body.plan.trim()) ? body.plan.trim().toLowerCase() : null;
    const teamSize = TEAM_SIZES.includes(body.team_size) ? body.team_size : null;
    const industry = cleanText(body.industry, 80);

    // With SIGNUP_MODE=open the platform switch decides: on = the account exists at once, off = it waits in User approvals.
    // (first_user_bootstrap creates the platform's first administrator and is never queued.)
    const autoApprove = mode !== 'open' || await platformSettings.isEnabled('auto_approve_users', true);
    const received = () => res.status(201).json({
      success: true,
      message: autoApprove ? SIGNUP_RECEIVED_MESSAGE : SIGNUP_PENDING_MESSAGE,
      data: { status: autoApprove ? 'active' : 'pending_approval' },
    });

    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');

      let role = 'tenant_admin';
      if (mode === 'first_user_bootstrap') {
        // Serialise concurrent bootstrap attempts: exactly one caller can ever become the first user.
        await client.query("SELECT pg_advisory_xact_lock(hashtext('flowticket-signup-bootstrap'))");
        const count = await client.query('SELECT COUNT(*)::int AS n FROM users');
        if ((count.rows[0]?.n ?? 0) > 0) {
          await client.query('ROLLBACK');
          return res.status(403).json({ success: false, code: 'SIGNUP_DISABLED', error: SIGNUP_DISABLED_MESSAGE });
        }
        role = 'global_admin';
      }

      const existing = await client.query('SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1', [email]);
      if (existing.rows.length > 0) {
        await client.query('ROLLBACK');
        return received(); // generic: no enumeration
      }
      if (!autoApprove) {
        const waiting = await client.query("SELECT 1 FROM user_approvals WHERE LOWER(email) = $1 AND status = 'pending' LIMIT 1", [email]);
        if (waiting.rows.length > 0) {
          await client.query('ROLLBACK');
          return received();
        }
      }

      // The chosen plan, when it is an active catalog plan with a list price. "Contact sales" plans (Enterprise) start on
      // Free and keep the request in the tenant's settings so an administrator can follow up.
      let plan = { id: 'free', name: 'Free', price: 0, known: false };
      if (requestedPlan) {
        const found = await client.query('SELECT id, name, price_monthly, contact_sales FROM subscription_plans WHERE id = $1 AND is_active = true', [requestedPlan]);
        const row = found.rows[0];
        if (row && !row.contact_sales) plan = { id: row.id, name: row.name, price: row.price_monthly, known: true };
      }
      const profile = {
        // The first-run setup wizard opens for this organization's administrators until they finish or skip it
        // (src/components/enterprise/TenantOnboarding.tsx sets setup to 'done' or 'skipped'). Older tenants have no value and never see it.
        setup: 'pending',
        signup_profile: {
          team_size: teamSize, industry, requested_plan: requestedPlan, source: 'signup',
          ...(requestedPlan && requestedPlan !== plan.id ? { plan_note: 'The requested plan needs a conversation with sales; the organization started on Free.' } : {}),
        },
      };

      let domain = slugifyTenantDomain(company);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const taken = await client.query('SELECT 1 FROM tenants WHERE domain = $1 LIMIT 1', [domain]);
        if (taken.rows.length === 0) break;
        domain = `${slugifyTenantDomain(company).slice(0, 33)}-${crypto.randomBytes(3).toString('hex')}`;
      }

      const tenant = await client.query(
        'INSERT INTO tenants (name, domain, plan, settings) VALUES ($1, $2, $3, $4::jsonb) RETURNING id',
        [company, domain, plan.id, JSON.stringify(profile)]
      );
      if (plan.known) {
        await client.query(
          `INSERT INTO tenant_subscriptions (tenant_id, plan_id, plan_name, billing_cycle, price_per_month, status)
           VALUES ($1, $2, $3, 'monthly', $4, 'active')`,
          [tenant.rows[0].id, plan.id, plan.name, plan.price]
        );
      }

      if (autoApprove) {
        const user = await client.query(
          `INSERT INTO users (email, name, password_hash, is_active, email_verified)
           VALUES ($1, $2, $3, true, false) RETURNING id`,
          [email, fullName, passwordHash]
        );
        await client.query(
          'INSERT INTO tenant_memberships (user_id, tenant_id, role) VALUES ($1, $2, $3)',
          [user.rows[0].id, tenant.rows[0].id, role]
        );
      } else {
        // No account yet: User approvals shows the request, approving it creates the user and e-mails a set-password link.
        await client.query(
          `INSERT INTO user_approvals (name, email, company, tenant_id, requested_role, plan, status)
           VALUES ($1, $2, $3, $4, 'tenant_admin', $5, 'pending')`,
          [fullName, email, company, tenant.rows[0].id, plan.id]
        );
      }

      await client.query('COMMIT');
      log.log?.(`AUTH: sign-up completed (${mode}, ${autoApprove ? `role ${role}` : 'pending approval'}, plan ${plan.id})`);
      return received();
    } catch (error) {
      try { await client?.query('ROLLBACK'); } catch { /* connection already gone */ }
      if (error?.code === '23505') return received(); // lost a race on a unique key: same generic answer
      log.error('AUTH: register error:', error.message);
      return res.status(500).json({ success: false, error: 'Sign-up failed. Please try again later.' });
    } finally {
      client?.release();
    }
  });

  router.post('/forgot-password', forgotIpLimiter, forgotEmailLimiter, async (req, res) => {
    const email = normalizeEmail(req.body?.email);

    // Identical response whether or not the account exists; the work happens after it is sent.
    res.status(202).json({ success: true, message: FORGOT_PASSWORD_MESSAGE });
    if (!email) return;

    try {
      const found = await pool.query(
        'SELECT id, email, name FROM users WHERE LOWER(email) = $1 AND is_active = true LIMIT 1',
        [email]
      );
      const user = found.rows[0];
      if (!user) return;

      const base = (env.PASSWORD_RESET_URL_BASE || env.APP_URL || env.FRONTEND_URL
        || (jwtConfig.isProductionLike(env) ? '' : 'http://localhost:5173')).replace(/\/+$/, '');
      if (!base) {
        log.error('AUTH: password reset requested but APP_URL / FRONTEND_URL is not configured; no email sent');
        return;
      }

      const token = crypto.randomBytes(32).toString('base64url');
      // Only the newest link is valid: retire earlier unused ones.
      await pool.query('UPDATE auth_password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL', [user.id]);
      await pool.query(
        `INSERT INTO auth_password_resets (user_id, token_hash, expires_at, requested_ip)
         VALUES ($1, $2, NOW() + ($3 || ' seconds')::interval, $4)`,
        [user.id, sha256(token), String(PASSWORD_RESET_TTL_SECONDS), req.ip || null]
      );

      // The token travels in the URL fragment: it is never sent to servers, proxies or Referer headers.
      const link = `${base}/reset-password#token=${token}`;
      const result = mailer
        ? await sendPasswordResetEmail(mailer, { to: user.email, name: user.name, link, ttlMinutes: PASSWORD_RESET_TTL_SECONDS / 60 })
        : { success: false, code: 'EMAIL_NOT_CONFIGURED' };

      if (!result?.success) {
        log.warn(`AUTH: password reset email not delivered (${result?.code || result?.error || 'unknown reason'})`);
        // Development convenience only: never log a reset link in any other environment.
        if ((env.NODE_ENV || '').toLowerCase() === 'development') {
          log.warn(`AUTH [development only] password reset link for ${user.email}: ${link}`);
        }
      }
    } catch (error) {
      log.error('AUTH: forgot-password error:', error.message);
    }
  });

  router.post('/reset-password', resetIpLimiter, async (req, res) => {
    const invalid = () => res.status(400).json({ success: false, error: 'This reset link is invalid or has expired.' });
    try {
      const { token, password } = req.body || {};
      if (typeof token !== 'string' || token.length < 20 || token.length > 256) return invalid();
      if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          error: `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
        });
      }

      // Peek first (without consuming) so a password that breaks the tenant policy does not burn the link.
      const pending = await pool.query(
        `SELECT user_id FROM auth_password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()`,
        [sha256(token)]
      );
      const target = pending.rows[0];
      if (!target) return invalid();
      const account = await pool.query('SELECT email, name, password_hash FROM users WHERE id = $1 AND is_active = true', [target.user_id]);
      if (account.rows.length === 0) return invalid();
      const policyError = await checkNewPassword({
        pool, policyStore, userId: target.user_id, password,
        context: { email: account.rows[0].email, name: account.rows[0].name },
        compare: (plain, hash) => bcrypt.compare(plain, hash),
      });
      if (policyError) return res.status(400).json({ success: false, error: policyError });

      // Single use: the first caller atomically consumes the token.
      const consumed = await pool.query(
        `UPDATE auth_password_resets
            SET used_at = NOW()
          WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
        RETURNING user_id`,
        [sha256(token)]
      );
      const row = consumed.rows[0];
      if (!row) return invalid();

      const hash = await bcrypt.hash(password, bcryptRounds);
      const updated = await pool.query(
        'UPDATE users SET password_hash = $1 WHERE id = $2 AND is_active = true RETURNING id',
        [hash, row.user_id]
      );
      if (updated.rows.length === 0) return invalid();
      await rememberPasswordHash(pool, row.user_id, account.rows[0].password_hash).catch((e) => log.warn?.('AUTH: password history not recorded:', e.message));

      // Every session of the account ends: refresh tokens, and all access tokens issued before now.
      await pool.query(
        'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
        [row.user_id]
      );
      await pool.query(
        `INSERT INTO auth_revoked_tokens (jti, user_id, expires_at, revoked_at)
         VALUES ($1, $2, NOW() + ($3 || ' seconds')::interval, NOW())
         ON CONFLICT (jti) DO UPDATE SET expires_at = EXCLUDED.expires_at, revoked_at = NOW()`,
        [`uid:${row.user_id}`, row.user_id, String(SESSION_MARKER_TTL_SECONDS)]
      );
      // Any other outstanding reset links for the account are void too.
      await pool.query('UPDATE auth_password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL', [row.user_id]);

      return res.json({ success: true, message: 'Your password has been changed. Please sign in.' });
    } catch (error) {
      log.error('AUTH: reset-password error:', error.message);
      return res.status(500).json({ success: false, error: 'Password reset failed' });
    }
  });

  registerTwoFactorRoutes(router, {
    pool, jwt, bcrypt, jwtConfig, env, log, sessions, authenticate, authenticateOrEnroll, limiterBase, sha256, sendDenial,
  });

  router.get('/verify', authenticate, (req, res) => {
    const { userId, email, role, tenantId, jti, sid, exp, iat } = req.user;
    res.json({
      success: true,
      valid: true,
      user: { userId, email, role, tenantId, jti, sid, exp, iat, effectiveTenantId: req.effectiveTenantId },
    });
  });

  return router;
}
