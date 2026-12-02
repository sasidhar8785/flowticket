import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import jwt from 'jsonwebtoken';
import {
  createPlatformSettings, sanitizePlatformSetting, createDebugLogger, isPlanEnforcementEnabled, PLATFORM_SETTING_DEFAULTS,
} from '../../shared/platform-settings.js';
import { createMaintenanceMiddleware } from '../../shared/maintenance.js';
import { probeService, collectSystemHealth } from '../../shared/system-health.js';
import { registerPlatformAdminRoutes, listMigrationFiles } from '../../microservices/tenant-service/platform-admin-routes.js';

const require = createRequire(import.meta.url);
const jwtConfig = require('../../shared/jwt-config.cjs');
const SECRET = 'unit-test-secret-unit-test-secret-1234';
const quiet = { warn() {}, log() {}, error() {} };

const poolWith = (rows) => ({ query: vi.fn(async () => ({ rows })) });

describe('platform settings store', () => {
  it('merges stored rows over the defaults and caches for the ttl', async () => {
    const pool = poolWith([{ setting_key: 'email_notifications', value: { enabled: false } }, { setting_key: 'unknown', value: { enabled: true } }]);
    const settings = createPlatformSettings({ pool, ttlMs: 60000, log: quiet });
    expect(await settings.isEnabled('email_notifications', true)).toBe(false);
    expect(await settings.isEnabled('maintenance_mode')).toBe(false);
    expect((await settings.get('maintenance_mode')).message).toBe(PLATFORM_SETTING_DEFAULTS.maintenance_mode.message);
    expect(await settings.get('unknown')).toBeUndefined();
    await settings.getAll();
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  it('falls back to the defaults when the lookup fails (no outage, no silenced e-mail)', async () => {
    const settings = createPlatformSettings({ pool: { query: async () => { throw new Error('db down'); } }, log: quiet });
    expect(await settings.isEnabled('email_notifications', true)).toBe(true);
    expect(await settings.isEnabled('maintenance_mode')).toBe(false);
  });

  it('validates updates', () => {
    expect(sanitizePlatformSetting('debug_mode', { enabled: true })).toEqual({ value: { enabled: true } });
    expect(sanitizePlatformSetting('debug_mode', { enabled: 'yes' }).error).toMatch(/boolean/);
    expect(sanitizePlatformSetting('nope', { enabled: true }).error).toMatch(/Unknown/);
    expect(sanitizePlatformSetting('maintenance_mode', { enabled: true, message: ' Back at 5 ' }).value).toEqual({ enabled: true, message: 'Back at 5' });
    expect(sanitizePlatformSetting('maintenance_mode', { enabled: true, message: 'x'.repeat(501) }).error).toMatch(/500/);
  });

  it('reads FLOWTICKET_PLAN_ENFORCEMENT', () => {
    expect(isPlanEnforcementEnabled({})).toBe(false);
    expect(isPlanEnforcementEnabled({ FLOWTICKET_PLAN_ENFORCEMENT: 'true' })).toBe(true);
  });

  it('debug logger prints only while debug mode is on', async () => {
    const log = { log: vi.fn() };
    const settings = createPlatformSettings({ pool: poolWith([{ setting_key: 'debug_mode', value: { enabled: true } }]), log: quiet });
    const debug = createDebugLogger(settings, 'svc', { log });
    await settings.getAll();
    debug('hello');
    expect(log.log).toHaveBeenCalledWith('[debug:svc]', 'hello');
    const off = createPlatformSettings({ pool: poolWith([]), log: quiet });
    const quietDebug = createDebugLogger(off, 'svc', { log });
    await off.getAll();
    log.log.mockClear();
    quietDebug('hidden');
    expect(log.log).not.toHaveBeenCalled();
  });
});

describe('maintenance middleware', () => {
  const run = async (maintenance, { path = '/tickets', token, accept } = {}) => {
    const settings = { get: async () => maintenance };
    const mw = createMaintenanceMiddleware({ jwt, jwtConfig, secret: SECRET, settings, log: quiet });
    const res = { headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, type() { return this; }, send(b) { this.html = b; return this; } };
    const next = vi.fn();
    await mw({ method: 'GET', path, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(accept ? { accept } : {}) } }, res, next);
    return { res, next };
  };
  const tokenFor = (role) => jwt.sign({ id: 'u1', role, tenantId: 't1' }, SECRET, { algorithm: 'HS256', expiresIn: '5m' });

  it('lets everything through while maintenance is off', async () => {
    expect((await run({ enabled: false })).next).toHaveBeenCalled();
  });
  it('answers 503 with a message and Retry-After for everyone but global admins', async () => {
    const { res, next } = await run({ enabled: true, message: 'Back soon' }, { token: tokenFor('agent') });
    expect(next).not.toHaveBeenCalled();
    expect(res.code).toBe(503);
    expect(res.body).toMatchObject({ code: 'MAINTENANCE_MODE', message: 'Back soon' });
    expect(res.headers['Retry-After']).toBeTruthy();
  });
  it('lets global admins, sign-in and the status endpoint through', async () => {
    expect((await run({ enabled: true }, { token: tokenFor('global_admin') })).next).toHaveBeenCalled();
    expect((await run({ enabled: true }, { path: '/auth/login' })).next).toHaveBeenCalled();
    expect((await run({ enabled: true }, { path: '/platform/status' })).next).toHaveBeenCalled();
  });
  it('serves a friendly page to browsers', async () => {
    const { res } = await run({ enabled: true, message: 'Back <soon>' }, { accept: 'text/html' });
    expect(res.code).toBe(503);
    expect(res.html).toContain("We'll be right back");
    expect(res.html).toContain('Back &lt;soon&gt;');
  });
  it('never blocks on a failed lookup', async () => {
    const mw = createMaintenanceMiddleware({ jwt, jwtConfig, secret: SECRET, settings: { get: async () => { throw new Error('x'); } }, log: quiet });
    const next = vi.fn();
    await mw({ method: 'GET', path: '/tickets', headers: {} }, {}, next);
    expect(next).toHaveBeenCalled();
  });
});

describe('system health', () => {
  const service = { key: 'auth', name: 'auth-service', port: 3001 };
  it('reports up, degraded and down from what the service really answered', async () => {
    const ok = await probeService(service, 'http://x', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: 'healthy' }) }) });
    expect(ok.status).toBe('up');
    const degraded = await probeService(service, 'http://x', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: 'degraded' }) }) });
    expect(degraded.status).toBe('degraded');
    const unhealthy = await probeService(service, 'http://x', { fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ message: 'db down' }) }) });
    expect(unhealthy).toMatchObject({ status: 'degraded', detail: 'db down' });
    const down = await probeService(service, 'http://x', { fetchImpl: async () => { throw new Error('refused'); } });
    expect(down.status).toBe('down');
  });
  it('summarises a registry and never probes itself', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok' }) }));
    const out = await collectSystemHealth({ services: [{ key: 'gateway', name: 'api-gateway', port: 1 }, service], resolveUrl: () => 'http://x', options: { fetchImpl } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ status: 'healthy', summary: { total: 2, up: 2, down: 0 } });
  });
});

describe('platform admin routes', () => {
  const build = () => {
    const routes = {};
    const app = ['get', 'put'].reduce((a, m) => ({ ...a, [m]: (p, ...h) => { routes[`${m.toUpperCase()} ${p}`] = h[h.length - 1]; } }), {});
    return { app, routes };
  };
  const res = () => ({ code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const user = (role) => ({ role, id: 'u1', tenantId: 't1' });
  const deps = (pool) => ({ pool, authenticateToken: (q, s, n) => n(), isGlobalAdmin: (u) => u.role === 'global_admin', isTenantAdmin: (u) => ['global_admin', 'tenant_admin'].includes(u.role), serviceUrl: () => 'http://n' });

  it('platform settings are platform-administrator only', async () => {
    const { app, routes } = build();
    registerPlatformAdminRoutes(app, deps(poolWith([])));
    const r = res();
    await routes['GET /tenant/platform-settings']({ user: user('tenant_admin') }, r);
    expect(r.code).toBe(403);
    const ok = res();
    await routes['GET /tenant/platform-settings']({ user: user('global_admin') }, ok);
    expect(ok.body.data.email_notifications.enabled).toBe(true);
  });

  it('rejects an unknown setting and a suspend of the own organization', async () => {
    const { app, routes } = build();
    const pool = poolWith([]);
    registerPlatformAdminRoutes(app, deps(pool));
    const bad = res();
    await routes['PUT /tenant/platform-settings']({ user: user('global_admin'), body: { nope: { enabled: true } }, headers: {} }, bad);
    expect(bad.code).toBe(400);
    const own = res();
    await routes['PUT /tenant/admin/tenants/:id/status']({ user: { ...user('global_admin'), tenantId: '10000000-0000-0000-0000-000000000001' }, params: { id: '10000000-0000-0000-0000-000000000001' }, body: { active: false } }, own);
    expect(own.code).toBe(400);
  });

  it('knows which migrations are on disk', () => {
    expect(listMigrationFiles().some((f) => f.startsWith('300_platform_settings'))).toBe(true);
    expect(listMigrationFiles('/definitely/not/here')).toBeNull();
  });
});
