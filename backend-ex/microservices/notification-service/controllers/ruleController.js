import express from 'express';
import { v4 as uuidv4 } from 'uuid';

const router = express.Router();

// Notification Rules API endpoints
// GET /api/rules - Get notification rules
router.get('/', async (req, res) => {
    try {
        const { tenantId, triggerEvent, isActive = 'true' } = req.query;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        let query = `
            SELECT 
                r.*,
                nt.template_name,
                nt.template_type,
                u.name as created_by_name
            FROM notification_rules r
            LEFT JOIN notification_templates nt ON r.template_id = nt.id
            LEFT JOIN users u ON r.created_by = u.id
            WHERE r.tenant_id = $1
        `;
        
        const params = [tenantId];
        let paramIndex = 2;
        
        if (triggerEvent) {
            query += ` AND r.trigger_event = $${paramIndex}`;
            params.push(triggerEvent);
            paramIndex++;
        }
        
        if (isActive === 'true') {
            query += ` AND r.is_active = true`;
        } else if (isActive === 'false') {
            query += ` AND r.is_active = false`;
        }
        
        query += ` ORDER BY r.created_at DESC`;
        
        const result = await req.db.query(query, params);
        
        res.json({
            success: true,
            data: {
                rules: result.rows,
                total: result.rows.length
            }
        });
        
    } catch (error) {
        console.error('Error fetching notification rules:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch notification rules'
        });
    }
});

// NOTE: static routes (/stats) must be declared before '/:id', otherwise '/:id' shadows them.
// GET /api/rules/stats - Get notification rule statistics
router.get('/stats', async (req, res) => {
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
        
        const statsQuery = `
            WITH rule_stats AS (
                SELECT 
                    COUNT(*) as total_rules,
                    COUNT(*) FILTER (WHERE is_active = true) as active_rules,
                    COUNT(*) FILTER (WHERE is_active = false) as inactive_rules
                FROM notification_rules 
                WHERE tenant_id = $1
            ),
            trigger_stats AS (
                SELECT 
                    trigger_event,
                    COUNT(*) as rule_count
                FROM notification_rules 
                WHERE tenant_id = $1 AND is_active = true
                GROUP BY trigger_event
            ),
            usage_stats AS (
                SELECT 
                    r.rule_name,
                    COUNT(nq.id) as notifications_sent
                FROM notification_rules r
                LEFT JOIN notification_queue nq ON r.id = nq.rule_id
                WHERE r.tenant_id = $1 
                AND r.is_active = true
                AND nq.created_at >= NOW() - INTERVAL '${periodInterval}'
                GROUP BY r.id, r.rule_name
                ORDER BY notifications_sent DESC
                LIMIT 10
            )
            SELECT 
                (SELECT row_to_json(rule_stats.*) FROM rule_stats) as rule_summary,
                COALESCE((SELECT json_agg(trigger_stats.*) FROM trigger_stats), '[]'::json) as trigger_distribution,
                COALESCE((SELECT json_agg(usage_stats.*) FROM usage_stats), '[]'::json) as top_rules
        `;
        
        const result = await req.db.query(statsQuery, [tenantId]);
        const data = result.rows[0];
        
        res.json({
            success: true,
            data: {
                period,
                rule_summary: data.rule_summary || {
                    total_rules: 0,
                    active_rules: 0,
                    inactive_rules: 0
                },
                trigger_distribution: data.trigger_distribution || [],
                top_rules: data.top_rules || []
            }
        });
        
    } catch (error) {
        console.error('Error fetching rule statistics:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch rule statistics'
        });
    }
});

// GET /api/rules/:id - Get specific rule
router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { tenantId } = req.query;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        const query = `
            SELECT 
                r.*,
                nt.template_name,
                nt.template_type,
                nt.channel as template_channel,
                u.first_name || ' ' || u.last_name as created_by_name
            FROM notification_rules r
            LEFT JOIN notification_templates nt ON r.template_id = nt.id
            LEFT JOIN users u ON r.created_by = u.id
            WHERE r.id = $1 AND r.tenant_id = $2
        `;
        
        const result = await req.db.query(query, [id, tenantId]);
        
        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Notification rule not found'
            });
        }
        
        res.json({
            success: true,
            data: result.rows[0]
        });
        
    } catch (error) {
        console.error('Error fetching notification rule:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch notification rule'
        });
    }
});

// POST /api/rules - Create new notification rule
router.post('/', async (req, res) => {
    try {
        const {
            tenantId,
            ruleName,
            triggerEvent,
            conditions,
            notificationChannels,
            recipients,
            templateId,
            escalationRules,
            createdBy
        } = req.body;
        
        if (!tenantId || !ruleName || !triggerEvent || !conditions || !notificationChannels || !recipients || !createdBy) {
            return res.status(400).json({
                success: false,
                error: 'tenantId, ruleName, triggerEvent, conditions, notificationChannels, recipients, and createdBy are required'
            });
        }
        
        // Validate conditions format
        if (typeof conditions !== 'object') {
            return res.status(400).json({
                success: false,
                error: 'conditions must be a valid JSON object'
            });
        }
        
        // Validate notification channels
        const validChannels = ['email', 'sms', 'in_app', 'webhook'];
        if (!Array.isArray(notificationChannels) || !notificationChannels.every(ch => validChannels.includes(ch))) {
            return res.status(400).json({
                success: false,
                error: 'notificationChannels must be an array containing valid channels: ' + validChannels.join(', ')
            });
        }
        
        // Validate recipients format
        if (typeof recipients !== 'object') {
            return res.status(400).json({
                success: false,
                error: 'recipients must be a valid JSON object'
            });
        }
        
        const ruleId = uuidv4();
        
        const query = `
            INSERT INTO notification_rules (
                id, tenant_id, rule_name, trigger_event, conditions,
                notification_channels, recipients, template_id, escalation_rules, created_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            RETURNING *
        `;
        
        const result = await req.db.query(query, [
            ruleId, tenantId, ruleName, triggerEvent, JSON.stringify(conditions),
            JSON.stringify(notificationChannels), JSON.stringify(recipients),
            templateId, escalationRules ? JSON.stringify(escalationRules) : null, createdBy
        ]);
        
        res.status(201).json({
            success: true,
            data: result.rows[0]
        });
        
    } catch (error) {
        console.error('Error creating notification rule:', error);
        
        if (error.code === '23505') { // Unique constraint violation
            return res.status(409).json({
                success: false,
                error: 'Rule name already exists for this tenant'
            });
        }
        
        res.status(500).json({
            success: false,
            error: 'Failed to create notification rule'
        });
    }
});

// PUT /api/rules/:id - Update notification rule
router.put('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const {
            tenantId,
            ruleName,
            triggerEvent,
            conditions,
            notificationChannels,
            recipients,
            templateId,
            escalationRules,
            isActive,
            updatedBy
        } = req.body;
        
        if (!tenantId || !updatedBy) {
            return res.status(400).json({
                success: false,
                error: 'tenantId and updatedBy are required'
            });
        }
        
        // Check if rule exists
        const existingQuery = `
            SELECT * FROM notification_rules 
            WHERE id = $1 AND tenant_id = $2
        `;
        
        const existingResult = await req.db.query(existingQuery, [id, tenantId]);
        
        if (existingResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Notification rule not found'
            });
        }
        
        // Build dynamic update query
        const updateFields = [];
        const updateValues = [];
        let paramIndex = 1;
        
        const allowedFields = {
            rule_name: ruleName,
            trigger_event: triggerEvent,
            conditions: conditions ? JSON.stringify(conditions) : undefined,
            notification_channels: notificationChannels ? JSON.stringify(notificationChannels) : undefined,
            recipients: recipients ? JSON.stringify(recipients) : undefined,
            template_id: templateId,
            escalation_rules: escalationRules ? JSON.stringify(escalationRules) : undefined,
            is_active: isActive,
            updated_by: updatedBy
        };
        
        for (const [field, value] of Object.entries(allowedFields)) {
            if (value !== undefined) {
                updateFields.push(`${field} = $${paramIndex}`);
                updateValues.push(value);
                paramIndex++;
            }
        }
        
        if (updateFields.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'No fields to update'
            });
        }
        
        updateFields.push('updated_at = CURRENT_TIMESTAMP');
        
        const query = `
            UPDATE notification_rules 
            SET ${updateFields.join(', ')}
            WHERE id = $${paramIndex} AND tenant_id = $${paramIndex + 1}
            RETURNING *
        `;
        
        updateValues.push(id, tenantId);
        
        const result = await req.db.query(query, updateValues);
        
        res.json({
            success: true,
            data: result.rows[0]
        });
        
    } catch (error) {
        console.error('Error updating notification rule:', error);
        
        if (error.code === '23505') { // Unique constraint violation
            return res.status(409).json({
                success: false,
                error: 'Rule name already exists for this tenant'
            });
        }
        
        res.status(500).json({
            success: false,
            error: 'Failed to update notification rule'
        });
    }
});

// DELETE /api/rules/:id - Delete notification rule (soft delete)
router.delete('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { tenantId } = req.body;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        // Check if rule exists
        const existingQuery = `
            SELECT * FROM notification_rules 
            WHERE id = $1 AND tenant_id = $2
        `;
        
        const existingResult = await req.db.query(existingQuery, [id, tenantId]);
        
        if (existingResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Notification rule not found'
            });
        }
        
        // Soft delete by setting is_active = false
        const query = `
            UPDATE notification_rules 
            SET is_active = false, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND tenant_id = $2
            RETURNING id, rule_name
        `;
        
        const result = await req.db.query(query, [id, tenantId]);
        
        res.json({
            success: true,
            data: {
                id: result.rows[0].id,
                rule_name: result.rows[0].rule_name,
                deleted: true
            }
        });
        
    } catch (error) {
        console.error('Error deleting notification rule:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to delete notification rule'
        });
    }
});

// POST /api/rules/:id/test - Test notification rule
router.post('/:id/test', async (req, res) => {
    try {
        const { id } = req.params;
        const { tenantId, testData } = req.body;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        // Get rule details
        const ruleQuery = `
            SELECT r.*, nt.template_name, nt.template_type
            FROM notification_rules r
            LEFT JOIN notification_templates nt ON r.template_id = nt.id
            WHERE r.id = $1 AND r.tenant_id = $2 AND r.is_active = true
        `;
        
        const ruleResult = await req.db.query(ruleQuery, [id, tenantId]);
        
        if (ruleResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Active notification rule not found'
            });
        }
        
        const rule = ruleResult.rows[0];
        
        // Evaluate rule conditions with test data
        const conditionsMet = evaluateConditions(rule.conditions, testData || {});
        
        if (!conditionsMet) {
            return res.json({
                success: true,
                data: {
                    rule_id: id,
                    rule_name: rule.rule_name,
                    conditions_met: false,
                    message: 'Rule conditions not met with provided test data'
                }
            });
        }
        
        // Simulate notification creation without actually sending
        const simulatedNotifications = [];
        const channels = rule.notification_channels;
        const recipients = rule.recipients;
        
        for (const channel of channels) {
            if (recipients.users) {
                for (const userType of recipients.users) {
                    simulatedNotifications.push({
                        channel,
                        recipient_type: 'user',
                        recipient: userType,
                        template_id: rule.template_id,
                        template_name: rule.template_name
                    });
                }
            }
            
            if (recipients.emails) {
                for (const email of recipients.emails) {
                    simulatedNotifications.push({
                        channel,
                        recipient_type: 'email',
                        recipient: email,
                        template_id: rule.template_id,
                        template_name: rule.template_name
                    });
                }
            }
        }
        
        res.json({
            success: true,
            data: {
                rule_id: id,
                rule_name: rule.rule_name,
                conditions_met: true,
                simulated_notifications: simulatedNotifications,
                test_data: testData
            }
        });
        
    } catch (error) {
        console.error('Error testing notification rule:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to test notification rule'
        });
    }
});

// GET /api/rules/trigger-events - Get available trigger events
router.get('/meta/trigger-events', async (req, res) => {
    try {
        const triggerEvents = [
            {
                event: 'sla_breach',
                name: 'SLA Breach',
                description: 'Triggered when a ticket is approaching or has breached its SLA',
                conditions: {
                    priority: { type: 'array', values: ['1', '2', '3', '4'], description: 'Ticket priority levels' },
                    timeToBreachMinutes: { type: 'number', description: 'Minutes before SLA breach' },
                    status: { type: 'array', values: ['open', 'in_progress', 'pending'], description: 'Ticket statuses' },
                    category: { type: 'array', description: 'Ticket categories' }
                }
            },
            {
                event: 'ticket_assigned',
                name: 'Ticket Assigned',
                description: 'Triggered when a ticket is assigned to a user',
                conditions: {
                    priority: { type: 'array', values: ['1', '2', '3', '4'], description: 'Ticket priority levels' },
                    category: { type: 'array', description: 'Ticket categories' },
                    assignee_type: { type: 'array', values: ['user', 'team'], description: 'Assignment type' }
                }
            },
            {
                event: 'ticket_created',
                name: 'Ticket Created',
                description: 'Triggered when a new ticket is created',
                conditions: {
                    priority: { type: 'array', values: ['1', '2', '3', '4'], description: 'Ticket priority levels' },
                    category: { type: 'array', description: 'Ticket categories' },
                    source: { type: 'array', values: ['email', 'web', 'api', 'phone'], description: 'Ticket source' }
                }
            },
            {
                event: 'status_changed',
                name: 'Status Changed',
                description: 'Triggered when a ticket status changes',
                conditions: {
                    old_status: { type: 'array', description: 'Previous status' },
                    new_status: { type: 'array', description: 'New status' },
                    priority: { type: 'array', values: ['1', '2', '3', '4'], description: 'Ticket priority levels' }
                }
            },
            {
                event: 'escalation',
                name: 'Escalation',
                description: 'Triggered when a ticket is escalated',
                conditions: {
                    escalation_level: { type: 'number', description: 'Escalation level (1, 2, 3...)' },
                    priority: { type: 'array', values: ['1', '2', '3', '4'], description: 'Ticket priority levels' },
                    reason: { type: 'array', values: ['sla_breach', 'no_response', 'customer_request'], description: 'Escalation reason' }
                }
            },
            {
                event: 'comment_added',
                name: 'Comment Added',
                description: 'Triggered when a comment is added to a ticket',
                conditions: {
                    is_public: { type: 'boolean', description: 'Whether comment is public' },
                    comment_type: { type: 'array', values: ['internal', 'customer', 'system'], description: 'Comment type' },
                    priority: { type: 'array', values: ['1', '2', '3', '4'], description: 'Ticket priority levels' }
                }
            }
        ];
        
        const recipientTypes = [
            { type: 'assignee', description: 'Ticket assignee' },
            { type: 'reporter', description: 'Ticket reporter/creator' },
            { type: 'manager', description: 'Assignee manager' },
            { type: 'team_lead', description: 'Team lead' },
            { type: 'customer', description: 'Customer/requester' },
            { type: 'watchers', description: 'Ticket watchers' }
        ];
        
        res.json({
            success: true,
            data: {
                trigger_events: triggerEvents,
                recipient_types: recipientTypes,
                available_channels: ['email', 'sms', 'in_app', 'webhook']
            }
        });
        
    } catch (error) {
        console.error('Error fetching trigger events:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch trigger events'
        });
    }
});

/**
 * Evaluate rule conditions against provided data
 * @param {object} conditions - Rule conditions
 * @param {object} data - Test data
 * @returns {boolean} - Whether conditions are met
 */
function evaluateConditions(conditions, data) {
    try {
        if (typeof conditions === 'string') {
            conditions = JSON.parse(conditions);
        }
        
        for (const [key, expectedValue] of Object.entries(conditions)) {
            const actualValue = getNestedValue(data, key);
            
            if (!matchesCondition(actualValue, expectedValue)) {
                return false;
            }
        }
        
        return true;
        
    } catch (error) {
        console.error('Error evaluating conditions:', error);
        return false;
    }
}

/**
 * Get nested value from object using dot notation
 * @param {object} obj - Object to search
 * @param {string} path - Dot notation path
 * @returns {any} - Value at path
 */
function getNestedValue(obj, path) {
    return path.split('.').reduce((current, key) => current && current[key], obj);
}

/**
 * Check if actual value matches expected condition
 * @param {any} actual - Actual value
 * @param {any} expected - Expected value or condition
 * @returns {boolean} - Whether condition is met
 */
function matchesCondition(actual, expected) {
    if (Array.isArray(expected)) {
        return expected.includes(actual);
    }
    
    if (typeof expected === 'object' && expected !== null) {
        // Handle range conditions, regex, etc.
        if (expected.min !== undefined && actual < expected.min) return false;
        if (expected.max !== undefined && actual > expected.max) return false;
        if (expected.regex && !new RegExp(expected.regex).test(actual)) return false;
    }
    
    return actual === expected;
}

export default router;
