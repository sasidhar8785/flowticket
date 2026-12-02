-- ================================================================
-- ENTERPRISE DASHBOARD SYSTEM MIGRATION
-- Grafana/Elastic-style Dashboards with Multi-Panel Support
-- ================================================================

-- Dashboards - Main dashboard entity
CREATE TABLE IF NOT EXISTS dashboards (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    tenant_id UUID NOT NULL,
    created_by UUID NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    panels JSONB NOT NULL DEFAULT '[]',
    global_filters JSONB DEFAULT '{}',
    time_range VARCHAR(20) DEFAULT '7d',
    auto_refresh BOOLEAN DEFAULT false,
    refresh_interval INTEGER DEFAULT 30,
    layout VARCHAR(20) DEFAULT 'grid',
    is_template BOOLEAN DEFAULT false,
    is_public BOOLEAN DEFAULT false,
    tags TEXT[],
    thumbnail_url TEXT,
    view_count INTEGER DEFAULT 0,
    favorite_count INTEGER DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_dashboards_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_dashboards_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

-- Dashboard Shares - For sharing dashboards with users
CREATE TABLE IF NOT EXISTS dashboard_shares (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    dashboard_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    shared_by UUID NOT NULL,
    shared_with UUID,
    share_type VARCHAR(20) NOT NULL CHECK (share_type IN ('user', 'role', 'public', 'link')),
    permissions VARCHAR(20) DEFAULT 'view' CHECK (permissions IN ('view', 'edit', 'admin')),
    access_token VARCHAR(255),
    expires_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_dashboard_shares_dashboard FOREIGN KEY (dashboard_id) REFERENCES dashboards(id) ON DELETE CASCADE,
    CONSTRAINT fk_dashboard_shares_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_dashboard_shares_shared_by FOREIGN KEY (shared_by) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_dashboard_shares_shared_with FOREIGN KEY (shared_with) REFERENCES users(id) ON DELETE CASCADE
);

-- Dashboard Favorites - Track user's favorite dashboards
CREATE TABLE IF NOT EXISTS dashboard_favorites (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    dashboard_id UUID NOT NULL,
    user_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_dashboard_favorites_dashboard FOREIGN KEY (dashboard_id) REFERENCES dashboards(id) ON DELETE CASCADE,
    CONSTRAINT fk_dashboard_favorites_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_dashboard_favorites_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE (dashboard_id, user_id)
);

-- Dashboard Templates - Pre-built dashboard templates
CREATE TABLE IF NOT EXISTS dashboard_templates (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(50) NOT NULL,
    panels JSONB NOT NULL DEFAULT '[]',
    global_filters JSONB DEFAULT '{}',
    time_range VARCHAR(20) DEFAULT '7d',
    thumbnail_url TEXT,
    is_system_template BOOLEAN DEFAULT true,
    tags TEXT[],
    usage_count INTEGER DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- ================================================================
-- INDEXES FOR PERFORMANCE
-- ================================================================

CREATE INDEX IF NOT EXISTS idx_dashboards_tenant_id ON dashboards(tenant_id);
CREATE INDEX IF NOT EXISTS idx_dashboards_created_by ON dashboards(created_by);
CREATE INDEX IF NOT EXISTS idx_dashboards_is_template ON dashboards(is_template) WHERE is_template = true;
CREATE INDEX IF NOT EXISTS idx_dashboards_is_public ON dashboards(is_public) WHERE is_public = true;
CREATE INDEX IF NOT EXISTS idx_dashboard_shares_dashboard_id ON dashboard_shares(dashboard_id);
CREATE INDEX IF NOT EXISTS idx_dashboard_shares_shared_with ON dashboard_shares(shared_with);
CREATE INDEX IF NOT EXISTS idx_dashboard_favorites_user_id ON dashboard_favorites(user_id);

-- ================================================================
-- INSERT DEFAULT DASHBOARD TEMPLATES
-- ================================================================

INSERT INTO dashboard_templates (name, description, category, panels, tags) VALUES
(
    'Ticket Overview',
    'Complete overview of ticket status, priorities, and trends',
    'Operations',
    '[
        {"id": "stat_1", "type": "stat", "title": "Total Tickets", "query": {"metric": "tickets", "aggregation": "count"}, "visualization": {}, "position": {"x": 0, "y": 0, "w": 1, "h": 1}},
        {"id": "stat_2", "type": "stat", "title": "Open Tickets", "query": {"metric": "tickets", "aggregation": "count", "filters": {"status": ["open"]}}, "visualization": {}, "position": {"x": 1, "y": 0, "w": 1, "h": 1}},
        {"id": "stat_3", "type": "stat", "title": "Resolved Today", "query": {"metric": "tickets", "aggregation": "count", "filters": {"status": ["resolved"]}, "timeRange": "24h"}, "visualization": {}, "position": {"x": 2, "y": 0, "w": 1, "h": 1}},
        {"id": "stat_4", "type": "stat", "title": "Avg Resolution Time", "query": {"metric": "sla", "aggregation": "avg", "field": "resolution_time"}, "visualization": {"valueFormat": "duration"}, "position": {"x": 3, "y": 0, "w": 1, "h": 1}},
        {"id": "pie_1", "type": "pie", "title": "Tickets by Status", "query": {"metric": "tickets", "groupBy": "status", "aggregation": "count"}, "visualization": {"showLegend": true}, "position": {"x": 0, "y": 1, "w": 2, "h": 2}},
        {"id": "bar_1", "type": "bar", "title": "Tickets by Priority", "query": {"metric": "tickets", "groupBy": "priority", "aggregation": "count"}, "visualization": {"showLegend": false, "showGrid": true}, "position": {"x": 2, "y": 1, "w": 2, "h": 2}},
        {"id": "line_1", "type": "line", "title": "Tickets Over Time", "query": {"metric": "tickets", "groupBy": "created_date", "aggregation": "count"}, "visualization": {"showLegend": false, "showGrid": true}, "position": {"x": 0, "y": 3, "w": 4, "h": 2}}
    ]',
    ARRAY['tickets', 'overview', 'operations']
),
(
    'SLA Performance',
    'Monitor SLA compliance and response times',
    'Performance',
    '[
        {"id": "gauge_1", "type": "gauge", "title": "SLA Compliance", "query": {"metric": "sla", "aggregation": "avg", "field": "compliance_rate"}, "visualization": {"thresholds": [{"value": 90, "color": "#22c55e"}, {"value": 70, "color": "#f59e0b"}, {"value": 0, "color": "#ef4444"}]}, "position": {"x": 0, "y": 0, "w": 1, "h": 1}},
        {"id": "stat_1", "type": "stat", "title": "Breaches Today", "query": {"metric": "sla", "aggregation": "count", "filters": {"breached": true}, "timeRange": "24h"}, "visualization": {}, "position": {"x": 1, "y": 0, "w": 1, "h": 1}},
        {"id": "stat_2", "type": "stat", "title": "Avg Response Time", "query": {"metric": "sla", "aggregation": "avg", "field": "response_time"}, "visualization": {"valueFormat": "duration"}, "position": {"x": 2, "y": 0, "w": 1, "h": 1}},
        {"id": "stat_3", "type": "stat", "title": "On Track", "query": {"metric": "sla", "aggregation": "count", "filters": {"breached": false}}, "visualization": {}, "position": {"x": 3, "y": 0, "w": 1, "h": 1}},
        {"id": "line_1", "type": "line", "title": "SLA Trend", "query": {"metric": "sla", "groupBy": "created_date", "aggregation": "avg", "field": "compliance_rate"}, "visualization": {"showGrid": true}, "position": {"x": 0, "y": 1, "w": 4, "h": 2}}
    ]',
    ARRAY['sla', 'performance', 'compliance']
),
(
    'Agent Performance',
    'Track agent productivity and workload distribution',
    'Team',
    '[
        {"id": "bar_1", "type": "bar", "title": "Tickets by Agent", "query": {"metric": "tickets", "groupBy": "assigned_to", "aggregation": "count"}, "visualization": {"showGrid": true}, "position": {"x": 0, "y": 0, "w": 2, "h": 2}},
        {"id": "bar_2", "type": "bar", "title": "Resolutions by Agent", "query": {"metric": "tickets", "groupBy": "assigned_to", "aggregation": "count", "filters": {"status": ["resolved", "closed"]}}, "visualization": {"showGrid": true}, "position": {"x": 2, "y": 0, "w": 2, "h": 2}},
        {"id": "table_1", "type": "table", "title": "Agent Leaderboard", "query": {"metric": "tickets", "groupBy": "assigned_to", "aggregation": "count"}, "visualization": {}, "position": {"x": 0, "y": 2, "w": 4, "h": 2}}
    ]',
    ARRAY['agents', 'performance', 'team']
)
ON CONFLICT DO NOTHING;

-- ================================================================
-- GRANTS
-- ================================================================

GRANT ALL ON dashboards TO current_user;
GRANT ALL ON dashboard_shares TO current_user;
GRANT ALL ON dashboard_favorites TO current_user;
GRANT ALL ON dashboard_templates TO current_user;
