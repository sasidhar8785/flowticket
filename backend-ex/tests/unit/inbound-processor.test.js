import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import { createInboundProcessor, formatComment, TEST_TAG } from '../../microservices/integration-engine/lib/inbound/processor.js';
import { PRESETS, authHeadersFor } from '../../microservices/integration-engine/lib/inbound/presets.js';
import { TicketClientError } from '../../microservices/integration-engine/lib/inbound/ticket-client.js';
import { signWebhookBody } from '../../shared/webhook-signature.js';
import { threadRootMessageId } from '../../shared/inbound-email.js';

const TENANT = '10000000-0000-0000-0000-000000000001';
const ADMIN = '20000000-0000-0000-0000-000000000002';

/** In-memory stand-in for the inbound store (same contract as store.js). */
function fakeStore({ slack = { signing_secret: 's'.repeat(32) } } = {}) {
  const messages = new Map();
  const key = (t, s, m) => `${t}|${s}|${m}`;
  const store = {
    messages,
    reserveMessage: vi.fn(async ({ tenantId, source, messageId, sender, channelId }) => {
      const k = key(tenantId, source, messageId);
      if (messages.has(k)) return false;
      messages.set(k, { tenantId, source, messageId, sender, channelId, status: 'processing', at: Date.now() });
      return true;
    }),
    finishMessage: vi.fn(async ({ tenantId, source, messageId, ...rest }) => Object.assign(messages.get(key(tenantId, source, messageId)), rest)),
    releaseMessage: vi.fn(async ({ tenantId, source, messageId }) => messages.delete(key(tenantId, source, messageId))),
    countRecent: vi.fn(async ({ sender = null, channelId = null }) =>
      [...messages.values()].filter((m) => (!sender || m.sender === sender) && (!channelId || m.channelId === channelId)).length),
    findTicketByMessageIds: vi.fn(async (tenantId, ids) => [...messages.values()].find((m) => ids.includes(m.messageId) && m.ticketId)?.ticketId || null),
    findTicketForMessage: vi.fn(async (tenantId, source, id) => messages.get(key(tenantId, source, id))?.ticketId || null),
    touchChannel: vi.fn(async () => {}),
    loadSlackCredentials: vi.fn(async () => slack)
  };
  return store;
}

function fakeTickets() {
  let n = 0;
  const tickets = new Map();
  const client = {
    tickets,
    lookup: vi.fn(async ({ email, ticketId }) => {
      const t = ticketId ? tickets.get(ticketId) : null;
      const member = email === 'agent@co.io' ? { userId: 'agent-1', name: 'Agent', role: 'agent' } : null;
      return { member, ticket: t ? { id: t.id, status: t.status, canComment: member != null || t.requester === email } : null };
    }),
    upsertTicket: vi.fn(async (payload) => {
      const id = `TICK-${String(++n).padStart(3, '0')}`;
      tickets.set(id, { id, status: 'open', requester: payload.requester?.email, payload });
      return { action: 'created', ticket: { id, created_by: payload.createdBy || ADMIN } };
    }),
    addComment: vi.fn(async () => ({ comment: { id: 1 }, authorUserId: 'u1' })),
    uploadAttachments: vi.fn(async ({ attachments }) => ({ uploaded: attachments.map((a) => ({ filename: a.filename })), skipped: [] }))
  };
  return client;
}

const channel = { id: 'ch1', name: 'default', tenant_id: TENANT, config: { address_slug: 'in-abc', default_creator_id: ADMIN, max_per_sender_per_hour: 3 } };
const email = (over = {}) => ({
  provider: 'sendgrid', messageId: `m-${Math.random()}@x`, inReplyTo: [], references: [], from: { email: 'jane@acme.io', name: 'Jane' }, to: [],
  subject: 'Printer broken', text: 'It is broken.\n\n> old', html: '', headers: {}, attachments: [], auth: 'unknown', ...over
});

describe('inbound e-mail processing', () => {
  let store, tickets, processor;
  beforeEach(() => {
    store = fakeStore();
    tickets = fakeTickets();
    processor = createInboundProcessor({ store, ticketClient: tickets, env: { INBOUND_EMAIL_DOMAIN: 'in.example.com', EMAIL_FROM: 'Desk <desk@co.io>' } });
  });

  it('creates a ticket with cleaned title/body, requester and channel defaults', async () => {
    const r = await processor.processEmail({ channel, email: email({ subject: 'Re: Printer broken' }) });
    expect(r.outcome).toBe('created');
    const payload = tickets.upsertTicket.mock.calls[0][0];
    expect(payload).toMatchObject({ tenantId: TENANT, title: 'Printer broken', createdBy: ADMIN, source: 'email', requester: { email: 'jane@acme.io', name: 'Jane' }, category: 'Email', priority: 'medium' });
    expect(payload.description).toContain('It is broken.');
    expect(payload.description).not.toContain('old');
    expect(payload.external.source).toBe('email');
  });

  it('deduplicates by Message-ID (provider retry)', async () => {
    const e = email({ messageId: 'same@x' });
    expect((await processor.processEmail({ channel, email: e })).outcome).toBe('created');
    expect((await processor.processEmail({ channel, email: e })).outcome).toBe('duplicate');
    expect(tickets.upsertTicket).toHaveBeenCalledTimes(1);
  });

  it('turns a reply carrying [#TICK-n] into a comment when the sender may comment', async () => {
    const first = await processor.processEmail({ channel, email: email() });
    const r = await processor.processEmail({ channel, email: email({ subject: `Re: [#${first.ticketId}] Printer broken`, text: 'Still broken' }) });
    expect(r).toMatchObject({ outcome: 'commented', ticketId: first.ticketId });
    const [, payload] = tickets.addComment.mock.calls[0];
    expect(payload.content).toContain('Email from Jane <jane@acme.io> (sender not verified)');
    expect(payload).toMatchObject({ reopen: true, source: 'email' });
  });

  it('maps replies through our thread root Message-ID and through earlier stored Message-IDs', async () => {
    const first = await processor.processEmail({ channel, email: email({ messageId: 'orig@x' }) });
    const root = threadRootMessageId(TENANT, first.ticketId, 'in.example.com');
    expect((await processor.processEmail({ channel, email: email({ subject: 'unrelated', references: [root] }) })).ticketId).toBe(first.ticketId);
    store.messages.get(`${TENANT}|email|orig@x`).ticketId = first.ticketId;
    expect((await processor.processEmail({ channel, email: email({ subject: 'unrelated 2', inReplyTo: ['orig@x'] }) })).ticketId).toBe(first.ticketId);
  });

  it('does not let a stranger comment on a ticket just by quoting its reference: new ticket instead', async () => {
    const first = await processor.processEmail({ channel, email: email() });
    const r = await processor.processEmail({ channel, email: email({ from: { email: 'mallory@evil.io', name: '' }, subject: `[#${first.ticketId}] hi` }) });
    expect(r.outcome).toBe('created');
    expect(r.ticketId).not.toBe(first.ticketId);
    expect(tickets.addComment).not.toHaveBeenCalled();
  });

  it('attributes tenant members only when SPF/DKIM passed', async () => {
    const first = await processor.processEmail({ channel, email: email() });
    const reply = (auth) => email({ from: { email: 'agent@co.io', name: 'Agent' }, subject: `[#${first.ticketId}]`, text: 'on it', auth });
    await processor.processEmail({ channel, email: reply('pass') });
    expect(tickets.addComment.mock.calls[0][1]).toMatchObject({ author: { userId: 'agent-1' }, reopen: false });
    expect(tickets.addComment.mock.calls[0][1].content).toBe('on it');
    await processor.processEmail({ channel, email: reply('fail') });
    expect(tickets.addComment.mock.calls[1][1].author.userId).toBeNull();
    expect(tickets.addComment.mock.calls[1][1].content).toContain('sender not verified');
  });

  it('ignores automated mail and our own address, rejects blocked / not-allowed senders, rate limits per sender', async () => {
    expect((await processor.processEmail({ channel, email: email({ headers: { 'auto-submitted': 'auto-replied' } }) })).outcome).toBe('ignored');
    expect((await processor.processEmail({ channel, email: email({ from: { email: 'in-abc@in.example.com', name: '' } }) })).reason).toMatch(/own/);
    expect((await processor.processEmail({ channel, email: email({ from: { email: 'desk@co.io', name: '' } }) })).outcome).toBe('ignored');
    const strict = { ...channel, config: { ...channel.config, blocked_senders: ['@spam.io'], allowed_sender_domains: ['acme.io', 'spam.io'] } };
    expect((await processor.processEmail({ channel: strict, email: email({ from: { email: 'x@spam.io', name: '' } }) })).outcome).toBe('rejected');
    expect((await processor.processEmail({ channel: strict, email: email({ from: { email: 'x@other.io', name: '' } }) })).reason).toMatch(/not allowed/);
    const outcomes = [];
    for (let i = 0; i < 6; i++) outcomes.push((await processor.processEmail({ channel, email: email({ from: { email: 'burst@acme.io', name: '' } }) })).outcome);
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(3);
    expect(outcomes.filter((o) => o === 'rejected').length).toBeGreaterThanOrEqual(2);
  });

  it('stores attachments through files-service and notes the ones it refused', async () => {
    tickets.uploadAttachments.mockResolvedValueOnce({ uploaded: [], skipped: [{ filename: 'a.exe', reason: 'File type not allowed' }] });
    const r = await processor.processEmail({ channel, email: email({ attachments: [{ filename: 'a.exe', contentType: 'application/x-msdownload', content: Buffer.from('MZ'), size: 2 }] }) });
    expect(r.outcome).toBe('created');
    expect(tickets.addComment.mock.calls[0][1].content).toContain('a.exe: File type not allowed');
  });

  it('ignores empty messages', async () => {
    expect((await processor.processEmail({ channel, email: email({ text: '   ', html: '' }) })).reason).toBe('empty message');
  });

  it('releases the reservation and rethrows on retryable downstream failure; records permanent failures', async () => {
    tickets.upsertTicket.mockRejectedValueOnce(new TicketClientError('down', { status: 503, retryable: true }));
    const e = email({ messageId: 'retry@x' });
    await expect(processor.processEmail({ channel, email: e })).rejects.toThrow('down');
    expect(store.messages.has(`${TENANT}|email|retry@x`)).toBe(false);
    expect((await processor.processEmail({ channel, email: e })).outcome).toBe('created');
    tickets.upsertTicket.mockRejectedValueOnce(new TicketClientError('limit', { status: 429, code: 'LIMIT_REACHED', retryable: false }));
    expect((await processor.processEmail({ channel, email: email() })).outcome).toBe('failed');
  });

  it('formats comments from external senders', () => {
    expect(formatComment('hi', { email: { from: { email: 'a@b.io', name: '' } }, member: null, verified: true })).toBe('Email from a@b.io\n\nhi');
  });
});

describe('inbound webhooks', () => {
  const secret = 'whsec_test';
  const now = 1_800_000_000_000;
  let store, tickets, processor;
  beforeEach(() => {
    store = fakeStore();
    tickets = fakeTickets();
    processor = createInboundProcessor({ store, ticketClient: tickets, env: {}, now: () => now });
  });
  const send = (obj, { ts = now / 1000, sec = secret, raw } = {}) => {
    const body = raw ?? JSON.stringify(obj);
    const { timestamp, signature } = signWebhookBody(body, sec, ts);
    return processor.processWebhook({ channel: { ...channel, name: 'mon' }, secrets: { secret }, rawBody: body, headers: { 'x-webhook-timestamp': timestamp, 'x-webhook-signature': signature } });
  };

  it('creates a ticket from a signed payload with mapping and defaults', async () => {
    const r = await send({ title: 'Disk full', description: 'd', priority: 'urgent', external_id: 'a-1' });
    expect(r).toMatchObject({ outcome: 'created', ticketId: 'TICK-001', externalId: 'a-1' });
    expect(tickets.upsertTicket.mock.calls[0][0]).toMatchObject({ title: 'Disk full', priority: 'critical', category: 'Integration', source: 'webhook', external: { source: `webhook:${channel.id}`, id: 'a-1' } });
  });
  it('rejects bad signatures, old timestamps, unsigned requests and wrong secrets', async () => {
    expect((await send({ title: 'x' }, { sec: 'whsec_other' })).outcome).toBe('unauthorized');
    expect((await send({ title: 'x' }, { ts: now / 1000 - 3600 })).reason).toMatch(/tolerance/);
    expect((await processor.processWebhook({ channel, secrets: { secret }, rawBody: '{}', headers: {} })).outcome).toBe('unauthorized');
    expect(tickets.upsertTicket).not.toHaveBeenCalled();
  });
  it('validates the JSON and the mapping', async () => {
    expect((await send(null, { raw: 'not json' })).outcome).toBe('invalid');
    expect((await send({ description: 'no title' })).outcome).toBe('invalid');
    expect((await send({ title: 't', priority: 'meh' })).errors[0]).toMatch(/priority/);
  });
  it('treats an exact replay as a duplicate and enforces the per-minute cap', async () => {
    expect((await send({ title: 'once' })).outcome).toBe('created');
    expect((await send({ title: 'once' })).outcome).toBe('duplicate');
    const limited = createInboundProcessor({ store: { ...store, countRecent: async () => 500 }, ticketClient: tickets, env: {}, now: () => now });
    const body = JSON.stringify({ title: 'x' });
    const { timestamp, signature } = signWebhookBody(body, secret, now / 1000);
    expect((await limited.processWebhook({ channel, secrets: { secret }, rawBody: body, headers: { 'x-webhook-timestamp': timestamp, 'x-webhook-signature': signature } })).outcome).toBe('rate_limited');
  });
});

describe('slack slash command', () => {
  const signingSecret = 's'.repeat(32);
  const now = 1_800_000_000_000;
  const ts = String(now / 1000);
  const form = (text, trigger = 't1') => new URLSearchParams({ command: '/ticket', text, user_name: 'dana', user_id: 'U1', team_id: 'T1', trigger_id: trigger, channel_name: 'help' }).toString();
  const headersFor = (raw, sec = signingSecret) => ({ 'x-slack-request-timestamp': ts, 'x-slack-signature': `v0=${crypto.createHmac('sha256', sec).update(`v0:${ts}:${raw}`).digest('hex')}` });

  it('creates a ticket, is idempotent per trigger id, and rejects bad signatures', async () => {
    const store = fakeStore();
    const tickets = fakeTickets();
    const processor = createInboundProcessor({ store, ticketClient: tickets, env: {}, now: () => now });
    const raw = form('!high VPN down | EMEA');
    const r = await processor.processSlack({ channel, rawBody: raw, headers: headersFor(raw) });
    expect(r).toMatchObject({ outcome: 'created', title: 'VPN down' });
    expect(tickets.upsertTicket.mock.calls[0][0]).toMatchObject({ priority: 'high', source: 'slack', requester: { name: '@dana' } });
    expect((await processor.processSlack({ channel, rawBody: raw, headers: headersFor(raw) })).outcome).toBe('duplicate');
    const raw2 = form('x', 't2');
    expect((await processor.processSlack({ channel, rawBody: raw2, headers: headersFor(raw2, 'w'.repeat(32)) })).outcome).toBe('unauthorized');
    const raw3 = form('', 't3');
    expect((await processor.processSlack({ channel, rawBody: raw3, headers: headersFor(raw3) })).outcome).toBe('help');
  });
  it('reports that Slack is not configured when no signing secret is stored', async () => {
    const processor = createInboundProcessor({ store: fakeStore({ slack: { token: 'xoxb-1' } }), ticketClient: fakeTickets(), env: {}, now: () => now });
    const raw = form('x');
    expect((await processor.processSlack({ channel, rawBody: raw, headers: headersFor(raw) })).outcome).toBe('not_configured');
  });
});

describe('inbound webhooks with a source preset', () => {
  const secret = 'whsec_preset-secret-0123456789';
  const now = 1_800_000_000_000;
  let store, tickets, confirm, processor;
  beforeEach(() => {
    store = fakeStore();
    tickets = fakeTickets();
    confirm = vi.fn(async () => ({}));
    processor = createInboundProcessor({ store, ticketClient: tickets, env: {}, now: () => now, confirmSubscription: confirm });
  });
  const hook = (preset) => ({ ...channel, id: `ch-${preset}`, name: preset, config: { ...channel.config, preset } });
  const send = (preset, payload, extraHeaders = {}, { test = false, sec = secret } = {}) => {
    const rawBody = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const p = PRESETS[preset];
    return processor.processWebhook({ channel: hook(preset), secrets: { secret }, rawBody, test, headers: { ...extraHeaders, ...authHeadersFor({ preset: p, rawBody, secret: sec, now }) } });
  };

  it('alertmanager: one ticket per alert, re-notifications are ignored, resolve is a pure state change', async () => {
    const alerts = [{ status: 'firing', labels: { alertname: 'A', severity: 'critical' }, annotations: { summary: 'A is down' }, fingerprint: 'f1' }, { status: 'firing', labels: { alertname: 'B' }, annotations: { summary: 'B is slow' }, fingerprint: 'f2' }];
    const r = await send('alertmanager', { status: 'firing', alerts });
    expect(r).toMatchObject({ outcome: 'created', ticketId: 'TICK-001' });
    expect(r.results).toHaveLength(2);
    const first = tickets.upsertTicket.mock.calls[0][0];
    expect(first).toMatchObject({ title: 'A is down', priority: 'critical', category: 'Monitoring', onExisting: 'reopen', external: { id: 'alertmanager-f1' } });

    tickets.upsertTicket.mockClear();
    await send('alertmanager', { status: 'resolved', alerts: [{ ...alerts[0], status: 'resolved' }] });
    const resolved = tickets.upsertTicket.mock.calls[0][0];
    expect(resolved).toMatchObject({ status: 'resolved', createIfMissing: false, title: undefined, tags: undefined, external: { id: 'alertmanager-f1' } });
    expect(resolved.comment).toMatch(/resolved/i);
  });

  it('refuses a wrong secret for every authentication style', async () => {
    for (const preset of ['alertmanager', 'sentry', 'github', 'generic']) {
      const r = await send(preset, PRESETS[preset].sample, PRESETS[preset].sampleHeaders, { sec: 'whsec_wrong' });
      expect(r.outcome, preset).toBe('unauthorized');
    }
    expect(tickets.upsertTicket).not.toHaveBeenCalled();
  });

  it('url style presets need no header, and an identical body inside a minute is a retry', async () => {
    const body = PRESETS.azure_monitor.sample;
    expect((await send('azure_monitor', body)).outcome).toBe('created');
    expect((await send('azure_monitor', body)).outcome).toBe('duplicate');
  });

  it('messages with nothing to do are acknowledged, not failed', async () => {
    const r = await send('github', { zen: 'x', repository: { full_name: 'a/b' } }, { 'x-github-event': 'ping' });
    expect(r).toMatchObject({ outcome: 'ignored' });
    expect(store.messages.size).toBe(1);
    expect(tickets.upsertTicket).not.toHaveBeenCalled();
  });

  it('invalid bodies for a preset list what is wrong', async () => {
    const r = await send('alertmanager', { title: 'not an alertmanager message' });
    expect(r.outcome).toBe('invalid');
    expect(r.errors[0]).toMatch(/alerts/);
  });

  it('SNS subscription confirmation goes only to the verified SNS address, once', async () => {
    const url = 'https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&Token=abc';
    const r = await send('aws_sns', { Type: 'SubscriptionConfirmation', SubscribeURL: url, Token: 'abc' });
    expect(r).toMatchObject({ outcome: 'confirmed' });
    expect(confirm).toHaveBeenCalledWith(url);
    const evil = await send('aws_sns', { Type: 'SubscriptionConfirmation', SubscribeURL: 'https://evil.example.com/confirm' });
    expect(evil.outcome).toBe('invalid');
    expect(confirm).toHaveBeenCalledTimes(1);
    confirm.mockRejectedValueOnce(new Error('boom'));
    const failed = await send('aws_sns', { Type: 'SubscriptionConfirmation', SubscribeURL: `${url}2` });
    expect(failed).toMatchObject({ outcome: 'failed', code: 'SUBSCRIPTION_FAILED' });
  });

  it('a test message is labelled, unique every time and never merged into a real alert ticket', async () => {
    const a = await send('alertmanager', PRESETS.alertmanager.sample, {}, { test: true });
    expect(a.outcome).toBe('created');
    const payload = tickets.upsertTicket.mock.calls[0][0];
    expect(payload.title.startsWith('[Test] ')).toBe(true);
    expect(payload.tags).toContain(TEST_TAG);
    expect(payload.external.id).toMatch(/^alertmanager-f00dfeed:test:[0-9a-f]{8}$/);
    expect(payload).toMatchObject({ createIfMissing: true, onExisting: 'update' });
    const b = await send('alertmanager', { ...PRESETS.alertmanager.sample, groupKey: 'again' }, {}, { test: true });
    expect(b.outcome).toBe('created');
  });
});

describe('public web form', () => {
  const now = 1_800_000_000_000;
  let store, tickets, processor;
  const formChannel = { ...channel, id: 'form1', name: 'IT help', config: { default_creator_id: ADMIN, default_category: 'Web form' } };
  const values = { subject: 'Laptop broken', description: 'It will not boot.', email: 'ann@visitor.org', name: 'Ann', priority: 'high', category: 'Hardware', customFields: { Office: 'Paris' } };
  beforeEach(() => {
    store = fakeStore();
    tickets = fakeTickets();
    processor = createInboundProcessor({ store, ticketClient: tickets, env: {}, now: () => now });
  });

  it('creates a ticket with requester, source, tags and the session as idempotency key', async () => {
    const r = await processor.processForm({ channel: formChannel, values, session: 'nonce-1', clientHash: 'h'.repeat(32) });
    expect(r).toMatchObject({ outcome: 'created', ticketId: 'TICK-001' });
    expect(tickets.upsertTicket.mock.calls[0][0]).toMatchObject({
      tenantId: TENANT, createdBy: ADMIN, title: 'Laptop broken', category: 'Hardware', priority: 'high', source: 'form', tags: ['web-form'],
      custom_fields: { Office: 'Paris' }, requester: { email: 'ann@visitor.org', name: 'Ann' }, external: { source: 'form:form1', id: 'nonce-1' }
    });
    expect(tickets.upsertTicket.mock.calls[0][0].description).toContain('Submitted through the web request form by Ann <ann@visitor.org>');
    expect(store.reserveMessage.mock.calls[0][0]).toMatchObject({ source: 'form', clientHash: 'h'.repeat(32), sender: 'ann@visitor.org' });
  });

  it('a double submit returns the same ticket instead of a second one', async () => {
    await processor.processForm({ channel: formChannel, values, session: 'nonce-2' });
    const again = await processor.processForm({ channel: formChannel, values, session: 'nonce-2' });
    expect(again).toMatchObject({ outcome: 'duplicate', ticketId: 'TICK-001' });
    expect(tickets.upsertTicket).toHaveBeenCalledTimes(1);
  });

  it('uses the channel defaults when the visitor was not asked', async () => {
    await processor.processForm({ channel: formChannel, values: { ...values, category: undefined, priority: undefined, customFields: {} }, session: 'nonce-3' });
    const payload = tickets.upsertTicket.mock.calls[0][0];
    expect(payload).toMatchObject({ category: 'Web form', priority: 'medium' });
    expect(payload.custom_fields).toBeUndefined();
  });

  it('labels test submissions, records honeypot hits without a ticket and surfaces plan limits', async () => {
    await processor.processForm({ channel: formChannel, values, session: 'nonce-4', test: true });
    expect(tickets.upsertTicket.mock.calls[0][0]).toMatchObject({ title: '[Test] Laptop broken', tags: ['web-form', TEST_TAG] });

    tickets.upsertTicket.mockClear();
    await processor.recordIgnoredForm({ channel: formChannel, session: 'nonce-5', clientHash: 'x', reason: 'honeypot field was filled in' });
    expect(tickets.upsertTicket).not.toHaveBeenCalled();
    expect(store.messages.get(`${TENANT}|form|nonce-5`)).toMatchObject({ status: 'ignored', reason: 'honeypot field was filled in' });

    tickets.upsertTicket.mockRejectedValueOnce(new TicketClientError('Monthly ticket limit of the plan reached', { status: 429, code: 'LIMIT_REACHED' }));
    expect(await processor.processForm({ channel: formChannel, values, session: 'nonce-6' })).toMatchObject({ outcome: 'failed', code: 'LIMIT_REACHED' });
  });
});
