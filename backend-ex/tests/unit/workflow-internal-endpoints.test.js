import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import http from 'node:http';
import { createRequire } from 'node:module';
import { createInternalAiRoutes, ruleBasedPick } from '../../microservices/ai-enhanced-service/lib/internal-routes.js';
import { createInternalCmdbRoutes, parseCiChange } from '../../microservices/cmdb-service/internal-routes.js';
import { createWorkflowMetricsRoutes, parseMetric } from '../../microservices/analytics-service/workflow-metrics.js';
import tenantDocuments from '../../microservices/docs-engine/tenant-documents.cjs';

const require = createRequire(import.meta.url);
const { checkServiceKey, requireServiceKey, serviceHeaders } = require('../../shared/service-key.cjs');
const { SERVICES } = require('../../shared/service-permissions.cjs');

const KEY = 's'.repeat(48);
const T1 = '10000000-0000-0000-0000-000000000001';
const USER = '20000000-0000-0000-0000-000000000001';
const headers = (extra = {}) => ({ 'X-Service-Key': KEY, 'X-Tenant-Id': T1, ...extra });
const quiet = { warn() {}, error() {}, info() {} };

let savedKey;
beforeAll(() => { savedKey = process.env.SERVICE_KEY; process.env.SERVICE_KEY = KEY; });
afterAll(() => {
  if (savedKey === undefined) delete process.env.SERVICE_KEY; else process.env.SERVICE_KEY = savedKey;
  for (const server of servers) server.close();
});

// one listening server per app for the whole file: supertest binds a new port per request otherwise, and quick port reuse
// between apps can deliver a request to the wrong one
const servers = [];
const appWith = (router) => {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = http.createServer(app).listen(0, '127.0.0.1');
  servers.push(server);
  return server;
};

describe('service key middleware', () => {
  const app = appWith(express.Router().post('/internal/ping', requireServiceKey, (req, res) => res.json({ ok: true, call: req.serviceCall })));

  it('rejects a missing, wrong or short key and a missing tenant', async () => {
    expect((await request(app).post('/internal/ping').set('X-Tenant-Id', T1)).status).toBe(401);
    expect((await request(app).post('/internal/ping').set('X-Service-Key', 'x'.repeat(48)).set('X-Tenant-Id', T1)).status).toBe(403);
    expect((await request(app).post('/internal/ping').set('X-Service-Key', KEY)).status).toBe(400);
    expect((await request(app).post('/internal/ping').set('X-Service-Key', KEY).set('X-Tenant-Id', 'not-a-uuid')).status).toBe(400);
  });

  it('accepts the key and exposes tenant and actor; a user JWT is not enough', async () => {
    const res = await request(app).post('/internal/ping').set(headers({ 'X-Actor-User-Id': USER }));
    expect(res.body.call).toEqual({ tenantId: T1, actorUserId: USER });
    expect((await request(app).post('/internal/ping').set('Authorization', 'Bearer abc').set('X-Tenant-Id', T1)).status).toBe(401);
  });

  it('answers 503 when SERVICE_KEY is not configured or too short', () => {
    expect(checkServiceKey({ headers: { 'x-service-key': 'abc' } }, {})).toBe('unconfigured');
    expect(checkServiceKey({ headers: { 'x-service-key': 'abc' } }, { SERVICE_KEY: 'short' })).toBe('unconfigured');
    expect(() => serviceHeaders({ tenantId: T1 }, {})).toThrow(/SERVICE_KEY is not configured/);
  });
});

describe('the internal routes are public to the role guard (they authenticate with the service key) and live under /internal', () => {
  it('has a public rule for each route, and none of them is a gateway-proxied /api path', () => {
    const find = (service, method, path) => SERVICES[service].rules.find(([m, p]) => m === method && p === path);
    expect(find('ai-enhanced-service', 'POST', '/internal/classify')[2]).toBe('public');
    expect(find('ai-enhanced-service', 'POST', '/internal/suggest')[2]).toBe('public');
    expect(find('analytics-service', 'POST', '/internal/metrics')[2]).toBe('public');
    expect(find('cmdb-service', 'POST', '/internal/ci-update')[2]).toBe('public');
    expect(find('docs-engine', 'POST', '/internal/documents')[2]).toBe('public');
    expect(find('docs-engine', 'GET', '/api/docs/tenant-documents')[2]).toBe('staff');
    expect(find('analytics-service', 'GET', '/api/analytics/workflow-metrics')[2]).toBe('staff');
  });
});

// ------------------------------------------------------------------------------------------------ AI

function aiDeps(over = {}) {
  const ticket = { id: 'TKT-1', title: 'VPN keeps dropping', description: 'Connection drops every few minutes', status: 'open', priority: 'medium', category: null, tags: [], resolution: null };
  return {
    pool: { query: vi.fn(async (sql, p) => (/FROM tickets WHERE id/.test(sql) ? { rows: p[1] === T1 && p[0] === 'TKT-1' ? [ticket] : [] } : { rows: [] })) },
    llm: { configured: false, provider: null, model: null, complete: vi.fn() },
    getTenantCategories: vi.fn().mockResolvedValue(['Network', 'Access', 'Hardware']),
    categorizeTicket: vi.fn().mockResolvedValue({ category: 'general', confidence: 0.2, alternatives: [], tags: [], priority: 'medium' }),
    loadConversation: vi.fn().mockResolvedValue([]),
    summarizeTicket: vi.fn().mockResolvedValue({ mode: 'rule-based', summary: 'VPN keeps dropping.', keyPoints: ['No replies yet.'] }),
    generateSmartReplies: vi.fn().mockResolvedValue([{ id: 1, text: 'Hello, looking into it.', confidence: 0.5, type: 'template' }]),
    getTenantKnowledgeBase: vi.fn().mockResolvedValue({ articles: [], matches: [{ title: 'Fix VPN drops' }] }),
    logger: quiet,
    ...over
  };
}

describe('POST /internal/classify', () => {
  it('requires the service key', async () => {
    const app = appWith(createInternalAiRoutes(aiDeps()));
    expect((await request(app).post('/internal/classify').send({ ticket: { title: 'x' } })).status).toBe(401);
  });

  it('classifies with rules when no LLM key is configured, choosing from the given categories', async () => {
    const app = appWith(createInternalAiRoutes(aiDeps()));
    const res = await request(app).post('/internal/classify').set(headers()).send({ ticket: { title: 'VPN keeps dropping', description: 'wifi and vpn disconnect' }, categories: 'Network, Access, Hardware' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ category: 'Network', mode: 'rule-based', provider: null });
    expect(res.body.data.confidence).toBeGreaterThan(0.3);
  });

  it('loads the ticket by id within the tenant (404 for another tenant) and falls back to the tenant categories', async () => {
    const deps = aiDeps();
    const app = appWith(createInternalAiRoutes(deps));
    const ok = await request(app).post('/internal/classify').set(headers()).send({ ticket_id: 'TKT-1' });
    expect(ok.status).toBe(200);
    expect(deps.getTenantCategories).toHaveBeenCalledWith(T1);
    expect(ok.body.data.category).toBe('Network');
    const other = await request(app).post('/internal/classify').set(headers({ 'X-Tenant-Id': '10000000-0000-0000-0000-000000000002' })).send({ ticket_id: 'TKT-1' });
    expect(other.status).toBe(404);
    expect((await request(app).post('/internal/classify').set(headers()).send({})).status).toBe(400);
  });

  it('uses the LLM answer when one is configured, and rules when it fails or answers outside the list', async () => {
    const llm = { configured: true, provider: 'anthropic', model: 'm', complete: vi.fn().mockResolvedValue('```json\n{"category":"access","confidence":0.93,"priority":"high","tags":["mfa"]}\n```') };
    const app = appWith(createInternalAiRoutes(aiDeps({ llm })));
    const res = await request(app).post('/internal/classify').set(headers()).send({ ticket: { title: 'Locked out' }, categories: ['Network', 'Access'] });
    expect(res.body.data).toMatchObject({ category: 'Access', confidence: 0.93, priority: 'high', mode: 'ai', provider: 'anthropic' });

    llm.complete.mockResolvedValue('{"category":"Cooking","confidence":1}');
    const off = await request(app).post('/internal/classify').set(headers()).send({ ticket: { title: 'vpn down', description: 'network outage' }, categories: ['Network', 'Access'] });
    expect(off.body.data).toMatchObject({ category: 'Network', mode: 'rule-based' });
    llm.complete.mockRejectedValue(new Error('429'));
    const failed = await request(app).post('/internal/classify').set(headers()).send({ ticket: { title: 'vpn down' }, categories: ['Network', 'Access'] });
    expect(failed.status).toBe(200);
    expect(failed.body.data.mode).toBe('rule-based');
  });

  it('ruleBasedPick votes with category words and synonyms', () => {
    expect(ruleBasedPick('Cannot reset my password, account locked', ['Hardware', 'Access', 'Billing']).category).toBe('Access');
    expect(ruleBasedPick('Printer is jammed', ['Hardware', 'Access']).category).toBe('Hardware');
    expect(ruleBasedPick('zzz', ['A', 'B']).confidence).toBe(0.2);
  });
});

describe('POST /internal/suggest', () => {
  it('drafts a reply, a summary, next steps and a category without an LLM key', async () => {
    const app = appWith(createInternalAiRoutes(aiDeps()));
    const post = (body) => request(app).post('/internal/suggest').set(headers()).send(body);
    const reply = await post({ ticket_id: 'TKT-1', suggestion_type: 'reply' });
    expect(reply.body.data).toMatchObject({ type: 'reply', text: 'Hello, looking into it.', mode: 'rule-based' });
    const summary = await post({ ticket_id: 'TKT-1', suggestion_type: 'summary' });
    expect(summary.body.data.text).toContain('VPN keeps dropping.');
    const steps = await post({ ticket_id: 'TKT-1', suggestion_type: 'next_steps' });
    expect(steps.body.data.items.length).toBeGreaterThanOrEqual(3);
    expect(steps.body.data.items.join(' ')).toContain('Fix VPN drops');
    const cat = await post({ ticket: { title: 'wifi vpn down' }, suggestion_type: 'categorize' });
    expect(cat.body.data.text).toMatch(/Suggested category/);
  });

  it('validates the type and the ticket', async () => {
    const app = appWith(createInternalAiRoutes(aiDeps()));
    expect((await request(app).post('/internal/suggest').set(headers()).send({ ticket_id: 'TKT-1', suggestion_type: 'poem' })).status).toBe(400);
    expect((await request(app).post('/internal/suggest').set(headers()).send({ ticket_id: 'nope' })).status).toBe(404);
    expect((await request(app).post('/internal/suggest').send({ ticket_id: 'TKT-1' })).status).toBe(401);
  });
});

// ------------------------------------------------------------------------------------------------ CMDB

function cmdbPool(rows) {
  const log = [];
  const client = {
    query: vi.fn(async (sql, p) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      log.push({ sql: s, p });
      if (/^SELECT id, name, type, status, properties FROM configuration_items/.test(s)) return { rows: rows.filter((r) => r.tenant === p[0] && (r.id === p[1] || r.name.toLowerCase() === String(p[1]).toLowerCase())) };
      return { rows: [], rowCount: 1 };
    }),
    release: vi.fn()
  };
  return { pool: { connect: async () => client }, client, log };
}

describe('POST /internal/ci-update', () => {
  const ci = { tenant: T1, id: 'ci-1', name: 'srv-web-01', type: 'Server', status: 'active', properties: { owner: 'ops' } };

  it('changes the status and writes an audit row in the same transaction', async () => {
    const { pool, log, client } = cmdbPool([ci]);
    const app = appWith(createInternalCmdbRoutes({ pool, logger: quiet }));
    const res = await request(app).post('/internal/ci-update').set(headers({ 'X-Actor-User-Id': USER })).send({ item: 'SRV-WEB-01', field: 'status', value: 'In Maintenance', context: { workflowId: 'wf-1', ticketId: 'TKT-1' } });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: 'ci-1', field: 'status', oldValue: 'active', newValue: 'maintenance', changed: true });
    const sqls = log.map((l) => l.sql);
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls.some((q) => /^UPDATE configuration_items SET status = \$3::ci_status/.test(q))).toBe(true);
    const audit = log.find((l) => /^INSERT INTO audit_logs/.test(l.sql));
    expect(audit.p[0]).toBe(T1);
    expect(audit.p[1]).toBe(USER);
    expect(JSON.parse(audit.p[5])).toMatchObject({ source: 'workflow', workflowId: 'wf-1', ticketId: 'TKT-1' });
    expect(sqls.at(-1)).toBe('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });

  it('writes nothing (no update, no audit row) when the value is already set', async () => {
    const { pool, log } = cmdbPool([ci]);
    const app = appWith(createInternalCmdbRoutes({ pool, logger: quiet }));
    const res = await request(app).post('/internal/ci-update').set(headers()).send({ item: 'ci-1', field: 'status', value: 'active' });
    expect(res.body.data).toMatchObject({ changed: false, oldValue: 'active' });
    expect(log.some((l) => /^(UPDATE|INSERT)/.test(l.sql))).toBe(false);
  });

  it('stores owner, maintenance window and notes in the item properties', async () => {
    const { pool, log } = cmdbPool([ci]);
    const app = appWith(createInternalCmdbRoutes({ pool, logger: quiet }));
    const res = await request(app).post('/internal/ci-update').set(headers()).send({ item: 'ci-1', field: 'maintenance_window', value: 'Sat 02:00-04:00' });
    expect(res.status).toBe(200);
    const upd = log.find((l) => /^UPDATE configuration_items SET properties/.test(l.sql));
    expect(upd.p).toEqual(['ci-1', T1, 'maintenance_window', 'Sat 02:00-04:00']);
  });

  it('is tenant scoped: another tenant cannot see the item; unknown, ambiguous and invalid requests are refused', async () => {
    const { pool, log } = cmdbPool([ci, { ...ci, id: 'ci-2', name: 'dup', type: 'Server' }, { ...ci, id: 'ci-3', name: 'dup', type: 'Database' }]);
    const app = appWith(createInternalCmdbRoutes({ pool, logger: quiet }));
    const other = await request(app).post('/internal/ci-update').set(headers({ 'X-Tenant-Id': '10000000-0000-0000-0000-000000000002' })).send({ item: 'srv-web-01', field: 'notes', value: 'x' });
    expect(other.status).toBe(404);
    expect(log.some((l) => /^ROLLBACK/.test(l.sql))).toBe(true);
    expect((await request(app).post('/internal/ci-update').set(headers()).send({ item: 'dup', field: 'notes', value: 'x' })).status).toBe(409);
    expect((await request(app).post('/internal/ci-update').set(headers()).send({ item: 'dup', itemType: 'database', field: 'notes', value: 'x' })).status).toBe(200);
    expect((await request(app).post('/internal/ci-update').set(headers()).send({ item: 'ci-1', field: 'status', value: 'exploded' })).status).toBe(400);
    expect((await request(app).post('/internal/ci-update').set(headers()).send({ field: 'status', value: 'active' })).status).toBe(400);
    expect((await request(app).post('/internal/ci-update').send({ item: 'ci-1', field: 'status', value: 'active' })).status).toBe(401);
  });

  it('parseCiChange maps status synonyms and limits free text', () => {
    expect(parseCiChange({ field: 'status', value: 'retired' }).value).toBe('decommissioned');
    expect(parseCiChange({ field: 'status', value: 'under maintenance' }).value).toBe('maintenance');
    expect(parseCiChange({ field: 'owner', value: 'x'.repeat(201) }).error).toMatch(/too long/);
    expect(parseCiChange({ field: 'colour', value: 'x' }).error).toMatch(/field must be one of/);
  });
});

// ------------------------------------------------------------------------------------------------ metrics

describe('workflow metrics endpoints', () => {
  it('records a metric for the tenant from the service key (tenant never from the body)', async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [{ id: 'm1', recorded_at: new Date('2026-01-01') }] }) };
    const app = appWith(createWorkflowMetricsRoutes({ pool, authenticate: (req, res, next) => next(), log: quiet }));
    const res = await request(app).post('/internal/metrics').set(headers()).send({ name: 'tickets.escalated', type: 'counter', value: 1, labels: { team: 'net' }, tenant_id: 'evil', workflowId: 'wf-1' });
    expect(res.status).toBe(201);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toMatch(/INSERT INTO workflow_custom_metrics/);
    expect(params[0]).toBe(T1);
    expect(params).toEqual([T1, 'tickets.escalated', 'counter', 1, '{"team":"net"}', 'wf-1', null, null]);
    expect((await request(app).post('/internal/metrics').send({ name: 'x', type: 'counter', value: 1 })).status).toBe(401);
    expect((await request(app).post('/internal/metrics').set(headers()).send({ name: 'Bad', type: 'counter', value: 1 })).status).toBe(400);
  });

  it('staff read is tenant scoped and validates the metric name', async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [{ name: 'x', type: 'counter', samples: 2, total: 3 }] }) };
    const app = appWith(createWorkflowMetricsRoutes({ pool, authenticate: (req, res, next) => { req.user = { tenantId: T1, role: 'agent' }; next(); }, log: quiet }));
    const res = await request(app).get('/api/analytics/workflow-metrics?days=7');
    expect(res.body.data.metrics).toHaveLength(1);
    expect(pool.query.mock.calls[0][1][0]).toBe(T1);
    expect((await request(app).get('/api/analytics/workflow-metrics?name=Bad%20Name')).status).toBe(400);
    const one = await request(app).get('/api/analytics/workflow-metrics?name=queue_depth');
    expect(one.body.data.name).toBe('queue_depth');
  });

  it('parseMetric enforces the same limits as the action', () => {
    expect(parseMetric({ name: 'a', type: 'gauge', value: 3 }).value).toMatchObject({ name: 'a', type: 'gauge', value: 3, labels: {} });
    expect(parseMetric({ name: 'a', type: 'timer', value: -1 }).error).toMatch(/negative/);
    expect(parseMetric({ name: 'a', type: 'counter', value: 'x' }).error).toMatch(/finite number/);
    expect(parseMetric({ name: 'a', type: 'counter', value: 1, labels: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 } }).error).toMatch(/at most 5/);
    expect(parseMetric({ name: 'a', type: 'weird', value: 1 }).error).toMatch(/type must be/);
  });
});

// ------------------------------------------------------------------------------------------------ tenant documents (docs-engine)

describe('docs-engine tenant documents', () => {
  const { createTenantDocumentRoutes, parseDocument } = tenantDocuments;
  const DOC_ID = '30000000-0000-0000-0000-000000000001';

  it('stores a document for the calling tenant (service key); tenant never comes from the body', async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [{ id: DOC_ID, created_at: new Date('2026-01-01') }] }) };
    const app = appWith(createTenantDocumentRoutes({ pool, authenticate: (req, res, next) => next(), log: quiet }));
    const res = await request(app).post('/internal/documents').set(headers({ 'X-Actor-User-Id': USER })).send({ title: 'Post-mortem', content: '# body', docType: 'postmortem', ticketId: 'TKT-1', workflowId: 'wf-1', tenant_id: 'evil' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ id: DOC_ID, url: `/api/docs/tenant-documents/${DOC_ID}` });
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toMatch(/INSERT INTO tenant_documents/);
    expect(params).toEqual([T1, 'Post-mortem', 'postmortem', '# body', 'TKT-1', 'wf-1', null, USER]);
    expect((await request(app).post('/internal/documents').send({ title: 'x', content: 'y' })).status).toBe(401);
    expect((await request(app).post('/internal/documents').set(headers()).send({ title: '', content: 'y' })).status).toBe(400);
    expect((await request(app).post('/internal/documents').set(headers()).send({ title: 'x', content: 'y', docType: 'poem' })).status).toBe(400);
  });

  it('staff read is tenant scoped and validates the id', async () => {
    const pool = { query: vi.fn(async (sql, p) => (/WHERE id = \$1 AND tenant_id = \$2/.test(sql) ? { rows: p[1] === T1 ? [{ id: DOC_ID, title: 'T', content: 'c' }] : [] } : { rows: [{ id: DOC_ID, title: 'T' }] })) };
    const auth = (req, res, next) => { req.user = { tenantId: T1, role: 'agent' }; next(); };
    const app = appWith(createTenantDocumentRoutes({ pool, authenticate: auth, log: quiet }));
    expect((await request(app).get('/api/docs/tenant-documents')).body.data.documents).toHaveLength(1);
    expect(pool.query.mock.calls[0][1]).toEqual([T1]);
    await request(app).get('/api/docs/tenant-documents?ticketId=TKT-1');
    expect(pool.query.mock.calls[1][1]).toEqual([T1, 'TKT-1']);
    expect((await request(app).get(`/api/docs/tenant-documents/${DOC_ID}`)).body.data.content).toBe('c');
    expect((await request(app).get('/api/docs/tenant-documents/not-a-uuid')).status).toBe(400);
    const other = appWith(createTenantDocumentRoutes({ pool, authenticate: (req, res, next) => { req.user = { tenantId: '10000000-0000-0000-0000-000000000002' }; next(); }, log: quiet }));
    expect((await request(other).get(`/api/docs/tenant-documents/${DOC_ID}`)).status).toBe(404);
  });

  it('parseDocument limits size and type', () => {
    expect(parseDocument({ title: 'a', content: 'b' }).value.docType).toBe('report');
    expect(parseDocument({ title: 'a', content: 'x'.repeat(200_001) }).error).toMatch(/too long/);
    expect(parseDocument({ title: 'a'.repeat(256), content: 'b' }).error).toMatch(/title is too long/);
  });
});
