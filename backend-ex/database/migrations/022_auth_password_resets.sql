-- Password reset tokens for the auth-service (POST /api/auth/forgot-password, /reset-password).
-- Idempotent; the auth-service also runs the same statements at start-up.
-- Only the SHA-256 hash of the token is stored. Tokens are single use (used_at) and expire after 30 minutes.
-- The 'uid:<user id>' rows in auth_revoked_tokens (created by 021) revoke all access tokens issued
-- before a password reset/change.

CREATE TABLE IF NOT EXISTS auth_password_resets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    requested_ip TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_password_resets_user ON auth_password_resets(user_id);
