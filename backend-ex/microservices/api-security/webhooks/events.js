/** Event catalogue and payload shaping for outbound webhooks. */

export const WEBHOOK_EVENTS = Object.freeze([
  'ticket.created',
  'ticket.updated',
  'ticket.resolved',
  'ticket.closed',
  'ticket.deleted',
]);

export const isValidEvent = (e) => WEBHOOK_EVENTS.includes(e);

/** Public representation of a ticket row (no internal columns). */
export function shapeTicket(row) {
  if (!row) return null;
  const iso = (v) => (v == null ? null : new Date(v).toISOString());
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    status: row.status,
    priority: row.priority,
    category: row.category ?? null,
    tags: row.tags ?? [],
    assignee: row.assigned_to ? { id: row.assigned_to, name: row.assignee_name ?? null, email: row.assignee_email ?? null } : null,
    creator: row.created_by ? { id: row.created_by, name: row.creator_name ?? null, email: row.creator_email ?? null } : null,
    requester: row.requester_email ? { name: row.requester_name ?? null, email: row.requester_email } : null,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    resolved_at: iso(row.resolved_at),
    first_response_at: iso(row.first_response_at),
    sla_due_at: iso(row.sla_due_at),
    sla_breached: row.sla_breached ?? false,
  };
}

/**
 * Turn one database notification (see migration 203) plus the committed ticket row into the webhook events to send.
 * An update that moves a ticket to `resolved` / `closed` produces ticket.updated AND ticket.resolved / ticket.closed.
 * @returns {Array<{type: string, data: object}>}
 */
export function eventsForNotification(note, ticketRow) {
  const out = [];
  if (note.op === 'created') {
    if (ticketRow) out.push({ type: 'ticket.created', data: { ticket: shapeTicket(ticketRow) } });
  } else if (note.op === 'updated') {
    if (!ticketRow) return out;
    const base = { ticket: shapeTicket(ticketRow), changes: note.changes || {}, changed_fields: note.changed_fields || [] };
    out.push({ type: 'ticket.updated', data: base });
    const to = note.changes?.status?.to;
    if (to === 'resolved') out.push({ type: 'ticket.resolved', data: base });
    if (to === 'closed') out.push({ type: 'ticket.closed', data: base });
  } else if (note.op === 'deleted') {
    out.push({ type: 'ticket.deleted', data: { ticket: note.ticket || { id: note.ticket_id } } });
  }
  return out;
}

/** Envelope sent as the request body. Constant across retries of one delivery. */
export function buildEnvelope({ eventId, type, tenantId, data, createdAt = new Date() }) {
  return { id: eventId, event: type, created_at: createdAt.toISOString(), tenant_id: tenantId, data };
}
