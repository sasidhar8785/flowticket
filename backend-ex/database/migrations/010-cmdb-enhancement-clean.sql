-- CMDB Enhancement Migration (Clean Version)
-- Creates new tables for comprehensive CMDB functionality
-- Does NOT modify existing tables
-- Version: 1.0.0
-- Date: 2025-09-06

BEGIN;

-- =====================================================================
-- CMDB ASSET TYPES (NEW TABLE)
-- =====================================================================

CREATE TABLE IF NOT EXISTS cmdb_asset_types (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    category VARCHAR(50) NOT NULL, -- 'infrastructure', 'software', 'cloud', 'network', 'security'
    icon VARCHAR(50),
    color VARCHAR(7) DEFAULT '#6b7280',
    attributes_schema JSONB DEFAULT '{}', -- Define what attributes this type should have
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(tenant_id, name)
);

-- =====================================================================
-- ENHANCED CMDB ASSETS (NEW TABLE - EXTENDS EXISTING CONFIGURATION_ITEMS)
-- =====================================================================

CREATE TABLE IF NOT EXISTS cmdb_assets (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    asset_type_id UUID NOT NULL REFERENCES cmdb_asset_types(id),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    
    -- Asset Classification
    category VARCHAR(50) NOT NULL, -- 'physical', 'virtual', 'cloud', 'software', 'network'
    subcategory VARCHAR(50), -- 'server', 'database', 'application', 'aws-ec2', 'azure-vm', etc.
    environment VARCHAR(50) DEFAULT 'production', -- 'production', 'staging', 'development', 'test'
    status VARCHAR(50) DEFAULT 'active', -- 'active', 'inactive', 'maintenance', 'decommissioned'
    criticality VARCHAR(20) DEFAULT 'medium', -- 'low', 'medium', 'high', 'critical'
    
    -- Technical Details
    attributes JSONB DEFAULT '{}', -- Flexible attributes based on asset type
    technical_specs JSONB DEFAULT '{}', -- CPU, RAM, Storage, etc.
    
    -- Location & Organization
    location VARCHAR(255), -- Physical location or cloud region
    cost_center VARCHAR(100),
    department VARCHAR(100),
    owner_user_id UUID REFERENCES users(id),
    technical_contact UUID REFERENCES users(id),
    business_contact UUID REFERENCES users(id),
    
    -- Cloud Provider Support
    cloud_provider VARCHAR(50), -- 'aws', 'azure', 'gcp', 'alibaba', 'oracle', null for on-premise
    cloud_resource_id VARCHAR(255), -- Provider-specific resource ID
    cloud_region VARCHAR(100),
    cloud_zone VARCHAR(100),
    cloud_account_id VARCHAR(100),
    
    -- Lifecycle Management
    procurement_date DATE,
    warranty_expiry DATE,
    license_expiry DATE,
    end_of_life DATE,
    end_of_support DATE,
    
    -- Financial Information
    purchase_cost DECIMAL(12,2),
    annual_cost DECIMAL(12,2),
    currency VARCHAR(3) DEFAULT 'USD',
    
    -- Compliance & Security
    security_zone VARCHAR(50), -- 'dmz', 'internal', 'restricted', 'public'
    compliance_tags TEXT[], -- ['pci', 'sox', 'hipaa', 'gdpr']
    vulnerability_score INTEGER DEFAULT 0, -- 0-100 scale
    
    -- Performance & Monitoring
    uptime_percentage DECIMAL(5,2), -- 99.99
    last_backup TIMESTAMPTZ,
    backup_frequency VARCHAR(20), -- 'daily', 'weekly', 'monthly'
    monitoring_enabled BOOLEAN DEFAULT false,
    
    -- Change Management
    last_scanned TIMESTAMPTZ,
    configuration_drift BOOLEAN DEFAULT false,
    pending_changes INTEGER DEFAULT 0,
    
    -- Tags and Labels
    tags JSONB DEFAULT '{}', -- Free-form tags for organization
    labels JSONB DEFAULT '{}', -- Structured labels
    
    -- Audit Trail
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    updated_by UUID REFERENCES users(id),
    
    UNIQUE(tenant_id, name)
);

-- =====================================================================
-- ASSET RELATIONSHIPS (NEW TABLE)
-- =====================================================================

CREATE TABLE IF NOT EXISTS cmdb_asset_relationships (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_asset_id UUID NOT NULL REFERENCES cmdb_assets(id) ON DELETE CASCADE,
    target_asset_id UUID NOT NULL REFERENCES cmdb_assets(id) ON DELETE CASCADE,
    relationship_type VARCHAR(50) NOT NULL, -- 'depends_on', 'hosts', 'connects_to', 'uses', 'contains'
    description TEXT,
    strength INTEGER DEFAULT 5, -- 1-10 scale for relationship strength
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    UNIQUE(source_asset_id, target_asset_id, relationship_type)
);

-- =====================================================================
-- DISCOVERY SOURCES (NEW TABLE)
-- =====================================================================

CREATE TABLE IF NOT EXISTS cmdb_discovery_sources (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    source_type VARCHAR(50) NOT NULL, -- 'aws', 'azure', 'gcp', 'vmware', 'network_scan', 'agent'
    description TEXT,
    connection_config JSONB NOT NULL, -- Provider-specific connection details
    discovery_rules JSONB DEFAULT '{}', -- What to discover and how often
    status VARCHAR(20) DEFAULT 'active', -- 'active', 'inactive', 'error'
    last_discovery TIMESTAMPTZ,
    next_discovery TIMESTAMPTZ,
    discovery_frequency INTEGER DEFAULT 3600, -- seconds
    discovered_assets_count INTEGER DEFAULT 0,
    error_count INTEGER DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    UNIQUE(tenant_id, name)
);

-- =====================================================================
-- DISCOVERY LOGS (NEW TABLE)
-- =====================================================================

CREATE TABLE IF NOT EXISTS cmdb_discovery_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    discovery_source_id UUID NOT NULL REFERENCES cmdb_discovery_sources(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL, -- 'running', 'completed', 'failed', 'partial'
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    assets_discovered INTEGER DEFAULT 0,
    assets_updated INTEGER DEFAULT 0,
    assets_removed INTEGER DEFAULT 0,
    errors_encountered INTEGER DEFAULT 0,
    execution_log TEXT, -- Detailed execution log
    summary JSONB DEFAULT '{}', -- Summary statistics
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =====================================================================
-- CHANGE HISTORY (NEW TABLE)
-- =====================================================================

CREATE TABLE IF NOT EXISTS cmdb_change_history (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    asset_id UUID NOT NULL REFERENCES cmdb_assets(id) ON DELETE CASCADE,
    change_type VARCHAR(50) NOT NULL, -- 'created', 'updated', 'deleted', 'discovered', 'manual'
    field_name VARCHAR(100), -- Which field was changed
    old_value TEXT, -- Previous value (JSON string for complex types)
    new_value TEXT, -- New value
    change_source VARCHAR(50), -- 'user', 'discovery', 'api', 'import'
    change_reason TEXT,
    impact_assessment VARCHAR(20), -- 'low', 'medium', 'high', 'critical'
    approved_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    created_by UUID REFERENCES users(id)
);

-- =====================================================================
-- TICKET RELATIONSHIPS (NEW TABLE)
-- =====================================================================

CREATE TABLE IF NOT EXISTS cmdb_ticket_relationships (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    ticket_id VARCHAR NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    asset_id UUID NOT NULL REFERENCES cmdb_assets(id) ON DELETE CASCADE,
    relationship_type VARCHAR(50) NOT NULL, -- 'affects', 'caused_by', 'resolves', 'monitors'
    impact_level VARCHAR(20) DEFAULT 'medium', -- 'low', 'medium', 'high', 'critical'
    notes TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    UNIQUE(ticket_id, asset_id, relationship_type)
);

-- =====================================================================
-- BUSINESS SERVICES (NEW TABLE)
-- =====================================================================

CREATE TABLE IF NOT EXISTS cmdb_business_services (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(200) NOT NULL,
    description TEXT,
    service_type VARCHAR(50), -- 'customer_facing', 'internal', 'infrastructure'
    status VARCHAR(20) DEFAULT 'active', -- 'active', 'inactive', 'maintenance'
    criticality VARCHAR(20) DEFAULT 'medium', -- 'low', 'medium', 'high', 'critical'
    service_owner UUID REFERENCES users(id),
    technical_lead UUID REFERENCES users(id),
    business_contact UUID REFERENCES users(id),
    cost_center VARCHAR(100),
    annual_cost DECIMAL(12,2),
    sla_target DECIMAL(5,2), -- 99.99 for 99.99% uptime
    current_availability DECIMAL(5,2),
    tags JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    UNIQUE(tenant_id, name)
);

-- =====================================================================
-- SERVICE TO ASSET MAPPING (NEW TABLE)
-- =====================================================================

CREATE TABLE IF NOT EXISTS cmdb_service_assets (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    business_service_id UUID NOT NULL REFERENCES cmdb_business_services(id) ON DELETE CASCADE,
    asset_id UUID NOT NULL REFERENCES cmdb_assets(id) ON DELETE CASCADE,
    role VARCHAR(50), -- 'primary', 'backup', 'load_balancer', 'database', 'storage'
    criticality VARCHAR(20) DEFAULT 'medium', -- How critical this asset is to the service
    dependency_level INTEGER DEFAULT 1, -- 1 = direct dependency, higher = indirect
    created_at TIMESTAMPTZ DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    UNIQUE(business_service_id, asset_id)
);

-- =====================================================================
-- INDEXES FOR PERFORMANCE
-- =====================================================================

-- Asset Types
CREATE INDEX IF NOT EXISTS idx_cmdb_asset_types_tenant ON cmdb_asset_types(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_asset_types_category ON cmdb_asset_types(category);

-- Assets
CREATE INDEX IF NOT EXISTS idx_cmdb_assets_tenant ON cmdb_assets(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_assets_type ON cmdb_assets(asset_type_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_assets_category ON cmdb_assets(category);
CREATE INDEX IF NOT EXISTS idx_cmdb_assets_status ON cmdb_assets(status);
CREATE INDEX IF NOT EXISTS idx_cmdb_assets_environment ON cmdb_assets(environment);
CREATE INDEX IF NOT EXISTS idx_cmdb_assets_cloud_provider ON cmdb_assets(cloud_provider);
CREATE INDEX IF NOT EXISTS idx_cmdb_assets_owner ON cmdb_assets(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_assets_name_search ON cmdb_assets USING gin(to_tsvector('english', name || ' ' || COALESCE(description, '')));

-- Relationships
CREATE INDEX IF NOT EXISTS idx_cmdb_relationships_source ON cmdb_asset_relationships(source_asset_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_relationships_target ON cmdb_asset_relationships(target_asset_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_relationships_type ON cmdb_asset_relationships(relationship_type);

-- Discovery
CREATE INDEX IF NOT EXISTS idx_cmdb_discovery_tenant ON cmdb_discovery_sources(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_discovery_type ON cmdb_discovery_sources(source_type);
CREATE INDEX IF NOT EXISTS idx_cmdb_discovery_logs_source ON cmdb_discovery_logs(discovery_source_id);

-- Change History
CREATE INDEX IF NOT EXISTS idx_cmdb_changes_asset ON cmdb_change_history(asset_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_changes_created_at ON cmdb_change_history(created_at);

-- Ticket Relationships
CREATE INDEX IF NOT EXISTS idx_cmdb_ticket_rels_ticket ON cmdb_ticket_relationships(ticket_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_ticket_rels_asset ON cmdb_ticket_relationships(asset_id);

-- Business Services
CREATE INDEX IF NOT EXISTS idx_cmdb_services_tenant ON cmdb_business_services(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_service_assets_service ON cmdb_service_assets(business_service_id);
CREATE INDEX IF NOT EXISTS idx_cmdb_service_assets_asset ON cmdb_service_assets(asset_id);

-- =====================================================================
-- FUNCTIONS FOR AUTOMATIC UPDATES
-- =====================================================================

-- Function to update updated_at timestamp
CREATE OR REPLACE FUNCTION update_cmdb_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Triggers for automatic timestamp updates
CREATE TRIGGER trigger_cmdb_asset_types_updated_at 
    BEFORE UPDATE ON cmdb_asset_types 
    FOR EACH ROW EXECUTE FUNCTION update_cmdb_updated_at();

CREATE TRIGGER trigger_cmdb_assets_updated_at 
    BEFORE UPDATE ON cmdb_assets 
    FOR EACH ROW EXECUTE FUNCTION update_cmdb_updated_at();

CREATE TRIGGER trigger_cmdb_discovery_sources_updated_at 
    BEFORE UPDATE ON cmdb_discovery_sources 
    FOR EACH ROW EXECUTE FUNCTION update_cmdb_updated_at();

CREATE TRIGGER trigger_cmdb_business_services_updated_at 
    BEFORE UPDATE ON cmdb_business_services 
    FOR EACH ROW EXECUTE FUNCTION update_cmdb_updated_at();

COMMIT;
