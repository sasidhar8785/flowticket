-- =====================================================
-- Agent Assignment System Schema - FIXED VERSION
-- Supports zone/region/device assignment with conflict detection
-- =====================================================

-- Assignment Types ENUM
DO $$ BEGIN
    CREATE TYPE assignment_type AS ENUM ('zone', 'region', 'device', 'location', 'department');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- Conflict Status ENUM
DO $$ BEGIN
    CREATE TYPE conflict_status AS ENUM ('pending', 'approved', 'rejected', 'auto_resolved');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- Audit Action ENUM
DO $$ BEGIN
    CREATE TYPE audit_action AS ENUM (
        'assignment_created', 
        'assignment_updated', 
        'assignment_deleted',
        'conflict_detected',
        'conflict_approved',
        'conflict_rejected',
        'bulk_import_started',
        'bulk_import_completed',
        'bulk_import_failed',
        'api_key_created',
        'api_key_revoked'
    );
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- =====================================================
-- Assignment Targets Table (Reference data)
-- =====================================================
CREATE TABLE IF NOT EXISTS assignment_targets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    target_type assignment_type NOT NULL,
    target_id VARCHAR(255) NOT NULL,
    target_name VARCHAR(500) NOT NULL,
    
    -- Hierarchy (for nested zones/regions)
    parent_id UUID REFERENCES assignment_targets(id),
    hierarchy_path VARCHAR(1000),
    hierarchy_level INTEGER DEFAULT 0,
    
    -- Metadata
    description TEXT,
    metadata JSONB DEFAULT '{}',
    geo_location JSONB,
    
    -- Status
    is_active BOOLEAN DEFAULT true,
    
    -- Timestamps
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    CONSTRAINT unique_target UNIQUE (tenant_id, target_type, target_id)
);

-- =====================================================
-- External API Keys Table
-- =====================================================
CREATE TABLE IF NOT EXISTS assignment_api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Key details
    key_name VARCHAR(255) NOT NULL,
    key_hash VARCHAR(255) NOT NULL,
    key_prefix VARCHAR(10) NOT NULL,
    
    -- Permissions
    permissions JSONB DEFAULT '["read", "write"]',
    allowed_assignment_types assignment_type[],
    rate_limit_per_minute INTEGER DEFAULT 100,
    
    -- Status
    is_active BOOLEAN DEFAULT true,
    last_used_at TIMESTAMP WITH TIME ZONE,
    usage_count INTEGER DEFAULT 0,
    
    -- Validity
    expires_at TIMESTAMP WITH TIME ZONE,
    
    -- Metadata
    description TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    revoked_at TIMESTAMP WITH TIME ZONE,
    revoked_by UUID REFERENCES users(id)
);

-- Create partial unique index for active key names
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_key_name 
    ON assignment_api_keys(tenant_id, key_name) 
    WHERE is_active = true;

-- =====================================================
-- Main Agent Assignments Table
-- =====================================================
CREATE TABLE IF NOT EXISTS agent_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Agent being assigned
    agent_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    
    -- Assignment target
    assignment_type assignment_type NOT NULL,
    target_id VARCHAR(255) NOT NULL,
    target_name VARCHAR(500),
    target_metadata JSONB DEFAULT '{}',
    
    -- Assignment scope and priority
    priority INTEGER DEFAULT 1,
    is_primary BOOLEAN DEFAULT false,
    is_active BOOLEAN DEFAULT true,
    
    -- Validity period
    valid_from TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    valid_until TIMESTAMP WITH TIME ZONE,
    
    -- Source tracking
    source VARCHAR(50) DEFAULT 'manual',
    external_reference_id VARCHAR(255),
    
    -- Metadata
    notes TEXT,
    tags VARCHAR(255)[],
    custom_fields JSONB DEFAULT '{}',
    
    -- Timestamps
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    created_by UUID REFERENCES users(id),
    updated_by UUID REFERENCES users(id)
);

-- Create partial unique index for active assignments
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_assignment 
    ON agent_assignments(tenant_id, agent_id, assignment_type, target_id) 
    WHERE is_active = true;

-- =====================================================
-- Assignment Conflicts Table
-- =====================================================
CREATE TABLE IF NOT EXISTS assignment_conflicts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- The new assignment that caused conflict
    new_assignment_id UUID REFERENCES agent_assignments(id) ON DELETE SET NULL,
    new_agent_id UUID NOT NULL REFERENCES users(id),
    
    -- The existing assignment that conflicts
    existing_assignment_id UUID REFERENCES agent_assignments(id) ON DELETE SET NULL,
    existing_agent_id UUID NOT NULL REFERENCES users(id),
    
    -- Conflict details
    assignment_type assignment_type NOT NULL,
    target_id VARCHAR(255) NOT NULL,
    target_name VARCHAR(500),
    
    -- Conflict status
    status conflict_status DEFAULT 'pending',
    resolution_action VARCHAR(50),
    resolution_notes TEXT,
    resolved_at TIMESTAMP WITH TIME ZONE,
    resolved_by UUID REFERENCES users(id),
    
    -- Auto-resolution metadata
    auto_resolution_reason TEXT,
    priority_comparison JSONB,
    
    -- Timestamps
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Create partial unique index for pending conflicts
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_pending_conflict 
    ON assignment_conflicts(tenant_id, new_agent_id, existing_agent_id, target_id) 
    WHERE status = 'pending';

-- =====================================================
-- Assignment Audit Log Table
-- =====================================================
CREATE TABLE IF NOT EXISTS assignment_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Action details
    action audit_action NOT NULL,
    action_description TEXT,
    
    -- Actor information
    actor_id UUID REFERENCES users(id),
    actor_email VARCHAR(255),
    actor_name VARCHAR(255),
    actor_role VARCHAR(100),
    actor_ip_address INET,
    actor_user_agent TEXT,
    
    -- Target information
    target_type VARCHAR(50),
    target_id UUID,
    
    -- Change details
    previous_state JSONB,
    new_state JSONB,
    changes JSONB,
    
    -- Request metadata
    request_id VARCHAR(100),
    api_key_id UUID,
    source VARCHAR(50),
    
    -- Additional context
    metadata JSONB DEFAULT '{}',
    
    -- Timestamp
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- =====================================================
-- Bulk Import Jobs Table
-- =====================================================
CREATE TABLE IF NOT EXISTS assignment_bulk_imports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Import details
    file_name VARCHAR(500),
    total_records INTEGER DEFAULT 0,
    processed_records INTEGER DEFAULT 0,
    successful_records INTEGER DEFAULT 0,
    failed_records INTEGER DEFAULT 0,
    conflict_records INTEGER DEFAULT 0,
    
    -- Status
    status VARCHAR(50) DEFAULT 'pending',
    error_message TEXT,
    
    -- Results
    results JSONB DEFAULT '[]',
    conflicts JSONB DEFAULT '[]',
    
    -- Source
    source VARCHAR(50),
    api_key_id UUID REFERENCES assignment_api_keys(id),
    
    -- Timestamps
    started_at TIMESTAMP WITH TIME ZONE,
    completed_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    created_by UUID REFERENCES users(id)
);

-- =====================================================
-- Indexes for Performance
-- =====================================================

-- Agent Assignments indexes
CREATE INDEX IF NOT EXISTS idx_agent_assignments_tenant ON agent_assignments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_agent_assignments_agent ON agent_assignments(agent_id);
CREATE INDEX IF NOT EXISTS idx_agent_assignments_target ON agent_assignments(assignment_type, target_id);
CREATE INDEX IF NOT EXISTS idx_agent_assignments_active ON agent_assignments(tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_agent_assignments_validity ON agent_assignments(valid_from, valid_until);
CREATE INDEX IF NOT EXISTS idx_agent_assignments_source ON agent_assignments(source);

-- Conflict indexes
CREATE INDEX IF NOT EXISTS idx_assignment_conflicts_tenant ON assignment_conflicts(tenant_id);
CREATE INDEX IF NOT EXISTS idx_assignment_conflicts_status ON assignment_conflicts(status);
CREATE INDEX IF NOT EXISTS idx_assignment_conflicts_target ON assignment_conflicts(target_id);
CREATE INDEX IF NOT EXISTS idx_assignment_conflicts_agents ON assignment_conflicts(new_agent_id, existing_agent_id);

-- Audit log indexes
CREATE INDEX IF NOT EXISTS idx_assignment_audit_tenant ON assignment_audit_logs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_assignment_audit_action ON assignment_audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_assignment_audit_actor ON assignment_audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_assignment_audit_created ON assignment_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assignment_audit_target ON assignment_audit_logs(target_type, target_id);

-- API Keys indexes
CREATE INDEX IF NOT EXISTS idx_assignment_api_keys_tenant ON assignment_api_keys(tenant_id);
CREATE INDEX IF NOT EXISTS idx_assignment_api_keys_prefix ON assignment_api_keys(key_prefix);
CREATE INDEX IF NOT EXISTS idx_assignment_api_keys_active ON assignment_api_keys(is_active);

-- Bulk import indexes
CREATE INDEX IF NOT EXISTS idx_assignment_bulk_tenant ON assignment_bulk_imports(tenant_id);
CREATE INDEX IF NOT EXISTS idx_assignment_bulk_status ON assignment_bulk_imports(status);

-- Target indexes
CREATE INDEX IF NOT EXISTS idx_assignment_targets_tenant ON assignment_targets(tenant_id);
CREATE INDEX IF NOT EXISTS idx_assignment_targets_type ON assignment_targets(target_type);
CREATE INDEX IF NOT EXISTS idx_assignment_targets_parent ON assignment_targets(parent_id);

-- =====================================================
-- Update timestamp triggers
-- =====================================================
CREATE OR REPLACE FUNCTION update_assignment_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_agent_assignments_updated ON agent_assignments;
CREATE TRIGGER trigger_agent_assignments_updated
    BEFORE UPDATE ON agent_assignments
    FOR EACH ROW
    EXECUTE FUNCTION update_assignment_timestamp();

DROP TRIGGER IF EXISTS trigger_assignment_conflicts_updated ON assignment_conflicts;
CREATE TRIGGER trigger_assignment_conflicts_updated
    BEFORE UPDATE ON assignment_conflicts
    FOR EACH ROW
    EXECUTE FUNCTION update_assignment_timestamp();

DROP TRIGGER IF EXISTS trigger_assignment_targets_updated ON assignment_targets;
CREATE TRIGGER trigger_assignment_targets_updated
    BEFORE UPDATE ON assignment_targets
    FOR EACH ROW
    EXECUTE FUNCTION update_assignment_timestamp();

-- (sample assignment targets are no longer created by the migration)


-- =====================================================
-- Comments for documentation
-- =====================================================
COMMENT ON TABLE agent_assignments IS 'Stores agent-to-zone/region/device assignments with support for conflict detection';
COMMENT ON TABLE assignment_conflicts IS 'Tracks conflicts when same target is assigned to multiple agents, requires resolution';
COMMENT ON TABLE assignment_audit_logs IS 'Complete audit trail for all assignment-related operations';
COMMENT ON TABLE assignment_api_keys IS 'API keys for external systems to feed assignment data via API';
COMMENT ON TABLE assignment_bulk_imports IS 'Tracks bulk import operations from external systems';
COMMENT ON TABLE assignment_targets IS 'Reference table for zones, regions, devices that can be assigned to agents';
