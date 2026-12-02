-- Google sign-in (sso-service): link a local user to a Google account.
-- Users carry NO tenant_id / role columns (those live in tenant_memberships) and refresh tokens live in
-- auth_refresh_tokens (021), so the only column the SSO flow needs on users is the Google subject id.
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id VARCHAR(255);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id) WHERE google_id IS NOT NULL;
