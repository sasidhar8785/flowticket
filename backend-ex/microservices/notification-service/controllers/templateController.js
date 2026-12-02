import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import templateEngine from '../services/templateEngine.js';

const router = express.Router();

// GET /api/templates - Get notification templates
router.get('/', async (req, res) => {
    try {
        const { tenantId, templateType, channel, includeSystem = 'true' } = req.query;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                error: 'tenantId is required'
            });
        }
        
        let query = `
            SELECT 
                id, template_name, template_type, channel, subject_template,
                body_template, html_template, variables, is_system_template,
                is_active, created_at, updated_at
            FROM notification_templates 
            WHERE (tenant_id = $1 OR (is_system_template = true AND tenant_id = '00000000-0000-0000-0000-000000000000'))
        `;
        
        const params = [tenantId];
        let paramIndex = 2;
        
        if (templateType) {
            query += ` AND template_type = $${paramIndex}`;
            params.push(templateType);
            paramIndex++;
        }
        
        if (channel) {
            query += ` AND channel = $${paramIndex}`;
            params.push(channel);
            paramIndex++;
        }
        
        if (includeSystem === 'false') {
            query += ` AND is_system_template = false`;
        }
        
        query += ` AND is_active = true ORDER BY is_system_template, template_name`;
        
        const result = await req.db.query(query, params);
        
        res.json({
            success: true,
            data: {
                templates: result.rows,
                total: result.rows.length
            }
        });
        
    } catch (error) {
        console.error('Error fetching templates:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch templates'
        });
    }
});

// GET /api/templates/:id - Get specific template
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
            SELECT * FROM notification_templates 
            WHERE id = $1 AND (tenant_id = $2 OR is_system_template = true)
        `;
        
        const result = await req.db.query(query, [id, tenantId]);
        
        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Template not found'
            });
        }
        
        res.json({
            success: true,
            data: result.rows[0]
        });
        
    } catch (error) {
        console.error('Error fetching template:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch template'
        });
    }
});

// POST /api/templates - Create new template
router.post('/', async (req, res) => {
    try {
        const {
            tenantId,
            templateName,
            templateType,
            channel,
            subjectTemplate,
            bodyTemplate,
            htmlTemplate,
            variables,
            createdBy
        } = req.body;
        
        if (!tenantId || !templateName || !templateType || !channel || !bodyTemplate || !createdBy) {
            return res.status(400).json({
                success: false,
                error: 'tenantId, templateName, templateType, channel, bodyTemplate, and createdBy are required'
            });
        }
        
        // Validate template syntax
        try {
            templateEngine.validateTemplate(bodyTemplate);
            if (subjectTemplate) {
                templateEngine.validateTemplate(subjectTemplate);
            }
            if (htmlTemplate) {
                templateEngine.validateTemplate(htmlTemplate);
            }
        } catch (validationError) {
            return res.status(400).json({
                success: false,
                error: `Template validation failed: ${validationError.message}`
            });
        }
        
        const templateId = uuidv4();
        
        const query = `
            INSERT INTO notification_templates (
                id, tenant_id, template_name, template_type, channel,
                subject_template, body_template, html_template, variables,
                is_system_template, created_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, $10)
            RETURNING *
        `;
        
        const result = await req.db.query(query, [
            templateId, tenantId, templateName, templateType, channel,
            subjectTemplate, bodyTemplate, htmlTemplate, JSON.stringify(variables),
            createdBy
        ]);
        
        res.status(201).json({
            success: true,
            data: result.rows[0]
        });
        
    } catch (error) {
        console.error('Error creating template:', error);
        
        if (error.code === '23505') { // Unique constraint violation
            return res.status(409).json({
                success: false,
                error: 'Template name already exists for this tenant'
            });
        }
        
        res.status(500).json({
            success: false,
            error: 'Failed to create template'
        });
    }
});

// PUT /api/templates/:id - Update template
router.put('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const {
            tenantId,
            templateName,
            templateType,
            channel,
            subjectTemplate,
            bodyTemplate,
            htmlTemplate,
            variables,
            isActive,
            updatedBy
        } = req.body;
        
        if (!tenantId || !updatedBy) {
            return res.status(400).json({
                success: false,
                error: 'tenantId and updatedBy are required'
            });
        }
        
        // Check if template exists and belongs to tenant
        const existingQuery = `
            SELECT * FROM notification_templates 
            WHERE id = $1 AND tenant_id = $2 AND is_system_template = false
        `;
        
        const existingResult = await req.db.query(existingQuery, [id, tenantId]);
        
        if (existingResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Template not found or cannot be modified'
            });
        }
        
        // Validate template syntax if provided
        if (bodyTemplate) {
            try {
                templateEngine.validateTemplate(bodyTemplate);
            } catch (validationError) {
                return res.status(400).json({
                    success: false,
                    error: `Body template validation failed: ${validationError.message}`
                });
            }
        }
        
        if (subjectTemplate) {
            try {
                templateEngine.validateTemplate(subjectTemplate);
            } catch (validationError) {
                return res.status(400).json({
                    success: false,
                    error: `Subject template validation failed: ${validationError.message}`
                });
            }
        }
        
        if (htmlTemplate) {
            try {
                templateEngine.validateTemplate(htmlTemplate);
            } catch (validationError) {
                return res.status(400).json({
                    success: false,
                    error: `HTML template validation failed: ${validationError.message}`
                });
            }
        }
        
        // Build dynamic update query
        const updateFields = [];
        const updateValues = [];
        let paramIndex = 1;
        
        const allowedFields = {
            template_name: templateName,
            template_type: templateType,
            channel: channel,
            subject_template: subjectTemplate,
            body_template: bodyTemplate,
            html_template: htmlTemplate,
            variables: variables ? JSON.stringify(variables) : undefined,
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
            UPDATE notification_templates 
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
        console.error('Error updating template:', error);
        
        if (error.code === '23505') { // Unique constraint violation
            return res.status(409).json({
                success: false,
                error: 'Template name already exists for this tenant'
            });
        }
        
        res.status(500).json({
            success: false,
            error: 'Failed to update template'
        });
    }
});

// DELETE /api/templates/:id - Delete template (soft delete)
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
        
        // Check if template exists and is not a system template
        const existingQuery = `
            SELECT * FROM notification_templates 
            WHERE id = $1 AND tenant_id = $2 AND is_system_template = false
        `;
        
        const existingResult = await req.db.query(existingQuery, [id, tenantId]);
        
        if (existingResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Template not found or cannot be deleted'
            });
        }
        
        // Remove the row for real so the name can be used again (the name is unique per tenant). A template that rules
        // or queued notifications still point to is only deactivated (soft delete) so those records stay valid.
        let result;
        try {
            result = await req.db.query(
                'DELETE FROM notification_templates WHERE id = $1 AND tenant_id = $2 RETURNING id, template_name',
                [id, tenantId]
            );
        } catch (deleteError) {
            if (deleteError.code !== '23503') throw deleteError;
            // Free the name for a new template, then hide this one.
            result = await req.db.query(`
                UPDATE notification_templates
                SET is_active = false,
                    template_name = LEFT(template_name, 90) || ' (deleted ' || to_char(CURRENT_TIMESTAMP, 'YYYYMMDDHH24MISS') || ')',
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = $1 AND tenant_id = $2
                RETURNING id, template_name
            `, [id, tenantId]);
        }
        
        res.json({
            success: true,
            data: {
                id: result.rows[0].id,
                template_name: result.rows[0].template_name,
                deleted: true
            }
        });
        
    } catch (error) {
        console.error('Error deleting template:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to delete template'
        });
    }
});

// POST /api/templates/:id/test - Test template rendering
router.post('/:id/test', async (req, res) => {
    try {
        const { id } = req.params;
        const { tenantId, testData } = req.body;
        
        if (!tenantId || !testData) {
            return res.status(400).json({
                success: false,
                error: 'tenantId and testData are required'
            });
        }
        
        // Get template
        const templateQuery = `
            SELECT * FROM notification_templates 
            WHERE id = $1 AND (tenant_id = $2 OR is_system_template = true)
        `;
        
        const templateResult = await req.db.query(templateQuery, [id, tenantId]);
        
        if (templateResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Template not found'
            });
        }
        
        const template = templateResult.rows[0];
        
        // Render templates with test data
        const results = {};
        
        try {
            if (template.subject_template) {
                results.subject = templateEngine.render(template.subject_template, testData);
            }
            
            results.body = templateEngine.render(template.body_template, testData);
            
            if (template.html_template) {
                results.html = templateEngine.render(template.html_template, testData);
            }
            
            res.json({
                success: true,
                data: {
                    template_id: id,
                    template_name: template.template_name,
                    rendered: results,
                    test_data: testData
                }
            });
            
        } catch (renderError) {
            res.status(400).json({
                success: false,
                error: `Template rendering failed: ${renderError.message}`,
                template_id: id
            });
        }
        
    } catch (error) {
        console.error('Error testing template:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to test template'
        });
    }
});

// GET /api/templates/types - Get available template types
router.get('/meta/types', async (req, res) => {
    try {
        const templateTypes = [
            {
                type: 'sla_breach',
                name: 'SLA Breach Alert',
                description: 'Notifications for SLA breaches and approaching deadlines',
                variables: {
                    ticket: { id: 'string', title: 'string', priority: 'string', status: 'string', createdAt: 'datetime', slaDeadline: 'datetime' },
                    assignee: { name: 'string', email: 'string' },
                    customer: { name: 'string', email: 'string' },
                    timeRemaining: 'string',
                    ticketUrl: 'string'
                }
            },
            {
                type: 'ticket_assigned',
                name: 'Ticket Assignment',
                description: 'Notifications when tickets are assigned to users',
                variables: {
                    ticket: { id: 'string', title: 'string', priority: 'string', category: 'string', description: 'text', dueDate: 'datetime' },
                    assignee: { name: 'string', email: 'string' },
                    customer: { name: 'string', email: 'string' },
                    ticketUrl: 'string'
                }
            },
            {
                type: 'ticket_created',
                name: 'Ticket Created',
                description: 'Notifications when new tickets are created',
                variables: {
                    ticket: { id: 'string', title: 'string', priority: 'string', category: 'string', description: 'text' },
                    reporter: { name: 'string', email: 'string' },
                    customer: { name: 'string', email: 'string' },
                    ticketUrl: 'string'
                }
            },
            {
                type: 'status_changed',
                name: 'Status Changed',
                description: 'Notifications when ticket status changes',
                variables: {
                    ticket: { id: 'string', title: 'string', priority: 'string', oldStatus: 'string', newStatus: 'string' },
                    changedBy: { name: 'string', email: 'string' },
                    customer: { name: 'string', email: 'string' },
                    ticketUrl: 'string',
                    comment: 'text'
                }
            },
            {
                type: 'escalation',
                name: 'Escalation Alert',
                description: 'Notifications for ticket escalations',
                variables: {
                    ticket: { id: 'string', title: 'string', priority: 'string', escalationLevel: 'number' },
                    assignee: { name: 'string', email: 'string' },
                    manager: { name: 'string', email: 'string' },
                    customer: { name: 'string', email: 'string' },
                    ticketUrl: 'string',
                    escalationReason: 'string'
                }
            }
        ];
        
        const channels = [
            { channel: 'email', name: 'Email', description: 'Email notifications with rich HTML support' },
            { channel: 'sms', name: 'SMS', description: 'Text message notifications (160 character limit)' },
            { channel: 'in_app', name: 'In-App', description: 'Real-time notifications within the application' },
            { channel: 'webhook', name: 'Webhook', description: 'HTTP POST to external systems (Slack, Teams, etc.)' }
        ];
        
        res.json({
            success: true,
            data: {
                template_types: templateTypes,
                channels: channels
            }
        });
        
    } catch (error) {
        console.error('Error fetching template types:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch template types'
        });
    }
});

export default router;
