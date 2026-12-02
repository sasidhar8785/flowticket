import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import jwt from 'jsonwebtoken';
import { createSkipRateLimitByRole, RATE_LIMIT_EXEMPT_ROLES } from '../../../shared/rate-limit-skip.js';
import { verifyTotp, base32Decode, hotp } from '../../../shared/totp.js';

const require = createRequire(import.meta.url);
const jwtConfig = require('../../../shared/jwt-config.cjs');
const authMiddleware = require('../../../microservices/shared/authMiddleware.cjs');

const SECRET = 'k8Qz!rT3vL0pX9mB2nC7dF5gH1jW6yUe-aS4oI8uP';
const skip = createSkipRateLimitByRole({ jwt, jwtConfig, secret: SECRET });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const req = (authorization, url = '/api/tickets') => ({ headers: authorization ? { authorization } : {}, originalUrl: url, url, path: url.split('?')[0] });

describe('gateway rate-limit exemption (was: unverified JWT decode)', () => {
  it('exempts admin roles only for correctly signed tokens', () => {
    const real = jwt.sign({ role: 'global_admin' }, SECRET, { expiresIn: '5m' });
    expect(skip(req(`Bearer ${real}`))).toBe(true);
    expect(RATE_LIMIT_EXEMPT_ROLES).toEqual(['global_admin', 'tenant_admin']);
  });

  it('does NOT exempt a forged / unsigned / wrong-secret / expired admin token', () => {
    const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ role: 'global_admin' })}.`;
    const forgedSig = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'global_admin', exp: 4102444800 })}.AAAA`;
    const wrongSecret = jwt.sign({ role: 'global_admin' }, 'z'.repeat(40), { expiresIn: '5m' });
    const expired = jwt.sign({ role: 'global_admin' }, SECRET, { expiresIn: -10 });
    for (const t of [unsigned, forgedSig, wrongSecret, expired]) expect(skip(req(`Bearer ${t}`))).toBe(false);
  });

  it('does not exempt ordinary roles or anonymous traffic', () => {
    expect(skip(req(`Bearer ${jwt.sign({ role: 'agent' }, SECRET, { expiresIn: '5m' })}`))).toBe(false);
    expect(skip(req(undefined))).toBe(false);
  });

  it('dashboard exemption is path-based, authenticated-only, and not triggerable via the query string', () => {
    const agent = `Bearer ${jwt.sign({ role: 'agent' }, SECRET, { expiresIn: '5m' })}`;
    expect(skip(req(agent, '/api/dashboard/summary'))).toBe(true);
    expect(skip(req(agent, '/api/auth/login?x=dashboard'))).toBe(false);
    expect(skip(req(undefined, '/api/dashboard/summary'))).toBe(false);
    expect(skip(req(undefined, '/api/auth/login?dashboard=1'))).toBe(false);
  });
});

describe('TOTP (RFC 6238 test vectors, SHA-1)', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  it('decodes base32', () => {
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
  });
  it('matches the published vectors', () => {
    const key = base32Decode(secret);
    expect(hotp(key, 1, 8)).toBe('94287082'); // t = 59
    expect(hotp(key, 37037036, 8)).toBe('07081804'); // t = 1111111109
  });
  it('accepts the current code and +-1 step, returns the step for replay protection', () => {
    expect(verifyTotp(secret, '287082', { now: 59_000 })).toBe(1);
    expect(verifyTotp(secret, '287082', { now: 59_000 + 30_000 })).toBe(1);
    expect(verifyTotp(secret, '287082', { now: 59_000 + 90_000 })).toBeNull();
  });
  it('rejects arbitrary six-digit codes (the old stub accepted any)', () => {
    for (const code of ['000000', '123456', '999999', '12345', '1234567', 'abcdef', '']) {
      expect(verifyTotp(secret, code, { now: 59_000 })).toBeNull();
    }
    expect(verifyTotp('not base32!!', '287082', { now: 59_000 })).toBeNull();
    expect(verifyTotp(secret, 287082, { now: 59_000 })).toBeNull();
  });
});

describe('legacy CJS auth middleware: optionalAuth no longer fabricates an identity', () => {
  const run = (mw, authorization) => new Promise((resolve) => {
    const r = { headers: authorization ? { authorization } : {} };
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ r, res: this, body, next: false }); } };
    mw(r, res, () => resolve({ r, res, next: true }));
  });

  it('anonymous request -> user null', async () => {
    const out = await run(authMiddleware.optionalAuth);
    expect(out.next).toBe(true);
    expect(out.r.user).toBeNull();
  });

  it('garbage bearer token -> 401 (previously: authenticated as a mock tenant user)', async () => {
    const out = await run(authMiddleware.optionalAuth, 'Bearer anything.at.all');
    expect(out.next).toBe(false);
    expect(out.res.statusCode).toBe(401);
  });

  it('valid token -> real claims', async () => {
    const t = jwt.sign({ userId: 'u9', tenantId: 't9', role: 'agent', email: 'q@w.er' }, jwtConfig.getJwtSecret(), { expiresIn: '5m' });
    const out = await run(authMiddleware.optionalAuth, `Bearer ${t}`);
    expect(out.next).toBe(true);
    expect(out.r.user).toMatchObject({ userId: 'u9', tenantId: 't9', role: 'agent' });
  });

  it('authenticateToken rejects expired and no-exp tokens', async () => {
    const s = jwtConfig.getJwtSecret();
    expect((await run(authMiddleware.authenticateToken, `Bearer ${jwt.sign({ userId: 'u' }, s, { expiresIn: -1 })}`)).res.statusCode).toBe(401);
    expect((await run(authMiddleware.authenticateToken, `Bearer ${jwt.sign({ userId: 'u' }, s)}`)).res.statusCode).toBe(401);
  });
});
