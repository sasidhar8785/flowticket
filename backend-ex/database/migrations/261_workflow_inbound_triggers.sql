-- Inbound workflow triggers: the signing secret of a workflow's "Webhook" trigger.
-- The secret is encrypted at rest (shared/secret-box.js, AES-256-GCM, workflow id as authenticated data); only a short
-- preview ("whsec_ab12") is stored in the clear. The secret is shown once, when it is created or rotated.
-- (Tenant workflow settings such as workflowCustomScriptsEnabled live in tenant_settings.settings.)

CREATE TABLE IF NOT EXISTS workflow_webhooks (
    workflow_id UUID PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    secret_sealed TEXT NOT NULL,
    secret_preview VARCHAR(16) NOT NULL,
    rotated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_delivery_at TIMESTAMPTZ,
    delivery_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workflow_webhooks_tenant ON workflow_webhooks(tenant_id);
