-- Security Hardening Database Schema
-- Supporting tables for enterprise security features with proper tenant isolation

-- Drop existing tables if they exist (for clean reinstall)
DROP TABLE IF EXISTS security_scans CASCADE;
DROP TABLE IF EXISTS security_incidents CASCADE;
DROP TABLE IF EXISTS user_sessions CASCADE;
DROP TABLE IF EXISTS compliance_reports CASCADE;
DROP TABLE IF EXISTS threat_intelligence CASCADE;

-- Security Scans Storage
CREATE TABLE security_scans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    scan_type VARCHAR(50) NOT NULL CHECK (scan_type IN ('quick', 'full', 'targeted')),
    results JSONB NOT NULL,
    overall_risk VARCHAR(20) NOT NULL CHECK (overall_risk IN ('low', 'medium', 'high', 'critical')),
    initiated_by UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_security_scans_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_security_scans_user FOREIGN KEY (initiated_by) REFERENCES users(id) ON DELETE CASCADE
);

-- Security Incidents Storage
CREATE TABLE security_incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    incident_type VARCHAR(100) NOT NULL,
    severity VARCHAR(20) NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    description TEXT NOT NULL,
    affected_systems JSONB DEFAULT '[]',
    reported_by UUID NOT NULL,
    source_ip INET,
    status VARCHAR(20) DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'resolved', 'closed')),
    resolved_at TIMESTAMP WITH TIME ZONE,
    resolution_notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_security_incidents_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_security_incidents_user FOREIGN KEY (reported_by) REFERENCES users(id) ON DELETE CASCADE
);

-- Enhanced User Sessions with Security Tracking
CREATE TABLE user_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    user_id UUID NOT NULL,
    session_token VARCHAR(255) NOT NULL UNIQUE,
    ip_address INET,
    user_agent TEXT,
    device_fingerprint VARCHAR(255),
    is_active BOOLEAN DEFAULT true,
    last_activity TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    login_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    logout_at TIMESTAMP WITH TIME ZONE,
    security_flags JSONB DEFAULT '{}',
    
    -- Foreign key constraints
    CONSTRAINT fk_user_sessions_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_user_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Compliance Reports Storage
CREATE TABLE compliance_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    framework VARCHAR(50) NOT NULL CHECK (framework IN ('SOC2', 'ISO27001', 'GDPR', 'HIPAA', 'PCI-DSS')),
    compliance_data JSONB NOT NULL,
    overall_score DECIMAL(5,2) CHECK (overall_score >= 0 AND overall_score <= 100),
    compliance_status VARCHAR(20) DEFAULT 'pending' CHECK (compliance_status IN ('compliant', 'non-compliant', 'pending', 'partial')),
    generated_by UUID NOT NULL,
    valid_until TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_compliance_reports_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_compliance_reports_user FOREIGN KEY (generated_by) REFERENCES users(id) ON DELETE CASCADE
);

-- Threat Intelligence Storage
CREATE TABLE threat_intelligence (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    threat_type VARCHAR(100) NOT NULL,
    threat_level VARCHAR(20) NOT NULL CHECK (threat_level IN ('low', 'medium', 'high', 'critical')),
    source_ip INET,
    source_country VARCHAR(2),
    attack_vector VARCHAR(100),
    payload_hash VARCHAR(64),
    detection_method VARCHAR(100),
    raw_data JSONB,
    is_blocked BOOLEAN DEFAULT false,
    first_seen TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    last_seen TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    occurrences INTEGER DEFAULT 1,
    
    -- Foreign key constraints
    CONSTRAINT fk_threat_intelligence_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- Security Audit Trail Enhancement
CREATE TABLE security_audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    user_id UUID,
    event_type VARCHAR(100) NOT NULL,
    event_category VARCHAR(50) NOT NULL,
    resource_type VARCHAR(50),
    resource_id VARCHAR(255),
    old_values JSONB,
    new_values JSONB,
    ip_address INET,
    user_agent TEXT,
    session_id UUID,
    risk_score INTEGER DEFAULT 0 CHECK (risk_score >= 0 AND risk_score <= 100),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_security_audit_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_security_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- Security Configuration per Tenant
CREATE TABLE security_configurations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL UNIQUE,
    password_policy JSONB DEFAULT '{
        "min_length": 8,
        "require_uppercase": true,
        "require_lowercase": true,
        "require_numbers": true,
        "require_symbols": true,
        "max_age_days": 90,
        "history_count": 5
    }',
    session_policy JSONB DEFAULT '{
        "max_session_duration": 480,
        "idle_timeout": 30,
        "concurrent_sessions": 3,
        "require_2fa": false
    }',
    access_policy JSONB DEFAULT '{
        "max_login_attempts": 5,
        "lockout_duration": 15,
        "ip_whitelist": [],
        "geo_restrictions": []
    }',
    encryption_settings JSONB DEFAULT '{
        "data_at_rest": true,
        "data_in_transit": true,
        "key_rotation_days": 90
    }',
    compliance_requirements JSONB DEFAULT '[]',
    security_notifications JSONB DEFAULT '{
        "failed_logins": true,
        "admin_changes": true,
        "data_exports": true,
        "security_scans": true
    }',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_security_config_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- Indexes for performance optimization
CREATE INDEX idx_security_scans_tenant_created ON security_scans(tenant_id, created_at DESC);
CREATE INDEX idx_security_scans_risk ON security_scans(overall_risk, created_at DESC);
CREATE INDEX idx_security_incidents_tenant_status ON security_incidents(tenant_id, status, created_at DESC);
CREATE INDEX idx_security_incidents_severity ON security_incidents(tenant_id, severity, created_at DESC);
CREATE INDEX idx_user_sessions_tenant_active ON user_sessions(tenant_id, is_active, last_activity DESC);
CREATE INDEX idx_user_sessions_user ON user_sessions(user_id, is_active);
CREATE INDEX idx_compliance_reports_tenant_framework ON compliance_reports(tenant_id, framework, created_at DESC);
CREATE INDEX idx_threat_intelligence_tenant_type ON threat_intelligence(tenant_id, threat_type, last_seen DESC);
CREATE INDEX idx_threat_intelligence_ip ON threat_intelligence(source_ip, threat_level);
CREATE INDEX idx_security_audit_tenant_category ON security_audit_events(tenant_id, event_category, created_at DESC);
CREATE INDEX idx_security_audit_user ON security_audit_events(user_id, created_at DESC);
CREATE INDEX idx_security_audit_risk ON security_audit_events(tenant_id, risk_score DESC, created_at DESC);

-- Row Level Security (RLS) for tenant isolation
ALTER TABLE security_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE threat_intelligence ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_configurations ENABLE ROW LEVEL SECURITY;

-- RLS Policies
CREATE POLICY security_scans_tenant_isolation ON security_scans
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY security_incidents_tenant_isolation ON security_incidents
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY user_sessions_tenant_isolation ON user_sessions
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY compliance_reports_tenant_isolation ON compliance_reports
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY threat_intelligence_tenant_isolation ON threat_intelligence
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY security_audit_tenant_isolation ON security_audit_events
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY security_config_tenant_isolation ON security_configurations
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

-- Default security configurations for existing tenants
INSERT INTO security_configurations (tenant_id)
SELECT id
FROM tenants
WHERE id NOT IN (SELECT tenant_id FROM security_configurations)
ON CONFLICT (tenant_id) DO NOTHING;

-- Update timestamps trigger function
CREATE OR REPLACE FUNCTION update_security_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Apply update trigger to relevant tables
CREATE TRIGGER security_incidents_updated_at
    BEFORE UPDATE ON security_incidents
    FOR EACH ROW
    EXECUTE FUNCTION update_security_updated_at();

CREATE TRIGGER security_config_updated_at
    BEFORE UPDATE ON security_configurations
    FOR EACH ROW
    EXECUTE FUNCTION update_security_updated_at();

-- Sample security data for testing (default tenant only)
DO $$
DECLARE
    default_tenant_id UUID;
    admin_user_id UUID;
BEGIN
    -- Get default tenant
    SELECT id INTO default_tenant_id FROM tenants WHERE name = 'Default Organization' LIMIT 1;
    
    IF default_tenant_id IS NOT NULL THEN
        -- Get admin user
        SELECT id INTO admin_user_id FROM users WHERE tenant_id = default_tenant_id AND role = 'admin' LIMIT 1;
        
        IF admin_user_id IS NOT NULL THEN
            -- Insert sample security scan
            INSERT INTO security_scans (tenant_id, scan_type, results, overall_risk, initiated_by)
            VALUES (
                default_tenant_id,
                'quick',
                '{"summary": {"overallRisk": "low", "criticalIssues": 0, "highIssues": 0, "mediumIssues": 1, "lowIssues": 2}}',
                'low',
                admin_user_id
            ) ON CONFLICT DO NOTHING;
            
            -- Insert sample compliance report
            INSERT INTO compliance_reports (tenant_id, framework, compliance_data, overall_score, compliance_status, generated_by)
            VALUES (
                default_tenant_id,
                'SOC2',
                '{"accessControls": {"status": "compliant"}, "dataEncryption": {"status": "compliant"}}',
                85.5,
                'compliant',
                admin_user_id
            ) ON CONFLICT DO NOTHING;
        END IF;
    END IF;
END $$;

-- Security analytics views
CREATE OR REPLACE VIEW security_dashboard AS
SELECT 
    t.name as tenant_name,
    COUNT(CASE WHEN si.severity = 'critical' THEN 1 END) as critical_incidents,
    COUNT(CASE WHEN si.severity = 'high' THEN 1 END) as high_incidents,
    COUNT(CASE WHEN si.severity = 'medium' THEN 1 END) as medium_incidents,
    COUNT(CASE WHEN si.severity = 'low' THEN 1 END) as low_incidents,
    MAX(ss.created_at) as last_scan_date,
    MAX(ss.overall_risk) as last_scan_risk
FROM tenants t
LEFT JOIN security_incidents si ON t.id = si.tenant_id AND si.created_at >= NOW() - INTERVAL '30 days'
LEFT JOIN security_scans ss ON t.id = ss.tenant_id
GROUP BY t.id, t.name
ORDER BY critical_incidents DESC, high_incidents DESC;

CREATE OR REPLACE VIEW threat_summary AS
SELECT 
    t.name as tenant_name,
    ti.threat_type,
    COUNT(*) as occurrence_count,
    MAX(ti.threat_level) as max_threat_level,
    COUNT(DISTINCT ti.source_ip) as unique_sources,
    MAX(ti.last_seen) as last_occurrence
FROM threat_intelligence ti
JOIN tenants t ON ti.tenant_id = t.id
WHERE ti.first_seen >= NOW() - INTERVAL '7 days'
GROUP BY t.name, ti.threat_type
ORDER BY occurrence_count DESC;

COMMENT ON TABLE security_scans IS 'Storage for security vulnerability scans with tenant isolation';
COMMENT ON TABLE security_incidents IS 'Security incident tracking and management';
COMMENT ON TABLE user_sessions IS 'Enhanced user session tracking with security monitoring';
COMMENT ON TABLE compliance_reports IS 'Compliance framework reports (SOC2, ISO27001, GDPR, HIPAA)';
COMMENT ON TABLE threat_intelligence IS 'Threat intelligence data and attack patterns';
COMMENT ON TABLE security_audit_events IS 'Comprehensive security audit trail';
COMMENT ON TABLE security_configurations IS 'Per-tenant security policy configurations';