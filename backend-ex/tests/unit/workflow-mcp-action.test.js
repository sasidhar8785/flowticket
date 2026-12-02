import { describe, it, expect, vi } from 'vitest';
import { createActionRunner, ACTION_ALIASES, UNSUPPORTED_ACTIONS } from '../../microservices/workflow-service/workflowActions.js';
import { readArguments } from '../../microservices/workflow-service/workflowActionsMcp.js';
import { createServicesGateway, ServiceCallError } from '../../microservices/workflow-service/workflowServices.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-jwt-secret-that-is-long-enough-1234567890';

const T1 = '10000000-0000-0000-0000-000000000001';
const OWNER = '20000000-0000-0000-0000-000000000009';
const SERVER = '30000000-0000-0000-0000-00000000000a';

const ECHO_SCHEMA = { type: 'object', properties: { order_id: { type: 'string' }, include_items: { type: 'boolean' }, limit: { type: 'integer', minimum: 1 } }, required: ['order_id'] };

function setup(over = {}) {
  const state = { comments: [], activities: [], sql: [] };
  const run = async (sqlRaw, p = []) => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    state.sql.push(sql);
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
    if (/^INSERT INTO comments/.test(sql)) { state.comments.push({ ticket: p[0], tenant: p[1], user: p[2], content: p[3], internal: p[4] }); return { rows: [{ id: 'c1', created_at: new Date() }], rowCount: 1 }; }
    if (/^INSERT INTO ticket_activities/.test(sql)) { state.activities.push({ action: p[3] }); return { rows: [], rowCount: 1 }; }
    throw new Error(`unscripted SQL: ${sql}`);
  };
  const services = {
    mcpListTools: vi.fn().mockResolvedValue([{ serverId: SERVER, serverName: 'Orders', tools: [{ name: 'lookup_order', inputSchema: ECHO_SCHEMA }, { name: 'ping', inputSchema: { type: 'object', properties: {} } }] }]),
    mcpCallTool: vi.fn().mockResolvedValue({ server: 'Orders', tool: 'lookup_order', isError: false, text: 'Order A-1001: shipped', durationMs: 12, truncated: false }),
    ...over
  };
  const actionRunner = createActionRunner({ db: { query: run, connect: async () => ({ query: run, release() {} }) }, services, notifier: {}, durable: true });
  const ticket = { id: 'TKT-1', title: 'Where is order A-1001?', description: 'Please check', status: 'open', priority: 'medium', requester_email: 'c@x.co' };
  const ctx = (extra = {}) => ({ tenantId: T1, actorUserId: OWNER, workflowId: 'wf-1', executionId: 'ex-1', nodeId: 'n1', ticket: { ...ticket }, vars: {}, ...extra });
  return { state, services, actionRunner, ctx, run: (cfg, c) => actionRunner.run('mcp_call_tool', cfg, c) };
}

describe('mcp_call_tool is registered', () => {
  it('is a known action with an executor (not parked as unsupported)', () => {
    const s = setup();
    expect(ACTION_ALIASES.mcp_call_tool).toBe('mcp_call_tool');
    expect(UNSUPPORTED_ACTIONS.mcp_call_tool).toBeUndefined();
    expect(typeof s.actionRunner.executors.mcp_call_tool).toBe('function');
  });
});

describe('mcp_call_tool', () => {
  it('fills ticket placeholders into the arguments and calls the tool with the tenant and workflow context', async () => {
    const s = setup();
    const c = s.ctx();
    const out = await s.run({ serverId: SERVER, toolName: 'lookup_order', arguments: { order_id: 'A-{{ticket.id}}', note: '{{ticket.title}}' } }, c);
    expect(s.services.mcpCallTool).toHaveBeenCalledWith({
      tenantId: T1, actorUserId: OWNER, serverId: SERVER, tool: 'lookup_order',
      args: { order_id: 'A-TKT-1', note: 'Where is order A-1001?' }, ticketId: 'TKT-1', workflowId: 'wf-1'
    });
    expect(out.success).toBe(true);
    expect(out.data).toMatchObject({ server: 'Orders', tool: 'lookup_order', savedToNote: false, variable: null });
    expect(s.state.comments).toHaveLength(0);
  });

  it('saves the result as an internal note on the ticket when asked', async () => {
    const s = setup();
    const out = await s.run({ serverId: SERVER, toolName: 'lookup_order', arguments: { order_id: 'A-1001' }, saveToNote: true }, s.ctx());
    expect(s.state.comments).toHaveLength(1);
    expect(s.state.comments[0]).toMatchObject({ ticket: 'TKT-1', tenant: T1, user: OWNER, internal: true });
    expect(s.state.comments[0].content).toContain('Order A-1001: shipped');
    expect(s.state.comments[0].content).toContain('lookup_order');
    expect(out.message).toMatch(/internal note/);
  });

  it('saves the result into a workflow variable that later steps can read', async () => {
    const s = setup();
    const c = s.ctx();
    await s.run({ serverId: SERVER, toolName: 'lookup_order', arguments: { order_id: 'A-1001' }, targetVariable: 'order_info' }, c);
    expect(c.vars.order_info).toMatchObject({ text: 'Order A-1001: shipped', server: 'Orders', tool: 'lookup_order' });
    expect(s.state.comments).toHaveLength(0);
  });

  it('fails the node when the tool reports an error, and when the service refuses the call', async () => {
    const s = setup({ mcpCallTool: vi.fn().mockResolvedValue({ server: 'Orders', isError: true, text: 'Order Z-1 not found' }) });
    await expect(s.run({ serverId: SERVER, toolName: 'lookup_order', arguments: { order_id: 'Z-1' }, saveToNote: true }, s.ctx())).rejects.toMatchObject({ code: 'TOOL_ERROR', message: expect.stringContaining('Order Z-1 not found') });
    expect(s.state.comments).toHaveLength(0);

    const denied = setup({ mcpCallTool: vi.fn().mockRejectedValue(new ServiceCallError('The tool "lookup_order" is not enabled.', { status: 403 })) });
    await expect(denied.run({ serverId: SERVER, toolName: 'lookup_order', arguments: { order_id: 'x' } }, denied.ctx())).rejects.toMatchObject({ name: 'ActionError', message: expect.stringContaining('not enabled') });
  });

  it('rejects an invalid configuration before calling anything', async () => {
    const s = setup();
    await expect(s.run({ toolName: 'x' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG', message: expect.stringMatching(/No MCP server/) });
    await expect(s.run({ serverId: 'not-a-uuid', toolName: 'x' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.run({ serverId: SERVER }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG', message: expect.stringMatching(/No MCP tool/) });
    await expect(s.run({ serverId: SERVER, toolName: 'x', targetVariable: 'bad name!' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.run({ serverId: SERVER, toolName: 'x', arguments: 'not json' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.run({ serverId: SERVER, toolName: 'x', arguments: [1] }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    expect(s.services.mcpCallTool).not.toHaveBeenCalled();
  });

  it('a note needs a ticket: a workflow started without one fails clearly', async () => {
    const s = setup();
    await expect(s.run({ serverId: SERVER, toolName: 'lookup_order', arguments: { order_id: 'A' }, saveToNote: true }, s.ctx({ ticket: null }))).rejects.toMatchObject({ code: 'NO_TICKET' });
  });

  it('a test run never calls the tool; it checks the server, the tool and the arguments', async () => {
    const s = setup();
    const ok = await s.run({ serverId: SERVER, toolName: 'lookup_order', arguments: { order_id: 'A-{{ticket.id}}' }, saveToNote: true }, s.ctx({ dryRun: true }));
    expect(ok.data).toMatchObject({ dryRun: true, tool: 'lookup_order', server: 'Orders', argumentNames: ['order_id'] });
    expect(ok.message).toMatch(/not called in test runs/);
    expect(s.services.mcpCallTool).not.toHaveBeenCalled();
    expect(s.state.comments).toHaveLength(0);

    await expect(s.run({ serverId: SERVER, toolName: 'lookup_order', arguments: {} }, s.ctx({ dryRun: true }))).rejects.toMatchObject({ message: expect.stringMatching(/"order_id" is required/) });
    await expect(s.run({ serverId: SERVER, toolName: 'delete_all', arguments: {} }, s.ctx({ dryRun: true }))).rejects.toMatchObject({ code: 'MCP_TOOL_UNAVAILABLE' });
    await expect(s.run({ serverId: '30000000-0000-0000-0000-0000000000ff', toolName: 'x', arguments: {} }, s.ctx({ dryRun: true }))).rejects.toMatchObject({ code: 'MCP_SERVER_UNAVAILABLE' });
  });

  it('needs a tenant', async () => {
    const s = setup();
    await expect(s.run({ serverId: SERVER, toolName: 'ping' }, s.ctx({ tenantId: null }))).rejects.toMatchObject({ code: 'NO_TENANT' });
  });

  it('readArguments accepts an object or a JSON object text', () => {
    expect(readArguments(undefined)).toEqual({});
    expect(readArguments('{"a":1}')).toEqual({ a: 1 });
    expect(() => readArguments('[1]')).toThrow();
  });
});

describe('services gateway: MCP calls go to integration-engine with the service key and tenant', () => {
  it('lists tools and calls a tool, never putting the tenant in the body', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ success: true, data: url.endsWith('/tools') ? [{ serverId: SERVER, tools: [] }] : { text: 'ok', isError: false } }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const gw = createServicesGateway({ env: { SERVICE_KEY: 'k'.repeat(40) }, fetchImpl, urlOf: () => 'http://integration.test' });
    await gw.mcpListTools({ tenantId: T1 });
    const result = await gw.mcpCallTool({ tenantId: T1, actorUserId: OWNER, serverId: SERVER, tool: 'lookup_order', args: { order_id: 'A' }, ticketId: 'TKT-1', workflowId: 'wf-1' });
    expect(result).toMatchObject({ text: 'ok' });
    expect(calls[0].url).toBe('http://integration.test/api/v2/integrations/mcp-servers/tools');
    expect(calls[1].url).toBe(`http://integration.test/api/v2/integrations/mcp-servers/${SERVER}/call`);
    for (const c of calls) {
      expect(c.init.headers['X-Service-Key']).toBe('k'.repeat(40));
      expect(c.init.headers['X-Tenant-Id']).toBe(T1);
    }
    expect(JSON.parse(calls[1].init.body)).toEqual({ tool: 'lookup_order', arguments: { order_id: 'A' }, ticketId: 'TKT-1', workflowId: 'wf-1' });
  });

  it('turns an error answer into a ServiceCallError with the service message', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'The tool "x" is not enabled.' }), { status: 403, headers: { 'content-type': 'application/json' } }));
    const gw = createServicesGateway({ env: { SERVICE_KEY: 'k'.repeat(40) }, fetchImpl, urlOf: () => 'http://integration.test' });
    await expect(gw.mcpCallTool({ tenantId: T1, serverId: SERVER, tool: 'x', args: {} })).rejects.toMatchObject({ name: 'ServiceCallError', message: 'The tool "x" is not enabled.' });
  });
});
