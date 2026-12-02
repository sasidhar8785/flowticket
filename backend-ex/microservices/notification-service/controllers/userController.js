import express from 'express';
import { TICKET_EVENT_KEYS, defaultNotificationTypes, parseNotificationTypes } from '../services/ticketNotificationRules.js';

const router = express.Router();

/**
 * Get user notification preferences
 * GET /api/user/notifications/preferences
 */
router.get('/preferences', async (req, res) => {
    try {
        const { db } = req;
        const userId = req.user.user_id || req.user.id;
        const tenantId = req.user.tenant_id || req.user.tenantId;

        // Get user's notification preferences
        const preferencesQuery = `
            SELECT 
                email_enabled,
                sms_enabled,
                in_app_enabled,
                webhook_enabled,
                quiet_hours_start,
                quiet_hours_end,
                timezone,
                notification_types,
                updated_at
            FROM notification_preferences 
            WHERE user_id = $1
        `;

        const preferencesResult = await db.query(preferencesQuery, [userId]);
        
        // If no preferences exist, return defaults
        let preferences;
        if (preferencesResult.rows.length === 0) {
            preferences = {
                email_enabled: true,
                sms_enabled: false,
                in_app_enabled: true,
                webhook_enabled: false,
                quiet_hours_start: null,
                quiet_hours_end: null,
                timezone: 'UTC',
                notification_types: defaultNotificationTypes(),
                updated_at: null
            };
        } else {
            preferences = preferencesResult.rows[0];
            // Only the ticket events the notification matrix really sends are exposed; a missing key means "on".
            preferences.notification_types = mergeNotificationTypes(parseNotificationTypes(preferences.notification_types));
        }

        // Get user's recent notifications for context - using notification_queue and delivery log
        const recentQuery = `
            SELECT 
                nq.id as notification_id,
                COALESCE(nq.subject, nt.subject_template, 'Notification') as title,
                COALESCE(nq.message, nt.body_template, 'No message') as message,
                COALESCE(nq.notification_type, nt.template_name) as notification_type,
                nq.channel,
                nq.status,
                false as is_read,
                nq.created_at
            FROM notification_queue nq
            LEFT JOIN notification_templates nt ON nq.template_id = nt.id
            WHERE nq.recipient = $1 AND nq.tenant_id = $2
            ORDER BY nq.created_at DESC 
            LIMIT 10
        `;

        const recentResult = await db.query(recentQuery, [req.user.email, tenantId]);

        res.json({
            success: true,
            data: {
                preferences,
                recent_notifications: recentResult.rows,
                user_id: userId,
                tenant_id: tenantId
            }
        });

    } catch (error) {
        console.error('Get user preferences error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get notification preferences'
        });
    }
});

/**
 * Update user notification preferences
 * PUT /api/user/notifications/preferences
 */
router.put('/preferences', async (req, res) => {
    try {
        const { db } = req;
        const userId = req.user.user_id || req.user.id;
        const tenantId = req.user.tenant_id || req.user.tenantId;
        
        const {
            email_enabled,
            sms_enabled,
            in_app_enabled,
            webhook_enabled,
            quiet_hours_start,
            quiet_hours_end,
            timezone,
            notification_types
        } = req.body;

        // Validate timezone if provided
        if (timezone && !isValidTimezone(timezone)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid timezone provided'
            });
        }

        // Validate quiet hours format
        if (quiet_hours_start && !isValidTimeFormat(quiet_hours_start)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid quiet hours start time format (use HH:MM)'
            });
        }

        if (quiet_hours_end && !isValidTimeFormat(quiet_hours_end)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid quiet hours end time format (use HH:MM)'
            });
        }

        if (notification_types !== undefined && notification_types !== null
            && (typeof notification_types !== 'object' || Array.isArray(notification_types))) {
            return res.status(400).json({ success: false, error: 'notification_types must be an object' });
        }
        const cleanTypes = notification_types ? mergeNotificationTypes(notification_types) : null;

        // Upsert user preferences
        const upsertQuery = `
            INSERT INTO notification_preferences (
                user_id, tenant_id, email_enabled, sms_enabled, in_app_enabled, 
                webhook_enabled, quiet_hours_start, quiet_hours_end, timezone, 
                notification_types, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
            ON CONFLICT (user_id) 
            DO UPDATE SET 
                email_enabled = COALESCE($3, notification_preferences.email_enabled),
                sms_enabled = COALESCE($4, notification_preferences.sms_enabled),
                in_app_enabled = COALESCE($5, notification_preferences.in_app_enabled),
                webhook_enabled = COALESCE($6, notification_preferences.webhook_enabled),
                quiet_hours_start = COALESCE($7, notification_preferences.quiet_hours_start),
                quiet_hours_end = COALESCE($8, notification_preferences.quiet_hours_end),
                timezone = COALESCE($9, notification_preferences.timezone),
                notification_types = COALESCE($10, notification_preferences.notification_types),
                updated_at = NOW()
            RETURNING *
        `;

        const result = await db.query(upsertQuery, [
            userId,
            tenantId,
            email_enabled,
            sms_enabled,
            in_app_enabled,
            webhook_enabled,
            quiet_hours_start,
            quiet_hours_end,
            timezone,
            cleanTypes ? JSON.stringify(cleanTypes) : null
        ]);

        // Clear any cached preferences (best effort: the cache is optional)
        try {
            await req.redis?.del(`notification_preferences:${userId}`);
        } catch (cacheError) {
            console.warn('Could not clear preferences cache:', cacheError.message);
        }

        res.json({
            success: true,
            message: 'Notification preferences updated successfully',
            data: {
                preferences: result.rows[0]
            }
        });

    } catch (error) {
        console.error('Update user preferences error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to update notification preferences'
        });
    }
});

/**
 * Get user notification history
 * GET /api/user/notifications/history
 */
router.get('/history', async (req, res) => {
    try {
        const { db } = req;
        const userId = req.user.user_id || req.user.id;
        const { page = 1, limit = 20, status, type, channel } = req.query;

        const offset = (page - 1) * limit;

        let query = `
            SELECT 
                notification_id,
                title,
                message,
                notification_type,
                channel,
                status,
                priority,
                is_read,
                created_at,
                read_at,
                source_entity_type,
                source_entity_id
            FROM notifications 
            WHERE user_id = $1
        `;

        let queryParams = [userId];
        let paramIndex = 2;

        // Add filters
        if (status) {
            query += ` AND status = $${paramIndex}`;
            queryParams.push(status);
            paramIndex++;
        }

        if (type) {
            query += ` AND notification_type = $${paramIndex}`;
            queryParams.push(type);
            paramIndex++;
        }

        if (channel) {
            query += ` AND channel = $${paramIndex}`;
            queryParams.push(channel);
            paramIndex++;
        }

        query += ` ORDER BY created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
        queryParams.push(limit, offset);

        const result = await db.query(query, queryParams);

        // Get total count
        let countQuery = 'SELECT COUNT(*) FROM notifications WHERE user_id = $1';
        let countParams = [userId];
        let countParamIndex = 2;

        if (status) {
            countQuery += ` AND status = $${countParamIndex}`;
            countParams.push(status);
            countParamIndex++;
        }

        if (type) {
            countQuery += ` AND notification_type = $${countParamIndex}`;
            countParams.push(type);
            countParamIndex++;
        }

        if (channel) {
            countQuery += ` AND channel = $${countParamIndex}`;
            countParams.push(channel);
            countParamIndex++;
        }

        const countResult = await db.query(countQuery, countParams);
        const total = parseInt(countResult.rows[0].count);

        res.json({
            success: true,
            data: {
                notifications: result.rows,
                pagination: {
                    page: parseInt(page),
                    limit: parseInt(limit),
                    total,
                    pages: Math.ceil(total / limit)
                }
            }
        });

    } catch (error) {
        console.error('Get user history error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get notification history'
        });
    }
});

/**
 * Mark notification as read
 * PUT /api/user/notifications/:notificationId/read
 */
router.put('/:notificationId/read', async (req, res) => {
    try {
        const { db } = req;
        const userId = req.user.user_id || req.user.id;
        const { notificationId } = req.params;

        const updateQuery = `
            UPDATE notifications 
            SET is_read = true, read_at = NOW() 
            WHERE notification_id = $1 AND user_id = $2
            RETURNING notification_id, is_read, read_at
        `;

        const result = await db.query(updateQuery, [notificationId, userId]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Notification not found or access denied'
            });
        }

        // Clear cache (best effort)
        try {
            await req.redis?.del(`user_notifications:${userId}`);
        } catch (cacheError) {
            console.warn('Could not clear notifications cache:', cacheError.message);
        }

        res.json({
            success: true,
            message: 'Notification marked as read',
            data: result.rows[0]
        });

    } catch (error) {
        console.error('Mark notification read error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to mark notification as read'
        });
    }
});

// Helper functions

/** Keeps exactly the supported ticket events, each as { email, in_app } booleans (default on). */
function mergeNotificationTypes(input) {
    const defaults = defaultNotificationTypes();
    const out = {};
    for (const key of TICKET_EVENT_KEYS) {
        const given = input?.[key] && typeof input[key] === 'object' ? input[key] : {};
        out[key] = {
            email: typeof given.email === 'boolean' ? given.email : defaults[key].email,
            in_app: typeof given.in_app === 'boolean' ? given.in_app : defaults[key].in_app
        };
    }
    return out;
}

function isValidTimezone(timezone) {
    try {
        Intl.DateTimeFormat(undefined, { timeZone: timezone });
        return true;
    } catch {
        return false;
    }
}

function isValidTimeFormat(time) {
    return /^([01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(time);
}

export default router;
