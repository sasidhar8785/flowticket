-- Metrics recorded by the workflow action "update_metrics" (counter / gauge / timer), read back by analytics-service
-- at GET /api/analytics/workflow-metrics. Tenant scoped; workflow/execution/ticket ids are kept as plain values (no
-- foreign keys) so deleting a workflow or ticket does not erase the numbers.
CREATE TABLE IF NOT EXISTS workflow_custom_metrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(64) NOT NULL,
    metric_type VARCHAR(10) NOT NULL CHECK (metric_type IN ('counter', 'gauge', 'timer')),
    value DOUBLE PRECISION NOT NULL,
    labels JSONB NOT NULL DEFAULT '{}'::jsonb,
    workflow_id TEXT,
    execution_id TEXT,
    ticket_id TEXT,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workflow_custom_metrics_tenant_name ON workflow_custom_metrics (tenant_id, name, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_custom_metrics_tenant_time ON workflow_custom_metrics (tenant_id, recorded_at DESC);
