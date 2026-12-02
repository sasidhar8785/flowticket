import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import jwtConfig from '../../../shared/jwt-config.cjs';
import { createPolicyStore } from '../../../shared/security-policy.js';
import { createAuthRouter, sha256, normalizeEmail, parseBcryptRounds, getSignupMode, slugifyTenantDomain } from '../../../microservices/auth-service/auth-router.js';

// bcrypt-heavy tests: do not flake when the whole suite runs in parallel
vi.setConfig({ testTimeout: 30000, retry: 2 });

const SECRET = 'k8Qz!rT3vL0pX9mB2nC7dF5gH1jW6yUe-aS4oI8uP';
const env = { NODE_ENV: 'production', JWT_SECRET: SECRET, BCRYPT_ROUNDS: '10', LOGIN_MAX_FAILURES_PER_ACCOUNT: '3', LOGIN_MAX_FAILURES_PER_IP: '50' };
const TENANT = '10000000-0000-0000-0000-000000000001';
const OTHER_TENANT = '10000000-0000-0000-0000-000000000002';

/** Tiny in-memory stand-in for the handful of queries the router issues. */
function fakePool(users) {
  const refresh = []; // {token_hash, user_id, tenant_id, family_id, used_at, revoked_at, expires_at}
  const revoked = new Map(); // jti -> expires (ms)
  const revokedAt = new Map(); // jti -> revoked_at (ms)
  const resets = []; // {user_id, token_hash, expires_at, used_at}
  const created = { tenants: [], users: [], memberships: [], txLog: [], subscriptions: [], approvals: [] };
  const platform = { auto_approve_users: { enabled: true } }; // platform_settings rows
  const pool = {
    refresh, revoked, revokedAt, resets, created, platform,
    policies: new Map(), // tenant_id -> stored settings JSON
    twoFactor: new Set(), // user ids with an enabled second factor
    history: [], // {user_id, password_hash}
    challenges: [], // second-factor challenges issued
    async connect() {
      const tx = []; // statements since BEGIN, undone on ROLLBACK
      const client = {
        async query(sql, params = []) {
          const t = sql.replace(/\s+/g, ' ').trim();
          if (t === 'BEGIN') { tx.length = 0; created.txLog.push('BEGIN'); return { rows: [] }; }
          if (t === 'COMMIT') { created.txLog.push('COMMIT'); return { rows: [] }; }
          if (t === 'ROLLBACK') {
            created.txLog.push('ROLLBACK');
            for (const undo of tx.reverse()) undo();
            return { rows: [] };
          }
          if (/^SELECT pg_advisory_xact_lock/.test(t)) return { rows: [] };
          if (/^SELECT COUNT\(\*\)::int AS n FROM users/.test(t)) return { rows: [{ n: users.length }] };
          if (/^SELECT 1 FROM users WHERE LOWER\(email\)/.test(t)) {
            return { rows: users.some((u) => u.email.toLowerCase() === params[0]) ? [{}] : [] };
          }
          if (/^SELECT 1 FROM tenants WHERE domain/.test(t)) {
            return { rows: created.tenants.some((x) => x.domain === params[0]) ? [{}] : [] };
          }
          if (/^INSERT INTO tenants/.test(t)) {
            const row = { id: `t-${created.tenants.length + 1}`, name: params[0], domain: params[1], plan: params[2], settings: params[3] ? JSON.parse(params[3]) : null };
            created.tenants.push(row); tx.push(() => created.tenants.pop());
            return { rows: [{ id: row.id }] };
          }
          if (/^INSERT INTO users/.test(t)) {
            const row = { id: `new-user-${users.length + 1}`, email: params[0], name: params[1], password_hash: params[2], is_active: true, role: null, tenant_id: null, joined_at: 1 };
            users.push(row); created.users.push(row); tx.push(() => { users.pop(); created.users.pop(); });
            return { rows: [{ id: row.id }] };
          }
          if (/^INSERT INTO tenant_memberships/.test(t)) {
            const [userId, tenantId, role] = params;
            const u = users.find((x) => x.id === userId); u.role = role; u.tenant_id = tenantId;
            created.memberships.push({ userId, tenantId, role }); tx.push(() => created.memberships.pop());
            return { rows: [] };
          }
          if (/^SELECT id, name, price_monthly, contact_sales FROM subscription_plans/.test(t)) {
            const plans = { free: { id: 'free', name: 'Free', price_monthly: 0, contact_sales: false }, professional: { id: 'professional', name: 'Professional', price_monthly: 249, contact_sales: false }, enterprise: { id: 'enterprise', name: 'Enterprise', price_monthly: 0, contact_sales: true } };
            return { rows: plans[params[0]] ? [plans[params[0]]] : [] };
          }
          if (/^INSERT INTO tenant_subscriptions/.test(t)) { created.subscriptions.push({ tenantId: params[0], planId: params[1] }); return { rows: [] }; }
          if (/^SELECT 1 FROM user_approvals/.test(t)) return { rows: created.approvals.some((a) => a.email === params[0]) ? [{}] : [] };
          if (/^INSERT INTO user_approvals/.test(t)) { created.approvals.push({ name: params[0], email: params[1], company: params[2], tenantId: params[3], plan: params[4] }); return { rows: [] }; }
          throw new Error(`unexpected tx SQL: ${t}`);
        },
        release() {},
      };
      return client;
    },
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (/FROM users u JOIN tenant_memberships/.test(s) && /LOWER\(u\.email\)/.test(s)) {
        return { rows: users.filter((u) => u.email.toLowerCase() === params[0] && u.is_active).slice(0, 1) };
      }
      if (/FROM users u JOIN tenant_memberships/.test(s) && /u\.id = \$1/.test(s)) {
        return { rows: users.filter((u) => u.id === params[0] && u.is_active && (!params[1] || u.tenant_id === params[1])).slice(0, 1) };
      }
      if (/^SELECT id, email, name FROM users/.test(s)) {
        return { rows: users.filter((u) => u.email.toLowerCase() === params[0] && u.is_active).slice(0, 1) };
      }
      if (/^UPDATE users SET password_hash = \$1 WHERE id = \$2 AND is_active/.test(s)) {
        const u = users.find((x) => x.id === params[1] && x.is_active);
        if (!u) return { rows: [] };
        u.password_hash = params[0];
        return { rows: [{ id: u.id }] };
      }
      if (/^SELECT setting_key, value FROM platform_settings/.test(s)) {
        return { rows: Object.entries(pool.platform).map(([setting_key, value]) => ({ setting_key, value })) };
      }
      if (/^UPDATE users/.test(s)) return { rows: [] };
      if (/^UPDATE auth_password_resets SET used_at = NOW\(\) WHERE user_id/.test(s)) {
        resets.filter((r) => r.user_id === params[0] && !r.used_at).forEach((r) => { r.used_at = Date.now(); });
        return { rows: [] };
      }
      if (/^INSERT INTO auth_password_resets/.test(s)) {
        resets.push({ user_id: params[0], token_hash: params[1], expires_at: Date.now() + Number(params[2]) * 1000, used_at: null });
        return { rows: [] };
      }
      if (/^UPDATE auth_password_resets SET used_at = NOW\(\) WHERE token_hash/.test(s)) {
        const r = resets.find((x) => x.token_hash === params[0] && !x.used_at && x.expires_at > Date.now());
        if (!r) return { rows: [] };
        r.used_at = Date.now();
        return { rows: [{ user_id: r.user_id }] };
      }
      if (/^INSERT INTO auth_refresh_tokens/.test(s)) {
        refresh.push({
          user_id: params[0], tenant_id: params[1], family_id: params[2], token_hash: params[3],
          expires_at: Date.now() + Number(params[4]) * 1000, used_at: null, revoked_at: null,
          session_started_at: params[7] ? Date.parse(params[7]) : Date.now(),
        });
        return { rows: [] };
      }
      if (/^UPDATE auth_refresh_tokens SET used_at/.test(s)) {
        const r = refresh.find((x) => x.token_hash === params[0] && !x.used_at && !x.revoked_at && x.expires_at > Date.now());
        if (!r) return { rows: [] };
        r.used_at = Date.now();
        return { rows: [{ user_id: r.user_id, tenant_id: r.tenant_id, family_id: r.family_id, session_started_at: r.session_started_at }] };
      }
      if (/^SELECT user_id, tenant_id, family_id, used_at/.test(s)) {
        const r = refresh.find((x) => x.token_hash === params[0]);
        if (!r) return { rows: [] };
        return { rows: [{ ...r, within_grace: !!r.used_at && Date.now() - r.used_at < Number(params[1]) * 1000, unexpired: r.expires_at > Date.now() }] };
      }
      if (/^UPDATE auth_refresh_tokens SET revoked_at/.test(s)) {
        refresh.filter((x) => (/family_id/.test(s) ? x.family_id === params[0] : x.user_id === params[0]) && !x.revoked_at)
          .forEach((x) => { x.revoked_at = Date.now(); });
        return { rows: [] };
      }
      if (/^INSERT INTO auth_revoked_tokens/.test(s)) {
        const exp = /to_timestamp/.test(s) ? Number(params[2]) * 1000 : Date.now() + Number(params[2]) * 1000;
        revoked.set(params[0], exp);
        revokedAt.set(params[0], Date.now());
        return { rows: [] };
      }
      if (/^SELECT 1 FROM auth_revoked_tokens/.test(s)) {
        const live = (id) => revoked.has(id) && revoked.get(id) > Date.now();
        const hit = params[0].some(live) || (params[1] && live(params[1]) && revokedAt.get(params[1]) > params[2] * 1000);
        return { rows: hit ? [{}] : [] };
      }
      if (/^DELETE FROM auth_revoked_tokens/.test(s)) return { rows: [] };
      if (/^SELECT settings FROM tenant_security_settings/.test(s)) {
        return { rows: pool.policies.has(params[0]) ? [{ settings: pool.policies.get(params[0]) }] : [] };
      }
      if (/^SELECT tenant_id FROM tenant_memberships WHERE user_id/.test(s)) {
        return { rows: users.filter((u) => u.id === params[0] && u.tenant_id).map((u) => ({ tenant_id: u.tenant_id })) };
      }
      if (/^SELECT user_id FROM auth_password_resets WHERE token_hash/.test(s)) {
        const r = resets.find((x) => x.token_hash === params[0] && !x.used_at && x.expires_at > Date.now());
        return { rows: r ? [{ user_id: r.user_id }] : [] };
      }
      if (/^SELECT email, name, password_hash FROM users WHERE id/.test(s)) {
        const u = users.find((x) => x.id === params[0] && x.is_active);
        return { rows: u ? [{ email: u.email, name: u.name, password_hash: u.password_hash }] : [] };
      }
      if (/^SELECT password_hash FROM users WHERE id/.test(s)) {
        const u = users.find((x) => x.id === params[0]);
        return { rows: u ? [{ password_hash: u.password_hash }] : [] };
      }
      if (/^INSERT INTO user_password_history/.test(s)) { pool.history.unshift({ user_id: params[0], password_hash: params[1] }); return { rows: [] }; }
      if (/^SELECT password_hash FROM user_password_history/.test(s)) {
        return { rows: pool.history.filter((h) => h.user_id === params[0]).slice(0, params[1]) };
      }
      if (/^DELETE FROM user_password_history/.test(s)) return { rows: [] };
      if (/^SELECT 1 FROM user_two_factor/.test(s)) return { rows: pool.twoFactor.has(params[0]) ? [{}] : [] };
      if (/^INSERT INTO auth_mfa_challenges/.test(s)) { pool.challenges.push({ id: params[0], user_id: params[1], tenant_id: params[3] }); return { rows: [] }; }
      if (/^DELETE FROM auth_mfa_challenges/.test(s)) return { rows: [] };
      throw new Error(`unexpected SQL: ${s}`);
    },
  };
  return pool;
}

function build(users, mailer = null, extraEnv = {}) {
  const pool = fakePool(users);
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(express.json());
  const log = { error() {}, warn() {}, log() {} };
  // ttl 0: tests change the stored policy between requests (production caches it for up to 60 s)
  app.use(createAuthRouter({ pool, jwt, bcrypt, jwtConfig, mailer, env: { ...env, ...extraEnv }, log, policyStore: createPolicyStore({ pool, ttlMs: 0, log }) }));
  return { app, pool };
}

let users;
beforeEach(() => {
  users = [
    { id: 'aaaaaaaa-0000-0000-0000-000000000001', email: 'Alice@Example.com', name: 'Alice', password_hash: bcrypt.hashSync('correct horse battery', 10), role: 'agent', tenant_id: TENANT, is_active: true, joined_at: 1 },
    { id: 'aaaaaaaa-0000-0000-0000-000000000002', email: 'disabled@example.com', name: 'Dis', password_hash: bcrypt.hashSync('correct horse battery', 10), role: 'agent', tenant_id: TENANT, is_active: false, joined_at: 1 },
    { id: 'aaaaaaaa-0000-0000-0000-000000000003', email: 'nohash@example.com', name: 'NoHash', password_hash: null, role: 'agent', tenant_id: TENANT, is_active: true, joined_at: 1 },
  ];
});

const login = (app, email = 'alice@example.com', password = 'correct horse battery') =>
  request(app).post('/login').send({ email, password });

describe('helpers', () => {
  it('normalizes e-mail and clamps bcrypt cost', () => {
    expect(normalizeEmail('  A@B.CO ')).toBe('a@b.co');
    expect(normalizeEmail(5)).toBeNull();
    expect(parseBcryptRounds({ BCRYPT_ROUNDS: '4' })).toBe(10);
    expect(parseBcryptRounds({})).toBe(12);
  });
});

describe('POST /login', () => {
  it('issues a pinned-alg, expiring access token and an opaque refresh token', async () => {
    const { app, pool } = build(users);
    const res = await login(app);
    expect(res.status).toBe(200);
    const { accessToken, refreshToken, user } = res.body.data;
    expect(user).toMatchObject({ email: 'Alice@Example.com', role: 'agent', tenantId: TENANT });
    const header = JSON.parse(Buffer.from(accessToken.split('.')[0], 'base64url').toString());
    expect(header.alg).toBe('HS256');
    const decoded = jwt.verify(accessToken, SECRET, { algorithms: ['HS256'] });
    expect(decoded.exp - decoded.iat).toBe(15 * 60);
    expect(decoded.jti).toBeTruthy();
    expect(decoded.sid).toBeTruthy();
    expect(decoded.tenantId).toBe(TENANT);
    // refresh token is opaque and only its hash is stored
    expect(refreshToken.split('.')).toHaveLength(1);
    expect(pool.refresh[0].token_hash).toBe(sha256(refreshToken));
    expect(JSON.stringify(pool.refresh)).not.toContain(refreshToken);
  });

  it('gives the same generic 401 for unknown user, wrong password, disabled and hash-less accounts', async () => {
    const { app } = build(users);
    const responses = await Promise.all([
      login(app, 'nobody@example.com'),
      login(app, 'alice@example.com', 'wrong password'),
      login(app, 'disabled@example.com'),
      login(app, 'nohash@example.com', 'whatever'),
    ]);
    for (const r of responses) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ success: false, error: 'Invalid credentials' });
    }
  });

  it('throttles repeated failures per account (429), even for unknown accounts', async () => {
    const { app } = build(users);
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await login(app, 'ghost@example.com', 'x' + i)).status);
    expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
    expect(statuses.slice(3)).toEqual([429, 429]);
    // same behaviour for a real account => no enumeration through throttling
    const real = [];
    for (let i = 0; i < 5; i++) real.push((await login(app, 'alice@example.com', 'bad' + i)).status);
    expect(real).toEqual([401, 401, 401, 429, 429]);
  });

  it('rejects malformed bodies without hitting the database', async () => {
    const { app } = build(users);
    expect((await request(app).post('/login').send({ email: ['a@b.c'], password: 'x' })).status).toBe(400);
    expect((await request(app).post('/login').send({ email: 'a@b.c', password: { $ne: '' } })).status).toBe(400);
  });
});

describe('refresh token rotation', () => {
  it('rotates on every use and the old token cannot be replayed after the grace window', async () => {
    const { app, pool } = build(users);
    const first = (await login(app)).body.data;

    const r1 = await request(app).post('/refresh').send({ refreshToken: first.refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.data.refreshToken).not.toBe(first.refreshToken);
    const sid = jwt.decode(r1.body.data.accessToken).sid;
    expect(sid).toBe(jwt.decode(first.accessToken).sid);

    // push the rotation out of the grace window, then replay the old token => theft detected
    pool.refresh.find((r) => r.token_hash === sha256(first.refreshToken)).used_at = Date.now() - 60_000;
    const replay = await request(app).post('/refresh').send({ refreshToken: first.refreshToken });
    expect(replay.status).toBe(401);

    // the whole family is now dead, including the legitimately rotated token
    const legit = await request(app).post('/refresh').send({ refreshToken: r1.body.data.refreshToken });
    expect(legit.status).toBe(401);
    expect(pool.revoked.has(`sid:${sid}`)).toBe(true);
  });

  it('tolerates a parallel refresh inside the grace window without killing the session', async () => {
    const { app } = build(users);
    const first = (await login(app)).body.data;
    const [a, b] = await Promise.all([
      request(app).post('/refresh').send({ refreshToken: first.refreshToken }),
      request(app).post('/refresh').send({ refreshToken: first.refreshToken }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
  });

  it('rejects unknown, garbage and expired refresh tokens', async () => {
    const { app, pool } = build(users);
    expect((await request(app).post('/refresh').send({ refreshToken: 'x'.repeat(43) })).status).toBe(401);
    expect((await request(app).post('/refresh').send({})).status).toBe(401);
    expect((await request(app).post('/refresh').send({ refreshToken: { a: 1 } })).status).toBe(401);
    const first = (await login(app)).body.data;
    pool.refresh[0].expires_at = Date.now() - 1000;
    expect((await request(app).post('/refresh').send({ refreshToken: first.refreshToken })).status).toBe(401);
  });

  it('refuses to refresh when the membership was removed or the user disabled (role/tenant re-read from DB)', async () => {
    const { app } = build(users);
    const first = (await login(app)).body.data;
    users[0].is_active = false;
    expect((await request(app).post('/refresh').send({ refreshToken: first.refreshToken })).status).toBe(401);
  });

  it('picks up role changes on refresh (token claims are never client supplied)', async () => {
    const { app } = build(users);
    const first = (await login(app)).body.data;
    users[0].role = 'viewer';
    const r = await request(app).post('/refresh').send({ refreshToken: first.refreshToken });
    expect(jwt.decode(r.body.data.accessToken).role).toBe('viewer');
  });
});

describe('logout and verify', () => {
  it('verify works with a valid token and rejects missing/garbage tokens', async () => {
    const { app } = build(users);
    const { accessToken } = (await login(app)).body.data;
    const ok = await request(app).get('/verify').set('Authorization', `Bearer ${accessToken}`);
    expect(ok.status).toBe(200);
    expect(ok.body.user.tenantId).toBe(TENANT);
    expect((await request(app).get('/verify')).status).toBe(401);
    expect((await request(app).get('/verify').set('Authorization', 'Bearer not.a.jwt')).status).toBe(401);
  });

  it('logout invalidates the access token, its session and the refresh token (persisted revocation)', async () => {
    const { app, pool } = build(users);
    const { accessToken, refreshToken } = (await login(app)).body.data;
    const decoded = jwt.decode(accessToken);

    expect((await request(app).post('/logout').set('Authorization', `Bearer ${accessToken}`)).status).toBe(200);

    expect(pool.revoked.has(decoded.jti)).toBe(true);
    expect(pool.revoked.has(`sid:${decoded.sid}`)).toBe(true);
    expect((await request(app).get('/verify').set('Authorization', `Bearer ${accessToken}`)).status).toBe(401);
    expect((await request(app).post('/refresh').send({ refreshToken })).status).toBe(401);
  });

  it('a token for one session being logged out does not affect another session', async () => {
    const { app } = build(users);
    const s1 = (await login(app)).body.data;
    const s2 = (await login(app)).body.data;
    await request(app).post('/logout').set('Authorization', `Bearer ${s1.accessToken}`);
    expect((await request(app).get('/verify').set('Authorization', `Bearer ${s2.accessToken}`)).status).toBe(200);
  });

  it('only a global_admin token can switch the effective tenant via x-tenant-id', async () => {
    const { app } = build(users);
    const mk = (role) => jwt.sign({ userId: 'u', email: 'e@x.y', role, tenantId: TENANT, jti: 'j-' + role }, SECRET, { expiresIn: '5m' });
    const asAgent = await request(app).get('/verify').set('Authorization', `Bearer ${mk('agent')}`).set('x-tenant-id', OTHER_TENANT);
    expect(asAgent.body.user.effectiveTenantId).toBe(TENANT);
    const asGlobal = await request(app).get('/verify').set('Authorization', `Bearer ${mk('global_admin')}`).set('x-tenant-id', OTHER_TENANT);
    expect(asGlobal.body.user.effectiveTenantId).toBe(OTHER_TENANT);
    const bad = await request(app).get('/verify').set('Authorization', `Bearer ${mk('global_admin')}`).set('x-tenant-id', "1' OR '1'='1");
    expect(bad.body.user.effectiveTenantId).toBe(TENANT);
  });

  it('rejects expired, forged (alg none) and wrong-secret tokens', async () => {
    const { app } = build(users);
    const expired = jwt.sign({ userId: 'u', jti: 'a' }, SECRET, { expiresIn: -5 });
    const wrong = jwt.sign({ userId: 'u', jti: 'b' }, 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', { expiresIn: '5m' });
    const noExp = jwt.sign({ userId: 'u', jti: 'c' }, SECRET);
    for (const t of [expired, wrong, noExp]) {
      expect((await request(app).get('/verify').set('Authorization', `Bearer ${t}`)).status).toBe(401);
    }
  });
});


describe('password reset', () => {
  const GENERIC = 'If an account exists for that email address, a password reset link has been sent.';
  const sent = [];
  const mailer = { sendEmail: async (m) => { sent.push(m); return { success: true }; } };
  const forgot = (app, email) => request(app).post('/forgot-password').send({ email });
  const tokenFrom = (mail) => /#token=([A-Za-z0-9_-]+)/.exec(mail.text)[1];
  const settle = () => vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));

  beforeEach(() => { sent.length = 0; });

  it('returns the same generic 202 for known and unknown addresses and only mails real accounts', async () => {
    const { app } = build(users, mailer, { APP_URL: 'https://app.example.com' });
    const known = await forgot(app, 'alice@example.com');
    const unknown = await forgot(app, 'nobody@example.com');
    const disabled = await forgot(app, 'disabled@example.com');
    const malformed = await forgot(app, { $ne: 1 });
    for (const r of [known, unknown, disabled, malformed]) {
      expect(r.status).toBe(202);
      expect(r.body).toEqual({ success: true, message: GENERIC });
    }
    await settle();
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('Alice@Example.com');
    expect(sent[0].text).toContain('https://app.example.com/reset-password#token=');
    expect(sent[0].text).toContain('30 minutes');
  });

  it('stores only a hash of the token, with a 30 minute expiry', async () => {
    const { app, pool } = build(users, mailer, { APP_URL: 'https://app.example.com' });
    await forgot(app, 'alice@example.com');
    await settle();
    const token = tokenFrom(sent[0]);
    expect(pool.resets).toHaveLength(1);
    expect(pool.resets[0].token_hash).toBe(sha256(token));
    expect(JSON.stringify(pool.resets)).not.toContain(token);
    const ttl = pool.resets[0].expires_at - Date.now();
    expect(ttl).toBeGreaterThan(29 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(30 * 60 * 1000);
  });

  it('a newer link retires the previous one', async () => {
    const { app } = build(users, mailer, { APP_URL: 'https://app.example.com' });
    await forgot(app, 'alice@example.com');
    await settle();
    const first = tokenFrom(sent[0]);
    sent.length = 0;
    await forgot(app, 'alice@example.com');
    await settle();
    const second = tokenFrom(sent[0]);
    expect((await request(app).post('/reset-password').send({ token: first, password: 'A brand new passphrase 1' })).status).toBe(400);
    expect((await request(app).post('/reset-password').send({ token: second, password: 'A brand new passphrase 1' })).status).toBe(200);
  });

  it('throttles: per-address requests are silently suppressed (still 202), per-IP gets 429', async () => {
    const { app } = build(users, mailer, { APP_URL: 'https://app.example.com', FORGOT_PASSWORD_MAX_PER_IP: '6' });
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await forgot(app, 'alice@example.com')).status);
    expect(statuses).toEqual([202, 202, 202, 202, 202]);
    await new Promise((r) => setTimeout(r, 100));
    expect(sent.length).toBe(3); // 4th and 5th suppressed
    await forgot(app, 'other1@example.com');
    expect((await forgot(app, 'other2@example.com')).status).toBe(429);
  });

  it('resets the password once, and the token cannot be replayed', async () => {
    const { app, pool } = build(users, mailer, { APP_URL: 'https://app.example.com' });
    await forgot(app, 'alice@example.com');
    await settle();
    const token = tokenFrom(sent[0]);

    const ok = await request(app).post('/reset-password').send({ token, password: 'A brand new passphrase 1' });
    expect(ok.status).toBe(200);
    expect(await bcrypt.compare('A brand new passphrase 1', users[0].password_hash)).toBe(true);
    expect(pool.resets[0].used_at).toBeTruthy();

    const replay = await request(app).post('/reset-password').send({ token, password: 'Another new passphrase 2' });
    expect(replay.status).toBe(400);
    expect(await bcrypt.compare('A brand new passphrase 1', users[0].password_hash)).toBe(true);

    // new password works, old one does not
    expect((await login(app, 'alice@example.com', 'A brand new passphrase 1')).status).toBe(200);
    expect((await login(app, 'alice@example.com', 'correct horse battery')).status).toBe(401);
  });

  it('rejects expired, unknown and malformed tokens and weak passwords (without consuming the token)', async () => {
    const { app, pool } = build(users, mailer, { APP_URL: 'https://app.example.com' });
    await forgot(app, 'alice@example.com');
    await settle();
    const token = tokenFrom(sent[0]);

    expect((await request(app).post('/reset-password').send({ token: 'x'.repeat(43), password: 'A brand new passphrase 1' })).status).toBe(400);
    expect((await request(app).post('/reset-password').send({ token: { $ne: 1 }, password: 'A brand new passphrase 1' })).status).toBe(400);
    const weak = await request(app).post('/reset-password').send({ token, password: 'short' });
    expect(weak.status).toBe(400);
    expect(pool.resets[0].used_at).toBeNull();

    pool.resets[0].expires_at = Date.now() - 1000;
    expect((await request(app).post('/reset-password').send({ token, password: 'A brand new passphrase 1' })).status).toBe(400);
  });

  it('a successful reset revokes every session: refresh tokens and previously issued access tokens', async () => {
    const { app, pool } = build(users, mailer, { APP_URL: 'https://app.example.com' });
    const session = (await login(app)).body.data;
    expect((await request(app).get('/verify').set('Authorization', `Bearer ${session.accessToken}`)).status).toBe(200);

    // make the old access token strictly older than the reset
    await new Promise((r) => setTimeout(r, 1100));
    await forgot(app, 'alice@example.com');
    await settle();
    await request(app).post('/reset-password').send({ token: tokenFrom(sent[0]), password: 'A brand new passphrase 1' });

    expect((await request(app).get('/verify').set('Authorization', `Bearer ${session.accessToken}`)).status).toBe(401);
    expect((await request(app).post('/refresh').send({ refreshToken: session.refreshToken })).status).toBe(401);
    expect(pool.refresh.every((r) => r.revoked_at)).toBe(true);

    // a login after the reset gets a working session
    await new Promise((r) => setTimeout(r, 1100));
    const fresh = (await login(app, 'alice@example.com', 'A brand new passphrase 1')).body.data;
    expect((await request(app).get('/verify').set('Authorization', `Bearer ${fresh.accessToken}`)).status).toBe(200);
  });

  it('without a configured mailer nothing is sent and the link is only logged in development', async () => {
    const warn = vi.fn();
    const mk = (nodeEnv) => {
      const pool = fakePool(users);
      const app = express();
      app.set('trust proxy', 'loopback');
      app.use(express.json());
      app.use(createAuthRouter({
        pool, jwt, bcrypt, jwtConfig,
        mailer: { sendEmail: async () => ({ success: false, code: 'EMAIL_NOT_CONFIGURED' }) },
        env: { ...env, NODE_ENV: nodeEnv, JWT_SECRET: SECRET, APP_URL: 'http://localhost:5173' },
        log: { error() {}, warn, log() {} },
      }));
      return app;
    };

    await forgot(mk('production'), 'alice@example.com');
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(warn.mock.calls.flat().join(' ')).not.toContain('/reset-password#token=');

    warn.mockClear();
    await forgot(mk('development'), 'alice@example.com');
    await vi.waitFor(() => expect(warn.mock.calls.flat().join(' ')).toContain('/reset-password#token='));
  });
});


describe('POST /register (SIGNUP_MODE)', () => {
  const payload = (over = {}) => ({ email: 'New.Person@Example.com', password: 'A long enough passphrase 1', first_name: 'New', last_name: 'Person', company: 'Acme Corp', ...over });
  const register = (app, body) => request(app).post('/register').send(body);
  const GENERIC_OK = (r) => { expect(r.status).toBe(201); expect(r.body.success).toBe(true); expect(r.body.user).toBeUndefined(); };

  it('invite_only: always 403 and never touches the database', async () => {
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'invite_only' });
    const r = await register(app, payload());
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('SIGNUP_DISABLED');
    expect(pool.created.txLog).toEqual([]);
  });

  it('an unknown SIGNUP_MODE value fails closed', async () => {
    const { app } = build(users, null, { SIGNUP_MODE: 'wide-open' });
    expect((await register(app, payload())).status).toBe(403);
  });

  it('open: creates a tenant and a tenant_admin (never global_admin), inside one transaction, password hashed', async () => {
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'open' });
    GENERIC_OK(await register(app, payload()));
    expect(pool.created.txLog).toEqual(['BEGIN', 'COMMIT']);
    expect(pool.created.tenants).toEqual([expect.objectContaining({ name: 'Acme Corp', domain: 'acme-corp' })]);
    expect(pool.created.memberships).toEqual([expect.objectContaining({ role: 'tenant_admin' })]);
    const created = pool.created.users[0];
    expect(created.email).toBe('new.person@example.com');
    expect(created.name).toBe('New Person');
    expect(created.password_hash).not.toContain('passphrase');
    expect(bcrypt.getRounds(created.password_hash)).toBe(10); // test env BCRYPT_ROUNDS=10 (prod default 12)
    expect(await bcrypt.compare('A long enough passphrase 1', created.password_hash)).toBe(true);
    // and the new account can sign in
    expect((await login(app, 'new.person@example.com', 'A long enough passphrase 1')).status).toBe(200);
  });

  it('open: stores the chosen plan, team size and industry on the new tenant and reports status active', async () => {
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'open' });
    const r = await register(app, payload({ plan: 'professional', team_size: '21-50', industry: 'Healthcare' }));
    GENERIC_OK(r);
    expect(r.body.data.status).toBe('active');
    expect(pool.created.tenants[0]).toMatchObject({ plan: 'professional' });
    expect(pool.created.tenants[0].settings.signup_profile).toMatchObject({ team_size: '21-50', industry: 'Healthcare', requested_plan: 'professional' });
    expect(pool.created.subscriptions).toEqual([expect.objectContaining({ planId: 'professional' })]);
  });

  it('open: an unknown plan or a contact-sales plan starts on free; junk team size is ignored', async () => {
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'open' });
    GENERIC_OK(await register(app, payload({ email: 'e1@example.com', plan: 'enterprise', team_size: 'lots' })));
    GENERIC_OK(await register(app, payload({ email: 'e2@example.com', company: 'Other Org', plan: 'does-not-exist' })));
    expect(pool.created.tenants.map((t) => t.plan)).toEqual(['free', 'free']);
    expect(pool.created.tenants[0].settings.signup_profile).toMatchObject({ team_size: null, requested_plan: 'enterprise' });
    expect(pool.created.subscriptions).toEqual([]);
  });

  it('open + auto-approve switched off: the sign-up waits in user approvals, no user or membership exists yet', async () => {
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'open' });
    pool.platform.auto_approve_users = { enabled: false };
    const r = await register(app, payload({ plan: 'professional' }));
    expect(r.status).toBe(201);
    expect(r.body.data.status).toBe('pending_approval');
    expect(pool.created.users).toEqual([]);
    expect(pool.created.memberships).toEqual([]);
    expect(pool.created.approvals).toEqual([expect.objectContaining({ email: 'new.person@example.com', company: 'Acme Corp', plan: 'professional' })]);
    // asking again for the same address gives the same answer and adds nothing
    const again = await register(app, payload());
    expect(again.body.data.status).toBe('pending_approval');
    expect(pool.created.approvals).toHaveLength(1);
    expect((await login(app, 'new.person@example.com', 'A long enough passphrase 1')).status).toBe(401);
  });

  it('open: tenant domain collisions get a suffix instead of failing', async () => {
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'open' });
    await register(app, payload({ email: 'a1@example.com' }));
    await register(app, payload({ email: 'a2@example.com' }));
    const domains = pool.created.tenants.map((t) => t.domain);
    expect(domains[0]).toBe('acme-corp');
    expect(domains[1]).toMatch(/^acme-corp-[0-9a-f]{6}$/);
  });

  it('open: an already registered email gets the identical response and nothing is created', async () => {
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'open' });
    const fresh = await register(app, payload({ email: 'brand.new@example.com' }));
    const taken = await register(app, payload({ email: 'ALICE@example.com' }));
    expect(taken.status).toBe(fresh.status);
    expect(taken.body).toEqual(fresh.body);
    expect(pool.created.users.map((u) => u.email)).toEqual(['brand.new@example.com']);
    expect(pool.created.txLog.filter((x) => x === 'ROLLBACK')).toHaveLength(1);
    expect(users.find((u) => u.email === 'Alice@Example.com').password_hash).not.toBeNull();
  });

  it('first_user_bootstrap: the first user of an empty database becomes global_admin; the second is refused', async () => {
    users.length = 0;
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'first_user_bootstrap' });
    GENERIC_OK(await register(app, payload()));
    expect(pool.created.memberships).toEqual([expect.objectContaining({ role: 'global_admin' })]);

    const second = await register(app, payload({ email: 'second@example.com' }));
    expect(second.status).toBe(403);
    expect(pool.created.users).toHaveLength(1);
  });

  it('first_user_bootstrap is the default and behaves like invite_only once a user exists', async () => {
    const { app } = build(users, null, {});
    expect((await register(app, payload())).status).toBe(403);
  });

  it('validates input with clear 400s and writes nothing', async () => {
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'open' });
    const bad = [
      payload({ email: 'not-an-email' }), payload({ email: ['a@b.co'] }), payload({ password: 'short' }),
      payload({ password: { $ne: '' } }), payload({ company: '' }), payload({ company: 'x' }),
      payload({ first_name: '', last_name: '' }), payload({ company: 'A'.repeat(101) }),
    ];
    for (const body of bad) expect((await register(app, body)).status).toBe(400);
    expect(pool.created.txLog).toEqual([]);
  });

  it('throttles sign-ups per IP (429)', async () => {
    const { app } = build(users, null, { SIGNUP_MODE: 'open', SIGNUP_MAX_PER_IP_PER_HOUR: '3' });
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await register(app, payload({ email: `u${i}@example.com`, company: `Org ${i}` }))).status);
    expect(codes).toEqual([201, 201, 201, 429, 429]);
  });

  it('rolls back and answers 500 (no internals) when a write fails midway', async () => {
    const { app, pool } = build(users, null, { SIGNUP_MODE: 'open' });
    const realConnect = pool.connect.bind(pool);
    pool.connect = async () => {
      const c = await realConnect();
      const q = c.query.bind(c);
      c.query = async (sql, params) => { if (/^INSERT INTO tenant_memberships/.test(sql.trim())) throw new Error('db exploded'); return q(sql, params); };
      return c;
    };
    const r = await register(app, payload());
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('exploded');
    expect(pool.created.txLog).toContain('ROLLBACK');
    expect(pool.created.users).toHaveLength(0);
    expect(pool.created.tenants).toHaveLength(0);
  });
});


describe('signup helpers', () => {
  it('getSignupMode', () => {
    expect(getSignupMode({})).toBe('first_user_bootstrap');
    expect(getSignupMode({ SIGNUP_MODE: ' OPEN ' })).toBe('open');
    expect(getSignupMode({ SIGNUP_MODE: 'nonsense' })).toBe('invite_only');
  });
  it('slugifyTenantDomain', () => {
    expect(slugifyTenantDomain('Acme, Inc. (EU)')).toBe('acme-inc-eu');
    expect(slugifyTenantDomain('Zürich Café')).toBe('zurich-cafe');
    expect(slugifyTenantDomain('!!!')).toBe('workspace');
    expect(slugifyTenantDomain('x'.repeat(80)).length).toBeLessThanOrEqual(40);
  });
});


describe('tenant security policy enforcement', () => {
  const ALICE = 'aaaaaaaa-0000-0000-0000-000000000001';
  const KEY = { TWO_FACTOR_ENCRYPTION_KEY: 'a'.repeat(64) };
  const policy = (pool, over) => pool.policies.set(TENANT, over);
  const addReset = (pool, userId = ALICE) => {
    const token = `reset-${crypto.randomBytes(24).toString('hex')}`;
    pool.resets.push({ user_id: userId, token_hash: sha256(token), expires_at: Date.now() + 60000, used_at: null });
    return token;
  };
  const reset = (app, token, password) => request(app).post('/reset-password').send({ token, password });

  describe('password rules', () => {
    it('sign-up applies the default policy: upper + lower + number, minimum 10', async () => {
      const { app } = build(users, null, { SIGNUP_MODE: 'open' });
      const body = (password) => ({ email: 'p@example.com', password, first_name: 'P', last_name: 'Q', company: 'Acme Corp' });
      const lower = await request(app).post('/register').send(body('only lowercase letters here'));
      expect(lower.status).toBe(400);
      expect(lower.body.error).toMatch(/uppercase/);
      expect((await request(app).post('/register').send(body('NoDigitsHere Abc'))).body.error).toMatch(/number/);
      expect((await request(app).post('/register').send(body('Sh0rt'))).status).toBe(400);
      expect((await request(app).post('/register').send(body('Reasonable Passphrase 42'))).status).toBe(201);
    });

    it('reset-password enforces the tenant policy without burning the link, then accepts a compliant password', async () => {
      const { app, pool } = build(users);
      policy(pool, { password_policy: { min_length: 16, require_symbols: true } });
      const token = addReset(pool);
      const weak = await reset(app, token, 'Compliant Enough 123');
      expect(weak.status).toBe(400);
      expect(weak.body.error).toMatch(/symbol/);
      expect(pool.resets[0].used_at).toBeNull(); // not consumed
      const short = await reset(app, token, 'Sh0rt!pass');
      expect(short.body.error).toMatch(/between 16 and 128/);
      const ok = await reset(app, token, 'Compliant Enough 123!');
      expect(ok.status).toBe(200);
    });

    it('reset-password rejects reuse of the last N passwords and remembers the replaced one', async () => {
      const { app, pool } = build(users);
      policy(pool, { password_policy: { history_count: 3, require_symbols: false } });
      users[0].password_hash = bcrypt.hashSync('Current Passphrase 1', 10);
      const reused = await reset(app, addReset(pool), 'Current Passphrase 1');
      expect(reused.status).toBe(400);
      expect(reused.body.error).toMatch(/last 3 passwords/);
      pool.history.push({ user_id: ALICE, password_hash: bcrypt.hashSync('Older Passphrase 22', 10) });
      expect((await reset(app, addReset(pool), 'Older Passphrase 22')).status).toBe(400);
      const ok = await reset(app, addReset(pool), 'Brand New Passphrase 3');
      expect(ok.status).toBe(200);
      // the replaced hash went into the history
      expect(pool.history.some((h) => bcrypt.compareSync('Current Passphrase 1', h.password_hash))).toBe(true);
    });

    it('the strictest policy of every tenant the user belongs to applies', async () => {
      const { app, pool } = build(users);
      pool.policies.set(TENANT, { password_policy: { min_length: 10 } });
      pool.policies.set(OTHER_TENANT, { password_policy: { min_length: 20 } });
      users.push({ ...users[0], tenant_id: OTHER_TENANT, joined_at: 2 });
      const res = await reset(app, addReset(pool), 'Twelve Chars 12');
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/between 20 and 128/);
    });
  });

  describe('IP allowlist at sign-in', () => {
    it('blocks an address outside the allowlist only after the password was right, and honours X-Forwarded-For via trust proxy', async () => {
      const { app, pool } = build(users);
      policy(pool, { ip_whitelist: ['203.0.113.0/24', '2001:db8::/32'] });
      const wrong = await login(app, 'alice@example.com', 'nope nope nope');
      expect(wrong.status).toBe(401); // no hint about the allowlist to someone who does not know the password
      const blocked = await login(app);
      expect(blocked.status).toBe(403);
      expect(blocked.body).toMatchObject({ success: false, code: 'IP_NOT_ALLOWED' });
      expect(blocked.body.data).toBeUndefined();
      expect((await login(app).set('X-Forwarded-For', '203.0.113.77')).status).toBe(200);
      expect((await login(app).set('X-Forwarded-For', '2001:db8:1::5')).status).toBe(200);
      expect((await login(app).set('X-Forwarded-For', '198.51.100.9')).status).toBe(403);
    });

    it('global admins are exempt (a wrong list can never lock the platform administrator out)', async () => {
      const { app, pool } = build(users);
      users[0].role = 'global_admin';
      policy(pool, { ip_whitelist: ['203.0.113.7'] });
      expect((await login(app)).status).toBe(200);
    });

    it('applies on refresh too: a blocked address cannot extend the session', async () => {
      const { app, pool } = build(users);
      const { refreshToken } = (await login(app)).body.data;
      policy(pool, { ip_whitelist: ['203.0.113.7'] });
      const denied = await request(app).post('/refresh').send({ refreshToken });
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('IP_NOT_ALLOWED');
      // from an allowed address a fresh session refreshes normally
      const second = (await login(app).set('X-Forwarded-For', '203.0.113.7')).body.data;
      const allowed = await request(app).post('/refresh').set('X-Forwarded-For', '203.0.113.7').send({ refreshToken: second.refreshToken });
      expect(allowed.status).toBe(200);
    });
  });

  describe('session lifetimes', () => {
    it('the idle timeout becomes the refresh-token lifetime and caps the access token', async () => {
      const { app, pool } = build(users, null, { JWT_EXPIRES_IN: '60m' });
      policy(pool, { session_timeout_minutes: 20 });
      const res = await login(app);
      const claims = jwt.decode(res.body.data.accessToken);
      expect(claims.exp - claims.iat).toBe(20 * 60);
      const row = pool.refresh[0];
      const ttl = (row.expires_at - Date.now()) / 1000;
      expect(ttl).toBeGreaterThan(20 * 60 - 5);
      expect(ttl).toBeLessThanOrEqual(20 * 60);
    });

    it('without a stored policy the platform defaults apply (480 min idle, 15 min access token)', async () => {
      const { app, pool } = build(users);
      const res = await login(app);
      const claims = jwt.decode(res.body.data.accessToken);
      expect(claims.exp - claims.iat).toBe(15 * 60);
      expect((pool.refresh[0].expires_at - Date.now()) / 1000).toBeGreaterThan(479 * 60);
    });

    it('refresh refuses a session older than max_session_age_hours and revokes it', async () => {
      const { app, pool } = build(users);
      policy(pool, { max_session_age_hours: 1 });
      const first = (await login(app)).body.data;
      // a valid refresh within the age limit rotates and carries the session start over
      const rotated = await request(app).post('/refresh').send({ refreshToken: first.refreshToken });
      expect(rotated.status).toBe(200);
      const startedAt = pool.refresh[0].session_started_at;
      expect(pool.refresh[1].session_started_at).toBe(startedAt);
      // the refresh-token lifetime is clamped to the remaining session time
      expect(pool.refresh[1].expires_at - Date.now()).toBeLessThanOrEqual(3600 * 1000);
      // age the whole session by two hours
      pool.refresh.forEach((r) => { r.session_started_at = Date.now() - 2 * 3600 * 1000; });
      const expired = await request(app).post('/refresh').send({ refreshToken: rotated.body.data.refreshToken });
      expect(expired.status).toBe(401);
      expect(expired.body.code).toBe('SESSION_EXPIRED');
      expect(pool.refresh.every((r) => r.revoked_at)).toBe(true);
    });
  });

  describe('required two-factor', () => {
    it('answers mfa_enrollment_required with a limited token instead of a session', async () => {
      const { app, pool } = build(users, null, KEY);
      policy(pool, { two_factor_required: true });
      const res = await login(app);
      expect(res.status).toBe(200);
      expect(res.body.data.mfa_enrollment_required).toBe(true);
      expect(res.body.data.accessToken).toBeUndefined();
      expect(res.body.data.refreshToken).toBeUndefined();
      expect(pool.refresh).toHaveLength(0);
      const token = res.body.data.enrollment_token;
      // it is not an access token anywhere else
      expect((await request(app).get('/verify').set('Authorization', `Bearer ${token}`)).status).toBe(401);
      expect((await request(app).get('/2fa/status').set('Authorization', `Bearer ${token}`)).status).toBe(401);
      expect((await request(app).post('/logout').set('Authorization', `Bearer ${token}`)).status).toBe(401);
      expect(() => jwtConfig.verifyJwt(jwt, token, jwtConfig.getJwtSecret(env))).toThrow();
    });

    it('users that already have two-factor get the normal challenge (bound to the tenant), not an enrollment', async () => {
      const { app, pool } = build(users, null, KEY);
      policy(pool, { two_factor_required: true });
      pool.twoFactor.add(ALICE);
      users.find((u) => u.id === ALICE).two_factor_enabled = true; // what the login join reports
      const res = await login(app);
      expect(res.body.data.mfa_required).toBe(true);
      expect(res.body.data.mfa_enrollment_required).toBeUndefined();
      expect(pool.challenges[0].tenant_id).toBe(TENANT);
    });

    it('is not enforced when the server cannot enrol anyone (no TWO_FACTOR_ENCRYPTION_KEY)', async () => {
      const { app, pool } = build(users);
      policy(pool, { two_factor_required: true });
      const res = await login(app);
      expect(res.body.data.accessToken).toBeTruthy();
    });

    it('refresh refuses and revokes a session whose tenant now requires two-factor', async () => {
      const { app, pool } = build(users, null, KEY);
      const first = (await login(app)).body.data;
      policy(pool, { two_factor_required: true });
      const res = await request(app).post('/refresh').send({ refreshToken: first.refreshToken });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('MFA_ENROLLMENT_REQUIRED');
      expect(pool.refresh.every((r) => r.revoked_at)).toBe(true);
    });
  });
});
