-- Board system database schema only (SLA tables already exist)
-- Migration: 2025-09-30-create-board-system

-- Boards table
CREATE TABLE IF NOT EXISTS boards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    settings JSONB DEFAULT '{}',
    tenant_id UUID NOT NULL,
    created_by UUID NOT NULL,
    updated_by UUID NOT NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- Board columns table
CREATE TABLE IF NOT EXISTS board_columns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    board_id UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    position INTEGER NOT NULL,
    wip_limit INTEGER DEFAULT NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW(),
    UNIQUE(board_id, position)
);

-- Board cards table  
CREATE TABLE IF NOT EXISTS board_cards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    board_id UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    column_id UUID NOT NULL REFERENCES board_columns(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    assignee_id UUID,
    priority VARCHAR(20) DEFAULT 'medium',
    due_date DATE,
    ticket_id VARCHAR(50),
    position INTEGER NOT NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_boards_tenant_id ON boards(tenant_id);
CREATE INDEX IF NOT EXISTS idx_board_columns_board_id ON board_columns(board_id);
CREATE INDEX IF NOT EXISTS idx_board_cards_board_id ON board_cards(board_id);
CREATE INDEX IF NOT EXISTS idx_board_cards_column_id ON board_cards(column_id);
CREATE INDEX IF NOT EXISTS idx_board_cards_position ON board_cards(column_id, position);

-- SLA breaches table for tracking violations (add only if not exists)
CREATE TABLE IF NOT EXISTS sla_breaches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR(50) NOT NULL,
    sla_policy_id UUID NOT NULL REFERENCES sla_policies(id),
    breach_type VARCHAR(50) NOT NULL, -- 'response' or 'resolution'
    breach_time TIMESTAMP NOT NULL,
    resolved_at TIMESTAMP DEFAULT NULL,
    escalation_level INTEGER DEFAULT 0,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sla_breaches_ticket_id ON sla_breaches(ticket_id);
CREATE INDEX IF NOT EXISTS idx_sla_breaches_policy_id ON sla_breaches(sla_policy_id);

-- Sample data for boards (development only)

-- (demo boards/columns/cards moved out of the migration; `npm run seed` creates demo data)
