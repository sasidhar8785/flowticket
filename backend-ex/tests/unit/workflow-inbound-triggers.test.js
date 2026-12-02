import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createInboundRouter, createWindowLimiter, generateWebhookSecret, triggerTypeOfDefinition } from '../../microservices/workflow-service/workflowInboundRoutes.js';
import { TRIGGER_TYPES, isKnownTriggerType } from '../../microservices/workflow-service/triggerTypes.js';
import { signWebhookBody } from '../../shared/webhook-signature.js';
import { seal, open, isSecretBoxConfigured } from '../../shared/secret-box.js';
import { generateApiKey, requiredScope, scopeAllows, API_KEY_SCOPES, createApiKeyMiddleware, keyPrefix } from '../../shared/api-key-auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import jwt from 'jsonwebtoken';

process.env.INTEGRATION_ENCRYPTION_KEY = process.env.INTEGRATION_ENCRYPTION_KEY || 'unit-test-encryption-key-unit-test-key';

const T1 = '10000000-0000-0000-0000-000000000001';
const T2 = '10000000-0000-0000-0000-000000000002';
const WF_HOOK = '30000000-0000-4000-8000-000000000001';
const WF_API = '30000000-0000-4000-8000-000000000002';
const WF_OTHER_TENANT = '30000000-0000-4000-8000-000000000003';
const WF_DRAFT = '30000000-0000-4000-8000-000000000004';

function harness({ now = () => Date.now() } = {}) {
  const workflows = new Map([
    [WF_HOOK, { id: WF_HOOK, tenant_id: T1, name: 'hook', status: 'active', is_active: true, definition: { triggerType: 'webhook', nodes: [] } }],
    [WF_API, { id: WF_API, tenant_id: T1, name: 'api', status: 'active', is_active: true, definition: { nodes: [{ id: 't', type: 'trigger', data: { config: { triggerType: 'api_call' } } }] } }],
    [WF_OTHER_TENANT, { id: WF_OTHER_TENANT, tenant_id: T2, name: 'other', status: 'active', is_active: true, definition: { triggerType: 'api_call' } }],
    [WF_DRAFT, { id: WF_DRAFT, tenant_id: T1, name: 'draft', status: 'draft', is_active: true, definition: { triggerType: 'webhook' } }]
  ]);
  const webhooks = new Map();
  const settings = new Map();
  const db = {
    query: vi.fn(async (sql, params = []) => {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (/^SELECT id, tenant_id, name, status, is_active, definition FROM workflows/.test(q)) {
        const w = workflows.get(params[0]);
        return { rows: w && w.tenant_id === params[1] ? [w] : [] };
      }
      if (/^SELECT secret_preview/.test(q)) {
        const h = webhooks.get(params[0]);
        return { rows: h && h.tenant_id === params[1] ? [{ secret_preview: h.secret_preview, rotated_at: h.rotated_at, last_delivery_at: h.last_delivery_at, delivery_count: h.delivery_count }] : [] };
      }
      if (/^INSERT INTO workflow_webhooks/.test(q)) {
        webhooks.set(params[0], { tenant_id: params[1], secret_sealed: params[2], secret_preview: params[3], rotated_at: new Date().toISOString(), delivery_count: 0 });
        return { rows: [] };
      }
      if (/FROM workflow_webhooks h JOIN workflows w/.test(q)) {
        const h = webhooks.get(params[0]);
        const w = workflows.get(params[0]);
        return { rows: h && w ? [{ secret_sealed: h.secret_sealed, ...w }] : [] };
      }
      if (/^UPDATE workflow_webhooks SET last_delivery_at/.test(q)) { webhooks.get(params[0]).delivery_count += 1; return { rows: [] }; }
      throw new Error(`unexpected SQL: ${q}`);
    })
  };
  const executionService = {
    executeWorkflow: vi.fn(async (id, context, tenantId) => {
      if (context.ticket?.id === 'MISSING') throw new Error('Ticket MISSING not found in this tenant');
      if (context.payload?.explode) throw Object.assign(new Error('node blew up'), { executionId: 'exec-failed' });
      return { success: true, executionId: 'exec-1', status: 'completed', result: { id, tenantId } };
    })
  };
  const tenantSettings = {
    get: vi.fn(async (t) => settings.get(t) || {}),
    set: vi.fn(async (t, patch) => settings.set(t, { ...(settings.get(t) || {}), ...patch }))
  };
  const authenticateToken = (req, res, next) => {
    const raw = req.header('x-test-user');
    if (!raw) return res.status(401).json({ success: false, error: 'no token' });
    req.user = JSON.parse(raw);
    next();
  };
  const app = express();
  app.use(express.json({ limit: '10mb', verify: (req, _res, buf) => { if (req.url.startsWith('/hooks/')) req.rawBody = buf.toString('utf8'); } }));
  app.use(createInboundRouter({
    db, executionService, authenticateToken, tenantSettings,
    secretBox: { seal, open, isConfigured: isSecretBoxConfigured },
    publicBaseUrl: 'https://helpdesk.example.com', now, log: { error() {}, info() {}, warn() {} }
  }));
  return { app, db, executionService, tenantSettings, webhooks, settings };
}

const staff = (tenantId = T1, extra = {}) => JSON.stringify({ userId: 'u1', id: 'u1', tenantId, role: 'agent', ...extra });
const admin = (tenantId = T1) => JSON.stringify({ userId: 'u2', id: 'u2', tenantId, role: 'tenant_admin' });

async function createSecret(h, id = WF_HOOK) {
  const res = await request(h.app).post(`/workflows/${id}/webhook/rotate`).set('x-test-user', admin());
  return res;
}

function signedPost(h, id, body, { secret, ts = Math.floor(Date.now() / 1000), raw } = {}) {
  const text = raw ?? JSON.stringify(body);
  const { timestamp, signature } = signWebhookBody(text, secret, ts);
  return request(h.app).post(`/hooks/${id}`).set('Content-Type', 'application/json').set('X-Webhook-Timestamp', timestamp).set('X-Webhook-Signature', signature).send(text);
}

describe('webhook trigger: secret management', () => {
  it('creates a secret shown once, stores it encrypted, and never returns it again', async () => {
    const h = harness();
    const before = await request(h.app).get(`/workflows/${WF_HOOK}/webhook`).set('x-test-user', staff());
    expect(before.body.data).toMatchObject({ hasSecret: false, triggerConfigured: true, active: true, path: `/api/workflow-hooks/${WF_HOOK}`, url: `https://helpdesk.example.com/api/workflow-hooks/${WF_HOOK}` });
    const rotated = await createSecret(h);
    expect(rotated.status).toBe(200);
    const { secret, secretPreview } = rotated.body.data;
    expect(secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    const stored = h.webhooks.get(WF_HOOK);
    expect(stored.secret_sealed).toMatch(/^v1:/);
    expect(stored.secret_sealed).not.toContain(secret.slice(8, 30));
    expect(open(stored.secret_sealed, WF_HOOK)).toBe(secret);
    expect(() => open(stored.secret_sealed, WF_API)).toThrow(); // bound to the workflow id
    const info = await request(h.app).get(`/workflows/${WF_HOOK}/webhook`).set('x-test-user', staff());
    expect(info.body.data).toMatchObject({ hasSecret: true, secretPreview });
    expect(JSON.stringify(info.body)).not.toContain(secret);
    const again = await createSecret(h);
    expect(again.body.data.secret).not.toBe(secret);
  });

  it('only admins rotate; other tenants and bad ids are rejected', async () => {
    const h = harness();
    expect((await request(h.app).post(`/workflows/${WF_HOOK}/webhook/rotate`).set('x-test-user', staff())).status).toBe(403);
    expect((await request(h.app).post(`/workflows/${WF_OTHER_TENANT}/webhook/rotate`).set('x-test-user', admin())).status).toBe(404);
    expect((await request(h.app).post('/workflows/not-a-uuid/webhook/rotate').set('x-test-user', admin())).status).toBe(400);
    expect((await request(h.app).get(`/workflows/${WF_OTHER_TENANT}/webhook`).set('x-test-user', staff())).status).toBe(404);
  });
});

describe('webhook trigger: signed delivery', () => {
  let h; let secret;
  beforeEach(async () => { h = harness(); secret = (await createSecret(h)).body.data.secret; });

  it('starts the real engine with payload, trigger and ticket', async () => {
    const res = await signedPost(h, WF_HOOK, { event: 'deploy', ticketId: 'TICK-9', n: 3 }, { secret });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, executionId: 'exec-1', status: 'completed' });
    expect(h.executionService.executeWorkflow).toHaveBeenCalledWith(WF_HOOK, { trigger: 'webhook', payload: { event: 'deploy', ticketId: 'TICK-9', n: 3 }, ticket: { id: 'TICK-9' } }, T1);
    expect(h.webhooks.get(WF_HOOK).delivery_count).toBe(1);
  });

  it('accepts an empty body signed over the empty string', async () => {
    const { timestamp, signature } = signWebhookBody('', secret);
    const res = await request(h.app).post(`/hooks/${WF_HOOK}`).set('X-Webhook-Timestamp', timestamp).set('X-Webhook-Signature', signature);
    expect(res.status).toBe(200);
  });

  it('rejects missing, wrong, tampered and stale signatures with the same 401, and never runs the workflow', async () => {
    const wrongSecret = await signedPost(h, WF_HOOK, { a: 1 }, { secret: 'whsec_wrong' });
    const tampered = signWebhookBody(JSON.stringify({ a: 1 }), secret);
    const tamperedRes = await request(h.app).post(`/hooks/${WF_HOOK}`).set('Content-Type', 'application/json').set('X-Webhook-Timestamp', tampered.timestamp).set('X-Webhook-Signature', tampered.signature).send(JSON.stringify({ a: 2 }));
    const stale = await signedPost(h, WF_HOOK, { a: 1 }, { secret, ts: Math.floor(Date.now() / 1000) - 3600 });
    const none = await request(h.app).post(`/hooks/${WF_HOOK}`).send({ a: 1 });
    const unknown = await signedPost(h, '30000000-0000-4000-8000-0000000000ff', { a: 1 }, { secret });
    const badId = await request(h.app).post('/hooks/not-a-uuid').send({});
    const noSecretYet = await signedPost(h, WF_API, { a: 1 }, { secret });
    for (const r of [wrongSecret, tamperedRes, stale, none, unknown, badId, noSecretYet]) {
      expect(r.status).toBe(401);
      expect(r.body.code).toBe('INVALID_SIGNATURE');
    }
    expect(h.executionService.executeWorkflow).not.toHaveBeenCalled();
  });

  it('refuses an exact replay inside the window', async () => {
    const text = JSON.stringify({ a: 1 });
    const { timestamp, signature } = signWebhookBody(text, secret);
    const send = () => request(h.app).post(`/hooks/${WF_HOOK}`).set('Content-Type', 'application/json').set('X-Webhook-Timestamp', timestamp).set('X-Webhook-Signature', signature).send(text);
    expect((await send()).status).toBe(200);
    const second = await send();
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('REPLAY');
    expect(h.executionService.executeWorkflow).toHaveBeenCalledTimes(1);
  });

  it('honours the active flag and the trigger type, and validates the body', async () => {
    h.webhooks.set(WF_DRAFT, { ...h.webhooks.get(WF_HOOK), secret_sealed: seal(secret, WF_DRAFT) });
    const draft = await signedPost(h, WF_DRAFT, {}, { secret });
    expect(draft.status).toBe(409);
    expect(draft.body.code).toBe('WORKFLOW_INACTIVE');

    h.webhooks.set(WF_API, { tenant_id: T1, secret_sealed: seal(secret, WF_API), secret_preview: 'whsec_x', delivery_count: 0 });
    const wrong = await signedPost(h, WF_API, {}, { secret });
    expect(wrong.status).toBe(409);
    expect(wrong.body.code).toBe('WRONG_TRIGGER');

    const badTicket = await signedPost(h, WF_HOOK, { ticketId: '../etc' }, { secret });
    expect(badTicket.status).toBe(400);
    const missingTicket = await signedPost(h, WF_HOOK, { ticketId: 'MISSING' }, { secret });
    expect(missingTicket.status).toBe(404);
    const array = await signedPost(h, WF_HOOK, null, { secret, raw: '[1,2]' });
    expect(array.status).toBe(400);
    const failing = await signedPost(h, WF_HOOK, { explode: true }, { secret });
    expect(failing.status).toBe(422);
    expect(failing.body).toMatchObject({ success: false, status: 'failed', executionId: 'exec-failed' });
  });

  it('is tenant scoped: the engine always runs with the workflow row tenant', async () => {
    await signedPost(h, WF_HOOK, {}, { secret });
    expect(h.executionService.executeWorkflow.mock.calls[0][2]).toBe(T1);
  });

  it('rate limits and caps the body', async () => {
    const limiter = createWindowLimiter({ windowMs: 1000, max: 2, now: () => 0 });
    expect([limiter('k'), limiter('k'), limiter('k')]).toEqual([true, true, false]);
    const big = await request(h.app).post(`/hooks/${WF_HOOK}`).set('Content-Type', 'application/json').send(JSON.stringify({ pad: 'x'.repeat(300 * 1024) }));
    expect(big.status).toBe(413);
  });
});

describe('api_call trigger: POST /workflows/:id/trigger', () => {
  it('starts the workflow for a staff caller with payload and ticket', async () => {
    const h = harness();
    const res = await request(h.app).post(`/workflows/${WF_API}/trigger`).set('x-test-user', staff()).send({ ticketId: 'TICK-1', payload: { k: 'v' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, executionId: 'exec-1', status: 'completed' });
    expect(h.executionService.executeWorkflow).toHaveBeenCalledWith(WF_API, { trigger: 'api_call', payload: { k: 'v' }, ticket: { id: 'TICK-1' } }, T1);
  });

  it('works with no body at all', async () => {
    const h = harness();
    expect((await request(h.app).post(`/workflows/${WF_API}/trigger`).set('x-test-user', staff())).status).toBe(200);
  });

  it('refuses viewers, other tenants, wrong trigger types, inactive workflows and bad input', async () => {
    const h = harness();
    expect((await request(h.app).post(`/workflows/${WF_API}/trigger`).send({})).status).toBe(401);
    expect((await request(h.app).post(`/workflows/${WF_API}/trigger`).set('x-test-user', JSON.stringify({ tenantId: T1, role: 'viewer' })).send({})).status).toBe(403);
    expect((await request(h.app).post(`/workflows/${WF_OTHER_TENANT}/trigger`).set('x-test-user', staff()).send({})).status).toBe(404);
    const wrong = await request(h.app).post(`/workflows/${WF_HOOK}/trigger`).set('x-test-user', staff()).send({});
    expect(wrong.status).toBe(409);
    expect(wrong.body.code).toBe('WRONG_TRIGGER');
    h.db.query.mockClear();
    h.executionService.executeWorkflow.mockClear();
    expect((await request(h.app).post('/workflows/nope/trigger').set('x-test-user', staff()).send({})).status).toBe(400);
    expect((await request(h.app).post(`/workflows/${WF_API}/trigger`).set('x-test-user', staff()).send({ payload: [1] })).status).toBe(400);
    expect((await request(h.app).post(`/workflows/${WF_API}/trigger`).set('x-test-user', staff()).send({ ticketId: 'a b' })).status).toBe(400);
    expect((await request(h.app).post(`/workflows/${WF_API}/trigger`).set('x-test-user', staff()).send({ ticketId: 'MISSING' })).status).toBe(404);
    expect(h.executionService.executeWorkflow).toHaveBeenCalledTimes(1); // only the MISSING ticket one got as far as the engine
  });

  it('an API key token needs the workflows:run scope', async () => {
    const h = harness();
    const bad = await request(h.app).post(`/workflows/${WF_API}/trigger`).set('x-test-user', staff(T1, { authType: 'api_key', scopes: ['tickets:write'] })).send({});
    expect(bad.status).toBe(403);
    expect(bad.body.code).toBe('API_KEY_SCOPE');
    const ok = await request(h.app).post(`/workflows/${WF_API}/trigger`).set('x-test-user', staff(T1, { authType: 'api_key', scopes: ['workflows:run'] })).send({});
    expect(ok.status).toBe(200);
  });
});

describe('tenant workflow settings', () => {
  it('reads and writes customScriptsEnabled (admin only, per tenant, boolean only)', async () => {
    const h = harness();
    expect((await request(h.app).get('/workflows/settings').set('x-test-user', staff())).body.data).toEqual({ customScriptsEnabled: false, escalationLevels: {} });
    expect((await request(h.app).put('/workflows/settings').set('x-test-user', staff()).send({ customScriptsEnabled: true })).status).toBe(403);
    expect((await request(h.app).put('/workflows/settings').set('x-test-user', admin()).send({ customScriptsEnabled: 'yes' })).status).toBe(400);
    const on = await request(h.app).put('/workflows/settings').set('x-test-user', admin()).send({ customScriptsEnabled: true });
    expect(on.body.data).toEqual({ customScriptsEnabled: true, escalationLevels: {} });
    expect((await request(h.app).get('/workflows/settings').set('x-test-user', staff())).body.data.customScriptsEnabled).toBe(true);
    expect((await request(h.app).get('/workflows/settings').set('x-test-user', staff(T2))).body.data.customScriptsEnabled).toBe(false);
    expect(h.settings.get(T1)).toEqual({ workflowCustomScriptsEnabled: true });
  });

  it('stores escalation level mappings (admin only, validated) next to the scripts switch', async () => {
    const h = harness();
    const put = (body, user = admin()) => request(h.app).put('/workflows/settings').set('x-test-user', user).send(body);
    expect((await put({ escalationLevels: { L2: 'lead@t1.test' } }, staff())).status).toBe(403);
    expect((await put({})).status).toBe(400);
    expect((await put({ escalationLevels: { L9: 'a@b.co' } })).status).toBe(400);
    expect((await put({ escalationLevels: { L1: 'not an address' } })).status).toBe(400);
    expect((await put({ escalationLevels: { L1: ['a@b.co', 'b@b.co', 'c@b.co', 'd@b.co', 'e@b.co', 'f@b.co'] } })).status).toBe(400);
    const ok = await put({ escalationLevels: { L1: 'team_manager', L2: ['mgr@t1.test', 'role:tenant_admin'], L3: '' } });
    expect(ok.status).toBe(200);
    expect(ok.body.data.escalationLevels).toEqual({ L1: ['team_manager'], L2: ['mgr@t1.test', 'role:tenant_admin'] });
    expect(h.settings.get(T1).workflowCustomScriptsEnabled).toBeUndefined(); // the scripts switch is untouched
  });

  it('lists the trigger types, including webhook and api_call', async () => {
    const h = harness();
    const res = await request(h.app).get('/workflows/trigger-types').set('x-test-user', staff());
    expect(res.body.data.map((t) => t.value)).toEqual(expect.arrayContaining(['ticket_created', 'schedule', 'manual', 'webhook', 'api_call']));
    expect(isKnownTriggerType('webhook')).toBe(true);
    expect(isKnownTriggerType('carrier_pigeon')).toBe(false);
    expect(TRIGGER_TYPES.every((t) => t.kind)).toBe(true);
  });
});

describe('helpers and wiring', () => {
  it('reads the trigger type from definition.triggerType or the trigger node', () => {
    expect(triggerTypeOfDefinition({ triggerType: 'webhook' })).toBe('webhook');
    expect(triggerTypeOfDefinition(JSON.stringify({ nodes: [{ type: 'trigger', data: { config: { triggerType: 'api_call' } } }] }))).toBe('api_call');
    expect(triggerTypeOfDefinition(null)).toBe('');
    expect(generateWebhookSecret()).toMatch(/^whsec_[0-9a-f]{64}$/);
  });

  it('permission matrix: new routes are classified, the webhook is public, rotate and settings writes are admin', () => {
    const rules = servicePermissions.rulesFor('workflow-service');
    const find = (m, p) => rules.find((r) => r[0] === m && r[1] === p)?.[2];
    expect(find('POST', '/hooks/:workflowId')).toBe('public');
    expect(find('POST', '/workflows/:id/trigger')).toBe('staff');
    expect(find('POST', '/workflows/:id/webhook/rotate')).toBe('admin');
    expect(find('GET', '/workflows/:id/webhook')).toBe('staff');
    expect(find('PUT', '/workflows/settings')).toBe('admin');
    expect(find('GET', '/workflows/settings')).toBe('staff');
    // /workflows/settings must be matched before /workflows/:id (first match wins)
    const idx = (m, p) => rules.findIndex((r) => r[0] === m && r[1] === p);
    expect(idx('GET', '/workflows/settings')).toBeLessThan(idx('GET', '/workflows/:id'));
    expect(idx('PUT', '/workflows/settings')).toBeLessThan(idx('PUT', '/workflows/:id'));
  });
});

describe('API key scope workflows:run', () => {
  const SECRET = 'unit-test-secret-unit-test-secret-0123456789';
  const key = generateApiKey();
  const row = (scopes) => ({ id: 'k1', tenant_id: T1, name: 'ci', scopes, ip_whitelist: [], created_by: 'aaaaaaaa-0000-4000-8000-000000000001', key_prefix: keyPrefix(key) });
  const make = (rows) => createApiKeyMiddleware({ pool: { query: vi.fn(async (sql) => (/FROM api_keys/.test(sql) ? { rows } : { rows: [] })) }, jwt, secret: SECRET, log: { error() {} } });
  const run = async (mw, req) => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    const next = vi.fn();
    await mw(req, res, next);
    return { res, next };
  };
  const req = (method, url) => ({ method, originalUrl: url, headers: { 'x-api-key': key }, ip: '203.0.113.9' });

  it('exists and maps only POST /api/workflows/<uuid>/trigger to it', () => {
    expect(API_KEY_SCOPES).toContain('workflows:run');
    expect(requiredScope('POST', `/api/workflows/${WF_API}/trigger`)).toBe('workflows:run');
    expect(requiredScope('POST', `/api/workflows/${WF_API}/trigger/`)).toBe('workflows:run');
    expect(requiredScope('GET', `/api/workflows/${WF_API}/trigger`)).toBeNull();
    expect(requiredScope('POST', `/api/workflows/${WF_API}`)).toBeNull();
    expect(requiredScope('POST', '/api/workflows')).toBeNull();
    expect(requiredScope('POST', `/api/workflows/${WF_API}/execute`)).toBeNull();
    expect(requiredScope('POST', `/api/workflows/${WF_API}/webhook/rotate`)).toBeNull();
    expect(requiredScope('POST', '/api/workflows/../tickets/trigger')).toBeNull();
    expect(scopeAllows(['tickets:write'], 'workflows:run')).toBe(false);
    expect(scopeAllows(['workflows:run'], 'workflows:run')).toBe(true);
    expect(scopeAllows(['workflows:run'], 'tickets:read')).toBe(false);
  });

  it('lets a key with the scope reach the trigger route as an agent token carrying its scopes, and nothing else', async () => {
    const mw = make([row(['workflows:run'])]);
    const r = req('POST', `/api/workflows/${WF_API}/trigger`);
    const ok = await run(mw, r);
    expect(ok.next).toHaveBeenCalled();
    const claims = jwt.verify(r.headers.authorization.replace('Bearer ', ''), SECRET, { algorithms: ['HS256'] });
    expect(claims).toMatchObject({ role: 'agent', tenantId: T1, authType: 'api_key', scopes: ['workflows:run'] });

    for (const [method, url] of [['POST', `/api/workflows/${WF_API}/execute`], ['POST', '/api/workflows'], ['GET', '/api/tickets'], ['POST', '/api/tickets']]) {
      const denied = await run(mw, req(method, url));
      expect(denied.next, `${method} ${url}`).not.toHaveBeenCalled();
      expect(denied.res.statusCode).toBe(403);
    }
  });

  it('a tickets-only key cannot trigger workflows, and a workflows-only key cannot read tickets', async () => {
    const ticketsOnly = await run(make([row(['tickets:read', 'tickets:write'])]), req('POST', `/api/workflows/${WF_API}/trigger`));
    expect(ticketsOnly.next).not.toHaveBeenCalled();
    expect(ticketsOnly.res.body.message).toMatch(/workflows:run/);
    const runOnly = await run(make([row(['workflows:run'])]), req('GET', '/api/tickets'));
    expect(runOnly.next).not.toHaveBeenCalled();
    expect(runOnly.res.statusCode).toBe(403);
  });
});
