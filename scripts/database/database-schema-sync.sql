-- Database Schema Synchronization Script
-- This script ensures all tables match the current production schema
-- Run this to fix any schema inconsistencies

-- Version: 2.0.0
-- Date: 2025-09-06
-- Purpose: Sync all SQL scripts with current database state

BEGIN;

-- =====================================================================
-- 1. ENSURE ALL REQUIRED EXTENSIONS
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";
CREATE EXTENSION IF NOT EXISTS "btree_gin";

-- =====================================================================
-- 2. CREATE/UPDATE ENUM TYPES (IF NOT EXISTS)
-- =====================================================================

-- User roles
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_role') THEN
        CREATE TYPE user_role AS ENUM ('global_admin', 'tenant_admin', 'agent', 'viewer');
    END IF;
END $$;

-- Ticket status  
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ticket_status') THEN
        CREATE TYPE ticket_status AS ENUM ('open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled', 'deleted');
    END IF;
END $$;

-- Ticket priority
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ticket_priority') THEN
        CREATE TYPE ticket_priority AS ENUM ('low', 'medium', 'high', 'critical');
    END IF;
END $$;

-- Custom field types
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'custom_field_type') THEN
        CREATE TYPE custom_field_type AS ENUM ('text', 'textarea', 'number', 'select', 'multi_select', 'date', 'datetime', 'boolean', 'email', 'url');
    END IF;
END $$;

-- Workflow trigger types
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'workflow_trigger_type') THEN
        CREATE TYPE workflow_trigger_type AS ENUM ('ticket_created', 'ticket_updated', 'ticket_status_changed', 'ticket_assigned', 'sla_breached', 'scheduled');
    END IF;
END $$;

-- CI status
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ci_status') THEN
        CREATE TYPE ci_status AS ENUM ('active', 'inactive', 'maintenance', 'decommissioned');
    END IF;
END $$;

-- =====================================================================
-- 3. CORE TABLES (CREATE IF NOT EXISTS)
-- =====================================================================

-- Users table
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email VARCHAR(255) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255),
    avatar_url TEXT,
    is_active BOOLEAN DEFAULT true,
    email_verified BOOLEAN DEFAULT false,
    two_factor_enabled BOOLEAN DEFAULT false,
    two_factor_secret VARCHAR(255),
    reset_token VARCHAR(255),
    reset_token_expiry TIMESTAMPTZ,
    last_login TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Tenants table
CREATE TABLE IF NOT EXISTS tenants (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL,
    domain VARCHAR(255) UNIQUE NOT NULL,
    logo_url TEXT,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Tenant memberships table
CREATE TABLE IF NOT EXISTS tenant_memberships (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    role user_role NOT NULL DEFAULT 'viewer',
    is_active BOOLEAN DEFAULT true,
    joined_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, tenant_id)
);

-- Tickets table (sync with current schema)
CREATE TABLE IF NOT EXISTS tickets (
    id VARCHAR(50) PRIMARY KEY,
    title VARCHAR(500) NOT NULL,
    description TEXT,
    status ticket_status DEFAULT 'open',
    priority ticket_priority DEFAULT 'medium',
    category VARCHAR(100),
    assigned_to UUID REFERENCES users(id),
    created_by UUID NOT NULL REFERENCES users(id),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    tags TEXT[] DEFAULT '{}',
    due_date TIMESTAMPTZ,
    sla_due_date TIMESTAMPTZ,
    sla_breached BOOLEAN DEFAULT false,
    estimated_hours DECIMAL(8,2),
    actual_hours DECIMAL(8,2),
    resolution TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    workflow_state JSONB DEFAULT '{}'
);

-- Add workflow_state column if it doesn't exist
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'tickets' AND column_name = 'workflow_state'
    ) THEN
        ALTER TABLE tickets ADD COLUMN workflow_state JSONB DEFAULT '{}';
    END IF;
END $$;

-- =====================================================================
-- 4. WORKFLOWS SYSTEM TABLES
-- =====================================================================

-- Main workflows table (sync with current structure)
CREATE TABLE IF NOT EXISTS workflows (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    definition JSONB NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'draft',
    version INTEGER NOT NULL DEFAULT 1,
    tags TEXT[] DEFAULT '{}',
    created_by UUID NOT NULL REFERENCES users(id),
    updated_by UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN DEFAULT true
);

-- Workflow executions table (sync with current structure)
CREATE TABLE IF NOT EXISTS workflow_executions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    ticket_id VARCHAR(50) REFERENCES tickets(id),
    context JSONB,
    results JSONB,
    status VARCHAR(50) DEFAULT 'pending',
    error_message TEXT,
    executed_at TIMESTAMPTZ DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    triggered_by VARCHAR(50) DEFAULT 'system',
    custom_fields_snapshot JSONB DEFAULT '{}',
    evaluation_details JSONB DEFAULT '{}',
    enhanced_features JSONB DEFAULT '{}',
    enhanced_evaluation BOOLEAN DEFAULT false
);

-- Add missing columns to workflow_executions if they don't exist
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflow_executions' AND column_name = 'triggered_by') THEN
        ALTER TABLE workflow_executions ADD COLUMN triggered_by VARCHAR(50) DEFAULT 'system';
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflow_executions' AND column_name = 'custom_fields_snapshot') THEN
        ALTER TABLE workflow_executions ADD COLUMN custom_fields_snapshot JSONB DEFAULT '{}';
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflow_executions' AND column_name = 'evaluation_details') THEN
        ALTER TABLE workflow_executions ADD COLUMN evaluation_details JSONB DEFAULT '{}';
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflow_executions' AND column_name = 'enhanced_features') THEN
        ALTER TABLE workflow_executions ADD COLUMN enhanced_features JSONB DEFAULT '{}';
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflow_executions' AND column_name = 'enhanced_evaluation') THEN
        ALTER TABLE workflow_executions ADD COLUMN enhanced_evaluation BOOLEAN DEFAULT false;
    END IF;
END $$;

-- =====================================================================
-- 5. CUSTOM FIELDS SYSTEM TABLES
-- =====================================================================

-- Custom field definitions table (sync with current)
CREATE TABLE IF NOT EXISTS custom_field_definitions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    field_type custom_field_type NOT NULL,
    options JSONB,
    required BOOLEAN DEFAULT false,
    order_index INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    category VARCHAR(100),
    section_id VARCHAR(100),
    group_id VARCHAR(100),
    inherits_from VARCHAR(100),
    field_config JSONB DEFAULT '{}',
    data_source_id UUID,
    data_source_type VARCHAR(50) DEFAULT 'none',
    dynamic_options BOOLEAN DEFAULT false
);

-- Add missing columns to custom_field_definitions
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'category') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN category VARCHAR(100);
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'section_id') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN section_id VARCHAR(100);
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'group_id') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN group_id VARCHAR(100);
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'inherits_from') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN inherits_from VARCHAR(100);
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'field_config') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN field_config JSONB DEFAULT '{}';
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'data_source_id') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN data_source_id UUID;
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'data_source_type') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN data_source_type VARCHAR(50) DEFAULT 'none';
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'dynamic_options') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN dynamic_options BOOLEAN DEFAULT false;
    END IF;
END $$;

-- Custom field values table (add tenant_id if missing)
CREATE TABLE IF NOT EXISTS custom_field_values (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    field_id UUID NOT NULL REFERENCES custom_field_definitions(id) ON DELETE CASCADE,
    value TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(ticket_id, field_id)
);

-- Add tenant_id to custom_field_values if missing
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_values' AND column_name = 'tenant_id') THEN
        ALTER TABLE custom_field_values ADD COLUMN tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE;
    END IF;
END $$;

-- =====================================================================
-- 6. PERFORMANCE INDEXES
-- =====================================================================

-- Core indexes
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_active ON users(is_active);
CREATE INDEX IF NOT EXISTS idx_tenant_memberships_user_tenant ON tenant_memberships(user_id, tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_memberships_active ON tenant_memberships(is_active);

-- Tickets indexes
CREATE INDEX IF NOT EXISTS idx_tickets_tenant_id ON tickets(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_priority ON tickets(priority);
CREATE INDEX IF NOT EXISTS idx_tickets_assigned_to ON tickets(assigned_to);
CREATE INDEX IF NOT EXISTS idx_tickets_created_by ON tickets(created_by);
CREATE INDEX IF NOT EXISTS idx_tickets_created_at ON tickets(created_at);
CREATE INDEX IF NOT EXISTS idx_tickets_tenant_status ON tickets(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_tickets_tenant_priority ON tickets(tenant_id, priority);

-- Workflow indexes
CREATE INDEX IF NOT EXISTS idx_workflows_tenant_id ON workflows(tenant_id);
CREATE INDEX IF NOT EXISTS idx_workflows_status ON workflows(status);
CREATE INDEX IF NOT EXISTS idx_workflows_active ON workflows(is_active);
CREATE INDEX IF NOT EXISTS idx_workflow_executions_workflow_id ON workflow_executions(workflow_id);
CREATE INDEX IF NOT EXISTS idx_workflow_executions_ticket_id ON workflow_executions(ticket_id);
CREATE INDEX IF NOT EXISTS idx_workflow_executions_status ON workflow_executions(status);

-- Custom fields indexes
CREATE INDEX IF NOT EXISTS idx_custom_field_definitions_tenant ON custom_field_definitions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_custom_field_definitions_type ON custom_field_definitions(field_type);
CREATE INDEX IF NOT EXISTS idx_custom_field_values_ticket ON custom_field_values(ticket_id);
CREATE INDEX IF NOT EXISTS idx_custom_field_values_field ON custom_field_values(field_id);
CREATE INDEX IF NOT EXISTS idx_custom_field_values_tenant ON custom_field_values(tenant_id);

-- Text search indexes
CREATE INDEX IF NOT EXISTS idx_tickets_title_trgm ON tickets USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_tickets_description_trgm ON tickets USING gin (description gin_trgm_ops);

-- =====================================================================
-- 7. UPDATED_AT TRIGGERS
-- =====================================================================

-- Create or replace the trigger function
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Create triggers for all tables with updated_at column
DO $$
DECLARE
    table_record RECORD;
BEGIN
    FOR table_record IN 
        SELECT table_name 
        FROM information_schema.columns 
        WHERE column_name = 'updated_at' 
        AND table_schema = 'public'
    LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS update_%I_updated_at ON %I', table_record.table_name, table_record.table_name);
        EXECUTE format('CREATE TRIGGER update_%I_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION update_updated_at_column()', table_record.table_name, table_record.table_name);
    END LOOP;
END $$;

-- =====================================================================
-- 8. VALIDATION AND SUMMARY
-- =====================================================================

-- Log successful migration
INSERT INTO audit_logs (
    tenant_id, 
    user_id, 
    action, 
    resource_type, 
    resource_id, 
    new_values
) VALUES (
    '10000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    'schema_sync',
    'database',
    'full_sync',
    '{"version": "2.0.0", "sync_date": "2025-09-06", "status": "completed"}'
) ON CONFLICT DO NOTHING;

COMMIT;

-- Display summary
SELECT 
    'Schema synchronization completed successfully!' as message,
    NOW() as completed_at,
    (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public') as total_tables,
    (SELECT count(*) FROM pg_type WHERE typname IN ('user_role', 'ticket_status', 'ticket_priority', 'custom_field_type', 'workflow_trigger_type', 'ci_status')) as enum_types;
