-- Performance Optimization Database Schema
-- Supporting tables for performance monitoring and optimization with proper tenant isolation

-- Drop existing tables if they exist (for clean reinstall)
DROP TABLE IF EXISTS performance_optimizations CASCADE;
DROP TABLE IF EXISTS performance_metrics CASCADE;
DROP TABLE IF EXISTS load_test_results CASCADE;
DROP TABLE IF EXISTS cache_statistics CASCADE;
DROP TABLE IF EXISTS cdn_analytics CASCADE;

-- Performance Optimizations Storage
CREATE TABLE performance_optimizations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    optimization_type VARCHAR(50) NOT NULL CHECK (optimization_type IN ('indexes', 'queries', 'cleanup', 'all')),
    results JSONB NOT NULL,
    performance_improvement DECIMAL(5,2), -- Percentage improvement
    execution_time_ms INTEGER,
    initiated_by UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_performance_optimizations_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_performance_optimizations_user FOREIGN KEY (initiated_by) REFERENCES users(id) ON DELETE CASCADE
);

-- Performance Metrics Storage
CREATE TABLE performance_metrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    metric_type VARCHAR(50) NOT NULL,
    metric_name VARCHAR(100) NOT NULL,
    metric_value DECIMAL(12,4) NOT NULL,
    unit VARCHAR(20),
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    metadata JSONB DEFAULT '{}',
    
    -- Foreign key constraints
    CONSTRAINT fk_performance_metrics_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- Load Test Results Storage
CREATE TABLE load_test_results (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    test_type VARCHAR(50) NOT NULL CHECK (test_type IN ('stress', 'spike', 'volume', 'endurance')),
    target_rps INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    actual_rps DECIMAL(8,2),
    avg_response_time_ms DECIMAL(8,2),
    p95_response_time_ms DECIMAL(8,2),
    p99_response_time_ms DECIMAL(8,2),
    error_rate DECIMAL(5,2),
    total_requests INTEGER,
    successful_requests INTEGER,
    failed_requests INTEGER,
    cpu_usage_percent DECIMAL(5,2),
    memory_usage_mb DECIMAL(10,2),
    test_status VARCHAR(20) DEFAULT 'completed' CHECK (test_status IN ('running', 'completed', 'failed', 'cancelled')),
    started_by UUID NOT NULL,
    started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    completed_at TIMESTAMP WITH TIME ZONE,
    
    -- Foreign key constraints
    CONSTRAINT fk_load_test_results_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_load_test_results_user FOREIGN KEY (started_by) REFERENCES users(id) ON DELETE CASCADE
);

-- Cache Statistics Storage
CREATE TABLE cache_statistics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    cache_type VARCHAR(50) NOT NULL CHECK (cache_type IN ('redis', 'cdn', 'database', 'application')),
    cache_name VARCHAR(100),
    hit_count INTEGER DEFAULT 0,
    miss_count INTEGER DEFAULT 0,
    hit_rate DECIMAL(5,2) GENERATED ALWAYS AS (
        CASE 
            WHEN (hit_count + miss_count) > 0 
            THEN (hit_count::DECIMAL / (hit_count + miss_count)) * 100 
            ELSE 0 
        END
    ) STORED,
    memory_usage_mb DECIMAL(10,2),
    key_count INTEGER DEFAULT 0,
    avg_key_size_bytes DECIMAL(10,2),
    evictions_count INTEGER DEFAULT 0,
    expires_count INTEGER DEFAULT 0,
    recorded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_cache_statistics_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- CDN Analytics Storage
CREATE TABLE cdn_analytics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    cdn_provider VARCHAR(50),
    bandwidth_gb DECIMAL(10,4),
    requests_count INTEGER,
    cache_hit_ratio DECIMAL(5,2),
    cache_miss_ratio DECIMAL(5,2),
    origin_requests INTEGER,
    data_transfer_gb DECIMAL(10,4),
    geographical_distribution JSONB DEFAULT '{}',
    top_files JSONB DEFAULT '[]',
    error_4xx_count INTEGER DEFAULT 0,
    error_5xx_count INTEGER DEFAULT 0,
    recorded_date DATE DEFAULT CURRENT_DATE,
    recorded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_cdn_analytics_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- Database Performance Monitoring
CREATE TABLE database_performance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    query_type VARCHAR(50),
    table_name VARCHAR(100),
    avg_execution_time_ms DECIMAL(8,2),
    total_execution_count INTEGER,
    slow_query_count INTEGER,
    index_usage_ratio DECIMAL(5,2),
    table_size_mb DECIMAL(10,2),
    index_size_mb DECIMAL(10,2),
    sequential_scans INTEGER DEFAULT 0,
    index_scans INTEGER DEFAULT 0,
    n_tup_ins INTEGER DEFAULT 0,
    n_tup_upd INTEGER DEFAULT 0,
    n_tup_del INTEGER DEFAULT 0,
    recorded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_database_performance_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- Performance Alerts Configuration
CREATE TABLE performance_alert_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    alert_name VARCHAR(100) NOT NULL,
    metric_type VARCHAR(50) NOT NULL,
    threshold_value DECIMAL(12,4) NOT NULL,
    comparison_operator VARCHAR(10) NOT NULL CHECK (comparison_operator IN ('>', '<', '>=', '<=', '=')),
    alert_severity VARCHAR(20) DEFAULT 'medium' CHECK (alert_severity IN ('low', 'medium', 'high', 'critical')),
    notification_channels JSONB DEFAULT '[]',
    is_active BOOLEAN DEFAULT true,
    cooldown_minutes INTEGER DEFAULT 15,
    last_triggered_at TIMESTAMP WITH TIME ZONE,
    created_by UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_performance_alerts_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_performance_alerts_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

-- System Resource Monitoring
CREATE TABLE system_resources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    service_name VARCHAR(100) NOT NULL,
    cpu_usage_percent DECIMAL(5,2),
    memory_usage_mb DECIMAL(10,2),
    memory_usage_percent DECIMAL(5,2),
    disk_usage_gb DECIMAL(10,2),
    disk_usage_percent DECIMAL(5,2),
    network_in_mbps DECIMAL(8,2),
    network_out_mbps DECIMAL(8,2),
    active_connections INTEGER,
    request_count INTEGER,
    error_count INTEGER,
    uptime_seconds INTEGER,
    load_average_1m DECIMAL(5,2),
    load_average_5m DECIMAL(5,2),
    load_average_15m DECIMAL(5,2),
    recorded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Indexes for performance optimization
CREATE INDEX idx_performance_optimizations_tenant_created ON performance_optimizations(tenant_id, created_at DESC);
CREATE INDEX idx_performance_optimizations_type ON performance_optimizations(tenant_id, optimization_type, created_at DESC);
CREATE INDEX idx_performance_metrics_tenant_type ON performance_metrics(tenant_id, metric_type, timestamp DESC);
CREATE INDEX idx_performance_metrics_timestamp ON performance_metrics(timestamp DESC);
CREATE INDEX idx_load_test_results_tenant_status ON load_test_results(tenant_id, test_status, started_at DESC);
CREATE INDEX idx_load_test_results_type ON load_test_results(tenant_id, test_type, started_at DESC);
CREATE INDEX idx_cache_statistics_tenant_type ON cache_statistics(tenant_id, cache_type, recorded_at DESC);
CREATE INDEX idx_cdn_analytics_tenant_date ON cdn_analytics(tenant_id, recorded_date DESC);
CREATE INDEX idx_database_performance_tenant_table ON database_performance(tenant_id, table_name, recorded_at DESC);
CREATE INDEX idx_performance_alerts_tenant_active ON performance_alert_configs(tenant_id, is_active);
CREATE INDEX idx_system_resources_service ON system_resources(service_name, recorded_at DESC);

-- Partitioning for large tables (by month)
CREATE TABLE performance_metrics_y2025m10 PARTITION OF performance_metrics
    FOR VALUES FROM ('2025-10-01') TO ('2025-11-01');

CREATE TABLE performance_metrics_y2025m11 PARTITION OF performance_metrics
    FOR VALUES FROM ('2025-11-01') TO ('2025-12-01');

CREATE TABLE performance_metrics_y2025m12 PARTITION OF performance_metrics
    FOR VALUES FROM ('2025-12-01') TO ('2026-01-01');

-- Row Level Security (RLS) for tenant isolation
ALTER TABLE performance_optimizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE performance_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE load_test_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE cache_statistics ENABLE ROW LEVEL SECURITY;
ALTER TABLE cdn_analytics ENABLE ROW LEVEL SECURITY;
ALTER TABLE database_performance ENABLE ROW LEVEL SECURITY;
ALTER TABLE performance_alert_configs ENABLE ROW LEVEL SECURITY;

-- RLS Policies
CREATE POLICY performance_optimizations_tenant_isolation ON performance_optimizations
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY performance_metrics_tenant_isolation ON performance_metrics
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY load_test_results_tenant_isolation ON load_test_results
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY cache_statistics_tenant_isolation ON cache_statistics
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY cdn_analytics_tenant_isolation ON cdn_analytics
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY database_performance_tenant_isolation ON database_performance
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY performance_alerts_tenant_isolation ON performance_alert_configs
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

-- Update timestamps trigger function
CREATE OR REPLACE FUNCTION update_performance_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Apply update trigger to relevant tables
CREATE TRIGGER performance_alerts_updated_at
    BEFORE UPDATE ON performance_alert_configs
    FOR EACH ROW
    EXECUTE FUNCTION update_performance_updated_at();

-- Sample performance data for testing (default tenant only)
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
            -- Insert sample performance optimization
            INSERT INTO performance_optimizations (tenant_id, optimization_type, results, performance_improvement, execution_time_ms, initiated_by)
            VALUES (
                default_tenant_id,
                'indexes',
                '{"analyzedTables": 15, "recommendedIndexes": 8, "createdIndexes": 6}',
                12.5,
                2340,
                admin_user_id
            ) ON CONFLICT DO NOTHING;
            
            -- Insert sample performance metrics
            INSERT INTO performance_metrics (tenant_id, metric_type, metric_name, metric_value, unit)
            VALUES 
                (default_tenant_id, 'database', 'avg_query_time', 45.7, 'ms'),
                (default_tenant_id, 'cache', 'hit_rate', 94.2, 'percent'),
                (default_tenant_id, 'api', 'requests_per_second', 1250.5, 'rps'),
                (default_tenant_id, 'memory', 'usage', 67.8, 'percent')
            ON CONFLICT DO NOTHING;
            
            -- Insert sample load test result
            INSERT INTO load_test_results (tenant_id, test_type, target_rps, duration_minutes, actual_rps, avg_response_time_ms, p95_response_time_ms, error_rate, total_requests, successful_requests, failed_requests, started_by)
            VALUES (
                default_tenant_id,
                'stress',
                1000,
                10,
                987.5,
                125.4,
                245.8,
                0.12,
                59250,
                59179,
                71,
                admin_user_id
            ) ON CONFLICT DO NOTHING;
            
            -- Insert sample cache statistics
            INSERT INTO cache_statistics (tenant_id, cache_type, cache_name, hit_count, miss_count, memory_usage_mb, key_count)
            VALUES (
                default_tenant_id,
                'redis',
                'primary_cache',
                95420,
                5580,
                256.7,
                12450
            ) ON CONFLICT DO NOTHING;
        END IF;
    END IF;
END $$;

-- Performance analytics views
CREATE OR REPLACE VIEW performance_dashboard AS
SELECT 
    t.name as tenant_name,
    COUNT(CASE WHEN po.optimization_type = 'indexes' THEN 1 END) as index_optimizations,
    COUNT(CASE WHEN po.optimization_type = 'queries' THEN 1 END) as query_optimizations,
    AVG(po.performance_improvement) as avg_improvement,
    MAX(ltr.actual_rps) as max_rps_achieved,
    AVG(ltr.avg_response_time_ms) as avg_response_time,
    AVG(cs.hit_rate) as avg_cache_hit_rate
FROM tenants t
LEFT JOIN performance_optimizations po ON t.id = po.tenant_id AND po.created_at >= NOW() - INTERVAL '30 days'
LEFT JOIN load_test_results ltr ON t.id = ltr.tenant_id AND ltr.started_at >= NOW() - INTERVAL '30 days'
LEFT JOIN cache_statistics cs ON t.id = cs.tenant_id AND cs.recorded_at >= NOW() - INTERVAL '7 days'
GROUP BY t.id, t.name
ORDER BY avg_improvement DESC NULLS LAST;

CREATE OR REPLACE VIEW system_health_summary AS
SELECT 
    service_name,
    AVG(cpu_usage_percent) as avg_cpu,
    AVG(memory_usage_percent) as avg_memory,
    AVG(disk_usage_percent) as avg_disk,
    MAX(active_connections) as max_connections,
    SUM(request_count) as total_requests,
    SUM(error_count) as total_errors,
    (SUM(error_count) * 100.0 / NULLIF(SUM(request_count), 0)) as error_rate_percent,
    MAX(recorded_at) as last_updated
FROM system_resources 
WHERE recorded_at >= NOW() - INTERVAL '1 hour'
GROUP BY service_name
ORDER BY avg_cpu DESC;

-- Materialized view for fast performance reporting
CREATE MATERIALIZED VIEW performance_trends AS
SELECT 
    tenant_id,
    DATE_TRUNC('hour', timestamp) as hour,
    metric_type,
    AVG(metric_value) as avg_value,
    MAX(metric_value) as max_value,
    MIN(metric_value) as min_value,
    COUNT(*) as sample_count
FROM performance_metrics 
WHERE timestamp >= NOW() - INTERVAL '7 days'
GROUP BY tenant_id, DATE_TRUNC('hour', timestamp), metric_type
ORDER BY tenant_id, hour DESC;

-- Create index on materialized view
CREATE INDEX idx_performance_trends_tenant_hour ON performance_trends(tenant_id, hour DESC);

-- Refresh materialized view hourly
CREATE OR REPLACE FUNCTION refresh_performance_trends()
RETURNS void AS $$
BEGIN
    REFRESH MATERIALIZED VIEW CONCURRENTLY performance_trends;
END;
$$ LANGUAGE plpgsql;

-- Comments for documentation
COMMENT ON TABLE performance_optimizations IS 'Storage for performance optimization results and improvements';
COMMENT ON TABLE performance_metrics IS 'Real-time performance metrics collection with tenant isolation';
COMMENT ON TABLE load_test_results IS 'Load testing results for capacity planning and performance validation';
COMMENT ON TABLE cache_statistics IS 'Cache performance statistics across different cache layers';
COMMENT ON TABLE cdn_analytics IS 'CDN usage analytics and performance metrics';
COMMENT ON TABLE database_performance IS 'Database-specific performance monitoring and query analysis';
COMMENT ON TABLE performance_alert_configs IS 'Configurable performance alerts and thresholds';
COMMENT ON TABLE system_resources IS 'System-level resource monitoring for all services';