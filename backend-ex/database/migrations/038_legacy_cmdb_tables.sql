-- Configuration items, CI relationships, subscriptions and ticket<->CI links.
--
-- These tables were only ever defined in the old database/init/02-schema.sql (v1 schema) and in
-- database/migrations/add-cmdb-integration.mjs, but are still queried by agent-assignment-service,
-- ticket-service and tenant/billing code. Carried over here (idempotent) so that deleting the old init
-- scripts does not lose their definitions. ticket_ci_links.ticket_id is VARCHAR(50) because tickets.id is.

CREATE TABLE IF NOT EXISTS configuration_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    type VARCHAR(100) NOT NULL,
    environment VARCHAR(100),
    status ci_status DEFAULT 'active',
    properties JSONB DEFAULT '{}',
    discovered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_configuration_items_tenant ON configuration_items(tenant_id);

CREATE TABLE IF NOT EXISTS ci_relationships (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    source_id UUID NOT NULL REFERENCES configuration_items(id) ON DELETE CASCADE,
    target_id UUID NOT NULL REFERENCES configuration_items(id) ON DELETE CASCADE,
    relationship_type VARCHAR(100) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(source_id, target_id, relationship_type)
);

CREATE TABLE IF NOT EXISTS subscriptions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    plan VARCHAR(50) NOT NULL,
    status VARCHAR(50) DEFAULT 'active',
    max_users INTEGER,
    max_tickets INTEGER,
    price_cents INTEGER,
    billing_cycle VARCHAR(20) DEFAULT 'monthly',
    current_period_start TIMESTAMPTZ DEFAULT NOW(),
    current_period_end TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ticket_ci_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    configuration_item_id UUID NOT NULL REFERENCES configuration_items(id) ON DELETE CASCADE,
    link_type VARCHAR(50) NOT NULL DEFAULT 'affected',
    linked_at TIMESTAMPTZ DEFAULT NOW(),
    linked_by UUID REFERENCES users(id),
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(ticket_id, configuration_item_id)
);
CREATE INDEX IF NOT EXISTS idx_ticket_ci_links_ticket_id ON ticket_ci_links(ticket_id);
CREATE INDEX IF NOT EXISTS idx_ticket_ci_links_ci_id ON ticket_ci_links(configuration_item_id);
CREATE INDEX IF NOT EXISTS idx_ticket_ci_links_link_type ON ticket_ci_links(link_type);
