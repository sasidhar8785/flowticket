import { describe, it, expect, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import jwtConfig from '../../../shared/jwt-config.cjs';

const STRONG = 'k8Qz!rT3vL0pX9mB2nC7dF5gH1jW6yUe-aS4oI8uP';

describe('jwt-config secrets', () => {
  it('refuses to start in production when JWT_SECRET is missing', () => {
    expect(() => jwtConfig.getJwtSecret({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET is not set/);
  });

  it('treats an unset NODE_ENV as production (fails closed)', () => {
    expect(() => jwtConfig.getJwtSecret({})).toThrow(/not set/);
  });

  it.each([
    'secret',
    'your-secret-key-here-make-it-complex',
    'your-super-secret-jwt-key',
    'dev-jwt-secret-key-flowticket-enterprise-2025',
    'changeme-changeme-changeme-changeme-123',
    'short-but-random-Xy9',
  ])('rejects weak/default secret %s in production', (weak) => {
    expect(() => jwtConfig.getJwtSecret({ NODE_ENV: 'production', JWT_SECRET: weak })).toThrow(/Refusing to start/);
  });

  it('accepts a strong secret in production', () => {
    expect(jwtConfig.getJwtSecret({ NODE_ENV: 'production', JWT_SECRET: STRONG })).toBe(STRONG);
  });

  it('only falls back to a dev secret when NODE_ENV is development/test', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = jwtConfig.getJwtSecret({ NODE_ENV: 'development' });
    expect(s).toMatch(/INSECURE/);
    warn.mockRestore();
    expect(() => jwtConfig.getJwtSecret({ NODE_ENV: 'staging' })).toThrow();
  });

  it('requires a distinct refresh secret in production', () => {
    expect(() =>
      jwtConfig.getJwtRefreshSecret({ NODE_ENV: 'production', JWT_SECRET: STRONG, JWT_REFRESH_SECRET: STRONG })
    ).toThrow(/must differ/);
  });

  it('derives a domain-separated secret', () => {
    const env = { NODE_ENV: 'production', JWT_SECRET: STRONG };
    const oauth = jwtConfig.getDerivedSecret('oauth', env);
    expect(oauth).not.toBe(STRONG);
    expect(oauth).toBe(jwtConfig.getDerivedSecret('oauth', env));
    expect(oauth).not.toBe(jwtConfig.getDerivedSecret('other', env));
  });
});

describe('jwt verification', () => {
  const secret = STRONG;

  it('accepts a normal HS256 token with exp', () => {
    const t = jwt.sign({ userId: 'u1' }, secret, { expiresIn: '5m' });
    expect(jwtConfig.verifyJwt(jwt, t, secret).userId).toBe('u1');
  });

  it('rejects tokens without an expiry', () => {
    const t = jwt.sign({ userId: 'u1' }, secret);
    expect(() => jwtConfig.verifyJwt(jwt, t, secret)).toThrow(/no expiry/);
  });

  it('rejects expired tokens', () => {
    const t = jwt.sign({ userId: 'u1' }, secret, { expiresIn: -10 });
    expect(() => jwtConfig.verifyJwt(jwt, t, secret)).toThrow(/expired/);
  });

  it('rejects alg=none tokens', () => {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const forged = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ userId: 'u1', role: 'global_admin', exp: 4102444800 })}.`;
    expect(() => jwtConfig.verifyJwt(jwt, forged, secret)).toThrow();
  });

  it('rejects tokens signed with a non-pinned algorithm (HS512)', () => {
    const t = jwt.sign({ userId: 'u1' }, secret, { algorithm: 'HS512', expiresIn: '5m' });
    expect(() => jwtConfig.verifyJwt(jwt, t, secret)).toThrow(/algorithm/);
  });

  it('rejects tokens signed with another secret', () => {
    const t = jwt.sign({ userId: 'u1' }, 'another-secret-another-secret-another-1', { expiresIn: '5m' });
    expect(() => jwtConfig.verifyJwt(jwt, t, secret)).toThrow();
  });

  it('default sign options are short-lived', () => {
    expect(jwtConfig.getSignOptions({}, {}).expiresIn).toBe('15m');
  });
});
