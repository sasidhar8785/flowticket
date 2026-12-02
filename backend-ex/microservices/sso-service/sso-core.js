/**
 * Database / session logic of the SSO service (Google sign-in), separated from server.js (Express, Passport
 * and the network) so it can be unit tested without PostgreSQL.
 *
 * Schema rules (users has NO tenant_id / role / refresh_token columns):
 *  - tenant + role come from tenant_memberships, picked exactly like the auth-service password login does
 *    (global_admin first, then the oldest membership) - see session-store.js#loadMembership.
 *  - sessions are the auth-service's: an access token with jti + sid and a rotating, hashed refresh token in
 *    auth_refresh_tokens, so /api/auth/refresh, logout and token revocation behave identically for SSO users.
 *  - the only SSO-specific column is users.google_id (unique, nullable; migration 093).
 *  - a user with two-factor enabled does not get a session here: the callback hands the browser an mfa_token
 *    that must be exchanged with POST /api/auth/2fa/login.
 *  - the tenant security policy applies exactly like at password login (session-store.js#evaluatePolicy): a
 *    blocked address ends in an error, a required-but-missing second factor yields an enrollment token.
 */
import { createSessionStore } from '../auth-service/session-store.js';
import { isTwoFactorEnabled, issueMfaChallenge, issueMfaEnrollmentToken } from '../../shared/two-factor.js';
import { createRequire } from 'node:module';

// Sign-in metrics (auth_attempts_total{method="sso"}): shared/business-metrics.cjs
const { businessMetrics, init: initMetrics } = createRequire(import.meta.url)('../../shared/business-metrics.cjs');
initMetrics.auth();

export const SSO_SCHEMA_SQL = [
  'ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id VARCHAR(255)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id) WHERE google_id IS NOT NULL',
];

export const PUBLIC_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'proton.me', 'protonmail.com',
]);

export function parseSsoPolicy(env = process.env) {
  return {
    allowedDomains: (env.SSO_ALLOWED_DOMAINS || '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean),
    autoProvision: env.SSO_AUTO_PROVISION === 'true',
  };
}

/** Public, secret-free view for the login screen: which sign-in buttons to show. */
export function publicProviders(env = process.env, { oidc = false } = {}) {
  return { google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), oidc };
}

export function createSsoCore({ pool, jwt, jwtConfig, env = process.env, log = console }) {
  const sessions = createSessionStore({ pool, jwt, jwtConfig, env, log });
  const policy = parseSsoPolicy(env);
  const reject = (message) => ({ ok: false, message });

  async function ensureSchema() {
    for (const sql of SSO_SCHEMA_SQL) await pool.query(sql);
  }

  /** Creates tenant (for a new domain) + user + membership in one transaction. */
  async function provisionUser({ email, name, googleId, avatarUrl }) {
    const domain = email.split('@')[1];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existingTenant = await client.query('SELECT id FROM tenants WHERE domain = $1', [domain]);
      let tenantId = existingTenant.rows[0]?.id;
      let role = 'viewer'; // joining a tenant that already exists: least privilege
      if (!tenantId) {
        const label = domain.split('.')[0];
        const created = await client.query(
          'INSERT INTO tenants (name, domain) VALUES ($1, $2) RETURNING id',
          [label.charAt(0).toUpperCase() + label.slice(1), domain]
        );
        tenantId = created.rows[0].id;
        role = 'tenant_admin'; // first person of a brand-new tenant administers it
      }
      const user = await client.query(
        `INSERT INTO users (email, name, google_id, avatar_url, is_active, email_verified)
         VALUES ($1, $2, $3, $4, true, true) RETURNING id`,
        [email, name || email.split('@')[0], googleId, avatarUrl || null]
      );
      await client.query(
        'INSERT INTO tenant_memberships (user_id, tenant_id, role) VALUES ($1, $2, $3)',
        [user.rows[0].id, tenantId, role]
      );
      await client.query('COMMIT');
      log.log?.(`SSO: provisioned a new account (role ${role})`);
      return user.rows[0].id;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Maps a verified Google profile to a local account. Returns {ok:true, user} where user is the membership
   * row ({id, email, name, role, tenant_id}), or {ok:false, message}.
   */
  async function resolveGoogleUser(profile) {
    const emailEntry = (profile.emails || [])[0];
    const email = emailEntry?.value?.toLowerCase();

    // Never trust an unverified address: it would allow taking over an existing account by e-mail match.
    const verified = emailEntry && (emailEntry.verified === true || emailEntry.verified === 'true');
    if (!email || !verified) return reject('Google account email is not verified');

    const domain = email.split('@')[1];
    if (policy.allowedDomains.length > 0 && !policy.allowedDomains.includes(domain)) {
      log.warn?.(`SSO: Google sign-in rejected for domain ${domain} (not in SSO_ALLOWED_DOMAINS)`);
      return reject('Email domain is not allowed');
    }
    const googleId = String(profile.id || '');
    if (!googleId) return reject('Google account has no id');
    const avatarUrl = profile.photos?.[0]?.value || null;

    let found = await pool.query(
      'SELECT id, google_id, is_active FROM users WHERE google_id = $1 OR LOWER(email) = $2 ORDER BY (google_id = $1) DESC NULLS LAST LIMIT 1',
      [googleId, email]
    );
    let userId = found.rows[0]?.id;

    if (found.rows[0]) {
      const row = found.rows[0];
      if (!row.is_active) return reject('This account is disabled');
      // The e-mail already belongs to an account linked to a DIFFERENT Google identity: do not re-link.
      if (row.google_id && row.google_id !== googleId) return reject('This account is linked to a different Google account');
      await pool.query(
        `UPDATE users
            SET google_id = COALESCE(google_id, $1), name = COALESCE(NULLIF(name, ''), $2),
                avatar_url = COALESCE($3, avatar_url), updated_at = NOW()
          WHERE id = $4`,
        [googleId, profile.displayName || email.split('@')[0], avatarUrl, userId]
      );
    } else {
      if (!policy.autoProvision) {
        log.warn?.(`SSO: no account for ${domain} user and SSO_AUTO_PROVISION is off`);
        return reject('No account exists for this email');
      }
      if (PUBLIC_MAIL_DOMAINS.has(domain) && policy.allowedDomains.length === 0) {
        // Auto-provisioning every gmail.com user into one shared "gmail" tenant would mix unrelated people.
        return reject('Public mail domains cannot be auto-provisioned');
      }
      try {
        userId = await provisionUser({ email, name: profile.displayName, googleId, avatarUrl });
      } catch (error) {
        if (error?.code === '23505') {
          // lost a race with a parallel first sign-in of the same person: use the winner's row
          found = await pool.query('SELECT id FROM users WHERE google_id = $1 OR LOWER(email) = $2 LIMIT 1', [googleId, email]);
          userId = found.rows[0]?.id;
          if (!userId) return reject('Could not create the account');
        } else {
          throw error;
        }
      }
    }

    const membership = await sessions.loadMembership(userId, null);
    if (!membership) return reject('This account does not belong to any workspace');
    return { ok: true, user: membership };
  }

  /**
   * Finishes an SSO sign-in (Google or OpenID Connect) for a resolved user:
   *   {type:'mfa', mfaToken}                    two-factor is enabled -> POST /api/auth/2fa/login must follow
   *   {type:'enroll', enrollmentToken}          the tenant requires two-factor and the user has none: the browser
   *                                             must enrol (POST /api/auth/2fa/setup + verify with this token)
   *   {type:'denied', code}                     tenant policy refuses this sign-in (e.g. IP_NOT_ALLOWED)
   *   {type:'session', accessToken, refreshToken, user}
   */
  async function completeLogin(user, req) {
    const verdict = await sessions.evaluatePolicy(user, req);
    if (verdict.denial) {
      businessMetrics.recordAuthAttempt('failure', 'sso');
      return { type: 'denied', code: verdict.denial };
    }
    businessMetrics.recordAuthAttempt('success', 'sso'); // the identity provider vouched for the user (a second factor may still follow)
    if (await isTwoFactorEnabled(pool, user.id)) {
      const mfaToken = await issueMfaChallenge({ pool, jwt, jwtConfig, env, userId: user.id, tenantId: user.tenant_id });
      return { type: 'mfa', mfaToken };
    }
    if (verdict.needsMfaEnrollment) {
      const enrollmentToken = issueMfaEnrollmentToken({ jwt, jwtConfig, env, userId: user.id, tenantId: user.tenant_id, email: user.email });
      return { type: 'enroll', enrollmentToken };
    }
    pool.query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id]).catch(() => {});
    const session = await sessions.startSession(user, req, verdict.policy);
    return { type: 'session', accessToken: session.accessToken, refreshToken: session.refreshToken, user: session.user };
  }

  /** Where the browser lands after the SSO round trip. Secrets travel in the URL fragment only. */
  function callbackRedirect(frontendUrl, result) {
    if (result.type === 'denied') {
      const code = result.code === 'IP_NOT_ALLOWED' ? 'sso_ip_not_allowed' : 'sso_failed';
      return `${frontendUrl}/login?error=${code}`;
    }
    let params;
    if (result.type === 'mfa') params = { mfa_required: '1', mfa_token: result.mfaToken };
    else if (result.type === 'enroll') params = { mfa_enrollment_required: '1', enrollment_token: result.enrollmentToken };
    else params = { token: result.accessToken, refresh: result.refreshToken };
    return `${frontendUrl}/auth/callback#${new URLSearchParams(params).toString()}`;
  }

  /** Profile for the bearer of an auth-service access token (role + tenant from the token's membership). */
  async function loadProfile(userId, tenantId) {
    const membership = await sessions.loadMembership(userId, tenantId || null);
    if (!membership) return null;
    const extra = await pool.query('SELECT avatar_url, last_login FROM users WHERE id = $1', [userId]);
    return { ...membership, avatar_url: extra.rows[0]?.avatar_url ?? null, last_login: extra.rows[0]?.last_login ?? null };
  }

  return {
    sessions,
    policy,
    ensureSchema,
    resolveGoogleUser,
    completeLogin,
    callbackRedirect,
    loadProfile,
  };
}
