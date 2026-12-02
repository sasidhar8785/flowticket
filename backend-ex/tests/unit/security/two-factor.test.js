import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'crypto';
import express from 'express';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import jwtConfig from '../../../shared/jwt-config.cjs';
import { base32Decode, base32Encode, hotp } from '../../../shared/totp.js';
import {
  buildOtpauthUri, decryptSecret, encryptSecret, generateBackupCodes, generateTotpSecret, getTwoFactorKey,
  hashBackupCode, normalizeBackupCode, parseSecondFactor, issueMfaChallenge, verifyMfaChallengeToken,
} from '../../../shared/two-factor.js';
import { createPolicyStore } from '../../../shared/security-policy.js';
import { createAuthRouter, sha256 } from '../../../microservices/auth-service/auth-router.js';

// bcrypt-heavy, and supertest opens an ephemeral port per request: tolerate a stray connection from another process
vi.setConfig({ testTimeout: 120000, retry: 2 });

const SECRET = 'k8Qz!rT3vL0pX9mB2nC7dF5gH1jW6yUe-aS4oI8uP';
const KEY_HEX = crypto.randomBytes(32).toString('hex');
const baseEnv = {
  NODE_ENV: 'production', JWT_SECRET: SECRET, BCRYPT_ROUNDS: '10', TWO_FACTOR_ENCRYPTION_KEY: KEY_HEX,
  TWO_FACTOR_MAX_FAILURES: '3', LOGIN_MAX_FAILURES_PER_ACCOUNT: '50', LOGIN_MAX_FAILURES_PER_IP: '500',
};
const TENANT = '10000000-0000-0000-0000-000000000001';
const PASSWORD = 'correct horse battery';

const codeAt = (secret, offset = 0) => hotp(base32Decode(secret), Math.floor(Date.now() / 30000) + offset);

/** In-memory stand-in for the queries issued by the auth router + 2FA routes. */
function fakePool(users) {
  const s = { policies: new Map(), tf: new Map(), backup: [], challenges: new Map(), refresh: [], revoked: new Map(), revokedAt: new Map() };
  const run = async (sql, params = []) => {
    const t = sql.replace(/\s+/g, ' ').trim();
    if (t === 'BEGIN' || t === 'COMMIT' || t === 'ROLLBACK') return { rows: [] };

    // ----- users
    if (/FROM users u JOIN tenant_memberships/.test(t) && /LOWER\(u\.email\)/.test(t)) {
      const u = users.find((x) => x.email.toLowerCase() === params[0] && x.is_active);
      return { rows: u ? [{ ...u, two_factor_enabled: s.tf.get(u.id)?.status === 'enabled' }] : [] };
    }
    if (/FROM users u JOIN tenant_memberships/.test(t) && /u\.id = \$1/.test(t)) {
      return { rows: users.filter((u) => u.id === params[0] && u.is_active).slice(0, 1) };
    }
    if (/^SELECT password_hash FROM users WHERE id = \$1/.test(t)) {
      const u = users.find((x) => x.id === params[0] && x.is_active);
      return { rows: u ? [{ password_hash: u.password_hash }] : [] };
    }
    if (/^UPDATE users SET two_factor_enabled = (true|false)/.test(t)) {
      users.find((x) => x.id === params[0]).two_factor_enabled = /= true/.test(t);
      return { rows: [] };
    }
    if (/^UPDATE users/.test(t)) return { rows: [] };

    // ----- user_two_factor
    if (/^SELECT secret_encrypted, status, last_used_step FROM user_two_factor/.test(t)) {
      const r = s.tf.get(params[0]);
      return { rows: r ? [{ secret_encrypted: r.secret_encrypted, status: r.status, last_used_step: r.last_used_step }] : [] };
    }
    if (/^SELECT 1 FROM user_two_factor WHERE user_id/.test(t)) return { rows: s.tf.get(params[0])?.status === 'enabled' ? [{}] : [] };
    if (/^INSERT INTO user_two_factor /.test(t)) {
      const existing = s.tf.get(params[0]);
      if (existing?.status === 'enabled') return { rows: [] };
      s.tf.set(params[0], { secret_encrypted: params[1], status: 'pending', last_used_step: null, failed_attempts: 0, locked_until: null });
      return { rows: [{ user_id: params[0] }] };
    }
    if (/^UPDATE user_two_factor SET failed_attempts = CASE/.test(t)) {
      const r = s.tf.get(params[0]);
      if (!r || (r.locked_until && r.locked_until > Date.now())) return { rows: [] };
      r.failed_attempts = r.locked_until && r.locked_until <= Date.now() ? 1 : r.failed_attempts + 1;
      r.locked_until = r.failed_attempts >= params[1] ? Date.now() + Number(params[2]) * 1000 : null;
      return { rows: [{ failed_attempts: r.failed_attempts }] };
    }
    if (/^UPDATE user_two_factor SET last_used_step/.test(t)) {
      const r = s.tf.get(params[0]);
      if (!r || (r.last_used_step !== null && r.last_used_step >= params[1])) return { rows: [] };
      r.last_used_step = params[1];
      return { rows: [{ user_id: params[0] }] };
    }
    if (/^UPDATE user_two_factor SET failed_attempts = 0/.test(t)) {
      const r = s.tf.get(params[0]);
      if (r) { r.failed_attempts = 0; r.locked_until = null; }
      return { rows: [] };
    }
    if (/^UPDATE user_two_factor SET status = 'enabled'/.test(t)) {
      const r = s.tf.get(params[0]);
      if (!r || r.status !== 'pending') return { rows: [] };
      r.status = 'enabled'; r.failed_attempts = 0; r.locked_until = null;
      return { rows: [{ user_id: params[0] }] };
    }
    if (/^DELETE FROM user_two_factor WHERE user_id/.test(t)) { s.tf.delete(params[0]); return { rows: [] }; }

    // ----- backup codes
    if (/^DELETE FROM user_two_factor_backup_codes/.test(t)) {
      s.backup = s.backup.filter((b) => b.user_id !== params[0]);
      return { rows: [] };
    }
    if (/^INSERT INTO user_two_factor_backup_codes/.test(t)) {
      params[1].forEach((h) => s.backup.push({ user_id: params[0], code_hash: h, used_at: null }));
      return { rows: [] };
    }
    if (/^SELECT COUNT\(\*\)::int AS n FROM user_two_factor_backup_codes/.test(t)) {
      return { rows: [{ n: s.backup.filter((b) => b.user_id === params[0] && !b.used_at).length }] };
    }
    if (/^UPDATE user_two_factor_backup_codes SET used_at/.test(t)) {
      const b = s.backup.find((x) => x.user_id === params[0] && x.code_hash === params[1] && !x.used_at);
      if (!b) return { rows: [] };
      b.used_at = Date.now();
      return { rows: [{ id: 'x' }] };
    }

    // ----- challenges
    if (/^INSERT INTO auth_mfa_challenges/.test(t)) {
      s.challenges.set(params[0], { user_id: params[1], attempts: 0, expires_at: Date.now() + Number(params[2]) * 1000, consumed_at: null, tenant_id: params[3] ?? null });
      return { rows: [] };
    }
    if (/^DELETE FROM auth_mfa_challenges/.test(t)) return { rows: [] };
    if (/^SELECT user_id, attempts, tenant_id FROM auth_mfa_challenges/.test(t)) {
      const c = s.challenges.get(params[0]);
      return { rows: c && !c.consumed_at && c.expires_at > Date.now() ? [{ user_id: c.user_id, attempts: c.attempts, tenant_id: c.tenant_id }] : [] };
    }
    if (/^UPDATE auth_mfa_challenges SET attempts/.test(t)) { s.challenges.get(params[0]).attempts += 1; return { rows: [] }; }
    if (/^UPDATE auth_mfa_challenges SET consumed_at/.test(t)) {
      const c = s.challenges.get(params[0]);
      if (!c || c.consumed_at || c.expires_at <= Date.now() || c.attempts >= params[1]) return { rows: [] };
      c.consumed_at = Date.now();
      return { rows: [{ user_id: c.user_id }] };
    }

    // ----- sessions
    if (/^INSERT INTO auth_refresh_tokens/.test(t)) {
      s.refresh.push({ user_id: params[0], tenant_id: params[1], family_id: params[2], token_hash: params[3], revoked_at: null });
      return { rows: [] };
    }
    if (/^SELECT DISTINCT family_id FROM auth_refresh_tokens/.test(t)) {
      const fams = [...new Set(s.refresh.filter((r) => r.user_id === params[0] && !r.revoked_at && (!params[1] || r.family_id !== params[1])).map((r) => r.family_id))];
      return { rows: fams.map((family_id) => ({ family_id })) };
    }
    if (/^UPDATE auth_refresh_tokens SET revoked_at/.test(t)) {
      s.refresh.filter((x) => (/family_id/.test(t) ? x.family_id === params[0] : x.user_id === params[0]) && !x.revoked_at).forEach((x) => { x.revoked_at = Date.now(); });
      return { rows: [] };
    }
    if (/^INSERT INTO auth_revoked_tokens/.test(t)) {
      s.revoked.set(params[0], Date.now() + Number(params[2] ?? 0) * 1000 + 1e9);
      s.revokedAt.set(params[0], Date.now());
      return { rows: [] };
    }
    if (/^SELECT 1 FROM auth_revoked_tokens/.test(t)) {
      const live = (id) => s.revoked.has(id) && s.revoked.get(id) > Date.now();
      return { rows: params[0].some(live) ? [{}] : [] };
    }
    if (/^DELETE FROM auth_revoked_tokens/.test(t)) return { rows: [] };
    if (/^SELECT settings FROM tenant_security_settings/.test(t)) return { rows: s.policies.has(params[0]) ? [{ settings: s.policies.get(params[0]) }] : [] };
    throw new Error(`unexpected SQL: ${t}`);
  };
  return {
    s, query: run,
    async connect() { return { query: run, release() {} }; },
  };
}

function build(users, extraEnv = {}) {
  const pool = fakePool(users);
  const env = { ...baseEnv, ...extraEnv };
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(express.json());
  const log = { error() {}, warn() {}, log() {} };
  app.use(createAuthRouter({ pool, jwt, bcrypt, jwtConfig, env, log, policyStore: createPolicyStore({ pool, ttlMs: 0, log }) }));
  return { app, pool, env };
}

let users;
beforeEach(() => {
  users = [
    { id: 'aaaaaaaa-0000-0000-0000-000000000001', email: 'alice@example.com', name: 'Alice', password_hash: bcrypt.hashSync(PASSWORD, 10), role: 'agent', tenant_id: TENANT, is_active: true, joined_at: 1 },
    { id: 'aaaaaaaa-0000-0000-0000-000000000002', email: 'bob@example.com', name: 'Bob', password_hash: bcrypt.hashSync(PASSWORD, 10), role: 'agent', tenant_id: TENANT, is_active: true, joined_at: 1 },
    { id: 'aaaaaaaa-0000-0000-0000-000000000003', email: 'sso@example.com', name: 'Sso', password_hash: null, role: 'agent', tenant_id: TENANT, is_active: true, joined_at: 1 },
  ];
});

const login = (app, email = 'alice@example.com', password = PASSWORD) => request(app).post('/login').send({ email, password });
const authed = (req, token) => req.set('Authorization', `Bearer ${token}`);

/** Signs in and returns the access token. */
async function signIn(app, email) {
  const res = await login(app, email);
  expect(res.status).toBe(200);
  return res.body.data;
}

/** Runs setup + verify for the user behind `token`; returns {secret, backupCodes}. */
async function enable(app, token) {
  const setup = await authed(request(app).post('/2fa/setup'), token);
  expect(setup.status).toBe(200);
  const { secret } = setup.body.data;
  // confirm with the PREVIOUS step so the current step's code is still unused for the sign-in tests
  const verify = await authed(request(app).post('/2fa/verify'), token).send({ code: codeAt(secret, -1) });
  expect(verify.status).toBe(200);
  return { secret, backupCodes: verify.body.data.backup_codes };
}

describe('two-factor helpers', () => {
  it('base32 encodes what the decoder decodes (RFC 4648 vectors)', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Encode(Buffer.from('fo'))).toBe('MZXQ');
    const raw = crypto.randomBytes(20);
    expect(base32Decode(base32Encode(raw)).equals(raw)).toBe(true);
    expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });

  it('encrypts secrets with AES-256-GCM bound to the user and rejects tampering / wrong keys', () => {
    const key = getTwoFactorKey({ TWO_FACTOR_ENCRYPTION_KEY: KEY_HEX });
    const blob = encryptSecret('JBSWY3DPEHPK3PXP', key, 'user-1');
    expect(blob).not.toContain('JBSWY3DPEHPK3PXP');
    expect(blob.startsWith('v1.')).toBe(true);
    expect(decryptSecret(blob, key, 'user-1')).toBe('JBSWY3DPEHPK3PXP');
    expect(encryptSecret('JBSWY3DPEHPK3PXP', key, 'user-1')).not.toBe(blob); // random IV
    expect(() => decryptSecret(blob, key, 'user-2')).toThrow();
    expect(() => decryptSecret(blob, crypto.randomBytes(32), 'user-1')).toThrow();
    const parts = blob.split('.');
    parts[3] = Buffer.from('tampered-bytes').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), key, 'user-1')).toThrow();
    expect(() => encryptSecret('x', null, 'user-1')).toThrow();
  });

  it('only falls back to a dev key in development/test, never in production-like environments', () => {
    expect(getTwoFactorKey({ NODE_ENV: 'production' })).toBeNull();
    expect(getTwoFactorKey({})).toBeNull();
    expect(getTwoFactorKey({ NODE_ENV: 'staging' })).toBeNull();
    expect(getTwoFactorKey({ NODE_ENV: 'development' })).toHaveLength(32);
    expect(getTwoFactorKey({ NODE_ENV: 'test' })).toHaveLength(32);
    expect(getTwoFactorKey({ NODE_ENV: 'production', TWO_FACTOR_ENCRYPTION_KEY: KEY_HEX })).toHaveLength(32);
    expect(getTwoFactorKey({ NODE_ENV: 'production', TWO_FACTOR_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64') })).toHaveLength(32);
    // set but unusable: never silently replaced by the dev key
    expect(getTwoFactorKey({ NODE_ENV: 'development', TWO_FACTOR_ENCRYPTION_KEY: 'too-short' })).toBeNull();
  });

  it('builds an otpauth URI authenticator apps accept', () => {
    const uri = buildOtpauthUri({ issuer: 'FlowTicket', account: 'a+b@example.com', secret: 'JBSWY3DPEHPK3PXP' });
    const url = new URL(uri);
    expect(url.protocol).toBe('otpauth:');
    expect(url.host).toBe('totp');
    expect(decodeURIComponent(url.pathname)).toBe('/FlowTicket:a+b@example.com');
    expect(url.searchParams.get('secret')).toBe('JBSWY3DPEHPK3PXP');
    expect(url.searchParams.get('issuer')).toBe('FlowTicket');
    expect(url.searchParams.get('digits')).toBe('6');
    expect(url.searchParams.get('period')).toBe('30');
  });

  it('generates 10 unique backup codes and parses what users type', () => {
    const codes = generateBackupCodes();
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(normalizeBackupCode(codes[0].toUpperCase().replace('-', ' '))).toBe(codes[0].replace('-', ''));
    expect(normalizeBackupCode('abc')).toBeNull();
    expect(parseSecondFactor('123 456')).toEqual({ type: 'totp', code: '123456' });
    expect(parseSecondFactor(codes[1])).toEqual({ type: 'backup', code: codes[1].replace('-', '') });
    expect(parseSecondFactor('12345')).toBeNull();
    expect(parseSecondFactor(123456)).toBeNull();
    expect(parseSecondFactor({ $ne: '' })).toBeNull();
    expect(hashBackupCode('u1', 'abcde23456')).not.toBe(hashBackupCode('u2', 'abcde23456'));
  });

  it('mfa_token is domain separated: valid only as a challenge, never as an access token (and vice versa)', async () => {
    const pool = fakePool(users);
    const token = await issueMfaChallenge({ pool, jwt, jwtConfig, env: baseEnv, userId: users[0].id });
    expect(verifyMfaChallengeToken({ jwt, jwtConfig, env: baseEnv, token })).toMatchObject({ userId: users[0].id });
    expect(() => jwt.verify(token, SECRET, { algorithms: ['HS256'] })).toThrow();
    const decoded = jwt.decode(token);
    expect(decoded.exp - decoded.iat).toBe(300);
    const access = jwt.sign({ userId: users[0].id }, SECRET, { algorithm: 'HS256', expiresIn: '5m' });
    expect(verifyMfaChallengeToken({ jwt, jwtConfig, env: baseEnv, token: access })).toBeNull();
    expect(verifyMfaChallengeToken({ jwt, jwtConfig, env: baseEnv, token: 'garbage' })).toBeNull();
    expect(verifyMfaChallengeToken({ jwt, jwtConfig, env: baseEnv, token: undefined })).toBeNull();
    // same secret derivation but a missing "mfa" type claim is rejected
    const noType = jwt.sign({}, jwtConfig.getDerivedSecret('mfa-challenge', baseEnv), { algorithm: 'HS256', expiresIn: 60, jwtid: 'x', subject: 'y', audience: 'flowticket:mfa' });
    expect(verifyMfaChallengeToken({ jwt, jwtConfig, env: baseEnv, token: noType })).toBeNull();
  });
});

describe('POST /2fa/setup', () => {
  it('requires authentication', async () => {
    const { app } = build(users);
    expect((await request(app).post('/2fa/setup')).status).toBe(401);
    expect((await request(app).post('/2fa/verify').send({ code: '123456' })).status).toBe(401);
    expect((await request(app).post('/2fa/disable').send({})).status).toBe(401);
    expect((await request(app).get('/2fa/status')).status).toBe(401);
  });

  it('returns an otpauth URI + base32 secret and stores only the encrypted secret as pending', async () => {
    const { app, pool } = build(users);
    const { accessToken } = await signIn(app);
    const res = await authed(request(app).post('/2fa/setup'), accessToken);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { secret, otpauth_uri: uri } = res.body.data;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(new URL(uri).searchParams.get('secret')).toBe(secret);
    const stored = pool.s.tf.get(users[0].id);
    expect(stored.status).toBe('pending');
    expect(stored.secret_encrypted).not.toContain(secret);
    expect(decryptSecret(stored.secret_encrypted, getTwoFactorKey(baseEnv), users[0].id)).toBe(secret);
    expect(users[0].two_factor_secret).toBeUndefined(); // the legacy plaintext column is never written
  });

  it('refuses in production without an encryption key, but works with the dev fallback in development', async () => {
    const prod = build(users, { TWO_FACTOR_ENCRYPTION_KEY: '' });
    const { accessToken } = await signIn(prod.app);
    const res = await authed(request(prod.app).post('/2fa/setup'), accessToken);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('TWO_FACTOR_NOT_CONFIGURED');
    expect(prod.pool.s.tf.size).toBe(0);
    const status = await authed(request(prod.app).get('/2fa/status'), accessToken);
    expect(status.body.data.available).toBe(false);

    const dev = build(users, { NODE_ENV: 'development', TWO_FACTOR_ENCRYPTION_KEY: '' });
    const devToken = (await signIn(dev.app)).accessToken;
    expect((await authed(request(dev.app).post('/2fa/setup'), devToken)).status).toBe(200);
  });

  it('rejects a second setup once 2FA is enabled, and re-running before confirmation replaces the pending secret', async () => {
    const { app } = build(users);
    const { accessToken } = await signIn(app);
    const first = await authed(request(app).post('/2fa/setup'), accessToken);
    const second = await authed(request(app).post('/2fa/setup'), accessToken);
    expect(second.body.data.secret).not.toBe(first.body.data.secret);
    // the first secret no longer confirms
    expect((await authed(request(app).post('/2fa/verify'), accessToken).send({ code: codeAt(first.body.data.secret) })).status).toBe(400);
    await authed(request(app).post('/2fa/verify'), accessToken).send({ code: codeAt(second.body.data.secret) });
    const again = await authed(request(app).post('/2fa/setup'), accessToken);
    expect(again.status).toBe(409);
  });
});

describe('POST /2fa/verify', () => {
  it('needs a pending setup', async () => {
    const { app } = build(users);
    const { accessToken } = await signIn(app);
    expect((await authed(request(app).post('/2fa/verify'), accessToken).send({ code: '123456' })).status).toBe(409);
  });

  it('rejects wrong / malformed codes without enabling', async () => {
    const { app, pool } = build(users, { TWO_FACTOR_MAX_FAILURES: '50' });
    const { accessToken } = await signIn(app);
    const { secret } = (await authed(request(app).post('/2fa/setup'), accessToken)).body.data;
    const wrong = codeAt(secret) === '000000' ? '111111' : '000000';
    for (const code of [wrong, '12', 'abcdef', 123456, null, { $ne: 1 }]) {
      const r = await authed(request(app).post('/2fa/verify'), accessToken).send({ code });
      expect(r.status).toBe(400);
    }
    expect(pool.s.tf.get(users[0].id).status).toBe('pending');
  });

  it('enables 2FA and returns 10 single-use backup codes once, stored hashed', async () => {
    const { app, pool } = build(users);
    const { accessToken } = await signIn(app);
    const { backupCodes } = await enable(app, accessToken);
    expect(backupCodes).toHaveLength(10);
    expect(pool.s.tf.get(users[0].id).status).toBe('enabled');
    expect(users[0].two_factor_enabled).toBe(true);
    expect(pool.s.backup).toHaveLength(10);
    const stored = JSON.stringify(pool.s.backup);
    for (const c of backupCodes) {
      expect(stored).not.toContain(c);
      expect(stored).not.toContain(c.replace('-', ''));
    }
    const status = await authed(request(app).get('/2fa/status'), accessToken);
    expect(status.body.data).toMatchObject({ enabled: true, pending: false, backup_codes_remaining: 10 });
  });

  it('locks the user out after repeated wrong codes (429) even for a correct one', async () => {
    const { app } = build(users);
    const { accessToken } = await signIn(app);
    const { secret } = (await authed(request(app).post('/2fa/setup'), accessToken)).body.data;
    for (let i = 0; i < 3; i++) await authed(request(app).post('/2fa/verify'), accessToken).send({ code: '000000' });
    const blocked = await authed(request(app).post('/2fa/verify'), accessToken).send({ code: codeAt(secret) });
    expect(blocked.status).toBe(429);
  });
});

describe('login with 2FA', () => {
  async function setup(extraEnv) {
    const ctx = build(users, extraEnv);
    const first = await signIn(ctx.app);
    const factor = await enable(ctx.app, first.accessToken);
    return { ...ctx, ...factor };
  }

  it('password alone returns only an mfa_token (no access / refresh token)', async () => {
    const { app, pool } = await setup();
    const sessionsBefore = pool.s.refresh.length;
    const res = await login(app);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ mfa_required: true, mfa_token: expect.any(String) });
    expect(pool.s.refresh).toHaveLength(sessionsBefore); // no session created
    const { mfa_token: mfaToken } = res.body.data;
    // not usable as an access token anywhere
    expect((await authed(request(app).get('/verify'), mfaToken)).status).toBe(401);
    expect((await authed(request(app).get('/2fa/status'), mfaToken)).status).toBe(401);
  });

  it('wrong password still gives the same generic 401 for a 2FA account', async () => {
    const { app } = await setup();
    const res = await login(app, 'alice@example.com', 'wrong password');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, error: 'Invalid credentials' });
  });

  it('a valid TOTP code exchanges the challenge for tokens; the challenge is single use', async () => {
    const { app, secret } = await setup();
    const { mfa_token: mfaToken } = (await login(app)).body.data;
    const ok = await request(app).post('/2fa/login').send({ mfa_token: mfaToken, code: codeAt(secret) });
    expect(ok.status).toBe(200);
    const { accessToken, refreshToken, user } = ok.body.data;
    expect(user).toMatchObject({ email: 'alice@example.com', role: 'agent', tenantId: TENANT });
    const decoded = jwt.verify(accessToken, SECRET, { algorithms: ['HS256'] });
    expect(decoded.sid).toBeTruthy();
    expect(decoded.jti).toBeTruthy();
    expect(refreshToken.split('.')).toHaveLength(1);
    expect((await authed(request(app).get('/verify'), accessToken)).status).toBe(200);

    // same challenge again (even with a fresh, valid later-step code) is dead
    const again = await request(app).post('/2fa/login').send({ mfa_token: mfaToken, code: codeAt(secret, 1) });
    expect(again.status).toBe(401);
  });

  it('rejects replay of a TOTP step on a new challenge but accepts a later step; +/-1 step drift is tolerated', async () => {
    const { app, secret } = await setup();
    const c1 = (await login(app)).body.data.mfa_token;
    const code = codeAt(secret);
    expect((await request(app).post('/2fa/login').send({ mfa_token: c1, code })).status).toBe(200);

    const c2 = (await login(app)).body.data.mfa_token;
    const replay = await request(app).post('/2fa/login').send({ mfa_token: c2, code });
    expect(replay.status).toBe(401);
    expect(replay.body).toEqual({ success: false, error: 'Invalid or expired verification code' });
    // an OLDER step than the one already used is also refused ...
    expect((await request(app).post('/2fa/login').send({ mfa_token: c2, code: codeAt(secret, -1) })).status).toBe(401);
    // ... while the next step (inside the +/-1 window) is fine
    expect((await request(app).post('/2fa/login').send({ mfa_token: c2, code: codeAt(secret, 1) })).status).toBe(200);
  });

  it('gives one generic error for wrong codes, bad tokens, missing fields and an access token used as challenge', async () => {
    const { app } = await setup();
    const { mfa_token: mfaToken } = (await login(app)).body.data;
    const access = (await signInAsBob(app)).accessToken;
    const bodies = [
      { mfa_token: mfaToken, code: '000000' },
      { mfa_token: mfaToken },
      { mfa_token: mfaToken, code: { $ne: '' } },
      { mfa_token: 'not-a-jwt', code: '123456' },
      { mfa_token: access, code: '123456' },
      { code: '123456' },
      {},
    ];
    for (const body of bodies) {
      const r = await request(app).post('/2fa/login').send(body);
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ success: false, error: 'Invalid or expired verification code' });
    }
  });

  async function signInAsBob(app) {
    return signIn(app, 'bob@example.com');
  }

  it('kills the challenge after 5 wrong codes', async () => {
    const { app, secret } = await setup({ TWO_FACTOR_MAX_FAILURES: '50' });
    const { mfa_token: mfaToken } = (await login(app)).body.data;
    for (let i = 0; i < 5; i++) {
      expect((await request(app).post('/2fa/login').send({ mfa_token: mfaToken, code: '000000' })).status).toBe(401);
    }
    // even the right code no longer works on this challenge
    expect((await request(app).post('/2fa/login').send({ mfa_token: mfaToken, code: codeAt(secret, 1) })).status).toBe(401);
  });

  it('throttles failed codes per user across challenges (429), then recovers after the lock-out', async () => {
    const { app, pool, secret } = await setup({ TWO_FACTOR_MAX_FAILURES: '3', TWO_FACTOR_LOCKOUT_SECONDS: '60' });
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      const { mfa_token: t } = (await login(app)).body.data;
      statuses.push((await request(app).post('/2fa/login').send({ mfa_token: t, code: '000000' })).status);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    const { mfa_token: t } = (await login(app)).body.data;
    // locked: correct code is refused too
    expect((await request(app).post('/2fa/login').send({ mfa_token: t, code: codeAt(secret, 1) })).status).toBe(429);
    // lock-out over => normal again
    pool.s.tf.get(users[0].id).locked_until = Date.now() - 1000;
    expect((await request(app).post('/2fa/login').send({ mfa_token: t, code: codeAt(secret, 1) })).status).toBe(200);
    expect(pool.s.tf.get(users[0].id).failed_attempts).toBe(0);
  });

  it('an expired challenge is rejected', async () => {
    const { app, pool, secret } = await setup();
    const { mfa_token: mfaToken } = (await login(app)).body.data;
    for (const c of pool.s.challenges.values()) c.expires_at = Date.now() - 1;
    expect((await request(app).post('/2fa/login').send({ mfa_token: mfaToken, code: codeAt(secret, 1) })).status).toBe(401);
  });

  it('accepts a backup code exactly once and reports how many remain', async () => {
    const { app, backupCodes } = await setup();
    const c1 = (await login(app)).body.data.mfa_token;
    const ok = await request(app).post('/2fa/login').send({ mfa_token: c1, code: backupCodes[0].toUpperCase().replace('-', ' ') });
    expect(ok.status).toBe(200);
    expect(ok.body.data.accessToken).toBeTruthy();
    expect(ok.body.data.backup_codes_remaining).toBe(9);

    const c2 = (await login(app)).body.data.mfa_token;
    expect((await request(app).post('/2fa/login').send({ mfa_token: c2, code: backupCodes[0] })).status).toBe(401);
    expect((await request(app).post('/2fa/login').send({ mfa_token: c2, code: backupCodes[1] })).status).toBe(200);
  });

  it('fails closed when the encryption key is missing', async () => {
    const { app, pool } = await setup();
    const keyless = express();
    keyless.use(express.json());
    keyless.use(createAuthRouter({ pool, jwt, bcrypt, jwtConfig, env: { ...baseEnv, TWO_FACTOR_ENCRYPTION_KEY: '' }, log: { error() {}, warn() {}, log() {} } }));
    const { mfa_token: t } = (await login(keyless)).body.data;
    const res = await request(keyless).post('/2fa/login').send({ mfa_token: t, code: '123456' });
    expect(res.status).toBe(503);
    expect(res.body.accessToken ?? res.body.data).toBeUndefined();
    void app;
  });

  it('users without 2FA keep the normal single-step login', async () => {
    const { app } = await setup();
    const res = await login(app, 'bob@example.com');
    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.mfa_required).toBeUndefined();
  });
});

describe('POST /2fa/disable', () => {
  async function enabledAlice() {
    const ctx = build(users, { TWO_FACTOR_MAX_FAILURES: '50' });
    const first = await signIn(ctx.app);
    const second = await signIn(ctx.app); // another device
    const factor = await enable(ctx.app, first.accessToken);
    return { ...ctx, ...factor, current: first, other: second };
  }

  it('requires the current password AND a valid code; failures are generic and change nothing', async () => {
    const { app, pool, secret, current } = await enabledAlice();
    const attempts = [
      { password: 'wrong password', code: codeAt(secret, 1) },
      { password: PASSWORD, code: '000000' },
      { password: PASSWORD },
      { code: codeAt(secret, 1) },
      { password: { $ne: '' }, code: codeAt(secret, 1) },
    ];
    for (const body of attempts) {
      const r = await authed(request(app).post('/2fa/disable'), current.accessToken).send(body);
      expect(r.status).toBe(400);
      expect(r.body).toEqual({ success: false, error: 'The password or code is not correct.' });
    }
    expect(pool.s.tf.get(users[0].id).status).toBe('enabled');
  });

  it('a wrong password does not burn the code', async () => {
    const { app, secret, current } = await enabledAlice();
    const code = codeAt(secret, 1);
    expect((await authed(request(app).post('/2fa/disable'), current.accessToken).send({ password: 'nope nope nope', code })).status).toBe(400);
    expect((await authed(request(app).post('/2fa/disable'), current.accessToken).send({ password: PASSWORD, code })).status).toBe(200);
  });

  it('disables with a TOTP code, removes secret + backup codes and ends the OTHER sessions only', async () => {
    const { app, pool, secret, current, other } = await enabledAlice();
    const res = await authed(request(app).post('/2fa/disable'), current.accessToken).send({ password: PASSWORD, code: codeAt(secret, 1) });
    expect(res.status).toBe(200);
    expect(pool.s.tf.has(users[0].id)).toBe(false);
    expect(pool.s.backup).toHaveLength(0);
    expect(users[0].two_factor_enabled).toBe(false);

    const otherSid = jwt.decode(other.accessToken).sid;
    const currentSid = jwt.decode(current.accessToken).sid;
    expect(pool.s.revoked.has(`sid:${otherSid}`)).toBe(true);
    expect(pool.s.revoked.has(`sid:${currentSid}`)).toBe(false);
    expect((await authed(request(app).get('/verify'), other.accessToken)).status).toBe(401);
    expect((await authed(request(app).get('/verify'), current.accessToken)).status).toBe(200);
    expect((await request(app).post('/refresh').send({ refreshToken: other.refreshToken })).status).toBe(401);

    // login is single step again
    expect((await login(app)).body.data.accessToken).toBeTruthy();
  });

  it('disables with a backup code (single use)', async () => {
    const { app, pool, backupCodes, current } = await enabledAlice();
    const res = await authed(request(app).post('/2fa/disable'), current.accessToken).send({ password: PASSWORD, code: backupCodes[3] });
    expect(res.status).toBe(200);
    expect(pool.s.tf.has(users[0].id)).toBe(false);
  });

  it('409 when 2FA is not enabled; accounts without a local password need only the code', async () => {
    const { app } = build(users);
    const { accessToken } = await signIn(app);
    expect((await authed(request(app).post('/2fa/disable'), accessToken).send({ password: PASSWORD, code: '123456' })).status).toBe(409);

    // a password-less (Google) account that enabled 2FA
    const ctx = build(users);
    const ssoToken = jwt.sign({ userId: users[2].id, email: users[2].email, role: 'agent', tenantId: TENANT, sid: crypto.randomUUID(), jti: crypto.randomUUID() }, SECRET, { algorithm: 'HS256', expiresIn: '5m' });
    const { secret } = (await authed(request(ctx.app).post('/2fa/setup'), ssoToken)).body.data;
    expect((await authed(request(ctx.app).post('/2fa/verify'), ssoToken).send({ code: codeAt(secret) })).status).toBe(200);
    expect((await authed(request(ctx.app).post('/2fa/disable'), ssoToken).send({ code: '000000' })).status).toBe(400);
    expect((await authed(request(ctx.app).post('/2fa/disable'), ssoToken).send({ code: codeAt(secret, 1) })).status).toBe(200);
  });
});

describe('gateway wiring', () => {
  it('treats /auth/2fa/login as public and nothing else under /auth/2fa/', () => {
    const src = fs.readFileSync(new URL('../../../api-gateway-direct.js', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('const PUBLIC_API_PATHS'), src.indexOf(']);', src.indexOf('const PUBLIC_API_PATHS')));
    expect(block).toContain("'/auth/2fa/login'");
    for (const p of ['setup', 'verify', 'disable', 'status']) expect(block).not.toContain(`/auth/2fa/${p}`);
  });

  it('session helpers still hash refresh tokens with sha256', () => {
    expect(sha256('a')).toHaveLength(64);
  });
});


describe('tenant policy: required two-factor enrollment', () => {
  const requireTwoFactor = (pool) => pool.s.policies.set(TENANT, { two_factor_required: true });
  const bearer = (req, token) => req.set('Authorization', `Bearer ${token}`);

  it('the limited token opens setup + verify only; verify returns the session and later sign-ins use the code', async () => {
    const { app, pool, env } = build(users);
    requireTwoFactor(pool);
    const first = await login(app);
    expect(first.body.data).toMatchObject({ mfa_enrollment_required: true });
    expect(first.body.data.accessToken).toBeUndefined();
    const token = first.body.data.enrollment_token;

    // not usable as an access token anywhere else
    for (const [method, path] of [['get', '/2fa/status'], ['get', '/verify'], ['post', '/2fa/disable'], ['post', '/logout']]) {
      expect((await bearer(request(app)[method](path), token)).status).toBe(401);
    }

    const setup = await bearer(request(app).post('/2fa/setup'), token);
    expect(setup.status).toBe(200);
    expect(setup.body.data.account).toBe('alice@example.com');
    const { secret } = setup.body.data;

    const wrong = await bearer(request(app).post('/2fa/verify'), token).send({ code: '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.data?.session).toBeUndefined();

    const verify = await bearer(request(app).post('/2fa/verify'), token).send({ code: codeAt(secret, -1) });
    expect(verify.status).toBe(200);
    expect(verify.body.data.backup_codes).toHaveLength(10);
    const { session } = verify.body.data;
    expect(session.user).toMatchObject({ email: 'alice@example.com', tenantId: TENANT });
    expect(jwtConfig.verifyJwt(jwt, session.accessToken, jwtConfig.getJwtSecret(env)).userId).toBe(users[0].id);
    expect((await authed(request(app).get('/verify'), session.accessToken)).status).toBe(200);
    expect(session.refreshToken).toBeTruthy();

    // the enrollment token cannot be replayed to enrol again or to mint another session
    expect((await bearer(request(app).post('/2fa/setup'), token)).status).toBe(409);
    expect((await bearer(request(app).post('/2fa/verify'), token).send({ code: codeAt(secret, 0) })).status).toBe(409);

    // from now on a password alone gives a challenge, as for any user with two-factor
    const next = await login(app);
    expect(next.body.data.mfa_required).toBe(true);
  });

  it('an expired or forged enrollment token is rejected', async () => {
    const { app, pool, env } = build(users);
    requireTwoFactor(pool);
    const forged = jwt.sign({ typ: 'mfa_enroll', tenantId: TENANT }, 'x'.repeat(40), { algorithm: 'HS256', expiresIn: 600, subject: users[0].id, audience: 'flowticket:mfa-enroll' });
    expect((await bearer(request(app).post('/2fa/setup'), forged)).status).toBe(401);
    const wrongAudience = jwt.sign({ typ: 'mfa_enroll' }, jwtConfig.getDerivedSecret('mfa-enrollment', env), { algorithm: 'HS256', expiresIn: 600, subject: users[0].id, audience: 'flowticket:mfa' });
    expect((await bearer(request(app).post('/2fa/setup'), wrongAudience)).status).toBe(401);
    const expired = jwt.sign({ typ: 'mfa_enroll' }, jwtConfig.getDerivedSecret('mfa-enrollment', env), { algorithm: 'HS256', expiresIn: -5, subject: users[0].id, audience: 'flowticket:mfa-enroll' });
    expect((await bearer(request(app).post('/2fa/setup'), expired)).status).toBe(401);
    // an ordinary access token / a challenge token is not an enrollment token either
    const challengeToken = await issueMfaChallenge({ pool, jwt, jwtConfig, env, userId: users[0].id });
    expect((await bearer(request(app).post('/2fa/setup'), challengeToken)).status).toBe(401);
  });
});
