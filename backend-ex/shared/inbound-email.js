/**
 * Conventions shared by the sides of the e-mail-to-ticket loop:
 *   - notification-service (outbound): Reply-To = the tenant's inbound address, "[#TICK-123]" in the subject and a
 *     Message-ID / References that encode the ticket, so a plain "Reply" lands on the right ticket;
 *   - integration-engine (inbound): recognises those markers again.
 */

import crypto from 'node:crypto';

const TICKET_REF_RE = /\[#([A-Za-z][A-Za-z0-9]{1,9}-\d{1,9})\]/;
const OUTBOUND_ID_RE = /^ft\.([A-Za-z][A-Za-z0-9]{1,9}-\d{1,9})\.[0-9a-f-]{36}@/i;

export const OUTBOUND_MARKER_HEADER = 'X-FlowTicket-Outbound';

/** "[#TICK-123]" tag in a subject line -> "TICK-123" (or null). */
export function extractTicketRef(subject) {
  const match = TICKET_REF_RE.exec(String(subject || ''));
  return match ? match[1].toUpperCase() : null;
}

export function ticketRefTag(ticketId) {
  return `[#${ticketId}]`;
}

/** Remove any existing tag and put ours in front: "Re: [#TICK-7] printer" -> "[#TICK-7] Re: printer"-safe, idempotent. */
export function subjectWithTicketRef(subject, ticketId) {
  const bare = String(subject || '').replace(TICKET_REF_RE, '').replace(/\s{2,}/g, ' ').trim();
  return `${ticketRefTag(ticketId)} ${bare}`.trim();
}

/** Message-ID we generate for outbound ticket mail: ft.<TICKET>.<uuid>@<domain> (without angle brackets). */
export function buildOutboundMessageId(ticketId, domain = 'flowticket.local') {
  return `ft.${ticketId}.${crypto.randomUUID()}@${domain}`;
}

/** Ticket id encoded in one of OUR outbound Message-IDs (found in In-Reply-To / References of a reply). */
export function ticketRefFromMessageIds(ids) {
  for (const id of ids || []) {
    const match = OUTBOUND_ID_RE.exec(id);
    if (match) return match[1].toUpperCase();
  }
  return null;
}

/**
 * The address customers reply to for a tenant's inbound e-mail channel:
 *   - config.custom_address  (e.g. support@acme.com forwarding to the provider), else
 *   - <config.address_slug>@INBOUND_EMAIL_DOMAIN when that env var is set, else null (no Reply-To is set).
 */
export function inboundAddress(config, env = process.env) {
  const custom = config?.custom_address;
  if (typeof custom === 'string' && custom.includes('@')) return custom.toLowerCase();
  const domain = env.INBOUND_EMAIL_DOMAIN;
  if (config?.address_slug && domain) return `${config.address_slug}@${String(domain).replace(/^@/, '').toLowerCase()}`;
  return null;
}

/** Domain part used in generated Message-IDs. */
export function messageIdDomain(env = process.env) {
  const from = String(env.EMAIL_FROM || '');
  const m = /@([A-Za-z0-9.-]+)>?\s*$/.exec(from);
  return (env.INBOUND_EMAIL_DOMAIN || (m && m[1]) || 'flowticket.local').toLowerCase();
}

/**
 * Stable Message-ID of a ticket's mail thread (same value in every outbound mail of the ticket). Put in References /
 * In-Reply-To so mail clients group the ticket's notifications into one conversation, and so a customer's reply (whose
 * References contains it) maps back to the ticket even when the subject was edited.
 */
export function threadRootMessageId(tenantId, ticketId, domain = 'flowticket.local') {
  const h = crypto.createHash('sha256').update(`${tenantId}:${ticketId}`).digest('hex');
  const uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  return `ft.${ticketId}.${uuid}@${domain}`;
}
