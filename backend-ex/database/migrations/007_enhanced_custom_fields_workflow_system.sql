-- Enhanced Custom Fields Workflow System Migration
-- Adds comprehensive support for custom fields in workflows with backup and safety features

-- Migration: 007_enhanced_custom_fields_workflow_system
-- Description: Complete custom fields workflow system with advanced management capabilities
-- Date: 2025-01-03

BEGIN;

-- =====================================================================
-- 1. ENHANCED WORKFLOW SYSTEM TABLES
-- =====================================================================

-- Add custom field conditions support to existing workflow_conditions table
-- Check if custom_field_config column exists first
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'workflow_conditions' 
        AND column_name = 'custom_field_config'
    ) THEN
        ALTER TABLE workflow_conditions 
        ADD COLUMN custom_field_config JSONB DEFAULT NULL;
    END IF;
END $$;

-- Add enhanced condition type support
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'workflow_conditions' 
        AND column_name = 'condition_type'
    ) THEN
        ALTER TABLE workflow_conditions 
        ADD COLUMN condition_type VARCHAR(50) DEFAULT 'standard';
    END IF;
END $$;

-- =====================================================================
-- 2. CUSTOM FIELD REMOVAL BACKUP SYSTEM
-- =====================================================================

-- Create backup table for safe field removal
CREATE TABLE IF NOT EXISTS custom_field_removal_backup (
    id SERIAL PRIMARY KEY,
    tenant_id UUID NOT NULL,
    field_name VARCHAR(255) NOT NULL,
    field_type VARCHAR(50) NOT NULL,
    field_config JSONB NOT NULL,
    affected_workflows JSONB NOT NULL,
    backup_data JSONB NOT NULL,
    removal_strategy VARCHAR(100) NOT NULL,
    removed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    removed_by UUID NOT NULL,
    restoration_possible BOOLEAN DEFAULT TRUE,
    backup_size_kb INTEGER DEFAULT 0,
    
    -- Constraints
    CONSTRAINT fk_custom_field_backup_tenant 
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_custom_field_backup_removed_by 
        FOREIGN KEY (removed_by) REFERENCES users(id) ON DELETE SET NULL
);

-- =====================================================================
-- 3. WORKFLOW ANALYTICS AND MONITORING
-- =====================================================================

-- Enhanced workflow execution tracking
CREATE TABLE IF NOT EXISTS workflow_execution_analytics (
    id SERIAL PRIMARY KEY,
    tenant_id UUID NOT NULL,
    workflow_id UUID NOT NULL,
    execution_id UUID NOT NULL DEFAULT gen_random_uuid(),
    ticket_id VARCHAR(50) NOT NULL,
    custom_fields_used JSONB DEFAULT '[]',
    execution_time_ms INTEGER NOT NULL,
    success BOOLEAN NOT NULL,
    error_message TEXT,
    conditions_evaluated INTEGER DEFAULT 0,
    custom_conditions_count INTEGER DEFAULT 0,
    executed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    
    -- Constraints
    CONSTRAINT fk_workflow_analytics_tenant 
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_workflow_analytics_workflow 
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
    CONSTRAINT fk_workflow_analytics_ticket 
        FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
);

-- =====================================================================
-- 4. CUSTOM FIELD USAGE TRACKING
-- =====================================================================

-- Track custom field usage across workflows
CREATE TABLE IF NOT EXISTS custom_field_workflow_usage (
    id SERIAL PRIMARY KEY,
    tenant_id UUID NOT NULL,
    field_name VARCHAR(255) NOT NULL,
    field_type VARCHAR(50) NOT NULL,
    workflow_id UUID NOT NULL,
    usage_type VARCHAR(50) NOT NULL, -- 'condition', 'trigger', 'action'
    condition_operator VARCHAR(50),
    usage_count INTEGER DEFAULT 0,
    last_used TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    
    -- Constraints
    CONSTRAINT fk_custom_field_usage_tenant 
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_custom_field_usage_workflow 
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
    
    -- Unique constraint to prevent duplicates
    UNIQUE (tenant_id, field_name, workflow_id, usage_type)
);

-- =====================================================================
-- 5. PERFORMANCE INDEXES
-- =====================================================================

-- Indexes for workflow conditions with custom fields
CREATE INDEX IF NOT EXISTS idx_workflow_conditions_custom_field_config 
ON workflow_conditions USING GIN (custom_field_config);

CREATE INDEX IF NOT EXISTS idx_workflow_conditions_condition_type 
ON workflow_conditions (condition_type);

CREATE INDEX IF NOT EXISTS idx_workflow_conditions_tenant_type 
ON workflow_conditions (tenant_id, condition_type);

-- Indexes for backup system
CREATE INDEX IF NOT EXISTS idx_custom_field_backup_tenant_field 
ON custom_field_removal_backup (tenant_id, field_name);

CREATE INDEX IF NOT EXISTS idx_custom_field_backup_removed_at 
ON custom_field_removal_backup (removed_at);

CREATE INDEX IF NOT EXISTS idx_custom_field_backup_restoration 
ON custom_field_removal_backup (restoration_possible);

-- Indexes for analytics
CREATE INDEX IF NOT EXISTS idx_workflow_analytics_tenant_workflow 
ON workflow_execution_analytics (tenant_id, workflow_id);

CREATE INDEX IF NOT EXISTS idx_workflow_analytics_executed_at 
ON workflow_execution_analytics (executed_at);

CREATE INDEX IF NOT EXISTS idx_workflow_analytics_custom_fields 
ON workflow_execution_analytics USING GIN (custom_fields_used);

CREATE INDEX IF NOT EXISTS idx_workflow_analytics_success 
ON workflow_execution_analytics (success, executed_at);

-- Indexes for usage tracking
CREATE INDEX IF NOT EXISTS idx_custom_field_usage_tenant_field 
ON custom_field_workflow_usage (tenant_id, field_name);

CREATE INDEX IF NOT EXISTS idx_custom_field_usage_last_used 
ON custom_field_workflow_usage (last_used);

CREATE INDEX IF NOT EXISTS idx_custom_field_usage_workflow 
ON custom_field_workflow_usage (workflow_id);

-- =====================================================================
-- 6. ENHANCED CUSTOM FIELDS SUPPORT
-- =====================================================================

-- Add workflow support metadata to custom_fields table if it exists
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'custom_fields') THEN
        -- Add workflow support column
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns 
            WHERE table_name = 'custom_fields' 
            AND column_name = 'workflow_enabled'
        ) THEN
            ALTER TABLE custom_fields 
            ADD COLUMN workflow_enabled BOOLEAN DEFAULT TRUE;
        END IF;
        
        -- Add workflow usage statistics
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns 
            WHERE table_name = 'custom_fields' 
            AND column_name = 'workflow_usage_count'
        ) THEN
            ALTER TABLE custom_fields 
            ADD COLUMN workflow_usage_count INTEGER DEFAULT 0;
        END IF;
        
        -- Add last workflow usage timestamp
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns 
            WHERE table_name = 'custom_fields' 
            AND column_name = 'last_workflow_usage'
        ) THEN
            ALTER TABLE custom_fields 
            ADD COLUMN last_workflow_usage TIMESTAMP WITH TIME ZONE;
        END IF;
    END IF;
END $$;

-- =====================================================================
-- 7. WORKFLOW SYSTEM ENHANCEMENT METADATA
-- =====================================================================

-- System configuration for enhanced workflow features
CREATE TABLE IF NOT EXISTS workflow_system_config (
    id SERIAL PRIMARY KEY,
    tenant_id UUID NOT NULL,
    enhanced_system_enabled BOOLEAN DEFAULT TRUE,
    custom_fields_enabled BOOLEAN DEFAULT TRUE,
    analytics_enabled BOOLEAN DEFAULT TRUE,
    backup_retention_days INTEGER DEFAULT 90,
    max_custom_conditions_per_workflow INTEGER DEFAULT 50,
    max_execution_time_ms INTEGER DEFAULT 5000,
    config_metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    
    -- Constraints
    CONSTRAINT fk_workflow_config_tenant 
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- One config per tenant
    UNIQUE (tenant_id)
);

-- =====================================================================
-- 8. DATA MIGRATION AND COMPATIBILITY
-- =====================================================================

-- Create function to migrate existing workflow conditions
CREATE OR REPLACE FUNCTION migrate_existing_workflow_conditions()
RETURNS INTEGER AS $$
DECLARE
    migration_count INTEGER := 0;
BEGIN
    -- Update existing conditions to mark as standard type
    UPDATE workflow_conditions 
    SET condition_type = 'standard'
    WHERE condition_type IS NULL;
    
    GET DIAGNOSTICS migration_count = ROW_COUNT;
    
    RETURN migration_count;
END;
$$ LANGUAGE plpgsql;

-- Run the migration for existing data
SELECT migrate_existing_workflow_conditions();

-- =====================================================================
-- 9. TRIGGER FUNCTIONS FOR ANALYTICS
-- =====================================================================

-- Function to update custom field usage statistics
CREATE OR REPLACE FUNCTION update_custom_field_usage_stats()
RETURNS TRIGGER AS $$
BEGIN
    -- Update usage count when workflow executes
    IF NEW.custom_fields_used IS NOT NULL AND jsonb_array_length(NEW.custom_fields_used) > 0 THEN
        -- Update custom_fields table usage statistics
        UPDATE custom_fields 
        SET 
            workflow_usage_count = workflow_usage_count + 1,
            last_workflow_usage = NEW.executed_at
        WHERE tenant_id = NEW.tenant_id
        AND field_name = ANY(
            SELECT jsonb_array_elements_text(NEW.custom_fields_used)
        );
        
        -- Update detailed usage tracking
        INSERT INTO custom_field_workflow_usage (
            tenant_id, field_name, field_type, workflow_id, 
            usage_type, usage_count, last_used
        )
        SELECT 
            NEW.tenant_id,
            field_name,
            cf.field_type,
            NEW.workflow_id,
            'execution',
            1,
            NEW.executed_at
        FROM jsonb_array_elements_text(NEW.custom_fields_used) AS field_name
        LEFT JOIN custom_fields cf ON cf.field_name = field_name AND cf.tenant_id = NEW.tenant_id
        ON CONFLICT (tenant_id, field_name, workflow_id, usage_type)
        DO UPDATE SET 
            usage_count = custom_field_workflow_usage.usage_count + 1,
            last_used = NEW.executed_at;
    END IF;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Create trigger for usage statistics
DROP TRIGGER IF EXISTS trigger_update_custom_field_usage_stats ON workflow_execution_analytics;
CREATE TRIGGER trigger_update_custom_field_usage_stats
    AFTER INSERT ON workflow_execution_analytics
    FOR EACH ROW
    EXECUTE FUNCTION update_custom_field_usage_stats();

-- =====================================================================
-- 10. CLEANUP AND MAINTENANCE FUNCTIONS
-- =====================================================================

-- Function to clean up old backup data
CREATE OR REPLACE FUNCTION cleanup_old_backup_data(retention_days INTEGER DEFAULT 90)
RETURNS INTEGER AS $$
DECLARE
    deleted_count INTEGER := 0;
BEGIN
    DELETE FROM custom_field_removal_backup
    WHERE removed_at < CURRENT_TIMESTAMP - INTERVAL '1 day' * retention_days;
    
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    
    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql;

-- Function to clean up old analytics data
CREATE OR REPLACE FUNCTION cleanup_old_analytics_data(retention_days INTEGER DEFAULT 365)
RETURNS INTEGER AS $$
DECLARE
    deleted_count INTEGER := 0;
BEGIN
    DELETE FROM workflow_execution_analytics
    WHERE executed_at < CURRENT_TIMESTAMP - INTERVAL '1 day' * retention_days;
    
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    
    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql;

-- =====================================================================
-- 11. SECURITY AND PERMISSIONS
-- =====================================================================

-- Row Level Security for new tables
ALTER TABLE custom_field_removal_backup ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_execution_analytics ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_field_workflow_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_system_config ENABLE ROW LEVEL SECURITY;

-- RLS Policies for tenant isolation
CREATE POLICY custom_field_backup_tenant_policy ON custom_field_removal_backup
    USING (tenant_id = current_setting('app.current_tenant')::UUID);

CREATE POLICY workflow_analytics_tenant_policy ON workflow_execution_analytics
    USING (tenant_id = current_setting('app.current_tenant')::UUID);

CREATE POLICY custom_field_usage_tenant_policy ON custom_field_workflow_usage
    USING (tenant_id = current_setting('app.current_tenant')::UUID);

CREATE POLICY workflow_config_tenant_policy ON workflow_system_config
    USING (tenant_id = current_setting('app.current_tenant')::UUID);

-- =====================================================================
-- 12. GRANT PERMISSIONS
-- =====================================================================

-- Grant permissions to application role
DO $$
BEGIN
    -- Check if role exists before granting
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_role') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON custom_field_removal_backup TO app_role;
        GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_execution_analytics TO app_role;
        GRANT SELECT, INSERT, UPDATE, DELETE ON custom_field_workflow_usage TO app_role;
        GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_system_config TO app_role;
        
        GRANT USAGE ON SEQUENCE custom_field_removal_backup_id_seq TO app_role;
        GRANT USAGE ON SEQUENCE workflow_execution_analytics_id_seq TO app_role;
        GRANT USAGE ON SEQUENCE custom_field_workflow_usage_id_seq TO app_role;
        GRANT USAGE ON SEQUENCE workflow_system_config_id_seq TO app_role;
    END IF;
END $$;

-- =====================================================================
-- MIGRATION COMPLETION
-- =====================================================================

-- (migration bookkeeping is done by scripts/run-migrations.js in the migration_history table)

-- Log successful migration
DO $$
BEGIN
    RAISE NOTICE 'Enhanced Custom Fields Workflow System migration completed successfully';
    RAISE NOTICE 'Features enabled: Custom field conditions, Analytics, Backup system, Usage tracking';
    RAISE NOTICE 'Tables created: 4 new tables with proper indexing and RLS';
    RAISE NOTICE 'Triggers created: Usage statistics automation';
    RAISE NOTICE 'Functions created: Migration, cleanup, and maintenance functions';
END $$;

COMMIT;

-- =====================================================================
-- POST-MIGRATION VERIFICATION
-- =====================================================================

-- Verify all tables exist
DO $$
DECLARE
    table_count INTEGER := 0;
BEGIN
    SELECT COUNT(*) INTO table_count
    FROM information_schema.tables
    WHERE table_name IN (
        'custom_field_removal_backup',
        'workflow_execution_analytics', 
        'custom_field_workflow_usage',
        'workflow_system_config'
    );
    
    IF table_count = 4 THEN
        RAISE NOTICE 'All 4 enhanced workflow system tables created successfully';
    ELSE
        RAISE WARNING 'Expected 4 tables, found %', table_count;
    END IF;
END $$;
