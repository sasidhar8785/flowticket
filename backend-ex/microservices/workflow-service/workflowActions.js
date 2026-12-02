/**
 * Real executors for workflow "action" nodes.
 *
 * Everything here talks to the outside world only through injected dependencies
 * (`db`, `http`, `notifier`, ...), so it can be unit tested with fakes and never
 * imports server.js.
 *
 * Contract:
 *  - every ticket mutation is scoped by `tenant_id = context.tenantId` and recorded in ticket_activities
 *  - an action either does what it says or throws (ActionError / UnsupportedActionError) so the node FAILS
 *  - action types that have no backing implementation are listed in UNSUPPORTED_ACTIONS and fail with a
 *    clear message; unknown action types fail too. Nothing reports "success" without doing the work.
 */

import { deepReplacePlaceholders, parseDurationMs } from './workflowUtils.js';
import { setTicketCustomFieldValues, customFieldActivityDetailsFor } from '../../shared/ticket-custom-fields.js';
import { createAdvancedExecutors } from './workflowActionsAdvanced.js';
import { createExtraExecutors } from './workflowActionsExtra.js';
import { createMcpExecutors } from './workflowActionsMcp.js';
import { createSafeExecutors } from './workflowActionsSafe.js';
import { ActionError, UnsupportedActionError, MAX_WAIT_MS, pausedResult } from './workflowErrors.js';
import { createRequire } from 'node:module';

// Metrics are optional here: the frontend unit tests import this module without the backend's dependencies installed.
let recordStatusChange = () => {};
try {
  const { businessMetrics } = createRequire(import.meta.url)('../../shared/business-metrics.cjs');
  recordStatusChange = (from, to) => businessMetrics.recordStatusChange(from, to);
} catch { /* prom-client is not installed: nothing to count */ }

export { ActionError, UnsupportedActionError, MAX_WAIT_MS, pausedResult };

export const TICKET_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];
export const TICKET_PRIORITIES = ['low', 'medium', 'high', 'critical'];

/** Names used by the different workflow builders -> one canonical implementation. */
export const ACTION_ALIASES = {
  set_status: 'set_status', change_status: 'set_status', update_status: 'set_status',
  close_ticket: 'close_ticket', reopen_ticket: 'reopen_ticket',
  set_priority: 'set_priority', change_priority: 'set_priority',
  assign: 'assign', assign_ticket: 'assign', assign_user: 'assign', assign_to: 'assign',
  add_tag: 'add_tags', add_tags: 'add_tags', remove_tag: 'remove_tags', remove_tags: 'remove_tags',
  set_due_date: 'set_due_date',
  update_ticket: 'update_field', update_field: 'update_field',
  update_custom_field: 'update_custom_field',
  add_comment: 'add_comment',
  send_notification: 'send_notification',
  send_email: 'send_email',
  send_slack: 'send_slack', send_teams: 'send_teams',
  webhook: 'webhook', api_call: 'webhook',
  wait: 'wait', delay: 'wait',
  schedule_task: 'schedule_task', wait_until: 'schedule_task',
  escalate: 'escalate',
  create_ticket: 'create_ticket', create_subtask: 'create_subtask',
  assign_team: 'assign_team', round_robin: 'round_robin', least_busy: 'least_busy', skill_based: 'skill_based',
  set_sla: 'set_sla',
  approval_request: 'approval_request',
  kb_search: 'kb_search',
  cmdb_link: 'cmdb_link',
  send_sms: 'send_sms',
  // restored actions (workflowActionsExtra.js: services, workflowActionsSafe.js: sandboxed / declarative)
  ai_classify: 'ai_classify', ai_suggest: 'ai_suggest',
  create_document: 'create_document', send_survey: 'send_survey', update_metrics: 'update_metrics',
  create_channel: 'create_channel', archive_channel: 'archive_channel',
  cmdb_update: 'cmdb_update',
  mcp_call_tool: 'mcp_call_tool',
  data_transform: 'data_transform', custom_script: 'custom_script'
};

/** Action types the engine knows but cannot run (none right now: every builder action has an implementation). */
export const UNSUPPORTED_ACTIONS = {};

/** Config keys that are NOT placeholder-resolved before the executor runs (the executor renders them itself). */
const RAW_CONFIG_KEYS = {
  custom_script: ['script'],
  data_transform: ['template', 'expression', 'mappings', 'lookupTable']
};

const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'proxy-authorization']);
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const E164_PHONE_RE = /^\+[1-9]\d{6,14}$/;

const MAX_COMMENT = 10_000;
const MAX_TAGS = 20;
const MAX_TAG_LEN = 50;
const MAX_RECIPIENTS = 20;

/** Read `{actionType, cfg}` from any of the node shapes the builders produce. */
export function readActionNode(node) {
  const data = node?.data && typeof node.data === 'object' ? node.data : {};
  const level1 = data.config && typeof data.config === 'object' && !Array.isArray(data.config) ? data.config : {};
  const level2 = level1.config && typeof level1.config === 'object' && !Array.isArray(level1.config) ? level1.config : {};
  const { config: _c1, ...dataRest } = data;
  const { config: _c2, ...level1Rest } = level1;
  const actionType = level1.actionType ?? data.actionType ?? level1.type ?? data.type;
  return { actionType: typeof actionType === 'string' ? actionType.trim() : actionType, cfg: { ...dataRest, ...level1Rest, ...level2 } };
}

/** Canonical action name for a raw actionType, or null when unknown. */
export function canonicalActionName(actionType) {
  if (typeof actionType !== 'string') return null;
  return ACTION_ALIASES[actionType.trim().toLowerCase()] || null;
}

export function isSupportedAction(actionType) {
  return canonicalActionName(actionType) !== null;
}

function pick(cfg, ...keys) {
  for (const k of keys) {
    const v = cfg?.[k];
    if (v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '')) return v;
  }
  return undefined;
}

function normalizeEnum(value, allowed, aliases, label) {
  const raw = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const mapped = aliases[raw] || raw;
  if (!allowed.includes(mapped)) {
    throw new ActionError(`Invalid ${label} "${value}". Allowed: ${allowed.join(', ')}`, 'INVALID_CONFIG');
  }
  return mapped;
}

const normalizeStatus = (v) => normalizeEnum(v, TICKET_STATUSES, { inprogress: 'in_progress', canceled: 'cancelled' }, 'status');
const normalizePriority = (v) => normalizeEnum(v, TICKET_PRIORITIES, { urgent: 'critical' }, 'priority');

function splitList(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (value === undefined || value === null) return [];
  return String(value).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
}

function normalizeTags(value) {
  const tags = [];
  for (const t of splitList(value)) {
    const clean = t.replace(/[\u0000-\u001f<>]/g, '').slice(0, MAX_TAG_LEN);
    if (clean && !tags.some((x) => x.toLowerCase() === clean.toLowerCase())) tags.push(clean);
  }
  return tags;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function safeJsonParse(text, what) {
  try { return JSON.parse(text); } catch { throw new ActionError(`${what} is not valid JSON`, 'INVALID_CONFIG'); }
}

/**
 * @param {object} deps
 * @param {{query: Function, connect: Function}} deps.db  pg pool (or fake)
 * @param {(req: {url,method,headers,body,timeoutMs}) => Promise<{status:number, body:string}>} [deps.http]  guarded HTTP client
 * @param {(url: string) => Promise<any>} [deps.assertSafeUrl]  SSRF guard
 * @param {{sendNotification: Function, sendEmail: Function}} [deps.notifier]
 * @param {(ms:number)=>Promise<void>} [deps.sleep]
 * @param {number} [deps.maxInlineDelayMs]  longest delay the engine will wait inline
 * @param {boolean} [deps.durable]  longer waits pause the execution (needs the scheduler); otherwise they fail the node
 * @param {Function} [deps.afterTicketChange]  best-effort hook after a ticket update commits (board sync, ...)
 * @param {Function} [deps.afterTicketCreate]  best-effort hook after a ticket was created by a workflow (board sync, ...)
 * @param {(tenantId: string) => Promise<{allowed: boolean, current?: number, limit?: number}>} [deps.checkTicketQuota]
 * @param {{sendSms: (args: {tenantId, to, message}) => Promise<any>}} [deps.integrations]  integration-engine client
 *
 * ctx.dryRun = true turns every executor into a "what would happen" report: no writes, no outbound calls, no pauses.
 */
export function createActionRunner(deps) {
  const {
    db,
    http,
    assertSafeUrl,
    notifier,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    maxInlineDelayMs = 60_000,
    afterTicketChange,
    afterTicketCreate,
    checkTicketQuota,
    integrations,
    services,
    push,
    tenantSettings,
    durable = false
  } = deps;

  const tenantOf = (ctx) => {
    if (!ctx?.tenantId) throw new ActionError('Workflow execution has no tenant', 'NO_TENANT');
    return ctx.tenantId;
  };

  const ticketIdOf = (ctx) => {
    const id = ctx?.ticket?.id ?? ctx?.ticketId;
    if (!id) throw new ActionError('This action needs a ticket, but the workflow was started without one (use a ticket trigger)', 'NO_TICKET');
    return String(id);
  };

  const sourceInfo = (ctx) => ({ source: 'workflow', workflowId: ctx.workflowId, executionId: ctx.executionId, nodeId: ctx.nodeId });

  // -------------------------------------------------------------------- ticket helpers

  async function withTx(fn) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
      throw err;
    } finally {
      client.release();
    }
  }

  /** ticket_activities has no tenant_id, so the insert joins through tickets to stay tenant-scoped. */
  async function recordActivity(client, ctx, ticketId, action, details) {
    const res = await client.query(
      `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at)
       SELECT t.id, $3, $4, $5, NOW() FROM tickets t WHERE t.id = $1 AND t.tenant_id = $2`,
      [ticketId, tenantOf(ctx), ctx.actorUserId || null, action, JSON.stringify({ ...sourceInfo(ctx), ...details })]
    );
    if (res && res.rowCount === 0) throw new ActionError('Ticket not found in this tenant', 'TICKET_NOT_FOUND');
  }

  const COLUMNS = new Set(['status', 'priority', 'assigned_to', 'category', 'due_date', 'tags', 'team_id']);
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const iso = (v) => (v instanceof Date ? v.toISOString() : v);
  const dry = (message, data = {}) => ({ data: { dryRun: true, ...data }, message: `Test run: ${message}` });

  const diffAgainst = (before, changes) => {
    const effective = {};
    for (const [col, value] of Object.entries(changes)) {
      if (!same(iso(before[col]), iso(value))) effective[col] = value;
    }
    return effective;
  };

  /**
   * Update whitelisted ticket columns + write the activity row in one transaction.
   * options.beforeWrite(client, before) may return more changes decided inside the transaction (round robin, ...);
   * options.afterWrite(client, {before, row, effective}) runs in the same transaction (escalation records, cursors);
   * options.always records the activity (and runs afterWrite) even when nothing changed.
   * In a dry run nothing is written: options.dryChanges(before) supplies the would-be extra changes and the simulated
   * row replaces ctx.ticket so later nodes see the would-be state.
   */
  async function mutateTicket(ctx, changes, activityAction, extraDetails = {}, options = {}) {
    const tenantId = tenantOf(ctx);
    for (const col of Object.keys(changes)) {
      if (!COLUMNS.has(col)) throw new ActionError(`Column ${col} cannot be changed by a workflow`, 'INVALID_CONFIG');
    }

    if (ctx.dryRun) {
      if (!ctx.ticket) throw new ActionError('This action needs a ticket, but the workflow was started without one (use a ticket trigger)', 'NO_TICKET');
      const before = { ...ctx.ticket };
      let all = { ...changes };
      if (options.dryChanges) all = { ...all, ...(await options.dryChanges(before)) };
      const effective = diffAgainst(before, all);
      const from = {};
      const to = {};
      for (const col of Object.keys(effective)) { from[col] = iso(before[col]); to[col] = iso(effective[col]); }
      const changed = Object.keys(effective).length > 0;
      if (changed) ctx.ticket = { ...before, ...effective };
      return { changed, before, row: changed ? ctx.ticket : null, from, to, dryRun: true };
    }

    const ticketId = ticketIdOf(ctx);
    const result = await withTx(async (client) => {
      const cur = await client.query(
        'SELECT id, status, priority, assigned_to, category, due_date, tags, team_id FROM tickets WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [ticketId, tenantId]
      );
      if (cur.rows.length === 0) throw new ActionError('Ticket not found in this tenant', 'TICKET_NOT_FOUND');
      const before = cur.rows[0];

      let all = { ...changes };
      if (options.beforeWrite) all = { ...all, ...(await options.beforeWrite(client, before)) };
      for (const col of Object.keys(all)) {
        if (!COLUMNS.has(col)) throw new ActionError(`Column ${col} cannot be changed by a workflow`, 'INVALID_CONFIG');
      }
      const effective = diffAgainst(before, all);
      if (Object.keys(effective).length === 0 && !options.always) return { changed: false, before, row: null };

      let row = before;
      const from = {};
      const to = {};
      if (Object.keys(effective).length > 0) {
        const params = [];
        const sets = Object.entries(effective).map(([col, value]) => `${col} = $${params.push(value)}`);
        params.push(ticketId, tenantId);
        const upd = await client.query(
          `UPDATE tickets SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length - 1} AND tenant_id = $${params.length} RETURNING *`,
          params
        );
        if (upd.rows.length === 0) throw new ActionError('Ticket not found in this tenant', 'TICKET_NOT_FOUND');
        row = upd.rows[0];
        for (const col of Object.keys(effective)) { from[col] = iso(before[col]); to[col] = iso(row[col]); }
      }
      await recordActivity(client, ctx, ticketId, activityAction, { from, to, ...extraDetails });
      if (options.afterWrite) await options.afterWrite(client, { before, row, effective });
      return { changed: Object.keys(effective).length > 0, before, row, from, to };
    });

    if (result.changed) {
      if (result.row && result.before && result.row.status !== result.before.status) recordStatusChange(result.before.status, result.row.status);
      ctx.ticket = { ...(ctx.ticket || {}), ...result.row };
      if (afterTicketChange) {
        try { await afterTicketChange({ tenantId, ticketId, before: result.before, ticket: result.row, changes: result.to, actorUserId: ctx.actorUserId }); }
        catch (e) { console.warn(`[workflow] post-update hook failed for ticket ${ticketId}: ${e.message}`); }
      }
    }
    return result;
  }

  async function lookupUser(ctx, token) {
    const res = await db.query(
      `SELECT u.id, u.email, u.name
         FROM users u JOIN tenant_memberships m ON m.user_id = u.id
        WHERE m.tenant_id = $1 AND COALESCE(m.is_active, true) AND COALESCE(u.is_active, true)
          AND (u.id::text = $2 OR LOWER(u.email) = LOWER($2))
        LIMIT 1`,
      [tenantOf(ctx), String(token)]
    );
    return res.rows[0] || null;
  }

  async function ticketPeople(ctx) {
    const t = ctx.ticket || {};
    if (ctx.dryRun) return { ...t, assigned_to: t.assigned_to ?? null, created_by: t.created_by ?? null };
    if (t.assigned_to !== undefined && t.created_by !== undefined) return t;
    const res = await db.query('SELECT assigned_to, created_by FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketIdOf(ctx), tenantOf(ctx)]);
    if (res.rows.length === 0) throw new ActionError('Ticket not found in this tenant', 'TICKET_NOT_FOUND');
    return { ...t, ...res.rows[0] };
  }

  /** assignee/reporter keywords, user id or email -> tenant member (or null) */
  async function resolveUserToken(ctx, token) {
    const key = String(token).trim().toLowerCase();
    if (['assignee', 'assigned_to', 'current_assignee'].includes(key)) {
      const id = (await ticketPeople(ctx)).assigned_to;
      return id ? lookupUser(ctx, id) : null;
    }
    if (['reporter', 'creator', 'requester', 'created_by'].includes(key)) {
      const id = (await ticketPeople(ctx)).created_by;
      return id ? lookupUser(ctx, id) : null;
    }
    return lookupUser(ctx, String(token).trim());
  }

  async function pickLeastBusyAgent(ctx) {
    const res = await db.query(
      `SELECT u.id
         FROM users u JOIN tenant_memberships m ON m.user_id = u.id
         LEFT JOIN tickets t ON t.assigned_to = u.id AND t.tenant_id = m.tenant_id AND t.status IN ('open', 'in_progress', 'waiting')
        WHERE m.tenant_id = $1 AND m.role IN ('agent', 'tenant_admin') AND COALESCE(m.is_active, true) AND COALESCE(u.is_active, true)
        GROUP BY u.id
        ORDER BY COUNT(t.id) ASC, u.id ASC
        LIMIT 1`,
      [tenantOf(ctx)]
    );
    return res.rows[0]?.id || null;
  }

  // -------------------------------------------------------------------- executors

  const executors = {
    async set_status(cfg, ctx) {
      const status = normalizeStatus(pick(cfg, 'status', 'value', 'newStatus', 'to'));
      const r = await mutateTicket(ctx, { status }, 'status_changed');
      return { data: { ticketId: ticketIdOf(ctx), status, changed: r.changed, previous: r.before.status }, message: r.changed ? `Status changed ${r.before.status} -> ${status}` : `Status already ${status}` };
    },

    async close_ticket(cfg, ctx) { return executors.set_status({ status: 'closed' }, ctx); },
    async reopen_ticket(cfg, ctx) { return executors.set_status({ status: 'open' }, ctx); },

    async set_priority(cfg, ctx) {
      const priority = normalizePriority(pick(cfg, 'priority', 'value', 'newPriority', 'to'));
      const r = await mutateTicket(ctx, { priority }, 'priority_changed');
      return { data: { ticketId: ticketIdOf(ctx), priority, changed: r.changed, previous: r.before.priority }, message: r.changed ? `Priority changed ${r.before.priority} -> ${priority}` : `Priority already ${priority}` };
    },

    async assign(cfg, ctx) {
      const assignmentType = String(pick(cfg, 'assignmentType') || 'specific').toLowerCase().replace(/[\s-]+/g, '_');
      if (assignmentType === 'team') return executors.assign_team(cfg, ctx);
      const teamToken = pick(cfg, 'team', 'teamId', 'teamName');
      if (assignmentType === 'round_robin' || assignmentType === 'skill_based' || (assignmentType === 'least_busy' && teamToken !== undefined)) {
        return assignByStrategy(cfg, ctx, assignmentType);
      }
      if (!['specific', 'least_busy'].includes(assignmentType)) {
        throw new UnsupportedActionError(`Assignment type "${assignmentType}" is not implemented (supported: specific, least_busy, round_robin, skill_based, team)`);
      }
      let assigneeId;
      if (assignmentType === 'least_busy') {
        assigneeId = await pickLeastBusyAgent(ctx);
        if (!assigneeId) throw new ActionError('No active agent available in this tenant', 'NO_ASSIGNEE');
      } else {
        const token = pick(cfg, 'assigneeId', 'assignee', 'assigned_to', 'userId', 'value', 'target');
        const unassign = cfg.unassign === true || (typeof token === 'string' && ['unassigned', 'none', 'nobody'].includes(token.trim().toLowerCase()));
        if (unassign) {
          assigneeId = null;
        } else {
          if (token === undefined) throw new ActionError('No assignee configured', 'INVALID_CONFIG');
          const user = await resolveUserToken(ctx, token);
          if (!user) throw new ActionError(`Assignee "${token}" is not an active member of this tenant`, 'ASSIGNEE_NOT_FOUND');
          assigneeId = user.id;
        }
      }
      const r = await mutateTicket(ctx, { assigned_to: assigneeId }, 'assigned', { assignmentType });
      return { data: { ticketId: ticketIdOf(ctx), assigneeId, changed: r.changed, assignmentType }, message: assigneeId ? `Assigned to ${assigneeId}` : 'Ticket unassigned' };
    },

    async add_tags(cfg, ctx) {
      const tags = normalizeTags(pick(cfg, 'tags', 'tag', 'value'));
      if (tags.length === 0) throw new ActionError('No tags configured', 'INVALID_CONFIG');
      const replace = cfg.replaceExisting === true || cfg.replaceExisting === 'true';
      const current = await currentTags(ctx);
      const merged = replace ? tags : [...current];
      if (!replace) for (const t of tags) if (!merged.some((x) => x.toLowerCase() === t.toLowerCase())) merged.push(t);
      if (merged.length > MAX_TAGS) throw new ActionError(`A ticket can have at most ${MAX_TAGS} tags`, 'INVALID_CONFIG');
      const r = await mutateTicket(ctx, { tags: merged }, 'tags_changed');
      return { data: { ticketId: ticketIdOf(ctx), tags: merged, changed: r.changed }, message: `Tags: ${merged.join(', ')}` };
    },

    async remove_tags(cfg, ctx) {
      const remove = normalizeTags(pick(cfg, 'tags', 'tag', 'value')).map((t) => t.toLowerCase());
      if (remove.length === 0) throw new ActionError('No tags configured', 'INVALID_CONFIG');
      const kept = (await currentTags(ctx)).filter((t) => !remove.includes(t.toLowerCase()));
      const r = await mutateTicket(ctx, { tags: kept }, 'tags_changed');
      return { data: { ticketId: ticketIdOf(ctx), tags: kept, changed: r.changed }, message: `Tags: ${kept.join(', ') || '(none)'}` };
    },

    async set_due_date(cfg, ctx) {
      const raw = pick(cfg, 'dueDate', 'due_date', 'value');
      if (raw === undefined) throw new ActionError('No due date configured', 'INVALID_CONFIG');
      let due;
      const rel = /^\s*\+\s*(.+)$/.exec(String(raw));
      if (rel) {
        const ms = parseDurationMs({ value: rel[1], defaultUnit: 'h' });
        if (ms === null || ms <= 0) throw new ActionError(`Invalid relative due date "${raw}" (use e.g. +48h, +3d)`, 'INVALID_CONFIG');
        due = new Date(Date.now() + ms);
      } else {
        due = new Date(String(raw));
        if (Number.isNaN(due.getTime())) throw new ActionError(`Invalid due date "${raw}"`, 'INVALID_CONFIG');
      }
      const r = await mutateTicket(ctx, { due_date: due }, 'due_date_changed');
      return { data: { ticketId: ticketIdOf(ctx), dueDate: due.toISOString(), changed: r.changed }, message: `Due date set to ${due.toISOString()}` };
    },

    async update_field(cfg, ctx) {
      const field = String(pick(cfg, 'field', 'fieldName', 'key') || '').trim();
      const value = pick(cfg, 'value', 'newValue');
      if (!field) throw new ActionError('No field configured', 'INVALID_CONFIG');
      const lower = field.toLowerCase();
      if (lower === 'status') return executors.set_status({ value }, ctx);
      if (lower === 'priority') return executors.set_priority({ value }, ctx);
      if (['assignee', 'assigned_to', 'assignee_id'].includes(lower)) return executors.assign({ assignee: value, assignmentType: cfg.assignmentType }, ctx);
      if (lower === 'tags') return executors.add_tags({ tags: value, replaceExisting: cfg.replaceExisting }, ctx);
      if (lower === 'due_date' || lower === 'duedate') return executors.set_due_date({ value }, ctx);
      if (lower === 'category') {
        const category = String(value ?? '').trim().slice(0, 100);
        if (!category) throw new ActionError('Category value is empty', 'INVALID_CONFIG');
        const r = await mutateTicket(ctx, { category }, 'category_changed');
        return { data: { ticketId: ticketIdOf(ctx), category, changed: r.changed }, message: `Category set to ${category}` };
      }
      if (lower.startsWith('custom_field.')) return executors.update_custom_field({ customFieldKey: field.slice('custom_field.'.length), value }, ctx);
      throw new ActionError(`Field "${field}" cannot be updated by a workflow (allowed: status, priority, assignee, category, tags, due_date, custom fields)`, 'INVALID_CONFIG');
    },

    /**
     * Sets one custom field of the ticket. The value goes through the same server rules as the ticket form (type, required,
     * options, ranges, staff-only, unknown field); a value that does not pass fails the step with the reason and nothing is
     * written.
     */
    async update_custom_field(cfg, ctx) {
      const key = String(pick(cfg, 'customFieldKey', 'fieldKey', 'field', 'key') || '').trim();
      const value = pick(cfg, 'value', 'newValue');
      if (!key) throw new ActionError('No custom field configured', 'INVALID_CONFIG');
      if (value === undefined) throw new ActionError('No value configured for the custom field', 'INVALID_CONFIG');
      const tenantId = tenantOf(ctx);
      const ticketId = ticketIdOf(ctx);
      const refuse = (result) => {
        const code = result.code === 'TICKET_NOT_FOUND' ? 'TICKET_NOT_FOUND' : 'INVALID_CUSTOM_FIELD';
        throw new ActionError(code === 'TICKET_NOT_FOUND' ? result.reason : `The custom field was not changed. ${result.reason}`, code);
      };
      if (ctx.dryRun) {
        const check = await setTicketCustomFieldValues(db, { tenantId, ticketId, values: { [key]: value }, category: ctx.ticket?.category ?? null, validateOnly: true });
        if (!check.ok) refuse(check);
        ctx.ticket = { ...(ctx.ticket || {}), custom_fields: { ...(ctx.ticket?.custom_fields || {}), [key]: value } };
        return dry(`would set custom field ${key} to ${typeof value === 'string' ? value : JSON.stringify(value)}`, { ticketId, field: key, value });
      }
      const out = await withTx(async (client) => {
        const result = await setTicketCustomFieldValues(client, { tenantId, ticketId, values: { [key]: value } });
        if (!result.ok) refuse(result);
        const details = await customFieldActivityDetailsFor(client, tenantId, result.changed);
        for (const [i, change] of result.changed.entries()) {
          await recordActivity(client, ctx, ticketId, 'custom_field_changed', { ...details[i], value: change.to });
        }
        return result.changed[0]?.row || null;
      });
      if (ctx.ticket) ctx.ticket = { ...ctx.ticket, custom_fields: { ...(ctx.ticket.custom_fields || {}), [key]: value } };
      return { data: { ticketId, field: out?.name || key, value }, message: `Custom field ${out?.name || key} updated` };
    },

    async add_comment(cfg, ctx) {
      const content = String(pick(cfg, 'comment', 'content', 'text', 'message', 'value', 'details') ?? '').trim();
      if (!content) throw new ActionError('Comment text is empty', 'INVALID_CONFIG');
      if (content.length > MAX_COMMENT) throw new ActionError(`Comment is too long (max ${MAX_COMMENT} characters)`, 'INVALID_CONFIG');
      if (!ctx.actorUserId) throw new ActionError('Workflow has no owner user to attribute the comment to', 'NO_ACTOR');
      const commentType = ['internal', 'public', 'system'].includes(String(cfg.commentType)) ? cfg.commentType : 'internal';
      const tenantId = tenantOf(ctx);
      const ticketId = ticketIdOf(ctx);
      if (ctx.dryRun) return dry('would add a comment', { ticketId, commentType, content });
      const comment = await withTx(async (client) => {
        const ins = await client.query(
          `INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal, created_at, updated_at)
           SELECT t.id, $3, t.tenant_id, $4, $5, NOW(), NOW() FROM tickets t WHERE t.id = $1 AND t.tenant_id = $2
           RETURNING id, created_at`,
          [ticketId, tenantId, ctx.actorUserId, content, commentType === 'internal']
        );
        if (ins.rows.length === 0) throw new ActionError('Ticket not found in this tenant', 'TICKET_NOT_FOUND');
        // 'internal' comments are staff-only notes (comments.is_internal); 'public' / 'system' are visible to the requester
        await recordActivity(client, ctx, ticketId, 'comment_added', { commentId: ins.rows[0].id, content, commentType, is_internal: commentType === 'internal' });
        return ins.rows[0];
      });
      return { data: { ticketId, commentId: comment.id, commentType }, message: 'Comment added' };
    },

    /**
     * Channels: in_app, email, push, all, slack, teams, webhook, sms.
     *  - push: the in-app notification plus a real-time toast pushed to the recipient's open browser sessions
     *    (websocket-service, tenant scoped user room).
     *  - all: in-app + push + email for every member recipient, plus every webhook URL (Slack / Teams / generic by host)
     *    and phone number among the recipients. SMS is used only when the Twilio integration is configured; channels that
     *    are not configured are reported in data.channels.skipped instead of failing the node.
     */
    async send_notification(cfg, ctx) {
      const type = String(pick(cfg, 'notificationType', 'channel', 'type') || 'in_app').toLowerCase();
      const message = String(pick(cfg, 'message', 'details', 'body', 'text') ?? '').trim();
      if (!message) throw new ActionError('Notification message is empty', 'INVALID_CONFIG');
      const recipients = splitList(pick(cfg, 'recipients', 'recipient', 'to', 'target', 'users', 'channel_url', 'webhookUrl', 'url'));
      if (recipients.length === 0) throw new ActionError('No notification recipients configured', 'INVALID_CONFIG');
      if (recipients.length > MAX_RECIPIENTS) throw new ActionError(`At most ${MAX_RECIPIENTS} recipients per notification`, 'INVALID_CONFIG');

      if (type === 'sms') return executors.send_sms({ to: recipients, message }, ctx);
      if (['slack', 'teams', 'webhook'].includes(type)) {
        if (ctx.dryRun) {
          for (const target of recipients) await assertTarget(target);
          return dry(`would post to ${recipients.length} ${type} webhook(s)`, { notificationType: type, recipients: recipients.length });
        }
        const results = [];
        for (const target of recipients) {
          results.push(await postChat(type, target, message, ctx));
        }
        return { data: { notificationType: type, delivered: results }, message: `Notification delivered to ${results.length} ${type} webhook(s)` };
      }
      if (!['in_app', 'email', 'push', 'all'].includes(type)) throw new ActionError(`Unknown notification type "${type}"`, 'INVALID_CONFIG');
      if (!notifier) throw new ActionError('Notification service is not configured', 'NO_NOTIFIER');

      // "all" also fans out to webhook URLs and phone numbers; the remaining tokens are people (user ids, emails, keywords)
      const people = [];
      const hooks = [];
      const phones = [];
      for (const token of recipients) {
        if (type === 'all' && /^https:\/\//i.test(token)) hooks.push(token);
        else if (type === 'all' && E164_PHONE_RE.test(token)) phones.push(token);
        else people.push(token);
      }
      const wantEmail = type === 'email' || type === 'all';
      const wantPush = type === 'push' || type === 'all';
      const used = new Set(['in_app']);
      const skippedChannels = [];

      const title = String(pick(cfg, 'title', 'subject') || (ctx.ticket?.title ? `Workflow: ${ctx.ticket.title}` : 'Workflow notification')).slice(0, 200);
      const chatKind = (url) => {
        let host = '';
        try { host = new URL(url).hostname.toLowerCase(); } catch { /* assertTarget reports it */ }
        if (host === 'hooks.slack.com' || host.endsWith('.slack.com')) return 'slack';
        if (host.endsWith('.webhook.office.com') || host.endsWith('.office.com') || host.endsWith('.logic.azure.com')) return 'teams';
        return 'webhook';
      };

      if (ctx.dryRun) {
        const wouldSend = [];
        const unresolved = [];
        for (const token of people) {
          const u = await resolveUserToken(ctx, token);
          if (u) wouldSend.push({ userId: u.id, name: u.name });
          else if (wantEmail && EMAIL_RE.test(token)) wouldSend.push({ email: token });
          else unresolved.push(token);
        }
        for (const target of hooks) await assertTarget(target);
        if (wouldSend.length + hooks.length + phones.length === 0) throw new ActionError('Notification would not be delivered: no recipient is a member of this tenant', 'NOTIFY_FAILED');
        const channels = ['in_app', ...(wantPush ? ['push'] : []), ...(wantEmail ? ['email'] : []), ...new Set(hooks.map(chatKind)), ...(phones.length ? ['sms'] : [])];
        return dry(`would notify ${wouldSend.length + hooks.length + phones.length} recipient(s) via ${type === 'all' ? channels.join(', ') : type}`, { notificationType: type, channels, title, message, wouldSend, unresolved });
      }

      const sent = [];
      const skipped = [];
      const failed = [];
      for (const token of people) {
        const user = await resolveUserToken(ctx, token);
        if (!user) {
          if (wantEmail && EMAIL_RE.test(token)) {
            try { await sendPlainEmail(ctx, [token], title, message); sent.push({ email: token }); used.add('email'); }
            catch (e) { failed.push({ recipient: token, error: e.message }); }
          } else {
            skipped.push({ recipient: token, reason: 'not an active member of this tenant' });
          }
          continue;
        }
        const ticketId = ctx.ticket?.id;
        try {
          await notifier.sendNotification(tenantOf(ctx), user.id, {
            title,
            message: message.slice(0, 2000),
            notificationType: 'workflow_notification',
            priority: 3,
            actionUrl: ticketId ? `/tickets/${ticketId}` : undefined,
            actionText: ticketId ? 'View Ticket' : undefined,
            sourceEntityType: ticketId ? 'ticket' : undefined,
            sourceEntityId: ticketId && UUID_RE.test(String(ticketId)) ? ticketId : undefined,
            channels: wantEmail ? ['in_app', 'email'] : ['in_app']
          });
          sent.push({ userId: user.id });
          if (wantEmail) used.add('email');
          if (wantPush) {
            if (!deps.push?.toUser) {
              if (!skippedChannels.some((c) => c.channel === 'push')) skippedChannels.push({ channel: 'push', reason: 'real-time push is not configured' });
            } else {
              try {
                await deps.push.toUser({ tenantId: tenantOf(ctx), userId: user.id, title, message: message.slice(0, 500), ticketId, actionUrl: ticketId ? `/tickets/${ticketId}` : undefined });
                used.add('push');
              } catch (e) {
                if (!skippedChannels.some((c) => c.channel === 'push')) skippedChannels.push({ channel: 'push', reason: e.message });
              }
            }
          }
        } catch (e) {
          failed.push({ recipient: token, error: e.message });
        }
      }
      for (const target of hooks) {
        const kind = chatKind(target);
        try { await postChat(kind, target, message, ctx); sent.push({ [kind]: target }); used.add(kind); }
        catch (e) { failed.push({ recipient: target, error: e.message }); }
      }
      if (phones.length) {
        if (!deps.integrations?.sendSms) skippedChannels.push({ channel: 'sms', reason: 'SMS delivery is not configured' });
        else {
          try { await executors.send_sms({ to: phones, message }, ctx); sent.push(...phones.map((to) => ({ sms: to }))); used.add('sms'); }
          catch (e) { skippedChannels.push({ channel: 'sms', reason: e.message }); }
        }
      }
      if (sent.length === 0) {
        const why = failed.length ? `delivery failed: ${failed.map((f) => f.error).join('; ')}` : 'no recipient is a member of this tenant';
        throw new ActionError(`Notification not delivered (${why})`, 'NOTIFY_FAILED');
      }
      return {
        data: { notificationType: type, sent, skipped, failed, channels: { used: [...used], skipped: skippedChannels } },
        message: `Notification sent to ${sent.length} recipient(s) via ${[...used].join(', ')}${skipped.length + failed.length ? `, ${skipped.length + failed.length} not delivered` : ''}`
      };
    },

    async send_email(cfg, ctx) {
      if (!notifier) throw new ActionError('Notification service is not configured', 'NO_NOTIFIER');
      const tokens = splitList(pick(cfg, 'to', 'recipients', 'recipient', 'target', 'value'));
      if (tokens.length === 0) throw new ActionError('No email recipients configured', 'INVALID_CONFIG');
      if (tokens.length > MAX_RECIPIENTS) throw new ActionError(`At most ${MAX_RECIPIENTS} recipients per email`, 'INVALID_CONFIG');
      const subject = String(pick(cfg, 'subject', 'title') ?? '').trim().slice(0, 200);
      const body = String(pick(cfg, 'body', 'message', 'details', 'text') ?? '').trim();
      if (!subject) throw new ActionError('Email subject is empty', 'INVALID_CONFIG');
      if (!body) throw new ActionError('Email body is empty', 'INVALID_CONFIG');
      if (body.length > 20_000) throw new ActionError('Email body is too long (max 20000 characters)', 'INVALID_CONFIG');

      const addresses = [];
      for (const token of tokens) {
        if (EMAIL_RE.test(token)) { addresses.push(token); continue; }
        const user = await resolveUserToken(ctx, token);
        if (!user?.email) throw new ActionError(`Email recipient "${token}" is neither an email address nor an active member of this tenant`, 'INVALID_CONFIG');
        addresses.push(user.email);
      }
      if (ctx.dryRun) return dry(`would email ${new Set(addresses).size} recipient(s)`, { to: [...new Set(addresses)], subject });
      await sendPlainEmail(ctx, [...new Set(addresses)], subject, body);
      return { data: { to: [...new Set(addresses)], subject }, message: `Email sent to ${new Set(addresses).size} recipient(s)` };
    },

    async send_slack(cfg, ctx) { return chatAction('slack', cfg, ctx); },
    async send_teams(cfg, ctx) { return chatAction('teams', cfg, ctx); },

    async webhook(cfg, ctx) {
      const url = pick(cfg, 'url', 'webhookUrl', 'endpoint');
      if (!url) throw new ActionError('No webhook URL configured', 'INVALID_CONFIG');
      const method = String(pick(cfg, 'method', 'httpMethod') || 'POST').toUpperCase();
      if (!HTTP_METHODS.includes(method)) throw new ActionError(`Unsupported HTTP method ${method}`, 'INVALID_CONFIG');

      let headers = pick(cfg, 'headers') ?? {};
      if (typeof headers === 'string') headers = safeJsonParse(headers, 'Webhook headers');
      if (!headers || typeof headers !== 'object' || Array.isArray(headers)) throw new ActionError('Webhook headers must be a JSON object', 'INVALID_CONFIG');
      const cleanHeaders = {};
      for (const [k, v] of Object.entries(headers)) {
        if (FORBIDDEN_HEADERS.has(k.toLowerCase())) continue;
        cleanHeaders[k] = String(v);
      }

      let body;
      if (method !== 'GET' && method !== 'DELETE') {
        let raw = pick(cfg, 'body', 'payload');
        if (raw === undefined) {
          raw = { event: 'workflow.action', workflowId: ctx.workflowId, executionId: ctx.executionId, ticket: ctx.ticket ? { id: ctx.ticket.id, title: ctx.ticket.title, status: ctx.ticket.status, priority: ctx.ticket.priority } : null };
        }
        body = typeof raw === 'string' ? raw : JSON.stringify(raw);
        if (!Object.keys(cleanHeaders).some((h) => h.toLowerCase() === 'content-type')) cleanHeaders['Content-Type'] = 'application/json';
      }
      const timeoutMs = Math.min(Math.max(Number(cfg.timeoutMs || cfg.timeout || 10_000) || 10_000, 1000), 30_000);
      if (ctx.dryRun) {
        await assertTarget(String(url));
        return dry(`would call ${method} ${url}`, { url: String(url), method });
      }
      const res = await outbound({ url: String(url), method, headers: cleanHeaders, body, timeoutMs });
      return { data: { url: String(url), method, status: res.status, response: String(res.body || '').slice(0, 2000) }, message: `Webhook responded HTTP ${res.status}` };
    },

    async wait(cfg, ctx) {
      const ms = parseDurationMs({
        duration: cfg.duration, unit: cfg.unit, value: cfg.value ?? cfg.delay ?? cfg.wait, defaultUnit: cfg.unit ? undefined : 'minutes'
      });
      if (ms === null || !(ms >= 0)) throw new ActionError('Invalid delay configuration', 'INVALID_CONFIG');
      return waitMs(ms, ctx);
    }
  };

  // -------------------------------------------------------------------- shared helpers

  async function currentTags(ctx) {
    if (ctx.dryRun) return Array.isArray(ctx.ticket?.tags) ? ctx.ticket.tags : [];
    const res = await db.query('SELECT tags FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketIdOf(ctx), tenantOf(ctx)]);
    if (res.rows.length === 0) throw new ActionError('Ticket not found in this tenant', 'TICKET_NOT_FOUND');
    return Array.isArray(res.rows[0].tags) ? res.rows[0].tags : [];
  }

  /** Wait `ms`: inline up to the cap, otherwise pause the execution (durable) or refuse (not durable). */
  async function waitMs(ms, ctx = {}) {
    if (ms > MAX_WAIT_MS) throw new ActionError('Delays longer than one year are not supported', 'DELAY_TOO_LONG');
    if (ctx.dryRun) {
      return dry(`would wait ${Math.round(ms / 1000)}s${ms > maxInlineDelayMs ? ' (the execution would pause until then)' : ''}`, { delayMs: ms, wouldResumeAt: new Date(Date.now() + ms).toISOString() });
    }
    if (ms > maxInlineDelayMs) {
      if (!durable) {
        throw new ActionError(
          `Delay of ${Math.round(ms / 1000)}s exceeds the ${Math.round(maxInlineDelayMs / 1000)}s limit for inline delays and the durable scheduler is not enabled.`,
          'DELAY_TOO_LONG'
        );
      }
      return pausedResult('delay', Date.now() + ms, { data: { delayMs: ms }, message: `Waiting ${Math.round(ms / 1000)}s (execution paused)` });
    }
    await sleep(ms);
    return { data: { delayMs: ms }, message: `Waited ${ms}ms` };
  }

  /** SSRF check for a destination without calling it (used by dry runs). */
  async function assertTarget(url) {
    try {
      if (assertSafeUrl) await assertSafeUrl(url);
    } catch (e) {
      throw new ActionError(`Destination blocked: ${e.message}`, 'SSRF_BLOCKED');
    }
  }

  async function outbound(req) {
    if (!http) throw new ActionError('Outbound HTTP is not configured', 'NO_HTTP');
    try {
      if (assertSafeUrl) await assertSafeUrl(req.url);
    } catch (e) {
      throw new ActionError(`Destination blocked: ${e.message}`, 'SSRF_BLOCKED');
    }
    let res;
    try {
      res = await http(req);
    } catch (e) {
      if (e?.code === 'SSRF_BLOCKED') throw new ActionError(`Destination blocked: ${e.message}`, 'SSRF_BLOCKED');
      throw new ActionError(`Request failed: ${e.message}`, 'HTTP_FAILED');
    }
    if (!res || res.status < 200 || res.status >= 300) {
      throw new ActionError(`Destination responded HTTP ${res?.status}`, 'HTTP_STATUS');
    }
    return res;
  }

  async function postChat(kind, target, message, ctx) {
    if (!/^https:\/\//i.test(target)) {
      throw new ActionError(
        `${kind} delivery needs an incoming-webhook URL (https://...). Channel names such as "${target}" are not supported because no ${kind} app credentials are configured`,
        'INVALID_CONFIG'
      );
    }
    const payload = kind === 'webhook'
      ? { message, ticket: ctx.ticket ? { id: ctx.ticket.id, title: ctx.ticket.title } : null, workflowId: ctx.workflowId }
      : { text: message };
    const res = await outbound({ url: target, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), timeoutMs: 10_000 });
    return { status: res.status };
  }

  async function chatAction(kind, cfg, ctx) {
    const target = pick(cfg, 'webhookUrl', 'url', 'channel');
    const message = String(pick(cfg, 'message', 'details', 'text', 'body') ?? '').trim();
    if (!target) throw new ActionError(`No ${kind} webhook URL configured`, 'INVALID_CONFIG');
    if (!message) throw new ActionError(`${kind} message is empty`, 'INVALID_CONFIG');
    if (ctx.dryRun) {
      if (!/^https:\/\//i.test(String(target).trim())) throw new ActionError(`${kind} delivery needs an incoming-webhook URL (https://...)`, 'INVALID_CONFIG');
      await assertTarget(String(target).trim());
      return dry(`would post a ${kind} message`, { kind, message });
    }
    const r = await postChat(kind, String(target).trim(), message, ctx);
    return { data: { kind, status: r.status }, message: `${kind} message delivered` };
  }

  async function sendPlainEmail(ctx, to, subject, body) {
    const html = `<p>${escapeHtml(body).replace(/\r?\n/g, '<br>')}</p>`;
    await notifier.sendEmail({ tenantId: tenantOf(ctx), to: to.join(', '), subject, html });
  }

  // -------------------------------------------------------------------- dispatch

  /**
   * Run one action. `actionType` is the raw type from the node; `cfg` is the merged node config.
   * Throws UnsupportedActionError for known-but-unimplemented actions and ActionError for unknown ones.
   */
  async function run(actionType, cfg, ctx) {
    const key = typeof actionType === 'string' ? actionType.trim().toLowerCase() : '';
    if (!key) throw new ActionError('Action node has no actionType configured', 'INVALID_CONFIG');
    const name = ACTION_ALIASES[key];
    if (!name) {
      if (UNSUPPORTED_ACTIONS[key]) throw new UnsupportedActionError(`Action "${actionType}" is not supported: ${UNSUPPORTED_ACTIONS[key]}`);
      throw new ActionError(`Unknown action type "${actionType}"`, 'UNKNOWN_ACTION');
    }
    // Some settings are templates / code the executor interprets itself: {{...}} must reach it unresolved
    const raw = {};
    const rawKeys = RAW_CONFIG_KEYS[name] || [];
    const source = cfg || {};
    for (const k of rawKeys) if (k in source) raw[k] = source[k];
    const resolved = { ...deepReplacePlaceholders(source, ctx), ...raw };
    const out = await executors[name](resolved, ctx);
    return { success: true, data: out.data, message: out.message, ...(out.paused ? { paused: true, pause: out.pause } : {}) };
  }

  const helpers = {
    db, withTx, recordActivity, mutateTicket, tenantOf, ticketIdOf, pick, splitList, normalizeTags, normalizePriority, dry,
    resolveUserToken, lookupUser, deps: { checkTicketQuota, afterTicketCreate, integrations, services, push, tenantSettings, notifier, http, assertSafeUrl, durable, maxInlineDelayMs },
    executors
  };
  const advanced = createAdvancedExecutors(helpers);
  Object.assign(executors, advanced.executors);
  const extra = createExtraExecutors(helpers);
  Object.assign(executors, extra.executors, createSafeExecutors(helpers).executors, createMcpExecutors(helpers).executors);
  const assignByStrategy = advanced.assignByStrategy;

  // waits created by the extra actions (a delayed survey) are resolved by their owner; everything else by the advanced module
  const resolveWait = (wait, ctx) => (extra.resolveWait && extra.waitTypes?.includes(wait.wait_type) ? extra.resolveWait(wait, ctx) : advanced.resolveWait(wait, ctx));

  return { run, executors, mutateTicket, waitMs, resolveWait };
}
