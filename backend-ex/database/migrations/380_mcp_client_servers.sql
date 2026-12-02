-- MCP client (integration-engine): remote Model Context Protocol servers a tenant admin connected, and an audit trail of
-- every tool call made through them.
--
-- mcp_client_servers   one row per remote server. The bearer token / header value is stored AES-256-GCM encrypted
--                      (shared/secret-box.js, tenant id as additional authenticated data) and is never returned by the API.
--                      `tools` caches the server's tool list with the JSON input schemas; each entry carries the admin's
--                      `enabled` choice, so refreshing the list keeps that choice for tools that still exist.
-- mcp_client_call_log  append only audit log of tool calls (who, which tool, from where, outcome, duration). It stores the
--                      argument NAMES and the size of the result, never argument values, results or credentials. It has no
--                      foreign key to the server on purpose: removing a server must not erase its audit trail.
CREATE TABLE IF NOT EXISTS mcp_client_servers (
  id                UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID         NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name              VARCHAR(100) NOT NULL,
  url               TEXT         NOT NULL,
  transport         VARCHAR(10)  NOT NULL DEFAULT 'auto' CHECK (transport IN ('auto', 'http', 'sse')),
  auth_type         VARCHAR(10)  NOT NULL DEFAULT 'none' CHECK (auth_type IN ('none', 'bearer', 'header')),
  auth_header_name  VARCHAR(100),
  encrypted_secret  TEXT,
  enabled           BOOLEAN      NOT NULL DEFAULT TRUE,
  tools             JSONB        NOT NULL DEFAULT '[]'::jsonb,
  tools_fetched_at  TIMESTAMPTZ,
  server_info       JSONB,
  last_status       VARCHAR(20),
  last_error        TEXT,
  last_checked_at   TIMESTAMPTZ,
  last_call_at      TIMESTAMPTZ,
  last_call_tool    VARCHAR(200),
  last_call_status  VARCHAR(20),
  last_call_ms      INTEGER,
  created_by        UUID,
  updated_by        UUID,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_mcp_client_servers_tenant_name ON mcp_client_servers (tenant_id, LOWER(name));
CREATE INDEX IF NOT EXISTS idx_mcp_client_servers_tenant ON mcp_client_servers (tenant_id);

CREATE TABLE IF NOT EXISTS mcp_client_call_log (
  id              BIGSERIAL    PRIMARY KEY,
  tenant_id       UUID         NOT NULL,
  server_id       UUID,
  server_name     VARCHAR(100),
  tool_name       VARCHAR(200),
  operation       VARCHAR(20)  NOT NULL DEFAULT 'call_tool' CHECK (operation IN ('call_tool', 'list_tools')),
  source          VARCHAR(20)  NOT NULL DEFAULT 'api' CHECK (source IN ('api', 'ticket', 'workflow', 'test')),
  actor_user_id   UUID,
  ticket_id       VARCHAR(50),
  workflow_id     VARCHAR(100),
  status          VARCHAR(20)  NOT NULL CHECK (status IN ('success', 'failure')),
  error_message   TEXT,
  duration_ms     INTEGER,
  argument_names  JSONB        NOT NULL DEFAULT '[]'::jsonb,
  result_bytes    INTEGER,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mcp_client_call_log_tenant_time ON mcp_client_call_log (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_client_call_log_server ON mcp_client_call_log (server_id, created_at DESC);
