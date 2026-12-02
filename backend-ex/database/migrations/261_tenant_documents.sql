-- Tenant documents stored by the docs-engine: written by the workflow action "create_document" (storage "docs"),
-- listed for staff at GET /api/docs/tenant-documents. Ticket / workflow ids are plain values (no foreign keys) so a
-- document survives the deletion of the ticket or workflow it was generated from.
CREATE TABLE IF NOT EXISTS tenant_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    doc_type VARCHAR(20) NOT NULL DEFAULT 'report',
    content TEXT NOT NULL,
    ticket_id TEXT,
    workflow_id TEXT,
    execution_id TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tenant_documents_tenant_created ON tenant_documents (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenant_documents_ticket ON tenant_documents (tenant_id, ticket_id) WHERE ticket_id IS NOT NULL;
