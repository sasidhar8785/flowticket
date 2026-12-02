import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = JWT_SECRET;

const TENANT = '10000000-0000-0000-0000-000000000001';
const OTHER_TENANT = '20000000-0000-0000-0000-000000000002';
const env = { INTEGRATION_ENCRYPTION_KEY: 'c'.repeat(64) };

const serviceEnv = { ...env, SERVICE_KEY: 's'.repeat(40) };
const token = (role = 'tenant_admin', tenantId = TENANT) =>
  jwt.sign({ userId: 'user-1', tenantId, role, email: 'a@b.co' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });

/** Minimal in-memory stand-in for the three integration tables. */
function fakePool() {
  const creds = [];
  const logs = [];
  const settings = []; // { tenant_id, integration_name, settings }
  const activities = [];
  const tickets = [{ id: 'TICK-7', title: 'VPN down', description: 'Cannot connect', status: 'open', priority: 'high', category: 'Network', requester_email: 'r@x.co', requester_name: 'Rita', tenant_id: '10000000-0000-0000-0000-000000000001' }];
  const query = vi.fn(async (sql, params = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('BEGIN') || q.startsWith('COMMIT') || q.startsWith('ROLLBACK')) return { rows: [], rowCount: 0 };
    if (q.startsWith('SELECT DISTINCT ON')) {
      return { rows: creds.filter((c) => c.tenant_id === params[0] && c.is_active).map((c) => ({ ...c })) };
    }
    if (q.startsWith('SELECT id, encrypted_credentials')) {
      const rows = creds.filter((c) => c.integration_name === params[0] && c.tenant_id === params[1] && c.is_active);
      return { rows: rows.slice(-1) };
    }
    if (q.startsWith('UPDATE integration_credentials')) {
      let n = 0;
      creds.forEach((c) => {
        if (c.integration_name === params[0] && c.tenant_id === params[1] && c.is_active) { c.is_active = false; n++; }
      });
      return { rows: [], rowCount: n };
    }
    if (q.startsWith('INSERT INTO integration_credentials')) {
      const row = { id: `cred-${creds.length + 1}`, integration_name: params[0], encrypted_credentials: params[2], tenant_id: params[4], is_active: true, created_at: new Date() };
      creds.push(row);
      return { rows: [row] };
    }
    if (q.startsWith('UPDATE external_api_rate_limits')) return { rows: [], rowCount: 0 };
    if (q.startsWith('INSERT INTO external_api_rate_limits')) return { rows: [], rowCount: 1 };
    if (q.startsWith('SELECT check_api_rate_limit')) return { rows: [{ allowed: true }] };
    if (q.startsWith('INSERT INTO integration_usage_log')) { logs.push(params); return { rows: [] }; }
    if (q.startsWith('SELECT integration_name, settings FROM integration_settings')) {
      return { rows: settings.filter((x) => x.tenant_id === params[0]) };
    }
    if (q.startsWith('INSERT INTO integration_settings')) {
      const i = settings.findIndex((x) => x.tenant_id === params[0] && x.integration_name === params[1]);
      const row = { tenant_id: params[0], integration_name: params[1], settings: JSON.parse(params[2]) };
      if (i >= 0) settings[i] = row; else settings.push(row);
      return { rows: [] };
    }
    if (q.startsWith('SELECT DISTINCT integration_name FROM integration_credentials')) {
      return { rows: [...new Set(creds.filter((c) => c.tenant_id === params[0] && c.is_active).map((c) => c.integration_name))].map((integration_name) => ({ integration_name })) };
    }
    if (q.includes('FROM tickets WHERE id = $1 AND tenant_id = $2')) {
      return { rows: tickets.filter((t) => t.id === params[0] && t.tenant_id === params[1]) };
    }
    if (q.startsWith('INSERT INTO ticket_activities')) { activities.push({ ticket_id: params[0], user_id: params[1], action: params[2], details: JSON.parse(params[3]) }); return { rows: [] }; }
    if (q.startsWith('SELECT details, created_at FROM ticket_activities')) {
      return { rows: activities.filter((a) => a.ticket_id === params[0]).map((a) => ({ details: a.details, created_at: new Date() })) };
    }
    if (q.startsWith('SELECT 1 FROM ticket_activities')) {
      return { rows: activities.filter((a) => a.ticket_id === params[0] && a.details.provider === params[1] && a.details.action === params[2]) };
    }
    if (q.startsWith('SELECT operation_type, status')) return { rows: logs.map((l) => ({ operation_type: l[1], status: l[4] })) };
    throw new Error(`unexpected SQL: ${q}`);
  });
  return { query, connect: async () => ({ query, release() {} }), creds, logs, settings, activities, tickets };
}

let createApp;
beforeAll(async () => {
  ({ createApp } = await import('../../microservices/integration-engine/app.js'));
});

describe('integration-engine API', () => {
  let pool;
  let ctx;
  let app;

  beforeEach(() => {
    pool = fakePool();
    ctx = {
      request: vi.fn().mockResolvedValue({ status: 200, data: { ok: true, team: 'Acme', user: 'bot' } }),
      userUrlRequest: vi.fn().mockResolvedValue({ status: 202, data: '' }),
      assertUrl: vi.fn().mockResolvedValue(undefined)
    };
    app = createApp({ pool, ctx, env, metrics: false });
  });

  it('requires authentication', async () => {
    await request(app).get('/api/v2/integrations').expect(401);
  });

  it('lists every provider as not_configured before anything is connected', async () => {
    const res = await request(app).get('/api/v2/integrations').set('Authorization', `Bearer ${token()}`).expect(200);
    expect(res.body.data.map((d) => d.id)).toContain('slack');
    expect(res.body.data.every((d) => d.status === 'not_configured')).toBe(true);
  });

  it('reports "unavailable" instead of fake success when no encryption key is configured', async () => {
    const noKey = createApp({ pool, ctx, env: {}, metrics: false });
    const list = await request(noKey).get('/api/v2/integrations').set('Authorization', `Bearer ${token()}`).expect(200);
    expect(list.body.data.every((d) => d.status === 'unavailable')).toBe(true);
    await request(noKey).put('/api/v2/integrations/slack').set('Authorization', `Bearer ${token()}`)
      .send({ credentials: { token: 'xoxb-1', channel: '#x' } }).expect(503);
  });

  it('connects an integration, stores ciphertext, and never returns secrets', async () => {
    const res = await request(app).put('/api/v2/integrations/slack').set('Authorization', `Bearer ${token()}`)
      .send({ credentials: { token: 'xoxb-super-secret', channel: '#support' } }).expect(201);
    expect(res.body.status).toBe('connected');
    expect(res.body.secretFields).toEqual(['token']);
    expect(JSON.stringify(res.body)).not.toContain('xoxb-super-secret');
    expect(pool.creds[0].encrypted_credentials).not.toContain('xoxb-super-secret');

    const list = await request(app).get('/api/v2/integrations').set('Authorization', `Bearer ${token()}`).expect(200);
    const slack = list.body.data.find((d) => d.id === 'slack');
    expect(slack.status).toBe('connected');
    expect(slack.config).toEqual({ channel: '#support' });
    expect(JSON.stringify(list.body)).not.toContain('xoxb-super-secret');
  });

  it('isolates tenants', async () => {
    await request(app).put('/api/v2/integrations/slack').set('Authorization', `Bearer ${token()}`)
      .send({ credentials: { token: 'xoxb-1', channel: '#x' } }).expect(201);
    const other = await request(app).get('/api/v2/integrations').set('Authorization', `Bearer ${token('tenant_admin', OTHER_TENANT)}`).expect(200);
    expect(other.body.data.find((d) => d.id === 'slack').status).toBe('not_configured');
    await request(app).post('/api/v2/integrations/slack/execute').set('Authorization', `Bearer ${token('tenant_admin', OTHER_TENANT)}`)
      .send({ operation: 'sendMessage', data: { message: 'x' } }).expect(404);
  });

  it('requires an admin role to change or test integrations', async () => {
    await request(app).put('/api/v2/integrations/slack').set('Authorization', `Bearer ${token('viewer')}`)
      .send({ credentials: { token: 'xoxb-1', channel: '#x' } }).expect(403);
    await request(app).post('/api/v2/integrations/slack/test').set('Authorization', `Bearer ${token('viewer')}`).send({}).expect(403);
  });

  it('validates input and rejects unknown integrations', async () => {
    await request(app).put('/api/v2/integrations/slack').set('Authorization', `Bearer ${token()}`)
      .send({ credentials: { token: 'not-a-bot-token', channel: '#x' } }).expect(400);
    await request(app).put('/api/v2/integrations/nope').set('Authorization', `Bearer ${token()}`).send({ credentials: {} }).expect(404);
    await request(app).put('/api/v2/integrations/teams').set('Authorization', `Bearer ${token()}`)
      .send({ credentials: { webhook_url: 'https://evil.example.com/x' } }).expect(400);
  });

  it('test connection really calls the vendor and reports failure inline', async () => {
    const ok = await request(app).post('/api/v2/integrations/slack/test').set('Authorization', `Bearer ${token()}`)
      .send({ credentials: { token: 'xoxb-1', channel: '#x' } }).expect(200);
    expect(ok.body).toMatchObject({ success: true, status: 'connected', tested: 'submitted' });
    expect(ctx.request).toHaveBeenCalledTimes(1);
    expect(ctx.request.mock.calls[0][0].url).toBe('https://slack.com/api/auth.test');

    ctx.request.mockResolvedValueOnce({ status: 200, data: { ok: false, error: 'invalid_auth' } });
    const bad = await request(app).post('/api/v2/integrations/slack/test').set('Authorization', `Bearer ${token()}`)
      .send({ credentials: { token: 'xoxb-1', channel: '#x' } }).expect(200);
    expect(bad.body.success).toBe(false);
    expect(bad.body.error).toMatch(/invalid_auth/);
  });

  it('test connection on an unconfigured integration is a 404 not_configured, not success', async () => {
    const res = await request(app).post('/api/v2/integrations/github/test').set('Authorization', `Bearer ${token()}`).send({}).expect(404);
    expect(res.body.status).toBe('not_configured');
    expect(ctx.request).not.toHaveBeenCalled();
  });

  it('executes operations with decrypted stored credentials and rejects unsupported operations', async () => {
    await request(app).put('/api/v2/integrations/slack').set('Authorization', `Bearer ${token()}`)
      .send({ credentials: { token: 'xoxb-1', channel: '#support' } }).expect(201);
    ctx.request.mockClear();
    const res = await request(app).post('/api/v2/integrations/slack/execute').set('Authorization', `Bearer ${token()}`)
      .send({ operation: 'sendMessage', data: { message: 'hello' } }).expect(200);
    expect(res.body.success).toBe(true);
    expect(ctx.request.mock.calls[0][0].headers.Authorization).toBe('Bearer xoxb-1');
    await request(app).post('/api/v2/integrations/slack/execute').set('Authorization', `Bearer ${token()}`)
      .send({ operation: 'constructor' }).expect(400);
    // usage log never stores the message body
    expect(JSON.stringify(pool.logs)).not.toContain('hello');
  });

  it('disconnect deactivates the integration', async () => {
    await request(app).put('/api/v2/integrations/slack').set('Authorization', `Bearer ${token()}`)
      .send({ credentials: { token: 'xoxb-1', channel: '#x' } }).expect(201);
    const del = await request(app).delete('/api/v2/integrations/slack').set('Authorization', `Bearer ${token()}`).expect(200);
    expect(del.body).toMatchObject({ status: 'not_configured', disconnected: true });
    await request(app).post('/api/v2/integrations/slack/execute').set('Authorization', `Bearer ${token()}`)
      .send({ operation: 'sendMessage', data: { message: 'x' } }).expect(404);
  });
});

describe('integration-engine settings, ticket actions and events', () => {
  let pool;
  let ctx;
  let app;
  const auth = (role = 'tenant_admin') => ({ Authorization: `Bearer ${token(role)}` });

  beforeEach(() => {
    pool = fakePool();
    ctx = {
      request: vi.fn().mockResolvedValue({ status: 201, data: { key: 'ACME-9', ok: true, ts: '1.2', channel: 'C1' } }),
      userUrlRequest: vi.fn().mockResolvedValue({ status: 200, data: 'ok' }),
      assertUrl: vi.fn().mockResolvedValue(undefined)
    };
    app = createApp({ pool, ctx, env: serviceEnv, metrics: false });
  });

  const connectJira = () =>
    request(app).put('/api/v2/integrations/jira').set(auth()).send({ credentials: { domain: 'acme', email: 'me@acme.com', api_token: 'tok' } }).expect(201);

  it('lists the full catalog with categories and per-provider metadata', async () => {
    const res = await request(app).get('/api/v2/integrations').set(auth()).expect(200);
    const ids = res.body.data.map((d) => d.id);
    for (const id of ['slack', 'teams', 'github', 'jira', 'twilio', 'sendgrid', 'zapier', 'discord', 'pagerduty', 'servicenow', 'salesforce', 'zendesk', 'confluence', 'sharepoint', 'splunk', 'elasticsearch']) {
      expect(ids).toContain(id);
    }
    expect(res.body.categories.map((c) => c.id)).toContain('observability');
    expect(res.body.data.every((d) => d.category && d.icon && Array.isArray(d.fields))).toBe(true);
    expect(res.body.data.find((d) => d.id === 'jira').settings).toEqual({ events: [] });
  });

  it('accepts a Slack incoming webhook instead of a bot token, but requires one of the two', async () => {
    await request(app).put('/api/v2/integrations/slack').set(auth()).send({ credentials: { channel: '#x' } }).expect(400);
    await request(app).put('/api/v2/integrations/slack').set(auth())
      .send({ credentials: { webhook_url: 'https://hooks.slack.com/services/T000/B000/XXXX' } }).expect(201);
    ctx.userUrlRequest.mockClear();
    await request(app).post('/api/v2/integrations/slack/execute').set(auth()).send({ operation: 'sendMessage', data: { message: 'hi' } }).expect(200);
    expect(ctx.userUrlRequest.mock.calls[0][0]).toMatchObject({ url: 'https://hooks.slack.com/services/T000/B000/XXXX', data: { text: 'hi' } });
  });

  it('stores validated settings and returns them in the list', async () => {
    await connectJira();
    await request(app).put('/api/v2/integrations/jira/settings').set(auth()).send({ events: ['ticket.created'], values: { project: 'ACME', auto_create: true } }).expect(200);
    const list = await request(app).get('/api/v2/integrations').set(auth()).expect(200);
    expect(list.body.data.find((d) => d.id === 'jira').settings).toEqual({ events: ['ticket.created'], project: 'ACME', auto_create: true });
    await request(app).put('/api/v2/integrations/jira/settings').set(auth()).send({ events: ['ticket.commented'] }).expect(400);
    await request(app).put('/api/v2/integrations/jira/settings').set(auth('agent')).send({ events: [] }).expect(403);
  });

  it('lets an agent create a Jira issue from a ticket, links it on the timeline, and keeps the tenant boundary', async () => {
    await connectJira();
    await request(app).put('/api/v2/integrations/jira/settings').set(auth()).send({ events: [], values: { project: 'ACME' } }).expect(200);

    const catalog = await request(app).get('/api/v2/integrations/ticket-actions').set(auth('agent')).expect(200);
    expect(catalog.body.data.map((p) => p.id)).toEqual(['jira']);
    expect(catalog.body.data[0].actions[0].fields.find((f) => f.name === 'project').default).toBe('ACME');
    expect(JSON.stringify(catalog.body)).not.toContain('tok');

    ctx.request.mockClear();
    const res = await request(app).post('/api/v2/integrations/jira/ticket-actions').set(auth('agent')).send({ ticketId: 'TICK-7', action: 'createIssue', input: {} }).expect(200);
    expect(res.body.link).toMatchObject({ key: 'ACME-9', url: 'https://acme.atlassian.net/browse/ACME-9' });
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toBe('https://acme.atlassian.net/rest/api/3/issue');
    expect(call.data.fields.project.key).toBe('ACME');
    expect(call.data.fields.summary).toBe('[TICK-7] VPN down');

    const links = await request(app).get('/api/v2/integrations/ticket-links/TICK-7').set(auth('agent')).expect(200);
    expect(links.body.data[0]).toMatchObject({ provider: 'jira', key: 'ACME-9' });

    await request(app).post('/api/v2/integrations/jira/ticket-actions').set({ Authorization: `Bearer ${token('agent', OTHER_TENANT)}` }).send({ ticketId: 'TICK-7', action: 'createIssue' }).expect(404);
    await request(app).post('/api/v2/integrations/jira/ticket-actions').set(auth('viewer')).send({ ticketId: 'TICK-7', action: 'createIssue' }).expect(403);
    await request(app).post('/api/v2/integrations/jira/ticket-actions').set(auth('agent')).send({ ticketId: 'TICK-7', action: 'nope' }).expect(404);
  });

  it('reports not_configured for a ticket action on a provider that is not connected', async () => {
    const res = await request(app).post('/api/v2/integrations/github/ticket-actions').set(auth()).send({ ticketId: 'TICK-7', action: 'createIssue' }).expect(404);
    expect(res.body.status).toBe('not_configured');
  });

  it('fans a ticket event out to subscribed integrations only, and never forwards internal notes', async () => {
    await request(app).put('/api/v2/integrations/slack').set(auth()).send({ credentials: { token: 'xoxb-1', channel: '#support' } }).expect(201);
    await request(app).put('/api/v2/integrations/slack/settings').set(auth()).send({ events: ['ticket.created', 'ticket.commented'] }).expect(200);
    ctx.request.mockClear();

    await request(app).post('/internal/events').set('x-service-key', serviceEnv.SERVICE_KEY).set('x-tenant-id', TENANT)
      .send({ event: 'ticket.created', ticketId: 'TICK-7' }).expect(202);
    await vi.waitFor(() => expect(ctx.request).toHaveBeenCalledTimes(1));
    expect(ctx.request.mock.calls[0][0].url).toBe('https://slack.com/api/chat.postMessage');

    ctx.request.mockClear();
    await request(app).post('/internal/events').set('x-service-key', serviceEnv.SERVICE_KEY).set('x-tenant-id', TENANT)
      .send({ event: 'ticket.commented', ticketId: 'TICK-7', comment: { content: 'secret note', is_internal: true } }).expect(202);
    await request(app).post('/internal/events').set('x-service-key', serviceEnv.SERVICE_KEY).set('x-tenant-id', TENANT)
      .send({ event: 'ticket.status_changed', ticketId: 'TICK-7' }).expect(202);
    await new Promise((r) => setTimeout(r, 50));
    expect(ctx.request).not.toHaveBeenCalled();
  });

  it('only accepts events from services, not from users', async () => {
    await request(app).post('/internal/events').set(auth()).send({ event: 'ticket.created', ticketId: 'TICK-7' }).expect(403);
    await request(app).post('/internal/events').set('x-service-key', serviceEnv.SERVICE_KEY).set('x-tenant-id', TENANT).send({ event: 'bogus', ticketId: 'TICK-7' }).expect(400);
  });

  it('auto-creates a Jira issue once for a new ticket when enabled', async () => {
    await connectJira();
    await request(app).put('/api/v2/integrations/jira/settings').set(auth()).send({ events: ['ticket.created'], values: { project: 'ACME', auto_create: true } }).expect(200);
    ctx.request.mockClear();
    for (let i = 0; i < 2; i++) {
      await request(app).post('/internal/events').set('x-service-key', serviceEnv.SERVICE_KEY).set('x-tenant-id', TENANT).send({ event: 'ticket.created', ticketId: 'TICK-7' }).expect(202);
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(ctx.request).toHaveBeenCalledTimes(1);
    expect(pool.activities).toHaveLength(1);
  });
});
