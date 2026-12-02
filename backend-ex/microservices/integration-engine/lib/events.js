/**
 * Ticket event messages shared by every notification style provider (chat, SMS, e-mail, webhooks, SIEM).
 * Internal notes are never forwarded to third-party tools.
 */

import { ticketFacts, clip } from './provider-kit.js';

const COLORS = { critical: '#d70015', high: '#ff9500', medium: '#0a84ff', low: '#30d158' };

/**
 * @param {string} event   ticket.created | ticket.assigned | ticket.status_changed | ticket.commented
 * @param {object} ticket  row of tickets
 * @param {object} extra   { previousStatus, comment: { content, author_name, is_internal } }
 * @param {string} appUrl  public base URL of the app (may be empty)
 * @returns {{event, title, message, facts, url, color, priority} | null}  null when the event must not be forwarded
 */
export function buildEventMessage(event, ticket, extra = {}, appUrl = '') {
  const ref = ticket.id;
  const url = appUrl ? `${appUrl.replace(/\/+$/, '')}/tickets/${encodeURIComponent(ticket.id)}` : null;
  const base = { event, facts: ticketFacts(ticket), url, color: COLORS[String(ticket.priority || 'medium').toLowerCase()] || COLORS.medium, priority: ticket.priority || 'medium' };
  switch (event) {
    case 'ticket.created':
      return { ...base, title: `New ticket ${ref}: ${clip(ticket.title, 200)}`, message: clip(ticket.description || ticket.title, 600) };
    case 'ticket.assigned':
      return { ...base, title: `Ticket ${ref} was assigned`, message: clip(ticket.title, 300) };
    case 'ticket.status_changed':
      return {
        ...base,
        title: `Ticket ${ref} is now ${ticket.status}`,
        message: `${clip(ticket.title, 300)}${extra.previousStatus ? ` (was ${extra.previousStatus})` : ''}`
      };
    case 'ticket.commented': {
      if (extra.comment?.is_internal) return null;
      const who = extra.comment?.author_name ? `${extra.comment.author_name} commented` : 'New comment';
      return { ...base, title: `${who} on ${ref}`, message: clip(extra.comment?.content || '', 600) };
    }
    default:
      return null;
  }
}

/** Plain document for SIEM / search style sinks. */
export function eventDocument(event, ticket, extra = {}, tenantId) {
  return {
    '@timestamp': new Date().toISOString(),
    event,
    tenant_id: tenantId,
    ticket: { id: ticket.id, title: ticket.title, status: ticket.status, priority: ticket.priority, category: ticket.category, assigned_to: ticket.assigned_to || null },
    previous_status: extra.previousStatus || null
  };
}
