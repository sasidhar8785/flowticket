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

-- Enhanced workflow executions table (extends existing if needed)
DO $$ 
BEGIN
    -- Add custom_fields_snapshot column if it doesn't exist
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'workflow_executions' 
        AND column_name = 'custom_fields_snapshot'
    ) THEN
        ALTER TABLE workflow_executions 
        ADD COLUMN custom_fields_snapshot JSONB DEFAULT '{}';
    END IF;
    
    -- Add evaluation_details column if it doesn't exist
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'workflow_executions' 
        AND column_name = 'evaluation_details'
    ) THEN
        ALTER TABLE workflow_executions 
        ADD COLUMN evaluation_details JSONB DEFAULT '{}';
    END IF;
    
    -- Add enhanced_features column if it doesn't exist
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'workflow_executions' 
        AND column_name = 'enhanced_features'
    ) THEN
        ALTER TABLE workflow_executions 
        ADD COLUMN enhanced_features JSONB DEFAULT '{}';
    END IF;
END $$;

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

-- Partitioning for performance (optional, for high-volume environments)
-- This creates monthly partitions for audit tables

-- Function to create partition tables
CREATE OR REPLACE FUNCTION create_monthly_partition(
    table_name TEXT,
    start_date DATE
) RETURNS TEXT AS $$
DECLARE
    partition_name TEXT;
    end_date DATE;
BEGIN
    partition_name := table_name || '_' || to_char(start_date, 'YYYY_MM');
    end_date := start_date + INTERVAL '1 month';
    
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I PARTITION OF %I
                   FOR VALUES FROM (%L) TO (%L)',
                   partition_name, table_name, start_date, end_date);
    
    RETURN partition_name;
END;
$$ LANGUAGE plpgsql;

-- Example usage (uncomment if you want partitioning):
-- SELECT create_monthly_partition('workflow_trigger_logs', '2025-01-01'::DATE);
-- SELECT create_monthly_partition('workflow_condition_evaluations', '2025-01-01'::DATE);

-- Data retention policy function
CREATE OR REPLACE FUNCTION cleanup_workflow_audit_data(
    retention_days INTEGER DEFAULT 90
) RETURNS INTEGER AS $$
DECLARE
    cutoff_date TIMESTAMP WITH TIME ZONE;
    deleted_count INTEGER := 0;
BEGIN
    cutoff_date := CURRENT_TIMESTAMP - (retention_days || ' days')::INTERVAL;
    
    -- Clean up trigger logs
    DELETE FROM workflow_trigger_logs 
    WHERE activation_time < cutoff_date;
    
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    
    -- Clean up condition evaluations
    DELETE FROM workflow_condition_evaluations 
    WHERE evaluated_at < cutoff_date;
    
    GET DIAGNOSTICS deleted_count = deleted_count + ROW_COUNT;
    
    -- Clean up error logs (keep errors longer - 6 months)
    DELETE FROM workflow_trigger_errors 
    WHERE occurred_at < (CURRENT_TIMESTAMP - '6 months'::INTERVAL);
    
    GET DIAGNOSTICS deleted_count = deleted_count + ROW_COUNT;
    
    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql;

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

-- Custom field usage analytics
CREATE TABLE IF NOT EXISTS custom_field_workflow_usage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    field_key VARCHAR(255) NOT NULL,
    workflow_id UUID NOT NULL,
    usage_type VARCHAR(50) NOT NULL, -- 'condition', 'action', 'both'
    first_used TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_used TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    usage_count INTEGER DEFAULT 1,
    UNIQUE(tenant_id, field_key, workflow_id)
);

CREATE INDEX IF NOT EXISTS idx_custom_field_usage_tenant_field 
    ON custom_field_workflow_usage(tenant_id, field_key);

CREATE INDEX IF NOT EXISTS idx_custom_field_usage_workflow 
    ON custom_field_workflow_usage(workflow_id);

-- Update function for usage tracking
CREATE OR REPLACE FUNCTION update_custom_field_usage(
    p_tenant_id UUID,
    p_field_key VARCHAR,
    p_workflow_id UUID,
    p_usage_type VARCHAR
) RETURNS VOID AS $$
BEGIN
    INSERT INTO custom_field_workflow_usage (
        tenant_id, field_key, workflow_id, usage_type
    ) VALUES (
        p_tenant_id, p_field_key, p_workflow_id, p_usage_type
    )
    ON CONFLICT (tenant_id, field_key, workflow_id) 
    DO UPDATE SET 
        last_used = CURRENT_TIMESTAMP,
        usage_count = custom_field_workflow_usage.usage_count + 1,
        usage_type = CASE 
            WHEN custom_field_workflow_usage.usage_type != p_usage_type 
            THEN 'both' 
            ELSE custom_field_workflow_usage.usage_type 
        END;
END;
$$ LANGUAGE plpgsql;

-- Performance monitoring view
CREATE OR REPLACE VIEW workflow_performance_summary AS
SELECT 
    w.id as workflow_id,
    w.name as workflow_name,
    w.tenant_id,
    COUNT(we.id) as total_executions,
    COUNT(CASE WHEN we.status = 'completed' THEN 1 END) as successful_executions,
    COUNT(CASE WHEN we.status = 'failed' THEN 1 END) as failed_executions,
    AVG(EXTRACT(EPOCH FROM (we.completed_at - we.started_at))) as avg_execution_time_seconds,
    COUNT(CASE WHEN we.enhanced_features->>'customFieldsSupported' = 'true' THEN 1 END) as enhanced_executions,
    MAX(we.completed_at) as last_execution
FROM workflows w
LEFT JOIN workflow_executions we ON w.id = we.workflow_id
WHERE w.is_active = true
GROUP BY w.id, w.name, w.tenant_id;

-- Custom fields usage summary view
CREATE OR REPLACE VIEW custom_field_usage_summary AS
SELECT 
    cf.tenant_id,
    cf.field_key,
    cf.name as field_name,
    cf.field_type,
    COUNT(DISTINCT cfu.workflow_id) as workflows_using_field,
    SUM(cfu.usage_count) as total_usage_count,
    MAX(cfu.last_used) as last_used
FROM dynamic_custom_fields cf
LEFT JOIN custom_field_workflow_usage cfu ON cf.tenant_id = cfu.tenant_id AND cf.field_key = cfu.field_key
GROUP BY cf.tenant_id, cf.field_key, cf.name, cf.field_type;

-- Grant necessary permissions
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_trigger_logs TO workflow_service;
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_condition_evaluations TO workflow_service;
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_trigger_errors TO workflow_service;
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_configuration_validations TO workflow_service;
GRANT SELECT, INSERT, UPDATE, DELETE ON custom_field_workflow_usage TO workflow_service;
GRANT SELECT ON workflow_performance_summary TO workflow_service;
GRANT SELECT ON custom_field_usage_summary TO workflow_service;

-- Update updated_at triggers
CREATE TRIGGER update_workflow_trigger_logs_updated_at 
    BEFORE UPDATE ON workflow_trigger_logs 
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_workflow_condition_evaluations_updated_at 
    BEFORE UPDATE ON workflow_condition_evaluations 
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_workflow_trigger_errors_updated_at 
    BEFORE UPDATE ON workflow_trigger_errors 
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Create custom field removal backup table for safe field management
CREATE TABLE IF NOT EXISTS custom_field_removal_backup (
    id SERIAL PRIMARY KEY,
    tenant_id UUID NOT NULL,
    field_name VARCHAR(255) NOT NULL,
    field_definition JSONB,
    backup_data JSONB,
    migration_strategy VARCHAR(50),
    removal_date TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    restored_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Add indexes for the backup table
CREATE INDEX IF NOT EXISTS idx_custom_field_removal_backup_tenant_field 
ON custom_field_removal_backup(tenant_id, field_name);

-- Add tenant isolation constraint for backup table
ALTER TABLE custom_field_removal_backup 
ADD CONSTRAINT chk_custom_field_removal_backup_tenant_not_null 
CHECK (tenant_id IS NOT NULL);

-- Add comments for the backup table
COMMENT ON TABLE custom_field_removal_backup IS 'Backup storage for removed custom fields with restoration capability';

COMMIT;
