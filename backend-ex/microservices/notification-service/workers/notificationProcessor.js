import cron from 'node-cron';
import templateEngine from '../services/templateEngine.js';
import EmailService from '../services/emailService.js';
import SMSService from '../services/smsService.js';
import InAppService from '../services/inAppService.js';
import WebhookService from '../services/webhookService.js';
import { buildTicketThreading } from '../services/emailThreading.js';

function safeJson(text) {
    try { return JSON.parse(text); } catch { return null; }
}

class NotificationProcessor {
    constructor() {
        this.isRunning = false;
        this.db = null;
        this.redis = null;
        this.processingJob = null;
        this.retryJob = null;
        this.cleanupJob = null;
        this.emailService = new EmailService();
        this.smsService = new SMSService();
        this.inAppService = new InAppService();
        this.webhookService = new WebhookService();
    }
    
    /**
     * Start the notification processor
     * @param {object} db - Database connection
     * @param {object} redis - Redis connection
     */
    start(db, redis) {
        this.db = db;
        this.redis = redis;
        this.isRunning = true;

        // The delivery services need the same connections; without this the in-app service had no database and every
        // in-app notification sent through this worker failed with "Cannot read properties of null (reading 'query')".
        for (const service of [this.emailService, this.smsService, this.inAppService, this.webhookService]) {
            if (typeof service?.initialize === 'function') service.initialize(db, redis);
        }
        
        console.log('🚀 Starting Notification Processor...');
        
        // Process pending notifications every 30 seconds
        this.processingJob = cron.schedule('*/30 * * * * *', () => {
            if (this.isRunning) {
                this.processPendingNotifications();
            }
        });
        
        // Retry failed notifications every 5 minutes
        this.retryJob = cron.schedule('*/5 * * * *', () => {
            if (this.isRunning) {
                this.retryFailedNotifications();
            }
        });
        
        // Cleanup old notifications daily at 2 AM
        this.cleanupJob = cron.schedule('0 2 * * *', () => {
            if (this.isRunning) {
                this.cleanupOldNotifications();
            }
        });
        
        console.log('✅ Notification Processor started');
        
        // Process any existing pending notifications immediately
        setTimeout(() => this.processPendingNotifications(), 5000);
    }
    
    /**
     * Stop the notification processor
     */
    stop() {
        console.log('🛑 Stopping Notification Processor...');
        
        this.isRunning = false;
        
        if (this.processingJob) {
            this.processingJob.stop();
        }
        
        if (this.retryJob) {
            this.retryJob.stop();
        }
        
        if (this.cleanupJob) {
            this.cleanupJob.stop();
        }
        
        console.log('✅ Notification Processor stopped');
    }
    
    /**
     * Process pending notifications
     */
    async processPendingNotifications() {
        try {
            const lockKey = 'notification:processing:lock';
            const lock = await this.redis.set(lockKey, 'locked', 'EX', 30, 'NX');
            
            if (!lock) {
                // Another instance is already processing
                return;
            }
            
            console.log('🔄 Processing pending notifications...');

            // Recovery: a row left in "processing" (the service stopped mid-send, or a status update failed) would never be
            // picked up again. Give it back to the queue after 10 minutes; it is retried like any other pending row.
            try {
                const stuck = await this.db.query(
                    `UPDATE notification_queue
                        SET status = 'pending', updated_at = CURRENT_TIMESTAMP
                      WHERE status = 'processing' AND updated_at < NOW() - INTERVAL '10 minutes'`
                );
                if (stuck.rowCount > 0) console.log(`♻️ Returned ${stuck.rowCount} stuck notifications to the queue`);
            } catch (recoveryError) {
                console.error('Could not recover stuck notifications:', recoveryError.message);
            }
            
            // Get pending notifications ordered by priority and schedule time
            const query = `
                SELECT 
                    nq.*,
                    nt.subject_template,
                    nt.body_template,
                    nt.html_template,
                    unp.email_enabled,
                    unp.sms_enabled,
                    unp.in_app_enabled,
                    unp.webhook_enabled,
                    unp.email_address,
                    unp.sms_number,
                    unp.webhook_url,
                    unp.quiet_hours_enabled,
                    unp.quiet_hours_start,
                    unp.quiet_hours_end,
                    unp.timezone
                FROM notification_queue nq
                LEFT JOIN notification_templates nt ON nq.template_id = nt.id
                LEFT JOIN user_notification_preferences unp ON nq.user_id = unp.user_id AND nq.tenant_id = unp.tenant_id
                WHERE nq.status = 'pending' 
                AND nq.scheduled_at <= CURRENT_TIMESTAMP
                ORDER BY nq.priority ASC, nq.scheduled_at ASC
                LIMIT 100
            `;
            
            const result = await this.db.query(query);
            const notifications = result.rows;
            
            console.log(`📨 Found ${notifications.length} pending notifications`);
            
            // Process each notification
            for (const notification of notifications) {
                await this.processNotification(notification);
            }
            
            // Release lock
            await this.redis.del(lockKey);
            
        } catch (error) {
            console.error('Error processing pending notifications:', error);
            
            // Ensure lock is released
            try {
                await this.redis.del('notification:processing:lock');
            } catch (lockError) {
                console.error('Error releasing processing lock:', lockError);
            }
        }
    }
    
    /**
     * Process a single notification
     * @param {object} notification - The notification to process
     */
    async processNotification(notification) {
        try {
            console.log(`📤 Processing notification ${notification.id} - ${notification.channel}`);
            
            // Update status to processing
            await this.updateNotificationStatus(notification.id, 'processing');
            
            // Check user preferences and quiet hours
            if (!this.shouldSendNotification(notification)) {
                await this.updateNotificationStatus(notification.id, 'cancelled', 'Cancelled due to user preferences or quiet hours');
                return;
            }
            
            // Render templates if needed
            let renderedContent = {};
            
            if (notification.template_id && notification.template_data) {
                const templateData = typeof notification.template_data === 'string' 
                    ? JSON.parse(notification.template_data) 
                    : notification.template_data;
                
                if (notification.subject_template) {
                    renderedContent.subject = templateEngine.renderForChannel(
                        notification.subject_template, 
                        templateData, 
                        notification.channel
                    );
                }
                
                if (notification.body_template) {
                    renderedContent.message = templateEngine.renderForChannel(
                        notification.body_template, 
                        templateData, 
                        notification.channel
                    );
                }
                
                if (notification.html_template && notification.channel === 'email') {
                    renderedContent.html = templateEngine.renderForChannel(
                        notification.html_template, 
                        templateData, 
                        notification.channel
                    );
                }
            }
            
            // Use rendered content or fallback to original
            const finalContent = {
                subject: renderedContent.subject || notification.subject,
                message: renderedContent.message || notification.message,
                html: renderedContent.html || notification.html_message
            };
            
            // Send notification via appropriate service
            let deliveryResult;
            
            switch (notification.channel) {
                case 'email': {
                    // Ticket mail: [#TICK-n] subject tag, Reply-To = the tenant's inbound address, thread headers.
                    // A threading problem must never block the notification itself.
                    let threading = null;
                    if (notification.source_entity_type === 'ticket' && notification.source_entity_id) {
                        try {
                            threading = await buildTicketThreading({
                                db: this.db,
                                tenantId: notification.tenant_id,
                                ticketId: notification.source_entity_id,
                                subject: finalContent.subject
                            });
                        } catch (threadingError) {
                            console.error(`Email threading skipped for notification ${notification.id}: ${threadingError.message}`);
                        }
                    }
                    const queuedMeta = (typeof notification.template_data === 'string' ? safeJson(notification.template_data) : notification.template_data) || {};
                    // noReplyTo: internal notes must never invite an e-mail reply (it would become a public comment).
                    const explicitReplyTo = queuedMeta.replyTo || undefined;
                    if (queuedMeta.noReplyTo && threading) threading.replyTo = undefined;
                    deliveryResult = await this.emailService.sendEmail({
                        tenantId: notification.tenant_id,
                        to: notification.email_address || notification.recipient,
                        subject: threading?.subject ?? finalContent.subject,
                        text: finalContent.message,
                        html: finalContent.html,
                        replyTo: explicitReplyTo || threading?.replyTo,
                        headers: threading?.headers,
                        messageId: threading?.messageId,
                        notification_id: notification.id
                    });
                    break;
                }
                    
                case 'sms':
                    deliveryResult = await this.smsService.sendSMS({
                        to: notification.sms_number || notification.recipient,
                        message: finalContent.message,
                        notification_id: notification.id
                    });
                    break;
                    
                case 'in_app':
                    deliveryResult = await this.inAppService.sendInAppNotification({
                        user_id: notification.user_id,
                        tenant_id: notification.tenant_id,
                        title: finalContent.subject,
                        message: finalContent.message,
                        notification_type: notification.notification_type,
                        priority: notification.priority,
                        source_entity_type: notification.source_entity_type,
                        source_entity_id: notification.source_entity_id,
                        notification_id: notification.id
                    });
                    break;
                    
                case 'webhook':
                    deliveryResult = await this.webhookService.sendNotificationWebhook({
                        url: notification.webhook_url || notification.recipient,
                        title: finalContent.subject,
                        message: finalContent.message,
                        priority: notification.priority,
                        genericPayload: {
                            notification_id: notification.id,
                            type: notification.notification_type,
                            subject: finalContent.subject,
                            message: finalContent.message,
                            priority: notification.priority,
                            tenant_id: notification.tenant_id,
                            user_id: notification.user_id,
                            source_entity_type: notification.source_entity_type,
                            source_entity_id: notification.source_entity_id,
                            timestamp: new Date().toISOString()
                        },
                        notification_id: notification.id
                    });
                    break;
                    
                default:
                    throw new Error(`Unsupported notification channel: ${notification.channel}`);
            }
            
            // Log delivery attempt
            await this.logDeliveryAttempt(notification.id, 1, deliveryResult);
            
            // Update notification status based on result
            if (deliveryResult.success) {
                await this.updateNotificationStatus(
                    notification.id, 
                    'sent', 
                    null, 
                    deliveryResult.provider_message_id,
                    deliveryResult.delivery_time_ms
                );
                
                console.log(`✅ Notification ${notification.id} sent successfully via ${notification.channel}`);
            } else {
                await this.handleDeliveryFailure(notification, deliveryResult);
            }
            
        } catch (error) {
            console.error(`❌ Error processing notification ${notification.id}:`, error);
            await this.handleDeliveryFailure(notification, { 
                success: false, 
                error: error.message 
            });
        }
    }
    
    /**
     * Check if notification should be sent based on user preferences
     * @param {object} notification - The notification to check
     * @returns {boolean} - Whether the notification should be sent
     */
    shouldSendNotification(notification) {
        // Channel preferences. A user without a preferences row (NULL columns from the LEFT JOIN) gets the defaults:
        // e-mail and in-app on, sms and webhook off. Only an explicit false switches a default-on channel off.
        switch (notification.channel) {
            case 'email':
                if (notification.email_enabled === false) return false;
                break;
            case 'sms':
                if (notification.sms_enabled !== true) return false;
                break;
            case 'in_app':
                if (notification.in_app_enabled === false) return false;
                break;
            case 'webhook':
                if (notification.webhook_enabled !== true) return false;
                break;
        }

        // Notification type preferences (default on; only an explicit false opts out)
        switch (notification.notification_type) {
            case 'sla_breach':
                if (notification.sla_breach_notifications === false) return false;
                break;
            case 'ticket_assigned':
                if (notification.ticket_assignment_notifications === false) return false;
                break;
            case 'ticket_updated':
                if (notification.ticket_update_notifications === false) return false;
                break;
            case 'system':
                if (notification.system_notifications === false) return false;
                break;
        }

        // Check quiet hours
        if (notification.quiet_hours_enabled && notification.channel !== 'in_app') {
            const now = new Date();
            const userTimezone = notification.timezone || 'UTC';
            
            // Convert current time to user's timezone
            const userTime = new Date(now.toLocaleString('en-US', { timeZone: userTimezone }));
            const currentHour = userTime.getHours();
            const currentMinute = userTime.getMinutes();
            const currentTime = currentHour * 60 + currentMinute;
            
            if (notification.quiet_hours_start && notification.quiet_hours_end) {
                const startTime = this.parseTime(notification.quiet_hours_start);
                const endTime = this.parseTime(notification.quiet_hours_end);
                
                // Handle quiet hours that span midnight
                if (startTime > endTime) {
                    if (currentTime >= startTime || currentTime <= endTime) {
                        return false;
                    }
                } else {
                    if (currentTime >= startTime && currentTime <= endTime) {
                        return false;
                    }
                }
            }
        }
        
        return true;
    }
    
    /**
     * Parse time string to minutes since midnight
     * @param {string} timeString - Time in HH:mm:ss format
     * @returns {number} - Minutes since midnight
     */
    parseTime(timeString) {
        const [hours, minutes] = timeString.split(':').map(Number);
        return hours * 60 + minutes;
    }
    
    /**
     * Handle delivery failure
     * @param {object} notification - The failed notification
     * @param {object} result - The delivery result
     */
    async handleDeliveryFailure(notification, result) {
        const retryCount = notification.retry_count + 1;
        
        if (retryCount <= notification.max_retries) {
            // Calculate next retry time with exponential backoff
            const baseDelay = 60; // 1 minute base delay
            const exponentialDelay = Math.pow(2, retryCount - 1) * baseDelay;
            const jitter = Math.random() * 30; // Add jitter to prevent thundering herd
            const totalDelay = exponentialDelay + jitter;
            
            const nextRetryAt = new Date(Date.now() + totalDelay * 1000);
            
            await this.updateNotificationStatus(
                notification.id,
                'failed',
                result.error || 'Delivery failed',
                null,
                result.delivery_time_ms,
                retryCount,
                nextRetryAt
            );
            
            console.log(`⚠️ Notification ${notification.id} failed, will retry in ${Math.round(totalDelay)} seconds (attempt ${retryCount}/${notification.max_retries})`);
        } else {
            await this.updateNotificationStatus(
                notification.id,
                'failed',
                `Max retries exceeded: ${result.error || 'Delivery failed'}`,
                null,
                result.delivery_time_ms,
                retryCount
            );
            
            console.log(`❌ Notification ${notification.id} permanently failed after ${notification.max_retries} attempts`);
        }
        
        // Log the failed attempt
        await this.logDeliveryAttempt(notification.id, retryCount, result);
    }
    
    /**
     * Update notification status
     */
    async updateNotificationStatus(id, status, errorMessage = null, providerMessageId = null, deliveryTime = null, retryCount = null, nextRetryAt = null) {
        try {
            let query = `
                UPDATE notification_queue 
                SET status = $1, updated_at = CURRENT_TIMESTAMP
            `;
            const params = [status];
            let paramIndex = 2;
            
            if (status === 'sent') {
                query += `, sent_at = CURRENT_TIMESTAMP`;
            }
            
            if (status === 'failed') {
                query += `, failed_at = CURRENT_TIMESTAMP`;
            }
            
            if (errorMessage !== null) {
                query += `, error_message = $${paramIndex}`;
                params.push(errorMessage);
                paramIndex++;
            }
            
            if (providerMessageId !== null) {
                query += `, provider_message_id = $${paramIndex}`;
                params.push(providerMessageId);
                paramIndex++;
            }
            
            if (deliveryTime !== null) {
                query += `, delivery_time_ms = $${paramIndex}`;
                params.push(deliveryTime);
                paramIndex++;
            }
            
            if (retryCount !== null) {
                query += `, retry_count = $${paramIndex}`;
                params.push(retryCount);
                paramIndex++;
            }
            
            if (nextRetryAt !== null) {
                query += `, next_retry_at = $${paramIndex}`;
                params.push(nextRetryAt);
                paramIndex++;
            }
            
            query += ` WHERE id = $${paramIndex}`;
            params.push(id);
            
            await this.db.query(query, params);
            
        } catch (error) {
            console.error(`Error updating notification status:`, error);
        }
    }
    
    /**
     * Log delivery attempt
     */
    async logDeliveryAttempt(notificationId, attemptNumber, result) {
        try {
            const query = `
                INSERT INTO notification_delivery_log (
                    notification_id, attempt_number, status, provider, 
                    provider_message_id, response_code, response_data, 
                    error_details, delivery_time_ms
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            `;
            
            await this.db.query(query, [
                notificationId,
                attemptNumber,
                result.success ? 'success' : 'failed',
                result.provider || 'unknown',
                result.provider_message_id || null,
                result.response_code || null,
                result.response_data ? JSON.stringify(result.response_data) : null,
                result.error || null,
                result.delivery_time_ms || null
            ]);
            
        } catch (error) {
            console.error('Error logging delivery attempt:', error);
        }
    }
    
    /**
     * Retry failed notifications
     */
    async retryFailedNotifications() {
        try {
            console.log('🔄 Checking for notifications to retry...');
            
            const query = `
                UPDATE notification_queue 
                SET status = 'pending', processing_started_at = NULL
                WHERE status = 'failed' 
                AND retry_count < max_retries 
                AND next_retry_at <= CURRENT_TIMESTAMP
                RETURNING id, retry_count
            `;
            
            const result = await this.db.query(query);
            
            if (result.rows.length > 0) {
                console.log(`🔄 Marked ${result.rows.length} notifications for retry`);
            }
            
        } catch (error) {
            console.error('Error retrying failed notifications:', error);
        }
    }
    
    /**
     * Cleanup old notifications
     */
    async cleanupOldNotifications() {
        try {
            console.log('🧹 Cleaning up old notifications...');
            
            // Delete old successful notifications (older than 30 days)
            const successCleanup = await this.db.query(`
                DELETE FROM notification_queue 
                WHERE status = 'sent' 
                AND sent_at < NOW() - INTERVAL '30 days'
            `);
            
            // Delete old failed notifications (older than 7 days)
            const failedCleanup = await this.db.query(`
                DELETE FROM notification_queue 
                WHERE status = 'failed' 
                AND (failed_at < NOW() - INTERVAL '7 days' OR retry_count >= max_retries)
            `);
            
            // Delete old delivery logs (older than 90 days)
            const logsCleanup = await this.db.query(`
                DELETE FROM notification_delivery_log 
                WHERE attempted_at < NOW() - INTERVAL '90 days'
            `);
            
            // Delete old in-app notifications (older than 30 days and read)
            const inAppCleanup = await this.db.query(`
                DELETE FROM in_app_notifications 
                WHERE is_read = true 
                AND read_at < NOW() - INTERVAL '30 days'
            `);
            
            console.log(`🧹 Cleanup complete:
                - Removed ${successCleanup.rowCount} old successful notifications
                - Removed ${failedCleanup.rowCount} old failed notifications  
                - Removed ${logsCleanup.rowCount} old delivery logs
                - Removed ${inAppCleanup.rowCount} old in-app notifications`);
            
        } catch (error) {
            console.error('Error during cleanup:', error);
        }
    }
}

const notificationProcessor = new NotificationProcessor();
export default notificationProcessor;
