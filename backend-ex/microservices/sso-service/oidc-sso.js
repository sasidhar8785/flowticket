/**
 * Per-tenant OpenID Connect single sign-on: configuration store, authorization request / callback handling and
 * account resolution. Protocol primitives (discovery, PKCE, token exchange, ID token validation) live in
 * shared/oidc.js; session issuing / 2FA / tenant-policy handling is sso-core.js#completeLogin.
 *
 * Security rules (read before changing):
 *  - The client secret is stored AES-256-GCM encrypted with the tenant id as AAD (shared/secret-box.js) and is never
 *    returned by any endpoint.
 *  - state is random, stored hashed, single use, expires after 10 minutes and is bound to the browser that started
 *    the flow by an httpOnly cookie (an attacker cannot make a victim finish the attacker's login).
 *  - The ID token must be valid (signature, iss, aud, exp, nonce), and the e-mail must be verified unless the
 *    administrator turned that requirement off for a provider that never sends the flag (Entra ID).
 *  - Only addresses of the configured `allowed_domains` may sign in (at least one domain is mandatory).
 *  - Account linking: a returning (issuer, subject) always maps to the same user. A first sign-in is matched to an
 *    existing user by e-mail ONLY when that user is already a member of THIS tenant; a user of another tenant is never
 *    pulled into this tenant by its IdP. Platform administrators (global_admin) never sign in through a tenant IdP.
 *  - Auto-provisioning creates a password-less user with the configured default role (viewer or agent, never admin).
 */
import crypto from 'node:crypto';
import {
  OidcError,
  azureIssuer,
  buildAuthorizationUrl,
  discover,
  exchangeCode,
  pkcePair,
  profileFromClaims,
  randomToken,
  verifyIdToken,
} from '../../shared/oidc.js';
import { open as openSecret, seal as sealSecret, isSecretBoxConfigured } from '../../shared/secret-box.js';
import { PUBLIC_MAIL_DOMAINS } from './sso-core.js';

export const OIDC_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS tenant_sso_configs (
     tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
     protocol VARCHAR(10) NOT NULL DEFAULT 'oidc' CHECK (protocol = 'oidc'),
     enabled BOOLEAN NOT NULL DEFAULT false,
     provider_preset VARCHAR(20) NOT NULL DEFAULT 'generic',
     issuer TEXT NOT NULL,
     client_id TEXT NOT NULL,
     client_secret_encrypted TEXT NOT NULL,
     scopes TEXT NOT NULL DEFAULT 'openid email profile',
     allowed_domains TEXT[] NOT NULL DEFAULT '{}',
     default_role VARCHAR(20) NOT NULL DEFAULT 'viewer',
     auto_provision BOOLEAN NOT NULL DEFAULT false,
     require_verified_email BOOLEAN NOT NULL DEFAULT true,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_by UUID
   )`,
  'CREATE INDEX IF NOT EXISTS idx_tenant_sso_configs_domains ON tenant_sso_configs USING GIN (allowed_domains)',
  `CREATE TABLE IF NOT EXISTS user_sso_identities (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
     issuer TEXT NOT NULL,
     subject TEXT NOT NULL,
     email TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     last_login_at TIMESTAMPTZ,
     UNIQUE (tenant_id, issuer, subject),
     UNIQUE (tenant_id, user_id, issuer)
   )`,
  'CREATE INDEX IF NOT EXISTS idx_user_sso_identities_user ON user_sso_identities(user_id)',
  `CREATE TABLE IF NOT EXISTS sso_auth_requests (
     state_hash VARCHAR(64) PRIMARY KEY,
     tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
     binder_hash VARCHAR(64) NOT NULL,
     nonce VARCHAR(128) NOT NULL,
     code_verifier VARCHAR(128) NOT NULL,
     expires_at TIMESTAMPTZ NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  'CREATE INDEX IF NOT EXISTS idx_sso_auth_requests_expires ON sso_auth_requests(expires_at)',
];

export const OIDC_PRESETS = Object.freeze(['generic', 'azure', 'okta', 'keycloak', 'auth0', 'google']);
export const OIDC_DEFAULT_ROLES = Object.freeze(['viewer', 'agent']);
export const AUTH_REQUEST_TTL_SECONDS = 10 * 60;
export const BINDER_COOKIE = 'ft_oidc';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const safeEqualHex = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class ConfigError extends Error {
  constructor(message, status = 400, code = 'invalid_config') {
    super(message);
    this.name = 'ConfigError';
    this.status = status;
    this.code = code;
  }
}

export function createOidcSso({ pool, core, env = process.env, log = console, usageLimit = null }) {
  const sessions = core.sessions;

  async function ensureSchema() {
    for (const sql of OIDC_SCHEMA_SQL) await pool.query(sql);
  }

  /** The redirect URI to register at the identity provider (the gateway serves /auth/oidc/callback). */
  function redirectUri() {
    if (env.OIDC_REDIRECT_URI) return String(env.OIDC_REDIRECT_URI).trim();
    const base = String(env.PUBLIC_API_URL || env.API_URL || env.API_GATEWAY_URL || 'http://localhost:3080').replace(/\/+$/, '');
    return `${base}/auth/oidc/callback`;
  }

  // ---------- configuration ----------

  const rowToPublic = (row) => (row ? {
    configured: true,
    enabled: row.enabled,
    provider_preset: row.provider_preset,
    issuer: row.issuer,
    client_id: row.client_id,
    has_client_secret: Boolean(row.client_secret_encrypted),
    scopes: row.scopes,
    allowed_domains: row.allowed_domains || [],
    default_role: row.default_role,
    auto_provision: row.auto_provision,
    require_verified_email: row.require_verified_email,
    updated_at: row.updated_at,
  } : { configured: false, enabled: false });

  async function getPublicConfig(tenantId) {
    const r = await pool.query('SELECT * FROM tenant_sso_configs WHERE tenant_id = $1', [tenantId]);
    return {
      ...rowToPublic(r.rows[0]),
      redirect_uri: redirectUri(),
      encryption_configured: isSecretBoxConfigured(env),
      protocols: { oidc: true, saml: false },
    };
  }

  function resolveIssuer(input) {
    const preset = OIDC_PRESETS.includes(input.provider_preset) ? input.provider_preset : 'generic';
    if (preset === 'azure') {
      try { return { preset, issuer: azureIssuer(input.azure_tenant_id ?? input.issuer_tenant) }; } catch (e) {
        // allow re-saving with the already derived issuer URL
        const m = /^https:\/\/login\.microsoftonline\.com\/([^/]+)\/v2\.0$/i.exec(String(input.issuer || ''));
        if (m) return { preset, issuer: azureIssuer(m[1]) };
        throw new ConfigError(e.message);
      }
    }
    const issuer = String(input.issuer || '').trim();
    let url;
    try { url = new URL(issuer); } catch { throw new ConfigError('Enter the issuer URL, for example https://login.example.com/realms/acme.'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new ConfigError('The issuer must be a plain https URL without credentials, query or fragment.');
    }
    if (issuer.length > 512) throw new ConfigError('The issuer URL is too long.');
    return { preset, issuer };
  }

  function normalizeDomains(value) {
    const list = Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/);
    const domains = [...new Set(list.map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
    if (domains.length === 0) throw new ConfigError('Add at least one allowed e-mail domain (for example acme.com).');
    if (domains.length > 50) throw new ConfigError('At most 50 domains are allowed.');
    for (const d of domains) {
      if (!DOMAIN_RE.test(d)) throw new ConfigError(`"${d.slice(0, 60)}" is not a valid domain.`);
      if (PUBLIC_MAIL_DOMAINS.has(d)) throw new ConfigError(`${d} is a public mail domain and cannot be used for single sign-on.`);
    }
    return domains;
  }

  function normalizeScopes(value) {
    const list = String(value || 'openid email profile').split(/\s+/).filter(Boolean);
    if (!list.includes('openid')) list.unshift('openid');
    if (list.length > 10 || list.some((s) => !/^[A-Za-z0-9._:/-]{1,100}$/.test(s))) throw new ConfigError('The scopes are not valid.');
    return [...new Set(list)].join(' ');
  }

  /** Validates + saves. Enabling requires a working discovery. Returns the public config. */
  async function saveConfig(tenantId, userId, input) {
    if (!isSecretBoxConfigured(env)) {
      throw new ConfigError('Single sign-on cannot be configured: set SSO_ENCRYPTION_KEY (or INTEGRATION_ENCRYPTION_KEY) on the server.', 503, 'SSO_ENCRYPTION_NOT_CONFIGURED');
    }
    const existing = (await pool.query('SELECT * FROM tenant_sso_configs WHERE tenant_id = $1', [tenantId])).rows[0];
    const { preset, issuer } = resolveIssuer(input);
    const clientId = String(input.client_id || '').trim();
    if (!clientId || clientId.length > 255) throw new ConfigError('The client ID is required.');
    const secret = typeof input.client_secret === 'string' ? input.client_secret.trim() : '';
    if (!secret && !existing) throw new ConfigError('The client secret is required.');
    if (secret.length > 2048) throw new ConfigError('The client secret is too long.');
    const domains = normalizeDomains(input.allowed_domains);
    const defaultRole = input.default_role === undefined ? (existing?.default_role || 'viewer') : input.default_role;
    if (!OIDC_DEFAULT_ROLES.includes(defaultRole)) throw new ConfigError('The default role must be viewer or agent.');
    const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
    const enabled = bool(input.enabled, existing?.enabled ?? false);
    const autoProvision = bool(input.auto_provision, existing?.auto_provision ?? false);
    const requireVerified = bool(input.require_verified_email, existing?.require_verified_email ?? true);
    const scopes = normalizeScopes(input.scopes ?? existing?.scopes);

    const clash = await pool.query('SELECT tenant_id FROM tenant_sso_configs WHERE allowed_domains && $1::text[] AND tenant_id <> $2 LIMIT 1', [domains, tenantId]);
    if (clash.rows.length > 0) throw new ConfigError('One of these domains is already used by another organization.', 409, 'domain_in_use');

    if (enabled) {
      try { await discover(issuer, { useCache: false }); } catch (error) {
        if (error instanceof OidcError) throw new ConfigError(`Cannot enable single sign-on: ${error.message}`, 400, error.code);
        throw error;
      }
    }

    const sealed = secret ? sealSecret(secret, tenantId, env) : null;
    const r = await pool.query(
      `INSERT INTO tenant_sso_configs
         (tenant_id, enabled, provider_preset, issuer, client_id, client_secret_encrypted, scopes, allowed_domains,
          default_role, auto_provision, require_verified_email, updated_by)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, ''), $7, $8, $9, $10, $11, $12)
       ON CONFLICT (tenant_id) DO UPDATE SET
         enabled = EXCLUDED.enabled, provider_preset = EXCLUDED.provider_preset, issuer = EXCLUDED.issuer,
         client_id = EXCLUDED.client_id,
         client_secret_encrypted = COALESCE($6, tenant_sso_configs.client_secret_encrypted),
         scopes = EXCLUDED.scopes, allowed_domains = EXCLUDED.allowed_domains, default_role = EXCLUDED.default_role,
         auto_provision = EXCLUDED.auto_provision, require_verified_email = EXCLUDED.require_verified_email,
         updated_at = NOW(), updated_by = EXCLUDED.updated_by
       RETURNING *`,
      [tenantId, enabled, preset, issuer, clientId, sealed, scopes, domains, defaultRole, autoProvision, requireVerified, userId || null]
    );
    return { ...rowToPublic(r.rows[0]), redirect_uri: redirectUri(), encryption_configured: true, protocols: { oidc: true, saml: false } };
  }

  async function deleteConfig(tenantId) {
    await pool.query('DELETE FROM tenant_sso_configs WHERE tenant_id = $1', [tenantId]);
  }

  /** Discovery check for the settings page ("Test connection"); never throws for provider problems. */
  async function testConnection(input) {
    try {
      const { issuer } = resolveIssuer(input);
      const doc = await discover(issuer, { useCache: false });
      return {
        ok: true,
        issuer: doc.issuer,
        authorization_endpoint: doc.authorization_endpoint,
        token_endpoint: doc.token_endpoint,
        jwks_uri: doc.jwks_uri,
        signing_algorithms: doc.id_token_signing_alg_values_supported,
        pkce: true,
      };
    } catch (error) {
      if (error instanceof OidcError || error instanceof ConfigError) return { ok: false, code: error.code, message: error.message };
      throw error;
    }
  }

  // ---------- discovery of the tenant from what a user types ----------

  /** Tenant whose enabled SSO covers an e-mail address or a bare domain / tenant slug; null when none or ambiguous. */
  async function findTenant(emailOrDomain) {
    const raw = String(emailOrDomain || '').trim().toLowerCase();
    const domain = raw.includes('@') ? raw.split('@').pop() : raw;
    if (!domain || domain.length > 253 || !/^[a-z0-9.-]+$/.test(domain)) return null;
    const r = await pool.query(
      `SELECT c.tenant_id FROM tenant_sso_configs c WHERE c.enabled = true AND $1 = ANY(c.allowed_domains)
       UNION
       SELECT c.tenant_id FROM tenant_sso_configs c JOIN tenants t ON t.id = c.tenant_id
        WHERE c.enabled = true AND LOWER(t.domain) = $1`,
      [domain]
    );
    return r.rows.length === 1 ? r.rows[0].tenant_id : null;
  }

  async function anyEnabled() {
    if (!isSecretBoxConfigured(env)) return false;
    try {
      const r = await pool.query('SELECT 1 FROM tenant_sso_configs WHERE enabled = true LIMIT 1');
      return r.rows.length > 0;
    } catch { return false; }
  }

  // ---------- authorization request ----------

  async function loadEnabledConfig(tenantId) {
    if (!UUID_RE.test(String(tenantId || ''))) return null;
    const r = await pool.query('SELECT * FROM tenant_sso_configs WHERE tenant_id = $1 AND enabled = true', [tenantId]);
    return r.rows[0] || null;
  }

  /** Returns {url, binder}: send the browser to `url` and set the `binder` cookie. Throws OidcError / ConfigError. */
  async function startAuthorization({ tenantId, loginHint }) {
    const config = await loadEnabledConfig(tenantId);
    if (!config) throw new ConfigError('Single sign-on is not enabled for this organization.', 404, 'sso_not_configured');
    const doc = await discover(config.issuer);
    const state = randomToken(32);
    const nonce = randomToken(32);
    const binder = randomToken(32);
    const { verifier, challenge } = pkcePair();
    await pool.query(
      `INSERT INTO sso_auth_requests (state_hash, tenant_id, binder_hash, nonce, code_verifier, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + ($6 || ' seconds')::interval)`,
      [sha256(state), tenantId, sha256(binder), nonce, verifier, String(AUTH_REQUEST_TTL_SECONDS)]
    );
    pool.query("DELETE FROM sso_auth_requests WHERE expires_at < NOW() - INTERVAL '1 hour'").catch(() => {});
    const hint = typeof loginHint === 'string' && loginHint.includes('@') && loginHint.length <= 254 ? loginHint : undefined;
    const url = buildAuthorizationUrl({
      doc, clientId: config.client_id, redirectUri: redirectUri(), scope: config.scopes, state, nonce, challenge, loginHint: hint,
    });
    return { url, binder };
  }

  // ---------- account resolution ----------

  const reject = (code) => ({ ok: false, code });

  async function provision({ tenantId, issuer, profile, role }) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const user = await client.query(
        `INSERT INTO users (email, name, is_active, email_verified) VALUES ($1, $2, true, true) RETURNING id`,
        [profile.email, profile.name]
      );
      const userId = user.rows[0].id;
      await client.query('INSERT INTO tenant_memberships (user_id, tenant_id, role) VALUES ($1, $2, $3)', [userId, tenantId, role]);
      await client.query(
        `INSERT INTO user_sso_identities (user_id, tenant_id, issuer, subject, email, last_login_at) VALUES ($1, $2, $3, $4, $5, NOW())`,
        [userId, tenantId, issuer, profile.subject, profile.email]
      );
      await client.query('COMMIT');
      log.log?.(`SSO: provisioned an OIDC user (role ${role})`);
      return userId;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* connection gone */ }
      throw error;
    } finally {
      client.release();
    }
  }

  /** Maps a validated profile to a membership row of THIS tenant: {ok:true, user} or {ok:false, code}. */
  async function resolveUser(config, issuer, profile) {
    const tenantId = config.tenant_id;
    const linked = await pool.query(
      'SELECT user_id FROM user_sso_identities WHERE tenant_id = $1 AND issuer = $2 AND subject = $3',
      [tenantId, issuer, profile.subject]
    );
    let userId = linked.rows[0]?.user_id;
    let needsLink = false;

    if (!userId) {
      const found = await pool.query('SELECT id, is_active FROM users WHERE LOWER(email) = $1 LIMIT 1', [profile.email]);
      const row = found.rows[0];
      if (row) {
        if (!row.is_active) return reject('sso_no_access');
        // This user already has a different identity from the same provider: never silently re-link.
        const other = await pool.query('SELECT 1 FROM user_sso_identities WHERE tenant_id = $1 AND user_id = $2 AND issuer = $3', [tenantId, row.id, issuer]);
        if (other.rows.length > 0) return reject('sso_identity_conflict');
        userId = row.id;
        needsLink = true;
      } else {
        if (!config.auto_provision) return reject('sso_no_account');
        if (usageLimit) {
          const usage = await usageLimit(tenantId);
          if (usage && usage.allowed === false) return reject('sso_user_limit');
        }
        try {
          userId = await provision({ tenantId, issuer, profile, role: config.default_role });
        } catch (error) {
          if (error?.code !== '23505') throw error;
          const again = await pool.query('SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1', [profile.email]);
          userId = again.rows[0]?.id;
          if (!userId) return reject('sso_failed');
          needsLink = true;
        }
      }
    }

    // The user must belong to THIS tenant (a user of another tenant is never pulled in through this IdP).
    const membership = await sessions.loadMembership(userId, tenantId);
    if (!membership) return reject('sso_no_access');
    if (membership.role === 'global_admin') return reject('sso_admin_password_only');

    if (needsLink) {
      await pool.query(
        `INSERT INTO user_sso_identities (user_id, tenant_id, issuer, subject, email, last_login_at)
         VALUES ($1, $2, $3, $4, $5, NOW()) ON CONFLICT DO NOTHING`,
        [userId, tenantId, issuer, profile.subject, profile.email]
      );
    } else {
      pool.query('UPDATE user_sso_identities SET last_login_at = NOW(), email = $4 WHERE tenant_id = $1 AND issuer = $2 AND subject = $3',
        [tenantId, issuer, profile.subject, profile.email]).catch(() => {});
    }
    return { ok: true, user: membership };
  }

  // ---------- callback ----------

  /**
   * Finishes the round trip. Returns {ok:true, result} (result = sso-core completeLogin output) or {ok:false, code}
   * where code is a short identifier safe to put in the redirect URL.
   */
  async function handleCallback({ state, code, binder, req }) {
    const fail = (c, why) => { log.warn?.(`SSO: OIDC sign-in failed (${c}${why ? `: ${why}` : ''})`); return { ok: false, code: c }; };
    if (typeof state !== 'string' || typeof code !== 'string' || !state || !code || state.length > 512 || code.length > 4096) return fail('sso_failed', 'missing state or code');

    const consumed = await pool.query(
      `DELETE FROM sso_auth_requests WHERE state_hash = $1 AND expires_at > NOW()
       RETURNING tenant_id, binder_hash, nonce, code_verifier`,
      [sha256(state)]
    );
    const request = consumed.rows[0];
    if (!request) return fail('sso_failed', 'unknown or expired state');
    if (typeof binder !== 'string' || !safeEqualHex(sha256(binder), request.binder_hash)) return fail('sso_failed', 'browser binding mismatch');

    const config = await loadEnabledConfig(request.tenant_id);
    if (!config) return fail('sso_not_configured');

    try {
      const clientSecret = openSecret(config.client_secret_encrypted, config.tenant_id, env);
      const doc = await discover(config.issuer);
      const tokens = await exchangeCode({
        doc, clientId: config.client_id, clientSecret, code, redirectUri: redirectUri(), verifier: request.code_verifier,
      });
      const claims = await verifyIdToken(tokens.id_token, { doc, clientId: config.client_id, nonce: request.nonce });

      const profile = profileFromClaims(claims, { requireVerifiedEmail: config.require_verified_email });
      if (!profile.ok) return fail(profile.code);
      const domain = profile.email.split('@')[1];
      if (!(config.allowed_domains || []).includes(domain)) return fail('sso_domain_not_allowed', `domain ${domain}`);

      const resolved = await resolveUser(config, doc.issuer, profile);
      if (!resolved.ok) return fail(resolved.code);
      return { ok: true, result: await core.completeLogin(resolved.user, req) };
    } catch (error) {
      if (error instanceof OidcError) return fail('sso_failed', error.code);
      log.error?.('SSO: OIDC callback error:', error.message);
      return fail('sso_failed', 'internal error');
    }
  }

  return {
    ensureSchema,
    redirectUri,
    getPublicConfig,
    saveConfig,
    deleteConfig,
    testConnection,
    findTenant,
    anyEnabled,
    startAuthorization,
    handleCallback,
  };
}
