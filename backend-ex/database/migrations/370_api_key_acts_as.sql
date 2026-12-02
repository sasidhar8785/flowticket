-- API keys can act as a specific member of the organization (typically a customer), not only as the admin who created
-- them. A tenant admin picks the member when creating the key (Settings > API access, or the AI assistants (MCP) card):
-- the key then uses that member's CURRENT role, so a customer key only sees that customer's own tickets and the
-- published knowledge base. NULL = the key acts as its creator (the behaviour of every key made before this migration).
-- If the member is deleted the key goes with them; if they are deactivated or removed from the tenant the key stops
-- working (the gateway checks on every request).
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS acts_as_user_id UUID REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_api_keys_acts_as_user ON api_keys(acts_as_user_id) WHERE acts_as_user_id IS NOT NULL;
