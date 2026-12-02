import express from 'express';

const router = express.Router();

/**
 * Admin Dashboard - Get notification system overview
 * GET /api/admin/notifications/dashboard
 */
router.get('/dashboard', async (req, res) => {
    try {
        const { db, redis } = req;
        const userRole = req.user.role || req.user.user_role;
        const tenantId = req.tenantId;

        // Build WHERE clause based on role
        let whereClause = '';
        let queryParams = [];
        
        if (userRole !== 'global_admin' && tenantId) {
            whereClause = 'WHERE tenant_id = $1';
            queryParams = [tenantId];
        }

        // Get notification statistics
        const statsQuery = `
            SELECT 
                COUNT(*) as total_notifications,
                COUNT(CASE WHEN status = 'sent' THEN 1 END) as sent_count,
                COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_count,
                COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_count,
                0 as read_count,
                COUNT(CASE WHEN created_at >= NOW() - INTERVAL '24 hours' THEN 1 END) as last_24h_count,
                COUNT(CASE WHEN created_at >= NOW() - INTERVAL '7 days' THEN 1 END) as last_7d_count
            FROM notification_queue ${whereClause}
        `;

        const statsResult = await db.query(statsQuery, queryParams);
        const stats = statsResult.rows[0];

        // Get notification types breakdown
        const typesQuery = `
            SELECT 
                COALESCE(nq.notification_type, nt.template_name) as notification_type,
                COUNT(*) as count,
                COUNT(CASE WHEN nq.status = 'sent' THEN 1 END) as sent_count
            FROM notification_queue nq
            LEFT JOIN notification_templates nt ON nq.template_id = nt.id
            ${whereClause ? whereClause.replace('WHERE', 'WHERE nq.') : ''}
            GROUP BY COALESCE(nq.notification_type, nt.template_name)
            ORDER BY count DESC
        `;

        const typesResult = await db.query(typesQuery, queryParams);

        // Get channel performance
        const channelsQuery = `
            SELECT 
                nq.channel,
                COUNT(*) as count,
                COUNT(CASE WHEN nq.status = 'sent' THEN 1 END) as sent_count,
                COUNT(CASE WHEN nq.status = 'failed' THEN 1 END) as failed_count
            FROM notification_queue nq
            LEFT JOIN notification_templates nt ON nq.template_id = nt.id
            ${whereClause ? whereClause.replace('WHERE', 'WHERE nq.') : ''}
            GROUP BY nq.channel
            ORDER BY count DESC
        `;

        const channelsResult = await db.query(channelsQuery, queryParams);

        // Get recent activity (last 24 hours by hour)
        const activityQuery = `
            SELECT 
                DATE_TRUNC('hour', created_at) as hour,
                COUNT(*) as count
            FROM notification_queue 
            WHERE created_at >= NOW() - INTERVAL '24 hours' ${whereClause ? 'AND ' + whereClause.replace('WHERE ', '') : ''}
            GROUP BY hour
            ORDER BY hour DESC
        `;

        const activityResult = await db.query(activityQuery, queryParams);

        // Get active notification rules count
        const rulesQuery = `
            SELECT COUNT(*) as active_rules 
            FROM notification_rules 
            WHERE is_active = true ${whereClause ? 'AND ' + whereClause.replace('WHERE ', '') : ''}
        `;

        const rulesResult = await db.query(rulesQuery, queryParams);

        res.json({
            success: true,
            data: {
                overview: {
                    total_notifications: parseInt(stats.total_notifications),
                    sent_count: parseInt(stats.sent_count),
                    pending_count: parseInt(stats.pending_count),
                    failed_count: parseInt(stats.failed_count),
                    read_count: parseInt(stats.read_count),
                    last_24h_count: parseInt(stats.last_24h_count),
                    last_7d_count: parseInt(stats.last_7d_count),
                    success_rate: stats.total_notifications > 0 ? 
                        ((parseInt(stats.sent_count) / parseInt(stats.total_notifications)) * 100).toFixed(2) : 0,
                    read_rate: stats.total_notifications > 0 ? 
                        ((parseInt(stats.read_count) / parseInt(stats.total_notifications)) * 100).toFixed(2) : 0
                },
                notification_types: typesResult.rows,
                channels: channelsResult.rows,
                recent_activity: activityResult.rows,
                active_rules: parseInt(rulesResult.rows[0]?.active_rules || 0),
                user_role: userRole,
                tenant_id: tenantId
            }
        });

    } catch (error) {
        console.error('Admin dashboard error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get admin dashboard data'
        });
    }
});

/**
 * Admin Settings - Get/Update notification system settings
 * GET /api/admin/notifications/settings
 */
router.get('/settings', async (req, res) => {
    try {
        const { db } = req;
        const tenantId = req.tenantId;
        const userRole = req.user.role || req.user.user_role;

        // Get notification settings
        let query = `
            SELECT 
                setting_key,
                setting_value,
                setting_type,
                description,
                updated_at
            FROM notification_settings
        `;

        let queryParams = [];
        
        // Tenant admins only see their tenant settings
        if (userRole !== 'global_admin' && tenantId) {
            query += ' WHERE tenant_id = $1 OR tenant_id IS NULL';
            queryParams = [tenantId];
        }

        query += ' ORDER BY setting_key';

        const result = await db.query(query, queryParams);
        
        // Group settings by category
        const settings = result.rows.reduce((acc, row) => {
            const category = row.setting_key.split('.')[0];
            if (!acc[category]) {
                acc[category] = {};
            }
            acc[category][row.setting_key] = {
                value: row.setting_value,
                type: row.setting_type,
                description: row.description,
                updated_at: row.updated_at
            };
            return acc;
        }, {});

        res.json({
            success: true,
            data: {
                settings,
                user_role: userRole,
                tenant_id: tenantId
            }
        });

    } catch (error) {
        console.error('Admin settings error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get admin settings'
        });
    }
});

/**
 * Admin Settings - Update notification system settings
 * PUT /api/admin/notifications/settings
 */
router.put('/settings', async (req, res) => {
    try {
        const { db } = req;
        const { settings } = req.body;
        const tenantId = req.tenantId;
        const userId = req.user.user_id || req.user.id;

        if (!settings || typeof settings !== 'object') {
            return res.status(400).json({
                success: false,
                error: 'Settings object is required'
            });
        }

        // Update settings
        const client = await db.connect();
        
        try {
            await client.query('BEGIN');

            for (const [key, value] of Object.entries(settings)) {
                await client.query(`
                    INSERT INTO notification_settings (setting_key, setting_value, tenant_id, updated_by, updated_at)
                    VALUES ($1, $2, $3, $4, NOW())
                    ON CONFLICT (setting_key, COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'))
                    DO UPDATE SET 
                        setting_value = $2,
                        updated_by = $4,
                        updated_at = NOW()
                `, [key, JSON.stringify(value), tenantId, userId]);
            }

            await client.query('COMMIT');

            res.json({
                success: true,
                message: 'Settings updated successfully'
            });

        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

    } catch (error) {
        console.error('Admin settings update error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to update admin settings'
        });
    }
});

/**
 * Admin Users - Get notification preferences for all users (tenant admins see their tenant only)
 * GET /api/admin/notifications/users
 */
router.get('/users', async (req, res) => {
    try {
        const { db } = req;
        const tenantId = req.tenantId;
        const userRole = req.user.role || req.user.user_role;
        const { page = 1, limit = 20 } = req.query;

        const offset = (page - 1) * limit;

        let query = `
            SELECT 
                u.user_id,
                u.email,
                u.full_name,
                u.tenant_id,
                np.email_enabled,
                np.sms_enabled,
                np.in_app_enabled,
                np.webhook_enabled,
                np.quiet_hours_start,
                np.quiet_hours_end,
                np.timezone,
                np.updated_at as preferences_updated
            FROM users u
            LEFT JOIN notification_preferences np ON u.user_id = np.user_id
        `;

        let queryParams = [];
        let paramIndex = 1;

        // Tenant admins only see their tenant users
        if (userRole !== 'global_admin' && tenantId) {
            query += ` WHERE u.tenant_id = $${paramIndex}`;
            queryParams.push(tenantId);
            paramIndex++;
        }

        query += ` ORDER BY u.full_name LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
        queryParams.push(limit, offset);

        const result = await db.query(query, queryParams);

        // Get total count
        let countQuery = 'SELECT COUNT(*) FROM users u';
        let countParams = [];
        
        if (userRole !== 'global_admin' && tenantId) {
            countQuery += ' WHERE u.tenant_id = $1';
            countParams = [tenantId];
        }

        const countResult = await db.query(countQuery, countParams);
        const total = parseInt(countResult.rows[0].count);

        res.json({
            success: true,
            data: {
                users: result.rows,
                pagination: {
                    page: parseInt(page),
                    limit: parseInt(limit),
                    total,
                    pages: Math.ceil(total / limit)
                }
            }
        });

    } catch (error) {
        console.error('Admin users error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get user notification preferences'
        });
    }
});

/**
 * Broadcast an in-app notification to the people of an organization (New notification in the sidebar).
 * POST /api/admin/notifications/broadcast
 * Body: { title, message, audience?: 'everyone' | 'staff' | 'admins', priority?: 1-3, actionUrl?, tenantId? (global admin only) }
 * Creates one in-app notification per active member and pushes it to connected clients; returns the number of recipients.
 */
const BROADCAST_AUDIENCES = {
    everyone: null,
    staff: ['tenant_admin', 'admin', 'agent', 'global_admin'],
    admins: ['tenant_admin', 'admin', 'global_admin']
};

router.post('/broadcast', async (req, res) => {
    try {
        const { db } = req;
        const userRole = req.user.role || req.user.user_role;
        const body = req.body || {};
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        const audience = body.audience === undefined ? 'everyone' : body.audience;
        const priority = [1, 2, 3].includes(Number(body.priority)) ? Number(body.priority) : 2;
        const actionUrl = typeof body.actionUrl === 'string' && body.actionUrl.trim().startsWith('/') && !body.actionUrl.trim().startsWith('//')
            ? body.actionUrl.trim().slice(0, 500) : null;
        const tenantId = userRole === 'global_admin' && body.tenantId ? body.tenantId : req.tenantId;

        if (!title || title.length > 150) {
            return res.status(400).json({ success: false, error: 'A title of up to 150 characters is required.' });
        }
        if (!message || message.length > 2000) {
            return res.status(400).json({ success: false, error: 'A message of up to 2000 characters is required.' });
        }
        if (!(audience in BROADCAST_AUDIENCES)) {
            return res.status(400).json({ success: false, error: "audience must be 'everyone', 'staff' or 'admins'." });
        }
        if (!tenantId) {
            return res.status(400).json({ success: false, error: 'No organization to notify.' });
        }

        const roles = BROADCAST_AUDIENCES[audience];
        const recipients = await db.query(
            `SELECT DISTINCT tm.user_id
               FROM tenant_memberships tm
               JOIN users u ON u.id = tm.user_id AND u.is_active = true
              WHERE tm.tenant_id = $1 AND tm.is_active = true
                AND ($2::text[] IS NULL OR tm.role::text = ANY($2::text[]))`,
            [tenantId, roles]
        );

        const created = [];
        for (const row of recipients.rows) {
            const inserted = await db.query(
                `INSERT INTO in_app_notifications
                    (tenant_id, user_id, title, message, notification_type, type, priority, action_url, source_entity_type)
                 VALUES ($1, $2, $3, $4, 'announcement', 'announcement', $5, $6, 'admin_broadcast')
                 RETURNING id, created_at`,
                [tenantId, row.user_id, title, message, priority, actionUrl]
            );
            created.push(row.user_id);
            if (global.broadcastNotification) {
                global.broadcastNotification(row.user_id, {
                    id: inserted.rows[0].id,
                    title,
                    message,
                    notification_type: 'announcement',
                    priority,
                    action_url: actionUrl,
                    created_at: inserted.rows[0].created_at
                }, tenantId);
            }
        }

        res.status(201).json({ success: true, data: { recipients: created.length } });
    } catch (error) {
        console.error('Admin broadcast error:', error);
        res.status(500).json({ success: false, error: 'Failed to send the notification' });
    }
});

export default router;
