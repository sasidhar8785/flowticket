-- Two-factor authentication (TOTP, RFC 6238) for the auth-service.
-- Idempotent. The auth-service also runs the same CREATE statements at start-up.
--
-- user_two_factor              one row per user. The TOTP secret is stored ENCRYPTED (AES-256-GCM, key from
--                              TWO_FACTOR_ENCRYPTION_KEY); status is 'pending' until the user confirms a code.
--                              last_used_step blocks re-use of a code (replay), failed_attempts / locked_until
--                              throttle guessing per user.
-- user_two_factor_backup_codes single-use recovery codes, stored as SHA-256 hashes only.
-- auth_mfa_challenges          short-lived (5 min) single-use login challenges handed out after a correct
--                              password; the mfa_token JWT carries the id.
--
-- users.two_factor_secret held the secret in plaintext and was never enforced at login. It is no longer used:
-- any value left in it is wiped here and users.two_factor_enabled is re-synced to the new table.

CREATE TABLE IF NOT EXISTS user_two_factor (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret_encrypted TEXT NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'enabled')),
    last_used_step BIGINT,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    enabled_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_two_factor_backup_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash VARCHAR(64) NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, code_hash)
);
CREATE INDEX IF NOT EXISTS idx_user_two_factor_backup_codes_user ON user_two_factor_backup_codes(user_id);

CREATE TABLE IF NOT EXISTS auth_mfa_challenges (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_mfa_challenges_user ON auth_mfa_challenges(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_mfa_challenges_expires ON auth_mfa_challenges(expires_at);

-- Stop using the plaintext column: wipe leftovers and make the legacy flag mirror the new table.
UPDATE users SET two_factor_secret = NULL WHERE two_factor_secret IS NOT NULL;
UPDATE users SET two_factor_enabled = EXISTS (
    SELECT 1 FROM user_two_factor t WHERE t.user_id = users.id AND t.status = 'enabled'
) WHERE two_factor_enabled IS DISTINCT FROM EXISTS (
    SELECT 1 FROM user_two_factor t WHERE t.user_id = users.id AND t.status = 'enabled'
);
