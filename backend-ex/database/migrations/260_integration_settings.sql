-- Per-tenant, non-secret settings of third-party integrations (integration-engine): which ticket events an integration is
-- subscribed to and its defaults (default Jira project, minimum priority for chat notifications, ...). Credentials stay in
-- integration_credentials (encrypted); nothing secret is stored here.
CREATE TABLE IF NOT EXISTS integration_settings (
  tenant_id        UUID         NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  integration_name VARCHAR(100) NOT NULL,
  settings         JSONB        NOT NULL DEFAULT '{}'::jsonb,
  updated_by       UUID,
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, integration_name)
);

-- Event fan-out looks up subscribers per tenant and event.
CREATE INDEX IF NOT EXISTS idx_integration_settings_events ON integration_settings USING GIN ((settings -> 'events'));

-- Ticket timeline entries written by "create issue from ticket" style actions are read back per ticket.
CREATE INDEX IF NOT EXISTS idx_ticket_activities_integration ON ticket_activities (ticket_id) WHERE action = 'integration_action';
