// Placeholder rendering for canned responses. Pure functions - no I/O.

/** The placeholders an author may use ({{key}}), shown in the Settings editor. */
export const CANNED_PLACEHOLDERS = Object.freeze([
  { key: 'ticket.id', description: 'Ticket number, for example TICK-042' },
  { key: 'ticket.title', description: 'Ticket subject' },
  { key: 'ticket.status', description: 'Current status' },
  { key: 'ticket.priority', description: 'Current priority' },
  { key: 'requester.name', description: 'Name of the person who raised the ticket' },
  { key: 'requester.email', description: 'E-mail of the person who raised the ticket' },
  { key: 'agent.name', description: 'Name of the agent inserting the response' },
  { key: 'agent.email', description: 'E-mail of the agent inserting the response' },
  { key: 'assignee.name', description: 'Name of the agent the ticket is assigned to' },
  { key: 'tenant.name', description: 'Your organization name' },
]);

const KNOWN = new Set(CANNED_PLACEHOLDERS.map((p) => p.key));
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

/** Keys used in a template that are not supported (for validation feedback). */
export function unknownPlaceholders(body) {
  const unknown = new Set();
  for (const match of String(body ?? '').matchAll(PLACEHOLDER_RE)) {
    if (!KNOWN.has(match[1])) unknown.add(match[1]);
  }
  return [...unknown];
}

/**
 * Replace {{placeholders}} with values from `context` (a flat map keyed by the placeholder key).
 * - Unknown placeholders are left untouched so the agent notices them before sending.
 * - A known placeholder without a value renders as an empty string, except requester.name which falls back to "there"
 *   ("Hi there,").
 */
export function renderCannedBody(body, context = {}) {
  return String(body ?? '').replace(PLACEHOLDER_RE, (whole, key) => {
    if (!KNOWN.has(key)) return whole;
    const value = context[key];
    if (value === undefined || value === null || String(value).trim() === '') return key === 'requester.name' ? 'there' : '';
    return String(value);
  });
}

/** Build the placeholder context from a ticket row (joined with creator/assignee/tenant) and the acting user. */
export function buildRenderContext({ ticket, agent, tenantName }) {
  return {
    'ticket.id': ticket?.id,
    'ticket.title': ticket?.title,
    'ticket.status': ticket?.status,
    'ticket.priority': ticket?.priority,
    'requester.name': ticket?.requester_name || ticket?.creator_name,
    'requester.email': ticket?.requester_email || ticket?.creator_email,
    'agent.name': agent?.name,
    'agent.email': agent?.email,
    'assignee.name': ticket?.assignee_name,
    'tenant.name': tenantName,
  };
}
