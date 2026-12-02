-- Per-tenant AI provider and outgoing email settings, managed by the tenant admin in Settings > AI assistant and
-- Settings > Email. See docs/guides/AI_SETTINGS.md and docs/guides/EMAIL_SETTINGS.md.
--
-- Secrets (the AI API key, the SMTP password, the SendGrid API key) are stored AES-256-GCM sealed (shared/secret-box.js,
-- the tenant id is bound as additional authenticated data, so a value copied to another tenant's row does not decrypt)
-- and are never returned by any API.
--
--   ai_tenant_config     (existing) gains the tenant's own provider / model / optional OpenAI-compatible base URL, the sealed
--                        API key and an optional monthly token cap. max_ai_requests_per_hour already exists and is now enforced.
--   ai_request_logs      (existing, was empty) gains one metering row per AI call: feature, provider, model, token counts
--                        from the provider response, key source (tenant or shared) and status. Prompts and responses are
--                        NEVER stored: request_data and response_data stay NULL.
--   tenant_email_settings  one row per tenant that sends mail through its own SMTP server or SendGrid account.

ALTER TABLE ai_tenant_config
  ADD COLUMN IF NOT EXISTS provider          VARCHAR(20),
  ADD COLUMN IF NOT EXISTS model             VARCHAR(120),
  ADD COLUMN IF NOT EXISTS base_url          TEXT,
  ADD COLUMN IF NOT EXISTS api_key_sealed    TEXT,
  ADD COLUMN IF NOT EXISTS key_updated_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS monthly_token_cap BIGINT,
  ADD COLUMN IF NOT EXISTS updated_by        UUID;

ALTER TABLE ai_request_logs
  ADD COLUMN IF NOT EXISTS feature       VARCHAR(40),
  ADD COLUMN IF NOT EXISTS provider      VARCHAR(20),
  ADD COLUMN IF NOT EXISTS model         VARCHAR(120),
  ADD COLUMN IF NOT EXISTS input_tokens  INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS output_tokens INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS key_source    VARCHAR(10),
  ADD COLUMN IF NOT EXISTS status        VARCHAR(20);

CREATE INDEX IF NOT EXISTS idx_ai_logs_tenant_created ON ai_request_logs (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tenant_email_settings (
  tenant_id        UUID         PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  provider         VARCHAR(10)  NOT NULL CHECK (provider IN ('smtp', 'sendgrid')),
  from_name        VARCHAR(120),
  from_address     VARCHAR(254) NOT NULL,
  reply_to         VARCHAR(254),
  smtp_host        VARCHAR(255),
  smtp_port        INTEGER,
  smtp_security    VARCHAR(10)  CHECK (smtp_security IN ('starttls', 'tls', 'none')),
  smtp_user        VARCHAR(255),
  secret_sealed    TEXT,
  last_test_at     TIMESTAMPTZ,
  last_test_ok     BOOLEAN,
  last_test_error  TEXT,
  updated_by       UUID,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
