/**
 * Ticket history: writing activity rows and turning stored rows into timeline events.
 *
 * ticket_activities rows are written by several services (ticket-service, workflow-service, files-service) with
 * slightly different `details` shapes. normalizeActivity() hides that from the UI:
 *
 *   { id, type, createdAt, actor: {id,name,email}|null, source: 'user'|'workflow'|'system',
 *     workflow: {id,name}|null, from, to, field, comment: {id,excerpt,isInternal}|null,
 *     attachment: {id,name,size,mimeType}|null, details }
 */

/** Actions a customer (requester) may see on their ticket's timeline. Everything else is staff-only. */
export const CUSTOMER_VISIBLE_ACTIONS = Object.freeze([
  'ticket_created', 'status_changed', 'priority_changed', 'category_changed', 'comment_added', 'attachment_added', 'resolved',
]);

const TRACKED_FIELDS = [
  ['status', 'status_changed'],
  ['priority', 'priority_changed'],
  ['assigned_to', 'assignee_changed'],
  ['category', 'category_changed'],
  ['title', 'title_changed'],
  ['customer_tier', 'customer_tier_changed'],
];

const PREVIEW_LENGTH = 240;
export const excerpt = (text) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > PREVIEW_LENGTH ? `${s.slice(0, PREVIEW_LENGTH - 1)}…` : s;
};

/** Differences between two ticket rows as [action, details] pairs. description edits are one generic event. */
export function diffTicketChanges(before, after) {
  if (!before || !after) return [];
  const events = [];
  for (const [field, action] of TRACKED_FIELDS) {
    const from = before[field] ?? null;
    const to = after[field] ?? null;
    if (String(from) !== String(to)) {
      events.push([action, field === 'title' ? { field } : { field, from, to }]);
    }
  }
  if ((before.description ?? null) !== (after.description ?? null)) {
    events.push(['description_changed', { field: 'description' }]);
  }
  // The due date is only compared when the caller loaded it (callers that do not select it must not report a change)
  if ('due_date' in before) {
    const instant = (v) => (v == null || v === '' ? null : new Date(v).toISOString());
    const from = instant(before.due_date);
    const to = instant(after.due_date);
    if (from !== to) events.push(['due_date_changed', { field: 'due_date', from, to }]);
  }
  return events;
}

/** Inserts one activity row (never throws: history must not break the write that caused it). */
export async function recordActivity(db, { ticketId, userId = null, action, details = {} }) {
  try {
    await db.query(
      `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at)
       VALUES ($1, $2, $3, $4, NOW())`,
      [ticketId, userId, action, JSON.stringify(details)]
    );
    return true;
  } catch (error) {
    console.error(`Could not record ticket activity ${action} for ${ticketId}:`, error.message);
    return false;
  }
}

export async function recordTicketChanges(db, { ticketId, userId, before, after }) {
  for (const [action, details] of diffTicketChanges(before, after)) {
    await recordActivity(db, { ticketId, userId, action, details });
  }
}

const FIELD_OF_ACTION = {
  status_changed: 'status', priority_changed: 'priority', assigned: 'assigned_to', assignee_changed: 'assigned_to',
  category_changed: 'category', due_date_changed: 'due_date', tags_changed: 'tags', title_changed: 'title',
};

const unwrap = (value, field) => {
  if (value && typeof value === 'object' && !Array.isArray(value) && field && field in value) return value[field];
  return value ?? null;
};

/** UUIDs of users referenced as assignees in a batch of activities (to resolve display names in one query). */
export function referencedAssigneeIds(rows) {
  const ids = new Set();
  for (const row of rows) {
    if (FIELD_OF_ACTION[row.action] !== 'assigned_to') continue;
    const d = row.details || {};
    for (const v of [unwrap(d.from, 'assigned_to'), unwrap(d.to, 'assigned_to')]) {
      if (typeof v === 'string' && v) ids.add(v);
    }
  }
  return [...ids];
}

/**
 * @param row   row of the activities query (id, user_id, action, details, created_at, actor_name, actor_email, workflow_name)
 * @param opts  { customer: boolean, userNames: Map<uuid, name> }
 */
export function normalizeActivity(row, { customer = false, userNames = new Map() } = {}) {
  const raw = (row.details && typeof row.details === 'object') ? row.details : {};
  let action = row.action;
  if (action === 'assigned') action = 'assignee_changed';
  if (action === 'bulk_update') action = 'ticket_updated';

  const field = raw.field || FIELD_OF_ACTION[row.action] || null;
  let from = unwrap(raw.from, field);
  let to = unwrap(raw.to, field);
  if (field === 'assigned_to') {
    from = from ? { id: from, name: userNames.get(from) || null } : null;
    to = to ? { id: to, name: userNames.get(to) || null } : null;
  }

  const isWorkflow = raw.source === 'workflow';
  const event = {
    id: row.id,
    type: action,
    createdAt: row.created_at,
    actor: row.user_id ? { id: row.user_id, name: row.actor_name || null, email: customer ? null : (row.actor_email || null) } : null,
    source: isWorkflow ? (customer ? 'system' : 'workflow') : 'user',
    workflow: isWorkflow && !customer ? { id: raw.workflowId || null, name: row.workflow_name || null } : null,
    field,
    from: field === 'assigned_to' ? from : (from ?? null),
    to: field === 'assigned_to' ? to : (to ?? null),
    comment: null,
    attachment: null,
    changes: null,
  };
  if (isWorkflow && customer) event.actor = null;

  if (action === 'comment_added' || action === 'comment_deleted') {
    const internal = raw.is_internal === true || raw.commentType === 'internal';
    event.comment = {
      id: raw.commentId ?? null,
      excerpt: action === 'comment_added' ? excerpt(raw.excerpt ?? raw.content) : null,
      isInternal: internal,
    };
  }
  if (action === 'attachment_added' || action === 'attachment_removed') {
    event.attachment = {
      id: raw.fileId ?? null,
      name: raw.filename ?? raw.name ?? null,
      size: raw.size ?? null,
      mimeType: raw.mimeType ?? null,
    };
  }
  if (action === 'ticket_updated' && row.action === 'bulk_update') event.changes = raw;
  if (action === 'tags_changed' || action === 'due_date_changed') { event.from = raw.from ?? null; event.to = raw.to ?? null; }
  if (action === 'custom_field_changed' && !customer) {
    // newer rows carry from / to and the field's type and id; rows written by older workflow steps only carry the new value
    event.changes = {
      field: raw.field ?? null, fieldId: raw.fieldId ?? null, fieldType: raw.fieldType ?? null, from: raw.from ?? null, to: raw.to ?? raw.value ?? null,
      fromLabel: raw.fromLabel ?? null, toLabel: raw.toLabel ?? null,
    };
  }
  return event;
}

/** SQL fragment (no parameters) that removes everything a customer must not see from `a` = ticket_activities. */
export const CUSTOMER_ACTIVITY_FILTER = `
  a.action IN (${CUSTOMER_VISIBLE_ACTIONS.map((x) => `'${x}'`).join(', ')})
  AND NOT (a.action = 'comment_added' AND (
        COALESCE(a.details ->> 'is_internal', '') = 'true'
     OR COALESCE(a.details ->> 'commentType', '') = 'internal'
     OR EXISTS (SELECT 1 FROM comments c WHERE c.ticket_id = a.ticket_id AND c.id::text = a.details ->> 'commentId' AND c.is_internal)))
  AND NOT (a.action = 'attachment_added' AND COALESCE(a.details ->> 'is_internal', '') = 'true')`;
