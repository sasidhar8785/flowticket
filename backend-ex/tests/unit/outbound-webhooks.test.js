import { describe, it, expect, vi } from 'vitest';
import { verifyWebhookSignature } from '../../shared/webhook-signature.js';
import { eventsForNotification, buildEnvelope, WEBHOOK_EVENTS } from '../../microservices/api-security/webhooks/events.js';
import { generateWebhookSecret, sealSecret, openSecret, secretHint } from '../../microservices/api-security/webhooks/secret.js';
import { createDispatcher, MAX_ATTEMPTS, RETRY_DELAYS_MS } from '../../microservices/api-security/webhooks/dispatcher.js';
import { validateWebhookBody } from '../../microservices/api-security/webhooks/routes.js';

process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS = 'true';
process.env.OUTBOUND_ALLOW_HTTP = 'true';

const ticket = { id: 'T-1', title: 'x', status: 'resolved', priority: 'high', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T01:00:00Z', tags: [] };

describe('events', () => {
  it('maps database notifications to the documented events', () => {
    expect(eventsForNotification({ op: 'created' }, ticket).map((e) => e.type)).toEqual(['ticket.created']);
    expect(eventsForNotification({ op: 'updated', changes: { priority: { from: 'low', to: 'high' } } }, ticket).map((e) => e.type)).toEqual(['ticket.updated']);
    expect(eventsForNotification({ op: 'updated', changes: { status: { from: 'open', to: 'resolved' } } }, ticket).map((e) => e.type)).toEqual(['ticket.updated', 'ticket.resolved']);
    expect(eventsForNotification({ op: 'updated', changes: { status: { from: 'resolved', to: 'closed' } } }, ticket).map((e) => e.type)).toEqual(['ticket.updated', 'ticket.closed']);
    expect(eventsForNotification({ op: 'deleted', ticket_id: 'T-1', ticket: { id: 'T-1' } }, null).map((e) => e.type)).toEqual(['ticket.deleted']);
    expect(WEBHOOK_EVENTS).toEqual(['ticket.created', 'ticket.updated', 'ticket.resolved', 'ticket.closed', 'ticket.deleted']);
  });
});

describe('secrets', () => {
  it('seals and opens, bound to the webhook id', () => {
    const s = generateWebhookSecret();
    expect(s).toMatch(/^whsec_[0-9a-f]{64}$/);
    const sealed = sealSecret(s, 'wh-1');
    expect(sealed).not.toContain(s);
    expect(openSecret(sealed, 'wh-1')).toBe(s);
    expect(() => openSecret(sealed, 'wh-2')).toThrow();
    expect(secretHint(s)).toBe(`…${s.slice(-4)}`);
  });
});

describe('validation', () => {
  it('requires name and known events', () => {
    expect(validateWebhookBody({ name: 'a', events: ['ticket.created'] }, { partial: false })).toBeNull();
    expect(validateWebhookBody({ name: '', events: ['ticket.created'] }, { partial: false })).toMatch(/name/);
    expect(validateWebhookBody({ name: 'a', events: [] }, { partial: false })).toMatch(/events/);
    expect(validateWebhookBody({ name: 'a', events: ['nope'] }, { partial: false })).toMatch(/unknown event/);
    expect(validateWebhookBody({ is_active: 'yes' }, { partial: true })).toMatch(/is_active/);
  });
});

describe('dispatcher', () => {
  const setup = (httpImpl) => {
    const webhookId = 'wh-1';
    const writes = [];
    const pool = {
      query: vi.fn(async (sql, params) => {
        if (/FROM tenant_webhooks WHERE id/.test(sql)) return { rows: [{ id: webhookId, url: 'http://127.0.0.1:9/hook', secret_sealed: sealSecret('whsec_test_secret', webhookId), is_active: true }] };
        writes.push({ sql, params });
        return { rows: [] };
      }),
    };
    const http = vi.fn(httpImpl);
    return { dispatcher: createDispatcher({ pool, http, log: { error() {}, log() {}, warn() {} } }), http, writes, webhookId };
  };
  const delivery = (over = {}) => ({
    id: 'd-1', webhook_id: 'wh-1', tenant_id: 't', event_type: 'ticket.created', attempt_count: 0, is_test: false,
    payload: buildEnvelope({ eventId: 'e-1', type: 'ticket.created', tenantId: 't', data: { ticket } }), ...over,
  });
  const updateParams = (writes) => writes.find((w) => /UPDATE tenant_webhook_deliveries/.test(w.sql)).params;

  it('signs the exact body (timestamp + body) and records success', async () => {
    const { dispatcher, http, writes } = setup(async () => ({ status: 200, data: 'ok' }));
    const result = await dispatcher.attempt(delivery());
    expect(result).toMatchObject({ ok: true, status: 'success', statusCode: 200 });
    const cfg = http.mock.calls[0][0];
    expect(cfg.method).toBe('POST');
    expect(verifyWebhookSignature({ rawBody: cfg.data, signature: cfg.headers['X-Webhook-Signature'], timestamp: cfg.headers['X-Webhook-Timestamp'], secret: 'whsec_test_secret' }).valid).toBe(true);
    expect(cfg.headers['X-FlowTicket-Event']).toBe('ticket.created');
    expect(cfg.headers['X-FlowTicket-Attempt']).toBe('1');
    expect(updateParams(writes)[1]).toBe('success');
  });

  it('retries with backoff: 1m, 5m, 15m, 1h, 6h, then gives up after 6 attempts', async () => {
    expect(MAX_ATTEMPTS).toBe(6);
    expect(RETRY_DELAYS_MS).toEqual([60_000, 300_000, 900_000, 3_600_000, 21_600_000]);
    for (let n = 0; n < 5; n += 1) {
      const { dispatcher, writes } = setup(async () => ({ status: 503, data: 'down' }));
      const before = Date.now();
      const r = await dispatcher.attempt(delivery({ attempt_count: n }));
      expect(r).toMatchObject({ ok: false, status: 'retrying', statusCode: 503 });
      const next = updateParams(writes)[3].getTime() - before;
      expect(next).toBeGreaterThanOrEqual(RETRY_DELAYS_MS[n] - 50);
      expect(next).toBeLessThan(RETRY_DELAYS_MS[n] + 2000);
    }
    const { dispatcher } = setup(async () => ({ status: 503, data: '' }));
    expect((await dispatcher.attempt(delivery({ attempt_count: 5 }))).status).toBe('failed');
  });

  it('treats network errors and redirects as failures, and never retries a test event', async () => {
    const down = setup(async () => { throw new Error('connect ECONNREFUSED'); });
    expect(await down.dispatcher.attempt(delivery())).toMatchObject({ ok: false, status: 'retrying', statusCode: null });
    const redirect = setup(async () => ({ status: 302, data: '' }));
    expect((await redirect.dispatcher.attempt(delivery())).ok).toBe(false);
    const test = setup(async () => ({ status: 500, data: '' }));
    expect((await test.dispatcher.attempt(delivery({ is_test: true }))).status).toBe('failed');
  });
});
