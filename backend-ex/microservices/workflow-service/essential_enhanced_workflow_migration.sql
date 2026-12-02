-- Essential Enhanced Workflow System Tables
-- This creates only the necessary tables for full functionality

-- Workflow system configuration table
CREATE TABLE IF NOT EXISTS workflow_system_configuration (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    enhanced_system_enabled BOOLEAN DEFAULT false,
    fallback_enabled BOOLEAN DEFAULT true,
    cache_ttl INTEGER DEFAULT 300,
    performance_monitoring_enabled BOOLEAN DEFAULT true,
    audit_level VARCHAR(20) DEFAULT 'standard',
    configuration JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(tenant_id)
);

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

-- Custom field workflow rules for advanced configuration
CREATE TABLE IF NOT EXISTS custom_field_workflow_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    workflow_id UUID NOT NULL,
    field_id UUID NOT NULL,
    rule_type VARCHAR(50) NOT NULL,
    conditions JSONB NOT NULL,
    actions JSONB NOT NULL,
    priority INTEGER DEFAULT 0,
    enabled BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    created_by UUID,
    FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_workflow_system_config_tenant 
    ON workflow_system_configuration(tenant_id);

CREATE INDEX IF NOT EXISTS idx_workflow_custom_field_cache_tenant_field 
    ON workflow_custom_field_cache(tenant_id, field_id);

CREATE INDEX IF NOT EXISTS idx_workflow_custom_field_cache_expires 
    ON workflow_custom_field_cache(expires_at);

CREATE INDEX IF NOT EXISTS idx_custom_field_workflow_rules_tenant 
    ON custom_field_workflow_rules(tenant_id);

CREATE INDEX IF NOT EXISTS idx_custom_field_workflow_rules_workflow 
    ON custom_field_workflow_rules(workflow_id);

CREATE INDEX IF NOT EXISTS idx_custom_field_workflow_rules_field 
    ON custom_field_workflow_rules(field_id);

-- Insert default configuration for existing tenant
INSERT INTO workflow_system_configuration (tenant_id, enhanced_system_enabled, fallback_enabled) 
VALUES ('10000000-0000-0000-0000-000000000001', false, true)
ON CONFLICT (tenant_id) DO NOTHING;

-- Add audit columns to existing workflow tables if they don't exist
DO $$ 
BEGIN
    -- Add custom_fields_snapshot column to workflow_executions if it doesn't exist
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'workflow_executions' 
        AND column_name = 'custom_fields_snapshot'
    ) THEN
        ALTER TABLE workflow_executions 
        ADD COLUMN custom_fields_snapshot JSONB DEFAULT '{}';
    END IF;

    -- Add enhanced_evaluation column to workflow_executions if it doesn't exist
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'workflow_executions' 
        AND column_name = 'enhanced_evaluation'
    ) THEN
        ALTER TABLE workflow_executions 
        ADD COLUMN enhanced_evaluation BOOLEAN DEFAULT false;
    END IF;
END $$;
