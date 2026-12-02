/**
 * Ticket notification matrix, per-user preference filtering and e-mail content. Pure functions only (no database,
 * no network) so the rules are unit tested; ticketNotificationService.js feeds them with rows from PostgreSQL.
 *
 * Events (the same four keys are stored in notification_preferences.notification_types and shown, with an
 * e-mail and an in-app switch each, in Settings > Notifications):
 *
 *   ticket_created         requester ("we received your ticket") + assignee
 *   ticket_assigned        the new assignee
 *   comment_added          public comment : requester, assignee, earlier public commenters and watchers
 *                          internal note  : assignee and the other staff involved (never the requester or any customer)
 *   ticket_status_changed  requester (resolved / closed have their own copy) + assignee
 *
 * Nobody is notified about their own action. The one exception is the acknowledgement "we received your ticket"
 * for a customer who opened the ticket themselves.
 */
import { renderEmailHtml } from './emailRenderer.js';
import { buildCsatLinks } from '../../../shared/csat.js';

export const TICKET_EVENTS = Object.freeze({
  CREATED: 'ticket_created',
  ASSIGNED: 'ticket_assigned',
  COMMENTED: 'comment_added',
  STATUS_CHANGED: 'ticket_status_changed',
});
export const TICKET_EVENT_KEYS = Object.freeze(Object.values(TICKET_EVENTS));

/** Request-level event names accepted by the service endpoint -> preference key. */
export const EVENT_ALIASES = Object.freeze({
  created: TICKET_EVENTS.CREATED,
  assigned: TICKET_EVENTS.ASSIGNED,
  commented: TICKET_EVENTS.COMMENTED,
  status_changed: TICKET_EVENTS.STATUS_CHANGED,
});

const STAFF_ROLES = new Set(['global_admin', 'tenant_admin', 'admin', 'agent']);
export const isStaffRole = (role) => STAFF_ROLES.has(role);

const lc = (value) => String(value || '').trim().toLowerCase();

// ---------------------------------------------------------------------------------------------------------------
// Preferences
// ---------------------------------------------------------------------------------------------------------------

export function defaultNotificationTypes() {
  return Object.fromEntries(TICKET_EVENT_KEYS.map((key) => [key, { email: true, in_app: true }]));
}

/** notification_types arrives as JSONB (object) or, from older rows, as a JSON string. */
export function parseNotificationTypes(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) || {}; } catch { return {}; }
  }
  return typeof raw === 'object' ? raw : {};
}

/**
 * Organization-wide switches (Settings > Notification settings, stored as notification_settings rows keyed
 * `ticket_events.<event>` with value {email, in_app}). A channel the organization turned off is off for everybody,
 * whatever the personal preference says; a missing key means "no organization restriction".
 * @param {{email: boolean, in_app: boolean}} channels result of resolveChannels
 * @param {Record<string, {email?: boolean, in_app?: boolean}>} tenantEvents event key -> organization switches
 */
export function applyTenantChannels(channels, tenantEvents, eventKey) {
  const rule = (tenantEvents && tenantEvents[eventKey]) || {};
  return {
    email: channels.email && rule.email !== false,
    in_app: channels.in_app && rule.in_app !== false,
  };
}

/**
 * Which channels a user wants for one event. A missing row / missing key means "default on"; only an explicit
 * `false` (the channel switch or the per-event switch) turns a channel off.
 * @returns {{email: boolean, in_app: boolean}}
 */
export function resolveChannels(prefs, eventKey) {
  const types = parseNotificationTypes(prefs?.notification_types);
  const perEvent = types[eventKey] || {};
  return {
    email: prefs?.email_enabled !== false && perEvent.email !== false,
    in_app: prefs?.in_app_enabled !== false && perEvent.in_app !== false,
  };
}

/** Same rule for the generic POST /api/notifications path: channel names are email / in_app / sms / webhook. */
export function filterChannelsByPreferences(channels, prefs, notificationType) {
  const types = parseNotificationTypes(prefs?.notification_types);
  const perEvent = types[notificationType] || {};
  return channels.filter((channel) => {
    if (channel === 'email') return prefs?.email_enabled !== false && perEvent.email !== false;
    if (channel === 'in_app') return prefs?.in_app_enabled !== false && perEvent.in_app !== false;
    if (channel === 'sms') return prefs?.sms_enabled === true && perEvent.sms !== false;
    if (channel === 'webhook') return prefs?.webhook_enabled === true;
    return true;
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------------------------------------------

/**
 * @param {object} input
 * @param {'ticket_created'|'ticket_assigned'|'comment_added'|'ticket_status_changed'} input.event
 * @param {{requester: object|null, assignee: object|null}} input.people  { userId|null, email, name, role }
 * @param {object[]} [input.participants]  { userId|null, email, name, role, publicComments, internalComments, watcher }
 * @param {{userId?: string|null, email?: string|null}|null} [input.actor]
 * @param {{is_internal?: boolean}|null} [input.comment]
 * @param {string|null} [input.previousStatus]
 * @param {string|null} [input.newStatus]
 * @returns {Array<{key: string, userId: string|null, email: string|null, name: string, role: string|null, audience: string, variant: string}>}
 */
export function planRecipients({ event, people, participants = [], actor = null, comment = null, previousStatus = null, newStatus = null }) {
  const requester = people?.requester || null;
  const assignee = people?.assignee || null;
  const out = new Map();

  const keyOf = (p) => (p.userId ? `u:${p.userId}` : p.email ? `e:${lc(p.email)}` : null);
  const sameAsRequester = (p) => Boolean(requester) && (
    (p.userId && requester.userId && p.userId === requester.userId)
    || (p.email && requester.email && lc(p.email) === lc(requester.email)));
  const isActor = (p) => Boolean(actor) && (
    (p.userId && actor.userId && p.userId === actor.userId)
    || (p.email && actor.email && lc(p.email) === lc(actor.email)));

  const add = (person, audience, variant, { allowActor = false } = {}) => {
    if (!person) return;
    const key = keyOf(person);
    if (!key || (!person.userId && !person.email)) return;
    if (!allowActor && isActor(person)) return;
    if (out.has(key)) return;
    out.set(key, {
      key,
      userId: person.userId || null,
      email: person.email || null,
      name: person.name || '',
      role: person.role || null,
      audience,
      variant,
    });
  };

  switch (event) {
    case TICKET_EVENTS.CREATED: {
      // Acknowledgement: a customer who opened the ticket still gets "we received it".
      add(requester, 'requester', 'received', { allowActor: Boolean(requester) && !isStaffRole(requester.role) });
      add(assignee, 'assignee', 'new_ticket');
      break;
    }
    case TICKET_EVENTS.ASSIGNED: {
      add(assignee, 'assignee', 'assigned');
      break;
    }
    case TICKET_EVENTS.COMMENTED: {
      const internal = comment?.is_internal === true;
      if (!internal) {
        add(requester, 'requester', 'public');
        add(assignee, 'assignee', 'public');
        for (const p of participants) {
          if ((p.publicComments || 0) > 0 || p.watcher) add(p, 'participant', 'public');
        }
      } else {
        // Internal notes: staff only, and never the requester, whatever else they are.
        const staffOnly = (p) => isStaffRole(p.role) && !sameAsRequester(p);
        if (assignee && staffOnly(assignee)) add(assignee, 'assignee', 'internal');
        for (const p of participants) {
          if (!staffOnly(p)) continue;
          if ((p.internalComments || 0) > 0 || (p.publicComments || 0) > 0 || p.watcher) add(p, 'participant', 'internal');
        }
      }
      break;
    }
    case TICKET_EVENTS.STATUS_CHANGED: {
      if (previousStatus && newStatus && previousStatus === newStatus) break;
      const variant = newStatus === 'resolved' ? 'resolved' : newStatus === 'closed' ? 'closed' : 'changed';
      add(requester, 'requester', variant);
      add(assignee, 'assignee', 'changed');
      break;
    }
    default:
      break;
  }
  return Array.from(out.values());
}

// ---------------------------------------------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------------------------------------------

const STATUS_LABELS = {
  open: 'Open', in_progress: 'In progress', waiting: 'Waiting', pending: 'Pending', on_hold: 'On hold',
  resolved: 'Resolved', closed: 'Closed', cancelled: 'Cancelled',
};
const PRIORITY_LABELS = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical', urgent: 'Urgent' };

const sentenceCase = (value) => {
  const text = String(value || '').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
};
export const statusLabel = (status) => STATUS_LABELS[lc(status)] || sentenceCase(status);
export const priorityLabel = (priority) => PRIORITY_LABELS[lc(priority)] || sentenceCase(priority);

/** Ticket reference used in subjects so replies thread back to the ticket: "[#TICK-123]". */
export const ticketRef = (ticketId) => `[#${ticketId}]`;

const stripControl = (text) => String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
// Header values must be a single line (no header injection through a ticket title).
const singleLine = (text) => stripControl(text).replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Comments from the rich-text editor / inbound e-mail may contain markup: send plain text. */
export function commentToPlainText(content, max = 1500) {
  let text = String(content ?? '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  text = stripControl(text).replace(/\n{3,}/g, '\n\n').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const joinUrl = (base, pathPart) => `${String(base || '').replace(/\/+$/, '')}${pathPart}`;

/**
 * @param {object} args
 * @param {object} args.recipient  one entry of planRecipients()
 * @param {object} args.ticket     { id, title, description, status, priority, assignee_name }
 * @param {{name?: string}|null} args.actor
 * @param {{content?: string, is_internal?: boolean, author_name?: string}|null} args.comment
 * @returns {{subject: string, text: string, html: string, template: string, heading: string, intro: string, preheader: string}}
 */
export function buildTicketEmail({ event, recipient, ticket, actor = null, comment = null, previousStatus = null, newStatus = null,
  tenant = {}, baseUrl = '', replyTo = null, requesterName = '', note = '', tenantId = null, env = process.env }) {
  const ref = ticketRef(ticket.id);
  const title = singleLine(ticket.title);
  const variant = recipient.variant;
  const actorName = singleLine(actor?.name) || 'A teammate';
  const commentAuthor = singleLine(comment?.author_name || actor?.name) || 'Someone';
  const canOpen = Boolean(recipient.userId); // external requesters have no account to open the link with
  const url = joinUrl(baseUrl, `/tickets/${encodeURIComponent(ticket.id)}`);
  const isInternal = event === TICKET_EVENTS.COMMENTED && comment?.is_internal === true;
  // A reply to an internal note would come back as a PUBLIC comment: never invite one.
  const replyHint = replyTo && !isInternal ? 'Reply to this email to add a comment to this ticket.' : '';

  let subject; let heading; let intro; let template; let cta = canOpen ? { label: 'Open ticket', url } : null;

  switch (event) {
    case TICKET_EVENTS.CREATED:
      template = 'ticket-created';
      if (variant === 'received') {
        subject = `${ref} We received your request: ${title}`;
        heading = 'We received your request';
        intro = `Thanks for getting in touch. Your request is logged as ${ticket.id} and our team will follow up.`;
        if (canOpen) cta = { label: 'View your ticket', url };
      } else {
        subject = `${ref} New ticket: ${title}`;
        heading = 'New ticket assigned to you';
        intro = requesterName ? `${singleLine(requesterName)} opened a new ticket and it was assigned to you.` : 'A new ticket was created and assigned to you.';
      }
      break;
    case TICKET_EVENTS.ASSIGNED:
      template = 'ticket-assigned';
      subject = `${ref} Assigned to you: ${title}`;
      heading = 'A ticket was assigned to you';
      intro = `${actorName} assigned this ticket to you.`;
      break;
    case TICKET_EVENTS.COMMENTED:
      template = 'ticket-comment-added';
      if (isInternal) {
        subject = `${ref} Internal note: ${title}`;
        heading = 'New internal note';
        intro = `${commentAuthor} added an internal note. Customers can't see it.`;
      } else if (recipient.audience === 'requester') {
        subject = `${ref} New reply: ${title}`;
        heading = 'New reply on your ticket';
        intro = `${commentAuthor} replied to your ticket.`;
      } else {
        subject = `${ref} New comment: ${title}`;
        heading = 'New comment';
        intro = `${commentAuthor} commented on a ticket you're involved in.`;
      }
      break;
    case TICKET_EVENTS.STATUS_CHANGED: {
      template = 'ticket-status-updated';
      const to = statusLabel(newStatus ?? ticket.status);
      const from = statusLabel(previousStatus);
      if (variant === 'resolved') {
        subject = `${ref} Your ticket was resolved: ${title}`;
        heading = 'Your ticket was resolved';
        intro = `We marked ${ticket.id} as resolved. If it isn't fixed, let us know and we'll take another look.`;
      } else if (variant === 'closed') {
        subject = `${ref} Your ticket was closed: ${title}`;
        heading = 'Your ticket was closed';
        intro = `We closed ${ticket.id}. Thanks for your patience.`;
      } else {
        subject = `${ref} Status changed to ${to}: ${title}`;
        heading = `Status changed to ${to}`;
        intro = from ? `${actorName} changed the status from ${from} to ${to}.` : `${actorName} changed the status to ${to}.`;
      }
      break;
    }
    default:
      throw new Error(`Unsupported ticket event: ${event}`);
  }

  // Satisfaction survey (shared/csat.js): only in the "your ticket was resolved" mail to the requester - never to agents,
  // never for other statuses. Signing needs the tenant id and a public base URL; if either is missing (or the secret
  // is unusable) the mail simply goes out without the survey.
  let csat = null;
  if (event === TICKET_EVENTS.STATUS_CHANGED && variant === 'resolved' && recipient.audience === 'requester' && baseUrl && (tenantId || ticket.tenant_id)) {
    try {
      csat = buildCsatLinks({ id: ticket.id, tenant_id: tenantId || ticket.tenant_id }, { baseUrl, env });
    } catch {
      csat = null;
    }
  }

  const status = statusLabel(newStatus ?? ticket.status);
  const context = {
    subject: singleLine(subject),
    preheader: singleLine(`${ref} ${title}`),
    tenant: { name: singleLine(tenant.name), url: baseUrl },
    recipient: { name: singleLine(recipient.name) || 'there', email: recipient.email || '' },
    heading,
    intro,
    ticket: {
      ref: ticket.id,
      title,
      status_label: status,
      priority_label: priorityLabel(ticket.priority),
      assignee_name: singleLine(ticket.assignee_name),
    },
    requester_name: event === TICKET_EVENTS.CREATED && recipient.audience === 'assignee' ? singleLine(requesterName) : '',
    description: event === TICKET_EVENTS.CREATED && recipient.audience === 'assignee' ? commentToPlainText(ticket.description, 600) : '',
    comment: comment ? { body: commentToPlainText(comment.content), author_name: commentAuthor } : null,
    note: commentToPlainText(note, 600),
    csat,
    cta,
    reply_hint: replyHint,
  };

  const html = renderEmailHtml(template, context);
  const lines = [`Hi ${context.recipient.name},`, '', intro, '', `${ref} ${title}`,
    `Status: ${status}${context.ticket.priority_label ? ` | Priority: ${context.ticket.priority_label}` : ''}`];
  if (context.description) lines.push('', context.description);
  if (context.comment) lines.push('', context.comment.body);
  if (context.note) lines.push('', context.note);
  if (csat) lines.push('', 'How did we do?', `Good: ${csat.good}`, `Okay: ${csat.neutral}`, `Bad: ${csat.bad}`);
  if (cta) lines.push('', `${cta.label}: ${cta.url}`);
  if (replyHint) lines.push('', replyHint);
  if (tenant.name) lines.push('', `Sent by ${singleLine(tenant.name)} using FlowTicket.`);

  return { subject: context.subject, html, text: lines.join('\n'), template, heading, intro, preheader: context.preheader };
}

/** In-app copy for the notification center. */
export function buildInAppNotification({ event, recipient, ticket, actor = null, comment = null, previousStatus = null, newStatus = null }) {
  const ref = ticket.id;
  const title = singleLine(ticket.title);
  const actorName = singleLine(actor?.name) || 'A teammate';
  const isInternal = event === TICKET_EVENTS.COMMENTED && comment?.is_internal === true;
  let heading; let message; let priority = 3;
  switch (event) {
    case TICKET_EVENTS.CREATED:
      heading = recipient.variant === 'received' ? `We received ${ref}` : `New ticket ${ref}`;
      message = recipient.variant === 'received' ? `Your request "${title}" was logged.` : `"${title}" was created and assigned to you.`;
      break;
    case TICKET_EVENTS.ASSIGNED:
      heading = `${ref} was assigned to you`;
      message = `${actorName} assigned "${title}" to you.`;
      priority = 2;
      break;
    case TICKET_EVENTS.COMMENTED:
      heading = isInternal ? `Internal note on ${ref}` : `New comment on ${ref}`;
      message = `${singleLine(comment?.author_name || actor?.name) || 'Someone'}: ${commentToPlainText(comment?.content, 140).replace(/\s+/g, ' ')}`;
      break;
    case TICKET_EVENTS.STATUS_CHANGED:
      heading = recipient.variant === 'resolved' ? `${ref} was resolved` : recipient.variant === 'closed' ? `${ref} was closed` : `${ref} is now ${statusLabel(newStatus)}`;
      message = previousStatus ? `"${title}" moved from ${statusLabel(previousStatus)} to ${statusLabel(newStatus)}.` : `"${title}" is now ${statusLabel(newStatus)}.`;
      break;
    default:
      throw new Error(`Unsupported ticket event: ${event}`);
  }
  return {
    title: heading.slice(0, 250),
    message,
    notificationType: event,
    priority,
    actionUrl: `/tickets/${ticket.id}`,
    actionText: 'View ticket',
  };
}
