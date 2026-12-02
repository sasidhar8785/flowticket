-- Deleting a ticket failed (500) once automations or SLA tracking had touched it, because these
-- foreign keys were created without an ON DELETE rule.
--   sla_metrics, sla_breach_alerts: per-ticket SLA bookkeeping, removed with the ticket.
--   workflow_executions: run history is kept; the link to the deleted ticket is cleared.
-- Idempotent: each constraint is dropped (if present) and recreated, and only when the table exists.

DO $$
BEGIN
  IF to_regclass('public.sla_metrics') IS NOT NULL THEN
    ALTER TABLE sla_metrics DROP CONSTRAINT IF EXISTS sla_metrics_ticket_id_fkey;
    ALTER TABLE sla_metrics
      ADD CONSTRAINT sla_metrics_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE;
  END IF;

  IF to_regclass('public.sla_breach_alerts') IS NOT NULL THEN
    ALTER TABLE sla_breach_alerts DROP CONSTRAINT IF EXISTS sla_breach_alerts_ticket_id_fkey;
    ALTER TABLE sla_breach_alerts
      ADD CONSTRAINT sla_breach_alerts_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE;
  END IF;

  IF to_regclass('public.workflow_executions') IS NOT NULL THEN
    ALTER TABLE workflow_executions DROP CONSTRAINT IF EXISTS workflow_executions_ticket_id_fkey;
    ALTER TABLE workflow_executions
      ADD CONSTRAINT workflow_executions_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE SET NULL;
  END IF;
END $$;
