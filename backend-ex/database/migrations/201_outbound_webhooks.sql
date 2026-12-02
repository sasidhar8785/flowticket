-- Outbound webhooks: tenant subscriptions, one row per (event, subscription) delivery, and the log of every attempt.
-- (The older `webhooks` / `webhook_deliveries` tables from 030 belonged to the removed api-security endpoint and are
-- no longer written.)

CREATE TABLE IF NOT EXISTS tenant_webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(120) NOT NULL,
    url TEXT NOT NULL,
    events TEXT[] NOT NULL,
    -- HMAC signing secret, sealed with AES-256-GCM (see microservices/api-security/webhooks/secret.js);
    -- the plaintext is shown to the user exactly once, on create / rotate.
    secret_sealed TEXT NOT NULL,
    secret_hint VARCHAR(12),
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_delivery_at TIMESTAMPTZ,
    last_status_code INTEGER,
    consecutive_failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tenant_webhooks_tenant ON tenant_webhooks(tenant_id) WHERE is_active;

CREATE TABLE IF NOT EXISTS tenant_webhook_deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    webhook_id UUID NOT NULL REFERENCES tenant_webhooks(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL,
    event_id UUID NOT NULL,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'retrying', 'success', 'failed')),
    attempt_count INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ,
    last_status_code INTEGER,
    last_error TEXT,
    is_test BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_twd_due ON tenant_webhook_deliveries(next_attempt_at) WHERE status IN ('pending', 'retrying');
CREATE INDEX IF NOT EXISTS idx_twd_webhook_created ON tenant_webhook_deliveries(webhook_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tenant_webhook_attempts (
    id BIGSERIAL PRIMARY KEY,
    delivery_id UUID NOT NULL REFERENCES tenant_webhook_deliveries(id) ON DELETE CASCADE,
    attempt_no INTEGER NOT NULL,
    status_code INTEGER,
    error TEXT,
    response_snippet TEXT,
    duration_ms INTEGER,
    attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_twa_delivery ON tenant_webhook_attempts(delivery_id, attempt_no);
