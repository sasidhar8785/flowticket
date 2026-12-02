-- Indexes for the server-side ticket list (GET /tickets): newest-first and recently-updated pages per tenant,
-- the assignee filter, and the free-text search (number, requester, custom field values) that already has
-- trigram indexes for title and description.
-- Idempotent.

CREATE INDEX IF NOT EXISTS idx_tickets_tenant_created_id ON tickets (tenant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_tenant_updated_id ON tickets (tenant_id, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_tenant_assigned ON tickets (tenant_id, assigned_to) WHERE assigned_to IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tickets_id_trgm ON tickets USING gin (id gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_tickets_requester_name_trgm ON tickets USING gin (requester_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_tickets_requester_email_trgm ON tickets USING gin (requester_email gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_custom_field_values_value_trgm ON custom_field_values USING gin (value gin_trgm_ops);
