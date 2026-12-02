-- Customer satisfaction (CSAT): one rating per resolved ticket, given from a signed e-mail link or inside the app.

CREATE TABLE IF NOT EXISTS ticket_csat (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    rating VARCHAR(10) NOT NULL,
    comment TEXT,
    respondent_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    channel VARCHAR(20) NOT NULL DEFAULT 'email_link',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ticket_csat_rating_check CHECK (rating IN ('good', 'neutral', 'bad')),
    CONSTRAINT ticket_csat_channel_check CHECK (channel IN ('email_link', 'app')),
    CONSTRAINT uq_ticket_csat_ticket UNIQUE (ticket_id)
);

CREATE INDEX IF NOT EXISTS idx_ticket_csat_tenant_created ON ticket_csat (tenant_id, created_at DESC);
