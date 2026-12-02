-- Enterprise Reports System PostgreSQL Schema
-- Integrates with existing FlowTicketVerse database structure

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
CREATE TABLE IF NOT EXISTS analytics_cache (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    tenant_id UUID NOT NULL,
    cache_key VARCHAR(255) NOT NULL,
    cache_type VARCHAR(50) NOT NULL,
    data JSONB NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT fk_analytics_cache_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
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

-- Indexes for performance optimization
CREATE INDEX IF NOT EXISTS idx_custom_reports_tenant_id ON custom_reports(tenant_id);
CREATE INDEX IF NOT EXISTS idx_custom_reports_created_by ON custom_reports(created_by);
CREATE INDEX IF NOT EXISTS idx_custom_reports_type ON custom_reports(report_type);
CREATE INDEX IF NOT EXISTS idx_custom_reports_is_public ON custom_reports(is_public);

CREATE INDEX IF NOT EXISTS idx_report_executions_tenant_id ON report_executions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_report_executions_report_id ON report_executions(report_id);
CREATE INDEX IF NOT EXISTS idx_report_executions_status ON report_executions(status);
CREATE INDEX IF NOT EXISTS idx_report_executions_started_at ON report_executions(started_at);

CREATE INDEX IF NOT EXISTS idx_report_subscriptions_tenant_id ON report_subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_report_subscriptions_user_id ON report_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_report_subscriptions_active ON report_subscriptions(is_active);
CREATE INDEX IF NOT EXISTS idx_report_subscriptions_next_execution ON report_subscriptions(next_execution_at);

CREATE INDEX IF NOT EXISTS idx_dashboard_widgets_tenant_id ON dashboard_widgets(tenant_id);
CREATE INDEX IF NOT EXISTS idx_dashboard_widgets_user_id ON dashboard_widgets(user_id);

CREATE INDEX IF NOT EXISTS idx_analytics_cache_tenant_key ON analytics_cache(tenant_id, cache_key);
CREATE INDEX IF NOT EXISTS idx_analytics_cache_expires ON analytics_cache(expires_at);

CREATE INDEX IF NOT EXISTS idx_report_audit_tenant_id ON report_audit_log(tenant_id);
CREATE INDEX IF NOT EXISTS idx_report_audit_user_id ON report_audit_log(user_id);
CREATE INDEX IF NOT EXISTS idx_report_audit_created_at ON report_audit_log(created_at);

-- Insert default enterprise report templates
INSERT INTO report_templates (name, description, category, report_type, configuration, tags) VALUES
('Ticket Performance Dashboard', 'Comprehensive overview of ticket metrics and performance indicators', 'Performance', 'dashboard', '{"metrics": ["total_tickets", "resolved_tickets", "avg_resolution_time", "customer_satisfaction"], "charts": ["ticket_trends", "priority_distribution", "status_breakdown"], "filters": ["date_range", "priority", "status", "assignee"]}', ARRAY['tickets', 'performance', 'dashboard']),

('Agent Productivity Report', 'Detailed analysis of agent performance and productivity metrics', 'Performance', 'analytics', '{"metrics": ["tickets_resolved", "avg_response_time", "customer_rating", "workload"], "groupBy": "agent", "charts": ["productivity_trends", "response_time_analysis"], "filters": ["date_range", "team", "agent"]}', ARRAY['agents', 'productivity', 'performance']),

('Customer Satisfaction Analysis', 'Track customer satisfaction scores and feedback trends', 'Analytics', 'analytics', '{"metrics": ["satisfaction_score", "feedback_count", "satisfaction_trend"], "charts": ["satisfaction_over_time", "rating_distribution"], "filters": ["date_range", "customer_segment"]}', ARRAY['customer', 'satisfaction', 'feedback']),

('SLA Compliance Report', 'Monitor service level agreement compliance and breach analysis', 'Compliance', 'performance', '{"metrics": ["sla_compliance_rate", "breached_tickets", "avg_resolution_within_sla"], "charts": ["sla_trends", "breach_analysis"], "filters": ["date_range", "sla_type", "priority"]}', ARRAY['sla', 'compliance', 'performance']),

('Revenue Impact Analysis', 'Analyze the revenue impact of support tickets and customer issues', 'Financial', 'analytics', '{"metrics": ["revenue_at_risk", "customer_lifetime_value", "churn_risk"], "charts": ["revenue_trends", "impact_analysis"], "filters": ["date_range", "customer_tier", "issue_type"]}', ARRAY['revenue', 'financial', 'impact']),

('Team Performance Overview', 'Comprehensive team performance metrics and comparison', 'Team', 'dashboard', '{"metrics": ["team_productivity", "ticket_distribution", "team_satisfaction"], "charts": ["team_comparison", "workload_distribution"], "filters": ["date_range", "team", "department"]}', ARRAY['team', 'performance', 'comparison'])

ON CONFLICT DO NOTHING;

-- Function to automatically update updated_at timestamps
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Create triggers for updated_at columns
CREATE TRIGGER update_custom_reports_updated_at BEFORE UPDATE ON custom_reports FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_report_subscriptions_updated_at BEFORE UPDATE ON report_subscriptions FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_report_templates_updated_at BEFORE UPDATE ON report_templates FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_dashboard_widgets_updated_at BEFORE UPDATE ON dashboard_widgets FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Report Executions Log Table
CREATE TABLE IF NOT EXISTS report_executions (
    id VARCHAR(36) PRIMARY KEY DEFAULT (UUID()),
    report_id VARCHAR(36) NOT NULL,
    tenant_id VARCHAR(36) NOT NULL,
    executed_by VARCHAR(36),
    execution_type ENUM('manual', 'scheduled', 'api') DEFAULT 'manual',
    status ENUM('pending', 'running', 'completed', 'failed') DEFAULT 'pending',
    start_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    end_time TIMESTAMP NULL,
    duration_ms INT NULL,
    records_count INT NULL,
    file_path VARCHAR(500) NULL,
    error_message TEXT NULL,
    parameters JSON,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_report_executions (report_id, status),
    INDEX idx_tenant_executions (tenant_id, created_at),
    FOREIGN KEY (report_id) REFERENCES custom_reports(id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (executed_by) REFERENCES users(id) ON DELETE SET NULL
);

-- Report Subscriptions Table (for email/notification delivery)
CREATE TABLE IF NOT EXISTS report_subscriptions (
    id VARCHAR(36) PRIMARY KEY DEFAULT (UUID()),
    report_id VARCHAR(36) NOT NULL,
    tenant_id VARCHAR(36) NOT NULL,
    user_id VARCHAR(36) NOT NULL,
    delivery_method ENUM('email', 'slack', 'webhook') DEFAULT 'email',
    delivery_config JSON,
    frequency ENUM('daily', 'weekly', 'monthly', 'custom') DEFAULT 'weekly',
    cron_expression VARCHAR(100),
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY unique_subscription (report_id, user_id, delivery_method),
    INDEX idx_active_subscriptions (is_active, frequency),
    FOREIGN KEY (report_id) REFERENCES custom_reports(id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Report Templates Table
CREATE TABLE IF NOT EXISTS report_templates (
    id VARCHAR(36) PRIMARY KEY DEFAULT (UUID()),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(100) NOT NULL,
    template_definition JSON NOT NULL,
    is_system_template BOOLEAN DEFAULT FALSE,
    created_by VARCHAR(36),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_template_category (category, is_system_template),
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

-- Insert system report templates
INSERT INTO report_templates (id, name, description, category, template_definition, is_system_template) VALUES
(UUID(), 'Ticket Status Summary', 'Overview of ticket statuses and counts', 'summary', JSON_OBJECT(
    'columns', JSON_ARRAY('id', 'title', 'status', 'priority', 'created_at', 'assigned_to'),
    'filters', JSON_OBJECT('status', JSON_ARRAY('open', 'in_progress', 'resolved', 'closed')),
    'groupBy', 'status',
    'sortBy', 'created_at',
    'chartTypes', JSON_ARRAY('bar', 'pie')
), TRUE),

(UUID(), 'Agent Performance Report', 'Analysis of agent resolution rates and response times', 'performance', JSON_OBJECT(
    'columns', JSON_ARRAY('assigned_to', 'status', 'priority', 'created_at', 'resolved_at'),
    'filters', JSON_OBJECT('status', JSON_ARRAY('resolved', 'closed')),
    'groupBy', 'assigned_to',
    'sortBy', 'resolved_at',
    'chartTypes', JSON_ARRAY('bar', 'line')
), TRUE),

(UUID(), 'SLA Compliance Report', 'Track SLA adherence by priority and category', 'sla', JSON_OBJECT(
    'columns', JSON_ARRAY('id', 'title', 'priority', 'category', 'created_at', 'resolved_at', 'status'),
    'filters', JSON_OBJECT('priority', JSON_ARRAY('critical', 'high', 'medium', 'low')),
    'groupBy', 'priority',
    'sortBy', 'created_at',
    'chartTypes', JSON_ARRAY('bar', 'gauge')
), TRUE),

(UUID(), 'Weekly Ticket Trends', 'Weekly ticket creation and resolution trends', 'trends', JSON_OBJECT(
    'columns', JSON_ARRAY('id', 'title', 'status', 'created_at', 'resolved_at'),
    'filters', JSON_OBJECT(),
    'groupBy', 'week',
    'sortBy', 'created_at',
    'chartTypes', JSON_ARRAY('line', 'area')
), TRUE),

(UUID(), 'Customer Satisfaction Report', 'Analysis of customer ratings and feedback', 'satisfaction', JSON_OBJECT(
    'columns', JSON_ARRAY('id', 'title', 'customer_rating', 'feedback', 'resolved_at'),
    'filters', JSON_OBJECT('customer_rating', JSON_ARRAY(1, 2, 3, 4, 5)),
    'groupBy', 'customer_rating',
    'sortBy', 'resolved_at',
    'chartTypes', JSON_ARRAY('bar', 'pie')
), TRUE);

-- Add indexes for better performance
ALTER TABLE tickets ADD INDEX IF NOT EXISTS idx_tenant_status_priority (tenant_id, status, priority);
ALTER TABLE tickets ADD INDEX IF NOT EXISTS idx_tenant_created_at (tenant_id, created_at);
ALTER TABLE tickets ADD INDEX IF NOT EXISTS idx_tenant_assigned_to (tenant_id, assigned_to);
ALTER TABLE tickets ADD INDEX IF NOT EXISTS idx_tenant_category (tenant_id, category);
ALTER TABLE tickets ADD INDEX IF NOT EXISTS idx_resolution_time (tenant_id, status, created_at, resolved_at);
