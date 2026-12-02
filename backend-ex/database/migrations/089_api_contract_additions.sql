-- 089_api_contract_additions.sql (moved from migrations/014-api-contract-additions.sql; all migrations now live in database/migrations)
--
-- Tables / columns that the API services already query but that no earlier migration created.
-- Everything is idempotent (IF NOT EXISTS) so it is safe to run on fresh and existing databases.
-- Run after 007/008/013 (board tables) and database/migrations (tenants, tickets, CMDB).

-- ---------------------------------------------------------------------------
-- Kanban boards (board-service)
-- ---------------------------------------------------------------------------
-- Columns map to a ticket status and carry a colour.
ALTER TABLE board_columns ADD COLUMN IF NOT EXISTS color VARCHAR(20) DEFAULT '#6B7280';
ALTER TABLE board_columns ADD COLUMN IF NOT EXISTS mapped_status VARCHAR(50) DEFAULT 'open';

-- Tickets that were added by hand to a (non-filter) board.
CREATE TABLE IF NOT EXISTS ticket_board_assignments (
    ticket_id   VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    board_id    UUID        NOT NULL REFERENCES boards(id)  ON DELETE CASCADE,
    assigned_by UUID,
    assigned_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (ticket_id, board_id)
);
CREATE INDEX IF NOT EXISTS idx_ticket_board_assignments_board ON ticket_board_assignments(board_id);

-- ---------------------------------------------------------------------------
-- CMDB cloud discovery (cmdb-service)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cloud_provider_configs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name            VARCHAR(255) NOT NULL,
    provider_type   VARCHAR(50)  NOT NULL,            -- aws | azure | gcp
    enabled         BOOLEAN      DEFAULT true,
    configured      BOOLEAN      DEFAULT false,
    status          VARCHAR(50)  DEFAULT 'inactive',
    credentials     JSONB        DEFAULT '{}'::jsonb,
    settings        JSONB        DEFAULT '{}'::jsonb,
    last_sync       TIMESTAMPTZ,
    assets_found    INTEGER      DEFAULT 0,
    discovery_count INTEGER      DEFAULT 0,
    created_at      TIMESTAMPTZ  DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cloud_provider_configs_tenant ON cloud_provider_configs(tenant_id);

CREATE TABLE IF NOT EXISTS cloud_discovery_jobs (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    provider_config_id UUID REFERENCES cloud_provider_configs(id) ON DELETE CASCADE,
    status             VARCHAR(50) DEFAULT 'running',  -- running | completed | failed | cancelled
    started_at         TIMESTAMPTZ DEFAULT NOW(),
    completed_at       TIMESTAMPTZ,
    assets_discovered  INTEGER DEFAULT 0,
    assets_created     INTEGER DEFAULT 0,
    assets_updated     INTEGER DEFAULT 0,
    errors             INTEGER DEFAULT 0,
    progress           INTEGER DEFAULT 0,
    error_log          JSONB   DEFAULT '[]'::jsonb,
    created_at         TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cloud_discovery_jobs_tenant ON cloud_discovery_jobs(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS cmdb_settings (
    tenant_id  UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    settings   JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by UUID,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
