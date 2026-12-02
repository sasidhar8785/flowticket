-- Escalation levels L1 (team lead) .. L4 (executive) set by the workflow "Escalate ticket" action.
-- ticket_escalations.escalation_level keeps holding the number (1-4 when the workflow chose a level, otherwise the
-- running escalation count as before); the reason picked in the builder and the free-text notes get their own columns.
-- tickets.escalation_level is the highest level a ticket has reached (NULL = never escalated by level).

ALTER TABLE ticket_escalations ADD COLUMN IF NOT EXISTS reason_code VARCHAR(50);
ALTER TABLE ticket_escalations ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE ticket_escalations ADD COLUMN IF NOT EXISTS source VARCHAR(30);

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS escalation_level SMALLINT;
ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_escalation_level_range;
ALTER TABLE tickets ADD CONSTRAINT tickets_escalation_level_range CHECK (escalation_level IS NULL OR escalation_level BETWEEN 1 AND 4);
