/**
 * Session primitives of the auth-service (access-token signing, rotating refresh tokens, session
 * revocation, tenant membership lookup), extracted so that every sign-in path - password login, the
 * second-factor step and Google SSO (sso-service) - issues and revokes sessions exactly the same way.
 *
 * Tables: auth_refresh_tokens / auth_revoked_tokens (migration 021). Dependency injected, no Express.
 */
import crypto from 'crypto';
import {
  computeSessionLifetimes,
  createPolicyStore,
  durationToSeconds,
  isIpAllowed,
} from '../../shared/security-policy.js';
import { getTwoFactorKey, isTwoFactorEnabled } from '../../shared/two-factor.js';
import { createRequire } from 'node:module';

const { businessMetrics } = createRequire(import.meta.url)('../../shared/business-metrics.cjs');

/** Counts a session operation in auth_token_operations_total (a null / denied result or a throw is a failure). */
const counted = (operation, fn) => async (...args) => {
  let out;
  try {
    out = await fn(...args);
  } catch (error) {
    businessMetrics.recordTokenOperation(operation, 'failure');
    throw error;
  }
  businessMetrics.recordTokenOperation(operation, out === null || out?.denied ? 'failure' : 'success');
  return out;
};

export const REFRESH_REUSE_GRACE_SECONDS = 10; // tolerate parallel refreshes from one browser
export const SESSION_MARKER_TTL_SECONDS = 24 * 60 * 60;

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

/** Why a sign-in / refresh was refused by the tenant security policy (not by bad credentials). */
export const POLICY_DENIAL = Object.freeze({
  IP_NOT_ALLOWED: 'IP_NOT_ALLOWED',
  MFA_ENROLLMENT_REQUIRED: 'MFA_ENROLLMENT_REQUIRED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
});

export function createSessionStore({ pool, jwt, jwtConfig, env = process.env, log = console, policyStore = createPolicyStore({ pool, log }) }) {
  const secret = jwtConfig.getJwtSecret(env); // throws in production if unsafe
  const refreshTtlSeconds = Math.max(
    300,
    parseInt(env.REFRESH_TOKEN_TTL_SECONDS || String(7 * 24 * 60 * 60), 10) || 7 * 24 * 60 * 60
  );

  const accessTtlSeconds = durationToSeconds(env.JWT_EXPIRES_IN || '15m');

  /** `expiresInSeconds` lets the tenant policy shorten the platform default (JWT_EXPIRES_IN). */
  function signAccessToken(user, sid, expiresInSeconds) {
    const payload = {
      userId: user.id,
      email: user.email,
      role: user.role,
      tenantId: user.tenant_id,
      sid,
      jti: crypto.randomUUID(),
    };
    const overrides = expiresInSeconds ? { expiresIn: expiresInSeconds } : {};
    return jwt.sign(payload, secret, jwtConfig.getSignOptions(overrides, env));
  }

  async function issueRefreshToken({ userId, tenantId, familyId, req, ttlSeconds = refreshTtlSeconds, sessionStartedAt = null }) {
    const token = crypto.randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO auth_refresh_tokens (user_id, tenant_id, family_id, token_hash, expires_at, ip_address, user_agent, session_started_at)
       VALUES ($1, $2, $3, $4, NOW() + ($5 || ' seconds')::interval, $6, $7, COALESCE($8::timestamptz, NOW()))`,
      [
        userId,
        tenantId || null,
        familyId,
        sha256(token),
        String(ttlSeconds),
        req?.ip || null,
        String(req?.headers?.['user-agent'] || '').slice(0, 255),
        sessionStartedAt,
      ]
    );
    return token;
  }

  /**
   * Tenant policy gate shared by every sign-in path and by refresh.
   * Returns {policy, denial} where denial is a POLICY_DENIAL code, or null when the user may proceed. Global
   * admins are exempt from the IP allowlist (a mistyped list can never lock the platform administrator out).
   * `needsMfaEnrollment` is reported separately: sign-in answers it with an enrollment token, refresh refuses.
   */
  async function evaluatePolicy(user, req) {
    const policy = await policyStore.get(user.tenant_id);
    if (user.role !== 'global_admin' && !isIpAllowed(req?.ip, policy.ip_whitelist)) {
      return { policy, denial: POLICY_DENIAL.IP_NOT_ALLOWED, needsMfaEnrollment: false };
    }
    let needsMfaEnrollment = false;
    if (policy.two_factor_required) {
      if (!getTwoFactorKey(env)) {
        log.warn?.('AUTH: tenant requires two-factor but TWO_FACTOR_ENCRYPTION_KEY is not configured; not enforcing it');
      } else {
        needsMfaEnrollment = !(await isTwoFactorEnabled(pool, user.id));
      }
    }
    return { policy, denial: null, needsMfaEnrollment };
  }

  async function revokeSession(familyId, userId) {
    await pool.query(
      'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL',
      [familyId]
    );
    // Marker consumed by shared/token-revocation.js: kills every access token of the session.
    await pool.query(
      `INSERT INTO auth_revoked_tokens (jti, user_id, expires_at)
       VALUES ($1, $2, NOW() + ($3 || ' seconds')::interval)
       ON CONFLICT (jti) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
      [`sid:${familyId}`, userId || null, String(SESSION_MARKER_TTL_SECONDS)]
    );
  }

  /**
   * The user's live sessions (refresh-token families that are neither revoked nor expired), newest activity first.
   * Every refresh issues a new token row of the same family, so the latest row carries the device / address the
   * session is currently used from; `lastUsedAt` is the latest refresh.
   */
  async function listSessions(userId) {
    const result = await pool.query(
      `SELECT family_id,
              MIN(COALESCE(session_started_at, created_at)) AS started_at,
              GREATEST(MAX(created_at), MAX(used_at)) AS last_used_at,
              MAX(expires_at) AS expires_at,
              (ARRAY_AGG(ip_address ORDER BY created_at DESC))[1] AS ip_address,
              (ARRAY_AGG(user_agent ORDER BY created_at DESC))[1] AS user_agent
         FROM auth_refresh_tokens
        WHERE user_id = $1
        GROUP BY family_id
       HAVING BOOL_AND(revoked_at IS NULL) AND MAX(expires_at) > NOW()
        ORDER BY GREATEST(MAX(created_at), MAX(used_at)) DESC`,
      [userId]
    );
    return result.rows.map((r) => ({
      id: r.family_id,
      startedAt: r.started_at,
      lastUsedAt: r.last_used_at || r.started_at,
      expiresAt: r.expires_at,
      ipAddress: r.ip_address || null,
      userAgent: r.user_agent || null,
    }));
  }

  /** Signs out one session of the user; false when it is not one of the user's live sessions. */
  async function revokeUserSession(userId, familyId) {
    const live = (await listSessions(userId)).find((s) => s.id === familyId);
    if (!live) return false;
    await revokeSession(familyId, userId);
    return true;
  }

  /** Signs out every session of the user except `keepFamilyId`; returns how many were ended. */
  async function revokeOtherSessions(userId, keepFamilyId) {
    const others = (await listSessions(userId)).filter((s) => s.id !== keepFamilyId);
    for (const s of others) await revokeSession(s.id, userId);
    return others.length;
  }

  /**
   * Tenant + role of a user, always from tenant_memberships (users have no tenant/role columns).
   * Without tenantId the same membership is picked as at password login: global_admin first, then oldest.
   */
  async function loadMembership(userId, tenantId) {
    const params = [userId];
    let tenantClause = '';
    if (tenantId) {
      params.push(tenantId);
      tenantClause = 'AND tm.tenant_id = $2';
    }
    const result = await pool.query(
      `SELECT u.id, u.email, u.name, u.password_hash, tm.role, tm.tenant_id
         FROM users u
         JOIN tenant_memberships tm ON tm.user_id = u.id
         JOIN tenants tn ON tn.id = tm.tenant_id
        WHERE u.id = $1 AND u.is_active = true AND (tn.is_active = true OR tm.role = 'global_admin') ${tenantClause}
        ORDER BY (tm.role = 'global_admin') DESC, tm.joined_at ASC NULLS LAST
        LIMIT 1`,
      params
    );
    return result.rows[0] || null;
  }

  function publicUser(user) {
    return { id: user.id, email: user.email, name: user.name, role: user.role, tenantId: user.tenant_id };
  }

  /** Starts a brand-new session (new refresh-token family) whose lifetimes follow the tenant policy. */
  async function startSession(user, req, policy = null) {
    const effective = policy || (await policyStore.get(user.tenant_id));
    const life = computeSessionLifetimes(effective, { startedAtMs: Date.now(), refreshTtlSeconds, accessTtlSeconds });
    const familyId = crypto.randomUUID();
    const refreshToken = await issueRefreshToken({ userId: user.id, tenantId: user.tenant_id, familyId, req, ttlSeconds: life.refreshTtlSeconds });
    const accessToken = signAccessToken(user, familyId, life.accessTtlSeconds);
    return { accessToken, refreshToken, familyId, user: publicUser(user) };
  }

  /**
   * Single-use refresh-token rotation with reuse detection (a replayed rotated token revokes the whole
   * session family). Returns {accessToken, refreshToken, user}, null when the token is not acceptable, or
   * {denied: POLICY_DENIAL.*} when the tenant security policy no longer allows this session (address not on the
   * allowlist, maximum session age reached, two-factor now required).
   */
  async function rotateRefreshToken(presented, req) {
    if (typeof presented !== 'string' || presented.length < 20 || presented.length > 256) return null;
    const tokenHash = sha256(presented);

    // Atomically consume the token: only one concurrent caller can win.
    const consumed = await pool.query(
      `UPDATE auth_refresh_tokens
          SET used_at = NOW()
        WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()
      RETURNING user_id, tenant_id, family_id, COALESCE(session_started_at, created_at) AS session_started_at`,
      [tokenHash]
    );

    let row = consumed.rows[0];

    if (!row) {
      const existing = await pool.query(
        `SELECT user_id, tenant_id, family_id, used_at, revoked_at, expires_at,
                COALESCE(session_started_at, created_at) AS session_started_at,
                (used_at IS NOT NULL AND used_at > NOW() - ($2 || ' seconds')::interval) AS within_grace,
                (expires_at > NOW()) AS unexpired
           FROM auth_refresh_tokens WHERE token_hash = $1`,
        [tokenHash, String(REFRESH_REUSE_GRACE_SECONDS)]
      );
      const old = existing.rows[0];
      if (!old || old.revoked_at || !old.unexpired) return null;

      if (old.used_at && old.within_grace) {
        // Parallel refresh from the same client: hand out a sibling token, keep the family.
        row = old;
      } else {
        // A rotated token was replayed outside the grace window: assume theft, kill the session.
        log.warn('AUTH: refresh token reuse detected, revoking session', { familyId: old.family_id });
        await revokeSession(old.family_id, old.user_id);
        return null;
      }
    }

    const user = await loadMembership(row.user_id, row.tenant_id);
    if (!user) {
      await revokeSession(row.family_id, row.user_id);
      return null;
    }

    // The tenant policy is re-read on every refresh: a tightened policy reaches running sessions within a minute.
    const verdict = await evaluatePolicy(user, req);
    const startedAtMs = new Date(row.session_started_at).getTime() || Date.now();
    const life = computeSessionLifetimes(verdict.policy, { startedAtMs, refreshTtlSeconds, accessTtlSeconds });
    if (life.expired) {
      await revokeSession(row.family_id, row.user_id);
      return { denied: POLICY_DENIAL.SESSION_EXPIRED };
    }
    if (verdict.denial) return { denied: verdict.denial }; // the session itself stays valid (another network may still use it)
    if (verdict.needsMfaEnrollment) {
      await revokeSession(row.family_id, row.user_id);
      return { denied: POLICY_DENIAL.MFA_ENROLLMENT_REQUIRED };
    }

    const refreshToken = await issueRefreshToken({
      userId: user.id,
      tenantId: user.tenant_id,
      familyId: row.family_id,
      req,
      ttlSeconds: life.refreshTtlSeconds,
      sessionStartedAt: new Date(startedAtMs).toISOString(),
    });
    const accessToken = signAccessToken(user, row.family_id, life.accessTtlSeconds);
    return { accessToken, refreshToken, user: publicUser(user) };
  }

  /** Revokes the access token (jti) and its whole session; a legacy token without sid logs the user out everywhere. */
  async function logoutToken({ jti, sid, userId, exp }) {
    if (jti) {
      await pool.query(
        `INSERT INTO auth_revoked_tokens (jti, user_id, expires_at)
         VALUES ($1, $2, to_timestamp($3))
         ON CONFLICT (jti) DO NOTHING`,
        [jti, userId, exp]
      );
    }
    if (sid) {
      await revokeSession(sid, userId);
    } else {
      await pool.query(
        'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
        [userId]
      );
    }
    // Opportunistic cleanup of expired markers.
    pool.query('DELETE FROM auth_revoked_tokens WHERE expires_at < NOW() - INTERVAL \'1 day\'').catch(() => {});
  }

  return {
    secret,
    signAccessToken,
    issueRefreshToken,
    revokeSession,
    loadMembership,
    publicUser,
    policyStore,
    evaluatePolicy,
    startSession: counted('issue', startSession),
    rotateRefreshToken: counted('refresh', rotateRefreshToken),
    logoutToken: counted('revoke', logoutToken),
    listSessions,
    revokeUserSession,
    revokeOtherSessions,
  };
}
