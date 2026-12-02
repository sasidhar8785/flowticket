import express from 'express';
import { assertSafeUrl } from '../../../shared/ssrf-guard.js';
import { v4 as uuidv4 } from 'uuid';
import { filterChannelsByPreferences } from '../services/ticketNotificationRules.js';
import roles from '../../../shared/roles.cjs';

const { isStaff } = roles;

const router = express.Router();

const TENANT_ADMIN_ROLES = ['tenant_admin', 'admin', 'global_admin'];

/**
 * Notification preferences contain contact data (e-mail, phone, webhook URL), so they may only be
 * read/written by the owner or by an administrator of the SAME tenant. The tenant always comes from
 * the verified token (ensureTenantAccess -> req.tenantId); a tenantId in the body/query is ignored.
 * Returns { tenantId } when allowed, otherwise sends the error response and returns null.
 */
export async function authorizePreferencesAccess(req, res, targetUserId) {
    const tenantId = req.tenantId || req.user?.tenantId;
    const callerId = req.user?.userId || req.user?.id;
    if (!tenantId || !callerId) {
        res.status(401).json({ success: false, error: 'Authentication required' });
        return null;
    }
    if (typeof targetUserId !== 'string' || !/^[0-9a-f-]{36}$/i.test(targetUserId)) {
        res.status(400).json({ success: false, error: 'Invalid user id' });
        return null;
    }
    if (targetUserId === callerId) return { tenantId };

    const role = req.user.role || req.user.user_role;
    if (!TENANT_ADMIN_ROLES.includes(role)) {
        res.status(403).json({ success: false, error: 'You can only access your own notification preferences' });
        return null;
    }
    // The target must be a member of the caller's (token) tenant.
    const member = await req.db.query(
        'SELECT 1 FROM tenant_memberships WHERE user_id = $1 AND tenant_id = $2 LIMIT 1',
        [targetUserId, tenantId]
    );
    if (member.rows.length === 0) {
        res.status(404).json({ success: false, error: 'User not found' });
        return null;
    }
    return { tenantId };
}

// Notification API endpoints
// GET /api/notifications - Get user notifications
router.get('/', async (req, res) => {
    try {
        // Get tenantId and userId from authenticated user or query params
        const tenantId = req.user?.tenantId || req.query.tenantId;
        const userId = req.user?.userId || req.query.userId;
        const { type, status, limit = 50, offset = 0 } = req.query;
        
        if (!tenantId || !userId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId and userId are required (provide via auth token or query params)'
            });
        }
        
        let query = `
            SELECT 
                n.id,
                n.title,
                n.message,
                n.notification_type,
                n.priority,
                n.action_url,
                n.action_text,
                n.is_read,
                n.is_dismissed,
                n.read_at,
                n.created_at,
                n.source_entity_type,
                n.source_entity_id
            FROM in_app_notifications n
            WHERE n.tenant_id = $1 AND n.user_id = $2
        `;
        
        const params = [tenantId, userId];
        let paramIndex = 3;
        
        if (type) {
            query += ` AND n.notification_type = $${paramIndex}`;
            params.push(type);
            paramIndex++;
        }
        
        if (status === 'unread') {
            query += ` AND n.is_read = false AND n.is_dismissed = false`;
        } else if (status === 'read') {
            query += ` AND n.is_read = true`;
        }
        
        query += ` ORDER BY n.created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
        params.push(parseInt(limit), parseInt(offset));
        
        const result = await req.db.query(query, params);
        
        // Get unread count
        const unreadQuery = `
            SELECT COUNT(*) as unread_count
            FROM in_app_notifications 
            WHERE tenant_id = $1 AND user_id = $2 AND is_read = false AND is_dismissed = false
        `;
        const unreadResult = await req.db.query(unreadQuery, [tenantId, userId]);
        
        res.json({
            success: true,
            data: {
                notifications: result.rows,
                pagination: {
                    limit: parseInt(limit),
                    offset: parseInt(offset),
                    total: result.rows.length
                },
                unread_count: parseInt(unreadResult.rows[0].unread_count)
            }
        });
        
    } catch (error) {
        console.error('Error fetching notifications:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch notifications'
        });
    }
});

// POST /api/notifications - Create a new notification
router.post('/', async (req, res) => {
    // Service key (no user identity) or staff. A customer must not be able to push notifications / e-mails at other users.
    if (!req.user?.isService && !isStaff(req.user)) {
        return res.status(403).json({ success: false, error: 'You do not have permission to do that.' });
    }
    try {
        const {
            tenantId,
            userId,
            title,
            message,
            notificationType,
            priority = 3,
            actionUrl,
            actionText,
            sourceEntityType,
            sourceEntityId,
            channels: requestedChannels = ['in_app']
        } = req.body;
        let channels = Array.isArray(requestedChannels) ? requestedChannels : ['in_app'];
        
        if (!tenantId || !userId || !title || !message || !notificationType) {
            return res.status(400).json({
                success: false,
                error: 'tenantId, userId, title, message, and notificationType are required'
            });
        }
        
        const notificationId = uuidv4();

        // Honour the recipient's notification preferences (channel switches and the per-event email / in-app switches).
        // A user without saved preferences gets the defaults (everything on).
        try {
            const prefResult = await req.db.query(
                'SELECT email_enabled, sms_enabled, in_app_enabled, webhook_enabled, notification_types FROM notification_preferences WHERE user_id = $1',
                [userId]
            );
            channels = filterChannelsByPreferences(channels, prefResult.rows[0] || null, notificationType);
        } catch (prefError) {
            console.warn('Could not read notification preferences, using defaults:', prefError.message);
        }
        if (channels.length === 0) {
            return res.status(200).json({ success: true, data: { notification_id: null, queued_channels: [], skipped: 'disabled_by_preferences' } });
        }

        // Create notification queue entry
        const queueQuery = `
            INSERT INTO notification_queue (
                id, tenant_id, user_id, notification_type, channel, recipient,
                subject, message, priority, source_entity_type, source_entity_id, status
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            RETURNING id
        `;
        
        const results = [];
        
        for (const channel of channels) {
            let recipient = userId;
            
            if (channel === 'email') {
                // Get user email
                const userResult = await req.db.query(
                    `SELECT u.email FROM users u
                       JOIN tenant_memberships tm ON tm.user_id = u.id
                      WHERE u.id = $1 AND tm.tenant_id = $2`,
                    [userId, tenantId]
                );
                recipient = userResult.rows[0]?.email || userId;
            }
            
            // Ensure sourceEntityId is either a valid UUID or null
            let validSourceEntityId = sourceEntityId;
            if (sourceEntityId && typeof sourceEntityId === 'string' && sourceEntityId.trim() === '') {
                validSourceEntityId = null;
            }
            
            const queueResult = await req.db.query(queueQuery, [
                uuidv4(), tenantId, userId, notificationType, channel, recipient,
                title, message, priority, sourceEntityType, validSourceEntityId, 'pending'
            ]);
            
            results.push({ channel, id: queueResult.rows[0].id });
        }
        
        // If in-app notification, also create in_app_notifications record
        if (channels.includes('in_app')) {
            const inAppQuery = `
                INSERT INTO in_app_notifications (
                    id, tenant_id, user_id, title, message, notification_type,
                    priority, action_url, action_text, source_entity_type, source_entity_id
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                RETURNING id, created_at
            `;
            
            const inAppResult = await req.db.query(inAppQuery, [
                notificationId, tenantId, userId, title, message, notificationType,
                priority, actionUrl, actionText, sourceEntityType, sourceEntityId
            ]);
            
            // Broadcast to connected WebSocket clients
            if (global.broadcastNotification) {
                global.broadcastNotification(userId, {
                    id: notificationId,
                    title,
                    message,
                    notification_type: notificationType,
                    priority,
                    action_url: actionUrl,
                    action_text: actionText,
                    created_at: inAppResult.rows[0].created_at
                }, tenantId);
            }
        }
        
        res.status(201).json({
            success: true,
            data: {
                notification_id: notificationId,
                queued_channels: results
            }
        });
        
    } catch (error) {
        console.error('Error creating notification:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to create notification'
        });
    }
});

// PUT /api/notifications/:id/read - Mark notification as read
router.put('/:id/read', async (req, res) => {
    try {
        const { id } = req.params;
        // The caller can only act on their own notifications: identity comes from the verified token
        // (a body-supplied userId is only honoured for service-to-service calls, which have no user)
        const userId = req.user?.userId || req.user?.id || req.body?.userId;
        const tenantId = req.tenantId || req.user?.tenantId || req.body?.tenantId;
        
        if (!userId || !tenantId) {
            return res.status(400).json({
                success: false,
                error: 'userId and tenantId are required'
            });
        }
        
        const query = `
            UPDATE in_app_notifications 
            SET is_read = true, read_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND user_id = $2 AND tenant_id = $3
            RETURNING id, read_at
        `;
        
        const result = await req.db.query(query, [id, userId, tenantId]);
        
        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Notification not found'
            });
        }
        
        // Track analytics
        await req.db.query(`
            INSERT INTO notification_analytics (tenant_id, notification_id, opened_at)
            VALUES ($1, $2, CURRENT_TIMESTAMP)
            ON CONFLICT (notification_id) DO UPDATE SET opened_at = CURRENT_TIMESTAMP
        `, [tenantId, id]);
        
        res.json({
            success: true,
            data: {
                id: result.rows[0].id,
                read_at: result.rows[0].read_at
            }
        });
        
    } catch (error) {
        console.error('Error marking notification as read:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to mark notification as read'
        });
    }
});

// PUT /api/notifications/:id/dismiss - Dismiss notification
router.put('/:id/dismiss', async (req, res) => {
    try {
        const { id } = req.params;
        // The caller can only act on their own notifications: identity comes from the verified token
        // (a body-supplied userId is only honoured for service-to-service calls, which have no user)
        const userId = req.user?.userId || req.user?.id || req.body?.userId;
        const tenantId = req.tenantId || req.user?.tenantId || req.body?.tenantId;
        
        if (!userId || !tenantId) {
            return res.status(400).json({
                success: false,
                error: 'userId and tenantId are required'
            });
        }
        
        const query = `
            UPDATE in_app_notifications 
            SET is_dismissed = true, dismissed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND user_id = $2 AND tenant_id = $3
            RETURNING id, dismissed_at
        `;
        
        const result = await req.db.query(query, [id, userId, tenantId]);
        
        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Notification not found'
            });
        }
        
        res.json({
            success: true,
            data: {
                id: result.rows[0].id,
                dismissed_at: result.rows[0].dismissed_at
            }
        });
        
    } catch (error) {
        console.error('Error dismissing notification:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to dismiss notification'
        });
    }
});

// PUT /api/notifications/mark-all-read - Mark all notifications as read
router.put('/mark-all-read', async (req, res) => {
    try {
        // Identity comes from the verified token; a body supplied userId is only honoured for service calls (no user)
        const userId = req.user?.userId || req.user?.id || req.body?.userId;
        const tenantId = req.tenantId || req.user?.tenantId || req.body?.tenantId;
        
        if (!userId || !tenantId) {
            return res.status(400).json({
                success: false,
                error: 'userId and tenantId are required'
            });
        }
        
        const query = `
            UPDATE in_app_notifications 
            SET is_read = true, read_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE user_id = $1 AND tenant_id = $2 AND is_read = false
            RETURNING id
        `;
        
        const result = await req.db.query(query, [userId, tenantId]);
        
        res.json({
            success: true,
            data: {
                marked_count: result.rows.length,
                notification_ids: result.rows.map(row => row.id)
            }
        });
        
    } catch (error) {
        console.error('Error marking all notifications as read:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to mark all notifications as read'
        });
    }
});

// GET /api/notifications/preferences/:userId - Get user notification preferences
router.get('/preferences/:userId', async (req, res) => {
    try {
        const { userId } = req.params;
        const access = await authorizePreferencesAccess(req, res, userId);
        if (!access) return;
        const { tenantId } = access;

        const query = `
            SELECT * FROM user_notification_preferences
            WHERE user_id = $1 AND tenant_id = $2
        `;
        
        const result = await req.db.query(query, [userId, tenantId]);
        
        // If no preferences exist, return defaults
        if (result.rows.length === 0) {
            return res.json({
                success: true,
                data: {
                    email_enabled: true,
                    sms_enabled: false,
                    in_app_enabled: true,
                    webhook_enabled: false,
                    sla_breach_notifications: true,
                    ticket_assignment_notifications: true,
                    ticket_update_notifications: true,
                    system_notifications: true,
                    marketing_notifications: false,
                    quiet_hours_enabled: false,
                    timezone: 'UTC',
                    max_emails_per_hour: 10,
                    max_sms_per_day: 5
                }
            });
        }
        
        res.json({
            success: true,
            data: result.rows[0]
        });
        
    } catch (error) {
        console.error('Error fetching notification preferences:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch notification preferences'
        });
    }
});

// PUT /api/notifications/preferences/:userId - Update user notification preferences
router.put('/preferences/:userId', async (req, res) => {
    try {
        const { userId } = req.params;
        const access = await authorizePreferencesAccess(req, res, userId);
        if (!access) return;
        const { tenantId } = access;
        const { tenantId: _ignoredBodyTenant, ...preferences } = req.body || {};
        
        // Reject webhook destinations that point at internal/metadata addresses (SSRF) at save time.
        if (preferences.webhook_url) {
            try {
                await assertSafeUrl(preferences.webhook_url);
            } catch (urlError) {
                return res.status(400).json({
                    success: false,
                    error: `Invalid webhook_url: ${urlError.message}`
                });
            }
        }

        // Build dynamic update query
        const allowedFields = [
            'email_enabled', 'email_address', 'sms_enabled', 'sms_number',
            'in_app_enabled', 'webhook_enabled', 'webhook_url',
            'sla_breach_notifications', 'ticket_assignment_notifications',
            'ticket_update_notifications', 'system_notifications', 'marketing_notifications',
            'quiet_hours_enabled', 'quiet_hours_start', 'quiet_hours_end', 'timezone',
            'max_emails_per_hour', 'max_sms_per_day'
        ];
        
        // Only the supplied, whitelisted columns are written (upsert); other columns keep their
        // existing value / column default.
        const providedFields = Object.keys(preferences).filter((key) => allowedFields.includes(key));

        if (providedFields.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'No valid fields to update'
            });
        }

        const query = `
            INSERT INTO user_notification_preferences (tenant_id, user_id, ${providedFields.join(', ')})
            VALUES ($1, $2, ${providedFields.map((_, i) => `$${i + 3}`).join(', ')})
            ON CONFLICT (tenant_id, user_id)
            DO UPDATE SET ${providedFields.map((f) => `${f} = EXCLUDED.${f}`).join(', ')}, updated_at = CURRENT_TIMESTAMP
            RETURNING *
        `;

        const values = [tenantId, userId, ...providedFields.map((field) => preferences[field])];
        const result = await req.db.query(query, values);
        
        res.json({
            success: true,
            data: result.rows[0]
        });
        
    } catch (error) {
        console.error('Error updating notification preferences:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to update notification preferences'
        });
    }
});

// GET /api/notifications/stats - Get notification statistics
router.get('/stats', async (req, res) => {
    try {
        // Get tenantId and userId from authenticated user or query params
        const tenantId = req.user?.tenantId || req.query.tenantId;
        const userId = req.user?.userId || req.query.userId;
        const { period = '7d' } = req.query;
        
        if (!tenantId || !userId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId and userId are required (provide via auth token or query params)'
            });
        }
        
        const periodMap = {
            '1d': '1 day',
            '7d': '7 days',
            '30d': '30 days',
            '90d': '90 days'
        };
        
        const periodInterval = periodMap[period] || '7 days';
        
        const statsQuery = `
            WITH notification_stats AS (
                SELECT 
                    COUNT(*) as total_notifications,
                    COUNT(*) FILTER (WHERE is_read = true) as read_notifications,
                    COUNT(*) FILTER (WHERE is_dismissed = true) as dismissed_notifications,
                    COUNT(*) FILTER (WHERE notification_type = 'sla_breach') as sla_breach_count,
                    COUNT(*) FILTER (WHERE notification_type = 'ticket_assigned') as assignment_count,
                    COUNT(*) FILTER (WHERE priority = 1) as critical_count,
                    COUNT(*) FILTER (WHERE priority = 2) as high_count
                FROM in_app_notifications 
                WHERE tenant_id = $1 AND user_id = $2 
                AND created_at >= NOW() - INTERVAL '${periodInterval}'
            ),
            daily_counts AS (
                SELECT 
                    DATE(created_at) as date,
                    COUNT(*) as count
                FROM in_app_notifications 
                WHERE tenant_id = $1 AND user_id = $2 
                AND created_at >= NOW() - INTERVAL '${periodInterval}'
                GROUP BY DATE(created_at)
                ORDER BY date
            )
            SELECT 
                (SELECT row_to_json(notification_stats.*) FROM notification_stats) as stats,
                COALESCE(json_agg(json_build_object('date', date, 'count', count) ORDER BY date), '[]'::json) as daily_trend
            FROM daily_counts
        `;
        
        const result = await req.db.query(statsQuery, [tenantId, userId]);
        const data = result.rows[0];
        
        res.json({
            success: true,
            data: {
                period,
                stats: data.stats || {
                    total_notifications: 0,
                    read_notifications: 0,
                    dismissed_notifications: 0,
                    sla_breach_count: 0,
                    assignment_count: 0,
                    critical_count: 0,
                    high_count: 0
                },
                daily_trend: data.daily_trend || []
            }
        });
        
    } catch (error) {
        console.error('Error fetching notification stats:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch notification statistics'
        });
    }
});

export default router;
