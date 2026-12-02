-- Per-API-key rate limit (requests per minute), set by the tenant admin on the key. NULL = the default
-- (API_KEY_RATE_LIMIT_PER_MINUTE, 600), so every key created before this migration keeps working unchanged.
-- The gateway counts requests per key id (Redis when available) and answers 429 + Retry-After above the limit.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS rate_limit_per_minute INTEGER;
ALTER TABLE api_keys DROP CONSTRAINT IF EXISTS api_keys_rate_limit_per_minute_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_rate_limit_per_minute_check
    CHECK (rate_limit_per_minute IS NULL OR (rate_limit_per_minute BETWEEN 1 AND 100000));
