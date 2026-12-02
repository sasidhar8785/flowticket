-- =====================================================
-- Flow Ticket Verse - Notification System Schema
-- Enterprise-grade notification and alert system
-- =====================================================

-- Notification Rules Table
-- Defines when and how notifications should be sent
CREATE TABLE notification_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    rule_name VARCHAR(255) NOT NULL,
    trigger_event VARCHAR(100) NOT NULL, -- 'sla_breach', 'ticket_assigned', 'ticket_created', 'status_changed'
    conditions JSONB NOT NULL, -- { priority: ['high'], category: ['incident'], timeToBreachMinutes: 30 }
    notification_channels JSONB NOT NULL, -- ['email', 'in_app', 'sms', 'webhook']
    recipients JSONB NOT NULL, -- { users: ['assignee', 'manager'], emails: ['admin@company.com'] }
    template_id UUID,
    escalation_rules JSONB, -- Auto-escalation configuration
    is_active BOOLEAN DEFAULT TRUE,
    created_by UUID NOT NULL,
    updated_by UUID,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    -- Indexes for performance
    CONSTRAINT unique_rule_name_per_tenant UNIQUE (tenant_id, rule_name)
);

-- Notification Templates Table
-- Customizable templates for different notification types
CREATE TABLE notification_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    template_name VARCHAR(255) NOT NULL,
    template_type VARCHAR(50) NOT NULL, -- 'sla_breach', 'ticket_assigned', etc.
    channel VARCHAR(20) NOT NULL, -- 'email', 'sms', 'in_app', 'webhook'
    subject_template VARCHAR(500),
    body_template TEXT NOT NULL,
    variables JSONB, -- Available template variables with descriptions
    html_template TEXT, -- Rich HTML version for emails
    is_system_template BOOLEAN DEFAULT FALSE,
    is_active BOOLEAN DEFAULT TRUE,
    created_by UUID NOT NULL,
    updated_by UUID,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    CONSTRAINT unique_template_name_per_tenant UNIQUE (tenant_id, template_name)
);

-- Notification Queue Table
-- Queue for processing and sending notifications
CREATE TABLE notification_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    user_id UUID, -- Recipient user (null for external recipients)
    rule_id UUID REFERENCES notification_rules(id),
    template_id UUID REFERENCES notification_templates(id),
    
    -- Notification details
    notification_type VARCHAR(50) NOT NULL,
    channel VARCHAR(20) NOT NULL, -- 'email', 'in_app', 'sms', 'webhook'
    recipient VARCHAR(255) NOT NULL, -- Email, phone, user ID, webhook URL
    subject VARCHAR(255),
    message TEXT NOT NULL,
    html_message TEXT,
    template_data JSONB, -- Data for template rendering
    
    -- Delivery management
    status VARCHAR(20) DEFAULT 'pending', -- 'pending', 'processing', 'sent', 'delivered', 'failed', 'cancelled'
    priority INTEGER DEFAULT 3, -- 1=critical, 2=high, 3=normal, 4=low
    scheduled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    processing_started_at TIMESTAMP,
    sent_at TIMESTAMP,
    delivered_at TIMESTAMP,
    failed_at TIMESTAMP,
    
    -- Error handling and retries
    error_message TEXT,
    retry_count INTEGER DEFAULT 0,
    max_retries INTEGER DEFAULT 3,
    next_retry_at TIMESTAMP,
    
    -- Metadata
    source_entity_type VARCHAR(50), -- 'ticket', 'user', 'sla'
    source_entity_id UUID,
    correlation_id UUID, -- For grouping related notifications
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Notification Delivery Log Table
-- Detailed audit trail of notification delivery attempts
CREATE TABLE notification_delivery_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    notification_id UUID NOT NULL REFERENCES notification_queue(id),
    attempt_number INTEGER NOT NULL,
    status VARCHAR(20) NOT NULL, -- 'started', 'success', 'failed', 'timeout'
    
    -- Delivery details
    provider VARCHAR(50), -- 'sendgrid', 'twilio', 'internal'
    provider_message_id VARCHAR(255),
    response_code INTEGER,
    response_data JSONB,
    error_details TEXT,
    
    -- Performance metrics
    delivery_time_ms INTEGER,
    attempted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP,
    
    -- Additional metadata
    user_agent TEXT,
    ip_address INET,
    metadata JSONB
);

-- User Notification Preferences Table
-- Per-user notification preferences and settings
CREATE TABLE user_notification_preferences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    user_id UUID NOT NULL,
    
    -- Channel preferences
    email_enabled BOOLEAN DEFAULT TRUE,
    email_address VARCHAR(255),
    sms_enabled BOOLEAN DEFAULT FALSE,
    sms_number VARCHAR(20),
    in_app_enabled BOOLEAN DEFAULT TRUE,
    webhook_enabled BOOLEAN DEFAULT FALSE,
    webhook_url TEXT,
    
    -- Notification type preferences
    sla_breach_notifications BOOLEAN DEFAULT TRUE,
    ticket_assignment_notifications BOOLEAN DEFAULT TRUE,
    ticket_update_notifications BOOLEAN DEFAULT TRUE,
    system_notifications BOOLEAN DEFAULT TRUE,
    marketing_notifications BOOLEAN DEFAULT FALSE,
    
    -- Timing preferences
    quiet_hours_enabled BOOLEAN DEFAULT FALSE,
    quiet_hours_start TIME, -- e.g., '22:00:00'
    quiet_hours_end TIME,   -- e.g., '08:00:00'
    timezone VARCHAR(50) DEFAULT 'UTC',
    
    -- Frequency limits
    max_emails_per_hour INTEGER DEFAULT 10,
    max_sms_per_day INTEGER DEFAULT 5,
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    CONSTRAINT unique_user_preferences UNIQUE (tenant_id, user_id)
);

-- In-App Notifications Table
-- Store in-app notifications for users
CREATE TABLE in_app_notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    user_id UUID NOT NULL,
    notification_queue_id UUID REFERENCES notification_queue(id),
    
    -- Notification content
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    notification_type VARCHAR(50) NOT NULL,
    priority INTEGER DEFAULT 3,
    
    -- Actions
    action_url TEXT,
    action_text VARCHAR(100),
    
    -- Status
    is_read BOOLEAN DEFAULT FALSE,
    is_dismissed BOOLEAN DEFAULT FALSE,
    read_at TIMESTAMP,
    dismissed_at TIMESTAMP,
    expires_at TIMESTAMP,
    
    -- Metadata
    source_entity_type VARCHAR(50),
    source_entity_id UUID,
    icon VARCHAR(50),
    metadata JSONB,
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Notification Analytics Table
-- Track notification performance and engagement
CREATE TABLE notification_analytics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    notification_id UUID NOT NULL REFERENCES notification_queue(id),
    
    -- Engagement metrics
    opened_at TIMESTAMP,
    clicked_at TIMESTAMP,
    action_taken_at TIMESTAMP,
    action_type VARCHAR(50),
    
    -- Device/client info
    user_agent TEXT,
    device_type VARCHAR(50),
    client_ip INET,
    
    -- Performance metrics
    render_time_ms INTEGER,
    load_time_ms INTEGER,
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- =====================================================
-- INDEXES FOR PERFORMANCE
-- =====================================================

-- Notification Rules
CREATE INDEX idx_notification_rules_tenant_active ON notification_rules(tenant_id, is_active);
CREATE INDEX idx_notification_rules_trigger_event ON notification_rules(trigger_event);

-- Notification Queue
CREATE INDEX idx_notification_queue_status ON notification_queue(status);
CREATE INDEX idx_notification_queue_tenant_user ON notification_queue(tenant_id, user_id);
CREATE INDEX idx_notification_queue_scheduled ON notification_queue(scheduled_at) WHERE status = 'pending';
CREATE INDEX idx_notification_queue_retry ON notification_queue(next_retry_at) WHERE status = 'failed' AND retry_count < max_retries;
CREATE INDEX idx_notification_queue_priority ON notification_queue(priority, scheduled_at);

-- Notification Templates
CREATE INDEX idx_notification_templates_tenant_type ON notification_templates(tenant_id, template_type, is_active);

-- User Preferences
CREATE INDEX idx_user_preferences_tenant_user ON user_notification_preferences(tenant_id, user_id);

-- In-App Notifications
CREATE INDEX idx_in_app_notifications_user_unread ON in_app_notifications(tenant_id, user_id, is_read, created_at);
CREATE INDEX idx_in_app_notifications_expires ON in_app_notifications(expires_at) WHERE expires_at IS NOT NULL;

-- Delivery Log
CREATE INDEX idx_delivery_log_notification ON notification_delivery_log(notification_id, attempt_number);
CREATE INDEX idx_delivery_log_status_time ON notification_delivery_log(status, attempted_at);

-- Analytics
CREATE INDEX idx_notification_analytics_tenant_time ON notification_analytics(tenant_id, created_at);

-- =====================================================
-- FUNCTIONS AND TRIGGERS
-- =====================================================

-- Function to update timestamps
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Apply timestamp triggers
CREATE TRIGGER update_notification_rules_updated_at BEFORE UPDATE ON notification_rules FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_notification_templates_updated_at BEFORE UPDATE ON notification_templates FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_notification_queue_updated_at BEFORE UPDATE ON notification_queue FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_user_notification_preferences_updated_at BEFORE UPDATE ON user_notification_preferences FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_in_app_notifications_updated_at BEFORE UPDATE ON in_app_notifications FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- =====================================================
-- DEFAULT NOTIFICATION TEMPLATES
-- =====================================================

-- Insert system notification templates
INSERT INTO notification_templates (tenant_id, template_name, template_type, channel, subject_template, body_template, variables, is_system_template, created_by) VALUES
-- SLA Breach Email Template
('00000000-0000-0000-0000-000000000000', 'SLA Breach Alert', 'sla_breach', 'email', 
'🚨 SLA Breach Alert: {{ticket.title}}',
'Hello {{assignee.name}},

Ticket #{{ticket.id}} is approaching SLA breach in {{timeRemaining}} minutes.

Ticket Details:
- Priority: {{ticket.priority}}
- Customer: {{ticket.customer.name}}
- Created: {{ticket.createdAt}}
- SLA Deadline: {{ticket.slaDeadline}}
- Current Status: {{ticket.status}}

Please take immediate action to prevent SLA violation.

[View Ticket]({{ticketUrl}})

Best regards,
Flow Ticket Verse System',
'{"ticket": {"id": "string", "title": "string", "priority": "string", "status": "string", "createdAt": "datetime", "slaDeadline": "datetime"}, "assignee": {"name": "string", "email": "string"}, "customer": {"name": "string"}, "timeRemaining": "string", "ticketUrl": "string"}',
true, '00000000-0000-0000-0000-000000000000'),

-- Ticket Assignment Email Template
('00000000-0000-0000-0000-000000000000', 'Ticket Assignment', 'ticket_assigned', 'email',
'📋 New Ticket Assigned: {{ticket.title}}',
'Hello {{assignee.name}},

A new ticket has been assigned to you.

Ticket Details:
- Ticket ID: #{{ticket.id}}
- Title: {{ticket.title}}
- Priority: {{ticket.priority}}
- Category: {{ticket.category}}
- Customer: {{ticket.customer.name}}
- Due Date: {{ticket.dueDate}}

Description:
{{ticket.description}}

[View Ticket]({{ticketUrl}})

Best regards,
Flow Ticket Verse System',
'{"ticket": {"id": "string", "title": "string", "priority": "string", "category": "string", "description": "text", "dueDate": "datetime"}, "assignee": {"name": "string"}, "customer": {"name": "string"}, "ticketUrl": "string"}',
true, '00000000-0000-0000-0000-000000000000'),

-- In-App SLA Breach Template
('00000000-0000-0000-0000-000000000000', 'SLA Breach In-App', 'sla_breach', 'in_app',
'SLA Breach Alert',
'Ticket #{{ticket.id}} - {{ticket.title}} is approaching SLA breach in {{timeRemaining}} minutes. Priority: {{ticket.priority}}',
'{"ticket": {"id": "string", "title": "string", "priority": "string"}, "timeRemaining": "string"}',
true, '00000000-0000-0000-0000-000000000000'),

-- SMS SLA Breach Template
('00000000-0000-0000-0000-000000000000', 'SLA Breach SMS', 'sla_breach', 'sms',
NULL,
'URGENT: Ticket #{{ticket.id}} SLA breach in {{timeRemaining}}min. Priority: {{ticket.priority}}. View: {{ticketUrl}}',
'{"ticket": {"id": "string", "priority": "string"}, "timeRemaining": "string", "ticketUrl": "string"}',
true, '00000000-0000-0000-0000-000000000000')
ON CONFLICT (tenant_id, template_name) DO NOTHING;

-- =====================================================
-- COMMENTS AND DOCUMENTATION
-- =====================================================

COMMENT ON TABLE notification_rules IS 'Defines notification rules and triggers for the tenant';
COMMENT ON TABLE notification_templates IS 'Customizable notification templates with variable substitution';
COMMENT ON TABLE notification_queue IS 'Queue for processing notifications with retry logic';
COMMENT ON TABLE notification_delivery_log IS 'Audit trail of notification delivery attempts';
COMMENT ON TABLE user_notification_preferences IS 'Per-user notification preferences and settings';
COMMENT ON TABLE in_app_notifications IS 'In-app notifications displayed to users';
COMMENT ON TABLE notification_analytics IS 'Analytics and engagement tracking for notifications';
