import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';

const { createInboundRoutes } = await import('../../microservices/integration-engine/lib/inbound/routes.js');
const { createInboundProcessor, plainAttachmentReason } = await import('../../microservices/integration-engine/lib/inbound/processor.js');
const form = await import('../../microservices/integration-engine/lib/inbound/form.js');

const TENANT = '10000000-0000-0000-0000-000000000001';
const TOKEN = 'F'.repeat(32);
const env = { INTEGRATION_ENCRYPTION_KEY: 'c'.repeat(64), INBOUND_FORM_MIN_SECONDS: '0' };
const LIMITS = { maxFileBytes: 25 * 1024 * 1024, maxFiles: 10, maxRequestBytes: 50 * 1024 * 1024, maxImagePixels: 64_000_000, extensions: ['jpg', 'png', 'pdf', 'txt', 'log', 'csv', 'zip'] };

const channelRow = (config = {}) => ({
  id: 'form1', tenant_id: TENANT, channel_type: 'form', name: 'IT help', is_active: true,
  config: { allowed_origins: ['https://intranet.example.com'], form: { title: 'IT help', allowAttachments: true, attachmentMaxFiles: 2, attachmentMaxFileMb: 1 }, ...config }
});

function build({ channel = channelRow(), used = { bytes: 0, files: 0 }, result = { outcome: 'created', ticketId: 'TICK-9', attachments: { stored: 1, skipped: [] } } } = {}) {
  const store = {
    findByToken: vi.fn(async (token, type) => (token === TOKEN && type === 'form' ? channel : null)),
    countRecent: vi.fn(async () => 0),
    sumAttachments: vi.fn(async () => used),
    decrypt: vi.fn(() => ({}))
  };
  const processor = { processForm: vi.fn(async () => result), recordIgnoredForm: vi.fn(async () => {}) };
  const pool = { query: vi.fn(async () => ({ rows: [] })) };
  const noAuth = (req, res, next) => next();
  const { publicRouter } = createInboundRoutes({ store, processor, ticketClient: {}, env, authenticate: noAuth, requireAdmin: noAuth, requireEncryption: noAuth, pool });
  const app = express();
  app.use(publicRouter);
  return { app, store, processor };
}

const session = async (app) => (await request(app).get(`/api/inbound/forms/${TOKEN}`)).body.session;
const fields = (req, s, over = {}) => {
  const f = { session: s, name: 'Ann', email: 'ann@visitor.org', subject: 'Laptop broken', description: 'It will not boot at all.', ...over };
  for (const [k, v] of Object.entries(f)) req.field(k, v);
  return req;
};
const post = (app) => request(app).post(`/api/inbound/forms/${TOKEN}`);
const LOG = Buffer.from('2026-01-01 error: disk full\n');

describe('public form attachments: configuration', () => {
  it('are off by default and the public page is told so', async () => {
    expect(form.normalizeFormConfig({}).allowAttachments).toBe(false);
    const { app } = build({ channel: channelRow({ form: { title: 'x' } }) });
    const res = await request(app).get(`/api/inbound/forms/${TOKEN}`);
    expect(res.body.form.attachments).toEqual({ enabled: false });
  });

  it('are described to the public page with the form limits (never above the global policy)', async () => {
    const { app } = build();
    const res = await request(app).get(`/api/inbound/forms/${TOKEN}`);
    expect(res.body.form.attachments).toMatchObject({ enabled: true, maxFiles: 2, maxFileBytes: 1024 * 1024 });
    expect(res.body.form.attachments.accept).toContain('.pdf');
    const wide = form.attachmentSettings({ allowAttachments: true, attachmentMaxFiles: 40, attachmentMaxFileMb: 500 }, {}, LIMITS);
    expect(wide.maxFiles).toBe(10);
    expect(wide.maxFileBytes).toBe(25 * 1024 * 1024);
    expect(wide.requestBytes).toBeLessThanOrEqual(LIMITS.maxRequestBytes);
  });

  it('refuses admin input larger than the global limits', () => {
    const r = form.readFormConfigInput({ allowAttachments: true, attachmentMaxFiles: 11, attachmentMaxFileMb: 26 }, { limits: LIMITS });
    expect(r.errors).toHaveLength(2);
    expect(form.readFormConfigInput({ allowAttachments: true, attachmentMaxFiles: 3, attachmentMaxFileMb: 5 }, { limits: LIMITS }).errors).toEqual([]);
    expect(form.readFormConfigInput({ allowAttachments: 'yes' }, { limits: LIMITS }).errors[0]).toMatch(/true or false/);
    expect(form.readAttachmentCaps({ visitorMbPerHour: 0 }).errors).toHaveLength(1);
    expect(form.readAttachmentCaps({ visitorMbPerHour: 5, formFilesPerHour: 50 })).toEqual({ caps: { visitorMbPerHour: 5, formFilesPerHour: 50 }, errors: [] });
  });
});

describe('public form attachments: POST (multipart)', () => {
  it('hands the inspected files to the processor with the ticket and records nothing for the visitor to download', async () => {
    const { app, processor } = build();
    const s = await session(app);
    const res = await fields(post(app), s).attach('files', LOG, { filename: '../../server.log', contentType: 'text/html' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ success: true, reference: 'TICK-9', attachments: { stored: 1, skipped: [] } });
    expect(JSON.stringify(res.body)).not.toMatch(/https?:|\/api\/files|download/i);
    const call = processor.processForm.mock.calls[0][0];
    expect(call.attachments).toHaveLength(1);
    expect(call.attachments[0]).toMatchObject({ name: 'server.log', mime: 'text/plain' });
  });

  it('refuses files when the form does not take attachments, before creating anything', async () => {
    const { app, processor } = build({ channel: channelRow({ form: { title: 'x' } }) });
    const s = await session(app);
    const res = await fields(post(app), s).attach('files', LOG, { filename: 'a.log' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('ATTACHMENTS_OFF');
    expect(processor.processForm).not.toHaveBeenCalled();
  });

  it('names each file that fails the upload policy and creates no ticket', async () => {
    const { app, processor } = build();
    const s = await session(app);
    const res = await fields(post(app), s)
      .attach('files', LOG, { filename: 'ok.log' })
      .attach('files', Buffer.from('MZ\x90\x00\x03'), { filename: 'invoice.pdf' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID');
    expect(res.body.fileErrors).toEqual([expect.objectContaining({ index: 1, name: 'invoice.pdf', message: expect.stringMatching(/program or script/) })]);
    expect(processor.processForm).not.toHaveBeenCalled();
    const exe = await fields(post(app), await session(app)).attach('files', Buffer.from('echo hi'), { filename: 'run.sh' });
    expect(exe.body.fileErrors[0].message).toMatch(/\.sh files aren't supported/);
  });

  it('enforces the per-form file count and size, in plain words', async () => {
    const { app, processor } = build();
    const many = await fields(post(app), await session(app)).attach('files', LOG, { filename: 'a.log' }).attach('files', LOG, { filename: 'b.log' }).attach('files', LOG, { filename: 'c.log' });
    expect(many.status).toBe(400);
    expect(many.body.error).toBe('You can attach up to 2 files.');
    const big = await fields(post(app), await session(app)).attach('files', Buffer.alloc(1024 * 1024 + 10, 97), { filename: 'big.log' });
    expect(big.status).toBe(413);
    expect(big.body.error).toMatch(/larger than 1 MB/);
    expect(processor.processForm).not.toHaveBeenCalled();
  });

  it('stops a visitor or the whole form once an hourly cap would be passed', async () => {
    const visitor = build({ used: { bytes: 0, files: 10 } });
    const a = await fields(post(visitor.app), await session(visitor.app)).attach('files', LOG, { filename: 'a.log' });
    expect(a.status).toBe(429);
    expect(a.body.code).toBe('ATTACHMENT_LIMIT');
    expect(a.headers['retry-after']).toBe('600');
    expect(visitor.processor.processForm).not.toHaveBeenCalled();

    const wholeForm = build();
    wholeForm.store.sumAttachments.mockImplementation(async ({ clientHash }) => (clientHash ? { bytes: 0, files: 0 } : { bytes: 500 * 1024 * 1024, files: 0 }));
    const b = await fields(post(wholeForm.app), await session(wholeForm.app)).attach('files', LOG, { filename: 'a.log' });
    expect(b.status).toBe(429);
    expect(b.body.error).toMatch(/This form is receiving a lot of attachments/);
  });

  it('keeps the honeypot, the session check and the origin rule for multipart posts', async () => {
    const { app, processor } = build();
    const trap = await fields(post(app), await session(app), { website: 'http://spam' }).attach('files', LOG, { filename: 'a.log' });
    expect(trap.status).toBe(201);
    expect(trap.body.reference).toBe('REQ-RECEIVED');
    const noSession = await fields(post(app), 'v1.bad.1.bad').attach('files', LOG, { filename: 'a.log' });
    expect(noSession.status).toBe(400);
    expect(noSession.body.code).toBe('SESSION');
    const foreign = await fields(post(app), await session(app)).set('Origin', 'https://evil.example.com').attach('files', LOG, { filename: 'a.log' });
    expect(foreign.status).toBe(403);
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
    expect(processor.processForm).not.toHaveBeenCalled();
  });

  it('limits how many uploads one visitor may try per hour, accepted or not', async () => {
    const { app } = build();
    const statuses = [];
    for (let i = 0; i < 32; i += 1) {
      const s = await session(app);
      statuses.push((await fields(post(app), s).attach('files', Buffer.from('MZ\x90'), { filename: 'x.pdf' })).status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 400)).toBe(true);
    expect(statuses[31]).toBe(429);
  });
});

describe('processForm with attachments', () => {
  const makeStore = () => {
    const messages = new Map();
    return {
      messages,
      reserveMessage: vi.fn(async ({ messageId, ...rest }) => (messages.has(messageId) ? false : (messages.set(messageId, rest), true))),
      finishMessage: vi.fn(async () => {}),
      releaseMessage: vi.fn(async ({ messageId }) => messages.delete(messageId)),
      findTicketForMessage: vi.fn(async () => 'TICK-1'),
      touchChannel: vi.fn(async () => {})
    };
  };
  const files = [{ name: 'a.log', mime: 'text/plain', buffer: Buffer.from('x'), size: 1 }, { name: 'b.png', mime: 'image/png', buffer: Buffer.from('yy'), size: 2 }];
  const values = { subject: 'Subject here', description: 'Text', email: 'a@b.co', name: '', customFields: {} };
  const channel = { id: 'ch', tenant_id: TENANT, config: {} };

  it('creates the ticket first, then stores the files, and counts them in the ledger', async () => {
    const order = [];
    const tickets = {
      upsertTicket: vi.fn(async () => { order.push('ticket'); return { action: 'created', ticket: { id: 'TICK-7', created_by: 'u1' } }; }),
      uploadAttachments: vi.fn(async ({ attachments }) => { order.push('files'); return { uploaded: attachments.map((a) => ({ filename: a.filename })), skipped: [] }; }),
      addComment: vi.fn(async () => ({}))
    };
    const store = makeStore();
    const processor = createInboundProcessor({ store, ticketClient: tickets, env: {} });
    const out = await processor.processForm({ channel, values, session: 's1', clientHash: 'h', attachments: files });
    expect(order).toEqual(['ticket', 'files']);
    expect(out).toMatchObject({ outcome: 'created', ticketId: 'TICK-7', attachments: { stored: 2, skipped: [] } });
    expect(store.reserveMessage.mock.calls[0][0]).toMatchObject({ attachmentBytes: 3, attachmentFiles: 2 });
    expect(tickets.uploadAttachments.mock.calls[0][0]).toMatchObject({ tenantId: TENANT, userId: 'u1', ticketId: 'TICK-7' });
  });

  it('stores nothing when the ticket is refused and nothing again for a double submit', async () => {
    const failing = { upsertTicket: vi.fn(async () => { const { TicketClientError } = await import('../../microservices/integration-engine/lib/inbound/ticket-client.js'); throw new TicketClientError('no', { status: 422, code: 'X', retryable: false }); }), uploadAttachments: vi.fn(), addComment: vi.fn() };
    const store = makeStore();
    const processor = createInboundProcessor({ store, ticketClient: failing, env: {} });
    expect((await processor.processForm({ channel, values, session: 's2', clientHash: 'h', attachments: files })).outcome).toBe('failed');
    expect(failing.uploadAttachments).not.toHaveBeenCalled();

    const ok = { upsertTicket: vi.fn(async () => ({ action: 'created', ticket: { id: 'TICK-8', created_by: 'u1' } })), uploadAttachments: vi.fn(async () => ({ uploaded: [{}], skipped: [] })), addComment: vi.fn() };
    const p2 = createInboundProcessor({ store: makeStore(), ticketClient: ok, env: {} });
    await p2.processForm({ channel, values, session: 's3', clientHash: 'h', attachments: files });
    const again = await p2.processForm({ channel, values, session: 's3', clientHash: 'h', attachments: files });
    expect(again.outcome).toBe('duplicate');
    expect(ok.uploadAttachments).toHaveBeenCalledTimes(1);
  });

  it('keeps the ticket, tells the visitor which files were not saved and leaves a note for staff when the file service refuses or is down', async () => {
    const tickets = {
      upsertTicket: vi.fn(async () => ({ action: 'created', ticket: { id: 'TICK-5', created_by: 'u1' } })),
      uploadAttachments: vi.fn(async () => ({ uploaded: [{ filename: 'a.log' }], skipped: [{ filename: 'b.png', reason: 'Storage limit exceeded' }] })),
      addComment: vi.fn(async () => ({}))
    };
    const processor = createInboundProcessor({ store: makeStore(), ticketClient: tickets, env: {} });
    const out = await processor.processForm({ channel, values, session: 's4', clientHash: 'h', attachments: files });
    expect(out.attachments).toEqual({ stored: 1, skipped: [{ name: 'b.png', reason: 'There is no room for attachments right now.' }] });
    expect(tickets.addComment.mock.calls[0][1].content).toMatch(/web request form could not be stored/);

    tickets.uploadAttachments.mockRejectedValueOnce(new Error('files-service unreachable'));
    const down = await processor.processForm({ channel, values, session: 's5', clientHash: 'h', attachments: files });
    expect(down.outcome).toBe('created');
    expect(down.attachments.stored).toBe(0);
    expect(down.attachments.skipped).toHaveLength(2);
    expect(JSON.stringify(down)).not.toMatch(/unreachable/);
  });

  it('turns internal reasons into plain language', () => {
    expect(plainAttachmentReason('Storage limit exceeded')).toMatch(/no room/);
    expect(plainAttachmentReason('connect ECONNREFUSED 127.0.0.1')).toBe('The file could not be saved.');
  });
});
