-- Inbound channels: email-to-ticket, generic inbound webhooks and Slack slash commands.
--
-- inbound_channels   one row per receiving endpoint. The URL token is only ever stored hashed (token_hash, used for
--                    lookup) plus inside encrypted_secrets (AES-256-GCM, INTEGRATION_ENCRYPTION_KEY) so the settings UI
--                    can show the URL again. Secrets (HMAC secret, Mailgun signing key) live in encrypted_secrets too.
-- inbound_messages   idempotency + audit ledger. UNIQUE (tenant_id, source, message_id) is what deduplicates provider
--                    retries (RFC Message-ID for email, external_id for webhooks, trigger id for Slack) and is also the
--                    lookup table that maps a reply's In-Reply-To / References back to the ticket it belongs to.
-- tickets / comments get optional "who really asked" + provenance columns, because the requester of an e-mailed
-- ticket is usually not a user of the tenant.

CREATE TABLE IF NOT EXISTS inbound_channels (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    channel_type VARCHAR(20) NOT NULL CHECK (channel_type IN ('email', 'webhook', 'slack')),
    name VARCHAR(100) NOT NULL DEFAULT 'default',
    token_hash VARCHAR(64) NOT NULL,
    encrypted_secrets TEXT NOT NULL,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT true,
    received_count INTEGER NOT NULL DEFAULT 0,
    last_received_at TIMESTAMPTZ,
    last_error TEXT,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_inbound_channels_token UNIQUE (token_hash),
    CONSTRAINT uq_inbound_channels_name UNIQUE (tenant_id, channel_type, name)
);

CREATE INDEX IF NOT EXISTS idx_inbound_channels_tenant ON inbound_channels (tenant_id, channel_type);

CREATE TABLE IF NOT EXISTS inbound_messages (
    id BIGSERIAL PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    channel_id UUID REFERENCES inbound_channels(id) ON DELETE SET NULL,
    source VARCHAR(20) NOT NULL,
    direction VARCHAR(10) NOT NULL DEFAULT 'inbound' CHECK (direction IN ('inbound', 'outbound')),
    message_id TEXT NOT NULL,
    ticket_id VARCHAR(50),
    comment_id INTEGER,
    sender TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'processed', 'ignored', 'rejected', 'failed')),
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_inbound_messages_dedupe UNIQUE (tenant_id, source, message_id)
);

CREATE INDEX IF NOT EXISTS idx_inbound_messages_sender ON inbound_messages (tenant_id, sender, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inbound_messages_channel ON inbound_messages (channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inbound_messages_ticket ON inbound_messages (ticket_id);

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS source VARCHAR(20);
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS requester_email VARCHAR(320);
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS requester_name VARCHAR(255);
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS external_source VARCHAR(64);
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS external_id VARCHAR(255);

-- One ticket per (tenant, source, external id): this is what makes inbound webhook calls idempotent.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tickets_external_id
    ON tickets (tenant_id, external_source, external_id)
    WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tickets_requester_email ON tickets (tenant_id, lower(requester_email))
    WHERE requester_email IS NOT NULL;

ALTER TABLE comments ADD COLUMN IF NOT EXISTS author_email VARCHAR(320);
ALTER TABLE comments ADD COLUMN IF NOT EXISTS author_name VARCHAR(255);
ALTER TABLE comments ADD COLUMN IF NOT EXISTS source VARCHAR(20);
