-- Tenant isolation (v2).
--
-- tenant_id columns, foreign keys and indexes already exist in 000_base_schema.sql, so this migration only
-- adds PostgreSQL row-level security as defense-in-depth. The services also filter on tenant_id in SQL.
--
-- NOTE: policies apply to roles that do NOT own the table / are not superusers. Table owners (the role
-- that runs `npm run migrate`, e.g. the docker-compose `flowticket` user) bypass RLS unless FORCE ROW LEVEL
-- SECURITY is set. If you run services under a separate, non-owner role, set the tenant per connection:
--     SELECT set_config('app.current_tenant_id', '<tenant uuid>', false);
--
-- (The previous version of this file was corrupted, used invalid "IF NOT EXISTS" syntax and inserted demo
--  tenants; demo data now comes from `npm run seed`.)

ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_field_values ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_tickets ON tickets;
CREATE POLICY tenant_isolation_tickets ON tickets
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

DROP POLICY IF EXISTS tenant_isolation_custom_field_definitions ON custom_field_definitions;
CREATE POLICY tenant_isolation_custom_field_definitions ON custom_field_definitions
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

DROP POLICY IF EXISTS tenant_isolation_custom_field_values ON custom_field_values;
CREATE POLICY tenant_isolation_custom_field_values ON custom_field_values
    USING (tenant_id = current_setting('app.current_tenant_id', true)::uuid);
