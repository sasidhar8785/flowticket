-- Customer tier of a ticket (workflow trigger "Customer tier changed", workflow condition ticket.customer_tier).
-- Values match the workflow builder: enterprise, premium, standard, basic, trial. Existing tickets are 'standard'.
-- Staff change it with PUT /tickets/:id { customer_tier } (or the bulk update); a change is written to the ticket history
-- (ticket_activities, action customer_tier_changed) and fires the workflow trigger.

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS customer_tier VARCHAR(20) NOT NULL DEFAULT 'standard';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tickets_customer_tier_check') THEN
    ALTER TABLE tickets ADD CONSTRAINT tickets_customer_tier_check
      CHECK (customer_tier IN ('enterprise', 'premium', 'standard', 'basic', 'trial'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_tickets_tenant_customer_tier ON tickets (tenant_id, customer_tier) WHERE customer_tier <> 'standard';
