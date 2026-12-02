import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';

const { createInboundRoutes } = await import('../../microservices/integration-engine/lib/inbound/routes.js');
const { sealSecrets, openSecrets, describeChannel } = await import('../../microservices/integration-engine/lib/inbound/store.js');
const { encryptCredentials } = await import('../../microservices/integration-engine/lib/credentials.js');
const { buildMethods } = await import('../../microservices/integration-engine/lib/inbound/overview.js');

const TENANT = '10000000-0000-0000-0000-000000000001';
const env = { INTEGRATION_ENCRYPTION_KEY: 'c'.repeat(64), INBOUND_FORM_MIN_SECONDS: '0' };
const TOKEN = 'F'.repeat(32);

const formChannel = (config = {}) => ({
  id: 'form1', tenant_id: TENANT, channel_type: 'form', name: 'IT help', is_active: true,
  config: { allowed_origins: ['https://intranet.example.com'], form: { title: 'IT help', categories: ['Hardware'], askCategory: true }, ...config }
});

function build({ channel = formChannel(), recent = 0, definitions = [] } = {}) {
  const store = {
    findByToken: vi.fn(async (token, type) => (token === TOKEN && type === 'form' ? channel : null)),
    countRecent: vi.fn(async () => recent),
    decrypt: vi.fn(() => ({}))
  };
  const processor = {
    processForm: vi.fn(async () => ({ outcome: 'created', ticketId: 'TICK-9' })),
    recordIgnoredForm: vi.fn(async () => {})
  };
  const pool = { query: vi.fn(async () => ({ rows: definitions })) };
  const noAuth = (req, res, next) => next();
  const { publicRouter } = createInboundRoutes({ store, processor, ticketClient: {}, env, authenticate: noAuth, requireAdmin: noAuth, requireEncryption: noAuth, pool });
  const app = express();
  app.use(publicRouter);
  return { app, store, processor, pool };
}

const valid = { name: 'Ann', email: 'ann@visitor.org', subject: 'Laptop broken', description: 'It will not boot at all.', category: 'Hardware' };
async function session(app, headers = {}) {
  const res = await request(app).get(`/api/inbound/forms/${TOKEN}`).set(headers);
  return res.body.session;
}

describe('public form: configuration and origin rules', () => {
  it('serves the public form definition and a fresh session, never the settings of the channel', async () => {
    const { app } = build();
    const res = await request(app).get(`/api/inbound/forms/${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.form).toMatchObject({ title: 'IT help', categories: ['Hardware'], askCategory: true, askName: true });
    expect(res.body.session).toMatch(/^v1\./);
    expect(JSON.stringify(res.body)).not.toMatch(/allowed|tenant|default_creator/i);
  });

  it('answers an unknown token with a generic 404 and lists only the custom fields that still exist', async () => {
    const unknown = build();
    expect((await request(unknown.app).get(`/api/inbound/forms/${'X'.repeat(32)}`)).status).toBe(404);
    const { app } = build({
      channel: formChannel({ form: { customFields: [{ name: 'Office', label: 'Where are you?', required: true }, { name: 'Deleted' }] } }),
      definitions: [{ name: 'Office', field_type: 'select', options: ['Berlin', 'Paris'], required: false }]
    });
    const res = await request(app).get(`/api/inbound/forms/${TOKEN}`);
    expect(res.body.form.customFields).toEqual([{ name: 'Office', label: 'Where are you?', required: true, type: 'select', options: ['Berlin', 'Paris'] }]);
  });

  it('allows listed websites and the app itself, refuses everyone else (preflight, GET and POST)', async () => {
    const { app, processor } = build();
    const ok = await request(app).get(`/api/inbound/forms/${TOKEN}`).set('Origin', 'https://intranet.example.com');
    expect(ok.status).toBe(200);
    expect(ok.headers['access-control-allow-origin']).toBe('https://intranet.example.com');
    expect(ok.headers.vary).toMatch(/Origin/);

    const bad = await request(app).get(`/api/inbound/forms/${TOKEN}`).set('Origin', 'https://evil.example.com');
    expect(bad.status).toBe(403);
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();

    const pre = await request(app).options(`/api/inbound/forms/${TOKEN}`).set('Origin', 'https://intranet.example.com').set('Access-Control-Request-Method', 'POST');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-methods']).toContain('POST');
    expect((await request(app).options(`/api/inbound/forms/${TOKEN}`).set('Origin', 'https://evil.example.com')).status).toBe(403);

    const s = await session(app);
    const post = await request(app).post(`/api/inbound/forms/${TOKEN}`).set('Origin', 'https://evil.example.com').send({ ...valid, session: s });
    expect(post.status).toBe(403);
    expect(processor.processForm).not.toHaveBeenCalled();

    const first = await request(app).get(`/api/inbound/forms/${TOKEN}`).set('Origin', 'https://app.example.com').set('x-ft-first-party-origin', '1');
    expect(first.status).toBe(200);
    expect(first.headers['access-control-allow-origin']).toBe('https://app.example.com');
  });

  it('no website is allowed unless the admin listed it (empty list), but server-to-server calls without Origin work', async () => {
    const { app } = build({ channel: formChannel({ allowed_origins: [] }) });
    expect((await request(app).get(`/api/inbound/forms/${TOKEN}`).set('Origin', 'https://intranet.example.com')).status).toBe(403);
    expect((await request(app).get(`/api/inbound/forms/${TOKEN}`)).status).toBe(200);
  });
});

describe('public form: submission', () => {
  let ctx;
  beforeEach(() => { ctx = build(); });
  const post = (body, headers = {}) => request(ctx.app).post(`/api/inbound/forms/${TOKEN}`).set(headers).send(body);

  it('creates the ticket and returns the reference', async () => {
    const res = await post({ ...valid, session: await session(ctx.app) });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true, reference: 'TICK-9' });
    const call = ctx.processor.processForm.mock.calls[0][0];
    expect(call.values).toMatchObject({ email: 'ann@visitor.org', subject: 'Laptop broken', category: 'Hardware' });
    expect(call.clientHash).toHaveLength(32);
    expect(call.session).toBeTruthy();
  });

  it('requires a valid session: missing, forged, or too fast', async () => {
    for (const body of [valid, { ...valid, session: 'v1.aaaaaaaaaaaa.1.bbbb' }, { ...valid, session: 123 }]) {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('SESSION');
    }
    const strict = build();
    const strictApp = express();
    const { createInboundRoutes: create } = await import('../../microservices/integration-engine/lib/inbound/routes.js');
    const noAuth = (req, res, next) => next();
    strictApp.use(create({ store: strict.store, processor: strict.processor, ticketClient: {}, env: { ...env, INBOUND_FORM_MIN_SECONDS: '30' }, authenticate: noAuth, requireAdmin: noAuth, requireEncryption: noAuth, pool: strict.pool }).publicRouter);
    const s = await session(strictApp);
    const fast = await request(strictApp).post(`/api/inbound/forms/${TOKEN}`).send({ ...valid, session: s });
    expect(fast.status).toBe(400);
    expect(fast.body.error).toMatch(/quick/);
    expect(strict.processor.processForm).not.toHaveBeenCalled();
  });

  it('honeypot: looks like a success, creates nothing, is recorded', async () => {
    const res = await post({ ...valid, website: 'http://spam.example', session: await session(ctx.app) });
    expect(res.status).toBe(201);
    expect(res.body.reference).toBe('REQ-RECEIVED');
    expect(ctx.processor.processForm).not.toHaveBeenCalled();
    expect(ctx.processor.recordIgnoredForm).toHaveBeenCalledOnce();
  });

  it('per visitor and per form hourly limits answer 429 with Retry-After', async () => {
    const perVisitor = build({ recent: 10 });
    const r1 = await request(perVisitor.app).post(`/api/inbound/forms/${TOKEN}`).send({ ...valid, session: await session(perVisitor.app) });
    expect(r1.status).toBe(429);
    expect(r1.headers['retry-after']).toBeTruthy();
    expect(perVisitor.processor.processForm).not.toHaveBeenCalled();

    // first countRecent (per visitor) passes, second (whole form) is over its cap
    const perForm = build({ channel: formChannel({ max_per_hour: 5 }) });
    perForm.store.countRecent.mockResolvedValueOnce(0).mockResolvedValueOnce(5);
    const r2 = await request(perForm.app).post(`/api/inbound/forms/${TOKEN}`).send({ ...valid, session: await session(perForm.app) });
    expect(r2.status).toBe(429);
  });

  it('lists every wrong answer without creating a ticket', async () => {
    const res = await post({ session: await session(ctx.app), email: 'nope', subject: 'a' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID');
    expect(Object.keys(res.body.fields)).toEqual(expect.arrayContaining(['email', 'subject', 'description', 'category']));
    expect(ctx.processor.processForm).not.toHaveBeenCalled();
  });

  it('maps downstream refusals to plain messages', async () => {
    ctx.processor.processForm.mockResolvedValueOnce({ outcome: 'failed', code: 'LIMIT_REACHED', reason: 'x' });
    const res = await post({ ...valid, session: await session(ctx.app) });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/cannot take new requests/);
  });

  it('body parser errors are JSON, never a stack trace', async () => {
    const big = await request(ctx.app).post(`/api/inbound/forms/${TOKEN}`).set('Content-Type', 'application/json').send(JSON.stringify({ description: 'x'.repeat(40_000) }));
    expect(big.status).toBe(413);
    expect(big.body).toMatchObject({ success: false });
    const broken = await request(ctx.app).post(`/api/inbound/forms/${TOKEN}`).set('Content-Type', 'application/json').send('{nope');
    expect(broken.status).toBe(400);
    expect(JSON.stringify(broken.body)).not.toMatch(/at .*node_modules|\.js:\d+/);
  });
});

describe('sealed channel secrets', () => {
  it('seals with the tenant bound in, re-reads rows written before the binding, refuses another tenant', () => {
    const blob = sealSecrets({ token: 't', secret: 's' }, TENANT, env);
    expect(openSecrets(blob, TENANT, env)).toEqual({ token: 't', secret: 's' });
    expect(() => openSecrets(blob, '20000000-0000-0000-0000-000000000002', env)).toThrow();
    const legacy = encryptCredentials({ token: 'old', secret: 'old-secret' }, env);
    expect(openSecrets(legacy, TENANT, env)).toEqual({ token: 'old', secret: 'old-secret' });
    expect(() => sealSecrets({}, TENANT, {})).toThrow(/INTEGRATION_ENCRYPTION_KEY/);
  });

  it('describes a form channel with page and API paths, and a webhook with its preset and auth style', () => {
    const f = describeChannel({ ...formChannel(), received_count: 0 }, { token: TOKEN });
    expect(f.paths).toEqual({ form: `/api/inbound/forms/${TOKEN}`, page: `/submit/${TOKEN}` });
    expect(f.allowedOrigins).toEqual(['https://intranet.example.com']);
    const w = describeChannel({ id: 'w', tenant_id: TENANT, channel_type: 'webhook', name: 'am', is_active: true, config: { preset: 'alertmanager' } }, { token: 'tok', secret: 's' });
    expect(w).toMatchObject({ preset: 'alertmanager', auth: 'token', secretSet: true });
    expect(JSON.stringify(w)).not.toContain('"secret":');
  });
});

describe('connect your systems overview', () => {
  const none = { apiKeys: 0, apiKeysWrite: 0, assistantKeys: 0, assistantKeysWrite: 0, assistantConnections: 0, assistantConnectionsWrite: 0, workflows: 0 };
  const status = (input) => Object.fromEntries(buildMethods({ channels: [], counts: none, slack: { connected: false, signingSecretSet: false }, env: {}, ...input }).map((m) => [m.id, m.status]));

  it('reports every way as off on an empty tenant and lists all eight', () => {
    const s = status({});
    expect(Object.keys(s)).toEqual(['api', 'webhook', 'form', 'email', 'slack', 'teams', 'mcp', 'workflow']);
    expect(Object.values(s).every((v) => v === 'off')).toBe(true);
  });

  it('distinguishes ready from partial', () => {
    const ch = (type, extra = {}) => ({ type, isActive: true, ...extra });
    const s = status({
      channels: [ch('webhook'), ch('form', { isActive: false }), ch('email'), ch('slack')],
      counts: { ...none, apiKeys: 2, apiKeysWrite: 0, assistantKeys: 1, assistantKeysWrite: 0, workflows: 1 },
      slack: { connected: true, signingSecretSet: false }
    });
    expect(s).toEqual({ api: 'partial', webhook: 'ready', form: 'partial', email: 'partial', slack: 'partial', teams: 'off', mcp: 'partial', workflow: 'ready' });
    const ready = status({
      channels: [ch('email', { inboundAddress: 'in@x.io' }), ch('slack')],
      counts: { ...none, apiKeys: 1, apiKeysWrite: 1, assistantKeysWrite: 1, assistantKeys: 1 },
      slack: { connected: true, signingSecretSet: true }
    });
    expect(ready).toMatchObject({ api: 'ready', email: 'ready', slack: 'ready', mcp: 'ready' });
  });
});
