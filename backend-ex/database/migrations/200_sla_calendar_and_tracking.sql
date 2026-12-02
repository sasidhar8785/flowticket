-- SLA honesty: status history (so the SLA clock can pause while a ticket waits on the requester), per-tenant
-- holidays, ticket-level SLA state written by sla-service, and a unique key on sla_breaches so the 5-minute job
-- can never record the same breach twice.

-- 1. Status history -----------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ticket_status_history (
    id BIGSERIAL PRIMARY KEY,
    ticket_id VARCHAR(255) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    tenant_id UUID,
    from_status TEXT,
    to_status TEXT NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ticket_status_history_ticket ON ticket_status_history(ticket_id, changed_at);

-- Written by the database, so every code path that changes tickets.status is covered (API, workflows, bulk update).
CREATE OR REPLACE FUNCTION log_ticket_status_change()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO ticket_status_history (ticket_id, tenant_id, from_status, to_status, changed_at)
        VALUES (NEW.id, NEW.tenant_id, NULL, NEW.status::text, COALESCE(NEW.created_at, NOW()));
    ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
        INSERT INTO ticket_status_history (ticket_id, tenant_id, from_status, to_status, changed_at)
        VALUES (NEW.id, NEW.tenant_id, OLD.status::text, NEW.status::text, NOW());
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS log_tickets_status_change ON tickets;
CREATE TRIGGER log_tickets_status_change
    AFTER INSERT OR UPDATE OF status ON tickets
    FOR EACH ROW EXECUTE FUNCTION log_ticket_status_change();

-- 2. Ticket-level SLA state (maintained by sla-service) -----------------------------------------------------
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS sla_policy_id UUID;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS sla_first_response_due_at TIMESTAMPTZ;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS sla_paused BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS sla_calendar TEXT;
COMMENT ON COLUMN tickets.sla_due_at IS 'Resolution due time computed by sla-service (business hours / holidays / pauses applied)';
COMMENT ON COLUMN tickets.sla_calendar IS 'business_hours or calendar_hours: how the SLA clock for this ticket counts time';

-- 3. Holidays (no business hours on these local dates; business-hours policies only) ------------------------------
CREATE TABLE IF NOT EXISTS sla_holidays (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    holiday_date DATE NOT NULL,
    name VARCHAR(200) NOT NULL,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT sla_holidays_tenant_date_key UNIQUE (tenant_id, holiday_date)
);

-- 4. sla_breaches: one row per (ticket, policy, breach type) ----------------------------------------------------
-- The job used "ON CONFLICT DO NOTHING" without any unique constraint, so every 5-minute run inserted another row.
DELETE FROM sla_breaches a
USING sla_breaches b
WHERE a.ticket_id = b.ticket_id
  AND a.sla_policy_id IS NOT DISTINCT FROM b.sla_policy_id
  AND a.breach_type = b.breach_type
  AND (a.created_at, a.id) > (b.created_at, b.id);

-- 'escalation' joins first_response / resolution as a recorded event (the old code wrote 'first_response_breached',
-- which the CHECK constraint rejected, so breaches were never actually stored).
ALTER TABLE sla_breaches DROP CONSTRAINT IF EXISTS sla_breaches_breach_type_check;
ALTER TABLE sla_breaches ADD CONSTRAINT sla_breaches_breach_type_check
    CHECK (breach_type IN ('response', 'resolution', 'first_response', 'escalation'));

ALTER TABLE sla_breaches ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;
ALTER TABLE sla_breaches ADD CONSTRAINT sla_breaches_ticket_policy_type_key UNIQUE (ticket_id, sla_policy_id, breach_type);
CREATE INDEX IF NOT EXISTS idx_sla_breaches_policy_time ON sla_breaches(sla_policy_id, breach_time DESC);

-- 5. Do not bump tickets.updated_at when sla-service only refreshes its own SLA bookkeeping columns -----------------
-- (otherwise every 5-minute run would make every open ticket look freshly edited).
CREATE OR REPLACE FUNCTION tickets_touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    IF (to_jsonb(NEW) - ARRAY['updated_at', 'sla_due_at', 'sla_due_date', 'sla_breached', 'sla_first_response_due_at',
                              'sla_paused', 'sla_calendar', 'sla_policy_id', 'first_response_at'])
       IS NOT DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['updated_at', 'sla_due_at', 'sla_due_date', 'sla_breached', 'sla_first_response_due_at',
                              'sla_paused', 'sla_calendar', 'sla_policy_id', 'first_response_at']) THEN
        NEW.updated_at = OLD.updated_at;
    ELSE
        NEW.updated_at = NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_tickets_updated_at ON tickets;
DROP TRIGGER IF EXISTS tickets_touch_updated_at ON tickets;
CREATE TRIGGER tickets_touch_updated_at BEFORE UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION tickets_touch_updated_at();
