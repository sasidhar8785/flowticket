-- Ticket change feed for outbound webhooks (api-security LISTENs on this channel).
--
-- Why the database and not ticket-service's Socket.IO events: ticket-service emits nothing when a single ticket is
-- deleted, and it emits ticket_updated for no-op saves; a trigger sees every real change from every code path
-- (API, workflows, bulk update, SQL) exactly once, after commit. The notification carries ids and small scalar
-- changes only; the dispatcher reads the committed ticket row itself. It can never fail the ticket write.

CREATE OR REPLACE FUNCTION notify_ticket_event()
RETURNS TRIGGER AS $$
DECLARE
    ignored TEXT[] := ARRAY['updated_at', 'resolved_at', 'first_response_at', 'sla_due_at', 'sla_due_date', 'sla_breached',
                            'sla_first_response_due_at', 'sla_paused', 'sla_calendar', 'sla_policy_id', 'sentiment_score'];
    scalar_keys TEXT[] := ARRAY['status', 'priority', 'category', 'assigned_to', 'title'];
    o JSONB;
    n JSONB;
    k TEXT;
    changed TEXT[] := ARRAY[]::TEXT[];
    changes JSONB := '{}'::JSONB;
    payload JSONB;
BEGIN
    IF TG_OP = 'INSERT' THEN
        payload := jsonb_build_object('op', 'created', 'ticket_id', NEW.id, 'tenant_id', NEW.tenant_id);
    ELSIF TG_OP = 'UPDATE' THEN
        o := to_jsonb(OLD) - ignored;
        n := to_jsonb(NEW) - ignored;
        IF o IS NOT DISTINCT FROM n THEN
            RETURN NEW;
        END IF;
        FOR k IN SELECT jsonb_object_keys(n) LOOP
            IF (n -> k) IS DISTINCT FROM (o -> k) THEN
                changed := changed || k;
                IF k = ANY (scalar_keys) THEN
                    changes := changes || jsonb_build_object(k, jsonb_build_object('from', left(o ->> k, 200), 'to', left(n ->> k, 200)));
                END IF;
            END IF;
        END LOOP;
        payload := jsonb_build_object('op', 'updated', 'ticket_id', NEW.id, 'tenant_id', NEW.tenant_id,
                                      'changed_fields', to_jsonb(changed), 'changes', changes);
    ELSE
        payload := jsonb_build_object('op', 'deleted', 'ticket_id', OLD.id, 'tenant_id', OLD.tenant_id,
                                      'ticket', jsonb_build_object('id', OLD.id, 'title', left(OLD.title, 200),
                                                                   'status', OLD.status::text, 'priority', OLD.priority::text,
                                                                   'category', OLD.category));
    END IF;
    PERFORM pg_notify('flowticket_ticket_events', payload::text);
    RETURN COALESCE(NEW, OLD);
EXCEPTION WHEN OTHERS THEN
    -- a webhook feed problem must never break a ticket write
    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS tickets_notify_event ON tickets;
CREATE TRIGGER tickets_notify_event
    AFTER INSERT OR UPDATE OR DELETE ON tickets
    FOR EACH ROW EXECUTE FUNCTION notify_ticket_event();
