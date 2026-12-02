-- Migration: Add ticket_id foreign key to board_cards
-- Date: 2025-12-28
-- Purpose: Enforce referential integrity between board cards and tickets

-- Add foreign key constraint (if not exists pattern for PostgreSQL)
DO $$
BEGIN
    -- Check if constraint exists
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.table_constraints 
        WHERE constraint_name = 'fk_board_cards_ticket'
        AND table_name = 'board_cards'
    ) THEN
        -- Add foreign key with ON DELETE SET NULL to keep card when ticket is deleted
        ALTER TABLE board_cards 
        ADD CONSTRAINT fk_board_cards_ticket 
        FOREIGN KEY (ticket_id) 
        REFERENCES tickets(id) 
        ON DELETE SET NULL;
        
        RAISE NOTICE 'Added fk_board_cards_ticket constraint';
    ELSE
        RAISE NOTICE 'Constraint fk_board_cards_ticket already exists';
    END IF;
END $$;

-- Add index for faster ticket_id lookups
CREATE INDEX IF NOT EXISTS idx_board_cards_ticket_id ON board_cards(ticket_id);

-- Add unique constraint to prevent duplicate cards for same ticket
-- (optional - comment out if you want multiple cards per ticket)
-- CREATE UNIQUE INDEX IF NOT EXISTS idx_board_cards_unique_ticket 
-- ON board_cards(ticket_id) WHERE ticket_id IS NOT NULL;

-- Create the default "Tickets Board" for existing tenants that don't have one
INSERT INTO boards (name, description, tenant_id, created_by, updated_by)
SELECT
    'Tickets Board',
    'Automatically synchronized with tickets',
    t.id,
    m.user_id,
    m.user_id
FROM tenants t
JOIN LATERAL (
    SELECT tm.user_id
    FROM tenant_memberships tm
    WHERE tm.tenant_id = t.id
    ORDER BY tm.joined_at ASC NULLS LAST
    LIMIT 1
) m ON TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM boards b
    WHERE b.tenant_id = t.id AND b.name = 'Tickets Board'
);

-- Create default columns for any newly created Tickets Boards
DO $$
DECLARE
    board_rec RECORD;
BEGIN
    FOR board_rec IN 
        SELECT b.id 
        FROM boards b 
        WHERE b.name = 'Tickets Board'
        AND NOT EXISTS (
            SELECT 1 FROM board_columns bc WHERE bc.board_id = b.id
        )
    LOOP
        INSERT INTO board_columns (board_id, name, position, wip_limit) VALUES
        (board_rec.id, 'To Do', 0, NULL),
        (board_rec.id, 'In Progress', 1, 5),
        (board_rec.id, 'Review', 2, 3),
        (board_rec.id, 'Done', 3, NULL);
        
        RAISE NOTICE 'Created columns for Tickets Board %', board_rec.id;
    END LOOP;
END $$;

-- Sync existing tickets to board cards (for existing tickets without cards)
INSERT INTO board_cards (board_id, column_id, title, description, assignee_id, priority, ticket_id, position)
SELECT 
    b.id as board_id,
    CASE 
        WHEN t.status::text IN ('open', 'new') THEN (SELECT id FROM board_columns WHERE board_id = b.id AND name = 'To Do' LIMIT 1)
        WHEN t.status::text = 'in_progress' THEN (SELECT id FROM board_columns WHERE board_id = b.id AND name = 'In Progress' LIMIT 1)
        WHEN t.status::text = 'review' THEN (SELECT id FROM board_columns WHERE board_id = b.id AND name = 'Review' LIMIT 1)
        ELSE (SELECT id FROM board_columns WHERE board_id = b.id AND name = 'Done' LIMIT 1)
    END as column_id,
    t.title,
    LEFT(t.description, 500),
    t.assigned_to,
    t.priority::text,
    t.id as ticket_id,
    ROW_NUMBER() OVER (PARTITION BY t.tenant_id, t.status ORDER BY t.created_at) - 1 as position
FROM tickets t
JOIN boards b ON b.tenant_id = t.tenant_id AND b.name = 'Tickets Board'
WHERE NOT EXISTS (
    SELECT 1 FROM board_cards bc WHERE bc.ticket_id = t.id
)
AND (SELECT id FROM board_columns WHERE board_id = b.id AND name = 'To Do' LIMIT 1) IS NOT NULL;

