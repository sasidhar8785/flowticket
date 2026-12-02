-- =====================================================
-- Flow Ticket Verse - Notification System Schema Update
-- Extends existing notification system with enterprise features
-- =====================================================

-- First, let's check if we need to add missing columns to existing tables

-- Add missing columns to notification_templates
DO $$ 
BEGIN
    -- Add template_name column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_templates' AND column_name='template_name') THEN
        ALTER TABLE notification_templates ADD COLUMN template_name VARCHAR(255);
        UPDATE notification_templates SET template_name = name WHERE template_name IS NULL;
        ALTER TABLE notification_templates ALTER COLUMN template_name SET NOT NULL;
    END IF;

    -- Add template_type column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_templates' AND column_name='template_type') THEN
        ALTER TABLE notification_templates ADD COLUMN template_type VARCHAR(50);
        UPDATE notification_templates SET template_type = type WHERE template_type IS NULL;
        ALTER TABLE notification_templates ALTER COLUMN template_type SET NOT NULL;
    END IF;

    -- Add channel column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_templates' AND column_name='channel') THEN
        ALTER TABLE notification_templates ADD COLUMN channel VARCHAR(20) DEFAULT 'email';
        UPDATE notification_templates SET channel = type WHERE channel IS NULL OR channel = 'email';
        ALTER TABLE notification_templates ALTER COLUMN channel SET NOT NULL;
    END IF;

    -- Add subject_template column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_templates' AND column_name='subject_template') THEN
        ALTER TABLE notification_templates ADD COLUMN subject_template VARCHAR(500);
        UPDATE notification_templates SET subject_template = subject WHERE subject_template IS NULL;
    END IF;

    -- Add body_template column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_templates' AND column_name='body_template') THEN
        ALTER TABLE notification_templates ADD COLUMN body_template TEXT;
        UPDATE notification_templates SET body_template = body WHERE body_template IS NULL;
        ALTER TABLE notification_templates ALTER COLUMN body_template SET NOT NULL;
    END IF;

    -- Add html_template column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_templates' AND column_name='html_template') THEN
        ALTER TABLE notification_templates ADD COLUMN html_template TEXT;
    END IF;

    -- Add is_system_template column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_templates' AND column_name='is_system_template') THEN
        ALTER TABLE notification_templates ADD COLUMN is_system_template BOOLEAN DEFAULT FALSE;
    END IF;

    -- Add created_by column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_templates' AND column_name='created_by') THEN
        ALTER TABLE notification_templates ADD COLUMN created_by UUID;
    END IF;

    -- Add updated_by column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_templates' AND column_name='updated_by') THEN
        ALTER TABLE notification_templates ADD COLUMN updated_by UUID;
    END IF;
END $$;

-- Add missing columns to notification_queue
DO $$
BEGIN
    -- Add tenant_id column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='tenant_id') THEN
        ALTER TABLE notification_queue ADD COLUMN tenant_id UUID;
        -- Set a default value for existing records (you may need to update this)
        UPDATE notification_queue SET tenant_id = '10000000-0000-0000-0000-000000000001' WHERE tenant_id IS NULL;
        ALTER TABLE notification_queue ALTER COLUMN tenant_id SET NOT NULL;
    END IF;

    -- Add user_id column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='user_id') THEN
        ALTER TABLE notification_queue ADD COLUMN user_id UUID;
    END IF;

    -- Add rule_id column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='rule_id') THEN
        ALTER TABLE notification_queue ADD COLUMN rule_id UUID;
    END IF;

    -- Add notification_type column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='notification_type') THEN
        ALTER TABLE notification_queue ADD COLUMN notification_type VARCHAR(50) DEFAULT 'general';
        ALTER TABLE notification_queue ALTER COLUMN notification_type SET NOT NULL;
    END IF;

    -- Add channel column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='channel') THEN
        ALTER TABLE notification_queue ADD COLUMN channel VARCHAR(20) DEFAULT 'email';
        ALTER TABLE notification_queue ALTER COLUMN channel SET NOT NULL;
    END IF;

    -- Add subject column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='subject') THEN
        ALTER TABLE notification_queue ADD COLUMN subject VARCHAR(255);
    END IF;

    -- Add message column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='message') THEN
        ALTER TABLE notification_queue ADD COLUMN message TEXT;
    END IF;

    -- Add html_message column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='html_message') THEN
        ALTER TABLE notification_queue ADD COLUMN html_message TEXT;
    END IF;

    -- Add template_data column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='template_data') THEN
        ALTER TABLE notification_queue ADD COLUMN template_data JSONB;
        UPDATE notification_queue SET template_data = variables WHERE template_data IS NULL;
    END IF;

    -- Add priority column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='priority') THEN
        ALTER TABLE notification_queue ADD COLUMN priority INTEGER DEFAULT 3;
    END IF;

    -- Add processing_started_at column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='processing_started_at') THEN
        ALTER TABLE notification_queue ADD COLUMN processing_started_at TIMESTAMP;
    END IF;

    -- Add delivered_at column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='delivered_at') THEN
        ALTER TABLE notification_queue ADD COLUMN delivered_at TIMESTAMP;
    END IF;

    -- Add failed_at column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='failed_at') THEN
        ALTER TABLE notification_queue ADD COLUMN failed_at TIMESTAMP;
    END IF;

    -- Add retry_count column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='retry_count') THEN
        ALTER TABLE notification_queue ADD COLUMN retry_count INTEGER DEFAULT 0;
        UPDATE notification_queue SET retry_count = attempts WHERE retry_count = 0;
    END IF;

    -- Add max_retries column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='max_retries') THEN
        ALTER TABLE notification_queue ADD COLUMN max_retries INTEGER DEFAULT 3;
        UPDATE notification_queue SET max_retries = max_attempts WHERE max_retries = 3;
    END IF;

    -- Add next_retry_at column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='next_retry_at') THEN
        ALTER TABLE notification_queue ADD COLUMN next_retry_at TIMESTAMP;
    END IF;

    -- Add source_entity_type column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='source_entity_type') THEN
        ALTER TABLE notification_queue ADD COLUMN source_entity_type VARCHAR(50);
    END IF;

    -- Add source_entity_id column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='source_entity_id') THEN
        ALTER TABLE notification_queue ADD COLUMN source_entity_id UUID;
    END IF;

    -- Add correlation_id column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_queue' AND column_name='correlation_id') THEN
        ALTER TABLE notification_queue ADD COLUMN correlation_id UUID;
    END IF;
END $$;

-- Create notification_rules table if it doesn't exist
CREATE TABLE IF NOT EXISTS notification_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    rule_name VARCHAR(255) NOT NULL,
    trigger_event VARCHAR(100) NOT NULL,
    conditions JSONB NOT NULL,
    notification_channels JSONB NOT NULL,
    recipients JSONB NOT NULL,
    template_id UUID,
    escalation_rules JSONB,
    is_active BOOLEAN DEFAULT TRUE,
    created_by UUID NOT NULL,
    updated_by UUID,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    CONSTRAINT unique_rule_name_per_tenant UNIQUE (tenant_id, rule_name)
);

-- Create user_notification_preferences table if it doesn't exist
CREATE TABLE IF NOT EXISTS user_notification_preferences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    user_id UUID NOT NULL,
    
    email_enabled BOOLEAN DEFAULT TRUE,
    email_address VARCHAR(255),
    sms_enabled BOOLEAN DEFAULT FALSE,
    sms_number VARCHAR(20),
    in_app_enabled BOOLEAN DEFAULT TRUE,
    webhook_enabled BOOLEAN DEFAULT FALSE,
    webhook_url TEXT,
    
    sla_breach_notifications BOOLEAN DEFAULT TRUE,
    ticket_assignment_notifications BOOLEAN DEFAULT TRUE,
    ticket_update_notifications BOOLEAN DEFAULT TRUE,
    system_notifications BOOLEAN DEFAULT TRUE,
    marketing_notifications BOOLEAN DEFAULT FALSE,
    
    quiet_hours_enabled BOOLEAN DEFAULT FALSE,
    quiet_hours_start TIME,
    quiet_hours_end TIME,
    timezone VARCHAR(50) DEFAULT 'UTC',
    
    max_emails_per_hour INTEGER DEFAULT 10,
    max_sms_per_day INTEGER DEFAULT 5,
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    CONSTRAINT unique_user_preferences UNIQUE (tenant_id, user_id)
);

-- Update notification_delivery_log table structure if needed
DO $$
BEGIN
    -- Add provider column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_delivery_log' AND column_name='provider') THEN
        ALTER TABLE notification_delivery_log ADD COLUMN provider VARCHAR(50);
    END IF;

    -- Add provider_message_id column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_delivery_log' AND column_name='provider_message_id') THEN
        ALTER TABLE notification_delivery_log ADD COLUMN provider_message_id VARCHAR(255);
    END IF;

    -- Add response_code column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_delivery_log' AND column_name='response_code') THEN
        ALTER TABLE notification_delivery_log ADD COLUMN response_code INTEGER;
    END IF;

    -- Add error_details column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_delivery_log' AND column_name='error_details') THEN
        ALTER TABLE notification_delivery_log ADD COLUMN error_details TEXT;
    END IF;

    -- Add completed_at column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_delivery_log' AND column_name='completed_at') THEN
        ALTER TABLE notification_delivery_log ADD COLUMN completed_at TIMESTAMP;
    END IF;

    -- Add user_agent column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_delivery_log' AND column_name='user_agent') THEN
        ALTER TABLE notification_delivery_log ADD COLUMN user_agent TEXT;
    END IF;

    -- Add ip_address column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_delivery_log' AND column_name='ip_address') THEN
        ALTER TABLE notification_delivery_log ADD COLUMN ip_address INET;
    END IF;

    -- Add metadata column if it doesn't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_delivery_log' AND column_name='metadata') THEN
        ALTER TABLE notification_delivery_log ADD COLUMN metadata JSONB;
    END IF;
END $$;

-- Add missing indexes
CREATE INDEX IF NOT EXISTS idx_notification_rules_tenant_active ON notification_rules(tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_notification_rules_trigger_event ON notification_rules(trigger_event);

CREATE INDEX IF NOT EXISTS idx_notification_queue_tenant_user ON notification_queue(tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_notification_queue_retry ON notification_queue(next_retry_at) WHERE status = 'failed';
CREATE INDEX IF NOT EXISTS idx_notification_queue_priority ON notification_queue(priority, scheduled_at);

CREATE INDEX IF NOT EXISTS idx_notification_templates_tenant_type ON notification_templates(tenant_id, template_type, is_active);
CREATE INDEX IF NOT EXISTS idx_user_preferences_tenant_user ON user_notification_preferences(tenant_id, user_id);

-- Add foreign key constraints if they don't exist
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.table_constraints WHERE constraint_name = 'notification_rules_template_id_fkey') THEN
        ALTER TABLE notification_rules ADD CONSTRAINT notification_rules_template_id_fkey 
        FOREIGN KEY (template_id) REFERENCES notification_templates(id);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.table_constraints WHERE constraint_name = 'notification_queue_rule_id_fkey') THEN
        ALTER TABLE notification_queue ADD CONSTRAINT notification_queue_rule_id_fkey 
        FOREIGN KEY (rule_id) REFERENCES notification_rules(id);
    END IF;
END $$;

-- Create triggers for updated_at columns
DROP TRIGGER IF EXISTS update_notification_rules_updated_at ON notification_rules;
CREATE TRIGGER update_notification_rules_updated_at
    BEFORE UPDATE ON notification_rules
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_user_notification_preferences_updated_at ON user_notification_preferences;
CREATE TRIGGER update_user_notification_preferences_updated_at
    BEFORE UPDATE ON user_notification_preferences
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Insert default system notification templates
INSERT INTO notification_templates (
    tenant_id, template_name, template_type, channel, 
    subject_template, body_template, is_system_template, created_by
) VALUES
-- SLA Breach Email Template
('00000000-0000-0000-0000-000000000000', 'SLA Breach Alert', 'sla_breach', 'email', 
'🚨 SLA Breach Alert: {{ticket.title}}',
'Hello {{assignee.name}},

Ticket #{{ticket.id}} is approaching SLA breach in {{timeRemaining}} minutes.

Ticket Details:
- Priority: {{ticket.priority}}
- Customer: {{customer.name}}
- Created: {{ticket.createdAt}}
- SLA Deadline: {{ticket.slaDeadline}}
- Current Status: {{ticket.status}}

Please take immediate action to prevent SLA violation.

[View Ticket]({{ticketUrl}})

Best regards,
Flow Ticket Verse System',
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
- Customer: {{customer.name}}
- Due Date: {{ticket.dueDate}}

Description:
{{ticket.description}}

[View Ticket]({{ticketUrl}})

Best regards,
Flow Ticket Verse System',
true, '00000000-0000-0000-0000-000000000000'),

-- In-App SLA Breach Template
('00000000-0000-0000-0000-000000000000', 'SLA Breach In-App', 'sla_breach', 'in_app',
'SLA Breach Alert',
'Ticket #{{ticket.id}} - {{ticket.title}} is approaching SLA breach in {{timeRemaining}} minutes. Priority: {{ticket.priority}}',
true, '00000000-0000-0000-0000-000000000000'),

-- SMS SLA Breach Template
('00000000-0000-0000-0000-000000000000', 'SLA Breach SMS', 'sla_breach', 'sms',
NULL,
'URGENT: Ticket #{{ticket.id}} SLA breach in {{timeRemaining}}min. Priority: {{ticket.priority}}. View: {{ticketUrl}}',
true, '00000000-0000-0000-0000-000000000000')
ON CONFLICT (tenant_id, template_name) DO NOTHING;

-- Add comments
COMMENT ON TABLE notification_rules IS 'Defines notification rules and triggers for tenants';
COMMENT ON TABLE user_notification_preferences IS 'Per-user notification preferences and settings';

-- Update existing comments
COMMENT ON TABLE notification_templates IS 'Customizable notification templates with variable substitution';
COMMENT ON TABLE notification_queue IS 'Queue for processing notifications with retry logic';

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO flowticket;

-- Final success message
DO $$
BEGIN
    RAISE NOTICE 'Notification system schema updated successfully!';
END $$;
