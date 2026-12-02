/**
 * Outbound webhook delivery.
 *
 *   ticket row change --(trigger, migration 203)--> NOTIFY flowticket_ticket_events
 *     --> handleNotification(): load the committed ticket, build events, one delivery row per matching subscription
 *     --> worker (every 5 s): claim due deliveries, POST them, log every attempt, schedule retries
 *
 * Delivery guarantees: at least once. Events for one ticket can arrive out of order after retries; use the
 * envelope `created_at` / `ticket.updated_at` to order them, and the envelope `id` (same for every retry) to de-duplicate.
 *
 * Request headers: X-FlowTicket-Event, X-FlowTicket-Delivery (stable per delivery), X-FlowTicket-Attempt,
 * X-Webhook-Timestamp and X-Webhook-Signature = sha256=HMAC_SHA256(secret, "<timestamp>.<raw body>") (shared/webhook-signature.js).
 */
import crypto from 'node:crypto';
import axios from 'axios';
import pg from 'pg';
import { assertSafeUrl, ssrfSafeAxiosOptions } from '../../../shared/ssrf-guard.js';
import { signWebhookBody } from '../../../shared/webhook-signature.js';
import { openSecret } from './secret.js';
import { eventsForNotification, buildEnvelope } from './events.js';

export const MAX_ATTEMPTS = 6;
/** Wait after a failed attempt n (1-based) before attempt n+1: 1 min, 5 min, 15 min, 1 h, 6 h. */
export const RETRY_DELAYS_MS = Object.freeze([60_000, 300_000, 900_000, 3_600_000, 21_600_000]);
const REQUEST_TIMEOUT_MS = 10_000;
const LEASE = "INTERVAL '2 minutes'";
const RETENTION_DAYS = 30;

const snippet = (v) => (v == null ? null : String(v).slice(0, 500));

export function createDispatcher({ pool, http = axios, log = console, tickMs = 5000 }) {
  let timer;
  let pruneTimer;
  let listener;
  let stopped = false;
  let ticking = false;

  /** One HTTP attempt for a claimed delivery row. Never throws. */
  async function attempt(delivery) {
    const started = Date.now();
    let statusCode = null;
    let error = null;
    let responseSnippet = null;
    let webhook = null;
    let disabled = false;

    try {
      const { rows } = await pool.query('SELECT id, url, secret_sealed, is_active FROM tenant_webhooks WHERE id = $1', [delivery.webhook_id]);
      webhook = rows[0];
      if (!webhook || (!webhook.is_active && !delivery.is_test)) {
        disabled = true;
        error = 'Subscription was disabled or deleted';
      } else {
        await assertSafeUrl(webhook.url); // re-checked on every attempt (DNS can change)
        const body = JSON.stringify(delivery.payload);
        const secret = openSecret(webhook.secret_sealed, webhook.id);
        const { timestamp, signature } = signWebhookBody(body, secret);
        const response = await http({
          method: 'POST',
          url: webhook.url,
          data: body,
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'FlowTicket-Webhooks/1.0',
            'X-FlowTicket-Event': delivery.event_type,
            'X-FlowTicket-Delivery': delivery.id,
            'X-FlowTicket-Attempt': String(delivery.attempt_count + 1),
            'X-Webhook-Timestamp': timestamp,
            'X-Webhook-Signature': signature,
          },
          timeout: REQUEST_TIMEOUT_MS,
          maxContentLength: 1_000_000,
          responseType: 'text',
          transformResponse: [(d) => d],
          validateStatus: () => true, // judge the status ourselves; 3xx is a failure (redirects are not followed)
          ...ssrfSafeAxiosOptions(),
        });
        statusCode = response.status;
        responseSnippet = snippet(response.data);
        if (statusCode < 200 || statusCode >= 300) error = `Endpoint answered HTTP ${statusCode}`;
      }
    } catch (e) {
      error = e?.code === 'ECONNABORTED' ? `Timed out after ${REQUEST_TIMEOUT_MS / 1000} s` : snippet(e?.message || 'Delivery failed');
    }

    const durationMs = Date.now() - started;
    const attemptNo = delivery.attempt_count + 1;
    const ok = !error;
    const finalAttempt = disabled || attemptNo >= MAX_ATTEMPTS || delivery.is_test;
    const status = ok ? 'success' : finalAttempt ? 'failed' : 'retrying';
    const nextAt = !ok && !finalAttempt ? new Date(Date.now() + RETRY_DELAYS_MS[attemptNo - 1]) : null;

    try {
      await pool.query(
        `INSERT INTO tenant_webhook_attempts (delivery_id, attempt_no, status_code, error, response_snippet, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [delivery.id, attemptNo, statusCode, error, responseSnippet, durationMs]
      );
      await pool.query(
        `UPDATE tenant_webhook_deliveries
            SET status = $2, attempt_count = $3, next_attempt_at = $4, last_status_code = $5, last_error = $6,
                completed_at = CASE WHEN $2 IN ('success', 'failed') THEN NOW() ELSE NULL END
          WHERE id = $1`,
        [delivery.id, status, attemptNo, nextAt, statusCode, error]
      );
      if (webhook && !disabled) {
        await pool.query(
          `UPDATE tenant_webhooks
              SET last_delivery_at = NOW(), last_status_code = $2,
                  consecutive_failures = CASE WHEN $3 THEN 0 ELSE consecutive_failures + 1 END
            WHERE id = $1`,
          [webhook.id, statusCode, ok]
        );
      }
    } catch (e) {
      log.error?.('webhooks: could not record delivery result:', e.message);
    }
    return { ok, status, statusCode, error, durationMs, attemptNo, responseSnippet };
  }

  /** Claim due deliveries (lease) and attempt them. */
  async function tick() {
    if (ticking || stopped) return;
    ticking = true;
    try {
      for (;;) {
        const { rows } = await pool.query(
          `UPDATE tenant_webhook_deliveries d SET next_attempt_at = NOW() + ${LEASE}
            WHERE d.id IN (
              SELECT id FROM tenant_webhook_deliveries
               WHERE status IN ('pending', 'retrying') AND next_attempt_at IS NOT NULL AND next_attempt_at <= NOW()
               ORDER BY next_attempt_at LIMIT 20 FOR UPDATE SKIP LOCKED)
          RETURNING d.*`
        );
        if (rows.length === 0) break;
        await Promise.all(rows.map((r) => attempt(r)));
      }
    } catch (e) {
      log.error?.('webhooks: delivery worker error:', e.message);
    } finally {
      ticking = false;
    }
  }

  /** Create one delivery per active subscription of the tenant that wants `type`. Returns the delivery ids. */
  async function enqueue({ tenantId, type, data, eventId = crypto.randomUUID() }) {
    const subs = await pool.query('SELECT id FROM tenant_webhooks WHERE tenant_id = $1 AND is_active AND $2 = ANY (events)', [tenantId, type]);
    if (subs.rowCount === 0) return [];
    const payload = buildEnvelope({ eventId, type, tenantId, data });
    const ids = [];
    for (const sub of subs.rows) {
      const ins = await pool.query(
        `INSERT INTO tenant_webhook_deliveries (webhook_id, tenant_id, event_id, event_type, payload, next_attempt_at)
         VALUES ($1, $2, $3, $4, $5, NOW()) RETURNING id`,
        [sub.id, tenantId, eventId, type, JSON.stringify(payload)]
      );
      ids.push(ins.rows[0].id);
    }
    setImmediate(tick);
    return ids;
  }

  async function handleNotification(note) {
    try {
      if (!note?.ticket_id || !note?.tenant_id) return;
      // Cheap exit: nothing subscribed for this tenant.
      const any = await pool.query('SELECT 1 FROM tenant_webhooks WHERE tenant_id = $1 AND is_active LIMIT 1', [note.tenant_id]);
      if (any.rowCount === 0) return;
      let ticketRow = null;
      if (note.op !== 'deleted') {
        const { rows } = await pool.query(
          `SELECT t.*, c.name AS creator_name, c.email AS creator_email, a.name AS assignee_name, a.email AS assignee_email
             FROM tickets t LEFT JOIN users c ON c.id = t.created_by LEFT JOIN users a ON a.id = t.assigned_to
            WHERE t.id = $1 AND t.tenant_id = $2`,
          [note.ticket_id, note.tenant_id]
        );
        ticketRow = rows[0] || null;
      }
      for (const ev of eventsForNotification(note, ticketRow)) {
        await enqueue({ tenantId: note.tenant_id, type: ev.type, data: ev.data });
      }
    } catch (e) {
      log.error?.('webhooks: could not process ticket event:', e.message);
    }
  }

  /** Send a one-off test event now. No retries. */
  async function sendTest(webhook, { actorEmail } = {}) {
    const payload = buildEnvelope({
      eventId: crypto.randomUUID(), type: 'webhook.test', tenantId: webhook.tenant_id,
      data: { message: 'This is a test event from FlowTicket.', triggered_by: actorEmail || null },
    });
    const ins = await pool.query(
      `INSERT INTO tenant_webhook_deliveries (webhook_id, tenant_id, event_id, event_type, payload, is_test, next_attempt_at)
       VALUES ($1, $2, $3, 'webhook.test', $4, true, NULL) RETURNING *`,
      [webhook.id, webhook.tenant_id, payload.id, JSON.stringify(payload)]
    );
    return attempt(ins.rows[0]);
  }

  async function listen() {
    if (stopped) return;
    const client = new pg.Client(pool.options);
    let reconnecting = false;
    const retry = (why) => {
      if (reconnecting || stopped) return;
      reconnecting = true;
      log.warn?.(`webhooks: ticket event listener lost (${why}); reconnecting in 5 s`);
      client.removeAllListeners();
      client.end().catch(() => {});
      setTimeout(() => listen().catch(() => {}), 5000).unref?.();
    };
    client.on('error', (e) => retry(e.message));
    client.on('end', () => retry('connection closed'));
    client.on('notification', (msg) => {
      try { handleNotification(JSON.parse(msg.payload)); } catch (e) { log.error?.('webhooks: bad notification payload', e.message); }
    });
    try {
      await client.connect();
      await client.query('LISTEN flowticket_ticket_events');
      listener = client;
      log.log?.('webhooks: listening for ticket events');
    } catch (e) {
      retry(e.message);
    }
  }

  async function prune() {
    try {
      await pool.query(`DELETE FROM tenant_webhook_deliveries WHERE created_at < NOW() - INTERVAL '${RETENTION_DAYS} days'`);
    } catch (e) {
      log.error?.('webhooks: prune failed:', e.message);
    }
  }

  function start() {
    stopped = false;
    listen().catch((e) => log.error?.('webhooks: listener failed to start:', e.message));
    timer = setInterval(tick, tickMs);
    timer.unref?.();
    pruneTimer = setInterval(prune, 3_600_000);
    pruneTimer.unref?.();
    setTimeout(tick, 2000).unref?.();
  }

  async function stop() {
    stopped = true;
    clearInterval(timer);
    clearInterval(pruneTimer);
    if (listener) { listener.removeAllListeners(); await listener.end().catch(() => {}); }
  }

  return { start, stop, tick, enqueue, attempt, handleNotification, sendTest };
}
