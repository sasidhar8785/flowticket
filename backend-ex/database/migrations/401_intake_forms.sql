-- Public "Submit a request" forms (embeddable web form / widget) become a fourth inbound channel type next to
-- e-mail, webhook and Slack, so they share the existing channel table, sealed secrets, activity ledger and admin UI.
--
-- inbound_messages.client_hash  one-way hash of the submitting IP address (never the address itself): the per-visitor
--                               rate limit of a public form counts these rows. Nothing else about the visitor is kept.

ALTER TABLE inbound_channels DROP CONSTRAINT IF EXISTS inbound_channels_channel_type_check;
ALTER TABLE inbound_channels
    ADD CONSTRAINT inbound_channels_channel_type_check CHECK (channel_type IN ('email', 'webhook', 'slack', 'form'));

ALTER TABLE inbound_messages ADD COLUMN IF NOT EXISTS client_hash VARCHAR(32);
CREATE INDEX IF NOT EXISTS idx_inbound_messages_client
    ON inbound_messages (channel_id, client_hash, created_at DESC) WHERE client_hash IS NOT NULL;
