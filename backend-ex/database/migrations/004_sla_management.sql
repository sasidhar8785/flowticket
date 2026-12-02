-- SLA Management System Database Schema

-- SLA Policies Table
CREATE TABLE IF NOT EXISTS sla_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    priority VARCHAR(20) DEFAULT 'medium',
    category VARCHAR(100),
    
    -- Response time targets (in minutes)
    first_response_time INTEGER NOT NULL DEFAULT 240, -- 4 hours default
    response_time INTEGER NOT NULL DEFAULT 480, -- 8 hours default
    resolution_time INTEGER NOT NULL DEFAULT 1440, -- 24 hours default
    
    -- Business hours configuration
    business_hours_only BOOLEAN DEFAULT true,
    business_hours_start TIME DEFAULT '09:00:00',
    business_hours_end TIME DEFAULT '17:00:00',
    business_days INTEGER[] DEFAULT ARRAY[1,2,3,4,5], -- Monday to Friday
    timezone VARCHAR(50) DEFAULT 'UTC',
    
    -- Escalation configuration
    escalation_enabled BOOLEAN DEFAULT false,
    escalation_time INTEGER, -- Minutes before escalation
    escalation_assignee_id UUID REFERENCES users(id),
    
    -- Status and metadata
    is_active BOOLEAN DEFAULT true,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- SLA Metrics Tracking Table
CREATE TABLE IF NOT EXISTS sla_metrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR(20) NOT NULL REFERENCES tickets(id),
    sla_policy_id UUID NOT NULL REFERENCES sla_policies(id),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    
    -- Timestamps for tracking
    ticket_created_at TIMESTAMP NOT NULL,
    first_response_at TIMESTAMP,
    last_response_at TIMESTAMP,
    resolved_at TIMESTAMP,
    escalated_at TIMESTAMP,
    
    -- Calculated metrics (in minutes)
    first_response_time INTEGER,
    total_response_time INTEGER,
    resolution_time INTEGER,
    
    -- Breach tracking
    first_response_breached BOOLEAN DEFAULT false,
    response_time_breached BOOLEAN DEFAULT false,
    resolution_time_breached BOOLEAN DEFAULT false,
    
    -- Breach times (when SLA was actually breached)
    first_response_breach_at TIMESTAMP,
    response_time_breach_at TIMESTAMP,
    resolution_time_breach_at TIMESTAMP,
    
    -- Business hours calculations
    business_hours_first_response INTEGER,
    business_hours_resolution INTEGER,
    
    -- Status
    status VARCHAR(20) DEFAULT 'active',
    
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- SLA Breach Alerts Table
CREATE TABLE IF NOT EXISTS sla_breach_alerts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sla_metric_id UUID NOT NULL REFERENCES sla_metrics(id),
    ticket_id VARCHAR(20) NOT NULL REFERENCES tickets(id),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    
    breach_type VARCHAR(20) NOT NULL,
    breach_time TIMESTAMP NOT NULL,
    severity VARCHAR(20) DEFAULT 'medium',
    
    -- Alert details
    message TEXT,
    notified_users UUID[] DEFAULT ARRAY[]::UUID[],
    notification_sent BOOLEAN DEFAULT false,
    notification_sent_at TIMESTAMP,
    
    -- Resolution
    acknowledged BOOLEAN DEFAULT false,
    acknowledged_by UUID REFERENCES users(id),
    acknowledged_at TIMESTAMP,
    
    created_at TIMESTAMP DEFAULT NOW()
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_sla_policies_tenant_active ON sla_policies(tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_sla_policies_priority_category ON sla_policies(priority, category);

CREATE INDEX IF NOT EXISTS idx_sla_metrics_ticket ON sla_metrics(ticket_id);
CREATE INDEX IF NOT EXISTS idx_sla_metrics_tenant ON sla_metrics(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sla_metrics_status ON sla_metrics(status);
CREATE INDEX IF NOT EXISTS idx_sla_metrics_breach ON sla_metrics(first_response_breached, response_time_breached, resolution_time_breached);

CREATE INDEX IF NOT EXISTS idx_sla_breach_alerts_ticket ON sla_breach_alerts(ticket_id);
CREATE INDEX IF NOT EXISTS idx_sla_breach_alerts_tenant ON sla_breach_alerts(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sla_breach_alerts_type ON sla_breach_alerts(breach_type);
CREATE INDEX IF NOT EXISTS idx_sla_breach_alerts_unacknowledged ON sla_breach_alerts(acknowledged) WHERE acknowledged = false;

-- Triggers for automatic timestamp updates
CREATE OR REPLACE FUNCTION update_sla_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_sla_policies_updated_at
    BEFORE UPDATE ON sla_policies
    FOR EACH ROW
    EXECUTE FUNCTION update_sla_updated_at();

CREATE TRIGGER trigger_sla_metrics_updated_at
    BEFORE UPDATE ON sla_metrics
    FOR EACH ROW
    EXECUTE FUNCTION update_sla_updated_at();

-- (sample SLA policies are created by `npm run seed`)

