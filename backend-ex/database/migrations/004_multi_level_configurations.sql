-- Multi-Level Configuration System Migration
-- This migration adds support for Global -> Tenant -> Category configuration hierarchy

-- Global configurations (system defaults)
CREATE TABLE IF NOT EXISTS global_configurations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    config_type VARCHAR(50) NOT NULL,
    config_key VARCHAR(100) NOT NULL,
    config_value JSONB NOT NULL,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(config_type, config_key)
);

-- Tenant-level configurations (overrides global)
CREATE TABLE IF NOT EXISTS tenant_configurations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    config_type VARCHAR(50) NOT NULL,
    config_key VARCHAR(100) NOT NULL,
    config_value JSONB NOT NULL,
    inherits_from_global BOOLEAN DEFAULT false,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(tenant_id, config_type, config_key)
);

-- Category-level configurations (overrides tenant)
CREATE TABLE IF NOT EXISTS category_configurations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    category VARCHAR(100) NOT NULL,
    config_type VARCHAR(50) NOT NULL,
    config_key VARCHAR(100) NOT NULL,
    config_value JSONB NOT NULL,
    inherits_from_tenant BOOLEAN DEFAULT false,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(tenant_id, category, config_type, config_key)
);

-- Add workflow_state to tickets if it doesn't exist
DO $$ 
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'workflow_state') THEN
        ALTER TABLE tickets ADD COLUMN workflow_state JSONB DEFAULT '{}';
    END IF;
END $$;

-- Status transition history
CREATE TABLE IF NOT EXISTS ticket_status_transitions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR REFERENCES tickets(id) ON DELETE CASCADE,
    from_status VARCHAR(50),
    to_status VARCHAR(50),
    transition_name VARCHAR(100),
    changed_by UUID,
    reason TEXT,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Ticket watchers for notifications
CREATE TABLE IF NOT EXISTS ticket_watchers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR REFERENCES tickets(id) ON DELETE CASCADE,
    user_id UUID,
    notification_preferences JSONB DEFAULT '{"email": true, "in_app": true}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(ticket_id, user_id)
);

-- Status workflows with hierarchy
CREATE TABLE IF NOT EXISTS status_workflows (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID,
    category VARCHAR(100),
    workflow_name VARCHAR(100) NOT NULL,
    workflow_config JSONB NOT NULL,
    is_default BOOLEAN DEFAULT false,
    is_active BOOLEAN DEFAULT true,
    inherits_from VARCHAR(20),
    created_by UUID,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Enhanced custom field definitions (extend existing table)
DO $$ 
BEGIN
    -- Add new columns to existing custom_field_definitions if they don't exist
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'section_id') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN section_id VARCHAR(100);
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'group_id') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN group_id VARCHAR(100);
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'inherits_from') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN inherits_from VARCHAR(20);
    END IF;
    
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_field_definitions' AND column_name = 'field_config') THEN
        ALTER TABLE custom_field_definitions ADD COLUMN field_config JSONB DEFAULT '{}';
    END IF;
END $$;

-- Priority definitions with hierarchy
CREATE TABLE IF NOT EXISTS priority_definitions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID,
    category VARCHAR(100),
    priority_name VARCHAR(50) NOT NULL,
    priority_level INTEGER NOT NULL,
    priority_config JSONB NOT NULL,
    is_default BOOLEAN DEFAULT false,
    is_active BOOLEAN DEFAULT true,
    inherits_from VARCHAR(20),
    created_by UUID,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_tenant_configurations_tenant_type ON tenant_configurations(tenant_id, config_type);
CREATE INDEX IF NOT EXISTS idx_category_configurations_tenant_category ON category_configurations(tenant_id, category, config_type);
CREATE INDEX IF NOT EXISTS idx_ticket_transitions_ticket ON ticket_status_transitions(ticket_id);
CREATE INDEX IF NOT EXISTS idx_ticket_watchers_ticket ON ticket_watchers(ticket_id);
CREATE INDEX IF NOT EXISTS idx_status_workflows_tenant ON status_workflows(tenant_id, category);
CREATE INDEX IF NOT EXISTS idx_priority_definitions_tenant ON priority_definitions(tenant_id, category);

-- Insert default global configurations
INSERT INTO global_configurations (config_type, config_key, config_value) VALUES
('status_workflow', 'default', '{
  "name": "Default Workflow",
  "states": [
    {"id": "open", "name": "Open", "color": "#3b82f6", "type": "open"},
    {"id": "in_progress", "name": "In Progress", "color": "#8b5cf6", "type": "in_progress"},
    {"id": "resolved", "name": "Resolved", "color": "#10b981", "type": "resolved"},
    {"id": "closed", "name": "Closed", "color": "#6b7280", "type": "closed"}
  ],
  "transitions": [
    {"id": "open_to_progress", "from": "open", "to": "in_progress", "name": "Start Work", "allowedRoles": ["*"]},
    {"id": "progress_to_resolved", "from": "in_progress", "to": "resolved", "name": "Resolve", "allowedRoles": ["*"]},
    {"id": "resolved_to_closed", "from": "resolved", "to": "closed", "name": "Close", "allowedRoles": ["admin", "manager"]},
    {"id": "any_to_progress", "from": "*", "to": "in_progress", "name": "Reopen", "allowedRoles": ["admin", "manager"], "requiresComment": true}
  ],
  "defaultState": "open"
}') ON CONFLICT (config_type, config_key) DO NOTHING;

INSERT INTO global_configurations (config_type, config_key, config_value) VALUES
('priority_levels', 'default', '{
  "priorities": [
    {"id": "low", "name": "Low", "level": 1, "color": "#10b981", "slaHours": 72},
    {"id": "medium", "name": "Medium", "level": 2, "color": "#f59e0b", "slaHours": 48},
    {"id": "high", "name": "High", "level": 3, "color": "#f97316", "slaHours": 24},
    {"id": "critical", "name": "Critical", "level": 4, "color": "#ef4444", "slaHours": 8}
  ]
}') ON CONFLICT (config_type, config_key) DO NOTHING;

INSERT INTO global_configurations (config_type, config_key, config_value) VALUES
('custom_fields', 'default_sections', '{
  "sections": [
    {"id": "general", "name": "General Information", "order": 1, "icon": "info"},
    {"id": "technical", "name": "Technical Details", "order": 2, "icon": "settings"},
    {"id": "business", "name": "Business Information", "order": 3, "icon": "briefcase"},
    {"id": "additional", "name": "Additional Information", "order": 4, "icon": "plus"}
  ]
}') ON CONFLICT (config_type, config_key) DO NOTHING;
