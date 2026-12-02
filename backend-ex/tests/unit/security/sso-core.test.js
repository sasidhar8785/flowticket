import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import jwtConfig from '../../../shared/jwt-config.cjs';
import { createSsoCore, publicProviders } from '../../../microservices/sso-service/sso-core.js';
import { sha256 } from '../../../microservices/auth-service/session-store.js';
import { verifyMfaChallengeToken } from '../../../shared/two-factor.js';

const SECRET = 'k8Qz!rT3vL0pX9mB2nC7dF5gH1jW6yUe-aS4oI8uP';
const baseEnv = { NODE_ENV: 'production', JWT_SECRET: SECRET, SSO_AUTO_PROVISION: 'false' };
const T1 = '10000000-0000-0000-0000-0000000000a1';
const T2 = '10000000-0000-0000-0000-0000000000a2';
const quiet = { error() {}, warn() {}, log() {} };

const profile = (over = {}) => ({
  id: 'google-123',
  displayName: 'Grace Hopper',
  emails: [{ value: 'Grace@Acme.io', verified: true }],
  photos: [{ value: 'https://img/g.png' }],
  ...over,
});

/** Fake of exactly the queries sso-core / session-store issue. Users carry NO tenant/role/refresh columns. */
function fakePool({ users = [], memberships = [], tenants = [], twoFactor = new Set() } = {}) {
  const s = { users, memberships, tenants, twoFactor, refresh: [], revoked: new Map(), challenges: [], sql: [] };
  let seq = 100;
  const run = async (sql, params = []) => {
    const t = sql.replace(/\s+/g, ' ').trim();
    s.sql.push(t);
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(t)) return { rows: [] };
    if (/^SELECT id, google_id, is_active FROM users/.test(t)) {
      const [gid, email] = params;
      const hit = users.filter((u) => u.google_id === gid || u.email.toLowerCase() === email)
        .sort((a, b) => Number(b.google_id === gid) - Number(a.google_id === gid))[0];
      return { rows: hit ? [{ id: hit.id, google_id: hit.google_id ?? null, is_active: hit.is_active }] : [] };
    }
    if (/^SELECT id FROM users WHERE google_id/.test(t)) {
      const hit = users.find((u) => u.google_id === params[0] || u.email.toLowerCase() === params[1]);
      return { rows: hit ? [{ id: hit.id }] : [] };
    }
    if (/^UPDATE users SET google_id = COALESCE/.test(t)) {
      const u = users.find((x) => x.id === params[3]);
      u.google_id = u.google_id ?? params[0];
      u.avatar_url = params[2] ?? u.avatar_url;
      return { rows: [] };
    }
    if (/^UPDATE users SET last_login/.test(t)) return { rows: [] };
    if (/^SELECT avatar_url, last_login FROM users/.test(t)) {
      const u = users.find((x) => x.id === params[0]);
      return { rows: u ? [{ avatar_url: u.avatar_url ?? null, last_login: null }] : [] };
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
    if (/^SELECT id FROM tenants WHERE domain/.test(t)) {
      const tn = tenants.find((x) => x.domain === params[0]);
      return { rows: tn ? [{ id: tn.id }] : [] };
    }
    if (/^INSERT INTO tenants/.test(t)) {
      const row = { id: `tenant-${++seq}`, name: params[0], domain: params[1] };
      tenants.push(row);
      return { rows: [{ id: row.id }] };
    }
    if (/^INSERT INTO users/.test(t)) {
      if (users.some((u) => u.email.toLowerCase() === params[0])) { const e = new Error('dup'); e.code = '23505'; throw e; }
      const row = { id: `user-${++seq}`, email: params[0], name: params[1], google_id: params[2], avatar_url: params[3], is_active: true };
      users.push(row);
      return { rows: [{ id: row.id }] };
    }
    if (/^INSERT INTO tenant_memberships/.test(t)) {
      memberships.push({ user_id: params[0], tenant_id: params[1], role: params[2], joined_at: ++seq });
      return { rows: [] };
    }
    if (/^SELECT 1 FROM user_two_factor/.test(t)) return { rows: twoFactor.has(params[0]) ? [{}] : [] };
    if (/^INSERT INTO auth_mfa_challenges/.test(t)) { s.challenges.push({ id: params[0], user_id: params[1] }); return { rows: [] }; }
    if (/^DELETE FROM auth_mfa_challenges/.test(t)) return { rows: [] };
    if (/^INSERT INTO auth_refresh_tokens/.test(t)) {
      s.refresh.push({ user_id: params[0], tenant_id: params[1], family_id: params[2], token_hash: params[3], used_at: null, revoked_at: null });
      return { rows: [] };
    }
    if (/^UPDATE auth_refresh_tokens SET used_at/.test(t)) {
      const r = s.refresh.find((x) => x.token_hash === params[0] && !x.used_at && !x.revoked_at);
      if (!r) return { rows: [] };
      r.used_at = Date.now();
      return { rows: [{ user_id: r.user_id, tenant_id: r.tenant_id, family_id: r.family_id }] };
    }
    if (/^SELECT user_id, tenant_id, family_id, used_at/.test(t)) {
      const r = s.refresh.find((x) => x.token_hash === params[0]);
      return { rows: r ? [{ ...r, within_grace: !!r.used_at && Date.now() - r.used_at < 10000, unexpired: true }] : [] };
    }
    if (/^UPDATE auth_refresh_tokens SET revoked_at/.test(t)) {
      s.refresh.filter((x) => (/family_id/.test(t) ? x.family_id === params[0] : x.user_id === params[0]) && !x.revoked_at)
        .forEach((x) => { x.revoked_at = Date.now(); });
      return { rows: [] };
    }
    if (/^INSERT INTO auth_revoked_tokens/.test(t)) { s.revoked.set(params[0], true); return { rows: [] }; }
    if (/^DELETE FROM auth_revoked_tokens/.test(t)) return { rows: [] };
    if (/^SELECT settings FROM tenant_security_settings/.test(t)) return { rows: [] };
    throw new Error(`unexpected SQL: ${t}`);
  };
  return { s, query: run, async connect() { return { query: run, release() {} }; } };
}

const make = (data, env = {}) => {
  const pool = fakePool(data);
  const core = createSsoCore({ pool, jwt, jwtConfig, env: { ...baseEnv, ...env }, log: quiet });
  return { pool, core };
};

let data;
beforeEach(() => {
  data = {
    users: [{ id: 'u-grace', email: 'grace@acme.io', name: 'Grace', is_active: true, google_id: null }],
    memberships: [
      { user_id: 'u-grace', tenant_id: T1, role: 'agent', joined_at: 1 },
      { user_id: 'u-grace', tenant_id: T2, role: 'global_admin', joined_at: 2 },
    ],
    tenants: [{ id: T1, domain: 'acme.io' }],
  };
});

describe('Google sign-in against tenant_memberships', () => {
  it('links google_id on the existing user and picks the membership like the password login (global_admin first)', async () => {
    const { pool, core } = make(data);
    const result = await core.resolveGoogleUser(profile());
    expect(result.ok).toBe(true);
    expect(result.user).toMatchObject({ id: 'u-grace', role: 'global_admin', tenant_id: T2 });
    expect(pool.s.users[0].google_id).toBe('google-123');
  });

  it('issues auth-service style tokens: sid + jti claims, role/tenant from the membership, hashed refresh token', async () => {
    const { pool, core } = make(data);
    const { user } = await core.resolveGoogleUser(profile());
    const out = await core.completeLogin(user, { ip: '1.2.3.4', headers: { 'user-agent': 'vitest' } });
    expect(out.type).toBe('session');
    const claims = jwt.verify(out.accessToken, SECRET, { algorithms: ['HS256'] });
    expect(claims).toMatchObject({ userId: 'u-grace', role: 'global_admin', tenantId: T2, email: 'grace@acme.io' });
    expect(claims.sid).toBeTruthy();
    expect(claims.jti).toBeTruthy();
    expect(claims.exp - claims.iat).toBe(15 * 60);
    expect(pool.s.refresh).toHaveLength(1);
    expect(pool.s.refresh[0]).toMatchObject({ user_id: 'u-grace', tenant_id: T2, family_id: claims.sid, token_hash: sha256(out.refreshToken) });
    expect(JSON.stringify(pool.s.refresh)).not.toContain(out.refreshToken);
  });

  it('never touches the columns that do not exist (users.tenant_id / role / refresh_token)', async () => {
    const { pool, core } = make(data);
    const { user } = await core.resolveGoogleUser(profile());
    await core.completeLogin(user, { headers: {} });
    const written = pool.s.sql.filter((q) => /^(INSERT INTO users|UPDATE users)/.test(q)).join('\n');
    expect(written).not.toMatch(/refresh_token|tenant_id|\brole\b/);
    const server = fs.readFileSync(new URL('../../../microservices/sso-service/server.js', import.meta.url), 'utf8');
    expect(server).not.toMatch(/refresh_token\s*=|u\.role|users.*tenant_id|SELECT \* FROM users/);
  });

  it('refresh and logout go through the same rotation / revocation as the auth-service', async () => {
    const { pool, core } = make(data);
    const { user } = await core.resolveGoogleUser(profile());
    const login = await core.completeLogin(user, { headers: {} });
    const rotated = await core.sessions.rotateRefreshToken(login.refreshToken, { headers: {} });
    expect(rotated.refreshToken).not.toBe(login.refreshToken);
    expect(jwt.decode(rotated.accessToken).sid).toBe(jwt.decode(login.accessToken).sid);
    expect(rotated.user).toMatchObject({ role: 'global_admin', tenantId: T2 });
    // garbage / unknown tokens
    expect(await core.sessions.rotateRefreshToken('x'.repeat(43), { headers: {} })).toBeNull();
    // logout kills the session family and marks the sid revoked for every service
    await core.sessions.logoutToken(jwt.decode(rotated.accessToken));
    expect(pool.s.revoked.has(`sid:${jwt.decode(login.accessToken).sid}`)).toBe(true);
    expect(await core.sessions.rotateRefreshToken(rotated.refreshToken, { headers: {} })).toBeNull();
  });

  it('a user with two-factor enabled only gets an mfa_token - no session until POST /2fa/login', async () => {
    const { pool, core } = make({ ...data, twoFactor: new Set(['u-grace']) });
    const { user } = await core.resolveGoogleUser(profile());
    const out = await core.completeLogin(user, { headers: {} });
    expect(out.type).toBe('mfa');
    expect(out.accessToken).toBeUndefined();
    expect(pool.s.refresh).toHaveLength(0);
    expect(verifyMfaChallengeToken({ jwt, jwtConfig, env: baseEnv, token: out.mfaToken })).toMatchObject({ userId: 'u-grace' });
    expect(() => jwt.verify(out.mfaToken, SECRET, { algorithms: ['HS256'] })).toThrow();
    const url = new URL(core.callbackRedirect('https://app.example', out));
    expect(url.pathname).toBe('/auth/callback');
    expect(url.search).toBe('');
    const frag = new URLSearchParams(url.hash.slice(1));
    expect(frag.get('mfa_required')).toBe('1');
    expect(frag.get('mfa_token')).toBe(out.mfaToken);
    expect(frag.get('token')).toBeNull();
  });

  it('puts tokens in the URL fragment for a normal session', async () => {
    const { core } = make(data);
    const { user } = await core.resolveGoogleUser(profile());
    const out = await core.completeLogin(user, { headers: {} });
    const url = new URL(core.callbackRedirect('https://app.example', out));
    expect(url.search).toBe('');
    const frag = new URLSearchParams(url.hash.slice(1));
    expect(frag.get('token')).toBe(out.accessToken);
    expect(frag.get('refresh')).toBe(out.refreshToken);
  });

  it('loadProfile returns role + tenant from the membership of the token tenant', async () => {
    const { core } = make(data);
    const p1 = await core.loadProfile('u-grace', T1);
    expect(p1).toMatchObject({ role: 'agent', tenant_id: T1 });
    expect(await core.loadProfile('u-grace', '10000000-0000-0000-0000-0000000000ff')).toBeNull();
    expect(await core.loadProfile('nobody', null)).toBeNull();
  });
});

describe('Google sign-in policy', () => {
  it('rejects unverified or missing e-mail addresses', async () => {
    const { core } = make(data);
    expect((await core.resolveGoogleUser(profile({ emails: [{ value: 'grace@acme.io', verified: false }] }))).ok).toBe(false);
    expect((await core.resolveGoogleUser(profile({ emails: [] }))).ok).toBe(false);
    expect((await core.resolveGoogleUser(profile({ emails: [{ value: 'grace@acme.io', verified: 'true' }] }))).ok).toBe(true);
  });

  it('enforces SSO_ALLOWED_DOMAINS', async () => {
    const { core } = make(data, { SSO_ALLOWED_DOMAINS: 'other.com' });
    expect(await core.resolveGoogleUser(profile())).toMatchObject({ ok: false, message: 'Email domain is not allowed' });
  });

  it('does not re-link an account that belongs to a different Google identity, and skips disabled accounts', async () => {
    data.users[0].google_id = 'someone-else';
    const { core } = make(data);
    expect((await core.resolveGoogleUser(profile())).ok).toBe(false);
    data.users[0].google_id = null;
    data.users[0].is_active = false;
    expect(await core.resolveGoogleUser(profile())).toMatchObject({ ok: false, message: 'This account is disabled' });
  });

  it('rejects an account without any tenant membership', async () => {
    data.memberships.length = 0;
    const { core } = make(data);
    expect((await core.resolveGoogleUser(profile())).ok).toBe(false);
  });

  it('does not create accounts unless SSO_AUTO_PROVISION=true', async () => {
    const { pool, core } = make(data);
    const result = await core.resolveGoogleUser(profile({ id: 'g-new', emails: [{ value: 'new@acme.io', verified: true }] }));
    expect(result).toMatchObject({ ok: false, message: 'No account exists for this email' });
    expect(pool.s.users).toHaveLength(1);
  });

  it('auto-provisions into an EXISTING tenant as least-privilege viewer', async () => {
    const { pool, core } = make(data, { SSO_AUTO_PROVISION: 'true' });
    const result = await core.resolveGoogleUser(profile({ id: 'g-new', emails: [{ value: 'new@acme.io', verified: true }] }));
    expect(result.ok).toBe(true);
    expect(result.user).toMatchObject({ role: 'viewer', tenant_id: T1, email: 'new@acme.io' });
    expect(pool.s.users.at(-1)).toMatchObject({ google_id: 'g-new' });
    expect(pool.s.tenants).toHaveLength(1);
  });

  it('auto-provisions a brand-new domain as its own tenant with a tenant_admin, and refuses public mail domains', async () => {
    const { pool, core } = make(data, { SSO_AUTO_PROVISION: 'true' });
    const result = await core.resolveGoogleUser(profile({ id: 'g-2', emails: [{ value: 'cto@startup.dev', verified: true }] }));
    expect(result.ok).toBe(true);
    expect(result.user.role).toBe('tenant_admin');
    expect(pool.s.tenants.at(-1).domain).toBe('startup.dev');
    expect(result.user.tenant_id).toBe(pool.s.tenants.at(-1).id);

    const pub = await core.resolveGoogleUser(profile({ id: 'g-3', emails: [{ value: 'someone@gmail.com', verified: true }] }));
    expect(pub).toMatchObject({ ok: false, message: 'Public mail domains cannot be auto-provisioned' });
  });
});

describe('publicProviders (login screen)', () => {
  it('reports google only when both client id and secret are set', () => {
    expect(publicProviders({})).toEqual({ google: false, oidc: false });
    expect(publicProviders({ GOOGLE_CLIENT_ID: 'id' })).toEqual({ google: false, oidc: false });
    expect(publicProviders({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' })).toEqual({ google: true, oidc: false });
  });

  it('never exposes the credentials themselves', () => {
    const out = publicProviders({ GOOGLE_CLIENT_ID: 'id-123', GOOGLE_CLIENT_SECRET: 'secret-456' });
    expect(JSON.stringify(out)).not.toMatch(/id-123|secret-456/);
  });
});
