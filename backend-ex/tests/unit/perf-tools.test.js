import { describe, it, expect } from 'vitest';
import { startLoadTest, getLoadTest, loadTestLimits, loadTestTargets, cacheStats } from '../../microservices/performance-optimization-service/perf-tools.js';

const TENANT = '10000000-0000-0000-0000-000000000001';

describe('load test safety limits', () => {
  const base = { tenantId: TENANT, startedBy: 'u', testType: 'volume', targetId: 'gateway', targetRps: 10, durationSeconds: 5 };
  it('defaults to 50 requests per second and 30 seconds, never above the hard caps', () => {
    expect(loadTestLimits({})).toMatchObject({ maxRps: 50, maxSeconds: 30, maxInFlight: 25 });
    expect(loadTestLimits({ PERF_LOAD_TEST_MAX_RPS: '99999', PERF_LOAD_TEST_MAX_SECONDS: '99999' })).toMatchObject({ maxRps: 200, maxSeconds: 120 });
  });
  it('only offers the registered services as targets', () => {
    const targets = loadTestTargets();
    expect(targets.find((t) => t.id === 'gateway')?.url).toBe('http://127.0.0.1:3080/health');
    expect(targets.every((t) => /^http:\/\/127\.0\.0\.1:\d+\/health$/.test(t.url))).toBe(true);
  });
  it.each([
    [{ testType: 'chaos' }, /test type/],
    [{ targetId: 'http://evil.example.com' }, /listed services/],
    [{ targetRps: 51 }, /between 1 and 50/],
    [{ targetRps: 0 }, /between 1 and 50/],
    [{ durationSeconds: 31 }, /between 3 and 30/],
    [{ durationSeconds: 1 }, /between 3 and 30/]
  ])('rejects %j', (over, message) => {
    expect(() => startLoadTest({ ...base, ...over, env: {} })).toThrow(message);
  });
  it('does not know runs of other tenants', () => {
    expect(getLoadTest('00000000-0000-0000-0000-000000000000', TENANT)).toBeNull();
  });
});

describe('cache statistics', () => {
  it('say so when Redis is down instead of inventing numbers', async () => {
    expect(await cacheStats({ redis: { status: 'end' }, tenantId: TENANT })).toMatchObject({ available: false });
  });
  it('refuse a malformed tenant id (no key patterns built from raw input)', async () => {
    await expect(cacheStats({ redis: { status: 'ready' }, tenantId: '*' })).rejects.toThrow(/tenant/);
  });
});
