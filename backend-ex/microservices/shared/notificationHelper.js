/**
 * Notification Helper for Backend Services
 * Sends notifications via the notification service API
 */

import { emitIntegrationEvent } from '../../shared/integration-events.js';

const NOTIFICATION_SERVICE_URL = process.env.NOTIFICATION_SERVICE_URL ||
  (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://notification-service:3009' : 'http://localhost:3009');

/**
 * Service-to-service authentication: notification-service accepts the shared SERVICE_KEY
 * (X-Service-Key) on POST /api/notifications and POST /api/email/send.
 */
function serviceHeaders(extra = {}) {
  const headers = { 'Content-Type': 'application/json', ...extra };
  if (process.env.SERVICE_KEY) headers['X-Service-Key'] = process.env.SERVICE_KEY;
  return headers;
}

const actorId = (actor) => (typeof actor === 'string' ? actor : (actor?.userId || actor?.user_id || actor?.id || null));

class NotificationHelper {

  /**
   * Like sendNotification() but THROWS when delivery was not accepted. Use it when the caller must
   * know (e.g. workflow actions); sendNotification() stays fire-and-forget for everyone else.
   */
  async sendNotificationStrict(tenantId, userId, notification) {
    const response = await fetch(`${NOTIFICATION_SERVICE_URL}/api/notifications`, {
      method: 'POST',
      headers: serviceHeaders(),
      body: JSON.stringify({ tenantId, userId, ...notification }),
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) {
      throw new Error(`Notification service responded HTTP ${response.status}`);
    }
    return response.json();
  }

  /** Send an email through notification-service. Throws when it is not accepted. */
  async sendEmailStrict({ tenantId, to, subject, html }) {
    const response = await fetch(`${NOTIFICATION_SERVICE_URL}/api/email/send`, {
      method: 'POST',
      headers: serviceHeaders(tenantId ? { 'X-Tenant-Id': String(tenantId) } : {}),
      body: JSON.stringify({ to, subject, html }),
      signal: AbortSignal.timeout(15_000)
    });
    let body = null;
    try { body = await response.json(); } catch { /* non-JSON error page */ }
    if (!response.ok || body?.success === false || body?.data?.success === false) {
      throw new Error(body?.error || body?.data?.error || `Email service responded HTTP ${response.status}`);
    }
    return body;
  }

  async sendNotification(tenantId, userId, notification) {
    try {
      const response = await fetch(`${NOTIFICATION_SERVICE_URL}/api/notifications`, {
        method: 'POST',
        headers: serviceHeaders(),
        body: JSON.stringify({
          tenantId,
          userId,
          ...notification
        })
      });

      if (!response.ok) {
        throw new Error(`Notification API error: ${response.status}`);
      }

      const result = await response.json();
      console.log(`✅ Notification sent to user ${userId}:`, notification.title);
      return result;
    } catch (error) {
      console.error('❌ Failed to send notification:', error.message);
      // Don't throw error to avoid disrupting main service functionality
      return null;
    }
  }

  /**
   * Ticket events are fanned out by notification-service (POST /api/notifications/ticket-event): it decides the
   * recipients (requester / assignee / earlier commenters / watchers), applies each user's preferences, writes the
   * in-app notification and sends the e-mail. Fire-and-forget: resolves null when the notification service is down.
   * The matrix is documented in notification-service/services/ticketNotificationRules.js.
   */
  async postTicketEvent(payload) {
    // Third-party integrations (Slack, PagerDuty, ...) get the same event; best effort, never blocks.
    emitIntegrationEvent({
      tenantId: payload.tenantId, event: payload.event, ticketId: payload.ticketId,
      previousStatus: payload.previousStatus, comment: payload.comment
    });
    try {
      const response = await fetch(`${NOTIFICATION_SERVICE_URL}/api/notifications/ticket-event`, {
        method: 'POST',
        headers: serviceHeaders(),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000)
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      console.error(`❌ Failed to send ticket ${payload.event} notifications:`, error.message);
      return null;
    }
  }

  // Ticket-related notifications

  /** Ticket created: requester ("we received your ticket") + assignee. `actor` defaults to the ticket creator. */
  async notifyTicketCreated(tenantId, ticketData, assigneeId, actor = null) {
    await this.postTicketEvent({
      tenantId,
      event: 'created',
      ticketId: ticketData.id,
      actorUserId: actorId(actor) || ticketData.created_by || null
    });

    // Notify managers or admins about new high-priority tickets
    if (['high', 'critical'].includes(String(ticketData.priority || '').toLowerCase())) {
      await this.notifyManagers(tenantId, {
        title: `${ticketData.priority} priority ticket created`,
        message: `New ${ticketData.priority.toLowerCase()} priority ticket: "${ticketData.title}"`,
        notificationType: 'high_priority_ticket',
        priority: 1,
        actionUrl: `/tickets/${ticketData.id}`,
        actionText: 'Review Ticket',
        sourceEntityType: 'ticket',
        sourceEntityId: ticketData.id,
        channels: ['in_app', 'email']
      });
    }
  }

  /** Ticket assigned: tells the NEW assignee (never the person who assigned it). */
  async notifyTicketAssigned({ ticket, actor = null, tenantId = null }) {
    return this.postTicketEvent({
      tenantId: tenantId || ticket.tenant_id || ticket.tenantId,
      event: 'assigned',
      ticketId: ticket.id,
      actorUserId: actorId(actor)
    });
  }

  /**
   * Ticket changed in ways that are not covered by a dedicated event (status and assignment have their own).
   * Only the assignee hears about it, and never about their own edit.
   */
  async notifyTicketUpdated(tenantId, ticketData, assigneeId, updates, actor = null) {
    const changed = Object.keys(updates || {}).filter((key) => !['status', 'assignee', 'assigned_to'].includes(key));
    if (!assigneeId || changed.length === 0 || (actorId(actor) && actorId(actor) === assigneeId)) return;

    await this.sendNotification(tenantId, assigneeId, {
      title: `Ticket Updated: ${ticketData.ticket_number || ticketData.id}`,
      message: `Ticket "${ticketData.title}" was updated. Changes: ${changed.join(', ')}`,
      notificationType: 'ticket_updated',
      priority: 3,
      actionUrl: `/tickets/${ticketData.id}`,
      actionText: 'View Changes',
      sourceEntityType: 'ticket',
      sourceEntityId: ticketData.id,
      channels: ['in_app']
    });
  }

  /** Status changed: requester (resolved / closed have their own copy) + assignee, never the actor. */
  async notifyTicketStatusChanged(tenantId, ticketData, userId, oldStatus, newStatus, actor = null) {
    return this.postTicketEvent({
      tenantId,
      event: 'status_changed',
      ticketId: ticketData.id,
      actorUserId: actorId(actor),
      previousStatus: oldStatus || null
    });
  }

  /**
   * Comment added. Public comment: requester (unless they wrote it), assignee, earlier public commenters and
   * watchers. Internal note (comment.is_internal): assignee and the other staff involved only - never the requester.
   * The author (`actor`) is never notified about their own comment.
   *
   * @param {object} args
   * @param {{id: string, tenant_id?: string}} args.ticket
   * @param {{id?: string|number, content?: string, is_internal?: boolean, author_name?: string}} args.comment
   * @param {{userId?: string, id?: string, name?: string}} [args.actor]
   */
  async notifyTicketCommented({ ticket, comment, actor = null }) {
    return this.postTicketEvent({
      tenantId: ticket.tenant_id || ticket.tenantId,
      event: 'commented',
      ticketId: ticket.id,
      commentId: comment?.id ?? null,
      actorUserId: actorId(actor) || comment?.user_id || null,
      actorEmail: (typeof actor === 'object' && actor?.email) || null,
      comment: {
        id: comment?.id ?? null,
        content: comment?.content ?? comment?.text ?? '',
        is_internal: comment?.is_internal === true || comment?.isInternal === true || comment?.visibility === 'internal',
        author_name: comment?.author_name || actor?.name || null
      }
    });
  }

  /** @deprecated use notifyTicketCommented(); kept for older callers. */
  async notifyTicketComment(tenantId, ticketData, ticketOwnerId, commentAuthor) {
    return this.notifyTicketCommented({
      ticket: { ...ticketData, tenant_id: ticketData.tenant_id || tenantId },
      comment: {},
      actor: { userId: commentAuthor }
    });
  }

  async notifySLABreach(tenantId, ticketData, userId) {
    await this.sendNotification(tenantId, userId, {
      title: `SLA Breach Alert: ${ticketData.ticket_number || ticketData.id}`,
      message: `URGENT: SLA breach detected for ticket "${ticketData.title}". Immediate attention required!`,
      notificationType: 'sla_breach',
      priority: 1,
      actionUrl: `/tickets/${ticketData.id}`,
      actionText: 'Resolve Now',
      sourceEntityType: 'ticket',
      sourceEntityId: ticketData.id,
      channels: ['in_app', 'email', 'sms']
    });
  }

  // User-related notifications
  async notifyWelcomeUser(tenantId, userId, userData) {
    await this.sendNotification(tenantId, userId, {
      title: 'Welcome to FlowTicket!',
      message: `Welcome ${userData.name}! Your account has been created successfully. Get started by exploring the dashboard.`,
      notificationType: 'welcome',
      priority: 3,
      actionUrl: '/dashboard',
      actionText: 'Go to Dashboard',
      channels: ['in_app', 'email']
    });
  }

  async notifyUserRoleChanged(tenantId, userId, newRole) {
    await this.sendNotification(tenantId, userId, {
      title: 'Role Updated',
      message: `Your role has been updated to ${newRole}. You now have access to additional features.`,
      notificationType: 'role_change',
      priority: 2,
      actionUrl: '/settings',
      actionText: 'View Permissions',
      channels: ['in_app', 'email']
    });
  }

  // System notifications
  async notifySystemMaintenance(tenantId, userIds, maintenanceData) {
    const notification = {
      title: 'Scheduled Maintenance',
      message: `System maintenance scheduled for ${maintenanceData.date}. Expected downtime: ${maintenanceData.duration}`,
      notificationType: 'system_maintenance',
      priority: 2,
      actionUrl: '/status',
      actionText: 'View Status',
      channels: ['in_app', 'email']
    };

    for (const userId of userIds) {
      await this.sendNotification(tenantId, userId, notification);
    }
  }

  // Utility methods
  async notifyManagers(tenantId, notification) {
    try {
      // Get all managers/admins for this tenant
      const managersResponse = await fetch(`${(process.env.USER_SERVICE_URL || (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://user-service:3004' : 'http://localhost:3004'))}/users/managers?tenantId=${tenantId}`);
      if (managersResponse.ok) {
        const managers = await managersResponse.json();
        for (const manager of managers.data || []) {
          await this.sendNotification(tenantId, manager.id, notification);
        }
      }
    } catch (error) {
      console.error('Failed to notify managers:', error.message);
    }
  }

  mapPriorityToNumber(priority) {
    switch (priority?.toLowerCase()) {
      case 'critical': return 1;
      case 'high': return 2;
      case 'medium': return 3;
      case 'low': return 4;
      default: return 3;
    }
  }

  // Test notification
  async sendTestNotification(tenantId, userId, type = 'test') {
    await this.sendNotification(tenantId, userId, {
      title: `Test ${type} Notification`,
      message: `This is a test ${type} notification sent at ${new Date().toLocaleString()}`,
      notificationType: type,
      priority: 2,
      channels: ['in_app']
    });
  }
}

export const notificationHelper = new NotificationHelper();
export default notificationHelper;
