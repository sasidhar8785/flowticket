/** Outbound webhook subscriptions: /api/v2/webhooks (gateway: /api/webhooks). Tenant admins only. */
import { assertSafeUrl } from '../../../shared/ssrf-guard.js';
import { WEBHOOK_EVENTS, isValidEvent } from './events.js';
import { createDispatcher, MAX_ATTEMPTS, RETRY_DELAYS_MS } from './dispatcher.js';
import { generateWebhookSecret, sealSecret, secretHint } from './secret.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_WEBHOOKS_PER_TENANT = 20;
const PUBLIC_COLUMNS = `id, name, url, events, is_active, secret_hint, created_at, updated_at, last_delivery_at,
  last_status_code, consecutive_failures`;

/** Returns an error string or null. */
export function validateWebhookBody(body, { partial }) {
  const has = (k) => body[k] !== undefined;
  if (!partial || has('name')) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 120) return 'name is required (max 120 characters)';
  }
  if (!partial || has('events')) {
    if (!Array.isArray(body.events) || body.events.length === 0) return 'events must be a non-empty array';
    const bad = body.events.filter((e) => !isValidEvent(e));
    if (bad.length) return `unknown event(s): ${bad.join(', ')}. Available: ${WEBHOOK_EVENTS.join(', ')}`;
  }
  if (has('is_active') && typeof body.is_active !== 'boolean') return 'is_active must be true or false';
  return null;
}

export function mountWebhookRoutes(app, { pool, authenticateToken, requireTenantAdmin, start = true }) {
  const dispatcher = createDispatcher({ pool });
  if (start) dispatcher.start();

  const guard = [authenticateToken, requireTenantAdmin];
  const tenantOf = (req) => req.tenantId || req.user?.tenantId;

  async function checkUrl(url) {
    try {
      await assertSafeUrl(url);
      return null;
    } catch (e) {
      return `Invalid webhook URL: ${e.message}`;
    }
  }

  async function findOwned(req, res) {
    const { id } = req.params;
    if (!UUID_RE.test(id)) { res.status(404).json({ error: 'Webhook not found' }); return null; }
    const { rows } = await pool.query('SELECT * FROM tenant_webhooks WHERE id = $1 AND tenant_id = $2', [id, tenantOf(req)]);
    if (!rows[0]) { res.status(404).json({ error: 'Webhook not found' }); return null; }
    return rows[0];
  }

  app.get('/api/v2/webhooks/events', ...guard, (req, res) => {
    res.json({ data: WEBHOOK_EVENTS, retry: { max_attempts: MAX_ATTEMPTS, delays_seconds: RETRY_DELAYS_MS.map((ms) => ms / 1000) } });
  });

  app.get('/api/v2/webhooks', ...guard, async (req, res) => {
    try {
      const { rows } = await pool.query(`SELECT ${PUBLIC_COLUMNS} FROM tenant_webhooks WHERE tenant_id = $1 ORDER BY created_at DESC`, [tenantOf(req)]);
      res.json({ data: rows });
    } catch (error) {
      console.error('Error listing webhooks:', error);
      res.status(500).json({ error: 'Failed to list webhooks' });
    }
  });

  app.post('/api/v2/webhooks', ...guard, async (req, res) => {
    try {
      const invalid = validateWebhookBody(req.body || {}, { partial: false }) || await checkUrl(req.body?.url);
      if (invalid) return res.status(400).json({ error: invalid });
      const tenantId = tenantOf(req);
      const count = await pool.query('SELECT COUNT(*)::int AS n FROM tenant_webhooks WHERE tenant_id = $1', [tenantId]);
      if (count.rows[0].n >= MAX_WEBHOOKS_PER_TENANT) return res.status(400).json({ error: `At most ${MAX_WEBHOOKS_PER_TENANT} webhooks per organization` });

      const { rows: idRows } = await pool.query('SELECT gen_random_uuid() AS id');
      const id = idRows[0].id;
      const secret = generateWebhookSecret();
      const { rows } = await pool.query(
        `INSERT INTO tenant_webhooks (id, tenant_id, name, url, events, secret_sealed, secret_hint, is_active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${PUBLIC_COLUMNS}`,
        [id, tenantId, req.body.name.trim(), req.body.url, [...new Set(req.body.events)], sealSecret(secret, id), secretHint(secret),
          req.body.is_active !== false, req.user.userId || req.user.id]
      );
      res.status(201).json({ data: { ...rows[0], secret }, message: 'Store the secret now; it is not shown again.' });
    } catch (error) {
      console.error('Error creating webhook:', error);
      res.status(500).json({ error: 'Failed to create webhook' });
    }
  });

  app.put('/api/v2/webhooks/:id', ...guard, async (req, res) => {
    try {
      const existing = await findOwned(req, res);
      if (!existing) return;
      const body = req.body || {};
      const invalid = validateWebhookBody(body, { partial: true }) || (body.url !== undefined ? await checkUrl(body.url) : null);
      if (invalid) return res.status(400).json({ error: invalid });
      const sets = [];
      const values = [];
      const add = (col, v) => { values.push(v); sets.push(`${col} = $${values.length}`); };
      if (body.name !== undefined) add('name', body.name.trim());
      if (body.url !== undefined) add('url', body.url);
      if (body.events !== undefined) add('events', [...new Set(body.events)]);
      if (body.is_active !== undefined) add('is_active', body.is_active);
      if (sets.length === 0) return res.status(400).json({ error: 'No valid fields to update' });
      values.push(existing.id);
      const { rows } = await pool.query(`UPDATE tenant_webhooks SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${values.length} RETURNING ${PUBLIC_COLUMNS}`, values);
      res.json({ data: rows[0] });
    } catch (error) {
      console.error('Error updating webhook:', error);
      res.status(500).json({ error: 'Failed to update webhook' });
    }
  });

  app.delete('/api/v2/webhooks/:id', ...guard, async (req, res) => {
    try {
      const existing = await findOwned(req, res);
      if (!existing) return;
      await pool.query('DELETE FROM tenant_webhooks WHERE id = $1', [existing.id]);
      res.json({ message: 'Webhook deleted' });
    } catch (error) {
      console.error('Error deleting webhook:', error);
      res.status(500).json({ error: 'Failed to delete webhook' });
    }
  });

  app.post('/api/v2/webhooks/:id/rotate-secret', ...guard, async (req, res) => {
    try {
      const existing = await findOwned(req, res);
      if (!existing) return;
      const secret = generateWebhookSecret();
      await pool.query('UPDATE tenant_webhooks SET secret_sealed = $2, secret_hint = $3, updated_at = NOW() WHERE id = $1', [existing.id, sealSecret(secret, existing.id), secretHint(secret)]);
      res.json({ data: { id: existing.id, secret, secret_hint: secretHint(secret) }, message: 'Store the secret now; it is not shown again. The old secret no longer verifies new deliveries.' });
    } catch (error) {
      console.error('Error rotating webhook secret:', error);
      res.status(500).json({ error: 'Failed to rotate secret' });
    }
  });

  app.post('/api/v2/webhooks/:id/test', ...guard, async (req, res) => {
    try {
      const existing = await findOwned(req, res);
      if (!existing) return;
      const result = await dispatcher.sendTest(existing, { actorEmail: req.user.email });
      res.json({ data: { success: result.ok, status_code: result.statusCode, error: result.error, duration_ms: result.durationMs, response_snippet: result.responseSnippet } });
    } catch (error) {
      console.error('Error sending test webhook:', error);
      res.status(500).json({ error: 'Failed to send test event' });
    }
  });

  // Last N delivery attempts (newest first) with the HTTP status the endpoint answered.
  app.get('/api/v2/webhooks/:id/deliveries', ...guard, async (req, res) => {
    try {
      const existing = await findOwned(req, res);
      if (!existing) return;
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
      const { rows } = await pool.query(
        `SELECT a.id, a.delivery_id, d.event_type, d.event_id, a.attempt_no, a.status_code, a.error, a.response_snippet, a.duration_ms,
                a.attempted_at, d.status AS delivery_status, d.next_attempt_at, d.is_test
           FROM tenant_webhook_attempts a JOIN tenant_webhook_deliveries d ON d.id = a.delivery_id
          WHERE d.webhook_id = $1 ORDER BY a.attempted_at DESC, a.id DESC LIMIT $2`,
        [existing.id, limit]
      );
      res.json({ data: rows });
    } catch (error) {
      console.error('Error listing webhook deliveries:', error);
      res.status(500).json({ error: 'Failed to list deliveries' });
    }
  });

  return dispatcher;
}
