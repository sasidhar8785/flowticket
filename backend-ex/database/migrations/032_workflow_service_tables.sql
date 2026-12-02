-- Workflow-service tables that no earlier migration defines (workflow_templates, workflow_variables, trigger logs, ...).
-- Consolidated from microservices/workflow-service/{setup-workflow-tables.sql, essential_enhanced_workflow_migration.sql,
-- migrations/006_enhanced_custom_fields_support.sql}. The workflows / workflow_executions / workflow_triggers tables and
-- their extra columns are reconciled in 091_missing_columns.sql; the reporting views in those files are not
-- recreated here because they reference columns that only exist in one of the two historical designs.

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

CREATE INDEX IF NOT EXISTS idx_variables_workflow_id ON workflow_variables(workflow_id);

CREATE INDEX IF NOT EXISTS idx_templates_category ON workflow_templates(category);

CREATE INDEX IF NOT EXISTS idx_metrics_workflow_date ON workflow_metrics(workflow_id, date);

-- Custom field cache for performance optimization
CREATE TABLE IF NOT EXISTS workflow_custom_field_cache (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    field_id UUID NOT NULL,
    field_data JSONB NOT NULL,
    cached_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    expires_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() + INTERVAL '5 minutes',
    UNIQUE(tenant_id, field_id)
);

CREATE INDEX IF NOT EXISTS idx_workflow_custom_field_cache_tenant_field 
    ON workflow_custom_field_cache(tenant_id, field_id);

CREATE INDEX IF NOT EXISTS idx_workflow_custom_field_cache_expires 
    ON workflow_custom_field_cache(expires_at);

-- Enhanced Workflow System Database Schema
-- Support for custom fields workflows with comprehensive audit trail

-- Workflow trigger logs for enhanced audit trail
CREATE TABLE IF NOT EXISTS workflow_trigger_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trigger_id UUID NOT NULL,
    workflow_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    activation_time TIMESTAMP WITH TIME ZONE NOT NULL,
    trigger_data JSONB DEFAULT '{}',
    custom_fields_data JSONB DEFAULT '{}',
    execution_context JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Condition evaluation audit logs
CREATE TABLE IF NOT EXISTS workflow_condition_evaluations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    ticket_id VARCHAR(50),
    conditions JSONB NOT NULL,
    evaluation_result BOOLEAN NOT NULL,
    evaluation_details JSONB DEFAULT '[]',
    evaluated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Enhanced trigger error logging
CREATE TABLE IF NOT EXISTS workflow_trigger_errors (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trigger_id UUID,
    error_message TEXT NOT NULL,
    error_context JSONB DEFAULT '{}',
    tenant_id UUID,
    occurred_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Performance indexes
CREATE INDEX IF NOT EXISTS idx_workflow_trigger_logs_tenant_time 
    ON workflow_trigger_logs(tenant_id, activation_time DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_trigger_logs_workflow_id 
    ON workflow_trigger_logs(workflow_id);

CREATE INDEX IF NOT EXISTS idx_workflow_condition_evaluations_tenant_time 
    ON workflow_condition_evaluations(tenant_id, evaluated_at DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_condition_evaluations_ticket_id 
    ON workflow_condition_evaluations(ticket_id);

CREATE INDEX IF NOT EXISTS idx_workflow_trigger_errors_tenant_time 
    ON workflow_trigger_errors(tenant_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_trigger_errors_trigger_id 
    ON workflow_trigger_errors(trigger_id);

-- Create a scheduled job for cleanup (requires pg_cron extension)
-- SELECT cron.schedule('workflow-audit-cleanup', '0 2 * * 0', 'SELECT cleanup_workflow_audit_data(90);');

-- Workflow configuration validation table
CREATE TABLE IF NOT EXISTS workflow_configuration_validations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workflow_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    configuration JSONB NOT NULL,
    validation_result JSONB NOT NULL,
    validated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    validated_by UUID
);

CREATE INDEX IF NOT EXISTS idx_workflow_config_validations_workflow 
    ON workflow_configuration_validations(workflow_id, validated_at DESC);
