import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  buildSpec, fetchDataSource, toOptions, authHeaders, DataSourceError
} from '../../microservices/ticket-service/data-source-fetch.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';
const { registerDataSourceRoutes, refreshDataSourceCache, readCachedOptions } = await import('../../microservices/ticket-service/data-sources-routes.js');

const PUBLIC = 'https://8.8.8.8/api/items'; // public IP literal: passes the guard without a DNS lookup
const reply = (data, status = 200) => ({ status, data, headers: {} });
const fakeHttp = (impl) => ({ request: vi.fn(impl) });
const spec = (over = {}) => buildSpec({ url: PUBLIC, auth_config: { type: 'none' }, ...over });

describe('SSRF protection of data source requests', () => {
  it.each([
    ['loopback', 'https://127.0.0.1/x'],
    ['private range', 'https://10.0.0.5/x'],
    ['cloud metadata', 'https://169.254.169.254/latest/meta-data'],
    ['localhost name', 'https://localhost/x'],
    ['internal suffix', 'https://db.internal/x'],
    ['IPv6 loopback', 'https://[::1]/x'],
    ['plain http', 'http://8.8.8.8/x'],
    ['embedded credentials', 'https://user:pass@8.8.8.8/x'],
    ['file scheme', 'file:///etc/passwd']
  ])('refuses %s without making a request', async (_n, url) => {
    const http = fakeHttp(async () => reply([]));
    await expect(fetchDataSource(spec({ url }), { http })).rejects.toBeInstanceOf(DataSourceError);
    expect(http.request).not.toHaveBeenCalled();
  });

  it('also guards the OAuth2 token endpoint', async () => {
    const http = fakeHttp(async () => reply({ access_token: 't' }));
    const s = spec({ auth_config: { type: 'oauth2', credentials: { clientId: 'i', clientSecret: 's', tokenUrl: 'https://169.254.169.254/token' } } });
    await expect(fetchDataSource(s, { http })).rejects.toThrow(/not allowed/);
    expect(http.request).not.toHaveBeenCalled();
  });

  it('sends allowed requests with timeout, size cap, no redirects, connect-time address checking and no proxy', async () => {
    const http = fakeHttp(async () => reply([{ id: 1, name: 'A' }]));
    await fetchDataSource(spec(), { http, env: { DATA_SOURCE_TIMEOUT_MS: '2000', DATA_SOURCE_MAX_BYTES: '1000' } });
    const cfg = http.request.mock.calls[0][0];
    expect(cfg).toMatchObject({ url: PUBLIC, method: 'GET', timeout: 2000, maxContentLength: 1000, maxRedirects: 0, proxy: false });
    expect(cfg.httpsAgent).toBeDefined();
    expect(cfg.signal).toBeDefined();
  });

  it('rejects dangerous request headers and line breaks', async () => {
    const http = fakeHttp(async () => reply([]));
    for (const headers of [{ Host: 'evil' }, { 'Content-Length': '1' }, { 'Proxy-Authorization': 'x' }, { 'X-A': 'a\r\nB: c' }, { 'bad name': 'x' }]) {
      await expect(fetchDataSource(spec({ headers }), { http })).rejects.toBeInstanceOf(DataSourceError);
    }
    expect(http.request).not.toHaveBeenCalled();
  });

  it('turns oversize and slow answers into short errors and never leaks response bodies', async () => {
    await expect(fetchDataSource(spec(), { http: fakeHttp(async () => { throw new Error('maxContentLength size of 10 exceeded'); }) })).rejects.toThrow(/too large/);
    await expect(fetchDataSource(spec(), { http: fakeHttp(async () => { throw Object.assign(new Error('x'), { code: 'ECONNABORTED' }); }) })).rejects.toThrow(/in time/);
    const e = await fetchDataSource(spec(), { http: fakeHttp(async () => reply({ secret: 'internal-data' }, 500)) }).catch((x) => x);
    expect(e.message).toBe('The data source answered HTTP 500');
    expect(JSON.stringify(e)).not.toContain('internal-data');
  });
});

describe('fetching and mapping options', () => {
  it('extracts the data path, guesses value/label fields and sends auth', async () => {
    const http = fakeHttp(async () => reply({ result: { rows: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { name: 'no id' }] } }));
    const out = await fetchDataSource(spec({ data_path: 'result.rows', auth_config: { type: 'bearer', credentials: { token: 'tok' } }, query_params: { q: '1' } }), { http });
    expect(out.options).toEqual([{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]);
    expect(out).toMatchObject({ valueField: 'id', labelField: 'name', recordCount: 2, totalRecords: 3 });
    const cfg = http.request.mock.calls[0][0];
    expect(cfg.headers.Authorization).toBe('Bearer tok');
    expect(cfg.params).toEqual({ q: '1' });
  });

  it('supports primitives, explicit fields, POST bodies and a record cap', async () => {
    const http = fakeHttp(async () => reply(['x', 'y', 'z']));
    expect((await fetchDataSource(spec(), { http })).options.map((o) => o.value)).toEqual(['x', 'y', 'z']);
    expect((await fetchDataSource(spec(), { http, env: { DATA_SOURCE_MAX_RECORDS: '2' } })).options).toHaveLength(2);
    const http2 = fakeHttp(async () => reply([{ code: 7, text: 'Seven' }]));
    expect((await fetchDataSource(spec({ method: 'POST', request_body: { a: 1 }, value_field: 'code', label_field: 'text' }), { http: http2 })).options).toEqual([{ value: 7, label: 'Seven' }]);
    expect(http2.request.mock.calls[0][0]).toMatchObject({ method: 'POST', data: { a: 1 } });
  });

  it('reports bad answers clearly', async () => {
    await expect(fetchDataSource(spec(), { http: fakeHttp(async () => reply('<html>', 200)) })).rejects.toThrow(/not return JSON/);
    await expect(fetchDataSource(spec({ data_path: 'nope' }), { http: fakeHttp(async () => reply({ a: [] })) })).rejects.toThrow(/data path "nope"/);
    await expect(fetchDataSource(spec(), { http: fakeHttp(async () => reply([{ foo: { bar: 1 } }])) })).rejects.toThrow(/usable value field/);
  });

  it('gets an OAuth2 client-credentials token and uses it', async () => {
    const http = fakeHttp(async (c) => (c.url.endsWith('/token') ? reply({ access_token: 'T' }) : reply([{ id: 1 }])));
    const s = spec({ auth_config: { type: 'oauth2', credentials: { clientId: 'i', clientSecret: 's', tokenUrl: 'https://8.8.8.8/token' } } });
    await fetchDataSource(s, { http });
    expect(http.request.mock.calls[1][0].headers.Authorization).toBe('Bearer T');
  });

  it('builds specs and auth headers', () => {
    expect(() => buildSpec({ url: PUBLIC, method: 'DELETE' })).toThrow(/GET or POST/);
    expect(() => buildSpec({ url: PUBLIC, source_type: 'database' })).toThrow(/REST API/);
    expect(() => buildSpec({})).toThrow(/url is required/);
    expect(authHeaders({ type: 'api_key', credentials: { apiKey: 'k', apiKeyHeader: 'X-K' } })).toEqual({ 'X-K': 'k' });
    expect(authHeaders({ type: 'basic', credentials: { username: 'u', password: 'p' } }).Authorization).toBe(`Basic ${Buffer.from('u:p').toString('base64')}`);
    expect(toOptions([{ id: 1 }, null, 5], {}).options).toEqual([{ value: 1, label: '1' }, { value: 5, label: '5' }]);
  });
});

function fakePool() {
  const log = [];
  const client = {
    query: vi.fn(async (sql, params) => { log.push({ sql: sql.replace(/\s+/g, ' ').trim(), params }); return { rows: [], rowCount: 0 }; }),
    release: vi.fn()
  };
  return { log, client, connect: async () => client, query: vi.fn(async (sql, params) => { log.push({ sql: sql.replace(/\s+/g, ' ').trim(), params }); return { rows: [], rowCount: 1 }; }) };
}
const ROW = { id: '30000000-0000-0000-0000-000000000003', url: PUBLIC, method: 'GET', auth_config: { type: 'none' }, cache_duration_ms: 60000 };
const TENANT = '10000000-0000-0000-0000-000000000001';

describe('cache refresh', () => {
  it('replaces the cache in one transaction and updates the sync state', async () => {
    const pool = fakePool();
    const http = fakeHttp(async () => reply([{ id: 1, name: 'A' }]));
    const r = await refreshDataSourceCache(pool, TENANT, ROW, { http });
    expect(r.recordCount).toBe(1);
    const sqls = pool.log.map((l) => l.sql.split(' ').slice(0, 3).join(' '));
    expect(sqls).toEqual(['BEGIN', 'DELETE FROM data_source_cache', 'INSERT INTO data_source_cache', 'UPDATE custom_field_data_sources SET', 'COMMIT']);
    expect(JSON.parse(pool.log[2].params[2])).toEqual([{ value: 1, label: 'A' }]);
    expect(pool.log[2].params[3]).toBe(60000);
  });

  it('keeps the old cache and marks the source errored when the fetch fails', async () => {
    const pool = fakePool();
    await expect(refreshDataSourceCache(pool, TENANT, { ...ROW, url: 'https://10.1.1.1/x' }, { http: fakeHttp(async () => reply([])) })).rejects.toBeInstanceOf(DataSourceError);
    expect(pool.log.some((l) => l.sql.startsWith('DELETE FROM data_source_cache'))).toBe(false);
    expect(pool.log.some((l) => l.sql.includes("sync_status = 'error'"))).toBe(true);
  });

  it('reads only unexpired cached options', async () => {
    const pool = { query: vi.fn(async () => ({ rows: [{ raw_data: [{ value: 1, label: 'A' }] }] })) };
    expect(await readCachedOptions(pool, TENANT, ROW.id)).toEqual([{ value: 1, label: 'A' }]);
    expect(pool.query.mock.calls[0][0]).toMatch(/expires_at IS NULL OR expires_at > NOW\(\)/);
    expect(await readCachedOptions({ query: async () => ({ rows: [] }) }, TENANT, ROW.id)).toBeNull();
  });
});

describe('data source routes', () => {
  const app = (role, { row = ROW, http } = {}) => {
    const pool = fakePool();
    const baseQuery = pool.query;
    pool.query = vi.fn(async (sql, params) => (sql.startsWith('SELECT * FROM custom_field_data_sources') ? { rows: row ? [row] : [] } : baseQuery(sql, params)));
    const a = express();
    a.use(express.json());
    registerDataSourceRoutes(a, {
      pool,
      authenticateToken: (req, res, next) => { req.user = { role, tenantId: TENANT }; next(); },
      getRequestTenantId: () => TENANT,
      deps: { http: http || fakeHttp(async () => reply([{ id: 1, name: 'A' }, { id: 2, name: 'B' }])) }
    });
    return { a, pool };
  };

  it('tests an unsaved configuration (admin only)', async () => {
    const { a } = app('tenant_admin');
    const ok = await request(a).post('/custom-fields/data-sources/test').send({ url: PUBLIC, auth_config: { type: 'none' } });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ success: true, recordCount: 2, sampleData: [{ value: 1, label: 'A' }, { value: 2, label: 'B' }] });
    const blocked = await request(a).post('/custom-fields/data-sources/test').send({ url: 'https://169.254.169.254/x' });
    expect(blocked.body.data).toMatchObject({ success: false, errors: ['Target address is not allowed'] });
    const agent = app('agent').a;
    expect((await request(agent).post('/custom-fields/data-sources/test').send({ url: PUBLIC })).status).toBe(403);
  });

  it('tests a saved data source and keeps the original response shape', async () => {
    const { a } = app('tenant_admin');
    const res = await request(a).post(`/custom-fields/data-sources/${ROW.id}/test`).send({});
    expect(res.body).toMatchObject({ success: true, statusCode: 200, totalRecords: 2, sampleData: { value: 1, label: 'A' } });
    expect((await request(app('tenant_admin', { row: null }).a).post(`/custom-fields/data-sources/${ROW.id}/test`).send({})).status).toBe(404);
    expect((await request(a).post('/custom-fields/data-sources/not-a-uuid/test').send({})).status).toBe(404);
  });

  it('syncs: refreshes the cache and reports the count; failures come back as success:false', async () => {
    const { a, pool } = app('tenant_admin');
    const res = await request(a).post(`/custom-fields/data-sources/${ROW.id}/sync`).send({});
    expect(res.body.data).toEqual({ success: true, recordCount: 2 });
    expect(pool.client.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO data_source_cache'))).toBe(true);
    const failing = app('tenant_admin', { http: fakeHttp(async () => reply({}, 503)) }).a;
    const bad = await request(failing).post(`/custom-fields/data-sources/${ROW.id}/sync`).send({});
    expect(bad.status).toBe(200);
    expect(bad.body.data).toMatchObject({ success: false, errors: ['The data source answered HTTP 503'] });
    expect((await request(app('agent').a).post(`/custom-fields/data-sources/${ROW.id}/sync`).send({})).status).toBe(403);
  });
});
