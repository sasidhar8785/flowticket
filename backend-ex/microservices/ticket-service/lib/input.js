/**
 * Input rules of the ticket routes (shared helpers live in backend-ex/shared/validate.js).
 * A schema keeps ONLY the fields listed, so role / tenant_id / created_by / id sent by a client never reach a query.
 */
import { text, oneOf, uuid, list, bool, isoDate, ValidationError, LIMITS } from '../../../shared/validate.js';

export const TICKET_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];
export const TICKET_PRIORITIES = ['low', 'medium', 'high', 'critical'];
export const CUSTOMER_TIERS = ['enterprise', 'premium', 'standard', 'basic', 'trial'];

/** Ticket ids look like TICK-123 (or an imported id): plain id characters only. */
export const ticketIdText = (opts = {}) => (value, field) => {
  const v = text({ max: 50, label: 'Ticket id', ...opts })(value, field);
  if (v !== undefined && v !== null && !/^[A-Za-z0-9._-]{1,50}$/.test(v)) {
    throw new ValidationError('That ticket id is not valid.', field);
  }
  return v;
};

export const ticketIdList = () => list(ticketIdText(), { min: 1, max: LIMITS.idList, label: 'Ticket ids' });

// POST /tickets. assignee_id is checked against the tenant's members by the route; here only its shape.
export const createTicketSchema = {
  title: text({ max: LIMITS.title }),
  description: text({ max: LIMITS.long, multiline: true }),
  category: text({ max: LIMITS.short }),
  priority: oneOf(TICKET_PRIORITIES, { required: false }),
  assignee_id: uuid({ required: false, nullable: true }),
  auto_assign: bool({ required: false }),
};

// PUT /tickets/:id (every field optional)
export const updateTicketSchema = {
  title: text({ max: LIMITS.title, required: false }),
  description: text({ max: LIMITS.long, multiline: true, required: false }),
  category: text({ max: LIMITS.short, required: false }),
  priority: oneOf(TICKET_PRIORITIES, { required: false }),
  status: oneOf(TICKET_STATUSES, { required: false }),
  assignee_id: uuid({ required: false, nullable: true }),
  customer_tier: oneOf(CUSTOMER_TIERS, { required: false }),
  // null or '' clears the due date; anything else must be a real calendar date
  due_date: isoDate({ required: false, nullable: true, label: 'Due date' }),
};
