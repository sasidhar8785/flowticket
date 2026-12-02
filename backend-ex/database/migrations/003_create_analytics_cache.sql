-- Analytics Cache Tables for Enterprise Performance
-- Migration: 003_create_analytics_cache.sql

-- Main analytics cache table
CREATE TABLE IF NOT EXISTS analytics_cache (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    metric_type VARCHAR(100) NOT NULL,    -- 'dashboard_kpis', 'trends', 'tickets', 'sla', 'productivity'
    time_period VARCHAR(50) NOT NULL,     -- '7d', '30d', '90d'
    data JSONB NOT NULL,                  -- Pre-calculated results
    computed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Performance indexes
CREATE INDEX IF NOT EXISTS idx_analytics_cache_lookup ON analytics_cache(tenant_id, metric_type, time_period);
CREATE INDEX IF NOT EXISTS idx_analytics_cache_expires ON analytics_cache(expires_at);
CREATE INDEX IF NOT EXISTS idx_analytics_cache_computed ON analytics_cache(computed_at);

-- Cache refresh tracking
CREATE TABLE IF NOT EXISTS analytics_cache_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_type VARCHAR(100) NOT NULL,      -- 'full_refresh', 'incremental', 'on_demand'
    tenant_id UUID,                      -- NULL for system-wide jobs
    status VARCHAR(50) NOT NULL DEFAULT 'pending', -- 'pending', 'running', 'completed', 'failed'
    started_at TIMESTAMP,
    completed_at TIMESTAMP,
    error_message TEXT,
    metrics_refreshed INTEGER DEFAULT 0,
    execution_time_ms INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Index for job tracking
CREATE INDEX IF NOT EXISTS idx_cache_jobs_status ON analytics_cache_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_cache_jobs_tenant ON analytics_cache_jobs(tenant_id, job_type);

-- Cache invalidation triggers
CREATE TABLE IF NOT EXISTS analytics_cache_invalidation (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    trigger_type VARCHAR(100) NOT NULL,  -- 'ticket_created', 'ticket_updated', 'ticket_resolved', etc.
    trigger_data JSONB,                  -- Additional context about what changed
    invalidated_metrics TEXT[],          -- Array of metric types to invalidate
    processed BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Index for invalidation processing
CREATE INDEX IF NOT EXISTS idx_cache_invalidation_processing ON analytics_cache_invalidation(processed, created_at);
CREATE INDEX IF NOT EXISTS idx_cache_invalidation_tenant ON analytics_cache_invalidation(tenant_id, trigger_type);

-- Cache performance metrics
CREATE TABLE IF NOT EXISTS analytics_cache_performance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    metric_type VARCHAR(100) NOT NULL,
    cache_hit BOOLEAN NOT NULL,          -- TRUE for cache hit, FALSE for cache miss
    response_time_ms INTEGER NOT NULL,
    data_freshness_minutes INTEGER,      -- How old was the cached data
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Index for performance analytics
CREATE INDEX IF NOT EXISTS idx_cache_performance_metrics ON analytics_cache_performance(tenant_id, metric_type, created_at);

-- Function to auto-update updated_at timestamp
CREATE OR REPLACE FUNCTION update_analytics_cache_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Trigger for analytics_cache updated_at
CREATE TRIGGER trigger_analytics_cache_updated_at
    BEFORE UPDATE ON analytics_cache
    FOR EACH ROW
    EXECUTE FUNCTION update_analytics_cache_updated_at();

-- Function to clean expired cache entries
CREATE OR REPLACE FUNCTION cleanup_expired_analytics_cache()
RETURNS INTEGER AS $$
DECLARE
    deleted_count INTEGER;
BEGIN
    DELETE FROM analytics_cache WHERE expires_at < CURRENT_TIMESTAMP;
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    
    -- Log cleanup
    INSERT INTO analytics_cache_jobs (job_type, status, completed_at, metrics_refreshed, execution_time_ms)
    VALUES ('cleanup', 'completed', CURRENT_TIMESTAMP, deleted_count, 0);
    
    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql;

-- Grant permissions (only when the application role is not the owner and exists)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flowticket') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON analytics_cache, analytics_cache_jobs, analytics_cache_invalidation, analytics_cache_performance TO flowticket;
    END IF;
END $$;

-- Initial cache configuration data
INSERT INTO analytics_cache_jobs (job_type, status, completed_at) 
VALUES ('initial_setup', 'completed', CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

COMMENT ON TABLE analytics_cache IS 'Pre-calculated analytics data for enterprise performance';
COMMENT ON TABLE analytics_cache_jobs IS 'Background job tracking for cache refresh operations';
COMMENT ON TABLE analytics_cache_invalidation IS 'Queue for cache invalidation events';
COMMENT ON TABLE analytics_cache_performance IS 'Performance metrics for cache hit/miss analytics';
