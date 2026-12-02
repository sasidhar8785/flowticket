'use strict';

/**
 * Per-ticket SLA evaluation (pure; the service feeds it rows and persists the result).
 *
 * Rules
 *  - The clock starts at ticket creation and runs only inside the policy calendar (business hours / days /
 *    tenant holidays, in the policy or tenant timezone when business_hours_only, otherwise 24x7 calendar hours).
 *  - It is paused while the ticket is `waiting` (on the requester) and after it is resolved / closed / cancelled;
 *    a re-opened ticket resumes where it stopped.
 *  - First response = the first public comment by a staff member (agent / tenant admin / global admin); if the
 *    ticket has no such comment, the first move away from `open`.
 *  - Resolution target = resolved_at of a resolved/closed ticket (or "now" while it is still open).
 *  - A paused ticket cannot breach.
 */

const { buildCalendar, addWorkingMinutes, pausedIntervals } = require('./sla-calendar.cjs');

const DONE_STATUSES = new Set(['resolved', 'closed']);
const INACTIVE_STATUSES = new Set(['resolved', 'closed', 'cancelled', 'deleted']);

const ms = (v) => (v == null ? null : new Date(v).getTime());

/** First response timestamp (ms) and where it came from. */
function firstResponse({ history, firstStaffCommentAt }) {
  const commentMs = ms(firstStaffCommentAt);
  if (commentMs != null && Number.isFinite(commentMs)) return { at: commentMs, source: 'comment' };
  const rows = [...(history || [])]
    .filter((h) => h.from_status === 'open' && h.to_status && h.to_status !== 'open' && h.to_status !== 'cancelled' && h.to_status !== 'deleted')
    .map((h) => new Date(h.changed_at).getTime())
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (rows.length) return { at: rows[0], source: 'status_change' };
  return { at: null, source: null };
}

/** Calendar for a policy; the tenant timezone applies when the policy has none of its own (UTC default). */
function calendarForPolicy(policy, { holidays = [], tenantTimezone = null } = {}) {
  const policyTz = policy.timezone && policy.timezone !== 'UTC' ? policy.timezone : null;
  return buildCalendar({
    businessHoursOnly: policy.business_hours_only === true,
    start: policy.business_hours_start,
    end: policy.business_hours_end,
    days: policy.business_days,
    timezone: policyTz || tenantTimezone || policy.timezone || 'UTC',
    holidays,
  });
}

/** Best active policy for a ticket: exact priority beats 'all'; exact category beats general/all. */
function pickPolicy(policies, ticket) {
  let best = null;
  let bestScore = -1;
  for (const p of policies) {
    if (p.is_active === false) continue;
    const prio = p.priority;
    let score = 0;
    if (prio === String(ticket.priority)) score += 2;
    else if (prio !== 'all' && prio != null) continue;
    const cat = (p.category || '').toLowerCase();
    if (cat && cat === String(ticket.category || '').toLowerCase()) score += 1;
    else if (cat && cat !== 'general' && cat !== 'all') continue;
    if (score > bestScore) { best = p; bestScore = score; }
  }
  return best;
}

/**
 * @param {object} i
 * @param {object} i.ticket   { status, created_at, resolved_at, updated_at }
 * @param {object|null} i.policy
 * @param {object|null} i.calendar     built with calendarForPolicy (required when policy is given)
 * @param {Array}  i.history           ticket_status_history rows
 * @param {Date|string|null} i.firstStaffCommentAt
 * @param {number} i.now               epoch ms
 */
function evaluateTicketSla({ ticket, policy, calendar, history, firstStaffCommentAt, now }) {
  const createdMs = ms(ticket.created_at);
  const resolvedMs = ms(ticket.resolved_at);
  const first = firstResponse({ history, firstStaffCommentAt });
  const result = {
    firstResponseAt: first.at,
    firstResponseSource: first.source,
    policyId: policy ? policy.id : null,
    firstResponseDueAt: null,
    resolutionDueAt: null,
    escalationDueAt: null,
    paused: false,
    firstResponseBreached: false,
    resolutionBreached: false,
    firstResponseBreachAt: null,
    resolutionBreachAt: null,
    escalate: false,
  };
  if (!policy || !calendar || String(ticket.status) === 'cancelled' || String(ticket.status) === 'deleted') return result;

  const paused = pausedIntervals(history, {
    createdAtMs: createdMs,
    nowMs: now,
    currentStatus: String(ticket.status),
    updatedAtMs: ms(DONE_STATUSES.has(String(ticket.status)) ? (ticket.resolved_at || ticket.updated_at) : ticket.updated_at),
  });
  result.paused = paused.pausedNow && !DONE_STATUSES.has(String(ticket.status));
  if (DONE_STATUSES.has(String(ticket.status)) && resolvedMs != null) {
    // The "paused because resolved" tail must not push the due time past the resolution: judge the ticket on the
    // clock as it ran up to resolved_at.
    paused.intervals = paused.intervals
      .filter((p) => p.from < resolvedMs - 1000)
      .map((p) => ({ from: p.from, to: Math.min(p.to, resolvedMs) }));
  }

  const due = (minutes) => {
    if (minutes == null || !(Number(minutes) > 0)) return null;
    return addWorkingMinutes(calendar, createdMs, Number(minutes), paused.intervals);
  };
  const frDue = due(policy.first_response_time);
  const resDue = due(policy.resolution_time);
  result.firstResponseDueAt = frDue;
  result.resolutionDueAt = resDue;

  // first response
  if (frDue != null) {
    if (first.at != null) {
      result.firstResponseBreached = first.at > frDue;
      if (result.firstResponseBreached) result.firstResponseBreachAt = frDue;
    } else if (!INACTIVE_STATUSES.has(String(ticket.status)) && !paused.pausedNow && now > frDue) {
      result.firstResponseBreached = true;
      result.firstResponseBreachAt = frDue;
    }
  }

  // resolution
  if (resDue != null) {
    if (DONE_STATUSES.has(String(ticket.status)) && resolvedMs != null) {
      result.resolutionBreached = resolvedMs > resDue;
    } else if (!INACTIVE_STATUSES.has(String(ticket.status)) && !paused.pausedNow) {
      result.resolutionBreached = now > resDue;
    }
    if (result.resolutionBreached) result.resolutionBreachAt = resDue;
  }

  // escalation (only for unresolved, running tickets)
  if (policy.escalation_enabled && Number(policy.escalation_time) > 0) {
    result.escalationDueAt = due(policy.escalation_time);
    result.escalate = !INACTIVE_STATUSES.has(String(ticket.status)) && !paused.pausedNow
      && result.escalationDueAt != null && now >= result.escalationDueAt;
  }
  return result;
}

module.exports = { evaluateTicketSla, firstResponse, calendarForPolicy, pickPolicy, DONE_STATUSES, INACTIVE_STATUSES };
