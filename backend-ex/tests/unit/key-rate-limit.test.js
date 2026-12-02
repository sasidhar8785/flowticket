import { describe, it, expect, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { createApiKeyMiddleware, generateApiKey, keyPrefix } from '../../shared/api-key-auth.js';
import {
  DEFAULT_KEY_RATE_LIMIT, createKeyRateLimiter, defaultKeyRateLimit, effectiveKeyLimit, rateLimitHeaders, readKeyRateLimit,
} from '../../shared/key-rate-limit.js';

const SECRET = 'unit-test-secret-unit-test-secret-0123456789';
const TENANT = '11111111-1111-4111-8111-111111111111';
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';

describe('per-key rate limit values', () => {
  it('defaults to 600 per minute and never offers unlimited', () => {
    expect(DEFAULT_KEY_RATE_LIMIT).toBe(600);
    expect(defaultKeyRateLimit({})).toBe(600);
    expect(defaultKeyRateLimit({ API_KEY_RATE_LIMIT_PER_MINUTE: '120' })).toBe(120);
    expect(defaultKeyRateLimit({ API_KEY_RATE_LIMIT_PER_MINUTE: '0' })).toBe(600);
    expect(effectiveKeyLimit(null, {})).toBe(600);
    expect(effectiveKeyLimit(undefined, {})).toBe(600);
    expect(effectiveKeyLimit(25, {})).toBe(25);
    expect(effectiveKeyLimit(-1, {})).toBe(600);
  });

  it('validates what an admin types', () => {
    expect(readKeyRateLimit(undefined)).toEqual({ value: undefined });
    expect(readKeyRateLimit(null)).toEqual({ value: null });
    expect(readKeyRateLimit('')).toEqual({ value: null });
    expect(readKeyRateLimit('250')).toEqual({ value: 250 });
    expect(readKeyRateLimit(100000)).toEqual({ value: 100000 });
    for (const bad of [0, -5, 100001, 1.5, 'abc', 'unlimited', '1e3', Infinity]) expect(readKeyRateLimit(bad).error).toMatch(/whole number of requests per minute/);
  });
});

describe('key rate limiter', () => {
  it('counts per key and starts over every minute', async () => {
    let now = Date.UTC(2026, 0, 1, 12, 0, 10);
    const limiter = createKeyRateLimiter({ now: () => now });
    const first = await limiter.hit('a', 2);
    expect(first).toMatchObject({ allowed: true, remaining: 1, limit: 2, resetSeconds: 50 });
    expect((await limiter.hit('a', 2)).remaining).toBe(0);
    const blocked = await limiter.hit('a', 2);
    expect(blocked).toMatchObject({ allowed: false, remaining: 0 });
    expect(rateLimitHeaders(blocked)).toMatchObject({ 'RateLimit-Limit': '2', 'RateLimit-Remaining': '0', 'Retry-After': '50', 'RateLimit-Policy': '2;w=60' });
    expect((await limiter.hit('b', 2)).allowed).toBe(true); // another key has its own counter
    now += 51_000;
    expect((await limiter.hit('a', 2)).allowed).toBe(true);
  });

  it('shares the counter through Redis and falls back to the process when Redis fails', async () => {
    const store = new Map();
    const redis = {
      multi: () => {
        let key;
        const chain = { incr(k) { key = k; store.set(k, (store.get(k) || 0) + 1); return chain; }, expire() { return chain; }, exec: async () => [store.get(key), 1] };
        return chain;
      },
    };
    const now = () => Date.UTC(2026, 0, 1, 12, 0, 0);
    const workerA = createKeyRateLimiter({ redis, now });
    const workerB = createKeyRateLimiter({ redis, now });
    await workerA.hit('k', 2);
    await workerB.hit('k', 2);
    expect((await workerA.hit('k', 2)).allowed).toBe(false); // two workers, one counter
    expect([...store.keys()][0]).toMatch(/^ft:keyrl:k:/);

    const broken = createKeyRateLimiter({ redis: { multi: () => { throw new Error('down'); } }, now, log: { warn() {} } });
    expect((await broken.hit('k', 1)).allowed).toBe(true);
    expect((await broken.hit('k', 1)).allowed).toBe(false);
  });
});

describe('gateway middleware applies the per-key limit', () => {
  const key = generateApiKey();
  const makeRes = () => {
    const headers = {};
    return { statusCode: 200, body: null, headers, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader(n, v) { headers[n] = v; } };
  };
  const row = (over = {}) => ({ id: 'k1', tenant_id: TENANT, name: 'ci', scopes: ['tickets:read'], ip_whitelist: [], created_by: OWNER, key_prefix: keyPrefix(key), rate_limit_per_minute: null, ...over });
  const setup = (rows) => {
    const pool = { query: vi.fn(async (sql) => (/FROM api_keys/.test(sql) ? { rows: rows.slice() } : { rows: [] })) };
    const middleware = createApiKeyMiddleware({ pool, jwt, secret: SECRET, log: { error() {}, warn() {} }, env: {} });
    const call = async () => {
      const res = makeRes();
      const next = vi.fn();
      await middleware({ method: 'GET', originalUrl: '/api/tickets', headers: { 'x-api-key': key }, ip: '203.0.113.9' }, res, next);
      return { res, next };
    };
    return { call, pool };
  };

  it('uses 600 per minute for a key without its own value', async () => {
    const { call } = setup([row()]);
    const { res, next } = await call();
    expect(next).toHaveBeenCalled();
    expect(res.headers).toMatchObject({ 'RateLimit-Limit': '600', 'RateLimit-Remaining': '599' });
  });

  it('answers 429 with Retry-After and a plain message above the key limit, counting per key', async () => {
    const { call } = setup([row({ rate_limit_per_minute: 2 })]);
    await call();
    await call();
    const { res, next } = await call();
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(res.body).toMatchObject({ success: false, code: 'API_KEY_RATE_LIMITED' });
    expect(res.body.message).toMatch(/2 requests it may make per minute/);
    expect(Number(res.headers['Retry-After'])).toBeGreaterThan(0);
    expect(res.headers['RateLimit-Remaining']).toBe('0');
  });
});
