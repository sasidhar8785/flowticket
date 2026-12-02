-- Public request forms can take attachments (off by default, per form). The per-visitor and per-form hourly caps count what
-- each accepted submission carried, in the same ledger that already counts submissions per visitor (client_hash is a one-way
-- hash of the address; nothing about the files except their number and total size is kept here).
ALTER TABLE inbound_messages ADD COLUMN IF NOT EXISTS attachment_bytes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE inbound_messages ADD COLUMN IF NOT EXISTS attachment_files INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_inbound_messages_attachments
    ON inbound_messages (channel_id, created_at DESC) WHERE attachment_files > 0;
