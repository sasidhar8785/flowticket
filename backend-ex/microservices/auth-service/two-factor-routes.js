/**
 * Two-factor authentication (TOTP) routes of the auth-service, mounted by auth-router.js.
 *
 *   GET  /2fa/status     (auth)    is 2FA enabled / pending, backup codes left
 *   POST /2fa/setup      (auth or enrollment token)  new pending secret (stored AES-256-GCM encrypted) -> otpauth URI + base32 secret
 *   POST /2fa/verify     (auth or enrollment token)  confirm a code -> enabled, returns 10 single-use backup codes ONCE;
 *                        with an enrollment token (tenant requires two-factor) it also returns the session

 *   POST /2fa/disable    (auth)    current password + a valid TOTP/backup code; ends the other sessions
 *   POST /2fa/login      (public)  mfa_token (from /login or Google SSO) + code -> access + refresh token
 *
 * Security properties:
 *  - Secrets are encrypted with TWO_FACTOR_ENCRYPTION_KEY; without a usable key (outside development/test)
 *    2FA cannot be enabled and users that already have it cannot sign in (fail closed).
 *  - A TOTP step can be used once per user (atomic last_used_step), +/-1 step tolerance.
 *  - Backup codes: stored as hashes, single use (atomic used_at).
 *  - Guessing is throttled per user in the database (an attempt is reserved atomically BEFORE the code is
 *    checked, so parallel requests cannot exceed the limit) and per IP; the login challenge dies after
 *    5 wrong codes. Failures answer with one generic message.
 *  - The mfa_token is signed with a derived secret (never valid as an access token), expires after 5 minutes
 *    and is consumed atomically on success.
 */
import rateLimit from 'express-rate-limit';
import { createRequire } from 'node:module';
import { verifyTotp } from '../../shared/totp.js';
import {
  BACKUP_CODE_COUNT,
  MFA_CHALLENGE_MAX_ATTEMPTS,
  buildOtpauthUri,
  decryptSecret,
  encryptSecret,
  generateBackupCodes,
  generateTotpSecret,
  getTwoFactorKey,
  hashBackupCode,
  parseSecondFactor,
  verifyMfaChallengeToken,
} from '../../shared/two-factor.js';

export const TWO_FACTOR_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS user_two_factor (
     user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     secret_encrypted TEXT NOT NULL,
     status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'enabled')),
     last_used_step BIGINT,
     failed_attempts INTEGER NOT NULL DEFAULT 0,
     locked_until TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     enabled_at TIMESTAMPTZ,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS user_two_factor_backup_codes (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     code_hash VARCHAR(64) NOT NULL,
     used_at TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     UNIQUE (user_id, code_hash)
   )`,
  'CREATE INDEX IF NOT EXISTS idx_user_two_factor_backup_codes_user ON user_two_factor_backup_codes(user_id)',
  `CREATE TABLE IF NOT EXISTS auth_mfa_challenges (
     id UUID PRIMARY KEY,
     user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     attempts INTEGER NOT NULL DEFAULT 0,
     expires_at TIMESTAMPTZ NOT NULL,
     consumed_at TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  'CREATE INDEX IF NOT EXISTS idx_auth_mfa_challenges_user ON auth_mfa_challenges(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_auth_mfa_challenges_expires ON auth_mfa_challenges(expires_at)',
  'ALTER TABLE auth_mfa_challenges ADD COLUMN IF NOT EXISTS tenant_id UUID', // migration 120
];

// Sign-in metrics (auth_attempts_total{method="mfa"}): shared/business-metrics.cjs
const { businessMetrics } = createRequire(import.meta.url)('../../shared/business-metrics.cjs');

const GENERIC_CODE_ERROR = 'Invalid or expired verification code';
const BAD_CODE_ERROR = 'That code is not valid. Check your authenticator app and try again.';
const BAD_DISABLE_ERROR = 'The password or code is not correct.';
const TOO_MANY = 'Too many attempts. Try again in a few minutes.';
const NOT_CONFIGURED = {
  success: false,
  code: 'TWO_FACTOR_NOT_CONFIGURED',
  error: 'Two-step verification is not available on this server. An administrator must set TWO_FACTOR_ENCRYPTION_KEY.',
};

export function registerTwoFactorRoutes(router, { pool, jwt, bcrypt, jwtConfig, env, log, sessions, authenticate, authenticateOrEnroll = authenticate, limiterBase, sendDenial = null }) {
  const maxFailures = Math.max(3, parseInt(env.TWO_FACTOR_MAX_FAILURES || '5', 10) || 5);
  const lockoutSeconds = Math.max(30, parseInt(env.TWO_FACTOR_LOCKOUT_SECONDS || '300', 10) || 300);
  const issuer = String(env.TWO_FACTOR_ISSUER || 'FlowTicket').replace(/[:\u0000-\u001f]/g, '').slice(0, 60) || 'FlowTicket';

  const noStore = (res) => res.set('Cache-Control', 'no-store');
  const userKey = (req) => `2fa:${req.user?.userId || req.ip || 'unknown'}`;

  const loginIpLimiter = rateLimit({
    ...limiterBase,
    handler: (req, res, next, options) => {
      businessMetrics.recordAuthAttempt('locked', 'mfa');
      res.status(options.statusCode).send(options.message);
    },
    max: parseInt(env.TWO_FACTOR_MAX_FAILURES_PER_IP || '20', 10),
    keyGenerator: (req) => req.ip || 'unknown',
  });
  const failureLimiter = rateLimit({
    ...limiterBase,
    max: parseInt(env.TWO_FACTOR_MAX_FAILURES_PER_USER_WINDOW || '15', 10),
    keyGenerator: userKey,
  });
  const setupLimiter = rateLimit({
    ...limiterBase,
    skipSuccessfulRequests: false,
    max: 10,
    keyGenerator: userKey,
  });

  // ---------- building blocks ----------
  const loadFactor = async (userId) => {
    const r = await pool.query(
      'SELECT secret_encrypted, status, last_used_step FROM user_two_factor WHERE user_id = $1',
      [userId]
    );
    return r.rows[0] || null;
  };

  /**
   * Atomically reserves one verification attempt. Returns false while the user is locked out. The attempt
   * that reaches the limit still runs but starts the lock-out, so parallel requests cannot out-guess it.
   */
  const reserveAttempt = async (userId) => {
    const r = await pool.query(
      `UPDATE user_two_factor
          SET failed_attempts = CASE WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1 ELSE failed_attempts + 1 END,
              locked_until = CASE WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1 ELSE failed_attempts + 1 END) >= $2
                                  THEN NOW() + ($3 || ' seconds')::interval ELSE NULL END,
              updated_at = NOW()
        WHERE user_id = $1 AND (locked_until IS NULL OR locked_until <= NOW())
      RETURNING failed_attempts`,
      [userId, maxFailures, String(lockoutSeconds)]
    );
    return r.rows.length > 0;
  };

  const clearFailures = (userId) =>
    pool.query('UPDATE user_two_factor SET failed_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE user_id = $1', [userId]);

  /** Checks a TOTP code (replay protected) or - when allowed - a backup code. Consumes what it accepts. */
  async function verifyFactor({ userId, factor, input, key, allowBackup }) {
    const parsed = parseSecondFactor(input);
    if (!parsed) return { ok: false };

    if (parsed.type === 'backup') {
      if (!allowBackup) return { ok: false };
      const used = await pool.query(
        `UPDATE user_two_factor_backup_codes SET used_at = NOW()
          WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id`,
        [userId, hashBackupCode(userId, parsed.code)]
      );
      return { ok: used.rows.length > 0, backup: used.rows.length > 0 };
    }

    let secret;
    try {
      secret = decryptSecret(factor.secret_encrypted, key, userId);
    } catch (error) {
      log.error('AUTH: could not decrypt a two-factor secret (wrong TWO_FACTOR_ENCRYPTION_KEY?):', error.message);
      return { ok: false, unavailable: true };
    }
    const step = verifyTotp(secret, parsed.code);
    if (step === null) return { ok: false };
    // A step can be used once: atomically advance last_used_step, only forwards.
    const advanced = await pool.query(
      `UPDATE user_two_factor SET last_used_step = $2
        WHERE user_id = $1 AND (last_used_step IS NULL OR last_used_step < $2) RETURNING user_id`,
      [userId, step]
    );
    return { ok: advanced.rows.length > 0 };
  }

  const backupCodesRemaining = async (userId) => {
    const r = await pool.query(
      'SELECT COUNT(*)::int AS n FROM user_two_factor_backup_codes WHERE user_id = $1 AND used_at IS NULL',
      [userId]
    );
    return r.rows[0]?.n ?? 0;
  };

  // ---------- routes ----------
  router.get('/2fa/status', authenticate, async (req, res) => {
    try {
      const factor = await loadFactor(req.user.userId);
      noStore(res);
      return res.json({
        success: true,
        data: {
          available: getTwoFactorKey(env) !== null,
          enabled: factor?.status === 'enabled',
          pending: factor?.status === 'pending',
          backup_codes_remaining: factor?.status === 'enabled' ? await backupCodesRemaining(req.user.userId) : 0,
        },
      });
    } catch (error) {
      log.error('AUTH: 2fa status error:', error.message);
      return res.status(500).json({ success: false, error: 'Could not load two-step verification status' });
    }
  });

  router.post('/2fa/setup', authenticateOrEnroll, setupLimiter, async (req, res) => {
    try {
      const key = getTwoFactorKey(env);
      if (!key) return res.status(503).json(NOT_CONFIGURED);

      const userId = req.user.userId;
      const secret = generateTotpSecret();
      const saved = await pool.query(
        `INSERT INTO user_two_factor (user_id, secret_encrypted, status)
         VALUES ($1, $2, 'pending')
         ON CONFLICT (user_id) DO UPDATE
            SET secret_encrypted = EXCLUDED.secret_encrypted, last_used_step = NULL,
                failed_attempts = 0, locked_until = NULL, updated_at = NOW()
          WHERE user_two_factor.status <> 'enabled'
         RETURNING user_id`,
        [userId, encryptSecret(secret, key, userId)]
      );
      if (saved.rows.length === 0) {
        return res.status(409).json({ success: false, code: 'TWO_FACTOR_ALREADY_ENABLED', error: 'Two-step verification is already turned on. Turn it off first to set it up again.' });
      }

      noStore(res);
      return res.json({
        success: true,
        data: {
          otpauth_uri: buildOtpauthUri({ issuer, account: req.user.email || userId, secret }),
          secret,
          issuer,
          account: req.user.email || null,
        },
      });
    } catch (error) {
      log.error('AUTH: 2fa setup error:', error.message);
      return res.status(500).json({ success: false, error: 'Could not start two-step verification setup' });
    }
  });

  router.post('/2fa/verify', authenticateOrEnroll, failureLimiter, async (req, res) => {
    try {
      const key = getTwoFactorKey(env);
      if (!key) return res.status(503).json(NOT_CONFIGURED);

      const userId = req.user.userId;
      const factor = await loadFactor(userId);
      if (!factor || factor.status !== 'pending') {
        return res.status(409).json({ success: false, code: 'TWO_FACTOR_SETUP_REQUIRED', error: 'Start the setup first to get a new secret.' });
      }
      if (!(await reserveAttempt(userId))) return res.status(429).json({ success: false, error: TOO_MANY });

      const result = await verifyFactor({ userId, factor, input: req.body?.code, key, allowBackup: false });
      if (!result.ok) return res.status(400).json({ success: false, error: BAD_CODE_ERROR });

      const codes = generateBackupCodes(BACKUP_CODE_COUNT);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const enabled = await client.query(
          `UPDATE user_two_factor SET status = 'enabled', enabled_at = NOW(), failed_attempts = 0, locked_until = NULL, updated_at = NOW()
            WHERE user_id = $1 AND status = 'pending' RETURNING user_id`,
          [userId]
        );
        if (enabled.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({ success: false, code: 'TWO_FACTOR_SETUP_REQUIRED', error: 'Start the setup first to get a new secret.' });
        }
        await client.query('DELETE FROM user_two_factor_backup_codes WHERE user_id = $1', [userId]);
        await client.query(
          'INSERT INTO user_two_factor_backup_codes (user_id, code_hash) SELECT $1::uuid, UNNEST($2::text[])',
          [userId, codes.map((c) => hashBackupCode(userId, c.replace('-', '')))]
        );
        await client.query('UPDATE users SET two_factor_enabled = true WHERE id = $1', [userId]);
        await client.query('COMMIT');
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
        throw error;
      } finally {
        client.release();
      }

      const data = { enabled: true, backup_codes: codes };
      if (req.enrollment) {
        // Enrolment finished: the password (or SSO) sign-in that led here is now complete, so open the session.
        const user = await sessions.loadMembership(userId, req.enrollment.tenantId || null);
        if (!user) return res.status(401).json({ success: false, error: GENERIC_CODE_ERROR });
        const verdict = await sessions.evaluatePolicy(user, req);
        if (verdict.denial && sendDenial) return sendDenial(res, verdict.denial);
        pool.query('UPDATE users SET last_login = NOW() WHERE id = $1', [userId]).catch(() => {});
        const session = await sessions.startSession(user, req, verdict.policy);
        data.session = { user: session.user, accessToken: session.accessToken, refreshToken: session.refreshToken };
      }

      noStore(res);
      return res.json({ success: true, data });
    } catch (error) {
      log.error('AUTH: 2fa verify error:', error.message);
      return res.status(500).json({ success: false, error: 'Could not turn on two-step verification' });
    }
  });

  router.post('/2fa/disable', authenticate, failureLimiter, async (req, res) => {
    try {
      const key = getTwoFactorKey(env);
      if (!key) return res.status(503).json(NOT_CONFIGURED);

      const userId = req.user.userId;
      const factor = await loadFactor(userId);
      if (!factor || factor.status !== 'enabled') {
        return res.status(409).json({ success: false, code: 'TWO_FACTOR_NOT_ENABLED', error: 'Two-step verification is not turned on.' });
      }
      if (!(await reserveAttempt(userId))) return res.status(429).json({ success: false, error: TOO_MANY });

      const password = req.body?.password;
      const found = await pool.query('SELECT password_hash FROM users WHERE id = $1 AND is_active = true', [userId]);
      const row = found.rows[0];
      if (!row) return res.status(400).json({ success: false, error: BAD_DISABLE_ERROR });

      // Accounts without a local password (Google sign-in only) cannot supply one; for them the code alone is required.
      let passwordOk = true;
      if (row.password_hash) {
        const valid = typeof password === 'string' && password.length > 0 && password.length <= 1024;
        passwordOk = (await bcrypt.compare(valid ? password : 'x', row.password_hash)) && valid;
      }
      // The code is only consumed once the password is right.
      const result = passwordOk
        ? await verifyFactor({ userId, factor, input: req.body?.code, key, allowBackup: true })
        : { ok: false };
      if (!result.ok) return res.status(400).json({ success: false, error: BAD_DISABLE_ERROR });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM user_two_factor WHERE user_id = $1', [userId]);
        await client.query('DELETE FROM user_two_factor_backup_codes WHERE user_id = $1', [userId]);
        await client.query('UPDATE users SET two_factor_enabled = false, two_factor_secret = NULL WHERE id = $1', [userId]);
        await client.query('COMMIT');
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
        throw error;
      } finally {
        client.release();
      }

      // Turning the second factor off ends every OTHER session; the current one stays signed in.
      const sessionsToEnd = await pool.query(
        `SELECT DISTINCT family_id FROM auth_refresh_tokens
          WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR family_id <> $2::uuid)`,
        [userId, req.user.sid || null]
      );
      for (const { family_id: familyId } of sessionsToEnd.rows) {
        await sessions.revokeSession(familyId, userId);
      }

      return res.json({ success: true, data: { enabled: false } });
    } catch (error) {
      log.error('AUTH: 2fa disable error:', error.message);
      return res.status(500).json({ success: false, error: 'Could not turn off two-step verification' });
    }
  });

  router.post('/2fa/login', loginIpLimiter, async (req, res) => {
    const generic = () => res.status(401).json({ success: false, error: GENERIC_CODE_ERROR });
    try {
      const challenge = verifyMfaChallengeToken({ jwt, jwtConfig, env, token: req.body?.mfa_token });
      if (!challenge) return generic();

      const key = getTwoFactorKey(env);
      if (!key) return res.status(503).json(NOT_CONFIGURED);

      const live = await pool.query(
        `SELECT user_id, attempts, tenant_id FROM auth_mfa_challenges
          WHERE id = $1 AND consumed_at IS NULL AND expires_at > NOW()`,
        [challenge.challengeId]
      );
      const row = live.rows[0];
      if (!row || row.user_id !== challenge.userId || row.attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) return generic();

      const userId = challenge.userId;
      const factor = await loadFactor(userId);
      if (!factor || factor.status !== 'enabled') return generic();
      if (!(await reserveAttempt(userId))) {
        businessMetrics.recordAuthAttempt('locked', 'mfa');
        return res.status(429).json({ success: false, error: TOO_MANY });
      }

      const result = await verifyFactor({ userId, factor, input: req.body?.code, key, allowBackup: true });
      if (!result.ok) {
        businessMetrics.recordAuthAttempt('mfa_failed', 'mfa');
        await pool.query('UPDATE auth_mfa_challenges SET attempts = attempts + 1 WHERE id = $1', [challenge.challengeId]);
        return generic();
      }

      // Single use: the first successful request atomically consumes the challenge.
      const consumed = await pool.query(
        `UPDATE auth_mfa_challenges SET consumed_at = NOW()
          WHERE id = $1 AND consumed_at IS NULL AND expires_at > NOW() AND attempts < $2 RETURNING user_id`,
        [challenge.challengeId, MFA_CHALLENGE_MAX_ATTEMPTS]
      );
      if (consumed.rows.length === 0) return generic();
      await clearFailures(userId);

      // A challenge started for a specific tenant (SSO) opens that tenant; otherwise the usual membership choice.
      const user = await sessions.loadMembership(userId, row.tenant_id || null);
      if (!user) return generic();
      const verdict = await sessions.evaluatePolicy(user, req);
      if (verdict.denial && sendDenial) return sendDenial(res, verdict.denial);

      pool.query('UPDATE users SET last_login = NOW() WHERE id = $1', [userId]).catch(() => {});
      const session = await sessions.startSession(user, req, verdict.policy);
      businessMetrics.recordAuthAttempt('success', 'mfa');
      const data = { user: session.user, accessToken: session.accessToken, refreshToken: session.refreshToken };
      if (result.backup) data.backup_codes_remaining = await backupCodesRemaining(userId);

      noStore(res);
      return res.json({ success: true, data });
    } catch (error) {
      log.error('AUTH: 2fa login error:', error.message);
      return res.status(500).json({ success: false, error: 'Authentication service error' });
    }
  });
}
