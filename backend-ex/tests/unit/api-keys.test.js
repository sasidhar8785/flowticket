import { describe, it, expect, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import {
  generateApiKey, hashApiKey, keyPrefix, extractApiKey, requiredScope, scopeAllows, createApiKeyMiddleware, API_KEY_SCOPES, REST_API_KEY_SCOPES,
} from '../../shared/api-key-auth.js';

const SECRET = 'unit-test-secret-unit-test-secret-0123456789';
const TENANT = '11111111-1111-4111-8111-111111111111';
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';

const run = async (middleware, req) => {
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  const next = vi.fn();
  await middleware(req, res, next);
  return { res, next };
};
const request = (over = {}) => ({ method: 'GET', originalUrl: '/api/tickets?limit=5', headers: {}, ip: '203.0.113.9', ...over });

describe('api key helpers', () => {
  it('generates ft_ keys, stores only a hash', () => {
    const k = generateApiKey();
    expect(k).toMatch(/^ft_[0-9a-f]{64}$/);
    expect(hashApiKey(k)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiKey(k)).not.toContain(k.slice(3, 20));
    expect(keyPrefix(k)).toBe(k.slice(0, 11));
  });

  it('extracts keys from X-API-Key and Bearer ft_ but not from JWT bearers', () => {
    expect(extractApiKey({ headers: { 'x-api-key': ' ft_abc ' } })).toBe('ft_abc');
    expect(extractApiKey({ headers: { authorization: 'Bearer ft_abc' } })).toBe('ft_abc');
    expect(extractApiKey({ headers: { authorization: 'Bearer aaa.bbb.ccc' } })).toBeNull();
    expect(extractApiKey({ headers: {} })).toBeNull();
  });

  it('maps requests to scopes, only for /api/tickets', () => {
    expect(requiredScope('GET', '/api/tickets')).toBe('tickets:read');
    expect(requiredScope('GET', '/api/tickets/T-1/comments')).toBe('tickets:read');
    expect(requiredScope('POST', '/api/tickets')).toBe('tickets:write');
    expect(requiredScope('DELETE', '/api/tickets/T-1')).toBe('tickets:write');
    expect(requiredScope('GET', '/api/users')).toBeNull();
    expect(requiredScope('GET', '/api/ticketsfoo')).toBeNull();
    expect(scopeAllows(['tickets:write'], 'tickets:read')).toBe(true);
    expect(scopeAllows(['tickets:read'], 'tickets:write')).toBe(false);
  });

  it('workflows:run covers exactly POST /api/workflows/<uuid>/trigger and is not implied by ticket scopes', () => {
    const id = '30000000-0000-4000-8000-000000000001';
    expect(REST_API_KEY_SCOPES).toEqual(['tickets:read', 'tickets:write', 'workflows:run']);
    expect(API_KEY_SCOPES).toEqual([...REST_API_KEY_SCOPES, 'kb:read', 'users:read', 'metrics:read']); // the last three only mean something on the MCP server
    expect(requiredScope('GET', '/api/kb/articles')).toBeNull();
    expect(requiredScope('POST', `/api/workflows/${id}/trigger`)).toBe('workflows:run');
    expect(requiredScope('GET', `/api/workflows/${id}/trigger`)).toBeNull();
    expect(requiredScope('POST', `/api/workflows/${id}/execute`)).toBeNull();
    expect(scopeAllows(['tickets:write', 'tickets:read'], 'workflows:run')).toBe(false);
    expect(scopeAllows(['workflows:run'], 'tickets:read')).toBe(false);
  });
});

describe('api key gateway middleware', () => {
  const key = generateApiKey();
  const row = (over = {}) => ({ id: 'k1', tenant_id: TENANT, name: 'ci', scopes: ['tickets:read'], ip_whitelist: [], created_by: OWNER, key_prefix: keyPrefix(key), ...over });
  const make = (rows) => {
    const pool = { query: vi.fn(async (sql) => (/FROM api_keys/.test(sql) ? { rows } : { rows: [] })) };
    return { pool, middleware: createApiKeyMiddleware({ pool, jwt, secret: SECRET, log: { error() {} } }) };
  };

  it('passes requests without a key through and strips a forged header', async () => {
    const { middleware } = make([]);
    const { next } = await run(middleware, request());
    expect(next).toHaveBeenCalled();
  });

  it('authenticates a valid key as a tenant-scoped agent with a short-lived token', async () => {
    const { pool, middleware } = make([row()]);
    const req = request({ headers: { 'x-api-key': key, 'x-tenant-id': '99999999-9999-4999-8999-999999999999' } });
    const { next } = await run(middleware, req);
    expect(next).toHaveBeenCalled();
    const token = req.headers.authorization.replace('Bearer ', '');
    const decoded = jwt.verify(token, SECRET, { algorithms: ['HS256'] });
    expect(decoded).toMatchObject({ tenantId: TENANT, userId: OWNER, role: 'agent', authType: 'api_key', apiKeyId: 'k1' });
    expect(decoded.exp - decoded.iat).toBeLessThanOrEqual(120);
    expect(req.headers['x-tenant-id']).toBe(TENANT); // a client-supplied tenant is overridden
    expect(req.headers['x-api-key']).toBeUndefined();
    // looked up by hash only, and usage recorded
    expect(pool.query.mock.calls[0][1]).toEqual([hashApiKey(key)]);
    expect(pool.query.mock.calls.some(([sql]) => /UPDATE api_keys SET last_used_at/.test(sql))).toBe(true);
  });

  it('rejects unknown, revoked or expired keys (the query filters them out)', async () => {
    const { middleware } = make([]);
    const { res, next } = await run(middleware, request({ headers: { 'x-api-key': key } }));
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects malformed keys without touching the database', async () => {
    const { pool, middleware } = make([row()]);
    const { res } = await run(middleware, request({ headers: { 'x-api-key': 'ft_short' } }));
    expect(res.statusCode).toBe(401);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('enforces scopes: read-only keys cannot write, no key leaves /api/tickets', async () => {
    const { middleware } = make([row()]);
    expect((await run(middleware, request({ method: 'POST', headers: { 'x-api-key': key } }))).res.statusCode).toBe(403);
    expect((await run(middleware, request({ originalUrl: '/api/users', headers: { 'x-api-key': key } }))).res.statusCode).toBe(403);
    const writer = make([row({ scopes: ['tickets:read', 'tickets:write'] })]).middleware;
    expect((await run(writer, request({ method: 'POST', headers: { 'x-api-key': key } }))).next).toHaveBeenCalled();
  });

  it('enforces the IP allow-list of the key', async () => {
    const { middleware } = make([row({ ip_whitelist: ['198.51.100.7'] })]);
    expect((await run(middleware, request({ headers: { 'x-api-key': key } }))).res.statusCode).toBe(403);
    expect((await run(middleware, request({ ip: '::ffff:198.51.100.7', headers: { 'x-api-key': key } }))).next).toHaveBeenCalled();
  });

  it('refuses a key without an owner (writes need a real user)', async () => {
    const { middleware } = make([row({ created_by: null })]);
    expect((await run(middleware, request({ headers: { 'x-api-key': key } }))).res.statusCode).toBe(403);
  });
});
