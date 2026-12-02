/**
 * Delivers the ticket notification matrix (see ticketNotificationRules.js): loads the ticket, its people and their
 * preferences from PostgreSQL, decides who gets what, writes the in-app notification and sends the e-mail.
 *
 * Called by ticket-service through shared/notificationHelper.js -> POST /api/notifications/ticket-event
 * (service key only). Never throws to the caller for delivery problems: the result lists what happened per recipient.
 */
import { v4 as uuidv4 } from 'uuid';
import { buildTicketThreading } from './emailThreading.js';
import {
  EVENT_ALIASES,
  TICKET_EVENTS,
  applyTenantChannels,
  buildInAppNotification,
  buildTicketEmail,
  isStaffRole,
  parseNotificationTypes,
  planRecipients,
  resolveChannels,
} from './ticketNotificationRules.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const lc = (v) => String(v || '').trim().toLowerCase();

export function appBaseUrl(env = process.env) {
  const configured = env.APP_URL || env.FRONTEND_URL || '';
  if (configured) return configured.replace(/\/+$/, '');
  const prodLike = ['production', 'staging'].includes(String(env.NODE_ENV || '').toLowerCase());
  return prodLike ? '' : 'http://localhost:5173';
}

export default class TicketNotificationService {
  /**
   * @param {object} deps
   * @param {{query: Function}} deps.db
   * @param {{sendEmail: Function, configured?: boolean}} deps.emailService  EmailService (never throws)
   * @param {Function} [deps.broadcast]  (userId, payload, tenantId) => void  websocket push for in-app items
   */
  constructor({ db, emailService, broadcast = null, env = process.env, log = console }) {
    this.db = db;
    this.emailService = emailService;
    this.broadcast = broadcast;
    this.env = env;
    this.log = log;
  }

  async loadContext({ tenantId, ticketId, commentId, actorUserId, actorEmail = null, inlineComment, eventIsComment = false }) {
    const ticketResult = await this.db.query(
      `SELECT t.id, t.title, t.description, t.status, t.priority, t.assigned_to, t.created_by, t.tenant_id,
              to_jsonb(t)->>'requester_email' AS requester_email,
              to_jsonb(t)->>'requester_name' AS requester_name,
              ten.name AS tenant_name,
              asg.name AS assignee_name
         FROM tickets t
         JOIN tenants ten ON ten.id = t.tenant_id
         LEFT JOIN users asg ON asg.id = t.assigned_to
        WHERE t.id = $1 AND t.tenant_id = $2`,
      [ticketId, tenantId]
    );
    const ticket = ticketResult.rows[0];
    if (!ticket) return null;

    let comment = null;
    if (commentId !== undefined && commentId !== null && commentId !== '') {
      const row = await this.db.query(
        `SELECT c.id, c.content, c.user_id, COALESCE((to_jsonb(c)->>'is_internal')::boolean, false) AS is_internal,
                to_jsonb(c)->>'author_name' AS author_name
           FROM comments c WHERE c.id::text = $1 AND c.ticket_id = $2 AND c.tenant_id = $3`,
        [String(commentId), ticketId, tenantId]
      ).catch(() => ({ rows: [] }));
      comment = row.rows[0] || null;
    }
    if ((!comment || !comment.content) && inlineComment && typeof inlineComment === 'object' && inlineComment.content) {
      comment = { id: inlineComment.id ?? null, content: String(inlineComment.content ?? ''), is_internal: inlineComment.is_internal === true, author_name: inlineComment.author_name || null, user_id: null };
    }
    if (!comment && eventIsComment && actorUserId) {
      // Older callers pass no comment: use the latest one the actor wrote on this ticket.
      const latest = await this.db.query(
        `SELECT c.id, c.content, c.user_id, COALESCE((to_jsonb(c)->>'is_internal')::boolean, false) AS is_internal,
                to_jsonb(c)->>'author_name' AS author_name
           FROM comments c WHERE c.ticket_id = $1 AND c.tenant_id = $2 AND c.user_id = $3 ORDER BY c.created_at DESC LIMIT 1`,
        [ticketId, tenantId, actorUserId]
      ).catch(() => ({ rows: [] }));
      comment = latest.rows[0] || null;
    }

    // Everyone who commented or watches (tenant members only - see the users query below).
    const participantRows = await this.db.query(
      `SELECT c.user_id,
              COUNT(*) FILTER (WHERE NOT COALESCE((to_jsonb(c)->>'is_internal')::boolean, false)) AS public_comments,
              COUNT(*) FILTER (WHERE COALESCE((to_jsonb(c)->>'is_internal')::boolean, false)) AS internal_comments
         FROM comments c WHERE c.ticket_id = $1 AND c.tenant_id = $2 GROUP BY c.user_id`,
      [ticketId, tenantId]
    ).catch(() => ({ rows: [] }));
    const watcherRows = await this.db.query('SELECT user_id FROM ticket_watchers WHERE ticket_id = $1', [ticketId]).catch(() => ({ rows: [] }));

    const requesterEmail = ticket.requester_email && EMAIL_RE.test(ticket.requester_email) ? lc(ticket.requester_email) : null;
    const ids = new Set([ticket.created_by, ticket.assigned_to, actorUserId, comment?.user_id,
      ...participantRows.rows.map((r) => r.user_id), ...watcherRows.rows.map((r) => r.user_id)].filter((v) => v && UUID_RE.test(v)));

    // Only active members of THIS tenant can ever be notified about its tickets.
    const userRows = await this.db.query(
      `SELECT u.id, u.name, u.email, tm.role
         FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id AND tm.tenant_id = $2
        WHERE u.is_active = true AND (u.id = ANY($1::uuid[]) OR ($3::text IS NOT NULL AND lower(u.email) = $3))`,
      [Array.from(ids), tenantId, requesterEmail]
    );
    const users = new Map(userRows.rows.map((u) => [u.id, { userId: u.id, email: u.email, name: u.name, role: u.role }]));

    const person = (id) => (id && users.has(id) ? users.get(id) : null);
    let requester;
    if (requesterEmail) {
      const member = userRows.rows.find((u) => lc(u.email) === requesterEmail);
      requester = member ? users.get(member.id) : { userId: null, email: requesterEmail, name: ticket.requester_name || requesterEmail, role: null };
    } else {
      requester = person(ticket.created_by);
    }
    const assignee = person(ticket.assigned_to);

    const participants = [];
    const seen = new Set();
    for (const r of participantRows.rows) {
      const p = person(r.user_id);
      if (!p || seen.has(p.userId)) continue;
      seen.add(p.userId);
      participants.push({ ...p, publicComments: Number(r.public_comments), internalComments: Number(r.internal_comments), watcher: false });
    }
    for (const r of watcherRows.rows) {
      const p = person(r.user_id);
      if (!p) continue;
      const existing = participants.find((x) => x.userId === p.userId);
      if (existing) existing.watcher = true;
      else participants.push({ ...p, publicComments: 0, internalComments: 0, watcher: true });
    }

    const actorUser = person(actorUserId);
    // actorEmail identifies authors that are not tenant users (an e-mailed reply is stored under the ticket creator).
    const actorEmailGiven = actorEmail && EMAIL_RE.test(actorEmail) ? lc(actorEmail) : null;
    const actor = actorUser
      ? { userId: actorUser.userId, email: actorEmailGiven || actorUser.email, name: actorUser.name }
      : (actorUserId || actorEmailGiven ? { userId: actorUserId, email: actorEmailGiven, name: '' } : null);
    if (comment && !comment.author_name) comment.author_name = actor?.name || null;

    // Preferences of every user that might be notified.
    const prefIds = [requester?.userId, assignee?.userId, ...participants.map((p) => p.userId)].filter(Boolean);
    const prefRows = prefIds.length
      ? await this.db.query('SELECT user_id, email_enabled, in_app_enabled, notification_types FROM notification_preferences WHERE user_id = ANY($1::uuid[])', [prefIds]).catch(() => ({ rows: [] }))
      : { rows: [] };
    const prefs = new Map(prefRows.rows.map((r) => [r.user_id, { ...r, notification_types: parseNotificationTypes(r.notification_types) }]));

    return { ticket, comment, requester, assignee, participants, actor, prefs };
  }

  /**
   * @param {object} request
   * @param {string} request.tenantId
   * @param {string} request.event  created | assigned | commented | status_changed
   * @param {string} request.ticketId
   * @param {string} [request.actorUserId]
   * @param {string|number} [request.commentId]
   * @param {object} [request.comment]  fallback when the comment row cannot be read
   * @param {string} [request.previousStatus]
   * @returns {Promise<{success: boolean, event: string, recipients: object[]}>}
   */
  async dispatch(request) {
    const eventKey = EVENT_ALIASES[request.event] || (Object.values(TICKET_EVENTS).includes(request.event) ? request.event : null);
    if (!eventKey) return { success: false, error: `Unknown ticket event: ${request.event}`, recipients: [] };
    if (!UUID_RE.test(String(request.tenantId || '')) || !request.ticketId) return { success: false, error: 'tenantId and ticketId are required', recipients: [] };

    const loaded = await this.loadContext({
      tenantId: request.tenantId, ticketId: String(request.ticketId), commentId: request.commentId,
      actorUserId: request.actorUserId && UUID_RE.test(request.actorUserId) ? request.actorUserId : null, inlineComment: request.comment,
      actorEmail: request.actorEmail,
      eventIsComment: eventKey === TICKET_EVENTS.COMMENTED,
    });
    if (!loaded) return { success: false, error: 'Ticket not found', recipients: [] };
    const { ticket, comment, requester, assignee, participants, actor, prefs } = loaded;

    const newStatus = eventKey === TICKET_EVENTS.STATUS_CHANGED ? ticket.status : null;
    const plan = planRecipients({
      event: eventKey,
      people: { requester, assignee },
      participants,
      actor,
      comment,
      previousStatus: request.previousStatus || null,
      newStatus,
    });
    if (plan.length === 0) return { success: true, event: eventKey, recipients: [] };

    const baseUrl = appBaseUrl(this.env);
    const tenant = { name: ticket.tenant_name };
    const results = [];

    // Organization-wide switches set by an admin in Settings > Notification settings.
    const tenantRows = await this.db.query(
      "SELECT setting_key, setting_value FROM notification_settings WHERE tenant_id = $1 AND setting_key LIKE 'ticket_events.%'",
      [request.tenantId]
    ).catch(() => ({ rows: [] }));
    const tenantEvents = Object.fromEntries(tenantRows.rows.map((r) => [r.setting_key.slice('ticket_events.'.length), parseNotificationTypes(r.setting_value)]));

    for (const recipient of plan) {
      const personal = recipient.userId ? resolveChannels(prefs.get(recipient.userId), eventKey) : { email: true, in_app: false };
      const channels = applyTenantChannels(personal, tenantEvents, eventKey);
      const outcome = { userId: recipient.userId, email: recipient.email, audience: recipient.audience, variant: recipient.variant, channels, email_status: 'skipped', in_app: false };
      const common = { event: eventKey, recipient, ticket: { ...ticket, assignee_name: ticket.assignee_name }, actor, comment, previousStatus: request.previousStatus || null, newStatus };

      if (channels.in_app && recipient.userId) {
        try {
          await this.createInApp(request.tenantId, recipient.userId, buildInAppNotification(common), ticket.id);
          outcome.in_app = true;
        } catch (error) {
          this.log.error('ticket in-app notification failed:', error.message);
        }
      }

      if (channels.email && recipient.email) {
        try {
          // Threading (subject tag, Reply-To = the tenant's inbound address, References) comes from the e-mail-to-ticket
          // module. An internal note never gets a Reply-To: a reply to it would come back as a PUBLIC comment.
          const internal = eventKey === TICKET_EVENTS.COMMENTED && comment?.is_internal === true;
          const threading = await buildTicketThreading({ db: this.db, tenantId: request.tenantId, ticketId: ticket.id, subject: '', env: this.env }).catch(() => null);
          const replyTo = internal ? null : (threading?.replyTo || null);
          const mail = buildTicketEmail({ ...common, tenant, baseUrl, replyTo, requesterName: requester?.name || '', tenantId: request.tenantId, env: this.env });
          outcome.email_status = await this.deliverEmail({ tenantId: request.tenantId, recipient, mail, eventKey, ticketId: ticket.id, replyTo, threading, internal });
        } catch (error) {
          this.log.error('ticket e-mail failed:', error.message);
          outcome.email_status = 'error';
        }
      } else if (!channels.email) {
        outcome.email_status = 'disabled_by_preferences';
      }
      results.push(outcome);
    }
    return { success: true, event: eventKey, recipients: results };
  }

  async createInApp(tenantId, userId, notification, ticketId) {
    const id = uuidv4();
    const inserted = await this.db.query(
      `INSERT INTO in_app_notifications (id, tenant_id, user_id, title, message, notification_type, priority, action_url, action_text, source_entity_type, source_entity_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ticket', $10)
       RETURNING created_at`,
      [id, tenantId, userId, notification.title, notification.message, notification.notificationType, notification.priority, notification.actionUrl, notification.actionText, ticketId]
    );
    if (this.broadcast) {
      try {
        this.broadcast(userId, {
          id, title: notification.title, message: notification.message, notification_type: notification.notificationType,
          priority: notification.priority, action_url: notification.actionUrl, action_text: notification.actionText,
          created_at: inserted.rows[0]?.created_at,
        }, tenantId);
      } catch { /* realtime push is best effort */ }
    }
  }

  /**
   * Sends one e-mail. Failures are written to notification_queue as 'pending' (retry_count 1) with the rendered HTML,
   * so the notification processor retries them; a successful send is recorded as 'sent'.
   * @returns {Promise<'sent'|'queued_for_retry'|'email_not_configured'>}
   */
  async deliverEmail({ tenantId, recipient, mail, eventKey, ticketId, replyTo, threading = null, internal = false }) {
    const result = await this.emailService.sendEmail({
      tenantId,
      to: recipient.email,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      replyTo: replyTo || undefined,
      headers: threading?.headers,
      messageId: threading?.messageId,
    });
    if (result?.code === 'EMAIL_NOT_CONFIGURED') return 'email_not_configured';
    const ok = result?.success === true;
    try {
      await this.db.query(
        `INSERT INTO notification_queue (id, tenant_id, user_id, notification_type, channel, recipient, subject, message, html_message, template_data,
                                         priority, source_entity_type, source_entity_id, status, retry_count, error_message, sent_at)
         VALUES ($1, $2, $3, $4, 'email', $5, $6, $7, $8, $9, 3, 'ticket', $10, $11, $12, $13, $14)`,
        [uuidv4(), tenantId, recipient.userId, eventKey, recipient.email, mail.subject.slice(0, 255), mail.text, mail.html,
          JSON.stringify({ replyTo: replyTo || null, noReplyTo: internal }), ticketId, ok ? 'sent' : 'pending', ok ? 0 : 1, ok ? null : (result?.error || 'send failed'), ok ? new Date() : null]
      );
    } catch (error) {
      this.log.error('could not record e-mail in notification_queue:', error.message);
    }
    return ok ? 'sent' : 'queued_for_retry';
  }
}

export { isStaffRole };
