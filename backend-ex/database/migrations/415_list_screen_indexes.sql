-- Indexes for the newest-first, per-tenant list screens (audit log, security events).
-- Each list filters by tenant and sorts by time, so one composite index answers the page, the total and the filters.
-- Idempotent.

CREATE INDEX IF NOT EXISTS idx_tenant_audit_logs_tenant_created ON tenant_audit_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_events_tenant_created ON security_events (tenant_id, created_at DESC);
