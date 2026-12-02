import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import jwtConfig from '../../../shared/jwt-config.cjs';
import { MockIdp } from '../../helpers/mock-idp.js';
import { _resetOidcCachesForTests } from '../../../shared/oidc.js';
import { createSsoCore } from '../../../microservices/sso-service/sso-core.js';
import { ConfigError, createOidcSso } from '../../../microservices/sso-service/oidc-sso.js';
import { verifyMfaEnrollmentToken, verifyMfaChallengeToken } from '../../../shared/two-factor.js';

const SECRET = 'k8Qz!rT3vL0pX9mB2nC7dF5gH1jW6yUe-aS4oI8uP';
const T1 = '10000000-0000-0000-0000-0000000000a1';
const T2 = '10000000-0000-0000-0000-0000000000a2';
const quiet = { error() {}, warn() {}, log() {} };
const REDIRECT = 'https://api.example.com/auth/oidc/callback';
const baseEnv = {
  NODE_ENV: 'production', JWT_SECRET: SECRET, SSO_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
  TWO_FACTOR_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'), OIDC_REDIRECT_URI: REDIRECT,
};
const req = (ip = '203.0.113.5') => ({ ip, headers: { 'user-agent': 'vitest' } });

/** In-memory stand-in for every query oidc-sso.js, sso-core.js and the session store issue. */
function fakePool({ users = [], memberships = [], tenants = [{ id: T1, domain: 'acme' }, { id: T2, domain: 'other' }] } = {}) {
  const s = {
    users, memberships, tenants, configs: new Map(), identities: [], authRequests: new Map(), policies: new Map(),
    twoFactor: new Set(), refresh: [], challenges: [], sql: [],
  };
  let seq = 100;
  const run = async (sql, params = []) => {
    const t = sql.replace(/\s+/g, ' ').trim();
    s.sql.push({ t, params });
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(t)) return { rows: [] };

    // configuration
    if (/^SELECT \* FROM tenant_sso_configs WHERE tenant_id = \$1 AND enabled = true/.test(t)) {
      const c = s.configs.get(params[0]); return { rows: c?.enabled ? [c] : [] };
    }
    if (/^SELECT \* FROM tenant_sso_configs WHERE tenant_id = \$1/.test(t)) { const c = s.configs.get(params[0]); return { rows: c ? [c] : [] }; }
    if (/^SELECT tenant_id FROM tenant_sso_configs WHERE allowed_domains &&/.test(t)) {
      const hit = [...s.configs.values()].find((c) => c.tenant_id !== params[1] && c.allowed_domains.some((d) => params[0].includes(d)));
      return { rows: hit ? [{ tenant_id: hit.tenant_id }] : [] };
    }
    if (/^INSERT INTO tenant_sso_configs/.test(t)) {
      const [tenantId, enabled, preset, issuer, clientId, sealed, scopes, domains, role, auto, requireVerified, by] = params;
      const prev = s.configs.get(tenantId);
      const row = {
        tenant_id: tenantId, enabled, provider_preset: preset, issuer, client_id: clientId,
        client_secret_encrypted: sealed ?? prev?.client_secret_encrypted ?? '', scopes, allowed_domains: domains,
        default_role: role, auto_provision: auto, require_verified_email: requireVerified, updated_by: by, updated_at: new Date(),
      };
      s.configs.set(tenantId, row);
      return { rows: [row] };
    }
    if (/^DELETE FROM tenant_sso_configs/.test(t)) { s.configs.delete(params[0]); return { rows: [] }; }
    if (/^SELECT c\.tenant_id FROM tenant_sso_configs c WHERE c\.enabled = true AND \$1 = ANY/.test(t)) {
      const ids = new Set();
      for (const c of s.configs.values()) {
        if (!c.enabled) continue;
        if (c.allowed_domains.includes(params[0])) ids.add(c.tenant_id);
        if (s.tenants.find((x) => x.id === c.tenant_id)?.domain === params[0]) ids.add(c.tenant_id);
      }
      return { rows: [...ids].map((tenant_id) => ({ tenant_id })) };
    }
    if (/^SELECT 1 FROM tenant_sso_configs WHERE enabled = true/.test(t)) return { rows: [...s.configs.values()].some((c) => c.enabled) ? [{}] : [] };

    // authorization requests
    if (/^INSERT INTO sso_auth_requests/.test(t)) {
      s.authRequests.set(params[0], { tenant_id: params[1], binder_hash: params[2], nonce: params[3], code_verifier: params[4], expires_at: Date.now() + Number(params[5]) * 1000 });
      return { rows: [] };
    }
    if (/^DELETE FROM sso_auth_requests WHERE expires_at </.test(t)) return { rows: [] };
    if (/^DELETE FROM sso_auth_requests WHERE state_hash/.test(t)) {
      const r = s.authRequests.get(params[0]);
      if (!r || r.expires_at <= Date.now()) return { rows: [] };
      s.authRequests.delete(params[0]);
      return { rows: [r] };
    }

    // identities / users
    if (/^SELECT user_id FROM user_sso_identities WHERE tenant_id/.test(t)) {
      const i = s.identities.find((x) => x.tenant_id === params[0] && x.issuer === params[1] && x.subject === params[2]);
      return { rows: i ? [{ user_id: i.user_id }] : [] };
    }
    if (/^SELECT 1 FROM user_sso_identities WHERE tenant_id = \$1 AND user_id = \$2 AND issuer/.test(t)) {
      return { rows: s.identities.some((x) => x.tenant_id === params[0] && x.user_id === params[1] && x.issuer === params[2]) ? [{}] : [] };
    }
    if (/^INSERT INTO user_sso_identities/.test(t)) {
      const [user_id, tenant_id, issuer, subject, email] = params;
      if (!s.identities.some((x) => x.tenant_id === tenant_id && x.issuer === issuer && x.subject === subject)) s.identities.push({ user_id, tenant_id, issuer, subject, email });
      return { rows: [] };
    }
    if (/^UPDATE user_sso_identities SET last_login_at/.test(t)) return { rows: [] };
    if (/^SELECT id, is_active FROM users WHERE LOWER\(email\)/.test(t)) {
      const u = users.find((x) => x.email.toLowerCase() === params[0]);
      return { rows: u ? [{ id: u.id, is_active: u.is_active }] : [] };
    }
    if (/^SELECT id FROM users WHERE LOWER\(email\)/.test(t)) {
      const u = users.find((x) => x.email.toLowerCase() === params[0]);
      return { rows: u ? [{ id: u.id }] : [] };
    }
    if (/^INSERT INTO users/.test(t)) {
      const row = { id: `new-${++seq}`, email: params[0], name: params[1], is_active: true, password_hash: null };
      users.push(row);
      return { rows: [{ id: row.id }] };
    }
    if (/^INSERT INTO tenant_memberships/.test(t)) {
      memberships.push({ user_id: params[0], tenant_id: params[1], role: params[2], joined_at: ++seq });
      return { rows: [] };
    }
    if (/FROM users u JOIN tenant_memberships/.test(t) && /u\.id = \$1/.test(t)) {
      const u = users.find((x) => x.id === params[0] && x.is_active);
      if (!u) return { rows: [] };
      const rows = memberships.filter((m) => m.user_id === u.id && (!params[1] || m.tenant_id === params[1]))
        .sort((a, b) => Number(b.role === 'global_admin') - Number(a.role === 'global_admin') || a.joined_at - b.joined_at)
        .slice(0, 1)
        .map((m) => ({ id: u.id, email: u.email, name: u.name, password_hash: u.password_hash ?? null, role: m.role, tenant_id: m.tenant_id }));
      return { rows };
    }
    if (/^UPDATE users SET last_login/.test(t)) return { rows: [] };

    // policy, second factor, sessions
    if (/^SELECT settings FROM tenant_security_settings/.test(t)) return { rows: s.policies.has(params[0]) ? [{ settings: s.policies.get(params[0]) }] : [] };
    if (/^SELECT 1 FROM user_two_factor/.test(t)) return { rows: s.twoFactor.has(params[0]) ? [{}] : [] };
    if (/^INSERT INTO auth_mfa_challenges/.test(t)) { s.challenges.push({ id: params[0], user_id: params[1], tenant_id: params[3] }); return { rows: [] }; }
    if (/^DELETE FROM auth_mfa_challenges/.test(t)) return { rows: [] };
    if (/^INSERT INTO auth_refresh_tokens/.test(t)) {
      s.refresh.push({ user_id: params[0], tenant_id: params[1], family_id: params[2], token_hash: params[3], ttl: Number(params[4]) });
      return { rows: [] };
    }
    throw new Error(`unexpected SQL: ${t}`);
  };
  return { s, query: run, async connect() { return { query: run, release() {} }; } };
}

let idp;
const saved = {};
beforeAll(async () => {
  for (const k of ['OUTBOUND_ALLOW_HTTP', 'OUTBOUND_ALLOW_PRIVATE_HOSTS']) saved[k] = process.env[k];
  process.env.OUTBOUND_ALLOW_HTTP = 'true';
  process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS = 'true';
  idp = await new MockIdp().start();
});
afterAll(async () => {
  await idp.stop();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

let pool; let core; let oidc;
const baseConfig = (over = {}) => ({
  enabled: true, provider_preset: 'generic', issuer: idp.issuer, client_id: idp.clientId, client_secret: idp.clientSecret,
  allowed_domains: ['acme.io'], default_role: 'viewer', auto_provision: false, ...over,
});

async function setup({ users, memberships, env = {}, config = baseConfig() } = {}) {
  _resetOidcCachesForTests();
  idp.codes.clear();
  idp.discoveryOverrides = {};
  pool = fakePool({
    users: users ?? [{ id: 'u-ada', email: 'ada@acme.io', name: 'Ada', is_active: true, password_hash: 'hash' }],
    memberships: memberships ?? [{ user_id: 'u-ada', tenant_id: T1, role: 'agent', joined_at: 1 }],
  });
  const fullEnv = { ...baseEnv, ...env };
  core = createSsoCore({ pool, jwt, jwtConfig, env: fullEnv, log: quiet });
  oidc = createOidcSso({ pool, core, env: fullEnv, log: quiet });
  if (config) await oidc.saveConfig(T1, 'admin-1', config);
}

/** One full round trip against the mock provider. */
async function signIn({ claims = {}, mutate, bindTo, ip } = {}) {
  const { url, binder } = await oidc.startAuthorization({ tenantId: T1, loginHint: 'ada@acme.io' });
  const q = new URL(url).searchParams;
  const code = idp.issueCode(idp.idClaims({ nonce: q.get('nonce'), ...claims }), { challenge: q.get('code_challenge'), redirectUri: q.get('redirect_uri') });
  if (mutate) mutate({ q, code });
  const outcome = await oidc.handleCallback({ state: q.get('state'), code, binder: bindTo ?? binder, req: req(ip) });
  return { outcome, q, binder, code };
}

describe('configuration', () => {
  beforeEach(() => setup({ config: null }));

  it('stores the client secret encrypted (never in clear, never returned) and validates with a real discovery', async () => {
    const saved = await oidc.saveConfig(T1, 'admin-1', baseConfig());
    expect(saved).toMatchObject({ configured: true, enabled: true, has_client_secret: true, allowed_domains: ['acme.io'], redirect_uri: REDIRECT, protocols: { oidc: true, saml: false } });
    expect(JSON.stringify(saved)).not.toContain(idp.clientSecret);
    expect(saved.client_secret).toBeUndefined();
    const row = pool.s.configs.get(T1);
    expect(row.client_secret_encrypted).toMatch(/^v1:/);
    expect(row.client_secret_encrypted).not.toContain(idp.clientSecret);
    expect(JSON.stringify(pool.s.sql)).not.toContain('"client_secret":"'); // nothing logs it
    expect(JSON.stringify(await oidc.getPublicConfig(T1))).not.toContain(idp.clientSecret);
  });

  it('keeps the stored secret when an update omits it, and replaces it when a new one is sent', async () => {
    await oidc.saveConfig(T1, 'a', baseConfig());
    const first = pool.s.configs.get(T1).client_secret_encrypted;
    await oidc.saveConfig(T1, 'a', baseConfig({ client_secret: undefined, auto_provision: true }));
    expect(pool.s.configs.get(T1).client_secret_encrypted).toBe(first);
    expect(pool.s.configs.get(T1).auto_provision).toBe(true);
    await oidc.saveConfig(T1, 'a', baseConfig({ client_secret: 'a-new-secret' }));
    expect(pool.s.configs.get(T1).client_secret_encrypted).not.toBe(first);
  });

  it('refuses to store anything without an encryption key (503 semantics), and requires a secret on first save', async () => {
    const noKey = createOidcSso({ pool, core, env: { ...baseEnv, SSO_ENCRYPTION_KEY: '', INTEGRATION_ENCRYPTION_KEY: '' }, log: quiet });
    await expect(noKey.saveConfig(T1, 'a', baseConfig())).rejects.toMatchObject({ status: 503, code: 'SSO_ENCRYPTION_NOT_CONFIGURED' });
    expect((await noKey.getPublicConfig(T1)).encryption_configured).toBe(false);
    await expect(oidc.saveConfig(T1, 'a', baseConfig({ client_secret: '' }))).rejects.toThrow(/client secret is required/);
    // INTEGRATION_ENCRYPTION_KEY is accepted as the fallback key
    const viaIntegration = createOidcSso({ pool, core, env: { ...baseEnv, SSO_ENCRYPTION_KEY: '', INTEGRATION_ENCRYPTION_KEY: 'a'.repeat(64) }, log: quiet });
    expect((await viaIntegration.saveConfig(T1, 'a', baseConfig())).configured).toBe(true);
  });

  it('validates domains (mandatory, well-formed, not public mail), roles, scopes and issuer', async () => {
    const bad = (over, re) => expect(oidc.saveConfig(T1, 'a', baseConfig(over))).rejects.toThrow(re);
    await bad({ allowed_domains: [] }, /at least one allowed e-mail domain/);
    await bad({ allowed_domains: ['not a domain'] }, /not a valid domain/);
    await bad({ allowed_domains: ['gmail.com'] }, /public mail domain/);
    await bad({ default_role: 'tenant_admin' }, /viewer or agent/);
    await bad({ default_role: 'global_admin' }, /viewer or agent/);
    await bad({ scopes: 'openid <script>' }, /scopes/);
    await bad({ client_id: '' }, /client ID/);
    await bad({ issuer: 'ftp://idp.example.com' }, /plain https URL/);
    await bad({ issuer: 'https://user:pw@idp.example.com' }, /plain https URL/);
    await bad({ issuer: 'https://idp.example.com/?x=1' }, /plain https URL/);
    await bad({ issuer: 'not a url' }, /issuer URL/);
    expect((await oidc.saveConfig(T1, 'a', baseConfig({ allowed_domains: 'Acme.io, @eng.acme.io' }))).allowed_domains).toEqual(['acme.io', 'eng.acme.io']);
    expect((await oidc.saveConfig(T1, 'a', baseConfig({ scopes: 'email profile' }))).scopes).toBe('openid email profile'); // openid is always requested
  });

  it('one domain belongs to one organization', async () => {
    await oidc.saveConfig(T2, 'a', baseConfig({ allowed_domains: ['acme.io'] }));
    await expect(oidc.saveConfig(T1, 'a', baseConfig({ allowed_domains: ['x.acme.io', 'acme.io'] }))).rejects.toMatchObject({ status: 409, code: 'domain_in_use' });
  });

  it('enabling requires a reachable, compliant provider; saving it disabled does not', async () => {
    await expect(oidc.saveConfig(T1, 'a', baseConfig({ issuer: `${idp.base}/missing` }))).rejects.toThrow(/Cannot enable single sign-on/);
    idp.discoveryOverrides = { issuer: 'https://evil.example.com' };
    await expect(oidc.saveConfig(T1, 'a', baseConfig())).rejects.toMatchObject({ code: 'issuer_mismatch' });
    expect((await oidc.saveConfig(T1, 'a', baseConfig({ enabled: false }))).enabled).toBe(false);
    expect(pool.s.configs.get(T1).enabled).toBe(false);
  });

  it('the Entra ID preset derives the issuer from the directory id (and rejects multi-tenant endpoints)', async () => {
    const tid = '72f988bf-86f1-41af-91ab-2d7cd011db47';
    await expect(oidc.saveConfig(T1, 'a', baseConfig({ provider_preset: 'azure', azure_tenant_id: 'common', enabled: false }))).rejects.toThrow(/Directory \(tenant\) ID/);
    const saved = await oidc.saveConfig(T1, 'a', baseConfig({ provider_preset: 'azure', azure_tenant_id: tid, enabled: false, require_verified_email: false }));
    expect(saved).toMatchObject({ provider_preset: 'azure', issuer: `https://login.microsoftonline.com/${tid}/v2.0`, require_verified_email: false });
    // re-saving the derived issuer (as the settings form does) keeps working
    expect((await oidc.saveConfig(T1, 'a', baseConfig({ provider_preset: 'azure', issuer: saved.issuer, azure_tenant_id: undefined, enabled: false }))).issuer).toBe(saved.issuer);
  });

  it('test connection reports success with the endpoints, or a readable failure - never throws', async () => {
    const ok = await oidc.testConnection({ issuer: idp.issuer });
    expect(ok).toMatchObject({ ok: true, issuer: idp.issuer, token_endpoint: `${idp.base}/token`, signing_algorithms: ['RS256', 'ES256'], pkce: true });
    expect(await oidc.testConnection({ issuer: `${idp.base}/nope` })).toMatchObject({ ok: false, code: 'provider_bad_response' });
    expect(await oidc.testConnection({ issuer: 'garbage' })).toMatchObject({ ok: false });
    expect(await oidc.testConnection({ provider_preset: 'azure', azure_tenant_id: 'x y' })).toMatchObject({ ok: false, code: 'invalid_config' });
  });

  it('delete removes the configuration', async () => {
    await oidc.saveConfig(T1, 'a', baseConfig());
    await oidc.deleteConfig(T1);
    expect((await oidc.getPublicConfig(T1)).configured).toBe(false);
  });
});

describe('finding the tenant from what the user types', () => {
  beforeEach(() => setup());

  it('maps an e-mail, a bare domain or the tenant slug to the single tenant with enabled SSO', async () => {
    expect(await oidc.findTenant('Someone@Acme.io')).toBe(T1);
    expect(await oidc.findTenant('acme.io')).toBe(T1);
    expect(await oidc.findTenant('acme')).toBe(T1); // tenants.domain slug
    expect(await oidc.findTenant('unknown.com')).toBeNull();
    expect(await oidc.findTenant('')).toBeNull();
    expect(await oidc.findTenant('a b;c')).toBeNull();
  });

  it('answers nothing for a disabled configuration and reports availability for the login page', async () => {
    expect(await oidc.anyEnabled()).toBe(true);
    await oidc.saveConfig(T1, 'a', baseConfig({ enabled: false }));
    expect(await oidc.findTenant('acme.io')).toBeNull();
    expect(await oidc.anyEnabled()).toBe(false);
  });
});

describe('authorization code flow', () => {
  beforeEach(() => setup());

  it('start: stores a hashed single-use state and returns a PKCE/nonce URL plus a browser binder', async () => {
    const { url, binder } = await oidc.startAuthorization({ tenantId: T1, loginHint: 'ada@acme.io' });
    const q = new URL(url).searchParams;
    expect(new URL(url).origin).toBe(idp.base);
    expect(q.get('redirect_uri')).toBe(REDIRECT);
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('login_hint')).toBe('ada@acme.io');
    expect(q.get('scope')).toBe('openid email profile');
    expect(binder.length).toBeGreaterThan(30);
    const stored = [...pool.s.authRequests.entries()][0];
    expect(stored[0]).toBe(crypto.createHash('sha256').update(q.get('state')).digest('hex')); // only the hash is stored
    expect(stored[1].binder_hash).toBe(crypto.createHash('sha256').update(binder).digest('hex'));
    expect(stored[1].nonce).toBe(q.get('nonce'));
    expect(stored[1].expires_at - Date.now()).toBeLessThanOrEqual(600_000);
    await expect(oidc.startAuthorization({ tenantId: T2 })).rejects.toBeInstanceOf(ConfigError);
    await expect(oidc.startAuthorization({ tenantId: 'not-a-uuid' })).rejects.toMatchObject({ code: 'sso_not_configured' });
  });

  it('signs an existing member in, links the identity and issues the normal tenant session', async () => {
    const { outcome } = await signIn();
    expect(outcome.ok).toBe(true);
    expect(outcome.result.type).toBe('session');
    const claims = jwt.decode(outcome.result.accessToken);
    expect(claims).toMatchObject({ userId: 'u-ada', tenantId: T1, role: 'agent' });
    expect(pool.s.identities).toEqual([expect.objectContaining({ user_id: 'u-ada', tenant_id: T1, issuer: idp.issuer, subject: 'user-1' })]);
    expect(pool.s.refresh).toHaveLength(1);
    const url = new URL(core.callbackRedirect('https://app.example.com', outcome.result));
    expect(url.pathname).toBe('/auth/callback');
    expect(new URLSearchParams(url.hash.slice(1)).get('token')).toBe(outcome.result.accessToken); // fragment, not query
    expect(url.search).toBe('');
  });

  it('a returning identity wins over the e-mail: a changed address does not create or switch accounts', async () => {
    await signIn();
    pool.s.users.push({ id: 'u-other', email: 'newname@acme.io', name: 'N', is_active: true, password_hash: 'h' });
    pool.s.memberships.push({ user_id: 'u-other', tenant_id: T1, role: 'viewer', joined_at: 2 });
    const { outcome } = await signIn({ claims: { email: 'newname@acme.io' } });
    expect(jwt.decode(outcome.result.accessToken).userId).toBe('u-ada'); // same (issuer, sub) -> same user
  });

  it('a different subject for an account that is already linked is refused (no re-linking)', async () => {
    await signIn();
    const { outcome } = await signIn({ claims: { sub: 'someone-else' } });
    expect(outcome).toEqual({ ok: false, code: 'sso_identity_conflict' });
  });

  it('state is single use and expires', async () => {
    const first = await signIn();
    expect(first.outcome.ok).toBe(true);
    const replay = await oidc.handleCallback({ state: first.q.get('state'), code: first.code, binder: first.binder, req: req() });
    expect(replay).toEqual({ ok: false, code: 'sso_failed' });

    const { url, binder } = await oidc.startAuthorization({ tenantId: T1 });
    const q = new URL(url).searchParams;
    for (const r of pool.s.authRequests.values()) r.expires_at = Date.now() - 1;
    const code = idp.issueCode(idp.idClaims({ nonce: q.get('nonce') }), { challenge: q.get('code_challenge') });
    expect(await oidc.handleCallback({ state: q.get('state'), code, binder, req: req() })).toEqual({ ok: false, code: 'sso_failed' });
    expect(await oidc.handleCallback({ state: 'x', code: 'y', binder, req: req() })).toEqual({ ok: false, code: 'sso_failed' });
    expect(await oidc.handleCallback({ state: undefined, code: undefined, req: req() })).toEqual({ ok: false, code: 'sso_failed' });
  });

  it('the callback must come from the browser that started the flow (login CSRF)', async () => {
    expect((await signIn({ bindTo: 'a-different-browsers-cookie' })).outcome).toEqual({ ok: false, code: 'sso_failed' });
    expect((await signIn({ bindTo: '' })).outcome).toEqual({ ok: false, code: 'sso_failed' });
    // and the state is burnt by the failed attempt
    expect(pool.s.authRequests.size).toBe(0);
  });

  it('rejects ID tokens for a wrong nonce, audience, issuer or expiry (the code exchange itself succeeded)', async () => {
    const now = Math.floor(Date.now() / 1000);
    for (const claims of [{ nonce: 'forged' }, { aud: 'someone-else' }, { iss: 'https://evil.example.com' }, { exp: now - 3600 }]) {
      expect((await signIn({ claims })).outcome).toEqual({ ok: false, code: 'sso_failed' });
    }
    expect(pool.s.refresh).toHaveLength(0);
  });

  it('requires a verified e-mail, unless the administrator turned that off (Entra ID)', async () => {
    expect((await signIn({ claims: { email_verified: false } })).outcome).toEqual({ ok: false, code: 'sso_email_unverified' });
    expect((await signIn({ claims: { email_verified: undefined } })).outcome).toEqual({ ok: false, code: 'sso_email_unverified' });
    await oidc.saveConfig(T1, 'a', baseConfig({ require_verified_email: false }));
    expect((await signIn({ claims: { email_verified: undefined } })).outcome.ok).toBe(true);
  });

  it('only addresses of the allowed domains may sign in', async () => {
    expect((await signIn({ claims: { email: 'ada@evil.com' } })).outcome).toEqual({ ok: false, code: 'sso_domain_not_allowed' });
    expect((await signIn({ claims: { email: 'ada@sub.acme.io' } })).outcome).toEqual({ ok: false, code: 'sso_domain_not_allowed' }); // exact match only
  });

  it('without auto-provisioning an unknown user is refused; with it a password-less user is created in THIS tenant with the default role', async () => {
    const unknown = { email: 'new@acme.io', sub: 'new-1', name: 'New Person' };
    expect((await signIn({ claims: unknown })).outcome).toEqual({ ok: false, code: 'sso_no_account' });
    expect(pool.s.users).toHaveLength(1);

    await oidc.saveConfig(T1, 'a', baseConfig({ auto_provision: true, default_role: 'agent' }));
    const { outcome } = await signIn({ claims: unknown });
    expect(outcome.ok).toBe(true);
    const created = pool.s.users.find((u) => u.email === 'new@acme.io');
    expect(created).toMatchObject({ name: 'New Person', password_hash: null });
    expect(pool.s.memberships.find((m) => m.user_id === created.id)).toMatchObject({ tenant_id: T1, role: 'agent' });
    expect(jwt.decode(outcome.result.accessToken)).toMatchObject({ userId: created.id, tenantId: T1, role: 'agent' });
    expect(pool.s.identities.some((i) => i.user_id === created.id && i.subject === 'new-1')).toBe(true);
  });

  it('auto-provisioning honours the plan user limit', async () => {
    await oidc.saveConfig(T1, 'a', baseConfig({ auto_provision: true }));
    const limited = createOidcSso({ pool, core, env: baseEnv, log: quiet, usageLimit: async () => ({ allowed: false }) });
    const { url, binder } = await limited.startAuthorization({ tenantId: T1 });
    const q = new URL(url).searchParams;
    const code = idp.issueCode(idp.idClaims({ nonce: q.get('nonce'), email: 'n2@acme.io', sub: 'n2' }), { challenge: q.get('code_challenge') });
    expect(await limited.handleCallback({ state: q.get('state'), code, binder, req: req() })).toEqual({ ok: false, code: 'sso_user_limit' });
  });

  it('never pulls a user of another tenant into this one, and never signs a platform admin in through a tenant IdP', async () => {
    await setup({
      users: [
        { id: 'u-ada', email: 'ada@acme.io', name: 'Ada', is_active: true, password_hash: 'h' },
        { id: 'u-root', email: 'root@acme.io', name: 'Root', is_active: true, password_hash: 'h' },
        { id: 'u-off', email: 'off@acme.io', name: 'Off', is_active: false, password_hash: 'h' },
      ],
      memberships: [
        { user_id: 'u-ada', tenant_id: T2, role: 'tenant_admin', joined_at: 1 }, // member of ANOTHER tenant only
        { user_id: 'u-root', tenant_id: T1, role: 'global_admin', joined_at: 1 },
        { user_id: 'u-off', tenant_id: T1, role: 'agent', joined_at: 1 },
      ],
      config: baseConfig({ auto_provision: true }),
    });
    expect((await signIn({ claims: { email: 'ada@acme.io', sub: 'a' } })).outcome).toEqual({ ok: false, code: 'sso_no_access' });
    expect(pool.s.memberships.filter((m) => m.user_id === 'u-ada')).toHaveLength(1); // no membership was added
    expect(pool.s.identities).toHaveLength(0);
    expect((await signIn({ claims: { email: 'root@acme.io', sub: 'r' } })).outcome).toEqual({ ok: false, code: 'sso_admin_password_only' });
    expect((await signIn({ claims: { email: 'off@acme.io', sub: 'o' } })).outcome).toEqual({ ok: false, code: 'sso_no_access' });
  });

  it('does not issue a session for a tenant whose config was disabled meanwhile', async () => {
    const { url, binder } = await oidc.startAuthorization({ tenantId: T1 });
    const q = new URL(url).searchParams;
    const code = idp.issueCode(idp.idClaims({ nonce: q.get('nonce') }), { challenge: q.get('code_challenge') });
    await oidc.saveConfig(T1, 'a', baseConfig({ enabled: false }));
    expect(await oidc.handleCallback({ state: q.get('state'), code, binder, req: req() })).toEqual({ ok: false, code: 'sso_not_configured' });
  });

  it('a provider that rejects the code exchange (wrong secret) fails closed', async () => {
    await oidc.saveConfig(T1, 'a', baseConfig({ client_secret: 'rotated-at-the-idp-only' }));
    expect((await signIn()).outcome).toEqual({ ok: false, code: 'sso_failed' });
  });
});

describe('tenant security policy applies to SSO sign-ins', () => {
  beforeEach(() => setup());

  it('two-factor enabled: a challenge bound to the tenant instead of a session', async () => {
    pool.s.twoFactor.add('u-ada');
    const { outcome } = await signIn();
    expect(outcome.result.type).toBe('mfa');
    expect(verifyMfaChallengeToken({ jwt, jwtConfig, env: baseEnv, token: outcome.result.mfaToken })).toMatchObject({ userId: 'u-ada' });
    expect(pool.s.challenges[0].tenant_id).toBe(T1);
    expect(pool.s.refresh).toHaveLength(0);
    const url = new URL(core.callbackRedirect('https://app.example.com', outcome.result));
    expect(new URLSearchParams(url.hash.slice(1)).get('mfa_required')).toBe('1');
  });

  it('two-factor required by the tenant and not set up: an enrollment token instead of a session', async () => {
    pool.s.policies.set(T1, { two_factor_required: true });
    const { outcome } = await signIn();
    expect(outcome.result.type).toBe('enroll');
    expect(verifyMfaEnrollmentToken({ jwt, jwtConfig, env: baseEnv, token: outcome.result.enrollmentToken })).toMatchObject({ userId: 'u-ada', tenantId: T1 });
    expect(pool.s.refresh).toHaveLength(0);
    const hash = new URLSearchParams(new URL(core.callbackRedirect('https://app.example.com', outcome.result)).hash.slice(1));
    expect(hash.get('mfa_enrollment_required')).toBe('1');
    expect(hash.get('enrollment_token')).toBe(outcome.result.enrollmentToken);
    expect(hash.get('token')).toBeNull();
  });

  it('IP allowlist: a blocked address ends in an error redirect, a listed one signs in', async () => {
    pool.s.policies.set(T1, { ip_whitelist: ['203.0.113.0/24'] });
    const blocked = await signIn({ ip: '198.51.100.20' });
    expect(blocked.outcome.result).toEqual({ type: 'denied', code: 'IP_NOT_ALLOWED' });
    expect(core.callbackRedirect('https://app.example.com', blocked.outcome.result)).toBe('https://app.example.com/login?error=sso_ip_not_allowed');
    expect((await signIn({ ip: '203.0.113.9' })).outcome.result.type).toBe('session');
  });

  it('session lifetimes follow the tenant policy', async () => {
    pool.s.policies.set(T1, { session_timeout_minutes: 30 });
    await signIn();
    expect(pool.s.refresh[0].ttl).toBe(30 * 60);
  });
});
