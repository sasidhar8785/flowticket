import { v4 as uuidv4 } from 'uuid';

class InAppService {
    constructor() {
        this.db = null;
        this.redis = null;
    }
    
    /**
     * Initialize with database and redis connections
     * @param {object} db - Database connection
     * @param {object} redis - Redis connection
     */
    initialize(db, redis) {
        this.db = db;
        this.redis = redis;
    }
    
    /**
     * Send in-app notification
     * @param {object} options - Notification options
     * @returns {object} - Delivery result
     */
    async sendInAppNotification(options) {
        const startTime = Date.now();
        
        try {
            const {
                user_id,
                tenant_id,
                title,
                message,
                notification_type,
                priority = 3,
                action_url,
                action_text,
                source_entity_type,
                source_entity_id,
                notification_id,
                expires_at
            } = options;
            
            if (!user_id || !tenant_id || !title || !message) {
                throw new Error('Missing required parameters: user_id, tenant_id, title, and message');
            }
            
            // Insert into in_app_notifications table
            const query = `
                INSERT INTO in_app_notifications (
                    id, tenant_id, user_id, notification_queue_id, title, message,
                    notification_type, priority, action_url, action_text,
                    source_entity_type, source_entity_id, expires_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                RETURNING id, created_at
            `;
            
            const notificationId = notification_id || uuidv4();
            
            const result = await this.db.query(query, [
                notificationId,
                tenant_id,
                user_id,
                notification_id,
                title,
                message,
                notification_type,
                priority,
                action_url,
                action_text,
                source_entity_type,
                source_entity_id,
                expires_at
            ]);
            
            const deliveryTime = Date.now() - startTime;
            
            // Store in Redis for real-time access
            await this.cacheNotification(user_id, tenant_id, {
                id: notificationId,
                title,
                message,
                notification_type,
                priority,
                action_url,
                action_text,
                is_read: false,
                created_at: result.rows[0].created_at
            });
            
            // Send real-time notification via WebSocket if available
            if (global.broadcastNotification) {
                global.broadcastNotification(user_id, {
                    id: notificationId,
                    title,
                    message,
                    notification_type,
                    priority,
                    action_url,
                    action_text,
                    created_at: result.rows[0].created_at
                }, tenant_id);
            }
            
            console.log(`🔔 In-app notification sent to user ${user_id} (${deliveryTime}ms)`);
            
            return {
                success: true,
                provider: 'in_app',
                provider_message_id: notificationId,
                delivery_time_ms: deliveryTime,
                response_data: result.rows[0]
            };
            
        } catch (error) {
            const deliveryTime = Date.now() - startTime;
            
            console.error(`❌ In-app notification delivery failed:`, error);
            
            return {
                success: false,
                provider: 'in_app',
                error: error.message,
                delivery_time_ms: deliveryTime
            };
        }
    }
    
    /**
     * Cache notification in Redis for fast access
     * @param {string} userId - User ID
     * @param {string} tenantId - Tenant ID
     * @param {object} notification - Notification data
     */
    async cacheNotification(userId, tenantId, notification) {
        try {
            if (!this.redis) return;
            
            const cacheKey = `notifications:${tenantId}:${userId}:unread`;
            
            // Add to sorted set with timestamp as score for ordering
            await this.redis.zadd(
                cacheKey,
                Date.now(),
                JSON.stringify(notification)
            );
            
            // Keep only latest 100 notifications per user
            await this.redis.zremrangebyrank(cacheKey, 0, -101);
            
            // Set expiration for cache key (24 hours)
            await this.redis.expire(cacheKey, 86400);
            
            // Update unread count
            await this.updateUnreadCount(userId, tenantId);
            
        } catch (error) {
            console.error('Error caching notification:', error);
        }
    }
    
    /**
     * Update cached unread count for user
     * @param {string} userId - User ID
     * @param {string} tenantId - Tenant ID
     */
    async updateUnreadCount(userId, tenantId) {
        try {
            if (!this.redis || !this.db) return;
            
            // Get current unread count from database
            const countQuery = `
                SELECT COUNT(*) as unread_count
                FROM in_app_notifications 
                WHERE tenant_id = $1 AND user_id = $2 AND is_read = false AND is_dismissed = false
            `;
            
            const result = await this.db.query(countQuery, [tenantId, userId]);
            const unreadCount = parseInt(result.rows[0].unread_count);
            
            // Cache the count
            const countKey = `notifications:${tenantId}:${userId}:count`;
            await this.redis.setex(countKey, 3600, unreadCount); // 1 hour expiration
            
            // Broadcast count update via WebSocket
            if (global.broadcastNotification) {
                global.broadcastNotification(userId, {
                    type: 'unread_count_update',
                    unread_count: unreadCount
                }, tenantId);
            }
            
        } catch (error) {
            console.error('Error updating unread count:', error);
        }
    }
    
    /**
     * Get cached notifications for user
     * @param {string} userId - User ID
     * @param {string} tenantId - Tenant ID
     * @param {number} limit - Number of notifications to return
     * @returns {array} - Cached notifications
     */
    async getCachedNotifications(userId, tenantId, limit = 50) {
        try {
            if (!this.redis) return [];
            
            const cacheKey = `notifications:${tenantId}:${userId}:unread`;
            
            // Get latest notifications from sorted set (highest scores first)
            const cached = await this.redis.zrevrange(cacheKey, 0, limit - 1);
            
            return cached.map(item => {
                try {
                    return JSON.parse(item);
                } catch (error) {
                    console.error('Error parsing cached notification:', error);
                    return null;
                }
            }).filter(Boolean);
            
        } catch (error) {
            console.error('Error getting cached notifications:', error);
            return [];
        }
    }
    
    /**
     * Get cached unread count for user
     * @param {string} userId - User ID
     * @param {string} tenantId - Tenant ID
     * @returns {number} - Unread count
     */
    async getCachedUnreadCount(userId, tenantId) {
        try {
            if (!this.redis) return 0;
            
            const countKey = `notifications:${tenantId}:${userId}:count`;
            const cached = await this.redis.get(countKey);
            
            return cached ? parseInt(cached) : 0;
            
        } catch (error) {
            console.error('Error getting cached unread count:', error);
            return 0;
        }
    }
    
    /**
     * Mark notification as read in cache
     * @param {string} notificationId - Notification ID
     * @param {string} userId - User ID
     * @param {string} tenantId - Tenant ID
     */
    async markAsReadInCache(notificationId, userId, tenantId) {
        try {
            if (!this.redis) return;
            
            const cacheKey = `notifications:${tenantId}:${userId}:unread`;
            
            // Get all cached notifications
            const cached = await this.redis.zrange(cacheKey, 0, -1);
            
            // Find and update the notification
            for (const item of cached) {
                try {
                    const notification = JSON.parse(item);
                    if (notification.id === notificationId) {
                        notification.is_read = true;
                        notification.read_at = new Date().toISOString();
                        
                        // Remove old entry and add updated one
                        await this.redis.zrem(cacheKey, item);
                        await this.redis.zadd(cacheKey, Date.now(), JSON.stringify(notification));
                        break;
                    }
                } catch (error) {
                    console.error('Error parsing cached notification for update:', error);
                }
            }
            
            // Update unread count
            await this.updateUnreadCount(userId, tenantId);
            
        } catch (error) {
            console.error('Error marking notification as read in cache:', error);
        }
    }
    
    /**
     * Clear all notifications for user from cache
     * @param {string} userId - User ID
     * @param {string} tenantId - Tenant ID
     */
    async clearUserNotifications(userId, tenantId) {
        try {
            if (!this.redis) return;
            
            const cacheKey = `notifications:${tenantId}:${userId}:unread`;
            const countKey = `notifications:${tenantId}:${userId}:count`;
            
            await this.redis.del(cacheKey);
            await this.redis.del(countKey);
            
        } catch (error) {
            console.error('Error clearing user notifications from cache:', error);
        }
    }
    
    /**
     * Get notification statistics for user
     * @param {string} userId - User ID
     * @param {string} tenantId - Tenant ID
     * @param {string} period - Period (7d, 30d, etc.)
     * @returns {object} - Notification statistics
     */
    async getNotificationStats(userId, tenantId, period = '7d') {
        try {
            if (!this.db) {
                throw new Error('Database not initialized');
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
                        COUNT(*) FILTER (WHERE priority <= 2) as high_priority_count,
                        AVG(EXTRACT(EPOCH FROM (read_at - created_at))/60) FILTER (WHERE read_at IS NOT NULL) as avg_read_time_minutes
                    FROM in_app_notifications 
                    WHERE tenant_id = $1 AND user_id = $2 
                    AND created_at >= NOW() - INTERVAL '${periodInterval}'
                ),
                hourly_distribution AS (
                    SELECT 
                        EXTRACT(HOUR FROM created_at) as hour,
                        COUNT(*) as count
                    FROM in_app_notifications 
                    WHERE tenant_id = $1 AND user_id = $2 
                    AND created_at >= NOW() - INTERVAL '${periodInterval}'
                    GROUP BY EXTRACT(HOUR FROM created_at)
                    ORDER BY hour
                )
                SELECT 
                    (SELECT row_to_json(notification_stats.*) FROM notification_stats) as stats,
                    COALESCE(json_agg(json_build_object('hour', hour, 'count', count) ORDER BY hour), '[]'::json) as hourly_distribution
                FROM hourly_distribution
            `;
            
            const result = await this.db.query(statsQuery, [tenantId, userId]);
            const data = result.rows[0];
            
            return {
                period,
                stats: data.stats || {
                    total_notifications: 0,
                    read_notifications: 0,
                    dismissed_notifications: 0,
                    sla_breach_count: 0,
                    assignment_count: 0,
                    high_priority_count: 0,
                    avg_read_time_minutes: null
                },
                hourly_distribution: data.hourly_distribution || []
            };
            
        } catch (error) {
            console.error('Error getting notification stats:', error);
            throw error;
        }
    }
    
    /**
     * Cleanup expired notifications
     */
    async cleanupExpiredNotifications() {
        try {
            if (!this.db) return;
            
            const query = `
                UPDATE in_app_notifications 
                SET is_dismissed = true, dismissed_at = CURRENT_TIMESTAMP
                WHERE expires_at IS NOT NULL 
                AND expires_at <= CURRENT_TIMESTAMP 
                AND is_dismissed = false
                RETURNING id, user_id, tenant_id
            `;
            
            const result = await this.db.query(query);
            
            if (result.rows.length > 0) {
                console.log(`🧹 Marked ${result.rows.length} expired notifications as dismissed`);
                
                // Update cached unread counts for affected users
                const usersToUpdate = new Set();
                result.rows.forEach(row => {
                    usersToUpdate.add(`${row.tenant_id}:${row.user_id}`);
                });
                
                for (const userKey of usersToUpdate) {
                    const [tenantId, userId] = userKey.split(':');
                    await this.updateUnreadCount(userId, tenantId);
                }
            }
            
        } catch (error) {
            console.error('Error cleaning up expired notifications:', error);
        }
    }
    
    /**
     * Send bulk notifications to multiple users
     * @param {array} notifications - Array of notification objects
     * @returns {object} - Bulk delivery result
     */
    async sendBulkNotifications(notifications) {
        const startTime = Date.now();
        const results = [];
        
        try {
            // Process notifications in batches to avoid overwhelming the database
            const batchSize = 50;
            
            for (let i = 0; i < notifications.length; i += batchSize) {
                const batch = notifications.slice(i, i + batchSize);
                const batchPromises = batch.map(notification => 
                    this.sendInAppNotification(notification)
                );
                
                const batchResults = await Promise.allSettled(batchPromises);
                results.push(...batchResults);
            }
            
            const successful = results.filter(r => r.status === 'fulfilled' && r.value.success).length;
            const failed = results.length - successful;
            const deliveryTime = Date.now() - startTime;
            
            console.log(`📨 Bulk notification delivery: ${successful} successful, ${failed} failed (${deliveryTime}ms)`);
            
            return {
                success: true,
                total: notifications.length,
                successful,
                failed,
                delivery_time_ms: deliveryTime,
                results
            };
            
        } catch (error) {
            const deliveryTime = Date.now() - startTime;
            
            console.error('❌ Bulk notification delivery failed:', error);
            
            return {
                success: false,
                error: error.message,
                delivery_time_ms: deliveryTime,
                results
            };
        }
    }
}

export default InAppService;
