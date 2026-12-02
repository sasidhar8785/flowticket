-- Schema reconciliation (2/2): columns that service code reads/writes but no other migration defines.
--
-- Found by comparing every INSERT/UPDATE/SELECT in backend-ex/microservices against the migration set
-- (see scripts/check-schema.js). Everything here is additive and idempotent (IF NOT EXISTS), so it is safe on
-- databases that already contain some of these objects. Where two services historically disagreed about the
-- shape of one table, the union of columns is provided and conflicting NOT NULL constraints are relaxed.

-- ---------------------------------------------------------------------------------------------------------
-- Missing columns (union of what the services write)
-- ---------------------------------------------------------------------------------------------------------

-- (board_columns.mapped_status / color are added in 089_api_contract_additions.sql)

-- configuration-service writes custom_field_data_sources with a (type, configuration) shape, ticket-service with
-- (source_type, url, auth_config, ...). Support both.
ALTER TABLE custom_field_data_sources ADD COLUMN IF NOT EXISTS type VARCHAR(50);
ALTER TABLE custom_field_data_sources ADD COLUMN IF NOT EXISTS configuration JSONB DEFAULT '{}';
ALTER TABLE custom_field_data_sources ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
ALTER TABLE custom_field_data_sources ADD COLUMN IF NOT EXISTS data_count INTEGER DEFAULT 0;
ALTER TABLE custom_field_data_sources ADD COLUMN IF NOT EXISTS last_sync TIMESTAMPTZ;
ALTER TABLE custom_field_data_sources ADD COLUMN IF NOT EXISTS sync_errors JSONB;
ALTER TABLE custom_field_data_sources ALTER COLUMN url DROP NOT NULL;
ALTER TABLE custom_field_data_sources ALTER COLUMN auth_config DROP NOT NULL;
CREATE INDEX IF NOT EXISTS idx_custom_field_data_sources_type ON custom_field_data_sources(type);

ALTER TABLE dynamic_custom_fields ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
ALTER TABLE dynamic_custom_fields ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE dynamic_custom_fields ADD COLUMN IF NOT EXISTS migration_strategy VARCHAR(100);

-- workflow-service
ALTER TABLE custom_field_removal_backup ADD COLUMN IF NOT EXISTS removal_date TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE custom_field_removal_backup ADD COLUMN IF NOT EXISTS migration_strategy VARCHAR(100);
ALTER TABLE custom_field_values ADD COLUMN IF NOT EXISTS entity_type VARCHAR(50);
ALTER TABLE custom_field_values ADD COLUMN IF NOT EXISTS entity_id VARCHAR(100);
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS trigger_conditions JSONB DEFAULT '{}';
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS actions JSONB DEFAULT '[]';
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS disabled_reason TEXT;
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS trigger_event VARCHAR(100);
ALTER TABLE workflows ADD COLUMN IF NOT EXISTS priority INTEGER DEFAULT 0;
ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS tenant_id UUID;
ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS entity_type VARCHAR(50);
ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS entity_id VARCHAR(100);
ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS test_mode BOOLEAN DEFAULT false;
ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS trigger_type VARCHAR(100);
ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS trigger_data JSONB;
ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS duration_ms INTEGER;
ALTER TABLE workflow_execution_logs ADD COLUMN IF NOT EXISTS step_id UUID;
ALTER TABLE workflow_execution_logs ADD COLUMN IF NOT EXISTS data JSONB;
ALTER TABLE workflow_execution_logs ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE workflow_execution_logs ALTER COLUMN execution_id DROP NOT NULL;
ALTER TABLE workflow_execution_logs ALTER COLUMN node_id DROP NOT NULL;
ALTER TABLE workflow_execution_logs ALTER COLUMN node_type DROP NOT NULL;
ALTER TABLE workflow_execution_logs ALTER COLUMN status DROP NOT NULL;
ALTER TABLE workflow_trigger_logs ADD COLUMN IF NOT EXISTS status VARCHAR(50);
ALTER TABLE workflow_trigger_logs ADD COLUMN IF NOT EXISTS context JSONB;
ALTER TABLE workflow_trigger_logs ADD COLUMN IF NOT EXISTS error TEXT;
ALTER TABLE workflow_trigger_logs ADD COLUMN IF NOT EXISTS trigger_type VARCHAR(100);
ALTER TABLE workflow_trigger_logs ADD COLUMN IF NOT EXISTS success BOOLEAN;
ALTER TABLE workflow_trigger_logs ADD COLUMN IF NOT EXISTS details JSONB;
ALTER TABLE workflow_trigger_logs ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE workflow_trigger_logs ALTER COLUMN workflow_id DROP NOT NULL;
ALTER TABLE workflow_trigger_logs ALTER COLUMN tenant_id DROP NOT NULL;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS custom_fields JSONB DEFAULT '{}';
ALTER TABLE ticket_comments ADD COLUMN IF NOT EXISTS created_by UUID;
ALTER TABLE ticket_comments ADD COLUMN IF NOT EXISTS tenant_id UUID;

-- reports-service / notification-service / tenant-service / api-security / audit
ALTER TABLE custom_reports ADD COLUMN IF NOT EXISTS type VARCHAR(50);
ALTER TABLE report_executions ADD COLUMN IF NOT EXISTS results_count INTEGER;
ALTER TABLE in_app_notifications ADD COLUMN IF NOT EXISTS type VARCHAR(50);
ALTER TABLE notification_delivery_log ADD COLUMN IF NOT EXISTS notification_queue_id UUID;
ALTER TABLE notification_delivery_log ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE tenant_audit_logs ADD COLUMN IF NOT EXISTS details JSONB;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS details JSONB;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS settings JSONB DEFAULT '{}';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS plan VARCHAR(50);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS subscription_plan VARCHAR(50);
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS headers JSONB DEFAULT '{}';
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT true;
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS auth_type VARCHAR(50);
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS auth_client_id VARCHAR(255);

-- ---------------------------------------------------------------------------------------------------------
-- analytics_cache: shared/analytics-cache.js upserts with ON CONFLICT (tenant_id, metric_type, time_period),
-- which needs a unique index (003 only created a plain lookup index). The table is a cache, so duplicates
-- (if any) are simply dropped.
-- ---------------------------------------------------------------------------------------------------------
DELETE FROM analytics_cache a USING analytics_cache b
 WHERE a.ctid < b.ctid AND a.tenant_id = b.tenant_id AND a.metric_type = b.metric_type AND a.time_period = b.time_period;
CREATE UNIQUE INDEX IF NOT EXISTS uq_analytics_cache_lookup ON analytics_cache(tenant_id, metric_type, time_period);
