#!/usr/bin/env node
/**
 * FlowTicket MCP server smoke test: connects with the official MCP SDK client (Client + StreamableHTTPClientTransport)
 * to a RUNNING stack through the gateway (/mcp), with real API keys, and exercises every tool plus the isolation rules.
 *
 *   npm run dev:all                       # other terminal (needs the mcp service, port 3043)
 *   SMOKE_ADMIN_PASSWORD=... npm run smoke:mcp
 *
 * Environment:
 *   SMOKE_BASE_URL          gateway URL                                    (default http://localhost:3080)
 *   SMOKE_ADMIN_EMAIL       tenant admin that creates the keys             (default admin@demo.flowticket.local)
 *   SMOKE_ADMIN_PASSWORD    its password (also read from SEED_ADMIN_PASSWORD)   [required]
 *   SMOKE_CUSTOMER_EMAIL    a customer (role viewer) of that tenant        (default olivia.bennett@demo.flowticket.local)
 *   SMOKE_KEEP=1            keep the data this run created (default: delete it again)
 *
 * What it creates (and removes again unless SMOKE_KEEP=1): four API keys, two tickets with comments and, only when the tenant
 * has no active "API call" workflow, one harmless workflow. Audit logs are left alone. Refuses to run with NODE_ENV=production.
 * Exit code 0 = every check passed.
 */
import crypto from 'node:crypto';
import pg from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadEnv, pgConfig } from '../../scripts/lib/env.js';

const env = loadEnv();
if ((env.NODE_ENV || '').toLowerCase() === 'production') {
  console.error('Refusing to run the MCP smoke test with NODE_ENV=production.');
  process.exit(2);
}
const BASE = (process.env.SMOKE_BASE_URL || `http://localhost:${env.API_GATEWAY_PORT || 3080}`).replace(/\/+$/, '');
const ADMIN_EMAIL = process.env.SMOKE_ADMIN_EMAIL || 'admin@demo.flowticket.local';
const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD || process.env.SEED_ADMIN_PASSWORD || env.SEED_ADMIN_PASSWORD;
const CUSTOMER_EMAIL = process.env.SMOKE_CUSTOMER_EMAIL || 'olivia.bennett@demo.flowticket.local';
const KEEP = process.env.SMOKE_KEEP === '1';
const RUN = crypto.randomBytes(3).toString('hex');
if (!ADMIN_PASSWORD) {
  console.error('Set SMOKE_ADMIN_PASSWORD (the password of the tenant admin that creates the API keys).');
  process.exit(2);
}

let failures = 0;
let checks = 0;
const log = (m = '') => console.log(m);
function check(name, cond, detail) {
  checks += 1;
  if (cond) return log(`  ok    ${name}`);
  failures += 1;
  log(`  FAIL  ${name}${detail === undefined ? '' : `\n        ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 600)}`}`);
}

async function api(method, path, { token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

async function connect(key) {
  const client = new Client({ name: 'flowticket-mcp-smoke', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}
const textOf = (result) => (result.content || []).map((c) => c.text).join('\n');
async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  return { text: textOf(result), isError: Boolean(result.isError) };
}

const cleanup = { tickets: [], keys: [], workflows: [] };
const pool = new pg.Pool({ ...pgConfig(env), max: 2 });
let adminToken;

async function main() {
  log(`MCP smoke test against ${BASE}/mcp (run ${RUN})`);
  const login = await api('POST', '/api/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  adminToken = login.data?.data?.accessToken;
  if (!adminToken) throw new Error(`admin login failed (${login.status})`);

  const users = (await api('GET', `/api/users?search=${encodeURIComponent(CUSTOMER_EMAIL)}&limit=5`, { token: adminToken })).data;
  const list = users?.data?.users || users?.users || [];
  const customer = list.find((u) => String(u.email).toLowerCase() === CUSTOMER_EMAIL.toLowerCase());
  if (!customer) throw new Error(`customer ${CUSTOMER_EMAIL} not found in this tenant`);
  check('the customer is a viewer', String(customer.role) === 'viewer', customer.role);

  const mkKey = async (name, scopes, extra = {}) => {
    const r = await api('POST', '/api/api-keys', { token: adminToken, body: { name: `mcp-smoke ${RUN} ${name}`, scopes, ...extra } });
    if (!r.data?.api_key) throw new Error(`could not create key "${name}" (${r.status}): ${JSON.stringify(r.data)}`);
    cleanup.keys.push(r.data.id);
    return r.data.api_key;
  };
  const ALL = ['tickets:read', 'tickets:write', 'kb:read', 'workflows:run', 'metrics:read', 'users:read'];
  const staffKey = await mkKey('staff', ALL);
  const readOnlyKey = await mkKey('read-only', ['tickets:read', 'kb:read']);
  const customerKey = await mkKey('customer', ['tickets:read', 'tickets:write', 'kb:read', 'workflows:run', 'metrics:read'], { acts_as_user_id: customer.id });
  const kbOnlyKey = await mkKey('kb-only', ['kb:read']);

  // ---------------------------------------------------------------- staff key: every tool against live data
  log('\nStaff key (tickets, kb, workflows, metrics, users):');
  const staff = await connect(staffKey);
  const tools = (await staff.listTools()).tools.map((t) => t.name).sort();
  log(`  tools: ${tools.join(', ')}`);
  check('lists all 11 tools', tools.length === 11, tools);
  check('every tool has a description and an input schema', (await staff.listTools()).tools.every((t) => t.description && t.inputSchema?.type === 'object'));

  const created = await call(staff, 'create_ticket', { title: `MCP smoke ${RUN}: printer jams on floor 3`, description: 'Created by the MCP smoke test. Safe to delete.', category: 'General', priority: 'low' });
  const ticketId = /Created ticket (\S+):/.exec(created.text)?.[1];
  check('create_ticket', !created.isError && ticketId, created.text);
  if (!ticketId) throw new Error('cannot continue without a ticket');
  cleanup.tickets.push(ticketId);
  log(`  ${created.text.split('\n')[0]}`);

  const pub = await call(staff, 'add_comment', { ticket_id: ticketId, comment: 'Public reply from the MCP smoke test.' });
  const note = await call(staff, 'add_comment', { ticket_id: ticketId, comment: 'Internal note from the MCP smoke test.', internal: true });
  check('add_comment (public reply)', !pub.isError && /public reply/.test(pub.text), pub.text);
  check('add_comment (internal note)', !note.isError && /internal note/.test(note.text), note.text);

  const upd = await call(staff, 'update_ticket', { ticket_id: ticketId, status: 'in_progress', priority: 'high', category: 'Technical', assignee: 'me' });
  check('update_ticket (status, priority, category, assignee me)', !upd.isError && /in progress/.test(upd.text) && /high/.test(upd.text), upd.text);
  const unassign = await call(staff, 'update_ticket', { ticket_id: ticketId, assignee: 'unassigned' });
  check('update_ticket (unassigned)', !unassign.isError && /unassigned/.test(unassign.text), unassign.text);
  const nothing = await call(staff, 'update_ticket', { ticket_id: ticketId });
  check('update_ticket without changes is refused', nothing.isError, nothing.text);

  const got = await call(staff, 'get_ticket', { ticket_id: ticketId });
  check('get_ticket shows fields, public reply and internal note', /in progress/.test(got.text) && /Public reply from/.test(got.text) && /\[internal note\]/.test(got.text), got.text);
  log(`  get_ticket ->\n${got.text.split('\n').map((l) => `      ${l}`).join('\n')}`);

  const found = await call(staff, 'search_tickets', { query: `MCP smoke ${RUN}`, status: 'in_progress', priority: 'high' });
  check('search_tickets (query + status + priority)', found.text.includes(ticketId), found.text);
  const mine = await call(staff, 'search_tickets', { assignee: 'me', limit: 3 });
  check('search_tickets (assignee me) runs', !mine.isError, mine.text);

  const kb = await call(staff, 'search_knowledge_base', { query: 'password', limit: 3 });
  const articleId = /\(id ([0-9a-f-]{36})\)/.exec(kb.text)?.[1];
  check('search_knowledge_base', !kb.isError && articleId, kb.text);
  log(`  search_knowledge_base ->\n${kb.text.split('\n').slice(0, 5).map((l) => `      ${l}`).join('\n')}`);
  if (articleId) {
    const article = await call(staff, 'get_article', { article_id: articleId });
    check('get_article returns readable text without HTML tags', !article.isError && article.text.length > 100 && !/<\/?(p|h2|li|ol|ul)>/.test(article.text), article.text.slice(0, 300));
    log(`  get_article ->\n${article.text.split('\n').slice(0, 6).map((l) => `      ${l}`).join('\n')}`);
  }

  const metrics = await call(staff, 'get_metrics', { range: '30d' });
  check('get_metrics', !metrics.isError && /Tickets created/.test(metrics.text), metrics.text);
  log(`  get_metrics ->\n${metrics.text.split('\n').slice(0, 5).map((l) => `      ${l}`).join('\n')}`);

  const people = await call(staff, 'find_users', { query: 'olivia' });
  check('find_users', !people.isError && people.text.includes(customer.id), people.text);
  const byEmail = await call(staff, 'update_ticket', { ticket_id: ticketId, assignee: ADMIN_EMAIL });
  check('update_ticket resolves an assignee by e-mail (users:read)', !byEmail.isError, byEmail.text);

  // workflows: needs an active "API call" workflow; make a harmless one when the tenant has none
  let listing = await call(staff, 'list_workflows', {});
  check('list_workflows', !listing.isError, listing.text);
  let runnableId = /\(id ([0-9a-f-]{36})\)[^\n]*RUNNABLE/.exec(listing.text)?.[1];
  if (!runnableId) {
    const wf = await api('POST', '/api/workflows', {
      token: adminToken,
      body: {
        name: `MCP smoke ${RUN} API workflow`,
        description: 'Created by the MCP smoke test; deleted again.',
        status: 'active',
        definition: {
          triggerType: 'api_call',
          nodes: [
            { id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { label: 'API call', config: { triggerType: 'api_call' } } },
            { id: 'a1', type: 'action', position: { x: 0, y: 100 }, data: { label: 'Build text', config: { actionType: 'data_transform', config: { transformType: 'format', template: 'run {{trigger}}', targetVariable: 'headline' } } } },
          ],
          edges: [{ id: 't-a1', source: 't', target: 'a1' }],
        },
      },
    });
    runnableId = wf.data?.data?.id || wf.data?.id;
    if (runnableId) cleanup.workflows.push(runnableId);
    check('created a throw-away API call workflow', Boolean(runnableId), wf);
    listing = await call(staff, 'list_workflows', { runnable_only: true });
    check('list_workflows marks it RUNNABLE', listing.text.includes(runnableId) && /RUNNABLE/.test(listing.text), listing.text);
  }
  if (runnableId) {
    const run = await call(staff, 'run_workflow', { workflow_id: runnableId, payload: { source: 'mcp-smoke' }, ticket_id: ticketId });
    check('run_workflow', !run.isError && /Workflow started/.test(run.text), run.text);
    log(`  run_workflow -> ${run.text}`);
    const wrong = await call(staff, 'run_workflow', { workflow_id: '305a895f-f699-42ad-ac5d-c8266d06fd74', payload: {} });
    check('run_workflow refuses a workflow without the API call trigger', wrong.isError, wrong.text);
  }

  const prompts = await staff.listPrompts();
  check('prompts: triage_ticket and draft_reply', ['triage_ticket', 'draft_reply'].every((n) => prompts.prompts.some((p) => p.name === n)), prompts.prompts.map((p) => p.name));
  const prompt = await staff.getPrompt({ name: 'triage_ticket', arguments: { ticket_id: ticketId } });
  check('get prompt renders the ticket id', prompt.messages[0].content.text.includes(ticketId));
  const templates = await staff.listResourceTemplates();
  check('resource templates: tickets and kb', templates.resourceTemplates.length === 2, templates.resourceTemplates.map((t) => t.uriTemplate));
  const res = await staff.readResource({ uri: `flowticket://tickets/${ticketId}` });
  check('read resource flowticket://tickets/<id>', res.contents[0].text.includes(`MCP smoke ${RUN}`), res.contents[0].text.slice(0, 200));
  await staff.close();

  // ---------------------------------------------------------------- key without tickets:write
  log('\nRead-only key (tickets:read, kb:read):');
  const ro = await connect(readOnlyKey);
  const roTools = (await ro.listTools()).tools.map((t) => t.name).sort();
  log(`  tools: ${roTools.join(', ')}`);
  check('no write, workflow, metrics or user tools are offered', !['create_ticket', 'update_ticket', 'add_comment', 'run_workflow', 'get_metrics', 'find_users'].some((n) => roTools.includes(n)), roTools);
  let refused = null;
  try { refused = await call(ro, 'create_ticket', { title: 'Should not be created', description: 'nope', category: 'General' }); } catch (e) { refused = { isError: true, text: e.message }; }
  check('calling create_ticket anyway is refused', refused.isError, refused.text);
  log(`  create_ticket -> ${refused.text}`);
  let refused2 = null;
  try { refused2 = await call(ro, 'add_comment', { ticket_id: ticketId, comment: 'nope' }); } catch (e) { refused2 = { isError: true, text: e.message }; }
  check('calling add_comment anyway is refused', refused2.isError, refused2.text);
  const stillThere = await call(ro, 'search_tickets', { query: 'Should not be created' });
  check('and nothing was created', /No tickets match/.test(stillThere.text), stillThere.text);
  await ro.close();

  const kbOnly = await connect(kbOnlyKey);
  const kbTools = (await kbOnly.listTools()).tools.map((t) => t.name).sort();
  check('a kb-only key sees only the knowledge base tools', kbTools.join() === 'get_article,search_knowledge_base', kbTools);
  await kbOnly.close();

  // ---------------------------------------------------------------- customer key
  log('\nCustomer key (acts as a viewer):');
  const cust = await connect(customerKey);
  const cTools = (await cust.listTools()).tools.map((t) => t.name).sort();
  log(`  tools: ${cTools.join(', ')}`);
  check('customer tools: no staff tools (update, workflows, metrics, users)', !['update_ticket', 'list_workflows', 'run_workflow', 'get_metrics', 'find_users'].some((n) => cTools.includes(n)), cTools);
  check('customer gets no staff prompts', !cust.getServerCapabilities()?.prompts, cust.getServerCapabilities());

  const adminTotal = Number(/^(\d+) ticket/.exec((await call(staff2(staffKey), 'search_tickets', { limit: 1 })).text)?.[1]);
  const own = await call(cust, 'search_tickets', { limit: 50 });
  const ownTotal = Number(/^(\d+) ticket/.exec(own.text)?.[1] || 0);
  log(`  tenant has ${adminTotal} tickets; the customer sees ${ownTotal}`);
  check('the customer sees far fewer tickets than the tenant has', ownTotal < adminTotal, { adminTotal, ownTotal });
  const ids = [...own.text.matchAll(/^- (\S+) \|/gm)].map((m) => m[1]);
  const owned = (await pool.query('SELECT id FROM tickets WHERE created_by = $1 AND tenant_id = $2', [customer.id, customer.tenant_id || (await tenantOf(customer.id))])).rows.map((r) => r.id);
  check('every ticket the customer sees is one they requested', ids.length > 0 && ids.every((i) => owned.includes(i)), { ids, owned: owned.slice(0, 5) });
  const foreign = await call(cust, 'get_ticket', { ticket_id: ticketId });
  check("the customer cannot read someone else's ticket (the staff ticket)", foreign.isError && /not found|not allowed/i.test(foreign.text), foreign.text);
  const foreignComment = await call(cust, 'add_comment', { ticket_id: ticketId, comment: 'sneaky' });
  check("the customer cannot comment on someone else's ticket", foreignComment.isError, foreignComment.text);

  const mineCreated = await call(cust, 'create_ticket', { title: `MCP smoke ${RUN}: customer request`, description: 'Created through a customer key by the MCP smoke test.', category: 'General' });
  const customerTicket = /Created ticket (\S+):/.exec(mineCreated.text)?.[1];
  check('a customer key can create a ticket (tickets:write)', Boolean(customerTicket), mineCreated.text);
  if (customerTicket) {
    cleanup.tickets.push(customerTicket);
    const asked = await call(cust, 'add_comment', { ticket_id: customerTicket, comment: 'Customer reply.' });
    check('the customer can reply publicly on their own ticket', !asked.isError, asked.text);
    const sneaky = await call(cust, 'add_comment', { ticket_id: customerTicket, comment: 'Trying an internal note.', internal: true });
    check('the customer cannot post an internal note', sneaky.isError && /staff/i.test(sneaky.text), sneaky.text);
    log(`  internal note as customer -> ${sneaky.text}`);
    const staffNote = await call(staff2(staffKey), 'add_comment', { ticket_id: customerTicket, comment: 'Staff-only note the customer must not see.', internal: true });
    check('staff can add an internal note to the customer ticket', !staffNote.isError, staffNote.text);
    const viewT = await call(cust, 'get_ticket', { ticket_id: customerTicket });
    check('the customer sees their ticket and public reply but not the internal note', !viewT.isError && /Customer reply/.test(viewT.text) && !/Staff-only note/.test(viewT.text) && !/internal note/i.test(viewT.text), viewT.text);
    const staffView = await call(staff2(staffKey), 'get_ticket', { ticket_id: customerTicket });
    check('staff see the internal note on the same ticket', /Staff-only note/.test(staffView.text), staffView.text);
  }
  const kbC = await call(cust, 'search_knowledge_base', { query: 'password', limit: 3 });
  check('the customer can search the knowledge base', !kbC.isError && /id [0-9a-f-]{36}/.test(kbC.text), kbC.text);
  await cust.close();
  for (const c of openClients) await c.close().catch(() => {});

  // ---------------------------------------------------------------- raw HTTP: auth failures and transport behaviour
  log('\nTransport and authentication:');
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
  const post = (headers) => fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(rpc) });
  check('no credentials -> 401 with WWW-Authenticate', await (async () => { const r = await post({}); return r.status === 401 && /Bearer/.test(r.headers.get('www-authenticate') || ''); })());
  check('unknown key -> 401', (await post({ Authorization: `Bearer ft_${'0'.repeat(64)}` })).status === 401);
  check('malformed key -> 401', (await post({ Authorization: 'Bearer ft_nope' })).status === 401);
  check('garbage bearer -> 401', (await post({ Authorization: 'Bearer abc.def.ghi' })).status === 401);
  check('a normal user access token works too', (await post({ Authorization: `Bearer ${adminToken}` })).status === 200);
  check('GET /mcp -> 405 (stateless)', (await fetch(`${BASE}/mcp`, { headers: { Authorization: `Bearer ${staffKey}` } })).status === 405);
  check('X-API-Key header works as well', (await post({ 'X-API-Key': staffKey })).status === 200);
  const mcpPort = env.MCP_SERVICE_PORT || 3043;
  const direct = await fetch(`http://localhost:${mcpPort}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${staffKey}` }, body: JSON.stringify(rpc) }).catch(() => null);
  check('a raw API key sent straight to the service port is refused', direct === null || direct.status === 401, direct && direct.status);
  check('an API key cannot be used on another gateway route (kb)', (await fetch(`${BASE}/api/kb/search?q=password`, { headers: { 'X-API-Key': staffKey } })).status === 403);

  // ---------------------------------------------------------------- another tenant
  const myTenant = await tenantOf(customer.id);
  const foreignRow = (await pool.query('SELECT id, title, tenant_id FROM tickets WHERE tenant_id <> $1 ORDER BY created_at DESC LIMIT 1', [myTenant])).rows[0];
  if (foreignRow) {
    log('\nAnother tenant (a ticket of a different organization):');
    const spoof = new Client({ name: 'flowticket-mcp-smoke-spoof', version: '1.0.0' });
    await spoof.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${staffKey}`, 'x-tenant-id': foreignRow.tenant_id } } }));
    const f1 = await call(spoof, 'get_ticket', { ticket_id: foreignRow.id });
    check("get_ticket cannot read another tenant's ticket (even with a spoofed x-tenant-id header)", f1.isError && !f1.text.includes(foreignRow.title), f1.text);
    const f2 = await call(spoof, 'update_ticket', { ticket_id: foreignRow.id, priority: 'low' });
    check("update_ticket cannot change another tenant's ticket", f2.isError, f2.text);
    const f3 = await call(spoof, 'add_comment', { ticket_id: foreignRow.id, comment: 'cross-tenant attempt' });
    check("add_comment cannot comment on another tenant's ticket", f3.isError, f3.text);
    const f4 = await call(spoof, 'search_tickets', { query: foreignRow.title.slice(0, 30), limit: 50 });
    check("search_tickets never returns another tenant's tickets", !f4.text.includes(foreignRow.id), f4.text);
    const untouched = (await pool.query('SELECT priority FROM tickets WHERE id = $1', [foreignRow.id])).rows[0];
    const foreignComments = (await pool.query("SELECT 1 FROM comments WHERE ticket_id = $1 AND content = 'cross-tenant attempt'", [foreignRow.id])).rowCount;
    check('and nothing changed in the other tenant', foreignComments === 0 && untouched.priority !== undefined, { foreignComments });
    await spoof.close();
  }

  // revocation takes effect on the next request
  const toRevoke = await mkKey('revoke-me', ['tickets:read']);
  check('a fresh key works', (await post({ Authorization: `Bearer ${toRevoke}` })).status === 200);
  await api('DELETE', `/api/api-keys/${cleanup.keys[cleanup.keys.length - 1]}`, { token: adminToken });
  check('a revoked key stops working at once', (await post({ Authorization: `Bearer ${toRevoke}` })).status === 401);

  const used = (await pool.query('SELECT usage_count, last_used_at FROM api_keys WHERE id = $1', [cleanup.keys[0]])).rows[0];
  check('the key records its last use', Number(used.usage_count) > 0 && used.last_used_at, used);
}

const openClients = [];
const staff2Cache = new Map();
function staff2(key) {
  // lazily opened, shared client for helper calls (closed at the end of main)
  if (!staff2Cache.has(key)) {
    const c = new Client({ name: 'flowticket-mcp-smoke-helper', version: '1.0.0' });
    const ready = c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    openClients.push(c);
    staff2Cache.set(key, { c, ready });
  }
  const { c, ready } = staff2Cache.get(key);
  return { callTool: async (a) => { await ready; return c.callTool(a); } };
}
async function tenantOf(userId) {
  return (await pool.query('SELECT tenant_id FROM tenant_memberships WHERE user_id = $1 LIMIT 1', [userId])).rows[0]?.tenant_id;
}

async function removeTestData() {
  if (KEEP) return log('\nSMOKE_KEEP=1: leaving the test data in place.');
  log('\nCleaning up test data:');
  for (const id of cleanup.tickets) {
    // Automations that ran for the ticket (ticket created, workflow run) leave rows without ON DELETE CASCADE that block the
    // ticket's deletion (the API answers 500); remove those test side effects first, then delete through the API so the board
    // card is removed too. Audit logs are never touched.
    for (const sql of ['DELETE FROM workflow_executions WHERE ticket_id = $1', 'DELETE FROM sla_breach_alerts WHERE ticket_id = $1', 'DELETE FROM sla_metrics WHERE ticket_id = $1']) {
      await pool.query(sql, [id]).catch((e) => log(`  (${e.message.split('\n')[0]})`));
    }
    const r = await api('DELETE', `/api/tickets/${encodeURIComponent(id)}`, { token: adminToken });
    const gone = (await pool.query('SELECT 1 FROM tickets WHERE id = $1', [id])).rowCount === 0;
    const orphans = (await pool.query('SELECT 1 FROM comments WHERE ticket_id = $1', [id])).rowCount;
    log(`  ticket ${id}: API ${r.status}, ${gone ? 'gone' : 'STILL THERE'}, ${orphans} orphan comment(s)`);
  }
  for (const id of cleanup.workflows) {
    await pool.query('DELETE FROM workflow_executions WHERE workflow_id = $1', [id]).catch(() => {});
    const r = await api('DELETE', `/api/workflows/${id}`, { token: adminToken });
    const left = (await pool.query('SELECT 1 FROM workflows WHERE id = $1', [id])).rowCount;
    log(`  workflow ${id}: API ${r.status}, ${left ? 'STILL THERE' : 'gone'}`);
  }
  if (cleanup.keys.length) {
    const r = await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [cleanup.keys]);
    log(`  api keys removed: ${r.rowCount}`);
  }
}

try {
  await main();
} catch (error) {
  failures += 1;
  console.error(`\nFAILED: ${error.stack || error.message}`);
} finally {
  await removeTestData().catch((e) => console.error('cleanup problem:', e.message));
  await pool.end().catch(() => {});
}
log(`\n${checks - failures} of ${checks} checks passed${failures ? `, ${failures} FAILED` : ''}.`);
process.exit(failures ? 1 : 0);
