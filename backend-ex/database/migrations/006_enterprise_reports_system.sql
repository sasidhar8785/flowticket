-- ================================================================
-- Migration: 006_enterprise_reports_system.sql
-- Description: Enterprise-grade reporting system for FlowTicketVerse
-- Created: 2025-08-21
-- Dependencies: Requires existing tenants, users, and tickets tables
-- ================================================================

-- Custom Reports Table - Store user-defined report configurations
CREATE TABLE IF NOT EXISTS custom_reports (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    tenant_id UUID NOT NULL,
    created_by UUID NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    report_type VARCHAR(50) NOT NULL CHECK (report_type IN ('dashboard', 'analytics', 'tickets', 'users', 'performance', 'custom')),
    configuration JSONB NOT NULL, -- Store query params, filters, grouping, etc.
    is_public BOOLEAN DEFAULT false,
    is_template BOOLEAN DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_custom_reports_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_custom_reports_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

-- Report Executions - Track when reports are run and cache results
CREATE TABLE IF NOT EXISTS report_executions (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    report_id UUID,
    tenant_id UUID NOT NULL,
    executed_by UUID NOT NULL,
    execution_type VARCHAR(20) NOT NULL CHECK (execution_type IN ('manual', 'scheduled', 'api')),
    parameters JSONB,
    status VARCHAR(20) DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
    result_data JSONB,
    execution_time_ms INTEGER,
    error_message TEXT,
    started_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP WITH TIME ZONE,
    expires_at TIMESTAMP WITH TIME ZONE DEFAULT (CURRENT_TIMESTAMP + INTERVAL '24 hours'),
    CONSTRAINT fk_report_executions_report FOREIGN KEY (report_id) REFERENCES custom_reports(id) ON DELETE CASCADE,
    CONSTRAINT fk_report_executions_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_report_executions_user FOREIGN KEY (executed_by) REFERENCES users(id) ON DELETE CASCADE
);

-- Report Subscriptions - For scheduled reports and notifications
CREATE TABLE IF NOT EXISTS report_subscriptions (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    report_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    user_id UUID NOT NULL,
    schedule_cron VARCHAR(100) NOT NULL, -- Cron expression for scheduling
    is_active BOOLEAN DEFAULT true,
    delivery_method VARCHAR(20) DEFAULT 'email' CHECK (delivery_method IN ('email', 'webhook', 'dashboard')),
    delivery_config JSONB, -- Email addresses, webhook URLs, etc.
    last_executed_at TIMESTAMP WITH TIME ZONE,
    next_execution_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_report_subscriptions_report FOREIGN KEY (report_id) REFERENCES custom_reports(id) ON DELETE CASCADE,
    CONSTRAINT fk_report_subscriptions_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_report_subscriptions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Report Templates - Pre-built enterprise report templates
CREATE TABLE IF NOT EXISTS report_templates (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(50) NOT NULL,
    report_type VARCHAR(50) NOT NULL,
    configuration JSONB NOT NULL,
    is_system_template BOOLEAN DEFAULT true,
    preview_image_url VARCHAR(500),
    tags TEXT[],
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Dashboard Widgets - For customizable dashboards
CREATE TABLE IF NOT EXISTS dashboard_widgets (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    tenant_id UUID NOT NULL,
    user_id UUID NOT NULL,
    widget_type VARCHAR(50) NOT NULL CHECK (widget_type IN ('chart', 'metric', 'table', 'kpi', 'trend')),
    title VARCHAR(255) NOT NULL,
    configuration JSONB NOT NULL,
    position_x INTEGER DEFAULT 0,
    position_y INTEGER DEFAULT 0,
    width INTEGER DEFAULT 4,
    height INTEGER DEFAULT 3,
    is_visible BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_dashboard_widgets_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_dashboard_widgets_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Report Shares - For sharing reports with specific users or making them public
CREATE TABLE IF NOT EXISTS report_shares (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    report_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    shared_by UUID NOT NULL,
    shared_with UUID,
    share_type VARCHAR(20) NOT NULL CHECK (share_type IN ('user', 'role', 'public', 'link')),
    permissions VARCHAR(20) DEFAULT 'view' CHECK (permissions IN ('view', 'edit', 'admin')),
    expires_at TIMESTAMP WITH TIME ZONE,
    access_token VARCHAR(255), -- For link-based sharing
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_report_shares_report FOREIGN KEY (report_id) REFERENCES custom_reports(id) ON DELETE CASCADE,
    CONSTRAINT fk_report_shares_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_report_shares_shared_by FOREIGN KEY (shared_by) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_report_shares_shared_with FOREIGN KEY (shared_with) REFERENCES users(id) ON DELETE CASCADE
);

-- Performance Analytics Cache - For caching expensive analytical queries
CREATE TABLE IF NOT EXISTS reports_analytics_cache (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    tenant_id UUID NOT NULL,
    cache_key VARCHAR(255) NOT NULL,
    cache_type VARCHAR(50) NOT NULL,
    data JSONB NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT fk_reports_analytics_cache_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE (tenant_id, cache_key)
);

-- Audit Trail for Reports - Track all report-related activities
CREATE TABLE IF NOT EXISTS report_audit_log (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    tenant_id UUID NOT NULL,
    user_id UUID NOT NULL,
    action VARCHAR(50) NOT NULL,
    resource_type VARCHAR(50) NOT NULL,
    resource_id UUID,
    details JSONB,
    ip_address INET,
    user_agent TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_report_audit_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_report_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ================================================================
-- INDEXES FOR PERFORMANCE OPTIMIZATION
-- ================================================================

CREATE INDEX IF NOT EXISTS idx_custom_reports_tenant_id ON custom_reports(tenant_id);
CREATE INDEX IF NOT EXISTS idx_custom_reports_created_by ON custom_reports(created_by);
CREATE INDEX IF NOT EXISTS idx_custom_reports_type ON custom_reports(report_type);
CREATE INDEX IF NOT EXISTS idx_custom_reports_is_public ON custom_reports(is_public);
CREATE INDEX IF NOT EXISTS idx_custom_reports_created_at ON custom_reports(created_at);

CREATE INDEX IF NOT EXISTS idx_report_executions_tenant_id ON report_executions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_report_executions_report_id ON report_executions(report_id);
CREATE INDEX IF NOT EXISTS idx_report_executions_status ON report_executions(status);
CREATE INDEX IF NOT EXISTS idx_report_executions_started_at ON report_executions(started_at);
CREATE INDEX IF NOT EXISTS idx_report_executions_expires_at ON report_executions(expires_at);

CREATE INDEX IF NOT EXISTS idx_report_subscriptions_tenant_id ON report_subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_report_subscriptions_user_id ON report_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_report_subscriptions_active ON report_subscriptions(is_active);
CREATE INDEX IF NOT EXISTS idx_report_subscriptions_next_execution ON report_subscriptions(next_execution_at);

CREATE INDEX IF NOT EXISTS idx_report_templates_category ON report_templates(category);
CREATE INDEX IF NOT EXISTS idx_report_templates_type ON report_templates(report_type);
CREATE INDEX IF NOT EXISTS idx_report_templates_system ON report_templates(is_system_template);

CREATE INDEX IF NOT EXISTS idx_dashboard_widgets_tenant_id ON dashboard_widgets(tenant_id);
CREATE INDEX IF NOT EXISTS idx_dashboard_widgets_user_id ON dashboard_widgets(user_id);
CREATE INDEX IF NOT EXISTS idx_dashboard_widgets_type ON dashboard_widgets(widget_type);

CREATE INDEX IF NOT EXISTS idx_report_shares_report_id ON report_shares(report_id);
CREATE INDEX IF NOT EXISTS idx_report_shares_tenant_id ON report_shares(tenant_id);
CREATE INDEX IF NOT EXISTS idx_report_shares_shared_with ON report_shares(shared_with);
CREATE INDEX IF NOT EXISTS idx_report_shares_type ON report_shares(share_type);
CREATE INDEX IF NOT EXISTS idx_report_shares_token ON report_shares(access_token);

CREATE INDEX IF NOT EXISTS idx_reports_analytics_cache_tenant_key ON reports_analytics_cache(tenant_id, cache_key);
CREATE INDEX IF NOT EXISTS idx_reports_analytics_cache_expires ON reports_analytics_cache(expires_at);

CREATE INDEX IF NOT EXISTS idx_report_audit_tenant_id ON report_audit_log(tenant_id);
CREATE INDEX IF NOT EXISTS idx_report_audit_user_id ON report_audit_log(user_id);
CREATE INDEX IF NOT EXISTS idx_report_audit_action ON report_audit_log(action);
CREATE INDEX IF NOT EXISTS idx_report_audit_created_at ON report_audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_report_audit_resource ON report_audit_log(resource_type, resource_id);

-- ================================================================
-- TRIGGERS FOR AUTOMATIC TIMESTAMP UPDATES
-- ================================================================

-- Function to automatically update updated_at timestamps
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Create triggers for updated_at columns
CREATE TRIGGER update_custom_reports_updated_at 
    BEFORE UPDATE ON custom_reports 
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_report_subscriptions_updated_at 
    BEFORE UPDATE ON report_subscriptions 
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_report_templates_updated_at 
    BEFORE UPDATE ON report_templates 
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_dashboard_widgets_updated_at 
    BEFORE UPDATE ON dashboard_widgets 
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ================================================================
-- INSERT DEFAULT ENTERPRISE REPORT TEMPLATES
-- ================================================================

INSERT INTO report_templates (name, description, category, report_type, configuration, tags) VALUES
('Ticket Performance Dashboard', 'Comprehensive overview of ticket metrics and performance indicators', 'Performance', 'dashboard', 
'{"metrics": ["total_tickets", "resolved_tickets", "avg_resolution_time", "customer_satisfaction"], "charts": ["ticket_trends", "priority_distribution", "status_breakdown"], "filters": ["date_range", "priority", "status", "assignee"]}', 
ARRAY['tickets', 'performance', 'dashboard']),

('Agent Productivity Report', 'Detailed analysis of agent performance and productivity metrics', 'Performance', 'analytics', 
'{"metrics": ["tickets_resolved", "avg_response_time", "customer_rating", "workload"], "groupBy": "agent", "charts": ["productivity_trends", "response_time_analysis"], "filters": ["date_range", "team", "agent"]}', 
ARRAY['agents', 'productivity', 'performance']),

('Customer Satisfaction Analysis', 'Track customer satisfaction scores and feedback trends', 'Analytics', 'analytics', 
'{"metrics": ["satisfaction_score", "feedback_count", "satisfaction_trend"], "charts": ["satisfaction_over_time", "rating_distribution"], "filters": ["date_range", "customer_segment"]}', 
ARRAY['customer', 'satisfaction', 'feedback']),

('SLA Compliance Report', 'Monitor service level agreement compliance and breach analysis', 'Compliance', 'performance', 
'{"metrics": ["sla_compliance_rate", "breached_tickets", "avg_resolution_within_sla"], "charts": ["sla_trends", "breach_analysis"], "filters": ["date_range", "sla_type", "priority"]}', 
ARRAY['sla', 'compliance', 'performance']),

('Revenue Impact Analysis', 'Analyze the revenue impact of support tickets and customer issues', 'Financial', 'analytics', 
'{"metrics": ["revenue_at_risk", "customer_lifetime_value", "churn_risk"], "charts": ["revenue_trends", "impact_analysis"], "filters": ["date_range", "customer_tier", "issue_type"]}', 
ARRAY['revenue', 'financial', 'impact']),

('Team Performance Overview', 'Comprehensive team performance metrics and comparison', 'Team', 'dashboard', 
'{"metrics": ["team_productivity", "ticket_distribution", "team_satisfaction"], "charts": ["team_comparison", "workload_distribution"], "filters": ["date_range", "team", "department"]}', 
ARRAY['team', 'performance', 'comparison']),

('Executive Summary Report', 'High-level metrics and KPIs for executive leadership', 'Executive', 'dashboard', 
'{"metrics": ["total_revenue_impact", "customer_health_score", "operational_efficiency", "team_performance"], "charts": ["executive_kpis", "trend_analysis"], "filters": ["date_range", "business_unit"]}', 
ARRAY['executive', 'kpi', 'summary']),

('Real-time Operations Dashboard', 'Live operational metrics for monitoring current system status', 'Operations', 'dashboard', 
'{"metrics": ["active_tickets", "response_times", "system_load", "agent_availability"], "charts": ["real_time_metrics", "system_health"], "refresh": "auto", "filters": ["time_window"]}', 
ARRAY['operations', 'real-time', 'monitoring'])

ON CONFLICT DO NOTHING;

-- ================================================================
-- CREATE VIEWS FOR COMMON REPORT QUERIES
-- ================================================================

-- View for ticket metrics by tenant
CREATE OR REPLACE VIEW v_ticket_metrics AS
SELECT 
    t.tenant_id,
    tn.name as tenant_name,
    COUNT(*) as total_tickets,
    COUNT(CASE WHEN t.status = 'open' THEN 1 END) as open_tickets,
    COUNT(CASE WHEN t.status = 'in_progress' THEN 1 END) as in_progress_tickets,
    COUNT(CASE WHEN t.status = 'resolved' THEN 1 END) as resolved_tickets,
    COUNT(CASE WHEN t.status = 'closed' THEN 1 END) as closed_tickets,
    COUNT(CASE WHEN t.priority = 'critical' THEN 1 END) as critical_tickets,
    COUNT(CASE WHEN t.priority = 'high' THEN 1 END) as high_priority_tickets,
    AVG(CASE 
        WHEN t.status IN ('resolved', 'closed') AND t.resolved_at IS NOT NULL 
        THEN EXTRACT(EPOCH FROM (t.resolved_at - t.created_at))/3600 
        ELSE NULL 
    END) as avg_resolution_hours,
    DATE_TRUNC('day', MAX(t.created_at)) as last_ticket_date
FROM tickets t
JOIN tenants tn ON t.tenant_id = tn.id
GROUP BY t.tenant_id, tn.name;

-- View for agent performance metrics
CREATE OR REPLACE VIEW v_agent_performance AS
SELECT 
    t.tenant_id,
    t.assigned_to as agent_id,
    u.name as agent_name,
    u.email as agent_email,
    COUNT(*) as total_assigned,
    COUNT(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 END) as resolved_tickets,
    COUNT(CASE WHEN t.status = 'open' THEN 1 END) as open_tickets,
    COUNT(CASE WHEN t.status = 'in_progress' THEN 1 END) as in_progress_tickets,
    AVG(CASE 
        WHEN t.status IN ('resolved', 'closed') AND t.resolved_at IS NOT NULL 
        THEN EXTRACT(EPOCH FROM (t.resolved_at - t.created_at))/3600 
        ELSE NULL 
    END) as avg_resolution_hours,
    COUNT(CASE WHEN t.priority = 'critical' THEN 1 END) as critical_tickets_handled,
    ROUND(
        CASE 
            WHEN COUNT(*) > 0 
            THEN (COUNT(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 END)::NUMERIC / COUNT(*)::NUMERIC) * 100 
            ELSE 0 
        END::NUMERIC, 2
    ) as resolution_rate_percent
FROM tickets t
JOIN users u ON t.assigned_to = u.id
WHERE t.assigned_to IS NOT NULL
GROUP BY t.tenant_id, t.assigned_to, u.name, u.email;

-- ================================================================
-- ANALYTICS FUNCTIONS
-- ================================================================

-- Function to calculate ticket trends for a specific period
CREATE OR REPLACE FUNCTION get_ticket_trends(
    p_tenant_id UUID,
    p_start_date TIMESTAMP WITH TIME ZONE,
    p_end_date TIMESTAMP WITH TIME ZONE,
    p_granularity VARCHAR DEFAULT 'day'
)
RETURNS TABLE (
    period TIMESTAMP WITH TIME ZONE,
    tickets_created INTEGER,
    tickets_resolved INTEGER,
    avg_resolution_hours NUMERIC
) AS $$
DECLARE
    date_trunc_format VARCHAR;
BEGIN
    CASE p_granularity
        WHEN 'hour' THEN date_trunc_format := 'hour';
        WHEN 'week' THEN date_trunc_format := 'week';
        WHEN 'month' THEN date_trunc_format := 'month';
        ELSE date_trunc_format := 'day';
    END CASE;

    RETURN QUERY
    SELECT 
        DATE_TRUNC(date_trunc_format, t.created_at) as period,
        COUNT(*)::INTEGER as tickets_created,
        COUNT(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 END)::INTEGER as tickets_resolved,
        ROUND(AVG((CASE 
            WHEN t.status IN ('resolved', 'closed') AND t.resolved_at IS NOT NULL 
            THEN EXTRACT(EPOCH FROM (t.resolved_at - t.created_at))/3600 
            ELSE NULL 
        END)::NUMERIC), 2) as avg_resolution_hours
    FROM tickets t
    WHERE t.tenant_id = p_tenant_id 
        AND t.created_at BETWEEN p_start_date AND p_end_date
    GROUP BY DATE_TRUNC(date_trunc_format, t.created_at)
    ORDER BY period ASC;
END;
$$ LANGUAGE plpgsql;

-- ================================================================
-- CLEANUP PROCEDURES
-- ================================================================

-- Function to clean up expired report executions
CREATE OR REPLACE FUNCTION cleanup_expired_report_executions()
RETURNS INTEGER AS $$
DECLARE
    deleted_count INTEGER;
BEGIN
    DELETE FROM report_executions 
    WHERE expires_at < CURRENT_TIMESTAMP 
        AND status IN ('completed', 'failed', 'cancelled');
    
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    
    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql;

-- Function to clean up expired analytics cache
CREATE OR REPLACE FUNCTION cleanup_expired_analytics_cache()
RETURNS INTEGER AS $$
DECLARE
    deleted_count INTEGER;
BEGIN
    DELETE FROM reports_analytics_cache 
    WHERE expires_at < CURRENT_TIMESTAMP;
    
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    
    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql;

-- ================================================================
-- COMMENTS FOR DOCUMENTATION
-- ================================================================

COMMENT ON TABLE custom_reports IS 'User-defined custom reports with configurations and metadata';
COMMENT ON TABLE report_executions IS 'Track report executions, results, and caching for performance';
COMMENT ON TABLE report_subscriptions IS 'Scheduled report subscriptions with delivery configurations';
COMMENT ON TABLE report_templates IS 'Pre-built enterprise report templates';
COMMENT ON TABLE dashboard_widgets IS 'Customizable dashboard widgets for user-specific dashboards';
COMMENT ON TABLE report_shares IS 'Report sharing permissions and access control';
COMMENT ON TABLE reports_analytics_cache IS 'Performance cache for expensive analytical queries';
COMMENT ON TABLE report_audit_log IS 'Audit trail for all report-related activities';

COMMENT ON VIEW v_ticket_metrics IS 'Aggregated ticket metrics by tenant for reporting';
COMMENT ON VIEW v_agent_performance IS 'Agent performance metrics for productivity analysis';

COMMENT ON FUNCTION get_ticket_trends IS 'Calculate ticket creation and resolution trends for specified time periods';
COMMENT ON FUNCTION cleanup_expired_report_executions IS 'Remove expired report execution records';
COMMENT ON FUNCTION cleanup_expired_analytics_cache IS 'Remove expired analytics cache entries';

-- ================================================================
-- MIGRATION COMPLETE
-- ================================================================
-- Enterprise Reports System successfully created with:
-- ✅ 8 Tables for comprehensive reporting functionality
-- ✅ 2 Views for common report queries  
-- ✅ 3 Functions for analytics and maintenance
-- ✅ 20+ Indexes for optimal performance
-- ✅ 8 Default enterprise report templates
-- ✅ Complete audit trail and caching system
-- ✅ Foreign key constraints for data integrity
-- ✅ Automatic timestamp updates via triggers
-- ================================================================
