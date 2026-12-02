/**
 * Shared building blocks of the integration providers: the error type, validators and small request helpers.
 * Kept free of imports from providers.js so provider modules and http.js can both depend on it.
 */

export class ProviderError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'ProviderError';
    this.statusCode = statusCode;
  }
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const SUBDOMAIN_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i;
export const USER_AGENT = 'FlowTicketVerse-IntegrationEngine/1.0';

export const requireString = (value, label) => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ProviderError(`${label} is required`);
  }
  return value.trim();
};

export const asArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);

export const basicAuth = (user, secret) => `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`;

/** Trim and cap free text before it is sent to a vendor. */
export const clip = (value, max) => String(value ?? '').slice(0, max);

/**
 * Parse a user supplied https URL. `hostPattern` (RegExp) restricts the host to the vendor's domains so the
 * credentials can never be sent to an arbitrary server.
 */
export function parseHttpsUrl(value, label, hostPattern = null, { allowHttp = false } = {}) {
  const raw = requireString(value, label);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderError(`${label} is not a valid URL`);
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new ProviderError(`${label} must start with https://`);
  }
  if (url.username || url.password) throw new ProviderError(`${label} must not contain credentials`);
  if (hostPattern && !hostPattern.test(url.hostname)) throw new ProviderError(`${label} is not an expected address for this service`);
  return url;
}

/** Origin plus path without a trailing slash, e.g. https://host:9200 or https://host/base. */
export const baseOf = (url) => `${url.origin}${url.pathname.replace(/\/+$/, '')}`;

/** Fields shared by notification-style providers; see settingsFields in each provider. */
export const PRIORITY_OPTIONS = [
  { value: 'low', label: 'Low and above' },
  { value: 'medium', label: 'Medium and above' },
  { value: 'high', label: 'High and above' },
  { value: 'critical', label: 'Critical only' }
];

export const PRIORITY_RANK = { low: 1, medium: 2, high: 3, critical: 4 };

export const priorityAtLeast = (priority, minimum) => (PRIORITY_RANK[String(priority || 'medium').toLowerCase()] || 2) >= (PRIORITY_RANK[minimum] || 1);

/** The ticket events integrations can subscribe to, with labels for the UI. */
export const TICKET_EVENTS = [
  { id: 'ticket.created', label: 'Ticket created' },
  { id: 'ticket.assigned', label: 'Ticket assigned' },
  { id: 'ticket.status_changed', label: 'Status changed' },
  { id: 'ticket.commented', label: 'Comment added' }
];
export const TICKET_EVENT_IDS = TICKET_EVENTS.map((e) => e.id);

/** Plain-text ticket facts used by chat style providers. */
export function ticketFacts(ticket) {
  return [
    { title: 'Ticket', value: String(ticket.id) },
    { title: 'Status', value: String(ticket.status || '') },
    { title: 'Priority', value: String(ticket.priority || '') },
    ...(ticket.category ? [{ title: 'Category', value: String(ticket.category) }] : []),
    ...(ticket.requester_name || ticket.requester_email ? [{ title: 'Requester', value: String(ticket.requester_name || ticket.requester_email) }] : [])
  ];
}
