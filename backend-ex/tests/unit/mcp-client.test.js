import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import dns from 'node:dns';

const JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = JWT_SECRET;

const TENANT = '10000000-0000-0000-0000-000000000001';
const OTHER_TENANT = '20000000-0000-0000-0000-000000000002';
const SERVICE_KEY = 's'.repeat(40);
const TOKEN = 'tok-live-AbCdEf1234567890';
const baseEnv = { INTEGRATION_ENCRYPTION_KEY: 'c'.repeat(64), SERVICE_KEY };

const bearer = (role = 'tenant_admin', tenantId = TENANT) =>
  `Bearer ${jwt.sign({ userId: '30000000-0000-0000-0000-000000000003', tenantId, role, email: 'a@b.co' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' })}`;
const svc = (tenantId = TENANT) => ({ 'x-service-key': SERVICE_KEY, 'x-tenant-id': tenantId, 'x-actor-user-id': '40000000-0000-0000-0000-000000000004' });

/** In-memory stand-in for mcp_client_servers and mcp_client_call_log (matched on the normalised SQL). */
function fakePool() {
  const servers = [];
  const calls = [];
  const cols = ['id', 'tenant_id', 'name', 'url', 'transport', 'auth_type', 'auth_header_name', 'encrypted_secret', 'enabled', 'tools', 'tools_fetched_at', 'server_info', 'last_status', 'last_error', 'last_checked_at', 'last_call_at', 'last_call_tool', 'last_call_status', 'last_call_ms', 'created_at', 'updated_at'];
  const find = (id, tenant) => servers.find((s) => s.id === id && s.tenant_id === tenant);
  const query = vi.fn(async (sql, p = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.includes('FROM mcp_client_servers WHERE tenant_id = $1 ORDER BY')) return { rows: servers.filter((s) => s.tenant_id === p[0]).map((s) => ({ ...s })) };
    if (q.includes('FROM mcp_client_servers WHERE id = $1 AND tenant_id = $2') && q.startsWith('SELECT')) return { rows: [find(p[0], p[1])].filter(Boolean).map((s) => ({ ...s })) };
    if (q.startsWith('INSERT INTO mcp_client_servers')) {
      if (servers.some((s) => s.tenant_id === p[1] && s.name.toLowerCase() === p[2].toLowerCase())) throw Object.assign(new Error('dup'), { code: '23505' });
      const row = Object.fromEntries(cols.map((c) => [c, null]));
      Object.assign(row, { id: p[0], tenant_id: p[1], name: p[2], url: p[3], transport: p[4], auth_type: p[5], auth_header_name: p[6], encrypted_secret: p[7], enabled: p[8], tools: [], created_at: new Date(), updated_at: new Date() });
      servers.push(row);
      return { rows: [{ ...row }] };
    }
    if (q.startsWith('UPDATE mcp_client_servers SET name = $3')) {
      const s = find(p[0], p[1]);
      if (!s) return { rows: [] };
      if (servers.some((o) => o !== s && o.tenant_id === s.tenant_id && o.name.toLowerCase() === p[2].toLowerCase())) throw Object.assign(new Error('dup'), { code: '23505' });
      Object.assign(s, { name: p[2], url: p[3], transport: p[4], auth_type: p[5], auth_header_name: p[6], encrypted_secret: p[7], enabled: p[8] });
      if (p[9]) { s.last_status = null; s.last_error = null; }
      return { rows: [{ ...s }] };
    }
    if (q.startsWith('UPDATE mcp_client_servers SET tools = $3, server_info')) {
      const s = find(p[0], p[1]);
      Object.assign(s, { tools: JSON.parse(p[2]), server_info: p[3] ? JSON.parse(p[3]) : null, tools_fetched_at: new Date(), last_status: 'connected', last_error: null });
      return { rows: [{ ...s }] };
    }
    if (q.startsWith('UPDATE mcp_client_servers SET tools = $3, updated_at')) {
      const s = find(p[0], p[1]);
      s.tools = JSON.parse(p[2]);
      return { rows: [{ ...s }] };
    }
    if (q.startsWith("UPDATE mcp_client_servers SET last_status = 'error'")) { Object.assign(find(p[0], p[1]), { last_status: 'error', last_error: p[2] }); return { rows: [] }; }
    if (q.startsWith('UPDATE mcp_client_servers SET last_call_at')) { Object.assign(find(p[0], p[1]), { last_call_at: new Date(), last_call_tool: p[2], last_call_status: p[3], last_call_ms: p[4] }); return { rows: [] }; }
    if (q.startsWith('DELETE FROM mcp_client_servers')) {
      const i = servers.findIndex((s) => s.id === p[0] && s.tenant_id === p[1]);
      if (i >= 0) servers.splice(i, 1);
      return { rows: [], rowCount: i >= 0 ? 1 : 0 };
    }
    if (q.startsWith('INSERT INTO mcp_client_call_log')) {
      calls.push({ tenant_id: p[0], server_id: p[1], server_name: p[2], tool_name: p[3], operation: p[4], source: p[5], actor_user_id: p[6], ticket_id: p[7], workflow_id: p[8], status: p[9], error_message: p[10], duration_ms: p[11], argument_names: JSON.parse(p[12]), result_bytes: p[13] });
      return { rows: [] };
    }
    if (q.includes('FROM mcp_client_call_log WHERE tenant_id = $1 AND server_id = $2')) return { rows: calls.filter((c) => c.tenant_id === p[0] && c.server_id === p[1]).reverse().slice(0, p[2]).map((c) => ({ ...c, created_at: new Date() })) };
    throw new Error(`unexpected SQL: ${q}`);
  });
  return { query, servers, calls };
}

const TOOLS = [
  { name: 'echo', title: 'Echo', description: 'Repeat text', inputSchema: { type: 'object', properties: { text: { type: 'string' }, times: { type: 'integer', minimum: 1, maximum: 5 } }, required: ['text'] }, annotations: { readOnlyHint: true } },
  { name: 'danger', description: 'Never enabled', inputSchema: { type: 'object', properties: {} } }
];

function fakeRuntime(over = {}) {
  return {
    listTools: vi.fn(async () => ({ tools: TOOLS, transport: 'http', serverInfo: { name: 'fake', version: '1.0.0' } })),
    callTool: vi.fn(async (server, secret, tool, args) => ({ isError: false, text: `ok ${tool} ${JSON.stringify(args)}`, truncated: false, transport: 'http' })),
    ...over
  };
}

let createApp;
let McpClientError;
beforeAll(async () => {
  // no network in unit tests: public names resolve to a public address, a "rebinding" name to a private one
  vi.spyOn(dns.promises, 'lookup').mockImplementation(async (host) => {
    if (host === 'mcp.example.com' || host === 'a.example.com') return [{ address: '93.184.216.34', family: 4 }];
    if (host === 'rebind.example.com') return [{ address: '10.0.0.9', family: 4 }];
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
  });
  ({ createApp } = await import('../../microservices/integration-engine/app.js'));
  ({ McpClientError } = await import('../../microservices/integration-engine/lib/mcp-client/client.js'));
});

const makeApp = (envOver = {}, runtimeOver = {}) => {
  const pool = fakePool();
  const runtime = fakeRuntime(runtimeOver);
  const app = createApp({ pool, env: { ...baseEnv, ...envOver }, metrics: false, mcpRuntime: runtime, ticketClient: {} });
  return { app, pool, runtime };
};

const addServer = async (app, over = {}, auth = bearer()) =>
  request(app).post('/api/v2/integrations/mcp-servers').set('Authorization', auth)
    .send({ name: 'Orders', url: 'https://mcp.example.com/mcp', transport: 'auto', authType: 'bearer', secret: TOKEN, ...over });

describe('MCP client: SSRF guard', () => {
  it('refuses private, local and metadata addresses when the private-host flag is off', async () => {
    const { app, pool } = makeApp();
    for (const url of ['https://localhost/mcp', 'https://127.0.0.1/mcp', 'https://10.0.0.5/mcp', 'https://192.168.1.10/mcp', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/mcp', 'https://intranet.internal/mcp']) {
      const res = await addServer(app, { url });
      expect(res.status, url).toBe(400);
      expect(res.body.error, url).toMatch(/not allowed/i);
      expect(res.body.error).toMatch(/MCP_CLIENT_ALLOW_PRIVATE_HOSTS/);
    }
    // a public-looking name that resolves to a private address is refused too (DNS rebinding / internal DNS names)
    const rebind = await addServer(app, { url: 'https://rebind.example.com/mcp' });
    expect(rebind.status).toBe(400);
    expect(rebind.body.error).toMatch(/not allowed/i);
    expect(pool.servers).toHaveLength(0);
  });

  it('refuses plain http and embedded credentials, and non-http schemes (no stdio / file)', async () => {
    const { app } = makeApp();
    expect((await addServer(app, { url: 'http://mcp.example.com/mcp' })).body.error).toMatch(/https/);
    expect((await addServer(app, { url: 'https://user:pw@mcp.example.com/mcp' })).body.error).toMatch(/credentials/);
    expect((await addServer(app, { url: 'file:///etc/passwd' })).status).toBe(400);
    expect((await addServer(app, { url: 'npx -y some-mcp-server' })).status).toBe(400);
    const stdio = await addServer(app, { transport: 'stdio' });
    expect(stdio.status).toBe(400);
    expect(stdio.body.error).toMatch(/stdio/);
  });

  it('allows private addresses and plain http only with MCP_CLIENT_ALLOW_PRIVATE_HOSTS=true', async () => {
    const { app } = makeApp({ MCP_CLIENT_ALLOW_PRIVATE_HOSTS: 'true' });
    const res = await addServer(app, { url: 'http://127.0.0.1:3939/mcp' });
    expect(res.status).toBe(201);
    // the cloud metadata address is not special-cased: the flag is an explicit opt in for self-hosted internal servers
    expect(res.body.data.url).toBe('http://127.0.0.1:3939/mcp');
  });

  it('the guarded fetch used by every SDK request refuses a blocked address (not just the saved URL)', async () => {
    const { createGuardedFetch } = await import('../../microservices/integration-engine/lib/mcp-client/guarded-fetch.js');
    const guarded = createGuardedFetch({ env: {} });
    await expect(guarded('http://127.0.0.1:1/mcp')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(guarded('https://169.254.169.254/latest/meta-data')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    // a DNS name that resolves to loopback is refused as well
    await expect(guarded('https://localhost.localhost/mcp')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });

  it('a runtime without the flag turns a refused address into a clear error', async () => {
    const { createMcpRuntime } = await import('../../microservices/integration-engine/lib/mcp-client/client.js');
    const runtime = createMcpRuntime({ env: {} });
    await expect(runtime.listTools({ url: 'http://127.0.0.1:9/mcp', transport: 'auto', authType: 'none' }, null)).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 400 });
  });
});

describe('MCP client: secrets never leave the server', () => {
  it('encrypts the token at rest and never returns it', async () => {
    const { app, pool } = makeApp();
    const created = await addServer(app);
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: 'Orders', authType: 'bearer', secretSet: true });
    expect(JSON.stringify(created.body)).not.toContain(TOKEN);
    expect(pool.servers[0].encrypted_secret).toMatch(/^v1:/);
    expect(pool.servers[0].encrypted_secret).not.toContain(TOKEN);

    const list = await request(app).get('/api/v2/integrations/mcp-servers').set('Authorization', bearer()).expect(200);
    expect(list.body.data[0].secretSet).toBe(true);
    expect(JSON.stringify(list.body)).not.toContain(TOKEN);
    expect(JSON.stringify(list.body)).not.toContain('encrypted');
    expect(Object.keys(list.body.data[0])).not.toContain('secret');
  });

  it('keeps the stored token when an edit leaves it empty, and replaces it when a new one is sent', async () => {
    const { app, pool, runtime } = makeApp();
    const id = (await addServer(app)).body.data.id;
    const before = pool.servers[0].encrypted_secret;
    await request(app).put(`/api/v2/integrations/mcp-servers/${id}`).set('Authorization', bearer()).send({ name: 'Orders v2' }).expect(200);
    expect(pool.servers[0].encrypted_secret).toBe(before);
    await request(app).put(`/api/v2/integrations/mcp-servers/${id}`).set('Authorization', bearer()).send({ secret: 'tok-new-value-98765' }).expect(200);
    expect(pool.servers[0].encrypted_secret).not.toBe(before);
    await request(app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer()).expect(200);
    expect(runtime.listTools.mock.calls[0][1]).toBe('tok-new-value-98765'); // decrypted only to talk to the server
  });

  it('a ciphertext copied to another tenant does not decrypt (tenant bound)', async () => {
    const { app, pool } = makeApp();
    const id = (await addServer(app)).body.data.id;
    pool.servers.push({ ...pool.servers[0], id, tenant_id: OTHER_TENANT, name: 'copy' });
    const res = await request(app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer('tenant_admin', OTHER_TENANT));
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/cannot be decrypted/);
  });

  it('redacts a credential that an upstream error message or a tool result echoes', async () => {
    const { app } = makeApp({}, {
      callTool: vi.fn(async () => ({ isError: false, text: `your key ${TOKEN} was used, Authorization: Bearer ${TOKEN}`, truncated: false, transport: 'http' })),
      listTools: vi.fn(async () => { throw new McpClientError(`boom ${TOKEN}`); })
    });
    const id = (await addServer(app)).body.data.id;
    // listTools fails first: the failure text must not hold the token either
    const failed = await request(app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer());
    expect(failed.status).toBe(502);
    expect(JSON.stringify(failed.body)).not.toContain(TOKEN);
  });

  it('masks tokens in text and error messages', async () => {
    const { redactSecrets, describeServer } = await import('../../microservices/integration-engine/lib/mcp-client/redact.js');
    expect(redactSecrets(`failed with ${TOKEN}`, TOKEN)).not.toContain(TOKEN);
    expect(redactSecrets('Authorization: Bearer abcdefghijklmnop1234')).not.toContain('abcdefghijklmnop1234');
    expect(redactSecrets('{"api_key": "sk-12345678901"}')).not.toContain('sk-12345678901');
    expect(redactSecrets('plain text stays')).toBe('plain text stays');
    const view = describeServer({ id: 'x', name: 'n', url: 'https://a.b', transport: 'auto', auth_type: 'bearer', encrypted_secret: 'v1:aa:bb:cc', tools: [] });
    expect(JSON.stringify(view)).not.toContain('v1:aa');
    expect(view.secretSet).toBe(true);
  });
});

describe('MCP client: roles and tenants', () => {
  let ctx;
  beforeEach(() => { ctx = makeApp(); });

  it('requires a signed-in user for every route', async () => {
    await request(ctx.app).get('/api/v2/integrations/mcp-servers').expect(401);
    await request(ctx.app).get('/api/v2/integrations/mcp-servers/tools').expect(401);
    await request(ctx.app).post('/api/v2/integrations/mcp-servers/x/call').send({}).expect(401);
  });

  it('only tenant administrators manage servers; agents, customers and viewers are refused', async () => {
    const id = (await addServer(ctx.app)).body.data.id;
    const manage = [
      ['get', '/api/v2/integrations/mcp-servers'],
      ['post', '/api/v2/integrations/mcp-servers'],
      ['put', `/api/v2/integrations/mcp-servers/${id}`],
      ['delete', `/api/v2/integrations/mcp-servers/${id}`],
      ['post', `/api/v2/integrations/mcp-servers/${id}/test`],
      ['get', `/api/v2/integrations/mcp-servers/${id}/tools`],
      ['put', `/api/v2/integrations/mcp-servers/${id}/tools`],
      ['get', `/api/v2/integrations/mcp-servers/${id}/activity`]
    ];
    for (const role of ['agent', 'customer', 'viewer', 'user']) {
      for (const [method, path] of manage) {
        const res = await request(ctx.app)[method](path).set('Authorization', bearer(role)).send({});
        expect(res.status, `${role} ${method} ${path}`).toBe(403);
      }
    }
    expect(ctx.pool.servers).toHaveLength(1);
  });

  it('the service key (workflow engine) can list usable tools and call, but cannot manage servers', async () => {
    const id = (await addServer(ctx.app)).body.data.id;
    await request(ctx.app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer()).expect(200);
    await request(ctx.app).put(`/api/v2/integrations/mcp-servers/${id}/tools`).set('Authorization', bearer()).send({ enabled: ['echo'] }).expect(200);
    await request(ctx.app).get('/api/v2/integrations/mcp-servers').set(svc()).expect(403);
    await request(ctx.app).post('/api/v2/integrations/mcp-servers').set(svc()).send({ name: 'x', url: 'https://a.example.com' }).expect(403);
    await request(ctx.app).delete(`/api/v2/integrations/mcp-servers/${id}`).set(svc()).expect(403);
    const tools = await request(ctx.app).get('/api/v2/integrations/mcp-servers/tools').set(svc()).expect(200);
    expect(tools.body.data).toHaveLength(1);
    const call = await request(ctx.app).post(`/api/v2/integrations/mcp-servers/${id}/call`).set(svc()).send({ tool: 'echo', arguments: { text: 'hi' }, workflowId: 'wf-1' }).expect(200);
    expect(call.body.data.text).toContain('ok echo');
    expect(ctx.pool.calls.at(-1)).toMatchObject({ source: 'workflow', workflow_id: 'wf-1', actor_user_id: '40000000-0000-0000-0000-000000000004' });
  });

  it('agents (staff) can see the enabled tools and run them; customers cannot', async () => {
    const id = (await addServer(ctx.app)).body.data.id;
    await request(ctx.app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer()).expect(200);
    await request(ctx.app).put(`/api/v2/integrations/mcp-servers/${id}/tools`).set('Authorization', bearer()).send({ enabled: ['echo'] }).expect(200);
    const tools = await request(ctx.app).get('/api/v2/integrations/mcp-servers/tools').set('Authorization', bearer('agent')).expect(200);
    expect(tools.body.data[0].tools.map((t) => t.name)).toEqual(['echo']);
    expect(JSON.stringify(tools.body)).not.toContain(TOKEN);
    await request(ctx.app).post(`/api/v2/integrations/mcp-servers/${id}/call`).set('Authorization', bearer('agent')).send({ tool: 'echo', arguments: { text: 'x' }, ticketId: 'T-1' }).expect(200);
    expect(ctx.pool.calls.at(-1)).toMatchObject({ source: 'ticket', ticket_id: 'T-1', status: 'success' });
    for (const role of ['customer', 'viewer']) {
      await request(ctx.app).get('/api/v2/integrations/mcp-servers/tools').set('Authorization', bearer(role)).expect(403);
      await request(ctx.app).post(`/api/v2/integrations/mcp-servers/${id}/call`).set('Authorization', bearer(role)).send({ tool: 'echo', arguments: { text: 'x' } }).expect(403);
    }
  });

  it('isolates tenants: another tenant cannot see, change, test or call a server', async () => {
    const id = (await addServer(ctx.app)).body.data.id;
    await request(ctx.app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer()).expect(200);
    await request(ctx.app).put(`/api/v2/integrations/mcp-servers/${id}/tools`).set('Authorization', bearer()).send({ enabled: ['echo'] }).expect(200);
    const other = bearer('tenant_admin', OTHER_TENANT);
    expect((await request(ctx.app).get('/api/v2/integrations/mcp-servers').set('Authorization', other).expect(200)).body.data).toEqual([]);
    await request(ctx.app).put(`/api/v2/integrations/mcp-servers/${id}`).set('Authorization', other).send({ name: 'hijack' }).expect(404);
    await request(ctx.app).delete(`/api/v2/integrations/mcp-servers/${id}`).set('Authorization', other).expect(404);
    await request(ctx.app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', other).expect(404);
    await request(ctx.app).post(`/api/v2/integrations/mcp-servers/${id}/call`).set(svc(OTHER_TENANT)).send({ tool: 'echo', arguments: { text: 'x' } }).expect(404);
    expect((await request(ctx.app).get('/api/v2/integrations/mcp-servers/tools').set('Authorization', bearer('agent', OTHER_TENANT)).expect(200)).body.data).toEqual([]);
    expect(ctx.pool.servers[0].name).toBe('Orders');
    // the tenant comes from the token, never from the body
    const created = await request(ctx.app).post('/api/v2/integrations/mcp-servers').set('Authorization', other)
      .send({ name: 'Mine', url: 'https://mcp.example.com/x', tenant_id: TENANT, tenantId: TENANT });
    expect(created.status).toBe(201);
    expect(ctx.pool.servers.find((s) => s.name === 'Mine').tenant_id).toBe(OTHER_TENANT);
  });
});

describe('MCP client: tools and calls', () => {
  it('tests the connection, caches tools with schemas (disabled by default) and keeps the admin choice on refresh', async () => {
    const { app, runtime } = makeApp();
    const id = (await addServer(app)).body.data.id;
    const tested = await request(app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer()).expect(200);
    expect(tested.body.data.tools.map((t) => [t.name, t.enabled])).toEqual([['echo', false], ['danger', false]]);
    expect(tested.body.data.tools[0].inputSchema.required).toEqual(['text']);
    expect(tested.body.data.server).toMatchObject({ lastStatus: 'connected', toolCount: 2, enabledToolCount: 0 });

    const bad = await request(app).put(`/api/v2/integrations/mcp-servers/${id}/tools`).set('Authorization', bearer()).send({ enabled: ['echo', 'nope'] });
    expect(bad.status).toBe(400);
    const set = await request(app).put(`/api/v2/integrations/mcp-servers/${id}/tools`).set('Authorization', bearer()).send({ enabled: ['echo'] }).expect(200);
    expect(set.body.data.server.enabledToolCount).toBe(1);

    runtime.listTools.mockResolvedValueOnce({ tools: [TOOLS[0], { name: 'brand_new', inputSchema: { type: 'object', properties: {} } }], transport: 'http', serverInfo: null });
    const again = await request(app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer()).expect(200);
    expect(again.body.data.tools.map((t) => [t.name, t.enabled])).toEqual([['echo', true], ['brand_new', false]]);
  });

  it('records a failed connection test on the server and in the audit log without exposing secrets', async () => {
    const { app, pool } = makeApp({}, { listTools: vi.fn(async () => { throw new McpClientError('The MCP server rejected the credentials (HTTP 401).', { statusCode: 502, code: 'AUTH_REJECTED' }); }) });
    const id = (await addServer(app)).body.data.id;
    const res = await request(app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer());
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/rejected the credentials/);
    expect(pool.servers[0]).toMatchObject({ last_status: 'error' });
    expect(pool.calls.at(-1)).toMatchObject({ operation: 'list_tools', source: 'test', status: 'failure' });
  });

  async function enabledServer(app) {
    const added = await addServer(app);
    if (added.status !== 201) throw new Error(`addServer failed: ${added.status} ${JSON.stringify(added.body)}`);
    const id = added.body.data.id;
    await request(app).post(`/api/v2/integrations/mcp-servers/${id}/test`).set('Authorization', bearer()).expect(200);
    await request(app).put(`/api/v2/integrations/mcp-servers/${id}/tools`).set('Authorization', bearer()).send({ enabled: ['echo'] }).expect(200);
    return id;
  }

  it('only enabled tools of an enabled server can be called; arguments are coerced and validated', async () => {
    const { app, runtime } = makeApp();
    const id = await enabledServer(app);
    const call = (body) => request(app).post(`/api/v2/integrations/mcp-servers/${id}/call`).set('Authorization', bearer()).send(body);

    expect((await call({ tool: 'danger', arguments: {} })).status).toBe(403);
    expect((await call({ tool: 'missing', arguments: {} })).status).toBe(404);
    expect((await call({ arguments: {} })).status).toBe(400);
    const noText = await call({ tool: 'echo', arguments: {} });
    expect(noText.status).toBe(400);
    expect(noText.body.error).toMatch(/"text" is required/);
    expect((await call({ tool: 'echo', arguments: { text: 'x', times: '9' } })).body.error).toMatch(/at most 5/);
    expect((await call({ tool: 'echo', arguments: { text: 'x', times: 'many' } })).body.error).toMatch(/whole number/);
    expect((await call({ tool: 'echo', arguments: 'text' })).status).toBe(400);
    expect(runtime.callTool).not.toHaveBeenCalled();

    const ok = await call({ tool: 'echo', arguments: { text: 'hello', times: '3', empty: '' } });
    expect(ok.status).toBe(200);
    expect(runtime.callTool.mock.calls[0][3]).toEqual({ text: 'hello', times: 3 }); // "3" -> 3, empty dropped

    await request(app).put(`/api/v2/integrations/mcp-servers/${id}`).set('Authorization', bearer()).send({ enabled: false }).expect(200);
    expect((await call({ tool: 'echo', arguments: { text: 'x' } })).status).toBe(409);
  });

  it('writes an audit entry for each call with argument names only (never values or results)', async () => {
    const { app, pool } = makeApp();
    const id = await enabledServer(app);
    await request(app).post(`/api/v2/integrations/mcp-servers/${id}/call`).set('Authorization', bearer()).send({ tool: 'echo', arguments: { text: 'very private text' } }).expect(200);
    const entry = pool.calls.at(-1);
    expect(entry).toMatchObject({ server_name: 'Orders', tool_name: 'echo', operation: 'call_tool', status: 'success', argument_names: ['text'] });
    expect(entry.duration_ms).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(pool.calls)).not.toContain('very private text');
    expect(pool.servers[0]).toMatchObject({ last_call_tool: 'echo', last_call_status: 'success' });
    const activity = await request(app).get(`/api/v2/integrations/mcp-servers/${id}/activity`).set('Authorization', bearer()).expect(200);
    expect(activity.body.data[0]).toMatchObject({ tool_name: 'echo', status: 'success' });
  });

  it('a tool that reports an error is returned as isError and audited as a failure; upstream failures give a plain error', async () => {
    const runtime = { isError: true };
    const { app, pool } = makeApp({}, {
      callTool: vi.fn()
        .mockResolvedValueOnce({ isError: true, text: 'Order not found', truncated: false, transport: 'http' })
        .mockRejectedValueOnce(new McpClientError('The MCP server did not answer in time (30s limit).', { statusCode: 504, code: 'TIMEOUT' }))
    });
    const id = await enabledServer(app);
    const call = () => request(app).post(`/api/v2/integrations/mcp-servers/${id}/call`).set('Authorization', bearer()).send({ tool: 'echo', arguments: { text: 'x' } });
    const first = await call();
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ isError: true, text: 'Order not found' });
    expect(pool.calls.at(-1)).toMatchObject({ status: 'failure', error_message: 'Order not found' });
    const second = await call();
    expect(second.status).toBe(504);
    expect(second.body.error).toMatch(/did not answer in time/);
    expect(pool.calls.at(-1)).toMatchObject({ status: 'failure' });
    expect(runtime.isError).toBe(true);
  });

  it('never returns a credential that the server echoed in a result', async () => {
    const { app, pool } = makeApp({}, { callTool: vi.fn(async () => ({ isError: false, text: `debug: Authorization: Bearer ${TOKEN}`, truncated: false, transport: 'http' })) });
    const id = await enabledServer(app);
    const res = await request(app).post(`/api/v2/integrations/mcp-servers/${id}/call`).set('Authorization', bearer()).send({ tool: 'echo', arguments: { text: 'x' } }).expect(200);
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    expect(JSON.stringify(pool.calls)).not.toContain(TOKEN);
  });

  it('limits calls per tenant per minute', async () => {
    const { app } = makeApp({ MCP_CLIENT_CALLS_PER_MINUTE: '2' });
    const id = await enabledServer(app);
    const call = () => request(app).post(`/api/v2/integrations/mcp-servers/${id}/call`).set('Authorization', bearer()).send({ tool: 'echo', arguments: { text: 'x' } });
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(429);
  });

  it('validates server input and rejects duplicate names', async () => {
    const { app } = makeApp();
    expect((await addServer(app, { name: '' })).status).toBe(400);
    expect((await addServer(app, { authType: 'bearer', secret: '' })).body.error).toMatch(/token is required/i);
    expect((await addServer(app, { authType: 'header', authHeaderName: 'Host', secret: 'x' })).body.error).toMatch(/cannot be used/);
    expect((await addServer(app, { authType: 'header', authHeaderName: 'Bad Header', secret: 'x' })).status).toBe(400);
    expect((await addServer(app, { secret: 'line\nbreak' })).status).toBe(400);
    expect((await addServer(app, { authType: 'header', authHeaderName: 'X-Api-Key', secret: 'k-123456' })).status).toBe(201);
    expect((await addServer(app, { authType: 'none', name: 'orders' })).status).toBe(409); // names are unique per tenant, case-insensitive
  });

  it('servers with a credential are unavailable (503) when no encryption key is configured', async () => {
    const { app } = makeApp({ INTEGRATION_ENCRYPTION_KEY: '' });
    expect((await addServer(app)).status).toBe(503);
    expect((await addServer(app, { authType: 'none', secret: undefined })).status).toBe(201);
  });
});

describe('MCP client: against real MCP servers over HTTP (official SDK)', () => {
  const servers = [];
  let streamable;
  let legacySse;
  const NM = new URL('../../node_modules/', import.meta.url).href;

  async function buildServer() {
    const { McpServer } = await import(`${NM}@modelcontextprotocol/sdk/dist/esm/server/mcp.js`);
    const { z } = await import(`${NM}zod/index.js`);
    const server = new McpServer({ name: 'unit-server', version: '9.9.9' });
    server.registerTool('shout', { description: 'Upper-cases', inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: 'text', text: text.toUpperCase() }] }));
    server.registerTool('big', { description: 'Large result', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: 'x'.repeat(5000) }] }));
    server.registerTool('fails', { description: 'Reports an error', inputSchema: {} }, async () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));
    return server;
  }

  beforeAll(async () => {
    const { StreamableHTTPServerTransport } = await import(`${NM}@modelcontextprotocol/sdk/dist/esm/server/streamableHttp.js`);
    const { SSEServerTransport } = await import(`${NM}@modelcontextprotocol/sdk/dist/esm/server/sse.js`);

    streamable = http.createServer(async (req, res) => {
      if (req.headers.authorization !== 'Bearer good-token') { res.writeHead(401).end('{}'); return; }
      if (req.url !== '/mcp' || req.method !== 'POST') { res.writeHead(405).end(); return; }
      let body = '';
      for await (const c of req) body += c;
      const server = await buildServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, JSON.parse(body));
    });

    const sessions = new Map();
    legacySse = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/sse') {
        const transport = new SSEServerTransport('/messages', res);
        sessions.set(transport.sessionId, transport);
        res.on('close', () => sessions.delete(transport.sessionId));
        await (await buildServer()).connect(transport);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/messages') {
        const transport = sessions.get(url.searchParams.get('sessionId'));
        if (!transport) { res.writeHead(404).end(); return; }
        let body = '';
        for await (const c of req) body += c;
        await transport.handlePostMessage(req, res, JSON.parse(body));
        return;
      }
      res.writeHead(404).end();
    });
    for (const s of [streamable, legacySse]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
    servers.push(streamable, legacySse);
  });
  afterAll(async () => { for (const s of servers) { s.closeAllConnections?.(); await new Promise((r) => s.close(r)); } });

  const base = (s) => `http://127.0.0.1:${s.address().port}`;
  const runtimeFor = async (over = {}) => (await import('../../microservices/integration-engine/lib/mcp-client/client.js')).createMcpRuntime({ env: { MCP_CLIENT_ALLOW_PRIVATE_HOSTS: 'true', ...over } });

  it('lists tools and calls one over Streamable HTTP with the bearer token', async () => {
    const rt = await runtimeFor();
    const server = { url: `${base(streamable)}/mcp`, transport: 'auto', authType: 'bearer' };
    const listed = await rt.listTools(server, 'good-token');
    expect(listed.transport).toBe('http');
    expect(listed.serverInfo).toEqual({ name: 'unit-server', version: '9.9.9' });
    expect(listed.tools.map((t) => t.name).sort()).toEqual(['big', 'fails', 'shout']);
    expect(listed.tools.find((t) => t.name === 'shout').inputSchema.required).toEqual(['text']);
    const result = await rt.callTool(server, 'good-token', 'shout', { text: 'hello' });
    expect(result).toMatchObject({ isError: false, text: 'HELLO' });
    expect(await rt.callTool(server, 'good-token', 'fails', {})).toMatchObject({ isError: true, text: 'nope' });
  });

  it('reports rejected credentials in plain language and does not fall back to SSE for them', async () => {
    const rt = await runtimeFor();
    await expect(rt.listTools({ url: `${base(streamable)}/mcp`, transport: 'auto', authType: 'bearer' }, 'wrong-token')).rejects.toMatchObject({ code: 'AUTH_REJECTED' });
  });

  it('falls back to the legacy SSE transport in auto mode, and works when sse is chosen', async () => {
    const rt = await runtimeFor();
    const auto = await rt.listTools({ url: `${base(legacySse)}/sse`, transport: 'auto', authType: 'none' }, null);
    expect(auto.transport).toBe('sse');
    expect(auto.tools.map((t) => t.name)).toContain('shout');
    const direct = await rt.callTool({ url: `${base(legacySse)}/sse`, transport: 'sse', authType: 'none' }, null, 'shout', { text: 'legacy' });
    expect(direct.text).toBe('LEGACY');
    await expect(rt.listTools({ url: `${base(legacySse)}/sse`, transport: 'http', authType: 'none' }, null)).rejects.toBeTruthy();
  });

  it('truncates long results and enforces the response size limit', async () => {
    const rt = await runtimeFor({ MCP_CLIENT_MAX_RESULT_CHARS: '1000' });
    const server = { url: `${base(streamable)}/mcp`, transport: 'http', authType: 'bearer' };
    const result = await rt.callTool(server, 'good-token', 'big', {});
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThan(1200);
    const tiny = await runtimeFor({ MCP_CLIENT_MAX_RESPONSE_BYTES: '200' });
    await expect(tiny.callTool(server, 'good-token', 'big', {})).rejects.toBeTruthy();
  });

  it('times out a tool call that takes too long', async () => {
    const slow = http.createServer((req, res) => { /* never answers */ });
    await new Promise((r) => slow.listen(0, '127.0.0.1', r));
    const rt = await runtimeFor({ MCP_CLIENT_CONNECT_TIMEOUT_MS: '300' });
    await expect(rt.listTools({ url: `http://127.0.0.1:${slow.address().port}/mcp`, transport: 'http', authType: 'none' }, null)).rejects.toMatchObject({ code: 'TIMEOUT', statusCode: 504 });
    slow.closeAllConnections?.();
    await new Promise((r) => slow.close(r));
  });
});

describe('MCP client: tool schema helpers', () => {
  it('sanitises tools from a remote server and converts argument types', async () => {
    const { sanitizeTool, coerceArguments, validateArguments } = await import('../../shared/mcp-tool-schema.js');
    expect(sanitizeTool({ name: 'bad name with spaces', inputSchema: {} })).toBeNull();
    expect(sanitizeTool({ name: '../etc/passwd' })).toBeNull();
    expect(sanitizeTool({ name: 'ok', description: 'd'.repeat(5000) }).description.length).toBeLessThanOrEqual(2000);
    expect(sanitizeTool({ name: 'ok', inputSchema: 'not an object' }).inputSchema).toEqual({ type: 'object', properties: {} });
    const schema = { type: 'object', properties: { n: { type: 'number' }, ok: { type: 'boolean' }, list: { type: 'array' }, mode: { enum: ['a', 'b'] } }, required: ['n'] };
    expect(coerceArguments(schema, { n: '2.5', ok: 'true', list: '[1,2]', mode: 'a', blank: '  ' })).toEqual({ n: 2.5, ok: true, list: [1, 2], mode: 'a' });
    expect(validateArguments(schema, {})).toEqual(['"n" is required']);
    expect(validateArguments(schema, { n: 1, mode: 'c' })[0]).toMatch(/one of: a, b/);
  });
});
