-- Invitations end to end: hashed single-use tokens, revocation and re-sending for tenant_invitations.
--
-- The invite link carries a random 256-bit token in the URL fragment (<APP_URL>/accept-invite#token=...).
-- Only its SHA-256 hash is stored (token_hash); the clear token exists in the invite e-mail (or, when e-mail is not
-- configured, in the API response to the inviting admin) and nowhere else.
--   token_hash    lookup key of the active link; replaced on every (re)send so only the newest link works
--   revoked_at    set by "Revoke"; a revoked invitation can never be accepted
--   accepted_at   set atomically when the token is consumed (single use); accepted_by is the account that accepted
--   last_sent_at / send_count   audit of (re)sends
-- Rows created before this migration have no token_hash: they cannot be accepted until an admin re-sends them.

ALTER TABLE tenant_invitations ADD COLUMN IF NOT EXISTS token_hash VARCHAR(64);
ALTER TABLE tenant_invitations ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
ALTER TABLE tenant_invitations ADD COLUMN IF NOT EXISTS last_sent_at TIMESTAMPTZ;
ALTER TABLE tenant_invitations ADD COLUMN IF NOT EXISTS send_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tenant_invitations ADD COLUMN IF NOT EXISTS accepted_by UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_invitations_token_hash
    ON tenant_invitations (token_hash)
    WHERE token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tenant_invitations_email ON tenant_invitations (lower(email));
CREATE INDEX IF NOT EXISTS idx_tenant_invitations_pending
    ON tenant_invitations (tenant_id, invited_at DESC)
    WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- Notification preferences: the four ticket events the UI controls are stored per user in
-- notification_preferences.notification_types (event -> {email, in_app}). Make sure the column exists everywhere.
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS notification_types JSONB DEFAULT '{}';
