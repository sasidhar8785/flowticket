-- People who tell us on the public landing page that they are interested in FlowTicket (name, e-mail, how they
-- plan to run it). Platform-level data, not tenant data: it has no tenant_id and is only readable by platform
-- administrators (GET /tenant/admin/interest). No IP address or user agent is stored.
CREATE TABLE IF NOT EXISTS interest_signups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(254) NOT NULL,
  name VARCHAR(120) NOT NULL,
  company VARCHAR(160),
  role_title VARCHAR(120),
  team_size VARCHAR(40),
  deployment VARCHAR(40),
  message VARCHAR(2000),
  source VARCHAR(80),
  consent_contact BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per person: signing up again updates the row instead of adding a duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS uq_interest_signups_email ON interest_signups (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_interest_signups_created ON interest_signups (created_at DESC);
