-- Ticket links (related / duplicate / parent-child) and ticket merge bookkeeping.
--
-- One row per link, stored directionally:
--   related    source <-> target         (symmetric)
--   duplicate  source is a duplicate OF target
--   parent     source is the PARENT of target (target is the child)
--   merged     source was merged INTO target (written by the merge endpoint; not user-editable)
-- At most one link may exist between two tickets, whatever the direction.

CREATE TABLE IF NOT EXISTS ticket_links (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source_ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    target_ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    link_type VARCHAR(20) NOT NULL,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ticket_links_type_check CHECK (link_type IN ('related', 'duplicate', 'parent', 'merged')),
    CONSTRAINT ticket_links_not_self CHECK (source_ticket_id <> target_ticket_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ticket_links_pair
    ON ticket_links (LEAST(source_ticket_id, target_ticket_id), GREATEST(source_ticket_id, target_ticket_id));
CREATE INDEX IF NOT EXISTS idx_ticket_links_source ON ticket_links (tenant_id, source_ticket_id);
CREATE INDEX IF NOT EXISTS idx_ticket_links_target ON ticket_links (tenant_id, target_ticket_id);

-- Comments moved by a merge remember where they came from.
ALTER TABLE comments ADD COLUMN IF NOT EXISTS merged_from_ticket_id VARCHAR(50);
