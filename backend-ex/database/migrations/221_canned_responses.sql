-- Canned responses (macros-lite): a per-tenant library of reply templates.
-- Placeholders such as {{ticket.id}}, {{requester.name}} and {{agent.name}} are rendered by the ticket service
-- when an agent inserts a response into the reply box.
--   scope = 'shared'    visible to every agent of the tenant, managed by tenant admins
--   scope = 'personal'  visible to (and managed by) its owner only

CREATE TABLE IF NOT EXISTS canned_responses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    body TEXT NOT NULL,
    scope VARCHAR(10) NOT NULL DEFAULT 'shared',
    owner_id UUID REFERENCES users(id) ON DELETE CASCADE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT canned_responses_scope_check CHECK (scope IN ('shared', 'personal')),
    CONSTRAINT canned_responses_owner_check CHECK (scope = 'shared' OR owner_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_canned_responses_tenant_scope ON canned_responses (tenant_id, scope, title);
CREATE INDEX IF NOT EXISTS idx_canned_responses_owner ON canned_responses (tenant_id, owner_id) WHERE owner_id IS NOT NULL;
