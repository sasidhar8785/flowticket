-- Migration: Add tables for Intelligent Operations Center and Zero-Trust Security Gateway
-- Version: 2025.10.01
-- Description: Creates tables for enterprise security features and operations intelligence

-- ============================================
-- SECURITY EVENTS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS security_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type VARCHAR(100) NOT NULL,
    user_id UUID REFERENCES users(id),
    tenant_id UUID REFERENCES tenants(id),
    session_id VARCHAR(255),
    ip_address INET,
    user_agent TEXT,
    device_hash VARCHAR(64),
    geo_location JSONB,
    details JSONB,
    risk_level VARCHAR(20) DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_security_events_tenant ON security_events(tenant_id);
CREATE INDEX idx_security_events_user ON security_events(user_id);
CREATE INDEX idx_security_events_type ON security_events(event_type);
CREATE INDEX idx_security_events_risk ON security_events(risk_level);
CREATE INDEX idx_security_events_created ON security_events(created_at);

-- ============================================
-- DEVICE REGISTRATIONS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS device_registrations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    device_hash VARCHAR(64) NOT NULL UNIQUE,
    device_info JSONB,
    ip_address INET,
    geo_location JSONB,
    trust_level VARCHAR(20) DEFAULT 'new' CHECK (trust_level IN ('new', 'verified', 'trusted', 'blocked')),
    last_seen TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_device_registrations_user ON device_registrations(user_id);
CREATE INDEX idx_device_registrations_tenant ON device_registrations(tenant_id);
CREATE INDEX idx_device_registrations_hash ON device_registrations(device_hash);

-- ============================================
-- AI TICKET ANALYSIS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS ai_ticket_analysis (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    analysis_data JSONB,
    routing_suggestion JSONB,
    confidence_score DECIMAL(3,2),
    feedback_received BOOLEAN DEFAULT FALSE,
    was_accurate BOOLEAN,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_ai_ticket_analysis_ticket ON ai_ticket_analysis(ticket_id);
CREATE INDEX idx_ai_ticket_analysis_tenant ON ai_ticket_analysis(tenant_id);

-- ============================================
-- AI FEEDBACK TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS ai_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_id UUID NOT NULL,
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    user_id UUID NOT NULL REFERENCES users(id),
    feedback_type VARCHAR(50) NOT NULL,
    was_accurate BOOLEAN NOT NULL,
    comments TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_ai_feedback_tenant ON ai_feedback(tenant_id);
CREATE INDEX idx_ai_feedback_type ON ai_feedback(feedback_type);

-- ============================================
-- TICKET ESCALATIONS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS ticket_escalations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    from_user_id UUID REFERENCES users(id),
    to_user_id UUID REFERENCES users(id),
    escalation_level INTEGER DEFAULT 1,
    reason TEXT,
    escalated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_ticket_escalations_ticket ON ticket_escalations(ticket_id);
CREATE INDEX idx_ticket_escalations_tenant ON ticket_escalations(tenant_id);

-- ============================================
-- TICKET RATINGS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS ticket_ratings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    user_id UUID NOT NULL REFERENCES users(id),
    rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
    feedback TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(ticket_id)
);

CREATE INDEX idx_ticket_ratings_tenant ON ticket_ratings(tenant_id);
CREATE INDEX idx_ticket_ratings_created ON ticket_ratings(created_at);

-- ============================================
-- SLA BREACHES TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS sla_breaches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    sla_policy_id UUID REFERENCES sla_policies(id),
    breach_type VARCHAR(50) NOT NULL CHECK (breach_type IN ('response', 'resolution', 'first_response')),
    breach_time TIMESTAMPTZ NOT NULL,
    resolved_at TIMESTAMPTZ,
    escalation_level INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_sla_breaches_ticket ON sla_breaches(ticket_id);
CREATE INDEX idx_sla_breaches_policy ON sla_breaches(sla_policy_id);
CREATE INDEX idx_sla_breaches_time ON sla_breaches(breach_time);

-- ============================================
-- ADD MISSING COLUMNS TO TICKETS TABLE
-- ============================================
DO $$
BEGIN
    -- Add sentiment_score column if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'sentiment_score') THEN
        ALTER TABLE tickets ADD COLUMN sentiment_score DECIMAL(3,2);
    END IF;
    
    -- Add first_response_at column if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'first_response_at') THEN
        ALTER TABLE tickets ADD COLUMN first_response_at TIMESTAMPTZ;
    END IF;
    
    -- Add sla_due_at column if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'sla_due_at') THEN
        ALTER TABLE tickets ADD COLUMN sla_due_at TIMESTAMPTZ;
    END IF;
    
    -- Add resolved_at column if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'resolved_at') THEN
        ALTER TABLE tickets ADD COLUMN resolved_at TIMESTAMPTZ;
    END IF;
    
    -- Add affected_service column if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'affected_service') THEN
        ALTER TABLE tickets ADD COLUMN affected_service VARCHAR(255);
    END IF;
    
    -- Add error_code column if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'error_code') THEN
        ALTER TABLE tickets ADD COLUMN error_code VARCHAR(100);
    END IF;
END $$;

-- ============================================
-- ADD MISSING COLUMNS TO USERS TABLE
-- ============================================
DO $$
BEGIN
    -- Add skills column if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'skills') THEN
        ALTER TABLE users ADD COLUMN skills TEXT;
    END IF;
    
    -- Add workload_capacity column if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'workload_capacity') THEN
        ALTER TABLE users ADD COLUMN workload_capacity DECIMAL(3,2) DEFAULT 1.0;
    END IF;
    
    -- Add team_id column if not exists
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'team_id') THEN
        ALTER TABLE users ADD COLUMN team_id UUID;
    END IF;
END $$;

-- ============================================
-- TEAMS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    name VARCHAR(100) NOT NULL,
    description TEXT,
    specialization VARCHAR(100),
    manager_id UUID REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_teams_tenant ON teams(tenant_id);

-- Add foreign key for team_id in users table
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.table_constraints 
        WHERE constraint_name = 'users_team_id_fkey'
    ) THEN
        ALTER TABLE users ADD CONSTRAINT users_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id);
    END IF;
END $$;

-- ============================================
-- KNOWLEDGE BASE ARTICLES TABLE (if not exists)
-- ============================================
CREATE TABLE IF NOT EXISTS knowledge_base_articles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    title VARCHAR(255) NOT NULL,
    content TEXT,
    tags TEXT[],
    status VARCHAR(20) DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
    category VARCHAR(100),
    author_id UUID REFERENCES users(id),
    views INTEGER DEFAULT 0,
    helpful_votes INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_kb_articles_tenant ON knowledge_base_articles(tenant_id);
CREATE INDEX idx_kb_articles_status ON knowledge_base_articles(status);

-- ============================================
-- SLA POLICIES TABLE (if not exists)
-- ============================================
CREATE TABLE IF NOT EXISTS sla_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    name VARCHAR(100) NOT NULL,
    description TEXT,
    priority VARCHAR(20),
    category VARCHAR(100),
    first_response_time INTEGER, -- minutes
    response_time INTEGER, -- minutes
    resolution_time INTEGER, -- minutes
    business_hours_only BOOLEAN DEFAULT FALSE,
    business_hours_start TIME DEFAULT '09:00:00',
    business_hours_end TIME DEFAULT '17:00:00',
    business_days TEXT[] DEFAULT ARRAY['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
    timezone VARCHAR(50) DEFAULT 'UTC',
    escalation_enabled BOOLEAN DEFAULT FALSE,
    escalation_time INTEGER, -- minutes
    escalation_assignee_id UUID REFERENCES users(id),
    is_active BOOLEAN DEFAULT TRUE,
    is_default BOOLEAN DEFAULT FALSE,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_sla_policies_tenant ON sla_policies(tenant_id);
CREATE INDEX idx_sla_policies_active ON sla_policies(is_active);

-- ============================================
-- WORKFLOW RULES TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS workflow_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    name VARCHAR(100) NOT NULL,
    rule_type VARCHAR(50) NOT NULL,
    conditions JSONB,
    actions JSONB,
    is_active BOOLEAN DEFAULT TRUE,
    priority INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_workflow_rules_tenant ON workflow_rules(tenant_id);
CREATE INDEX idx_workflow_rules_type ON workflow_rules(rule_type);

-- ============================================
-- GRANT PERMISSIONS
-- ============================================
-- Grant permissions to flowticket user
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO flowticket;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO flowticket;

COMMENT ON TABLE security_events IS 'Stores all security-related events for audit and compliance';
COMMENT ON TABLE device_registrations IS 'Tracks registered devices for zero-trust authentication';
COMMENT ON TABLE ai_ticket_analysis IS 'Stores AI analysis results for tickets';
COMMENT ON TABLE ai_feedback IS 'Stores user feedback on AI predictions for learning';
COMMENT ON TABLE ticket_escalations IS 'Tracks ticket escalation history';
COMMENT ON TABLE ticket_ratings IS 'Stores customer satisfaction ratings for tickets';
COMMENT ON TABLE sla_breaches IS 'Records SLA breach events';
COMMENT ON TABLE teams IS 'Manages teams within tenants';
COMMENT ON TABLE knowledge_base_articles IS 'Stores knowledge base articles';
COMMENT ON TABLE sla_policies IS 'Defines SLA policies per tenant';
COMMENT ON TABLE workflow_rules IS 'Stores workflow automation rules';
