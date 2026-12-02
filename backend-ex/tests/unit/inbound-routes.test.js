import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';

const { createInboundRoutes } = await import('../../microservices/integration-engine/lib/inbound/routes.js');
const { signMailgun } = await import('../../microservices/integration-engine/lib/inbound/signatures.js');
const { createApp } = await import('../../microservices/integration-engine/app.js');

const TENANT = '10000000-0000-0000-0000-000000000001';
const env = { INTEGRATION_ENCRYPTION_KEY: 'c'.repeat(64), INBOUND_EMAIL_DOMAIN: 'in.example.com' };
const TOKEN = 'T'.repeat(32);

function appWith({ channel, secrets = {}, processor }) {
  const store = {
    findByToken: vi.fn(async (token, type) => (token === TOKEN && type === channel.channel_type ? channel : null)),
    decrypt: vi.fn(() => secrets)
  };
  const noAuth = (req, res, next) => next();
  const { publicRouter } = createInboundRoutes({ store, processor, ticketClient: {}, env, authenticate: noAuth, requireAdmin: noAuth, requireEncryption: noAuth });
  const app = express();
  app.use(publicRouter);
  return app;
}
const channel = (type, config = {}) => ({ id: 'c1', tenant_id: TENANT, channel_type: type, name: 'default', is_active: true, config });

describe('public e-mail receivers', () => {
  let processor;
  beforeEach(() => {
    processor = { processEmail: vi.fn(async () => ({ outcome: 'created', ticketId: 'TICK-1' })), processWebhook: vi.fn(), processSlack: vi.fn() };
  });

  it('SendGrid: parses multipart fields and attachments', async () => {
    const app = appWith({ channel: channel('email'), processor });
    const res = await request(app)
      .post(`/api/inbound/email/sendgrid/${TOKEN}`)
      .field('headers', 'Message-ID: <a@x>\nIn-Reply-To: <b@x>')
      .field('from', 'Jane <jane@acme.io>')
      .field('subject', 'Hello')
      .field('text', 'body')
      .field('SPF', 'pass')
      .field('attachment-info', JSON.stringify({ attachment1: { filename: 'n.txt', type: 'text/plain' } }))
      .attach('attachment1', Buffer.from('note'), { filename: 'x.bin', contentType: 'text/plain' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, outcome: 'created', ticketId: 'TICK-1' });
    const parsed = processor.processEmail.mock.calls[0][0].email;
    expect(parsed).toMatchObject({ provider: 'sendgrid', messageId: 'a@x', inReplyTo: ['b@x'], subject: 'Hello', auth: 'pass' });
    expect(parsed.attachments[0]).toMatchObject({ filename: 'n.txt', size: 4 });
  });

  it('Mailgun: requires a valid signature (multipart and urlencoded) and a configured signing key', async () => {
    const key = 'mg-key';
    const app = appWith({ channel: channel('email'), secrets: { mailgun_signing_key: key }, processor });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const good = signMailgun({ timestamp, token: 'tok', signingKey: key });
    const base = { timestamp, token: 'tok', from: 'Bob <bob@mg.io>', subject: 'S', 'body-plain': 'text' };
    let res = await request(app).post(`/api/inbound/email/mailgun/${TOKEN}`).type('form').send({ ...base, signature: good });
    expect(res.status).toBe(200);
    res = await request(app).post(`/api/inbound/email/mailgun/${TOKEN}`).field('timestamp', timestamp).field('token', 'tok').field('signature', good).field('from', 'b@mg.io').field('subject', 's').field('body-plain', 'x');
    expect(res.status).toBe(200);
    res = await request(app).post(`/api/inbound/email/mailgun/${TOKEN}`).type('form').send({ ...base, signature: 'bad' });
    expect(res.status).toBe(401);
    expect(processor.processEmail).toHaveBeenCalledTimes(2);
    const noKey = appWith({ channel: channel('email'), secrets: {}, processor });
    res = await request(noKey).post(`/api/inbound/email/mailgun/${TOKEN}`).type('form').send({ ...base, signature: good });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/not configured/);
  });

  it('Postmark: JSON body', async () => {
    const app = appWith({ channel: channel('email'), processor });
    const res = await request(app).post(`/api/inbound/email/postmark/${TOKEN}`).send({ FromFull: { Email: 'p@pm.io', Name: 'P' }, Subject: 'S', TextBody: 't', Headers: [{ Name: 'Message-ID', Value: '<pm@x>' }] });
    expect(res.status).toBe(200);
    expect(processor.processEmail.mock.calls[0][0].email).toMatchObject({ provider: 'postmark', messageId: 'pm@x' });
  });

  it('answers 404 for unknown tokens / wrong channel type, 503 + Retry-After for retryable failures', async () => {
    const app = appWith({ channel: channel('email'), processor });
    expect((await request(app).post(`/api/inbound/email/postmark/${'U'.repeat(32)}`).send({})).status).toBe(404);
    expect((await request(app).post(`/api/inbound/webhooks/${TOKEN}`).set('Content-Type', 'application/json').send('{}')).status).toBe(404);
    const { TicketClientError } = await import('../../microservices/integration-engine/lib/inbound/ticket-client.js');
    processor.processEmail.mockRejectedValueOnce(new TicketClientError('down', { status: 503, retryable: true }));
    const res = await request(app).post(`/api/inbound/email/postmark/${TOKEN}`).send({ FromFull: { Email: 'p@pm.io' }, Subject: 'S', TextBody: 't' });
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBeDefined();
  });
});

describe('public webhook / slack receivers', () => {
  it('webhook: hands the RAW body and headers to the processor and maps outcomes to status codes', async () => {
    const processor = { processWebhook: vi.fn() };
    const app = appWith({ channel: channel('webhook'), secrets: { secret: 's' }, processor });
    const raw = '{"title":"x",  "a":1}';
    const call = (outcome) => {
      processor.processWebhook.mockResolvedValueOnce(outcome);
      return request(app).post(`/api/inbound/webhooks/${TOKEN}`).set('Content-Type', 'application/json').set('X-Webhook-Signature', 'sig').send(raw);
    };
    let res = await call({ outcome: 'created', action: 'created', ticketId: 'TICK-2', externalId: 'e1' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true, action: 'created', ticket_id: 'TICK-2', external_id: 'e1' });
    expect(processor.processWebhook.mock.calls[0][0].rawBody).toBe(raw);
    expect(processor.processWebhook.mock.calls[0][0].headers['x-webhook-signature']).toBe('sig');
    expect((await call({ outcome: 'updated', action: 'updated', ticketId: 'TICK-2' })).status).toBe(200);
    expect((await call({ outcome: 'unauthorized', reason: 'signature mismatch' })).status).toBe(401);
    expect((await call({ outcome: 'invalid', errors: ['x'] })).status).toBe(400);
    expect((await call({ outcome: 'rate_limited', reason: 'slow down' })).status).toBe(429);
    expect((await call({ outcome: 'duplicate' })).body.duplicate).toBe(true);
  });

  it('slack: answers with ephemeral JSON', async () => {
    const processor = { processSlack: vi.fn(async () => ({ outcome: 'created', ticketId: 'TICK-3', title: 'VPN' })) };
    const app = appWith({ channel: channel('slack'), processor });
    const res = await request(app).post(`/api/inbound/slack/${TOKEN}`).type('form').send({ text: 'VPN', trigger_id: 't' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ response_type: 'ephemeral', text: 'Created ticket TICK-3: VPN' });
    expect(processor.processSlack.mock.calls[0][0].rawBody).toBe('text=VPN&trigger_id=t');
  });
});

describe('integration-engine app wiring', () => {
  it('does not run the JSON parser on /api/inbound/* and still protects the admin API', async () => {
    const pool = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) };
    const app = createApp({ pool, env, metrics: false, ticketClient: {} });
    // unknown token on a public route: 404 from the receiver, not 401 from authentication
    const pub = await request(app).post(`/api/inbound/webhooks/${TOKEN}`).set('Content-Type', 'application/json').send('{}');
    expect(pub.status).toBe(404);
    expect((await request(app).get('/api/v2/inbound-channels')).status).toBe(401);
    const agent = jwt.sign({ userId: 'u', tenantId: TENANT, role: 'agent' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });
    expect((await request(app).get('/api/v2/inbound-channels').set('Authorization', `Bearer ${agent}`)).status).toBe(403);
  });
});
