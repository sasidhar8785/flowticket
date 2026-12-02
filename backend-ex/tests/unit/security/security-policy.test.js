import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import jwtConfig from '../../../shared/jwt-config.cjs';
import {
  DEFAULT_SECURITY_POLICY, checkNewPassword, computeSessionLifetimes, createPolicyStore, durationToSeconds,
  isIpAllowed, matchesRecentPassword, mergePolicy, normalizeIp, parseIpEntry, strictestPasswordPolicy,
  validatePasswordAgainstPolicy, validateSecurityPatch,
} from '../../../shared/security-policy.js';
import { createIpAllowlistMiddleware } from '../../../shared/ip-allowlist-middleware.js';
import { AUDIT_TABLES, purgeExpiredAuditLogs } from '../../../shared/audit-retention.js';
import { resolveTrustProxy } from '../../../shared/trust-proxy.js';

const SECRET = 'k8Qz!rT3vL0pX9mB2nC7dF5gH1jW6yUe-aS4oI8uP';
const T1 = '10000000-0000-0000-0000-000000000001';
const quiet = { error() {}, warn() {}, log() {} };

describe('mergePolicy', () => {
  it('fills defaults and keeps valid stored values', () => {
    const p = mergePolicy({ two_factor_required: true, session_timeout_minutes: 60, password_policy: { min_length: 14 } });
    expect(p.two_factor_required).toBe(true);
    expect(p.session_timeout_minutes).toBe(60);
    expect(p.max_session_age_hours).toBe(0);
    expect(p.password_policy).toMatchObject({ min_length: 14, require_uppercase: true, require_symbols: false, history_count: 0 });
    expect(p.audit_log_retention_days).toBe(90);
    expect(mergePolicy(null)).toEqual(mergePolicy(undefined));
  });

  it('rejects out-of-range / wrongly typed stored values and enforces the platform minimum length', () => {
    const p = mergePolicy({ session_timeout_minutes: 5, audit_log_retention_days: 'forever', ip_whitelist: ['1.2.3.4', 5], password_policy: { min_length: 6, history_count: 99 } });
    expect(p.session_timeout_minutes).toBe(480);
    expect(p.audit_log_retention_days).toBe(90);
    expect(p.ip_whitelist).toEqual(['1.2.3.4']);
    expect(p.password_policy.min_length).toBe(10); // a policy can ask for longer passwords, never shorter
    expect(p.password_policy.history_count).toBe(0);
    expect(DEFAULT_SECURITY_POLICY.password_policy.min_length).toBe(10);
  });
});

describe('validateSecurityPatch (PUT /tenant/security)', () => {
  it('accepts a valid partial update', () => {
    expect(validateSecurityPatch({ two_factor_required: true, ip_whitelist: ['10.0.0.0/8', '2001:db8::/32', '203.0.113.7'], max_session_age_hours: 12, password_policy: { history_count: 5, min_length: 12 } })).toBeNull();
    expect(validateSecurityPatch({})).toBeNull();
  });

  it('rejects bad values with a specific message', () => {
    expect(validateSecurityPatch({ two_factor_required: 'yes' })).toMatch(/boolean/);
    expect(validateSecurityPatch({ session_timeout_minutes: 5 })).toMatch(/15 and 1440/);
    expect(validateSecurityPatch({ max_session_age_hours: -1 })).toMatch(/max_session_age_hours/);
    expect(validateSecurityPatch({ audit_log_retention_days: 10 })).toMatch(/30 and 2555/);
    expect(validateSecurityPatch({ password_policy: { min_length: 8 } })).toMatch(/between 10 and 128/);
    expect(validateSecurityPatch({ password_policy: { history_count: 25 } })).toMatch(/0 and 24/);
    expect(validateSecurityPatch({ password_policy: { require_symbols: 'x' } })).toMatch(/boolean/);
    for (const bad of ['999.1.1.1', '10.0.0.0/33', '::1/129', 'abc', '10.0.0.0/8/8', '1.2.3.4/', '']) {
      expect(validateSecurityPatch({ ip_whitelist: [bad] })).toMatch(/not a valid IP/);
    }
    expect(validateSecurityPatch({ ip_whitelist: 'x' })).toMatch(/array/);
  });
});

describe('password rules', () => {
  const policy = (over = {}) => ({ ...DEFAULT_SECURITY_POLICY.password_policy, ...over });

  it('enforces length and each required character class', () => {
    expect(validatePasswordAgainstPolicy('Short1a', policy())).toMatch(/between 10 and 128/);
    expect(validatePasswordAgainstPolicy('lowercase only text', policy())).toMatch(/uppercase letter and a number/);
    expect(validatePasswordAgainstPolicy('NoLowercase123'.toUpperCase(), policy())).toMatch(/lowercase/);
    expect(validatePasswordAgainstPolicy('NoDigitsHere Abc', policy())).toMatch(/a number/);
    expect(validatePasswordAgainstPolicy('Valid Passphrase 7', policy())).toBeNull();
    expect(validatePasswordAgainstPolicy('Valid Passphrase 7', policy({ require_symbols: true }))).toMatch(/symbol/); // spaces are not symbols
    expect(validatePasswordAgainstPolicy('Valid Passphrase 7!', policy({ require_symbols: true }))).toBeNull();
    expect(validatePasswordAgainstPolicy('Valid Passphrase 7', policy({ min_length: 30 }))).toMatch(/between 30 and 128/);
    expect(validatePasswordAgainstPolicy('x'.repeat(129), policy({ require_uppercase: false, require_numbers: false }))).toMatch(/between/);
    expect(validatePasswordAgainstPolicy(undefined, policy())).toMatch(/between/);
  });

  it('can switch every class off and still holds the platform minimum', () => {
    const off = policy({ require_uppercase: false, require_lowercase: false, require_numbers: false });
    expect(validatePasswordAgainstPolicy('just some words here', off)).toBeNull();
    expect(validatePasswordAgainstPolicy('too short', off)).toMatch(/between 10/);
  });

  it('rejects a password that contains the account e-mail name', () => {
    expect(validatePasswordAgainstPolicy('Contains-jessica-1', policy(), { email: 'Jessica@example.com' })).toMatch(/email/);
    expect(validatePasswordAgainstPolicy('Contains-ab-1 xxxxx', policy(), { email: 'ab@example.com' })).toBeNull(); // too short a name to matter
  });

  it('strictestPasswordPolicy combines tenants', () => {
    const a = mergePolicy({ password_policy: { min_length: 12, require_uppercase: false, require_lowercase: false, require_numbers: false, history_count: 2 } });
    const b = mergePolicy({ password_policy: { min_length: 16, require_uppercase: false, require_lowercase: false, require_numbers: false, require_symbols: true, history_count: 5 } });
    expect(strictestPasswordPolicy([a])).toMatchObject({ min_length: 12, require_symbols: false, require_uppercase: false, history_count: 2 });
    expect(strictestPasswordPolicy([a, b])).toMatchObject({ min_length: 16, require_symbols: true, history_count: 5 });
    expect(strictestPasswordPolicy([])).toMatchObject({ min_length: 10, require_uppercase: true }); // no memberships (sign-up): defaults
  });

  it('history: matches only within the last N hashes', async () => {
    const hashes = ['Newest Pass 1', 'Middle Pass 2', 'Oldest Pass 3'].map((p) => bcrypt.hashSync(p, 4));
    const cmp = (plain, hash) => bcrypt.compare(plain, hash);
    expect(await matchesRecentPassword('Newest Pass 1', hashes, 3, cmp)).toBe(true);
    expect(await matchesRecentPassword('Oldest Pass 3', hashes, 3, cmp)).toBe(true);
    expect(await matchesRecentPassword('Oldest Pass 3', hashes, 2, cmp)).toBe(false);
    expect(await matchesRecentPassword('Oldest Pass 3', hashes, 0, cmp)).toBe(false);
    expect(await matchesRecentPassword('Unrelated Pass 9', hashes, 3, cmp)).toBe(false);
  });

  it('checkNewPassword combines the strictest rules with the history of the account', async () => {
    const current = bcrypt.hashSync('Current Passphrase 1', 4);
    const old = bcrypt.hashSync('Previous Passphrase 2', 4);
    const pool = {
      async query(sql) {
        if (/FROM tenant_memberships/.test(sql)) return { rows: [{ tenant_id: T1 }] };
        if (/FROM tenant_security_settings/.test(sql)) return { rows: [{ settings: { password_policy: { history_count: 2 } } }] };
        if (/FROM users/.test(sql)) return { rows: [{ password_hash: current }] };
        if (/FROM user_password_history/.test(sql)) return { rows: [{ password_hash: old }] };
        throw new Error(sql);
      },
    };
    const policyStore = createPolicyStore({ pool, log: quiet });
    const args = { pool, policyStore, userId: 'u1', context: { email: 'a@b.co' }, compare: (p, h) => bcrypt.compare(p, h) };
    expect(await checkNewPassword({ ...args, password: 'Current Passphrase 1' })).toMatch(/last 2 passwords/);
    expect(await checkNewPassword({ ...args, password: 'Previous Passphrase 2' })).toMatch(/last 2 passwords/);
    expect(await checkNewPassword({ ...args, password: 'weak' })).toMatch(/between 10/);
    expect(await checkNewPassword({ ...args, password: 'Entirely New Passphrase 3' })).toBeNull();
  });
});

describe('IP allowlist', () => {
  it('normalizes addresses', () => {
    expect(normalizeIp('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(normalizeIp('[2001:DB8::1]')).toBe('2001:db8::1');
    expect(normalizeIp('fe80::1%en0')).toBe('fe80::1');
    expect(normalizeIp('not-an-ip')).toBe('');
    expect(normalizeIp(undefined)).toBe('');
  });

  it('parses entries', () => {
    expect(parseIpEntry('10.0.0.0/8')).toEqual({ address: '10.0.0.0', family: 4, prefix: 8 });
    expect(parseIpEntry('::ffff:10.1.2.3')).toEqual({ address: '10.1.2.3', family: 4, prefix: null });
    expect(parseIpEntry('2001:db8::/32')).toEqual({ address: '2001:db8::', family: 6, prefix: 32 });
    expect(parseIpEntry('10.0.0.0/40')).toBeNull();
    expect(parseIpEntry('hostname.example.com')).toBeNull();
  });

  it('an empty list allows everything; a non-empty one only matches addresses and CIDR ranges', () => {
    expect(isIpAllowed('198.51.100.1', [])).toBe(true);
    expect(isIpAllowed('198.51.100.1', undefined)).toBe(true);
    const list = ['203.0.113.0/24', '198.51.100.9', '2001:db8::/32'];
    expect(isIpAllowed('203.0.113.200', list)).toBe(true);
    expect(isIpAllowed('203.0.114.1', list)).toBe(false);
    expect(isIpAllowed('198.51.100.9', list)).toBe(true);
    expect(isIpAllowed('198.51.100.10', list)).toBe(false);
    expect(isIpAllowed('2001:db8:abcd::1', list)).toBe(true);
    expect(isIpAllowed('2001:db9::1', list)).toBe(false);
    expect(isIpAllowed('::ffff:203.0.113.5', list)).toBe(true); // v4-mapped client address
  });

  it('denies an unknown client address while a list is active', () => {
    expect(isIpAllowed('', ['203.0.113.0/24'])).toBe(false);
    expect(isIpAllowed(undefined, ['203.0.113.0/24'])).toBe(false);
  });
});

describe('session lifetimes', () => {
  const base = { refreshTtlSeconds: 7 * 86400, accessTtlSeconds: 900 };
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);

  it('uses the idle timeout (capped by the platform refresh ceiling) and never exceeds the session age', () => {
    const p = mergePolicy({ session_timeout_minutes: 60 });
    expect(computeSessionLifetimes(p, { ...base, startedAtMs: now, nowMs: now })).toEqual({ expired: false, refreshTtlSeconds: 3600, accessTtlSeconds: 900 });
    const long = mergePolicy({ session_timeout_minutes: 1440 });
    expect(computeSessionLifetimes(long, { ...base, refreshTtlSeconds: 3600, startedAtMs: now, nowMs: now }).refreshTtlSeconds).toBe(3600);
    const capped = mergePolicy({ session_timeout_minutes: 480, max_session_age_hours: 1 });
    const life = computeSessionLifetimes(capped, { ...base, startedAtMs: now - 50 * 60 * 1000, nowMs: now });
    expect(life.expired).toBe(false);
    expect(life.refreshTtlSeconds).toBe(600); // 10 minutes of the session are left
    expect(life.accessTtlSeconds).toBe(600);
  });

  it('reports an expired session once the maximum age passed', () => {
    const capped = mergePolicy({ max_session_age_hours: 1 });
    expect(computeSessionLifetimes(capped, { ...base, startedAtMs: now - 3601 * 1000, nowMs: now }).expired).toBe(true);
    expect(computeSessionLifetimes(mergePolicy({}), { ...base, startedAtMs: now - 400 * 86400 * 1000, nowMs: now }).expired).toBe(false); // 0 = no cap
  });

  it('parses jsonwebtoken style durations', () => {
    expect(durationToSeconds('15m')).toBe(900);
    expect(durationToSeconds('2h')).toBe(7200);
    expect(durationToSeconds('900')).toBe(900);
    expect(durationToSeconds('7d')).toBe(604800);
    expect(durationToSeconds('soon')).toBe(900);
  });
});

describe('createPolicyStore', () => {
  const makePool = () => {
    const pool = { calls: 0, settings: { ip_whitelist: ['203.0.113.1'] }, fail: false };
    pool.query = async () => {
      pool.calls += 1;
      if (pool.fail) throw new Error('db down');
      return { rows: pool.settings ? [{ settings: pool.settings }] : [] };
    };
    return pool;
  };

  it('caches for at most 60 seconds, whatever TTL is configured', async () => {
    let t = 0;
    const pool = makePool();
    const store = createPolicyStore({ pool, ttlMs: 10 * 60 * 1000, now: () => t, log: quiet });
    await store.get(T1);
    await store.get(T1);
    expect(pool.calls).toBe(1);
    t = 59_999;
    await store.get(T1);
    expect(pool.calls).toBe(1);
    t = 60_001;
    pool.settings = { ip_whitelist: ['198.51.100.2'] };
    expect((await store.get(T1)).ip_whitelist).toEqual(['198.51.100.2']);
    expect(pool.calls).toBe(2);
  });

  it('invalidate() drops a tenant at once; unknown tenants / bad ids get the defaults without a query', async () => {
    const pool = makePool();
    const store = createPolicyStore({ pool, log: quiet });
    await store.get(T1);
    pool.settings = { two_factor_required: true };
    expect((await store.get(T1)).two_factor_required).toBe(false);
    store.invalidate(T1);
    expect((await store.get(T1)).two_factor_required).toBe(true);
    const before = pool.calls;
    expect((await store.get('not-a-uuid')).ip_whitelist).toEqual([]);
    expect((await store.get(null)).two_factor_required).toBe(false);
    expect(pool.calls).toBe(before);
  });

  it('serves the last known policy when the database fails, defaults when none is cached (or throws when strict)', async () => {
    let t = 0;
    const pool = makePool();
    const store = createPolicyStore({ pool, now: () => t, log: quiet });
    await store.get(T1);
    pool.fail = true;
    t = 120_000;
    expect((await store.get(T1)).ip_whitelist).toEqual(['203.0.113.1']);
    expect((await store.get('20000000-0000-0000-0000-000000000002')).ip_whitelist).toEqual([]);
    await expect(store.get('30000000-0000-0000-0000-000000000003', { strict: true })).rejects.toThrow('db down');
  });
});

describe('gateway IP allowlist middleware', () => {
  const token = (claims) => jwt.sign({ userId: 'u1', ...claims }, SECRET, { expiresIn: '5m', algorithm: 'HS256' });
  const build = (settings) => {
    const policyStore = createPolicyStore({ pool: { query: async () => ({ rows: settings ? [{ settings }] : [] }) }, ttlMs: 0, log: quiet });
    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(createIpAllowlistMiddleware({ jwt, jwtConfig, secret: SECRET, policyStore, log: quiet, skipPaths: ['/auth/logout'] }));
    app.all('*', (req, res) => res.json({ ok: true, ip: req.ip }));
    return app;
  };
  const get = (app, path, tok, ip) => {
    const r = request(app).get(path);
    if (tok) r.set('Authorization', `Bearer ${tok}`);
    if (ip) r.set('X-Forwarded-For', ip);
    return r;
  };

  it('blocks a valid tenant token from an address outside the list and lets listed addresses through', async () => {
    const app = build({ ip_whitelist: ['203.0.113.0/24'] });
    const t = token({ tenantId: T1, role: 'agent' });
    const blocked = await get(app, '/tickets', t, '198.51.100.5');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('IP_NOT_ALLOWED');
    expect((await get(app, '/tickets', t, '203.0.113.50')).status).toBe(200);
  });

  it('uses req.ip (trust proxy), not a header the client can forge when the peer is untrusted', async () => {
    const policyStore = createPolicyStore({ pool: { query: async () => ({ rows: [{ settings: { ip_whitelist: ['203.0.113.7'] } }] }) }, ttlMs: 0, log: quiet });
    const app = express(); // trust proxy NOT configured: X-Forwarded-For is ignored
    app.use(createIpAllowlistMiddleware({ jwt, jwtConfig, secret: SECRET, policyStore, log: quiet }));
    app.all('*', (req, res) => res.json({ ok: true }));
    const res = await get(app, '/tickets', token({ tenantId: T1, role: 'agent' }), '203.0.113.7');
    expect(res.status).toBe(403);
  });

  it('exempts global admins, anonymous requests, invalid tokens, health-style skip paths and tenants without a list', async () => {
    const app = build({ ip_whitelist: ['203.0.113.7'] });
    expect((await get(app, '/tickets', token({ tenantId: T1, role: 'global_admin' }), '198.51.100.5')).status).toBe(200);
    expect((await get(app, '/auth/login', null, '198.51.100.5')).status).toBe(200); // no token: judged downstream
    expect((await get(app, '/tickets', jwt.sign({ tenantId: T1, role: 'agent' }, 'z'.repeat(40), { expiresIn: '5m' }), '198.51.100.5')).status).toBe(200);
    expect((await get(app, '/auth/logout', token({ tenantId: T1, role: 'agent' }), '198.51.100.5')).status).toBe(200);
    expect((await get(build(null), '/tickets', token({ tenantId: T1, role: 'agent' }), '198.51.100.5')).status).toBe(200);
  });

  it('a database error never turns into an outage', async () => {
    const policyStore = { get: vi.fn().mockRejectedValue(new Error('db down')) };
    const app = express();
    app.use(createIpAllowlistMiddleware({ jwt, jwtConfig, secret: SECRET, policyStore, log: quiet }));
    app.all('*', (req, res) => res.json({ ok: true }));
    expect((await get(app, '/x', token({ tenantId: T1, role: 'agent' }))).status).toBe(200);
  });
});

describe('audit log retention', () => {
  it('deletes per tenant using the stored retention days (default 90) in batches', async () => {
    const calls = [];
    const pool = {
      async query(sql, params) {
        if (/FROM tenants t LEFT JOIN tenant_security_settings/.test(sql)) {
          return { rows: [{ id: 'a', settings: { audit_log_retention_days: 365 } }, { id: 'b', settings: null }, { id: 'c', settings: { audit_log_retention_days: 5 } }] };
        }
        const table = /DELETE FROM (\w+)/.exec(sql)[1];
        calls.push({ table, tenant: params[0], days: params[1] });
        return { rowCount: table === 'audit_logs' && params[0] === 'a' ? 5000 : 3 };
      },
    };
    // the first batch for tenant a / audit_logs is full, so another batch follows (second call returns 5000 again -> add a stop)
    let aAudit = 0;
    const realQuery = pool.query;
    pool.query = async (sql, params) => {
      const res = await realQuery(sql, params);
      if (/DELETE FROM audit_logs/.test(sql) && params[0] === 'a' && ++aAudit > 1) return { rowCount: 7 };
      return res;
    };
    const summary = await purgeExpiredAuditLogs(pool, { log: quiet });
    const days = (tenant, table) => calls.filter((c) => c.tenant === tenant && c.table === table).map((c) => c.days);
    expect(days('a', 'tenant_audit_logs')).toEqual(['365']);
    expect(days('b', 'tenant_audit_logs')).toEqual(['90']); // default when nothing is stored
    expect(days('c', 'tenant_audit_logs')).toEqual(['90']); // 5 is out of range: default, never "delete almost everything"
    expect(days('a', 'audit_logs')).toEqual(['365', '365']);
    expect(AUDIT_TABLES).toContain('tenant_audit_logs');
    expect(summary).toMatchObject({ tenants: 3, errors: 0 });
    expect(summary.deleted).toBe(3 + 5000 + 7 + 3 * 4);
  });

  it('skips a missing table and keeps going when one tenant fails', async () => {
    const pool = {
      async query(sql, params) {
        if (/FROM tenants t/.test(sql)) return { rows: [{ id: 'a', settings: null }, { id: 'b', settings: null }] };
        if (/DELETE FROM audit_logs/.test(sql)) throw Object.assign(new Error('no table'), { code: '42P01' });
        if (params[0] === 'a') throw new Error('lock timeout');
        return { rowCount: 2 };
      },
    };
    const summary = await purgeExpiredAuditLogs(pool, { log: quiet });
    expect(summary.errors).toBe(1);
    expect(summary.deleted).toBe(2);
  });
});

describe('trust proxy helper', () => {
  it('defaults to loopback + private ranges and parses overrides', () => {
    expect(resolveTrustProxy(undefined)).toBe('loopback, linklocal, uniquelocal');
    expect(resolveTrustProxy('2')).toBe(2);
    expect(resolveTrustProxy('false')).toBe(false);
    expect(resolveTrustProxy('10.0.0.0/8')).toBe('10.0.0.0/8');
  });
});
