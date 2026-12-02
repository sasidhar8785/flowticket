/**
 * Inbound workflow triggers and tenant workflow settings.
 *
 *   POST /hooks/:workflowId                public. "Webhook" trigger: HMAC signed request from an external system
 *                                           (gateway: POST /api/workflow-hooks/:workflowId, no JWT).
 *   POST /workflows/:id/trigger            "API call" trigger: staff JWT or an API key with the `workflows:run` scope
 *                                           (the gateway turns the key into a tenant scoped agent token).
 *   GET  /workflows/:id/webhook            webhook URL + secret status of a workflow (never the secret).
 *   POST /workflows/:id/webhook/rotate     (admin) create / replace the signing secret; returned ONCE.
 *   GET  /workflows/settings               tenant workflow settings ({customScriptsEnabled, escalationLevels}).
 *   PUT  /workflows/settings               (admin) change them (escalationLevels maps L1-L4 to users, roles or team_manager).
 *   GET  /workflows/trigger-types          the trigger types the engine can start workflows from.
 *
 * Signing scheme (shared/webhook-signature.js): `X-Webhook-Timestamp: <unix seconds>`,
 * `X-Webhook-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">`, tolerance 5 minutes, an exact replay
 * of a signature inside the window is refused. Every failure of the public route that could reveal whether a workflow
 * exists (unknown id, no secret, bad signature) answers the same 401.
 *
 * Both trigger routes start the real durable engine (executionService.executeWorkflow) with
 * `{trigger: 'webhook' | 'api_call', payload, ticket?}`, are tenant scoped, honour the active flag and
 * the workflow's trigger type, and the run shows up in the execution history like any other.
 */

import crypto from 'node:crypto';
import express from 'express';
import { signWebhookBody, verifyWebhookSignature } from '../../shared/webhook-signature.js';
import { CUSTOM_SCRIPTS_SETTING } from './workflowActionsSafe.js';
import { TRIGGER_TYPES } from './triggerTypes.js';
import roles from '../../shared/roles.cjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TICKET_ID_RE = /^[A-Za-z0-9_-]{1,50}$/;
const SECRET_PREFIX = 'whsec_';
export const WEBHOOK_TOLERANCE_SECONDS = 300;
export const WEBHOOK_MAX_BODY_BYTES = 256 * 1024;

const LEVEL_KEYS = ['L1', 'L2', 'L3', 'L4'];
/** escalationLevels as stored: { L1?: string[] ... } (tokens: user id / e-mail, role:<role>, team_manager). */
function normalizeEscalationLevels(raw) {
  const out = {};
  for (const k of LEVEL_KEYS) {
    const v = raw && typeof raw === 'object' ? raw[k] : undefined;
    const list = (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).map((x) => String(x).trim()).filter(Boolean);
    if (list.length) out[k] = list;
  }
  return out;
}
function parseEscalationLevels(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'escalationLevels must be an object with keys L1 to L4' };
  for (const key of Object.keys(raw)) if (!LEVEL_KEYS.includes(key)) return { error: `Unknown escalation level "${key}" (use L1, L2, L3, L4)` };
  const value = {};
  for (const k of LEVEL_KEYS) {
    const v = raw[k];
    if (v === undefined || v === null || v === '') continue;
    const list = (Array.isArray(v) ? v : String(v).split(/[,;\n]/)).map((x) => String(x).trim()).filter(Boolean);
    if (list.length > 5) return { error: `${k}: at most 5 entries` };
    for (const t of list) {
      if (t.length > 200) return { error: `${k}: an entry is too long` };
      if (!(t === 'team_manager' || /^role:(agent|tenant_admin|global_admin)$/.test(t) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t))) {
        return { error: `${k}: "${t}" is not a user e-mail, user id, "team_manager" or "role:agent" / "role:tenant_admin"` };
      }
    }
    if (list.length) value[k] = list;
  }
  return { value };
}

export function generateWebhookSecret() {
  return SECRET_PREFIX + crypto.randomBytes(32).toString('hex');
}

/** Tiny fixed-window limiter (per key); the public route must not be a free CPU / DB hammer. */
export function createWindowLimiter({ windowMs = 60_000, max = 60, now = () => Date.now() } = {}) {
  const hits = new Map();
  return (key) => {
    const t = now();
    const entry = hits.get(key);
    if (!entry || t - entry.start >= windowMs) {
      if (hits.size > 5000) hits.clear();
      hits.set(key, { start: t, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= max;
  };
}

const asDefinition = (raw) => {
  if (!raw) return {};
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
  return raw;
};

export function triggerTypeOfDefinition(def) {
  const d = asDefinition(def);
  const direct = d.triggerType;
  if (typeof direct === 'string' && direct) return direct;
  const node = (d.nodes || []).find((n) => n?.type === 'trigger');
  const fromNode = node?.data?.config?.triggerType || node?.data?.triggerType;
  return typeof fromNode === 'string' ? fromNode : '';
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {object} o
 * @param {{query: Function}} o.db
 * @param {{executeWorkflow: Function}} o.executionService
 * @param {Function} o.authenticateToken
 * @param {{get: Function, set: Function}} o.tenantSettings
 * @param {{seal: Function, open: Function, isConfigured: Function}} o.secretBox
 */
export function createInboundRouter({
  db, executionService, authenticateToken, tenantSettings, secretBox, limiters = {},
  publicBaseUrl = process.env.PUBLIC_API_URL || process.env.API_PUBLIC_URL || '', now = () => Date.now(), log = console
}) {
  const router = express.Router();
  const general = limiters.general || ((req, res, next) => next());
  const strict = limiters.strict || ((req, res, next) => next());
  const perHook = createWindowLimiter({ windowMs: 60_000, max: 120, now });
  const perIp = createWindowLimiter({ windowMs: 60_000, max: 300, now });
  const perTenantTrigger = createWindowLimiter({ windowMs: 60_000, max: 120, now });
  // automation calls the trigger route often: the shared 20-per-window limiter would be far too tight, so limit per tenant
  const triggerLimit = (req, res, next) => {
    if (perTenantTrigger(`tenant:${req.user?.tenantId || req.ip}`)) return next();
    res.set('Retry-After', '60');
    return res.status(429).json({ success: false, code: 'RATE_LIMITED', error: 'Too many workflow triggers; slow down' });
  };
  const seenSignatures = new Map(); // `${workflowId}:${signature}` -> expiry ms (exact replays inside the tolerance window)

  const rememberSignature = (key) => {
    const t = now();
    if (seenSignatures.size > 10_000) { for (const [k, exp] of seenSignatures) if (exp <= t) seenSignatures.delete(k); }
    if (seenSignatures.size > 10_000) seenSignatures.clear();
    if ((seenSignatures.get(key) || 0) > t) return false;
    seenSignatures.set(key, t + (WEBHOOK_TOLERANCE_SECONDS + 60) * 1000);
    return true;
  };

  const isAdmin = (req) => roles.hasLevel(req.user, 'admin');

  async function loadWorkflow(workflowId, tenantId) {
    const res = await db.query(
      'SELECT id, tenant_id, name, status, is_active, definition FROM workflows WHERE id = $1 AND tenant_id = $2',
      [workflowId, tenantId]
    );
    return res.rows[0] || null;
  }

  /** Run the workflow for an inbound trigger. Returns {status, body}. */
  async function startRun(workflow, { trigger, payload, ticketId }) {
    if (workflow.status !== 'active' || workflow.is_active === false) {
      return { status: 409, body: { success: false, code: 'WORKFLOW_INACTIVE', error: 'This workflow is not active. Activate it to accept triggers.' } };
    }
    const context = { trigger, payload };
    if (ticketId) context.ticket = { id: ticketId };
    try {
      const out = await executionService.executeWorkflow(workflow.id, context, workflow.tenant_id);
      return { status: 200, body: { success: true, executionId: out.executionId, status: out.status } };
    } catch (error) {
      if (/not found in this tenant/i.test(error.message)) return { status: 404, body: { success: false, code: 'TICKET_NOT_FOUND', error: error.message } };
      log.error?.(`[workflow-inbound] ${trigger} run of ${workflow.id} failed: ${error.message}`);
      return { status: 422, body: { success: false, code: 'WORKFLOW_FAILED', executionId: error.executionId || null, status: 'failed', error: error.message } };
    }
  }

  function parseTicketId(raw) {
    if (raw === undefined || raw === null || raw === '') return { ok: true, id: null };
    const id = String(raw).trim();
    return TICKET_ID_RE.test(id) ? { ok: true, id } : { ok: false };
  }

  // ------------------------------------------------------------------ settings + discovery (before /workflows/:id)

  router.get('/workflows/settings', general, authenticateToken, async (req, res) => {
    try {
      const s = (await tenantSettings.get(req.user.tenantId)) || {};
      res.json({ success: true, data: { customScriptsEnabled: s[CUSTOM_SCRIPTS_SETTING] === true, escalationLevels: normalizeEscalationLevels(s.escalationLevels) } });
    } catch (error) {
      log.error?.('[workflow-settings] read failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not load the workflow settings' });
    }
  });

  router.put('/workflows/settings', strict, authenticateToken, async (req, res) => {
    try {
      if (!isAdmin(req)) return res.status(403).json({ success: false, error: 'Only a workspace admin can change workflow settings' });
      const body = req.body || {};
      const hasScripts = body.customScriptsEnabled !== undefined;
      const hasLevels = body.escalationLevels !== undefined;
      if (!hasScripts && !hasLevels) return res.status(400).json({ success: false, error: 'Nothing to change: send customScriptsEnabled and/or escalationLevels' });
      if (hasScripts && typeof body.customScriptsEnabled !== 'boolean') {
        return res.status(400).json({ success: false, error: 'customScriptsEnabled must be true or false' });
      }
      const patch = {};
      if (hasScripts) patch[CUSTOM_SCRIPTS_SETTING] = body.customScriptsEnabled;
      if (hasLevels) {
        const parsed = parseEscalationLevels(body.escalationLevels);
        if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
        patch.escalationLevels = parsed.value;
      }
      await tenantSettings.set(req.user.tenantId, patch);
      if (hasScripts) log.info?.(`[workflow-settings] tenant ${req.user.tenantId}: custom scripts ${body.customScriptsEnabled ? 'ENABLED' : 'disabled'} by ${req.user.userId || req.user.id}`);
      if (hasLevels) log.info?.(`[workflow-settings] tenant ${req.user.tenantId}: escalation levels changed by ${req.user.userId || req.user.id}`);
      const current = (await tenantSettings.get(req.user.tenantId)) || {};
      res.json({ success: true, data: { customScriptsEnabled: current[CUSTOM_SCRIPTS_SETTING] === true, escalationLevels: normalizeEscalationLevels(current.escalationLevels) } });
    } catch (error) {
      log.error?.('[workflow-settings] update failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not save the workflow settings' });
    }
  });

  router.get('/workflows/trigger-types', general, authenticateToken, (req, res) => {
    res.json({ success: true, data: TRIGGER_TYPES });
  });

  // ------------------------------------------------------------------ API call trigger

  router.post('/workflows/:id/trigger', authenticateToken, triggerLimit, async (req, res) => {
    try {
      const { id } = req.params;
      if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'Invalid workflow ID' });
      if (roles.isCustomer(req.user)) return res.status(403).json({ success: false, error: 'Viewers cannot trigger workflows' });
      // an API key may only carry the workflows:run scope for this route (the gateway enforces it; double check here)
      if (req.user?.authType === 'api_key' && !(Array.isArray(req.user.scopes) && req.user.scopes.includes('workflows:run'))) {
        return res.status(403).json({ success: false, code: 'API_KEY_SCOPE', error: 'This API key lacks the workflows:run scope' });
      }
      const body = req.body;
      if (body !== undefined && body !== null && !isPlainObject(body)) return res.status(400).json({ success: false, error: 'The body must be a JSON object' });
      const payload = body?.payload === undefined ? {} : body.payload;
      if (!isPlainObject(payload)) return res.status(400).json({ success: false, error: 'payload must be a JSON object' });
      const ticket = parseTicketId(body?.ticketId ?? body?.ticket_id);
      if (!ticket.ok) return res.status(400).json({ success: false, error: 'ticketId is not a valid ticket id' });

      const workflow = await loadWorkflow(id, req.user.tenantId);
      if (!workflow) return res.status(404).json({ success: false, error: 'Workflow not found' });
      if (triggerTypeOfDefinition(workflow.definition) !== 'api_call') {
        return res.status(409).json({ success: false, code: 'WRONG_TRIGGER', error: 'This workflow does not use the "API call" trigger. Change its trigger to API call to start it this way.' });
      }
      const out = await startRun(workflow, { trigger: 'api_call', payload, ticketId: ticket.id });
      res.status(out.status).json(out.body);
    } catch (error) {
      log.error?.('[workflow-inbound] api trigger failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not start the workflow' });
    }
  });

  // ------------------------------------------------------------------ webhook management

  router.get('/workflows/:id/webhook', general, authenticateToken, async (req, res) => {
    try {
      const { id } = req.params;
      if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'Invalid workflow ID' });
      const workflow = await loadWorkflow(id, req.user.tenantId);
      if (!workflow) return res.status(404).json({ success: false, error: 'Workflow not found' });
      const row = (await db.query(
        'SELECT secret_preview, rotated_at, last_delivery_at, delivery_count FROM workflow_webhooks WHERE workflow_id = $1 AND tenant_id = $2',
        [id, req.user.tenantId]
      )).rows[0];
      const path = `/api/workflow-hooks/${id}`;
      res.json({
        success: true,
        data: {
          workflowId: id,
          triggerConfigured: triggerTypeOfDefinition(workflow.definition) === 'webhook',
          active: workflow.status === 'active' && workflow.is_active !== false,
          hasSecret: Boolean(row),
          secretPreview: row?.secret_preview || null,
          rotatedAt: row?.rotated_at || null,
          lastDeliveryAt: row?.last_delivery_at || null,
          deliveryCount: row?.delivery_count || 0,
          path,
          url: publicBaseUrl ? `${String(publicBaseUrl).replace(/\/+$/, '').replace(/\/api$/, '')}${path}` : null,
          signing: {
            timestampHeader: 'X-Webhook-Timestamp',
            signatureHeader: 'X-Webhook-Signature',
            algorithm: 'sha256=HMAC-SHA256(secret, "<timestamp>.<raw body>")',
            toleranceSeconds: WEBHOOK_TOLERANCE_SECONDS
          }
        }
      });
    } catch (error) {
      log.error?.('[workflow-inbound] webhook info failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not load the webhook settings' });
    }
  });

  router.post('/workflows/:id/webhook/rotate', strict, authenticateToken, async (req, res) => {
    try {
      if (!isAdmin(req)) return res.status(403).json({ success: false, error: 'Only a workspace admin can create or rotate a webhook secret' });
      const { id } = req.params;
      if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'Invalid workflow ID' });
      if (!secretBox.isConfigured()) {
        return res.status(503).json({ success: false, code: 'ENCRYPTION_NOT_CONFIGURED', error: 'Webhook secrets cannot be stored: set INTEGRATION_ENCRYPTION_KEY on the server' });
      }
      const workflow = await loadWorkflow(id, req.user.tenantId);
      if (!workflow) return res.status(404).json({ success: false, error: 'Workflow not found' });
      const secret = generateWebhookSecret();
      await db.query(
        `INSERT INTO workflow_webhooks (workflow_id, tenant_id, secret_sealed, secret_preview, rotated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (workflow_id) DO UPDATE SET secret_sealed = EXCLUDED.secret_sealed, secret_preview = EXCLUDED.secret_preview, rotated_at = NOW()`,
        [id, req.user.tenantId, secretBox.seal(secret, id), secret.slice(0, SECRET_PREFIX.length + 4)]
      );
      log.info?.(`[workflow-inbound] webhook secret rotated for workflow ${id} (tenant ${req.user.tenantId})`);
      res.json({ success: true, data: { workflowId: id, secret, secretPreview: secret.slice(0, SECRET_PREFIX.length + 4), path: `/api/workflow-hooks/${id}` } });
    } catch (error) {
      log.error?.('[workflow-inbound] rotate failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not create the webhook secret' });
    }
  });

  // ------------------------------------------------------------------ webhook trigger (public)

  router.post('/hooks/:workflowId', async (req, res) => {
    const reject = (status, code, error) => res.status(status).json({ success: false, code, error });
    try {
      const { workflowId } = req.params;
      if (!perIp(`ip:${req.ip}`) || !perHook(`wf:${workflowId}`)) {
        res.set('Retry-After', '60');
        return reject(429, 'RATE_LIMITED', 'Too many requests');
      }
      const unauthorized = () => reject(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
      if (!UUID_RE.test(workflowId)) return unauthorized();

      const declared = parseInt(req.headers['content-length'] || '0', 10);
      if (declared > WEBHOOK_MAX_BODY_BYTES) return reject(413, 'PAYLOAD_TOO_LARGE', 'Payload too large');
      const rawBody = typeof req.rawBody === 'string' ? req.rawBody : Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : '';
      if (declared > 0 && rawBody === '') return reject(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the payload as application/json');
      if (rawBody.length > WEBHOOK_MAX_BODY_BYTES) return reject(413, 'PAYLOAD_TOO_LARGE', 'Payload too large');

      const row = (await db.query(
        `SELECT h.secret_sealed, w.id, w.tenant_id, w.name, w.status, w.is_active, w.definition
           FROM workflow_webhooks h JOIN workflows w ON w.id = h.workflow_id AND w.tenant_id = h.tenant_id
          WHERE h.workflow_id = $1`,
        [workflowId]
      )).rows[0];
      let secret = null;
      if (row) { try { secret = secretBox.open(row.secret_sealed, workflowId); } catch { secret = null; } }
      const verdict = verifyWebhookSignature({
        rawBody,
        signature: req.header('x-webhook-signature'),
        timestamp: req.header('x-webhook-timestamp'),
        secret: secret || crypto.randomBytes(16).toString('hex'), // constant work for unknown workflows
        toleranceSeconds: WEBHOOK_TOLERANCE_SECONDS,
        now: now()
      });
      if (!row || !secret || !verdict.valid) return unauthorized();
      if (!rememberSignature(`${workflowId}:${req.header('x-webhook-signature')}`)) return reject(409, 'REPLAY', 'This delivery was already received');

      // from here on the caller is authentic
      if (triggerTypeOfDefinition(row.definition) !== 'webhook') {
        return reject(409, 'WRONG_TRIGGER', 'This workflow does not use the "Webhook" trigger');
      }
      const body = req.body;
      if (body !== undefined && body !== null && !isPlainObject(body)) return reject(400, 'INVALID_BODY', 'The body must be a JSON object');
      const payload = isPlainObject(body) ? body : {};
      const ticket = parseTicketId(payload.ticketId ?? payload.ticket_id);
      if (!ticket.ok) return reject(400, 'INVALID_BODY', 'ticketId is not a valid ticket id');

      db.query('UPDATE workflow_webhooks SET last_delivery_at = NOW(), delivery_count = delivery_count + 1 WHERE workflow_id = $1', [workflowId])
        .catch((e) => log.warn?.(`[workflow-inbound] could not record delivery: ${e.message}`));
      const out = await startRun(row, { trigger: 'webhook', payload, ticketId: ticket.id });
      res.status(out.status).json(out.body);
    } catch (error) {
      log.error?.('[workflow-inbound] webhook delivery failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not start the workflow' });
    }
  });

  return router;
}

export { signWebhookBody };
