-- Add comments table for ticket comments
-- This table is required for the ticket comments functionality to work

CREATE TABLE IF NOT EXISTS comments (
    id SERIAL PRIMARY KEY,
    ticket_id VARCHAR(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Index for performance
CREATE INDEX IF NOT EXISTS idx_comments_ticket_id ON comments(ticket_id);
CREATE INDEX IF NOT EXISTS idx_comments_tenant_id ON comments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_comments_created_at ON comments(created_at DESC);

-- Trigger to update updated_at on row updates
CREATE OR REPLACE FUNCTION update_comments_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ language 'plpgsql';

DROP TRIGGER IF EXISTS trigger_update_comments_updated_at ON comments;
CREATE TRIGGER trigger_update_comments_updated_at
    BEFORE UPDATE ON comments
    FOR EACH ROW
    EXECUTE FUNCTION update_comments_updated_at();

-- Add some sample comments for testing
INSERT INTO comments (ticket_id, user_id, tenant_id, content) VALUES
('DEMO-001', '00000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Initial analysis shows this is a network connectivity issue.'),
('DEMO-001', '00000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'I''ve escalated this to the network team for urgent resolution.'),
('DEMO-002', '00000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Password reset email has been sent to the user.'),
('DEMO-003', '00000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 'Software has been updated to the latest version.')
ON CONFLICT DO NOTHING;

-- Verify the table was created successfully
SELECT 'Comments table created successfully' as status;