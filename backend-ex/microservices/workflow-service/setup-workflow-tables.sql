-- Advanced Workflow System Database Schema
-- Created: 2025-08-29
-- Purpose: Complete workflow management with triggers, executions, and monitoring

-- Main workflows table
CREATE TABLE IF NOT EXISTS workflows (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    definition JSONB NOT NULL, -- Complete workflow definition with nodes and connections
    status VARCHAR(50) DEFAULT 'draft', -- draft, active, inactive, archived
    version INTEGER DEFAULT 1,
    tags TEXT[], -- For categorization and filtering
    created_by VARCHAR(255) NOT NULL,
    updated_by VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    -- Indexes for performance
    CONSTRAINT workflows_status_check CHECK (status IN ('draft', 'active', 'inactive', 'archived'))
);

-- Workflow executions
CREATE TABLE IF NOT EXISTS workflow_executions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL,
    trigger_type VARCHAR(100) NOT NULL, -- manual, schedule, webhook, email, file, database
    trigger_data JSONB, -- Data that triggered the execution
    status VARCHAR(50) DEFAULT 'running', -- running, completed, failed, cancelled, paused
    input_data JSONB, -- Initial input data
    output_data JSONB, -- Final output data
    current_node_id VARCHAR(255), -- Currently executing node
    execution_path TEXT[], -- Array of executed node IDs
    error_message TEXT,
    triggered_by VARCHAR(255) DEFAULT 'system', -- User or system that triggered execution
    retry_count INTEGER DEFAULT 0,
    max_retries INTEGER DEFAULT 3,
    started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP,
    duration_ms INTEGER, -- Execution duration in milliseconds
    
    -- Indexes for performance
    CONSTRAINT executions_status_check CHECK (status IN ('running', 'completed', 'failed', 'cancelled', 'paused'))
);

-- Workflow execution steps (detailed step-by-step tracking)
CREATE TABLE IF NOT EXISTS workflow_execution_steps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    execution_id UUID NOT NULL REFERENCES workflow_executions(id) ON DELETE CASCADE,
    step_type VARCHAR(100) NOT NULL, -- trigger, condition, action, notification, delay
    step_name VARCHAR(255) NOT NULL,
    step_order INTEGER NOT NULL,
    status VARCHAR(50) DEFAULT 'pending', -- pending, running, completed, failed, skipped
    input_data JSONB,
    output_data JSONB,
    error_message TEXT,
    started_at TIMESTAMP,
    completed_at TIMESTAMP,
    duration_ms INTEGER,
    
    CONSTRAINT execution_steps_status_check CHECK (status IN ('pending', 'running', 'completed', 'failed', 'skipped'))
);

-- Detailed execution logs for each step
CREATE TABLE IF NOT EXISTS workflow_execution_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    step_id UUID NOT NULL REFERENCES workflow_execution_steps(id) ON DELETE CASCADE,
    level VARCHAR(20) NOT NULL, -- info, warn, error, debug
    message TEXT NOT NULL,
    data JSONB, -- Additional structured data
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    CONSTRAINT execution_logs_level_check CHECK (level IN ('info', 'warn', 'error', 'debug'))
);

-- Update the old workflow_execution_logs structure for compatibility
-- Detailed execution logs for each node (legacy compatibility)
CREATE TABLE IF NOT EXISTS workflow_execution_logs_legacy (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    execution_id UUID NOT NULL REFERENCES workflow_executions(id) ON DELETE CASCADE,
    node_id VARCHAR(255) NOT NULL,
    node_type VARCHAR(100) NOT NULL, -- trigger, action, condition, etc.
    status VARCHAR(50) NOT NULL, -- running, completed, failed, skipped
    input_data JSONB,
    output_data JSONB,
    error_message TEXT,
    duration_ms INTEGER,
    timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    -- Indexes for performance
    CONSTRAINT logs_status_check CHECK (status IN ('running', 'completed', 'failed', 'skipped'))
);

-- Workflow triggers configuration
CREATE TABLE IF NOT EXISTS workflow_triggers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL,
    trigger_type VARCHAR(100) NOT NULL, -- schedule, webhook, email, file, database
    trigger_name VARCHAR(255) NOT NULL,
    configuration JSONB NOT NULL, -- Trigger-specific configuration
    status VARCHAR(50) DEFAULT 'active', -- active, inactive, error
    last_triggered TIMESTAMP,
    next_trigger TIMESTAMP, -- For scheduled triggers
    trigger_count INTEGER DEFAULT 0,
    error_count INTEGER DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    -- Indexes for performance
    CONSTRAINT triggers_status_check CHECK (status IN ('active', 'inactive', 'error'))
);

-- Workflow variables for dynamic data
CREATE TABLE IF NOT EXISTS workflow_variables (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL,
    variable_name VARCHAR(255) NOT NULL,
    variable_type VARCHAR(50) NOT NULL, -- string, number, boolean, object, array
    default_value JSONB,
    description TEXT,
    is_required BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    -- Unique constraint for variable names per workflow
    UNIQUE(workflow_id, variable_name)
);

-- Workflow templates for reusability
CREATE TABLE IF NOT EXISTS workflow_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(100), -- automation, notification, integration, etc.
    template_definition JSONB NOT NULL,
    is_global BOOLEAN DEFAULT FALSE, -- Available to all tenants
    created_by VARCHAR(255) NOT NULL,
    usage_count INTEGER DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Workflow execution metrics for monitoring
CREATE TABLE IF NOT EXISTS workflow_metrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL,
    date DATE NOT NULL,
    total_executions INTEGER DEFAULT 0,
    successful_executions INTEGER DEFAULT 0,
    failed_executions INTEGER DEFAULT 0,
    avg_duration_ms INTEGER DEFAULT 0,
    total_duration_ms BIGINT DEFAULT 0,
    
    -- Unique constraint for one record per workflow per day
    UNIQUE(workflow_id, date)
);

-- Create indexes for better performance
CREATE INDEX IF NOT EXISTS idx_workflows_tenant_id ON workflows(tenant_id);
CREATE INDEX IF NOT EXISTS idx_workflows_status ON workflows(status);
CREATE INDEX IF NOT EXISTS idx_workflows_created_at ON workflows(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_executions_workflow_id ON workflow_executions(workflow_id);
CREATE INDEX IF NOT EXISTS idx_executions_tenant_id ON workflow_executions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_executions_status ON workflow_executions(status);
CREATE INDEX IF NOT EXISTS idx_executions_started_at ON workflow_executions(started_at DESC);

CREATE INDEX IF NOT EXISTS idx_logs_execution_id ON workflow_execution_logs(execution_id);
CREATE INDEX IF NOT EXISTS idx_logs_node_id ON workflow_execution_logs(node_id);
CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON workflow_execution_logs(timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_triggers_workflow_id ON workflow_triggers(workflow_id);
CREATE INDEX IF NOT EXISTS idx_triggers_tenant_id ON workflow_triggers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_triggers_type ON workflow_triggers(trigger_type);
CREATE INDEX IF NOT EXISTS idx_triggers_status ON workflow_triggers(status);
CREATE INDEX IF NOT EXISTS idx_triggers_next_trigger ON workflow_triggers(next_trigger);

CREATE INDEX IF NOT EXISTS idx_variables_workflow_id ON workflow_variables(workflow_id);
CREATE INDEX IF NOT EXISTS idx_templates_category ON workflow_templates(category);
CREATE INDEX IF NOT EXISTS idx_metrics_workflow_date ON workflow_metrics(workflow_id, date);

-- Add some sample workflow templates
INSERT INTO workflow_templates (name, description, category, template_definition, is_global, created_by) VALUES
(
    'Ticket Assignment Automation',
    'Automatically assign tickets based on priority and team availability',
    'automation',
    '{
        "nodes": [
            {
                "id": "start",
                "type": "start",
                "position": {"x": 100, "y": 100},
                "data": {"label": "Start"}
            },
            {
                "id": "trigger",
                "type": "trigger",
                "position": {"x": 100, "y": 200},
                "data": {
                    "label": "New Ticket",
                    "triggerType": "webhook",
                    "configuration": {"endpoint": "/webhooks/new-ticket"}
                }
            },
            {
                "id": "condition",
                "type": "condition",
                "position": {"x": 100, "y": 300},
                "data": {
                    "label": "Check Priority",
                    "condition": "ticket.priority === \"high\"",
                    "trueLabel": "High Priority",
                    "falseLabel": "Normal Priority"
                }
            },
            {
                "id": "assign-urgent",
                "type": "action",
                "position": {"x": 50, "y": 400},
                "data": {
                    "label": "Assign to Senior Team",
                    "actionType": "database",
                    "configuration": {
                        "query": "UPDATE tickets SET assigned_team = \"senior\" WHERE id = {{ticket.id}}"
                    }
                }
            },
            {
                "id": "assign-normal",
                "type": "action",
                "position": {"x": 250, "y": 400},
                "data": {
                    "label": "Assign to General Team",
                    "actionType": "database",
                    "configuration": {
                        "query": "UPDATE tickets SET assigned_team = \"general\" WHERE id = {{ticket.id}}"
                    }
                }
            }
        ],
        "edges": [
            {"id": "e1", "source": "start", "target": "trigger"},
            {"id": "e2", "source": "trigger", "target": "condition"},
            {"id": "e3", "source": "condition", "target": "assign-urgent", "sourceHandle": "true"},
            {"id": "e4", "source": "condition", "target": "assign-normal", "sourceHandle": "false"}
        ]
    }',
    true,
    'system'
),
(
    'Email Notification Workflow',
    'Send email notifications for important events',
    'notification',
    '{
        "nodes": [
            {
                "id": "start",
                "type": "start",
                "position": {"x": 100, "y": 100},
                "data": {"label": "Start"}
            },
            {
                "id": "trigger",
                "type": "trigger",
                "position": {"x": 100, "y": 200},
                "data": {
                    "label": "Schedule Trigger",
                    "triggerType": "schedule",
                    "configuration": {"cron": "0 9 * * MON"}
                }
            },
            {
                "id": "email",
                "type": "action",
                "position": {"x": 100, "y": 300},
                "data": {
                    "label": "Send Weekly Report",
                    "actionType": "email",
                    "configuration": {
                        "to": "team@company.com",
                        "subject": "Weekly Ticket Report",
                        "template": "weekly-report"
                    }
                }
            }
        ],
        "edges": [
            {"id": "e1", "source": "start", "target": "trigger"},
            {"id": "e2", "source": "trigger", "target": "email"}
        ]
    }',
    true,
    'system'
);

-- Add workflow statistics view for easier querying
CREATE OR REPLACE VIEW workflow_stats AS
SELECT 
    w.id,
    w.name,
    w.tenant_id,
    w.status,
    COUNT(we.id) as total_executions,
    COUNT(CASE WHEN we.status = 'completed' THEN 1 END) as successful_executions,
    COUNT(CASE WHEN we.status = 'failed' THEN 1 END) as failed_executions,
    AVG(we.duration_ms) as avg_duration_ms,
    MAX(we.started_at) as last_execution,
    COUNT(wt.id) as active_triggers
FROM workflows w
LEFT JOIN workflow_executions we ON w.id = we.workflow_id
LEFT JOIN workflow_triggers wt ON w.id = wt.workflow_id AND wt.status = 'active'
GROUP BY w.id, w.name, w.tenant_id, w.status;

COMMENT ON TABLE workflows IS 'Main workflows configuration and definitions';
COMMENT ON TABLE workflow_executions IS 'Individual workflow execution instances';
COMMENT ON TABLE workflow_execution_logs IS 'Detailed logs for each node execution';
COMMENT ON TABLE workflow_triggers IS 'Trigger configurations for automatic workflow execution';
COMMENT ON TABLE workflow_variables IS 'Workflow variables for dynamic data handling';
COMMENT ON TABLE workflow_templates IS 'Reusable workflow templates';
COMMENT ON TABLE workflow_metrics IS 'Daily execution metrics for monitoring';
