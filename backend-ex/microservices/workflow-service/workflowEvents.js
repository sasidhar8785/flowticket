/**
 * Domain event triggers: comment_added, assignee_changed, customer_tier_changed (raised by ticket-service) and
 * sla_breach, escalation_due (raised by sla-service).
 *
 * Sources
 *  - ticket-service emits Socket.IO events workflow-service already listens to (`comment_added`, `ticket_updated` with
 *    `changes` and `previous`); server.js turns them into dispatch() calls (see eventsFromTicketUpdate / eventFromComment).
 *  - sla-service POSTs /internal/events (X-Service-Key) when it records a new breach or escalation (workflowEventRoutes.js).
 *
 * dispatch() finds the tenant's ACTIVE workflows whose trigger type matches, checks the trigger node's filters against the
 * (tenant-scoped, freshly loaded) ticket and the event, and starts the real durable engine once per workflow and event.
 * Run context: { trigger: <type>, ticket: {id}, event: {...details} } - `event.*` is available to conditions and
 * {{placeholders}}, e.g. {{event.comment.body}}, {{event.to}}, {{event.minutesOverdue}}.
 *
 * Pure with respect to I/O: `db` and `executionService` are injected, so the whole module is unit-tested with fakes.
 */

import { DOMAIN_EVENT_TYPES, CUSTOMER_TIERS } from './triggerTypes.js';

const TICKET_ID_RE = /^[A-Za-z0-9_-]{1,50}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const MAX_BODY_CHARS = 20_000;

const asDefinition = (raw) => {
  if (!raw) return {};
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
  return raw;
};
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [])
  .map((s) => String(s).trim().toLowerCase()).filter(Boolean);
const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const anyValue = (v) => blank(v) || String(v).trim().toLowerCase() === 'any';
const same = (a, b) => String(a ?? '') === String(b ?? '');

/** Config of the trigger node (and the definition-level fallbacks the builders also write). */
export function triggerConfigOf(definition) {
  const def = asDefinition(definition);
  const node = (def.nodes || []).find((n) => n?.type === 'trigger');
  const data = isPlainObject(node?.data) ? node.data : {};
  const cfg = isPlainObject(data.config) ? data.config : {};
  return { ...data, ...cfg };
}

/**
 * Does the ticket match the shared `ticketFilter` (statuses, priorities, category, unassigned, customer tiers)?
 * Empty filter = every ticket. Returns a reason string when it does not match, else null.
 */
export function ticketFilterMismatch(ticket, filter) {
  if (!isPlainObject(filter)) return null;
  const statuses = list(filter.statuses);
  if (statuses.length && !statuses.includes(String(ticket.status || '').toLowerCase())) return `status ${ticket.status} is not selected`;
  const priorities = list(filter.priorities);
  if (priorities.length && !priorities.includes(String(ticket.priority || '').toLowerCase())) return `priority ${ticket.priority} is not selected`;
  const tiers = list(filter.customerTiers);
  if (tiers.length && !tiers.includes(String(ticket.customer_tier || 'standard').toLowerCase())) return `customer tier ${ticket.customer_tier} is not selected`;
  if (filter.unassigned === true || filter.unassigned === 'true') {
    if (ticket.assigned_to) return 'ticket is assigned';
  }
  if (!blank(filter.category) && String(ticket.category || '').toLowerCase() !== String(filter.category).trim().toLowerCase()) return `category ${ticket.category} is not selected`;
  return null;
}

/** Type specific filters. Returns a reason string when the event does not match, else null. */
export function eventFilterMismatch(type, cfg, event, ticket) {
  switch (type) {
    case 'comment_added': {
      const visibility = String(cfg.commentVisibility || 'any').toLowerCase();
      if (visibility === 'public' && event.comment?.isInternal) return 'internal note';
      if (visibility === 'internal' && !event.comment?.isInternal) return 'public reply';
      const by = String(cfg.commentAuthor || 'any').toLowerCase();
      const isRequester = Boolean(event.comment?.author?.id) && String(event.comment.author.id) === String(ticket.created_by || '');
      if (by === 'requester' && !isRequester) return 'not written by the requester';
      if (by === 'staff' && isRequester) return 'written by the requester';
      if (!blank(cfg.containsText) && !String(event.comment?.body || '').toLowerCase().includes(String(cfg.containsText).trim().toLowerCase())) return 'text not found';
      return null;
    }
    case 'assignee_changed': {
      const matches = (want, actual) => {
        if (anyValue(want)) return true;
        const w = String(want).trim().toLowerCase();
        if (w === 'unassigned') return !actual;
        if (w === 'assigned') return Boolean(actual);
        return same(String(actual || '').toLowerCase(), w);
      };
      if (!matches(cfg.toAssignee, event.to)) return 'new assignee does not match';
      if (!matches(cfg.fromAssignee, event.from)) return 'previous assignee does not match';
      return null;
    }
    case 'customer_tier_changed': {
      if (!anyValue(cfg.toTier) && !same(String(event.to || '').toLowerCase(), String(cfg.toTier).trim().toLowerCase())) return 'new tier does not match';
      if (!anyValue(cfg.fromTier) && !same(String(event.from || '').toLowerCase(), String(cfg.fromTier).trim().toLowerCase())) return 'previous tier does not match';
      return null;
    }
    case 'sla_breach': {
      const types = list(cfg.breachTypes);
      if (types.length && !types.includes(String(event.breachType || '').toLowerCase())) return `breach type ${event.breachType} is not selected`;
      return null;
    }
    default:
      return null;
  }
}

/** Clean, size-limited event details for the run context (never trust a caller's shape). */
export function normalizeEvent(type, raw = {}) {
  const e = isPlainObject(raw) ? raw : {};
  const str = (v, n = 200) => (v === undefined || v === null ? null : String(v).slice(0, n));
  switch (type) {
    case 'comment_added': {
      const c = isPlainObject(e.comment) ? e.comment : {};
      return {
        type,
        comment: {
          id: str(c.id ?? e.commentId, 100),
          body: String(c.body ?? (typeof e.comment === 'string' ? e.comment : '') ?? '').slice(0, MAX_BODY_CHARS),
          isInternal: c.isInternal === true || c.isInternal === 'true' || e.isInternal === true,
          author: { id: str(c.author?.id ?? e.userId, 100), name: str(c.author?.name ?? e.userName, 200) }
        }
      };
    }
    case 'assignee_changed':
      return { type, from: str(e.from, 100), to: str(e.to, 100), changedBy: str(e.changedBy, 100) };
    case 'customer_tier_changed':
      return { type, from: str(e.from, 40), to: str(e.to, 40), changedBy: str(e.changedBy, 100) };
    case 'sla_breach':
      return {
        type,
        breachType: str(e.breachType, 40),
        policyId: str(e.policyId, 100),
        policyName: str(e.policyName, 200),
        breachedAt: str(e.breachedAt, 40),
        minutesOverdue: Number.isFinite(Number(e.minutesOverdue)) ? Math.max(0, Math.round(Number(e.minutesOverdue))) : 0
      };
    case 'escalation_due':
      return {
        type,
        policyId: str(e.policyId, 100),
        policyName: str(e.policyName, 200),
        dueAt: str(e.dueAt, 40),
        escalationLevel: Number.isFinite(Number(e.escalationLevel)) ? Number(e.escalationLevel) : 1,
        minutesOverdue: Number.isFinite(Number(e.minutesOverdue)) ? Math.max(0, Math.round(Number(e.minutesOverdue))) : 0
      };
    default:
      return { type };
  }
}

/** ticket-service `comment_added` socket payload -> dispatch input. Bulk comments carry a plain string `comment`. */
export function eventFromComment(payload) {
  if (!payload?.ticketId || !payload?.tenantId) return null;
  const body = typeof payload.comment === 'string' ? payload.comment : payload.comment?.body;
  return {
    type: 'comment_added',
    tenantId: payload.tenantId,
    ticketId: payload.ticketId,
    eventKey: payload.commentId ? `comment:${payload.commentId}` : null,
    event: {
      comment: { id: payload.commentId, body, isInternal: payload.isInternal === true, author: { id: payload.userId || payload.addedBy, name: payload.userName } }
    }
  };
}

/** ticket-service `ticket_updated` socket payload -> the domain events it contains (assignee / customer tier). */
export function eventsFromTicketUpdate(payload) {
  const ticketId = payload?.ticket?.id || payload?.ticketId;
  if (!ticketId || !payload?.tenantId || !isPlainObject(payload.changes)) return [];
  const changes = payload.changes;
  const previous = isPlainObject(payload.previous) ? payload.previous : null;
  const out = [];
  const stamp = payload.timestamp || '';
  if (changes.assigned_to !== undefined) {
    const to = changes.assigned_to || null;
    const from = previous ? previous.assigned_to ?? null : null;
    if (!previous || !same(from, to)) {
      out.push({ type: 'assignee_changed', tenantId: payload.tenantId, ticketId, eventKey: `assignee:${ticketId}:${from ?? '-'}:${to ?? '-'}:${stamp}`, event: { from, to, changedBy: payload.actorUserId || payload.updatedBy || null } });
    }
  }
  if (changes.customer_tier !== undefined) {
    const to = changes.customer_tier;
    const from = previous ? previous.customer_tier ?? null : null;
    if (!previous || !same(from, to)) {
      out.push({ type: 'customer_tier_changed', tenantId: payload.tenantId, ticketId, eventKey: `tier:${ticketId}:${from ?? '-'}:${to}:${stamp}`, event: { from, to, changedBy: payload.actorUserId || payload.updatedBy || null } });
    }
  }
  return out;
}

/**
 * @param {object} o
 * @param {{query: Function}} o.db
 * @param {{executeWorkflow: Function}} o.executionService
 * @param {Console} [o.log]
 * @param {() => number} [o.now]
 */
export function createEventDispatcher({ db, executionService, log = console, now = () => Date.now() }) {
  const seen = new Map(); // `${workflowId}|${eventKey}` -> expiry

  function firstTime(workflowId, eventKey) {
    if (!eventKey) return true;
    const t = now();
    if (seen.size > 5000) for (const [k, exp] of seen) if (exp <= t) seen.delete(k);
    const key = `${workflowId}|${eventKey}`;
    const exp = seen.get(key);
    if (exp && exp > t) return false;
    seen.set(key, t + DEDUPE_TTL_MS);
    return true;
  }

  /**
   * @returns {Promise<{matched: number, fired: number, skipped: Array<{workflowId: string, reason: string}>, failures: Array<{workflowId: string, error: string}>, executions: string[]}>}
   */
  async function dispatch({ type, tenantId, ticketId, event, eventKey = null }) {
    const result = { matched: 0, fired: 0, skipped: [], failures: [], executions: [] };
    if (!DOMAIN_EVENT_TYPES.includes(type)) throw new Error(`Unknown event type "${type}"`);
    if (!tenantId || !UUID_RE.test(String(tenantId))) throw new Error('A tenant id is required');
    if (!ticketId || !TICKET_ID_RE.test(String(ticketId))) throw new Error('A valid ticket id is required');

    const wfs = await db.query(
      `SELECT id, name, definition FROM workflows
        WHERE tenant_id = $1 AND status = 'active' AND COALESCE(definition->>'triggerType', '') = ANY($2)`,
      [tenantId, [type, type.replace(/_/g, '-')]]
    );
    if (wfs.rows.length === 0) return result;

    const t = await db.query('SELECT * FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId]);
    const ticket = t.rows[0];
    if (!ticket) { result.skipped.push({ workflowId: '*', reason: 'ticket not found in this tenant' }); return result; }

    const details = normalizeEvent(type, event);
    for (const wf of wfs.rows) {
      result.matched += 1;
      try {
        const cfg = triggerConfigOf(wf.definition);
        const reason = ticketFilterMismatch(ticket, cfg.ticketFilter) || eventFilterMismatch(type, cfg, details, ticket);
        if (reason) { result.skipped.push({ workflowId: wf.id, reason }); continue; }
        if (!firstTime(wf.id, eventKey)) { result.skipped.push({ workflowId: wf.id, reason: 'event already handled' }); continue; }
        const run = await executionService.executeWorkflow(wf.id, { trigger: type, ticket: { id: ticket.id }, event: details }, tenantId);
        result.fired += 1;
        if (run?.executionId) result.executions.push(run.executionId);
      } catch (e) {
        // a failing run is recorded in its own execution history; one workflow must not stop the others
        result.failures.push({ workflowId: wf.id, error: e.message });
        log.error?.(`[workflow] ${type} trigger for workflow ${wf.id} failed: ${e.message}`);
      }
    }
    return result;
  }

  return { dispatch };
}
