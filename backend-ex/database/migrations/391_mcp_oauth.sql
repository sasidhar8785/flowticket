-- OAuth 2.1 sign-in for the MCP server (RFC 6749 + PKCE, RFC 7591 dynamic client registration, RFC 8707 resource
-- indicators). Lets web connectors (claude.ai, ChatGPT, other remote-MCP clients) connect without a pasted API key.
-- See docs/guides/MCP_SERVER.md.
--
-- Only HASHES are stored for everything that works as a credential: authorization codes, access tokens, refresh tokens and the
-- pending-request id the consent page carries (and the consent page's anti-forgery value) (SHA-256 of a 256 bit random value; there is nothing to brute force).
--
--   mcp_oauth_clients          clients that registered themselves (public clients, no secret). Registration is open by design
--                              (RFC 7591), so a client belongs to no organization until somebody approves it.
--   mcp_oauth_requests         authorization requests waiting for the user's decision on the consent page (10 minutes).
--   mcp_oauth_grants           what one person approved for one client in one organization: the scopes and the resource. The
--                              role is NOT stored: it is read from the member on every request. Revoking a grant kills every
--                              token that belongs to it at once.
--   mcp_oauth_codes            single-use authorization codes (60 seconds), bound to client, redirect URI and PKCE challenge.
--   mcp_oauth_tokens           access tokens (1 hour) and refresh tokens (rotated on every use; presenting a used one revokes the grant).
--   mcp_oauth_client_blocks    clients a tenant administrator revoked: people of that organization cannot approve them again.
CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  client_id                   VARCHAR(64)  PRIMARY KEY,
  client_name                 VARCHAR(120) NOT NULL,
  redirect_uris               JSONB        NOT NULL,
  grant_types                 JSONB        NOT NULL DEFAULT '["authorization_code","refresh_token"]'::jsonb,
  token_endpoint_auth_method  VARCHAR(20)  NOT NULL DEFAULT 'none' CHECK (token_endpoint_auth_method = 'none'),
  scope                       TEXT,
  client_uri                  TEXT,
  software_id                 VARCHAR(200),
  software_version            VARCHAR(100),
  registered_ip               VARCHAR(64),
  created_at                  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mcp_oauth_requests (
  id_hash         CHAR(64)     PRIMARY KEY,
  client_id       VARCHAR(64)  NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri    TEXT         NOT NULL,
  state           TEXT,
  code_challenge  VARCHAR(128) NOT NULL,
  scopes          TEXT[]       NOT NULL DEFAULT '{}',
  resource        TEXT         NOT NULL,
  csrf_hash       CHAR(64),
  user_id         UUID         REFERENCES users(id) ON DELETE CASCADE,
  tenant_id       UUID         REFERENCES tenants(id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  expires_at      TIMESTAMPTZ  NOT NULL,
  consumed_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_requests_expires ON mcp_oauth_requests (expires_at);

CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID         NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id         UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id       VARCHAR(64)  NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  scopes          TEXT[]       NOT NULL DEFAULT '{}',
  resource        TEXT         NOT NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  -- set when the authorization code was exchanged; a grant that never got that far is not shown anywhere
  activated_at    TIMESTAMPTZ,
  last_used_at    TIMESTAMPTZ,
  revoked_at      TIMESTAMPTZ,
  revoked_by      UUID,
  revoked_reason  VARCHAR(40)
);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_grants_tenant ON mcp_oauth_grants (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_grants_user ON mcp_oauth_grants (user_id);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_grants_client ON mcp_oauth_grants (client_id);

CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
  code_hash       CHAR(64)     PRIMARY KEY,
  grant_id        UUID         NOT NULL REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE,
  client_id       VARCHAR(64)  NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri    TEXT         NOT NULL,
  code_challenge  VARCHAR(128) NOT NULL,
  resource        TEXT         NOT NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  expires_at      TIMESTAMPTZ  NOT NULL,
  used_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_codes_expires ON mcp_oauth_codes (expires_at);

CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
  id          UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id    UUID         NOT NULL REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE,
  kind        VARCHAR(10)  NOT NULL CHECK (kind IN ('access', 'refresh')),
  token_hash  CHAR(64)     NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ  NOT NULL,
  -- refresh tokens only: set when the token was exchanged for a new pair; using it again is theft
  used_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_grant ON mcp_oauth_tokens (grant_id);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_expires ON mcp_oauth_tokens (expires_at);

CREATE TABLE IF NOT EXISTS mcp_oauth_client_blocks (
  tenant_id   UUID         NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id   VARCHAR(64)  NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  blocked_by  UUID,
  blocked_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, client_id)
);
