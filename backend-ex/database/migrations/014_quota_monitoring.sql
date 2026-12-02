-- Quota alerts tracking table
CREATE TABLE IF NOT EXISTS quota_alerts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    limit_type VARCHAR(50) NOT NULL,  -- 'users', 'tickets', 'storage', 'api_calls'
    threshold INTEGER NOT NULL,       -- 70, 80, 90, 95
    percentage INTEGER NOT NULL,      -- Actual percentage at time of alert
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_quota_alerts_tenant ON quota_alerts (tenant_id, limit_type, created_at);
CREATE INDEX IF NOT EXISTS idx_quota_alerts_recent ON quota_alerts (tenant_id, limit_type, threshold, created_at);

-- NOTE: the async email queue is notification_queue, owned by 003_notification_system.sql (notification-service);
-- it is intentionally not redefined here.

-- Plan upgrade history for tracking changes
CREATE TABLE IF NOT EXISTS plan_upgrade_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    old_plan VARCHAR(50) NOT NULL,
    new_plan VARCHAR(50) NOT NULL,
    upgraded_by UUID REFERENCES users(id),
    upgraded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_plan_upgrades_tenant ON plan_upgrade_history (tenant_id, upgraded_at DESC);

COMMENT ON TABLE quota_alerts IS 'Tracks quota alert emails sent to prevent duplicate notifications';
COMMENT ON TABLE plan_upgrade_history IS 'Audit trail of plan changes';
