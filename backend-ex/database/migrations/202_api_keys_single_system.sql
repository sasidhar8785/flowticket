-- One API key system: `api_keys` (SHA-256 hashed at rest, scopes, revocation, last_used_at), managed by
-- api-security and honoured by the gateway (X-API-Key / Authorization: Bearer ft_...).
-- The duplicate tenant-service `tenant_api_keys` table stored keys in clear text and nothing ever authenticated with
-- it; its endpoints and UI are removed. The table is kept (other objects depend on it) but deprecated, and any
-- clear-text key material in it is wiped.

ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS key_prefix VARCHAR(16);
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS created_by UUID;
CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_key_hash ON api_keys(key_hash);
CREATE INDEX IF NOT EXISTS idx_api_keys_tenant_active ON api_keys(tenant_id) WHERE is_active;

UPDATE tenant_api_keys
SET is_active = false,
    api_key = 'revoked_' || id::text,
    api_secret = 'revoked';
COMMENT ON TABLE tenant_api_keys IS 'DEPRECATED: replaced by api_keys (migration 202). Nothing reads or writes this table any more.';
