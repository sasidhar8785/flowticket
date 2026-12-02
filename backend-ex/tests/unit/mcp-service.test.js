import { describe, it, expect, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { principalFromClaims, hasScope, canUse } from '../../microservices/mcp-service/lib/principal.js';
import { createMcpAuth } from '../../microservices/mcp-service/lib/auth.js';
import { createBackend, explainFailure, ToolError } from '../../microservices/mcp-service/lib/backend.js';
import { TOOLS, toolsFor, resolveAssignee } from '../../microservices/mcp-service/lib/tools.js';
import { createMcpServer, instructionsFor } from '../../microservices/mcp-service/lib/mcp-server.js';
import { createApiKeyMiddleware, generateApiKey, hashApiKey, keyPrefix, MCP_SCOPES } from '../../shared/api-key-auth.js';

// MCP server: who may call which tool (scopes AND role), that a call is made with the caller's own tenant and token, and that
// API keys become the right principal at the gateway. The services behind the calls are the authority for data access
// (customers see their own tickets, internal notes are staff-only): those rules have their own tests; here we prove the MCP
// layer never widens them.

const SECRET = 'unit-test-secret-unit-test-secret-0123456789';
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const STAFF = 'aaaaaaaa-0000-4000-8000-000000000001';
const CUSTOMER = 'cccccccc-0000-4000-8000-000000000002';

const keyClaims = (over = {}) => ({ userId: STAFF, tenantId: T1, role: 'agent', authType: 'api_key', apiKeyId: 'k1', apiKeyName: 'assistant', scopes: ['tickets:read'], ...over });
const principal = (over = {}) => principalFromClaims(keyClaims(over), 'tok');
const names = (p) => toolsFor(p).map((t) => t.name).sort();

describe('principal and tool availability', () => {
  it('a key holds exactly its scopes (tickets:write implies tickets:read, nothing else)', () => {
    const p = principal({ scopes: ['tickets:write'] });
    expect(hasScope(p, 'tickets:read')).toBe(true);
    expect(hasScope(p, 'tickets:write')).toBe(true);
    expect(hasScope(p, 'kb:read')).toBe(false);
    expect(hasScope(p, 'workflows:run')).toBe(false);
  });

  it('a key token without scopes can do nothing; a user token holds every scope', () => {
    expect(names(principal({ scopes: undefined }))).toEqual([]);
    const user = principalFromClaims({ userId: STAFF, tenantId: T1, role: 'agent' }, 't');
    expect(user.scopes).toBeNull();
    expect(names(user)).toEqual(TOOLS.map((t) => t.name).sort());
  });

  it('a key without tickets:write is not offered create_ticket, update_ticket or add_comment', () => {
    const list = names(principal({ scopes: ['tickets:read', 'kb:read'] }));
    expect(list).toEqual(['get_article', 'get_ticket', 'search_knowledge_base', 'search_tickets']);
  });

  it('every tool needs its scope: write tools need tickets:write, workflows need workflows:run, metrics and people have their own', () => {
    const only = (scope) => names(principal({ scopes: [scope] }));
    expect(only('tickets:write')).toEqual(['add_comment', 'create_ticket', 'get_ticket', 'search_tickets', 'update_ticket']);
    expect(only('workflows:run')).toEqual(['list_workflows', 'run_workflow']);
    expect(only('metrics:read')).toEqual(['get_metrics']);
    expect(only('users:read')).toEqual(['find_users']);
    expect(only('kb:read')).toEqual(['get_article', 'search_knowledge_base']);
  });

  it('role limits tools on top of scopes: a customer key never gets staff tools, even with every scope', () => {
    const all = ['tickets:read', 'tickets:write', 'kb:read', 'workflows:run', 'metrics:read', 'users:read'];
    const customer = names(principal({ role: 'viewer', userId: CUSTOMER, scopes: all }));
    expect(customer).toEqual(['add_comment', 'create_ticket', 'get_article', 'get_ticket', 'search_knowledge_base', 'search_tickets']);
    for (const staffOnly of ['update_ticket', 'list_workflows', 'run_workflow', 'get_metrics', 'find_users']) expect(customer).not.toContain(staffOnly);
    expect(names(principal({ role: 'agent', scopes: all }))).toHaveLength(TOOLS.length);
  });

  it('canUse combines scope and level', () => {
    expect(canUse(principal({ role: 'viewer', scopes: ['metrics:read'] }), { scope: 'metrics:read', level: 'staff' })).toBe(false);
    expect(canUse(principal({ role: 'agent', scopes: ['metrics:read'] }), { scope: 'metrics:read', level: 'staff' })).toBe(true);
  });

  it('the server instructions tell a customer connection what it can see', () => {
    expect(instructionsFor(principal({ role: 'viewer', scopes: ['tickets:read'] }))).toMatch(/customer connection/);
    expect(instructionsFor(principal({ scopes: ['tickets:read'] }))).toMatch(/search_tickets, get_ticket/);
  });
});

describe('authentication of /mcp requests', () => {
  const run = async (auth, headers) => {
    const res = { code: 200, body: null, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    const next = vi.fn();
    const req = { headers };
    await auth(req, res, next);
    return { res, next, req };
  };
  const sign = (claims, opts = {}) => jwt.sign(claims, SECRET, { algorithm: 'HS256', expiresIn: '2m', ...opts });
  const verify = (token) => jwt.verify(token, SECRET, { algorithms: ['HS256'] });

  it('refuses a request without credentials and says where to get a key', async () => {
    const { res, next } = await run(createMcpAuth({ verify }), {});
    expect(res.code).toBe(401);
    expect(res.headers['WWW-Authenticate']).toMatch(/Bearer/);
    expect(res.body.error.message).toMatch(/API key/);
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses a raw ft_ key that reaches the service directly (only the gateway validates keys)', async () => {
    const { res } = await run(createMcpAuth({ verify }), { authorization: `Bearer ${generateApiKey()}` });
    expect(res.code).toBe(401);
    expect(res.body.error.message).toMatch(/gateway/);
  });

  it('refuses tokens with a bad signature, expired tokens and revoked tokens', async () => {
    const auth = createMcpAuth({ verify, isRevoked: async (c) => c.jti === 'revoked' });
    expect((await run(auth, { authorization: `Bearer ${jwt.sign(keyClaims(), 'another-secret-another-secret-0000000', { expiresIn: '2m' })}` })).res.code).toBe(401);
    expect((await run(auth, { authorization: `Bearer ${sign(keyClaims(), { expiresIn: '-10s' })}` })).res.body.error.message).toMatch(/expired/i);
    expect((await run(auth, { authorization: `Bearer ${sign(keyClaims({ jti: 'revoked' }))}` })).res.body.error.message).toMatch(/revoked/);
  });

  it('refuses a token without a tenant or user', async () => {
    const auth = createMcpAuth({ verify });
    expect((await run(auth, { authorization: `Bearer ${sign({ role: 'agent', userId: STAFF })}` })).res.code).toBe(401);
    expect((await run(auth, { authorization: `Bearer ${sign({ role: 'agent', tenantId: T1 })}` })).res.code).toBe(401);
  });

  it('builds the principal from the VERIFIED token; the x-tenant-id header is ignored', async () => {
    const { req, next } = await run(createMcpAuth({ verify }), { authorization: `Bearer ${sign(keyClaims({ scopes: ['kb:read'] }))}`, 'x-tenant-id': T2 });
    expect(next).toHaveBeenCalled();
    expect(req.principal).toMatchObject({ tenantId: T1, userId: STAFF, role: 'agent', authType: 'api_key', scopes: ['kb:read'] });
  });
});

describe('backend calls', () => {
  const okFetch = (body = { success: true, data: {} }) => vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(body) }));
  const urlOf = (f, i = 0) => String(f.mock.calls[i][0]);

  it("forwards the caller's own token and tenant, never anything else", async () => {
    const fetchImpl = okFetch();
    const backend = createBackend(principal({ tenantId: T1 }), { fetchImpl, resolveUrl: (s) => `http://svc-${s}` });
    await backend.get('ticket', '/tickets', { query: { limit: 5, tenant_id: T2 } });
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(init.headers['x-tenant-id']).toBe(T1);
    expect(urlOf(fetchImpl)).toMatch(/^http:\/\/svc-ticket\/tickets\?/);
  });

  it('sanitises tool arguments like gateway input (no raw HTML reaches a ticket) and trims', async () => {
    const fetchImpl = okFetch();
    const backend = createBackend(principal(), { fetchImpl, resolveUrl: () => 'http://x' });
    await backend.post('ticket', '/tickets', { body: { title: '  <script>alert(1)</script>Printer  ', description: 'ok' } });
    const sent = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(sent.title).not.toMatch(/<script>/);
    expect(sent.title).toMatch(/Printer$/);
  });

  it('turns failures into sentences an assistant can act on', async () => {
    const fail = (status, body) => createBackend(principal(), { fetchImpl: async () => ({ ok: false, status, text: async () => JSON.stringify(body) }), resolveUrl: () => 'http://x' });
    await expect(fail(403, { error: 'Only support staff can add internal notes' }).post('ticket', '/t', { what: 'commenting on TICK-1' })).rejects.toThrow(/not allowed.*internal notes/);
    await expect(fail(404, { error: 'Ticket not found' }).get('ticket', '/t', { what: 'reading ticket TICK-9' })).rejects.toThrow(/Not found/);
    await expect(fail(401, {}).get('ticket', '/t')).rejects.toThrow(/credentials/);
    const unreachable = createBackend(principal(), { fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, resolveUrl: () => 'http://x' });
    await expect(unreachable.get('ticket', '/t', { what: 'x' })).rejects.toBeInstanceOf(ToolError);
    expect(explainFailure(429, null, 'x')).toMatch(/rate limiting/);
  });
});

describe('tool behaviour', () => {
  const ctxFor = (p, get = async () => ({ success: true, data: {} })) => {
    const calls = [];
    const record = (method) => async (service, path, opts) => { calls.push({ method, service, path, ...opts }); return get(method, service, path, opts); };
    return { calls, ctx: { principal: p, backend: { get: record('GET'), post: record('POST'), put: record('PUT') }, log: console } };
  };
  const tool = (name) => TOOLS.find((t) => t.name === name);
  const staff = (scopes = ['tickets:read', 'tickets:write', 'users:read']) => principal({ role: 'agent', scopes });

  it('search_tickets maps filters to the ticket API and resolves "me" to the caller', async () => {
    const { ctx, calls } = ctxFor(staff(), async () => ({ data: { tickets: [{ id: 'TICK-1', title: 'A', status: 'open', priority: 'high', category: 'General' }], pagination: { total: 1, page: 1, limit: 10 } } }));
    const text = await tool('search_tickets').handler({ query: 'printer', status: 'open', priority: 'high', assignee: 'me', limit: 10, page: 1 }, ctx);
    expect(calls[0]).toMatchObject({ service: 'ticket', path: '/tickets', query: { search: 'printer', status: 'open', priority: 'high', assignee_id: STAFF } });
    expect(text).toMatch(/1 ticket found/);
    expect(text).toMatch(/TICK-1 \| open \| high/);
  });

  it('assignee by e-mail is only resolved for staff with users:read', async () => {
    const people = async () => ({ data: { users: [{ id: CUSTOMER, name: 'Sam', email: 'sam@example.test' }] } });
    expect(await resolveAssignee('sam@example.test', ctxFor(staff(), people).ctx)).toBe(CUSTOMER);
    await expect(resolveAssignee('sam@example.test', ctxFor(staff(['tickets:write']), people).ctx)).rejects.toThrow(/users:read/);
    await expect(resolveAssignee('sam@example.test', ctxFor(principal({ role: 'viewer', scopes: ['users:read'] }), people).ctx)).rejects.toThrow(/staff/);
    await expect(resolveAssignee('nobody', ctxFor(staff(), async () => ({ data: { users: [] } })).ctx)).rejects.toThrow(/No active person/);
    expect(await resolveAssignee(CUSTOMER, ctxFor(staff(['tickets:write'])).ctx)).toBe(CUSTOMER);
  });

  it('update_ticket needs at least one change and can clear the assignee', async () => {
    const { ctx, calls } = ctxFor(staff(), async () => ({ data: { id: 'TICK-1', status: 'resolved', priority: 'low' } }));
    await expect(tool('update_ticket').handler({ ticket_id: 'TICK-1' }, ctx)).rejects.toThrow(/Nothing to change/);
    await tool('update_ticket').handler({ ticket_id: 'TICK-1', status: 'resolved', assignee: 'unassigned' }, ctx);
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/tickets/TICK-1', body: { status: 'resolved', assignee_id: null } });
  });

  it('add_comment sends the internal flag to the service, which decides whether this role may', async () => {
    const { ctx, calls } = ctxFor(staff(), async () => ({ data: { id: 5, is_internal: true } }));
    const text = await tool('add_comment').handler({ ticket_id: 'TICK-1', comment: 'hi', internal: true }, ctx);
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/tickets/TICK-1/comments', body: { content: 'hi', is_internal: true } });
    expect(text).toMatch(/internal note/);
  });

  it('get_ticket shows internal notes as such and survives a failing comment list', async () => {
    const { ctx } = ctxFor(staff(), async (_m, _s, path) => (path.endsWith('/comments')
      ? { data: [{ id: 1, author: 'Ann', author_role: 'agent', content: 'secret', is_internal: true, created_at: new Date().toISOString() }] }
      : { data: { id: 'TICK-1', title: 'T', status: 'open', priority: 'low', description: 'd' } }));
    expect(await tool('get_ticket').handler({ ticket_id: 'TICK-1', comment_limit: 10 }, ctx)).toMatch(/\[internal note\]: secret/);
    const broken = ctxFor(staff(), async (_m, _s, path) => { if (path.endsWith('/comments')) throw new ToolError('boom'); return { data: { id: 'TICK-1', title: 'T', status: 'open', description: 'd' } }; });
    expect(await tool('get_ticket').handler({ ticket_id: 'TICK-1', comment_limit: 10 }, broken.ctx)).toMatch(/Comments could not be loaded/);
  });

  it('run_workflow posts payload and ticket to the trigger route', async () => {
    const { ctx, calls } = ctxFor(staff(['workflows:run']), async () => ({ success: true, executionId: 'e1', status: 'completed' }));
    const wf = '30000000-0000-4000-8000-000000000001';
    const text = await tool('run_workflow').handler({ workflow_id: wf, payload: { a: 1 }, ticket_id: 'TICK-1' }, ctx);
    expect(calls[0]).toMatchObject({ service: 'workflow', path: `/workflows/${wf}/trigger`, body: { payload: { a: 1 }, ticketId: 'TICK-1' } });
    expect(text).toMatch(/e1.*completed/);
  });

  it('get_article returns plain text, not HTML', async () => {
    const { ctx } = ctxFor(principal({ scopes: ['kb:read'] }), async () => ({ data: { title: 'Reset', content: '<h2>Steps</h2><ol><li>Open <b>settings</b></li></ol>', status: 'published' } }));
    const text = await tool('get_article').handler({ article_id: '30000000-0000-4000-8000-000000000001' }, ctx);
    expect(text).toMatch(/Steps/);
    expect(text).toMatch(/- Open settings/);
    expect(text).not.toMatch(/<\/?\w+>/);
  });
});

describe('over the MCP protocol (SDK client against the real server object)', () => {
  const connect = async (p, fetchImpl) => {
    const server = createMcpServer(p, { backend: createBackend(p, { fetchImpl, resolveUrl: (s) => `http://svc-${s}` }), log: { log() {}, error() {} } });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(clientSide);
    return client;
  };
  const json = (body, status = 200) => vi.fn(async () => ({ ok: status < 400, status, text: async () => JSON.stringify(body) }));

  it('lists only what the key may use, with descriptions and schemas', async () => {
    const client = await connect(principal({ scopes: ['tickets:read', 'kb:read'] }), json({}));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['get_article', 'get_ticket', 'search_knowledge_base', 'search_tickets']);
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(30);
      expect(t.inputSchema.type).toBe('object');
      expect(t.annotations.readOnlyHint).toBe(true);
    }
  });

  it('refuses a tool the key may not use, and never calls a service for it', async () => {
    const fetchImpl = json({ data: {} });
    const client = await connect(principal({ scopes: ['tickets:read'] }), fetchImpl);
    const result = await client.callTool({ name: 'create_ticket', arguments: { title: 'x y z', description: 'abc' } });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("every service call carries the caller's tenant, not one named in the arguments", async () => {
    const fetchImpl = json({ data: { tickets: [], pagination: { total: 0 } } });
    const client = await connect(principal({ tenantId: T1, scopes: ['tickets:read'] }), fetchImpl);
    await client.callTool({ name: 'search_tickets', arguments: { query: 'x', tenant_id: T2, tenantId: T2 } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(init.headers['x-tenant-id']).toBe(T1);
    expect(String(url)).not.toContain(T2);
  });

  it("a customer's refused action comes back as an error result the assistant can read", async () => {
    const client = await connect(principal({ role: 'viewer', userId: CUSTOMER, scopes: ['tickets:read', 'tickets:write'] }), json({ error: 'Only support staff can add internal notes' }, 403));
    const result = await client.callTool({ name: 'add_comment', arguments: { ticket_id: 'TICK-1', comment: 'x', internal: true } });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/internal notes/);
  });

  it('exposes staff prompts only to staff, and ticket/article resources by scope', async () => {
    const staffClient = await connect(principal({ scopes: ['tickets:read', 'kb:read'] }), json({}));
    expect((await staffClient.listPrompts()).prompts.map((p) => p.name).sort()).toEqual(['draft_reply', 'triage_ticket']);
    expect((await staffClient.listResourceTemplates()).resourceTemplates.map((r) => r.uriTemplate).sort()).toEqual(['flowticket://kb/{article_id}', 'flowticket://tickets/{ticket_id}']);
    const customerClient = await connect(principal({ role: 'viewer', scopes: ['tickets:read'] }), json({}));
    expect(customerClient.getServerCapabilities().prompts).toBeUndefined();
    expect((await customerClient.listResourceTemplates()).resourceTemplates.map((r) => r.uriTemplate)).toEqual(['flowticket://tickets/{ticket_id}']);
  });
});

describe('gateway: API key to MCP principal', () => {
  const key = generateApiKey();
  const row = (over = {}) => ({ id: 'k1', tenant_id: T1, name: 'assistant', scopes: ['kb:read'], ip_whitelist: [], created_by: STAFF, acts_as_user_id: null, key_prefix: keyPrefix(key), ...over });
  const make = (keyRows, actorRows, surface = 'mcp') => {
    const pool = { query: vi.fn(async (sql) => (/FROM api_keys/.test(sql) ? { rows: keyRows } : /FROM users/.test(sql) ? { rows: actorRows } : { rows: [] })) };
    return { pool, middleware: createApiKeyMiddleware({ pool, jwt, secret: SECRET, surface, log: { error() {} } }) };
  };
  const run = async (middleware, req) => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    const next = vi.fn();
    await middleware(req, res, next);
    return { res, next };
  };
  const request = (over = {}) => ({ method: 'POST', originalUrl: '/mcp', headers: { authorization: `Bearer ${key}` }, ip: '203.0.113.9', ...over });
  const decode = (req) => jwt.verify(req.headers.authorization.replace('Bearer ', ''), SECRET, { algorithms: ['HS256'] });
  const actor = (role, over = {}) => ({ id: STAFF, name: 'Sam', email: 'sam@example.test', role, ...over });

  it('the mcp surface accepts a key with only MCP-only scopes and passes its scopes on', async () => {
    const { middleware } = make([row({ scopes: ['kb:read', 'metrics:read'] })], [actor('agent')]);
    const req = request();
    const { next } = await run(middleware, req);
    expect(next).toHaveBeenCalled();
    expect(decode(req)).toMatchObject({ tenantId: T1, role: 'agent', authType: 'api_key', scopes: ['kb:read', 'metrics:read'], apiKeyName: 'assistant' });
    expect(req.headers['x-tenant-id']).toBe(T1);
  });

  it('the same key cannot be used on the REST surface for what its scopes do not cover', async () => {
    const { middleware } = make([row({ scopes: ['kb:read'] })], [actor('agent')], 'api');
    expect((await run(middleware, request({ method: 'GET', originalUrl: '/api/kb/articles' }))).res.statusCode).toBe(403);
    expect((await run(middleware, request({ method: 'GET', originalUrl: '/api/tickets' }))).res.statusCode).toBe(403);
  });

  it('refuses a key that has no scope the MCP server knows', async () => {
    const { middleware } = make([row({ scopes: ['something:else'] })], [actor('agent')]);
    expect((await run(middleware, request())).res.statusCode).toBe(403);
  });

  it('uses the member\'s role: a customer stays a customer, every staff role is capped at agent, never an admin', async () => {
    for (const [stored, expected] of [['viewer', 'viewer'], ['customer', 'viewer'], ['agent', 'agent'], ['tenant_admin', 'agent'], ['global_admin', 'agent']]) {
      const { middleware } = make([row()], [actor(stored)]);
      const req = request();
      await run(middleware, req);
      expect(decode(req).role, stored).toBe(expected);
    }
  });

  it('a key made for a member acts as that member (their id and e-mail), not as the admin who created it', async () => {
    const { pool, middleware } = make([row({ acts_as_user_id: CUSTOMER })], [actor('viewer', { id: CUSTOMER, email: 'olivia@example.test', name: 'Olivia' })]);
    const req = request();
    await run(middleware, req);
    expect(decode(req)).toMatchObject({ userId: CUSTOMER, role: 'viewer', email: 'olivia@example.test' });
    expect(pool.query.mock.calls.find(([sql]) => /FROM users/.test(sql))[1][0]).toBe(CUSTOMER);
  });

  it('acts_as also applies on the REST surface, so a customer key cannot become an agent through /api/tickets', async () => {
    const { middleware } = make([row({ scopes: ['tickets:read'], acts_as_user_id: CUSTOMER })], [actor('viewer', { id: CUSTOMER })], 'api');
    const req = request({ method: 'GET', originalUrl: '/api/tickets' });
    await run(middleware, req);
    expect(decode(req)).toMatchObject({ userId: CUSTOMER, role: 'viewer' });
  });

  it('stops working when the member is deactivated or leaves the organization', async () => {
    const { res, next } = await run(make([row()], []).middleware, request());
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('API_KEY_OWNER_INACTIVE');
    expect(next).not.toHaveBeenCalled();
  });

  it('looks the member up inside the key\'s own tenant only', async () => {
    const { pool, middleware } = make([row()], [actor('agent')]);
    await run(middleware, request());
    const [sql, params] = pool.query.mock.calls.find(([s]) => /FROM users/.test(s));
    expect(sql).toMatch(/tm\.tenant_id = \$2/);
    expect(params[1]).toBe(T1);
  });

  it('MCP_SCOPES lists the REST scopes and the MCP-only ones', () => {
    expect(MCP_SCOPES).toEqual(expect.arrayContaining(['tickets:read', 'tickets:write', 'workflows:run', 'kb:read', 'users:read', 'metrics:read']));
  });

  it('hashes the key it looks up (never the plaintext)', async () => {
    const { pool, middleware } = make([row()], [actor('agent')]);
    await run(middleware, request());
    expect(pool.query.mock.calls[0][1]).toEqual([hashApiKey(key)]);
  });
});
