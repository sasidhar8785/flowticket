-- Tenant security policy enforcement + per-tenant OpenID Connect single sign-on.
-- Idempotent. The auth-service / sso-service also run the same statements at start-up (ensure*Schema).
--
-- auth_refresh_tokens.session_started_at  start of the whole session (carried over on every rotation) so a
--                                         tenant's maximum session age can be enforced at refresh time.
-- auth_mfa_challenges.tenant_id           tenant a sign-in was started for (SSO), so finishing the second
--                                         factor opens THAT tenant rather than the user's oldest membership.
-- user_password_history                   previous password hashes (bcrypt) for the tenant "do not reuse the
--                                         last N passwords" rule (password_policy.history_count).
-- tenant_sso_configs                      one OIDC identity provider per tenant. The client secret is stored
--                                         AES-256-GCM encrypted (SSO_ENCRYPTION_KEY or INTEGRATION_ENCRYPTION_KEY).
-- user_sso_identities                     (issuer, subject) of the IdP account linked to a local user.
-- sso_auth_requests                       single-use state/nonce/PKCE verifier of an authorization request in flight;
--                                         binder_hash ties it to the browser (cookie) that started it (login CSRF).

ALTER TABLE auth_refresh_tokens ADD COLUMN IF NOT EXISTS session_started_at TIMESTAMPTZ;
UPDATE auth_refresh_tokens SET session_started_at = created_at WHERE session_started_at IS NULL;

ALTER TABLE auth_mfa_challenges ADD COLUMN IF NOT EXISTS tenant_id UUID;

CREATE TABLE IF NOT EXISTS user_password_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_password_history_user ON user_password_history(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tenant_sso_configs (
    tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    protocol VARCHAR(10) NOT NULL DEFAULT 'oidc' CHECK (protocol = 'oidc'),
    enabled BOOLEAN NOT NULL DEFAULT false,
    provider_preset VARCHAR(20) NOT NULL DEFAULT 'generic',
    issuer TEXT NOT NULL,
    client_id TEXT NOT NULL,
    client_secret_encrypted TEXT NOT NULL,
    scopes TEXT NOT NULL DEFAULT 'openid email profile',
    allowed_domains TEXT[] NOT NULL DEFAULT '{}',
    default_role VARCHAR(20) NOT NULL DEFAULT 'viewer',
    auto_provision BOOLEAN NOT NULL DEFAULT false,
    require_verified_email BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by UUID
);
CREATE INDEX IF NOT EXISTS idx_tenant_sso_configs_domains ON tenant_sso_configs USING GIN (allowed_domains);

CREATE TABLE IF NOT EXISTS user_sso_identities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    email TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ,
    UNIQUE (tenant_id, issuer, subject),
    UNIQUE (tenant_id, user_id, issuer)
);
CREATE INDEX IF NOT EXISTS idx_user_sso_identities_user ON user_sso_identities(user_id);

CREATE TABLE IF NOT EXISTS sso_auth_requests (
    state_hash VARCHAR(64) PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    binder_hash VARCHAR(64) NOT NULL,
    nonce VARCHAR(128) NOT NULL,
    code_verifier VARCHAR(128) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sso_auth_requests_expires ON sso_auth_requests(expires_at);
