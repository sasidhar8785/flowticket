-- A user's default saved search per entity type (Tickets > Saved filters > "Set as default").
-- The saved_searches table itself is created by the search service on first use; this table is created the same way
-- there (so a fresh service works without this file) - the migration only records it for fresh databases.
CREATE TABLE IF NOT EXISTS saved_searches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    entity_type VARCHAR(50) NOT NULL DEFAULT 'all',
    query TEXT DEFAULT '',
    filters JSONB DEFAULT '[]'::jsonb,
    sort JSONB DEFAULT '[]'::jsonb,
    is_public BOOLEAN DEFAULT false,
    tags TEXT[] DEFAULT '{}',
    created_by UUID,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_saved_searches_tenant ON saved_searches(tenant_id);

CREATE TABLE IF NOT EXISTS saved_search_defaults (
    tenant_id UUID NOT NULL,
    user_id UUID NOT NULL,
    entity_type VARCHAR(50) NOT NULL DEFAULT 'tickets',
    search_id UUID NOT NULL REFERENCES saved_searches(id) ON DELETE CASCADE,
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (tenant_id, user_id, entity_type)
);
