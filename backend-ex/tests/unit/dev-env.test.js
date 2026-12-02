import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { serviceEnv, registry } from '../../scripts/lib/env.js';

const require = createRequire(import.meta.url);
const { defaultRedisUrl } = require('../../shared/optional-redis.cjs');
const svc = registry.getService('auth');

describe('serviceEnv (dev-all child environment)', () => {
  it('gives every service the same generated SERVICE_KEY in development so services can reach each other', () => {
    const a = serviceEnv(svc, { NODE_ENV: 'development' });
    const b = serviceEnv(registry.getService('ticket'), { NODE_ENV: 'development' });
    expect(a.SERVICE_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(b.SERVICE_KEY).toBe(a.SERVICE_KEY);
  });

  it('keeps a configured SERVICE_KEY and never invents one for production', () => {
    const configured = 'k'.repeat(40);
    expect(serviceEnv(svc, { NODE_ENV: 'development', SERVICE_KEY: configured }).SERVICE_KEY).toBe(configured);
    expect(serviceEnv(svc, { NODE_ENV: 'production' }).SERVICE_KEY).toBeUndefined();
  });

  it('loosens the per-IP auth throttles in development only, and never overrides explicit values', () => {
    const dev = serviceEnv(svc, { NODE_ENV: 'development' });
    expect(Number(dev.LOGIN_MAX_FAILURES_PER_IP)).toBeGreaterThan(20);
    expect(serviceEnv(svc, { NODE_ENV: 'development', LOGIN_MAX_FAILURES_PER_IP: '7' }).LOGIN_MAX_FAILURES_PER_IP).toBe('7');
    expect(serviceEnv(svc, { NODE_ENV: 'production' }).LOGIN_MAX_FAILURES_PER_IP).toBeUndefined();
  });

  it('sets PORT and the service name', () => {
    const env = serviceEnv(svc, { NODE_ENV: 'development' });
    expect(env.SERVICE_NAME).toBe(svc.name);
    expect(env.PORT).toBe(String(registry.servicePort('auth', env)));
  });
});

describe('defaultRedisUrl (shared by the redis clients, node-redis v4 ignores host/port options)', () => {
  const keep = { ...process.env };
  const restore = () => { for (const k of ['REDIS_URL', 'REDIS_HOST', 'REDIS_PORT', 'REDIS_PASSWORD']) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } };

  it('prefers REDIS_URL, otherwise builds a URL from REDIS_HOST / REDIS_PORT / REDIS_PASSWORD', () => {
    try {
      process.env.REDIS_URL = 'redis://:pw@cache:6390';
      expect(defaultRedisUrl()).toBe('redis://:pw@cache:6390');
      delete process.env.REDIS_URL;
      process.env.REDIS_HOST = 'h'; process.env.REDIS_PORT = '6390'; process.env.REDIS_PASSWORD = 'p@ss';
      expect(defaultRedisUrl()).toBe('redis://:p%40ss@h:6390');
      process.env.REDIS_PASSWORD = '';
      expect(defaultRedisUrl()).toBe('redis://h:6390');
    } finally { restore(); }
  });
});
