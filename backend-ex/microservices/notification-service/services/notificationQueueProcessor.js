/**
 * Notification Queue Processor
 * Processes pending email notifications from the notification_queue table
 * and sends them using the EmailNotificationService
 */

import { TICKET_EVENTS, buildTicketEmail } from './ticketNotificationRules.js';

const TICKET_EVENT_BY_TYPE = {
    ticket_created: TICKET_EVENTS.CREATED,
    ticket_assigned: TICKET_EVENTS.ASSIGNED,
    ticket_status_change: TICKET_EVENTS.STATUS_CHANGED,
    ticket_status_changed: TICKET_EVENTS.STATUS_CHANGED,
    ticket_comment: TICKET_EVENTS.COMMENTED,
    comment_added: TICKET_EVENTS.COMMENTED
};

class NotificationQueueProcessor {
    constructor(emailNotificationService, database) {
        this.emailService = emailNotificationService;
        this.db = database;
        this.isProcessing = false;
        this.processingInterval = null;
        
        // Processing configuration
        this.batchSize = 10; // Process 10 notifications at a time
        this.processingIntervalMs = 5000; // Check every 5 seconds
        this.maxRetries = 3;
        
        console.log('📧 Notification Queue Processor initialized');
    }

    /**
     * Start the queue processor
     */
    start() {
        if (this.processingInterval) {
            console.log('⚠️ Queue processor already running');
            return;
        }

        console.log('🚀 Starting notification queue processor...');
        this.processingInterval = setInterval(() => {
            this.processEmailQueue().catch(error => {
                console.error('❌ Error in queue processor:', error);
            });
        }, this.processingIntervalMs);

        // Process once immediately
        this.processEmailQueue().catch(error => {
            console.error('❌ Error in initial queue processing:', error);
        });
    }

    /**
     * Stop the queue processor
     */
    stop() {
        if (this.processingInterval) {
            clearInterval(this.processingInterval);
            this.processingInterval = null;
            console.log('🛑 Notification queue processor stopped');
        }
    }

    /**
     * Process pending email notifications
     */
    async processEmailQueue() {
        if (this.isProcessing) {
            console.log('⏭️ Skipping queue processing - already in progress');
            return;
        }

        this.isProcessing = true;

        try {
            // Get pending email notifications
            const pendingQuery = `
                SELECT id, tenant_id, user_id, notification_type, recipient, subject, message,
                       priority, source_entity_type, source_entity_id, retry_count, created_at
                FROM notification_queue 
                WHERE channel = 'email' 
                  AND status = 'pending' 
                  AND retry_count < $1
                ORDER BY priority DESC, created_at ASC
                LIMIT $2
            `;

            const result = await this.db.query(pendingQuery, [this.maxRetries, this.batchSize]);
            
            if (result.rows.length === 0) {
                this.isProcessing = false;
                return;
            }

            console.log(`📧 Processing ${result.rows.length} email notifications...`);

            // Process each notification
            for (const notification of result.rows) {
                await this.processEmailNotification(notification);
            }

        } catch (error) {
            console.error('❌ Error processing email queue:', error);
        } finally {
            this.isProcessing = false;
        }
    }

    /**
     * Process a single email notification
     */
    async processEmailNotification(notification) {
        const {
            id,
            tenant_id,
            user_id,
            notification_type,
            recipient,
            subject,
            message,
            source_entity_type,
            source_entity_id
        } = notification;

        try {
            let emailResult;

            // Check if this is a structured ticket notification that should use our templates
            if (source_entity_type === 'ticket' && notification_type.startsWith('ticket_')) {
                emailResult = await this.sendTicketNotificationEmail(
                    notification_type,
                    recipient,
                    source_entity_id,
                    tenant_id,
                    message
                );
            } else {
                // Generic notification: send the queued subject / message as-is (never a "test email")
                emailResult = await this.emailService.emailService.sendEmail({
                    tenantId: tenant_id,
                    to: recipient,
                    subject: subject || 'Notification',
                    text: message
                });
            }

            if (emailResult && emailResult.success) {
                // Mark as delivered
                await this.markNotificationDelivered(id, emailResult);
                console.log(`✅ Email notification sent to ${recipient} (${notification_type})`);
            } else {
                // Handle failure
                await this.handleNotificationFailure(id, notification, emailResult?.error || 'Unknown error');
            }

        } catch (error) {
            console.error(`❌ Failed to process email notification ${id}:`, error);
            await this.handleNotificationFailure(id, notification, error.message);
        }
    }

    /**
     * Send ticket-specific email notifications using our templates
     */
    async sendTicketNotificationEmail(notificationType, recipientEmail, ticketId, tenantId, queuedMessage = '') {
        try {
            // Get ticket data from database
            const ticketQuery = `
                SELECT t.*, 
                       creator.name as created_by_name, creator.email as created_by_email,
                       assignee.name as assignee_name, assignee.email as assignee_email
                FROM tickets t
                LEFT JOIN users creator ON t.created_by = creator.id
                LEFT JOIN users assignee ON t.assigned_to = assignee.id
                WHERE t.id = $1 AND t.tenant_id = $2
            `;

            const ticketResult = await this.db.query(ticketQuery, [ticketId, tenantId]);
            
            if (ticketResult.rows.length === 0) {
                throw new Error(`Ticket ${ticketId} not found`);
            }

            const ticketData = ticketResult.rows[0];

            // Map the stored notification type to a ticket event. Both spellings of the status type are accepted
            // ("ticket_status_change" was emitted by older versions of notificationHelper).
            const event = TICKET_EVENT_BY_TYPE[notificationType];
            const assigneeName = ticketData.assignee_name || '';
            if (!event) {
                // Unknown ticket_* type: deliver what was queued instead of a canned test message.
                return await this.emailService.emailService.sendEmail({
                    tenantId,
                    to: recipientEmail,
                    subject: `[#${ticketData.id}] ${ticketData.title}`,
                    text: queuedMessage || `There is an update on ticket ${ticketData.id}: ${ticketData.title}`
                });
            }

            const status = ticketData.status;
            const mail = buildTicketEmail({
                event,
                recipient: {
                    userId: 'recipient',
                    email: recipientEmail,
                    name: recipientEmail === ticketData.assignee_email ? assigneeName : (ticketData.created_by_name || ''),
                    audience: recipientEmail === ticketData.assignee_email ? 'assignee' : 'requester',
                    variant: event === TICKET_EVENTS.STATUS_CHANGED ? (status === 'resolved' ? 'resolved' : status === 'closed' ? 'closed' : 'changed')
                        : event === TICKET_EVENTS.ASSIGNED ? 'assigned' : event === TICKET_EVENTS.CREATED ? 'new_ticket' : 'public'
                },
                ticket: { ...ticketData, assignee_name: assigneeName },
                comment: event === TICKET_EVENTS.COMMENTED ? { content: queuedMessage || '', is_internal: false } : null,
                newStatus: event === TICKET_EVENTS.STATUS_CHANGED ? status : null,
                tenant: {},
                baseUrl: String(process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, ''),
                requesterName: ticketData.created_by_name || ''
            });
            return await this.emailService.emailService.sendEmail({ tenantId, to: recipientEmail, subject: mail.subject, text: mail.text, html: mail.html });

        } catch (error) {
            console.error(`❌ Error sending ticket notification email:`, error);
            return { success: false, error: error.message };
        }
    }

    /**
     * Mark notification as successfully delivered
     */
    async markNotificationDelivered(notificationId, emailResult) {
        try {
            const updateQuery = `
                UPDATE notification_queue 
                SET status = 'delivered', 
                    delivered_at = NOW(),
                    response_data = $2
                WHERE id = $1
            `;

            await this.db.query(updateQuery, [
                notificationId, 
                JSON.stringify(emailResult)
            ]);

            // Also log to delivery log
            const logQuery = `
                INSERT INTO notification_delivery_log (
                    id, notification_queue_id, status, delivered_at, response_data
                ) VALUES (gen_random_uuid(), $1, 'delivered', NOW(), $2)
            `;

            await this.db.query(logQuery, [
                notificationId,
                JSON.stringify(emailResult)
            ]);

        } catch (error) {
            console.error('❌ Error marking notification as delivered:', error);
        }
    }

    /**
     * Handle notification delivery failure
     */
    async handleNotificationFailure(notificationId, notification, errorMessage) {
        try {
            const retryCount = (notification.retry_count || 0) + 1;
            
            if (retryCount >= this.maxRetries) {
                // Mark as failed after max retries
                const updateQuery = `
                    UPDATE notification_queue 
                    SET status = 'failed', 
                        retry_count = $2,
                        error_message = $3,
                        failed_at = NOW()
                    WHERE id = $1
                `;

                await this.db.query(updateQuery, [
                    notificationId, 
                    retryCount, 
                    errorMessage
                ]);

                console.log(`❌ Email notification ${notificationId} failed permanently after ${retryCount} attempts`);
            } else {
                // Increment retry count for next attempt
                const updateQuery = `
                    UPDATE notification_queue 
                    SET retry_count = $2,
                        error_message = $3,
                        updated_at = NOW()
                    WHERE id = $1
                `;

                await this.db.query(updateQuery, [
                    notificationId, 
                    retryCount, 
                    errorMessage
                ]);

                console.log(`⚠️ Email notification ${notificationId} failed (attempt ${retryCount}/${this.maxRetries}), will retry`);
            }

        } catch (error) {
            console.error('❌ Error handling notification failure:', error);
        }
    }

    /**
     * Get queue statistics
     */
    async getQueueStats() {
        try {
            const statsQuery = `
                SELECT 
                    status,
                    channel,
                    COUNT(*) as count
                FROM notification_queue 
                WHERE channel = 'email'
                GROUP BY status, channel
                ORDER BY status
            `;

            const result = await this.db.query(statsQuery);
            return result.rows;

        } catch (error) {
            console.error('❌ Error getting queue stats:', error);
            return [];
        }
    }
}

export default NotificationQueueProcessor;
