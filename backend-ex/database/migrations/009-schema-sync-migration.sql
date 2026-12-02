-- Safe Database Schema Migration Script
-- Version: 2.0.0
-- Purpose: Migrate existing database to match current production schema
-- Warning: Test this script on a backup before running on production

BEGIN;

-- =====================================================================
-- ENUM TYPES (CREATE IF NOT EXISTS)
-- =====================================================================

DO $$
BEGIN
    -- Check and create user_role enum
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_role') THEN
        CREATE TYPE user_role AS ENUM ('global_admin', 'tenant_admin', 'agent', 'viewer');
    END IF;

    -- Check and create ticket_status enum
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ticket_status') THEN
        CREATE TYPE ticket_status AS ENUM ('open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled', 'deleted');
    END IF;

    -- Check and create ticket_priority enum
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ticket_priority') THEN
        CREATE TYPE ticket_priority AS ENUM ('low', 'medium', 'high', 'critical');
    END IF;

    -- Check and create custom_field_type enum
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'custom_field_type') THEN
        CREATE TYPE custom_field_type AS ENUM ('text', 'textarea', 'number', 'select', 'multi_select', 'date', 'datetime', 'boolean', 'email', 'url');
    END IF;

    -- Check and create workflow_trigger_type enum
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'workflow_trigger_type') THEN
        CREATE TYPE workflow_trigger_type AS ENUM ('ticket_created', 'ticket_updated', 'ticket_status_changed', 'ticket_assigned', 'sla_breached', 'scheduled');
    END IF;

    -- Check and create ci_status enum
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ci_status') THEN
        CREATE TYPE ci_status AS ENUM ('active', 'inactive', 'maintenance', 'decommissioned');
    END IF;
END $$;

-- =====================================================================
-- COLUMN ADDITIONS (SAFE ALTERATIONS)
-- =====================================================================

-- Add missing columns to users table
DO $$
BEGIN
    -- Add two_factor_enabled if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'two_factor_enabled') THEN
        ALTER TABLE users ADD COLUMN two_factor_enabled BOOLEAN DEFAULT false;
    END IF;

    -- Add two_factor_secret if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'two_factor_secret') THEN
        ALTER TABLE users ADD COLUMN two_factor_secret VARCHAR(255);
    END IF;

    -- Add reset_token if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'reset_token') THEN
        ALTER TABLE users ADD COLUMN reset_token VARCHAR(255);
    END IF;

    -- Add reset_token_expiry if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'reset_token_expiry') THEN
        ALTER TABLE users ADD COLUMN reset_token_expiry TIMESTAMPTZ;
    END IF;

    -- Add last_login if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'last_login') THEN
        ALTER TABLE users ADD COLUMN last_login TIMESTAMPTZ;
    END IF;
END $$;

-- Add missing columns to tenant_settings table
DO $$
BEGIN
    -- Add custom_fields_enabled if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'custom_fields_enabled') THEN
        ALTER TABLE tenant_settings ADD COLUMN custom_fields_enabled BOOLEAN DEFAULT true;
    END IF;

    -- Add workflows_enabled if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'workflows_enabled') THEN
        ALTER TABLE tenant_settings ADD COLUMN workflows_enabled BOOLEAN DEFAULT true;
    END IF;

    -- Add cmdb_enabled if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'cmdb_enabled') THEN
        ALTER TABLE tenant_settings ADD COLUMN cmdb_enabled BOOLEAN DEFAULT false;
    END IF;

    -- Add analytics_enabled if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'analytics_enabled') THEN
        ALTER TABLE tenant_settings ADD COLUMN analytics_enabled BOOLEAN DEFAULT true;
    END IF;
END $$;

-- Add missing columns to tickets table
DO $$
BEGIN
    -- Add sla_due_date if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'sla_due_date') THEN
        ALTER TABLE tickets ADD COLUMN sla_due_date TIMESTAMPTZ;
    END IF;

    -- Add sla_breached if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'sla_breached') THEN
        ALTER TABLE tickets ADD COLUMN sla_breached BOOLEAN DEFAULT false;
    END IF;

    -- Add estimated_hours if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'estimated_hours') THEN
        ALTER TABLE tickets ADD COLUMN estimated_hours DECIMAL(8,2);
    END IF;

    -- Add actual_hours if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'actual_hours') THEN
        ALTER TABLE tickets ADD COLUMN actual_hours DECIMAL(8,2);
    END IF;

    -- Add resolution if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'resolution') THEN
        ALTER TABLE tickets ADD COLUMN resolution TEXT;
    END IF;

    -- Add workflow_state if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'workflow_state') THEN
        ALTER TABLE tickets ADD COLUMN workflow_state JSONB DEFAULT '{}';
    END IF;
END $$;

-- Add missing columns to custom_field_definitions table
DO $$
BEGIN
    -- Add section_id if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'section_id') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN section_id VARCHAR(100);
    END IF;

    -- Add group_id if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'group_id') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN group_id VARCHAR(100);
    END IF;

    -- Add inherits_from if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'inherits_from') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN inherits_from VARCHAR(100);
    END IF;

    -- Add field_config if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'field_config') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN field_config JSONB DEFAULT '{}';
    END IF;

    -- Add data_source_id if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'data_source_id') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN data_source_id UUID;
    END IF;

    -- Add data_source_type if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'data_source_type') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN data_source_type VARCHAR(50) DEFAULT 'none';
    END IF;

    -- Add dynamic_options if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'dynamic_options') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN dynamic_options BOOLEAN DEFAULT false;
    END IF;
END $$;

-- Add enhanced columns to custom_field_data_sources table
DO $$
BEGIN
    -- Add enhanced_auth_config if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'enhanced_auth_config') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN enhanced_auth_config JSONB DEFAULT '{}';
    END IF;

    -- Add db_config if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'db_config') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN db_config JSONB DEFAULT '{}';
    END IF;

    -- Add file_config if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'file_config') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN file_config JSONB DEFAULT '{}';
    END IF;

    -- Add ssl_config if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'ssl_config') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN ssl_config JSONB DEFAULT '{}';
    END IF;

    -- Add cache_mode if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'cache_mode') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN cache_mode VARCHAR(20) DEFAULT 'realtime';
    END IF;

    -- Add cache_ttl_hours if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'cache_ttl_hours') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN cache_ttl_hours INTEGER DEFAULT 24;
    END IF;

    -- Add validate_response if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'validate_response') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN validate_response BOOLEAN DEFAULT true;
    END IF;

    -- Add expected_response_format if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'expected_response_format') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN expected_response_format VARCHAR(20) DEFAULT 'json';
    END IF;

    -- Add sync_status if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'sync_status') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN sync_status VARCHAR(20) DEFAULT 'idle';
    END IF;

    -- Add cached_record_count if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_data_sources' AND column_name = 'cached_record_count') THEN
        ALTER TABLE custom_field_data_sources ADD COLUMN cached_record_count INTEGER DEFAULT 0;
    END IF;
END $$;

-- Add enhanced columns to workflow_executions table
DO $$
BEGIN
    -- Add custom_fields_snapshot if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflow_executions' AND column_name = 'custom_fields_snapshot') THEN
        ALTER TABLE workflow_executions ADD COLUMN custom_fields_snapshot JSONB DEFAULT '{}';
    END IF;

    -- Add evaluation_details if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflow_executions' AND column_name = 'evaluation_details') THEN
        ALTER TABLE workflow_executions ADD COLUMN evaluation_details JSONB DEFAULT '{}';
    END IF;

    -- Add enhanced_features if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflow_executions' AND column_name = 'enhanced_features') THEN
        ALTER TABLE workflow_executions ADD COLUMN enhanced_features JSONB DEFAULT '{}';
    END IF;

    -- Add enhanced_evaluation if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflow_executions' AND column_name = 'enhanced_evaluation') THEN
        ALTER TABLE workflow_executions ADD COLUMN enhanced_evaluation BOOLEAN DEFAULT false;
    END IF;
END $$;

-- =====================================================================
-- CREATE MISSING TABLES
-- =====================================================================

-- Create workflow_triggers table if not exists
CREATE TABLE IF NOT EXISTS workflow_triggers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    trigger_type VARCHAR(50) NOT NULL,
    trigger_name VARCHAR(255) NOT NULL,
    configuration JSONB NOT NULL,
    status VARCHAR(20) DEFAULT 'active',
    last_triggered TIMESTAMP,
    next_trigger TIMESTAMP,
    trigger_count INTEGER DEFAULT 0,
    error_count INTEGER DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create workflow_execution_logs table if not exists
CREATE TABLE IF NOT EXISTS workflow_execution_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    execution_id UUID NOT NULL REFERENCES workflow_executions(id) ON DELETE CASCADE,
    node_id VARCHAR(100) NOT NULL,
    node_type VARCHAR(50) NOT NULL,
    status VARCHAR(20) NOT NULL,
    input_data JSONB,
    output_data JSONB,
    error_message TEXT,
    duration_ms INTEGER,
    level VARCHAR(20),
    message TEXT,
    timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create workflow_execution_steps table if not exists
CREATE TABLE IF NOT EXISTS workflow_execution_steps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    execution_id UUID NOT NULL REFERENCES workflow_executions(id) ON DELETE CASCADE,
    step_type VARCHAR(50) NOT NULL,
    step_name VARCHAR(255) NOT NULL,
    step_order INTEGER NOT NULL,
    status VARCHAR(20) DEFAULT 'pending',
    input_data JSONB,
    output_data JSONB,
    error_message TEXT,
    started_at TIMESTAMP,
    completed_at TIMESTAMP,
    duration_ms INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create workflow_system_configuration table if not exists
CREATE TABLE IF NOT EXISTS workflow_system_configuration (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    enhanced_system_enabled BOOLEAN DEFAULT false,
    fallback_enabled BOOLEAN DEFAULT true,
    cache_ttl INTEGER DEFAULT 300,
    performance_monitoring_enabled BOOLEAN DEFAULT true,
    audit_level VARCHAR(20) DEFAULT 'standard',
    configuration JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(tenant_id)
);

-- Create custom_field_workflow_rules table if not exists
CREATE TABLE IF NOT EXISTS custom_field_workflow_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    field_id UUID NOT NULL REFERENCES custom_field_definitions(id) ON DELETE CASCADE,
    rule_type VARCHAR(50) NOT NULL,
    conditions JSONB NOT NULL,
    actions JSONB NOT NULL,
    priority INTEGER DEFAULT 0,
    enabled BOOLEAN DEFAULT true,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- analytics_cache is defined in 003_create_analytics_cache.sql (metric_type/time_period/data shape used by the services)

-- data_source_cache is defined in 031_configuration_service_tables.sql

-- =====================================================================
-- CREATE MISSING INDEXES (ONLY IF NOT EXISTS)
-- =====================================================================

-- Function to create index if not exists
CREATE OR REPLACE FUNCTION create_index_if_not_exists(index_name text, index_sql text)
RETURNS void AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = index_name) THEN
        EXECUTE index_sql;
    END IF;
END;
$$ LANGUAGE plpgsql;

-- Create all missing indexes
SELECT create_index_if_not_exists('idx_users_email', 'CREATE INDEX idx_users_email ON users(email)');
SELECT create_index_if_not_exists('idx_users_active', 'CREATE INDEX idx_users_active ON users(is_active)');
SELECT create_index_if_not_exists('idx_tenant_memberships_user_tenant', 'CREATE INDEX idx_tenant_memberships_user_tenant ON tenant_memberships(user_id, tenant_id)');
SELECT create_index_if_not_exists('idx_tenant_memberships_active', 'CREATE INDEX idx_tenant_memberships_active ON tenant_memberships(is_active)');

-- Tickets indexes
SELECT create_index_if_not_exists('idx_tickets_tenant_id', 'CREATE INDEX idx_tickets_tenant_id ON tickets(tenant_id)');
SELECT create_index_if_not_exists('idx_tickets_status', 'CREATE INDEX idx_tickets_status ON tickets(status)');
SELECT create_index_if_not_exists('idx_tickets_priority', 'CREATE INDEX idx_tickets_priority ON tickets(priority)');
SELECT create_index_if_not_exists('idx_tickets_assigned_to', 'CREATE INDEX idx_tickets_assigned_to ON tickets(assigned_to)');
SELECT create_index_if_not_exists('idx_tickets_created_by', 'CREATE INDEX idx_tickets_created_by ON tickets(created_by)');
SELECT create_index_if_not_exists('idx_tickets_created_at', 'CREATE INDEX idx_tickets_created_at ON tickets(created_at)');
SELECT create_index_if_not_exists('idx_tickets_tenant_status', 'CREATE INDEX idx_tickets_tenant_status ON tickets(tenant_id, status)');
SELECT create_index_if_not_exists('idx_tickets_tenant_priority', 'CREATE INDEX idx_tickets_tenant_priority ON tickets(tenant_id, priority)');

-- Workflow indexes
SELECT create_index_if_not_exists('idx_workflows_tenant_id', 'CREATE INDEX idx_workflows_tenant_id ON workflows(tenant_id)');
SELECT create_index_if_not_exists('idx_workflows_status', 'CREATE INDEX idx_workflows_status ON workflows(status)');
SELECT create_index_if_not_exists('idx_workflows_active', 'CREATE INDEX idx_workflows_active ON workflows(is_active)');
SELECT create_index_if_not_exists('idx_workflow_executions_workflow_id', 'CREATE INDEX idx_workflow_executions_workflow_id ON workflow_executions(workflow_id)');
SELECT create_index_if_not_exists('idx_workflow_executions_ticket_id', 'CREATE INDEX idx_workflow_executions_ticket_id ON workflow_executions(ticket_id)');
SELECT create_index_if_not_exists('idx_workflow_executions_status', 'CREATE INDEX idx_workflow_executions_status ON workflow_executions(status)');

-- Custom fields indexes
SELECT create_index_if_not_exists('idx_custom_field_definitions_tenant', 'CREATE INDEX idx_custom_field_definitions_tenant ON custom_field_definitions(tenant_id)');
SELECT create_index_if_not_exists('idx_custom_field_definitions_type', 'CREATE INDEX idx_custom_field_definitions_type ON custom_field_definitions(field_type)');
SELECT create_index_if_not_exists('idx_custom_field_values_ticket', 'CREATE INDEX idx_custom_field_values_ticket ON custom_field_values(ticket_id)');
SELECT create_index_if_not_exists('idx_custom_field_values_field', 'CREATE INDEX idx_custom_field_values_field ON custom_field_values(field_id)');
SELECT create_index_if_not_exists('idx_custom_field_values_tenant', 'CREATE INDEX idx_custom_field_values_tenant ON custom_field_values(tenant_id)');

-- Analytics & cache indexes
SELECT create_index_if_not_exists('idx_analytics_cache_expires', 'CREATE INDEX idx_analytics_cache_expires ON analytics_cache(expires_at)');

-- Audit indexes
SELECT create_index_if_not_exists('idx_audit_logs_tenant', 'CREATE INDEX idx_audit_logs_tenant ON audit_logs(tenant_id)');
SELECT create_index_if_not_exists('idx_audit_logs_user', 'CREATE INDEX idx_audit_logs_user ON audit_logs(user_id)');
SELECT create_index_if_not_exists('idx_audit_logs_created_at', 'CREATE INDEX idx_audit_logs_created_at ON audit_logs(created_at)');
SELECT create_index_if_not_exists('idx_audit_logs_resource', 'CREATE INDEX idx_audit_logs_resource ON audit_logs(resource_type, resource_id)');

-- =====================================================================
-- CREATE UPDATED_AT TRIGGERS (ONLY IF NOT EXISTS)
-- =====================================================================

-- Create updated_at trigger function if not exists
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Function to create trigger if not exists
CREATE OR REPLACE FUNCTION create_trigger_if_not_exists(p_trigger_name text, p_table_name text)
RETURNS void AS $$
BEGIN
    IF to_regclass(p_table_name) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_trigger tg WHERE tg.tgname = p_trigger_name AND tg.tgrelid = to_regclass(p_table_name) AND NOT tg.tgisinternal) THEN
        EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()', p_trigger_name, p_table_name);
    END IF;
END;
$$ LANGUAGE plpgsql;

-- Create all missing triggers
SELECT create_trigger_if_not_exists('update_users_updated_at', 'users');
SELECT create_trigger_if_not_exists('update_tenants_updated_at', 'tenants');
SELECT create_trigger_if_not_exists('update_tenant_memberships_updated_at', 'tenant_memberships');
SELECT create_trigger_if_not_exists('update_tenant_settings_updated_at', 'tenant_settings');
SELECT create_trigger_if_not_exists('update_tickets_updated_at', 'tickets');
SELECT create_trigger_if_not_exists('update_custom_field_definitions_updated_at', 'custom_field_definitions');
SELECT create_trigger_if_not_exists('update_custom_field_values_updated_at', 'custom_field_values');
SELECT create_trigger_if_not_exists('update_custom_field_data_sources_updated_at', 'custom_field_data_sources');
SELECT create_trigger_if_not_exists('update_workflows_updated_at', 'workflows');
SELECT create_trigger_if_not_exists('update_workflow_system_configuration_updated_at', 'workflow_system_configuration');
SELECT create_trigger_if_not_exists('update_custom_field_workflow_rules_updated_at', 'custom_field_workflow_rules');
SELECT create_trigger_if_not_exists('update_analytics_cache_updated_at', 'analytics_cache');
SELECT create_trigger_if_not_exists('update_user_approvals_updated_at', 'user_approvals');

-- Cleanup helper functions
DROP FUNCTION IF EXISTS create_index_if_not_exists(text, text);
DROP FUNCTION IF EXISTS create_trigger_if_not_exists(text, text);

COMMIT;

-- =====================================================================
-- MIGRATION COMPLETE
-- =====================================================================

-- (psql meta-command removed) \echo 'Database schema migration completed successfully!'
-- (psql meta-command removed) \echo 'All tables, columns, indexes, and triggers have been synchronized.'
-- (psql meta-command removed) \echo 'Please verify your application functionality after this migration.'
