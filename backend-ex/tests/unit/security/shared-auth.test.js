import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'module';
import jwt from 'jsonwebtoken';

const require = createRequire(import.meta.url);
const jwtConfig = require('../../../shared/jwt-config.cjs');

// The DB-backed revocation list is exercised in auth-router.test.js; here it is stubbed.
const revoked = new Set();
vi.mock('../../../microservices/shared/token-revocation.js', () => ({
  isTokenRevoked: async (jti, sid) => revoked.has(jti) || revoked.has(`sid:${sid}`),
}));

const {
  authenticateToken, resolveEffectiveTenant, requireTenantAdmin, requireGlobalAdmin, authenticateService, extractBearerToken,
} = await import('../../../microservices/shared/auth.js');

const secret = jwtConfig.getJwtSecret();
const T1 = '10000000-0000-0000-0000-000000000001';
const T2 = '10000000-0000-0000-0000-000000000002';
const sign = (claims = {}, opts = { expiresIn: '5m' }) =>
  jwt.sign({ userId: 'u1', email: 'a@b.co', role: 'agent', tenantId: T1, jti: Math.random().toString(36), ...claims }, secret, opts);

function run(mw, { headers = {} } = {}) {
  return new Promise((resolve) => {
    const req = { headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])), header(n) { return this.headers[n.toLowerCase()]; } };
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(body) { resolve({ req, res: this, body, next: false }); return this; },
    };
    mw(req, res, () => resolve({ req, res, body: null, next: true }));
  });
}

beforeEach(() => revoked.clear());

describe('extractBearerToken', () => {
  it('accepts only well-formed bearer JWTs', () => {
    expect(extractBearerToken({ headers: { authorization: `Bearer ${sign()}` } })).toBeTruthy();
    expect(extractBearerToken({ headers: { authorization: 'Bearer abc' } })).toBeNull();
    expect(extractBearerToken({ headers: { authorization: 'Basic abc.def.ghi' } })).toBeNull();
    expect(extractBearerToken({ headers: {} })).toBeNull();
  });
});

describe('authenticateToken', () => {
  it('rejects missing, garbage, expired, wrong-secret, no-exp and alg=none tokens with 401', async () => {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ userId: 'x', role: 'global_admin', tenantId: T1, exp: 4102444800 })}.`;
    const bad = [
      undefined,
      'Bearer garbage',
      `Bearer ${sign({}, { expiresIn: -5 })}`,
      `Bearer ${jwt.sign({ userId: 'u', role: 'global_admin', tenantId: T1 }, 'x'.repeat(40), { expiresIn: '5m' })}`,
      `Bearer ${jwt.sign({ userId: 'u', tenantId: T1 }, secret)}`,
      `Bearer ${none}`,
      `Bearer ${jwt.sign({ userId: 'u', tenantId: T1 }, secret, { algorithm: 'HS512', expiresIn: '5m' })}`,
    ];
    for (const authorization of bad) {
      const r = await run(authenticateToken, { headers: authorization ? { authorization } : {} });
      expect(r.next, String(authorization)).toBe(false);
      expect(r.res.statusCode).toBe(401);
    }
  });

  it('rejects a token whose jti or session was revoked (logout)', async () => {
    const t = sign({ jti: 'jti-1', sid: 'sess-1' });
    revoked.add('jti-1');
    expect((await run(authenticateToken, { headers: { authorization: `Bearer ${t}` } })).res.statusCode).toBe(401);
    revoked.clear();
    revoked.add('sid:sess-1');
    expect((await run(authenticateToken, { headers: { authorization: `Bearer ${t}` } })).res.statusCode).toBe(401);
  });

  it('uses the token tenant and never the header for ordinary users', async () => {
    const t = sign();
    const ok = await run(authenticateToken, { headers: { authorization: `Bearer ${t}`, 'x-tenant-id': T1 } });
    expect(ok.next).toBe(true);
    expect(ok.req.tenantId).toBe(T1);
    expect(ok.req.user.tenantId).toBe(T1);

    const cross = await run(authenticateToken, { headers: { authorization: `Bearer ${t}`, 'x-tenant-id': T2 } });
    expect(cross.next).toBe(false);
    expect(cross.res.statusCode).toBe(403);

    const smuggled = await run(authenticateToken, { headers: { authorization: `Bearer ${t}`, 'x-tenant-id': `${T1},${T2}` } });
    expect(smuggled.res.statusCode).toBe(403);
  });

  it('lets only a global_admin switch tenant, and only to a well-formed uuid', async () => {
    const t = sign({ role: 'global_admin' });
    const ok = await run(authenticateToken, { headers: { authorization: `Bearer ${t}`, 'x-tenant-id': T2 } });
    expect(ok.req.tenantId).toBe(T2);
    expect(ok.req.user.homeTenantId).toBe(T1);
    const bad = await run(authenticateToken, { headers: { authorization: `Bearer ${t}`, 'x-tenant-id': "' OR 1=1 --" } });
    expect(bad.res.statusCode).toBe(400);
  });

  it('cannot be tricked by a role that merely looks like global_admin', async () => {
    const t = sign({ role: 'global_admin ' });
    const r = await run(authenticateToken, { headers: { authorization: `Bearer ${t}`, 'x-tenant-id': T2 } });
    expect(r.res.statusCode).toBe(403);
  });
});

describe('resolveEffectiveTenant', () => {
  it('falls back to the token tenant when no header is sent', () => {
    expect(resolveEffectiveTenant({ tenantId: T1, role: 'agent' }, undefined)).toEqual({ tenantId: T1 });
  });
});

describe('role guards', () => {
  const asUser = (role) => (req, res, next) => { req.user = { role }; next(); };
  const guarded = (guard, role) => run((req, res, next) => asUser(role)(req, res, () => guard(req, res, next)));

  it('requireTenantAdmin allows tenant_admin / admin / global_admin only', async () => {
    for (const role of ['tenant_admin', 'admin', 'global_admin']) expect((await guarded(requireTenantAdmin, role)).next).toBe(true);
    for (const role of ['agent', 'viewer', 'customer', undefined]) expect((await guarded(requireTenantAdmin, role)).res.statusCode).toBe(403);
  });

  it('requireGlobalAdmin allows global_admin only', async () => {
    expect((await guarded(requireGlobalAdmin, 'global_admin')).next).toBe(true);
    expect((await guarded(requireGlobalAdmin, 'tenant_admin')).res.statusCode).toBe(403);
  });
});

describe('authenticateService', () => {
  it('has no built-in default key', async () => {
    delete process.env.SERVICE_KEY;
    const r = await run(authenticateService, { headers: { 'x-service-key': 'dev-service-key-flowticket-2025' } });
    expect(r.next).toBe(false);
    expect(r.res.statusCode).toBe(503);
  });

  it('accepts only the configured key (constant time compare)', async () => {
    process.env.SERVICE_KEY = 's'.repeat(40);
    expect((await run(authenticateService, { headers: { 'x-service-key': 's'.repeat(40) } })).next).toBe(true);
    expect((await run(authenticateService, { headers: { 'x-service-key': 's'.repeat(39) } })).res.statusCode).toBe(403);
    expect((await run(authenticateService, { headers: {} })).res.statusCode).toBe(403);
    delete process.env.SERVICE_KEY;
  });
});
