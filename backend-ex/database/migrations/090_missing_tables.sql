-- Schema reconciliation (1/2): tables that service code reads/writes but no other migration defines.
--
-- Found by comparing every INSERT/UPDATE/SELECT in backend-ex/microservices against the migration set
-- (see scripts/check-schema.js). Everything here is additive and idempotent (IF NOT EXISTS), so it is safe on
-- databases that already contain some of these objects. Where two services historically disagreed about the
-- shape of one table, the union of columns is provided and conflicting NOT NULL constraints are relaxed.

-- ---------------------------------------------------------------------------------------------------------
-- Missing tables
-- ---------------------------------------------------------------------------------------------------------

-- ticket-service audit rows go to ticket_activities (000_base_schema.sql); the former stub tables `activities` and
-- `ticket_activity` are no longer referenced by any service.

-- board-service (ticket_board_assignments) and cmdb-service (cloud_provider_configs, cloud_discovery_jobs,
-- cmdb_settings) are defined in 089_api_contract_additions.sql.

-- notification-service (user/admin controllers)
CREATE TABLE IF NOT EXISTS notification_preferences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID UNIQUE NOT NULL,
    tenant_id UUID,
    email_enabled BOOLEAN DEFAULT true,
    sms_enabled BOOLEAN DEFAULT false,
    in_app_enabled BOOLEAN DEFAULT true,
    webhook_enabled BOOLEAN DEFAULT false,
    quiet_hours_start TIME,
    quiet_hours_end TIME,
    timezone VARCHAR(64) DEFAULT 'UTC',
    notification_types JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notification_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID,
    setting_key VARCHAR(255) NOT NULL,
    setting_value JSONB,
    setting_type VARCHAR(50) DEFAULT 'string',
    description TEXT,
    updated_by UUID,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
-- adminController upserts with ON CONFLICT (setting_key, COALESCE(tenant_id, '000...'))
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_settings_key_tenant
    ON notification_settings (setting_key, COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE IF NOT EXISTS notifications (
    notification_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    tenant_id UUID,
    title VARCHAR(500),
    message TEXT,
    notification_type VARCHAR(100),
    channel VARCHAR(50) DEFAULT 'in_app',
    status VARCHAR(50) DEFAULT 'pending',
    priority VARCHAR(20) DEFAULT 'medium',
    is_read BOOLEAN DEFAULT false,
    read_at TIMESTAMPTZ,
    source_entity_type VARCHAR(100),
    source_entity_id VARCHAR(255),
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);

-- tenant-service
CREATE TABLE IF NOT EXISTS tenant_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    role VARCHAR(50) DEFAULT 'viewer',
    invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
    invited_at TIMESTAMPTZ DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
    accepted_at TIMESTAMPTZ,
    UNIQUE (tenant_id, email)
);

-- ai-assistant
CREATE TABLE IF NOT EXISTS ai_interaction_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_message TEXT,
    ai_response JSONB,
    context JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

