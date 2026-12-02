import express from 'express';
import { toCsv } from '../../../shared/csv.js';

const router = express.Router();

// Notification Analytics API endpoints
// GET /api/analytics/overview - Get notification analytics overview
router.get('/overview', async (req, res) => {
    try {
        const { tenantId, period = '30d' } = req.query;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        const periodMap = {
            '7d': '7 days',
            '30d': '30 days',
            '90d': '90 days'
        };
        
        const periodInterval = periodMap[period] || '30 days';
        
        const overviewQuery = `
            WITH period_range AS (
                SELECT NOW() - INTERVAL '${periodInterval}' as start_date
            ),
            notification_stats AS (
                SELECT 
                    COUNT(*) as total_notifications,
                    COUNT(*) FILTER (WHERE status = 'delivered') as delivered_count,
                    COUNT(*) FILTER (WHERE status = 'failed') as failed_count,
                    COUNT(*) FILTER (WHERE status = 'pending') as pending_count,
                    COUNT(*) FILTER (WHERE delivery_method = 'email') as email_count,
                    COUNT(*) FILTER (WHERE delivery_method = 'sms') as sms_count,
                    COUNT(*) FILTER (WHERE delivery_method = 'in_app') as in_app_count,
                    COUNT(*) FILTER (WHERE delivery_method = 'webhook') as webhook_count
                FROM notification_queue nq
                CROSS JOIN period_range pr
                WHERE nq.tenant_id = $1 
                AND nq.created_at >= pr.start_date
            ),
            priority_stats AS (
                SELECT 
                    priority,
                    COUNT(*) as count
                FROM notification_queue nq
                CROSS JOIN period_range pr
                WHERE nq.tenant_id = $1 
                AND nq.created_at >= pr.start_date
                GROUP BY priority
            ),
            rule_activity AS (
                SELECT 
                    r.rule_name,
                    COUNT(nq.id) as notifications_triggered
                FROM notification_rules r
                LEFT JOIN notification_queue nq ON r.id = nq.rule_id
                CROSS JOIN period_range pr
                WHERE r.tenant_id = $1 
                AND nq.created_at >= pr.start_date
                GROUP BY r.id, r.rule_name
                ORDER BY notifications_triggered DESC
                LIMIT 5
            ),
            daily_trends AS (
                SELECT 
                    DATE(nq.created_at) as notification_date,
                    COUNT(*) as daily_count,
                    COUNT(*) FILTER (WHERE status = 'delivered') as daily_delivered
                FROM notification_queue nq
                CROSS JOIN period_range pr
                WHERE nq.tenant_id = $1 
                AND nq.created_at >= pr.start_date
                GROUP BY DATE(nq.created_at)
                ORDER BY notification_date
            )
            SELECT 
                (SELECT row_to_json(notification_stats.*) FROM notification_stats) as notification_summary,
                COALESCE((SELECT json_agg(priority_stats.*) FROM priority_stats), '[]'::json) as priority_distribution,
                COALESCE((SELECT json_agg(rule_activity.*) FROM rule_activity), '[]'::json) as top_rules,
                COALESCE((SELECT json_agg(daily_trends.*) FROM daily_trends), '[]'::json) as daily_trends
        `;
        
        const result = await req.db.query(overviewQuery, [tenantId]);
        const data = result.rows[0];
        
        // Calculate delivery rate
        const summary = data.notification_summary || {
            total_notifications: 0,
            delivered_count: 0,
            failed_count: 0,
            pending_count: 0,
            email_count: 0,
            sms_count: 0,
            in_app_count: 0,
            webhook_count: 0
        };
        
        const deliveryRate = summary.total_notifications > 0 
            ? ((summary.delivered_count / summary.total_notifications) * 100).toFixed(2)
            : 0;
        
        const failureRate = summary.total_notifications > 0 
            ? ((summary.failed_count / summary.total_notifications) * 100).toFixed(2)
            : 0;
        
        res.json({
            success: true,
            data: {
                period,
                summary: {
                    ...summary,
                    delivery_rate: parseFloat(deliveryRate),
                    failure_rate: parseFloat(failureRate)
                },
                priority_distribution: data.priority_distribution || [],
                top_rules: data.top_rules || [],
                daily_trends: data.daily_trends || []
            }
        });
        
    } catch (error) {
        console.error('Error fetching notification analytics overview:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch notification analytics overview'
        });
    }
});

// GET /api/analytics/delivery-stats - Get delivery statistics by channel
router.get('/delivery-stats', async (req, res) => {
    try {
        const { tenantId, period = '30d', channel } = req.query;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        const periodMap = {
            '7d': '7 days',
            '30d': '30 days',
            '90d': '90 days'
        };
        
        const periodInterval = periodMap[period] || '30 days';
        
        let channelFilter = '';
        const params = [tenantId];
        
        if (channel) {
            channelFilter = ' AND delivery_method = $2';
            params.push(channel);
        }
        
        const deliveryStatsQuery = `
            WITH period_range AS (
                SELECT NOW() - INTERVAL '${periodInterval}' as start_date
            ),
            channel_stats AS (
                SELECT 
                    delivery_method,
                    status,
                    COUNT(*) as count,
                    AVG(EXTRACT(EPOCH FROM (delivered_at - created_at))) as avg_delivery_time_seconds
                FROM notification_queue nq
                CROSS JOIN period_range pr
                WHERE nq.tenant_id = $1 
                AND nq.created_at >= pr.start_date
                ${channelFilter}
                GROUP BY delivery_method, status
            ),
            hourly_distribution AS (
                SELECT 
                    delivery_method,
                    EXTRACT(HOUR FROM created_at) as hour,
                    COUNT(*) as count
                FROM notification_queue nq
                CROSS JOIN period_range pr
                WHERE nq.tenant_id = $1 
                AND nq.created_at >= pr.start_date
                ${channelFilter}
                GROUP BY delivery_method, EXTRACT(HOUR FROM created_at)
                ORDER BY delivery_method, hour
            ),
            failure_analysis AS (
                SELECT 
                    delivery_method,
                    error_message,
                    COUNT(*) as failure_count
                FROM notification_queue nq
                CROSS JOIN period_range pr
                WHERE nq.tenant_id = $1 
                AND nq.created_at >= pr.start_date
                AND status = 'failed'
                ${channelFilter}
                GROUP BY delivery_method, error_message
                ORDER BY failure_count DESC
                LIMIT 10
            )
            SELECT 
                COALESCE((SELECT json_agg(channel_stats.*) FROM channel_stats), '[]'::json) as channel_stats,
                COALESCE((SELECT json_agg(hourly_distribution.*) FROM hourly_distribution), '[]'::json) as hourly_distribution,
                COALESCE((SELECT json_agg(failure_analysis.*) FROM failure_analysis), '[]'::json) as failure_analysis
        `;
        
        const result = await req.db.query(deliveryStatsQuery, params);
        const data = result.rows[0];
        
        // Process channel stats for better readability
        const processedChannelStats = {};
        if (data.channel_stats) {
            data.channel_stats.forEach(stat => {
                if (!processedChannelStats[stat.delivery_method]) {
                    processedChannelStats[stat.delivery_method] = {
                        delivered: 0,
                        failed: 0,
                        pending: 0,
                        avg_delivery_time_seconds: 0
                    };
                }
                processedChannelStats[stat.delivery_method][stat.status] = stat.count;
                if (stat.status === 'delivered' && stat.avg_delivery_time_seconds) {
                    processedChannelStats[stat.delivery_method].avg_delivery_time_seconds = parseFloat(stat.avg_delivery_time_seconds.toFixed(2));
                }
            });
        }
        
        res.json({
            success: true,
            data: {
                period,
                channel: channel || 'all',
                channel_stats: processedChannelStats,
                hourly_distribution: data.hourly_distribution || [],
                failure_analysis: data.failure_analysis || []
            }
        });
        
    } catch (error) {
        console.error('Error fetching delivery statistics:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch delivery statistics'
        });
    }
});

// GET /api/analytics/rule-performance - Get rule performance analytics
router.get('/rule-performance', async (req, res) => {
    try {
        const { tenantId, period = '30d', ruleId } = req.query;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        const periodMap = {
            '7d': '7 days',
            '30d': '30 days',
            '90d': '90 days'
        };
        
        const periodInterval = periodMap[period] || '30 days';
        
        let ruleFilter = '';
        const params = [tenantId];
        
        if (ruleId) {
            ruleFilter = ' AND r.id = $2';
            params.push(ruleId);
        }
        
        const rulePerformanceQuery = `
            WITH period_range AS (
                SELECT NOW() - INTERVAL '${periodInterval}' as start_date
            ),
            rule_stats AS (
                SELECT 
                    r.id,
                    r.rule_name,
                    r.trigger_event,
                    COUNT(nq.id) as total_notifications,
                    COUNT(nq.id) FILTER (WHERE nq.status = 'delivered') as delivered_count,
                    COUNT(nq.id) FILTER (WHERE nq.status = 'failed') as failed_count,
                    AVG(EXTRACT(EPOCH FROM (nq.delivered_at - nq.created_at))) as avg_delivery_time
                FROM notification_rules r
                LEFT JOIN notification_queue nq ON r.id = nq.rule_id
                CROSS JOIN period_range pr
                WHERE r.tenant_id = $1 
                AND r.is_active = true
                AND (nq.created_at >= pr.start_date OR nq.created_at IS NULL)
                ${ruleFilter}
                GROUP BY r.id, r.rule_name, r.trigger_event
            ),
            rule_trends AS (
                SELECT 
                    r.id,
                    r.rule_name,
                    DATE(nq.created_at) as notification_date,
                    COUNT(nq.id) as daily_count
                FROM notification_rules r
                LEFT JOIN notification_queue nq ON r.id = nq.rule_id
                CROSS JOIN period_range pr
                WHERE r.tenant_id = $1 
                AND r.is_active = true
                AND nq.created_at >= pr.start_date
                ${ruleFilter}
                GROUP BY r.id, r.rule_name, DATE(nq.created_at)
                ORDER BY r.rule_name, notification_date
            ),
            channel_breakdown AS (
                SELECT 
                    r.id,
                    r.rule_name,
                    nq.delivery_method,
                    COUNT(nq.id) as count,
                    COUNT(nq.id) FILTER (WHERE nq.status = 'delivered') as delivered
                FROM notification_rules r
                JOIN notification_queue nq ON r.id = nq.rule_id
                CROSS JOIN period_range pr
                WHERE r.tenant_id = $1 
                AND r.is_active = true
                AND nq.created_at >= pr.start_date
                ${ruleFilter}
                GROUP BY r.id, r.rule_name, nq.delivery_method
            )
            SELECT 
                COALESCE((SELECT json_agg(rule_stats.*) FROM rule_stats), '[]'::json) as rule_stats,
                COALESCE((SELECT json_agg(rule_trends.*) FROM rule_trends), '[]'::json) as rule_trends,
                COALESCE((SELECT json_agg(channel_breakdown.*) FROM channel_breakdown), '[]'::json) as channel_breakdown
        `;
        
        const result = await req.db.query(rulePerformanceQuery, params);
        const data = result.rows[0];
        
        // Calculate performance metrics
        const processedRuleStats = (data.rule_stats || []).map(rule => ({
            ...rule,
            delivery_rate: rule.total_notifications > 0 
                ? ((rule.delivered_count / rule.total_notifications) * 100).toFixed(2)
                : 0,
            failure_rate: rule.total_notifications > 0 
                ? ((rule.failed_count / rule.total_notifications) * 100).toFixed(2)
                : 0,
            avg_delivery_time: rule.avg_delivery_time ? parseFloat(rule.avg_delivery_time.toFixed(2)) : null
        }));
        
        res.json({
            success: true,
            data: {
                period,
                rule_id: ruleId || 'all',
                rule_stats: processedRuleStats,
                rule_trends: data.rule_trends || [],
                channel_breakdown: data.channel_breakdown || []
            }
        });
        
    } catch (error) {
        console.error('Error fetching rule performance analytics:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch rule performance analytics'
        });
    }
});

// GET /api/analytics/template-usage - Get template usage analytics
router.get('/template-usage', async (req, res) => {
    try {
        const { tenantId, period = '30d', templateId } = req.query;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        const periodMap = {
            '7d': '7 days',
            '30d': '30 days',
            '90d': '90 days'
        };
        
        const periodInterval = periodMap[period] || '30 days';
        
        let templateFilter = '';
        const params = [tenantId];
        
        if (templateId) {
            templateFilter = ' AND nt.id = $2';
            params.push(templateId);
        }
        
        const templateUsageQuery = `
            WITH period_range AS (
                SELECT NOW() - INTERVAL '${periodInterval}' as start_date
            ),
            template_stats AS (
                SELECT 
                    nt.id,
                    nt.template_name,
                    nt.template_type,
                    nt.channel,
                    COUNT(nq.id) as usage_count,
                    COUNT(nq.id) FILTER (WHERE nq.status = 'delivered') as successful_deliveries,
                    COUNT(DISTINCT nq.rule_id) as rules_using_template
                FROM notification_templates nt
                LEFT JOIN notification_queue nq ON nt.id = nq.template_id
                CROSS JOIN period_range pr
                WHERE nt.tenant_id = $1 
                AND (nq.created_at >= pr.start_date OR nq.created_at IS NULL)
                ${templateFilter}
                GROUP BY nt.id, nt.template_name, nt.template_type, nt.channel
            ),
            template_trends AS (
                SELECT 
                    nt.id,
                    nt.template_name,
                    DATE(nq.created_at) as usage_date,
                    COUNT(nq.id) as daily_usage
                FROM notification_templates nt
                JOIN notification_queue nq ON nt.id = nq.template_id
                CROSS JOIN period_range pr
                WHERE nt.tenant_id = $1 
                AND nq.created_at >= pr.start_date
                ${templateFilter}
                GROUP BY nt.id, nt.template_name, DATE(nq.created_at)
                ORDER BY nt.template_name, usage_date
            ),
            template_errors AS (
                SELECT 
                    nt.id,
                    nt.template_name,
                    nq.error_message,
                    COUNT(*) as error_count
                FROM notification_templates nt
                JOIN notification_queue nq ON nt.id = nq.template_id
                CROSS JOIN period_range pr
                WHERE nt.tenant_id = $1 
                AND nq.created_at >= pr.start_date
                AND nq.status = 'failed'
                ${templateFilter}
                GROUP BY nt.id, nt.template_name, nq.error_message
                ORDER BY error_count DESC
                LIMIT 10
            )
            SELECT 
                COALESCE((SELECT json_agg(template_stats.*) FROM template_stats), '[]'::json) as template_stats,
                COALESCE((SELECT json_agg(template_trends.*) FROM template_trends), '[]'::json) as template_trends,
                COALESCE((SELECT json_agg(template_errors.*) FROM template_errors), '[]'::json) as template_errors
        `;
        
        const result = await req.db.query(templateUsageQuery, params);
        const data = result.rows[0];
        
        // Calculate success rates
        const processedTemplateStats = (data.template_stats || []).map(template => ({
            ...template,
            success_rate: template.usage_count > 0 
                ? ((template.successful_deliveries / template.usage_count) * 100).toFixed(2)
                : 0
        }));
        
        res.json({
            success: true,
            data: {
                period,
                template_id: templateId || 'all',
                template_stats: processedTemplateStats,
                template_trends: data.template_trends || [],
                template_errors: data.template_errors || []
            }
        });
        
    } catch (error) {
        console.error('Error fetching template usage analytics:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch template usage analytics'
        });
    }
});

// GET /api/analytics/real-time - Get real-time notification metrics
router.get('/real-time', async (req, res) => {
    try {
        const { tenantId } = req.query;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        const realTimeQuery = `
            WITH current_stats AS (
                SELECT 
                    COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '1 hour') as last_hour_count,
                    COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '5 minutes') as last_5min_count,
                    COUNT(*) FILTER (WHERE status = 'pending') as pending_count,
                    COUNT(*) FILTER (WHERE status = 'processing') as processing_count,
                    COUNT(*) FILTER (WHERE status = 'failed' AND created_at >= NOW() - INTERVAL '1 hour') as recent_failures
                FROM notification_queue
                WHERE tenant_id = $1
            ),
            active_rules AS (
                SELECT COUNT(*) as active_rule_count
                FROM notification_rules
                WHERE tenant_id = $1 AND is_active = true
            ),
            recent_activity AS (
                SELECT 
                    nq.id,
                    nq.delivery_method,
                    nq.status,
                    nq.priority,
                    nq.created_at,
                    r.rule_name
                FROM notification_queue nq
                LEFT JOIN notification_rules r ON nq.rule_id = r.id
                WHERE nq.tenant_id = $1 
                AND nq.created_at >= NOW() - INTERVAL '30 minutes'
                ORDER BY nq.created_at DESC
                LIMIT 20
            )
            SELECT 
                (SELECT row_to_json(current_stats.*) FROM current_stats) as current_stats,
                (SELECT row_to_json(active_rules.*) FROM active_rules) as active_rules,
                COALESCE((SELECT json_agg(recent_activity.*) FROM recent_activity), '[]'::json) as recent_activity
        `;
        
        const result = await req.db.query(realTimeQuery, [tenantId]);
        const data = result.rows[0];
        
        res.json({
            success: true,
            data: {
                timestamp: new Date().toISOString(),
                current_stats: data.current_stats || {
                    last_hour_count: 0,
                    last_5min_count: 0,
                    pending_count: 0,
                    processing_count: 0,
                    recent_failures: 0
                },
                active_rules: data.active_rules || { active_rule_count: 0 },
                recent_activity: data.recent_activity || []
            }
        });
        
    } catch (error) {
        console.error('Error fetching real-time analytics:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch real-time analytics'
        });
    }
});

// GET /api/analytics/export - Export analytics data
router.get('/export', async (req, res) => {
    try {
        const { tenantId, period = '30d', format = 'csv' } = req.query;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        const periodMap = {
            '7d': '7 days',
            '30d': '30 days',
            '90d': '90 days'
        };
        
        const periodInterval = periodMap[period] || '30 days';
        
        const exportQuery = `
            SELECT 
                nq.id,
                nq.created_at,
                nq.delivered_at,
                nq.delivery_method,
                nq.status,
                nq.priority,
                nq.error_message,
                nq.retry_count,
                r.rule_name,
                r.trigger_event,
                nt.template_name,
                nt.template_type,
                EXTRACT(EPOCH FROM (nq.delivered_at - nq.created_at)) as delivery_time_seconds
            FROM notification_queue nq
            LEFT JOIN notification_rules r ON nq.rule_id = r.id
            LEFT JOIN notification_templates nt ON nq.template_id = nt.id
            WHERE nq.tenant_id = $1 
            AND nq.created_at >= NOW() - INTERVAL '${periodInterval}'
            ORDER BY nq.created_at DESC
        `;
        
        const result = await req.db.query(exportQuery, [tenantId]);
        
        if (format === 'csv') {
            const csvData = convertToCSV(result.rows);
            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', `attachment; filename=notification_analytics_${period}.csv`);
            res.send(csvData);
        } else {
            res.json({
                success: true,
                data: {
                    period,
                    export_format: format,
                    total_records: result.rows.length,
                    notifications: result.rows
                }
            });
        }
        
    } catch (error) {
        console.error('Error exporting analytics data:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to export analytics data'
        });
    }
});

/**
 * Convert data to CSV format
 * @param {Array} data - Array of objects to convert
 * @returns {string} - CSV formatted string
 */
function convertToCSV(data) {
    if (data.length === 0) return '';
    const headers = Object.keys(data[0]);
    // toCsv quotes every cell and neutralises cells that start with = + - @ (CSV / formula injection)
    return toCsv(headers, data.map((row) => headers.map((header) => row[header])));
}

export default router;
