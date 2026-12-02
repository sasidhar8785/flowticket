-- =====================================================================================
-- DEVELOPMENT / DEMO DATA ONLY - NEVER LOAD INTO A PRODUCTION DATABASE
--
-- This file creates accounts with PUBLICLY KNOWN credentials (see the repository). It is not
-- loaded automatically (it is intentionally NOT in database/init/). Load it explicitly only on a
-- local development database:   ./database/setup.sh --with-seed
-- Production: create your first administrator with your own password instead
-- (see backend-ex/database/seed/README.md).
-- =====================================================================================
DO $guard$
BEGIN
  IF current_setting('flowticket.environment', true) = 'production' THEN
    RAISE EXCEPTION 'Refusing to load demo seed data (known passwords) into a production database';
  END IF;
END
$guard$;

-- Seed data for FlowTicket Enterprise
-- This script inserts initial demo data for testing and development

-- Insert demo tenant
INSERT INTO tenants (id, name, subdomain, settings) VALUES 
(
    '550e8400-e29b-41d4-a716-446655440000',
    'Demo Company',
    'demo',
    '{
        "features": ["tickets", "users", "reports", "workflows"],
        "limits": {
            "max_users": 100,
            "max_tickets_per_month": 1000
        },
        "branding": {
            "primary_color": "#3b82f6",
            "logo_url": null
        }
    }'
);

-- Insert demo admin user
INSERT INTO users (id, email, name, password_hash, is_active, email_verified) VALUES 
(
    '660e8400-e29b-41d4-a716-446655440000',
    'admin@demo.com',
    'Admin User',
    '$2b$10$8K1p/a0drtTzWVuoNEo5y.5eBn/qnJJCFgI1fhZcZRgTJzJYEqBOe', -- password: admin123
    true,
    true
);

-- Insert demo regular user
INSERT INTO users (id, email, name, password_hash, is_active, email_verified) VALUES 
(
    '770e8400-e29b-41d4-a716-446655440000',
    'user@demo.com',
    'Regular User',
    '$2b$10$8K1p/a0drtTzWVuoNEo5y.5eBn/qnJJCFgI1fhZcZRgTJzJYEqBOe', -- password: user123
    true,
    true
);

-- Insert support agent user
INSERT INTO users (id, email, name, password_hash, is_active, email_verified) VALUES 
(
    '880e8400-e29b-41d4-a716-446655440000',
    'support@demo.com',
    'Support Agent',
    '$2b$10$8K1p/a0drtTzWVuoNEo5y.5eBn/qnJJCFgI1fhZcZRgTJzJYEqBOe', -- password: support123
    true,
    true
);

-- Create tenant memberships
INSERT INTO tenant_memberships (user_id, tenant_id, role) VALUES 
('660e8400-e29b-41d4-a716-446655440000', '550e8400-e29b-41d4-a716-446655440000', 'admin'),
('770e8400-e29b-41d4-a716-446655440000', '550e8400-e29b-41d4-a716-446655440000', 'user'),
('880e8400-e29b-41d4-a716-446655440000', '550e8400-e29b-41d4-a716-446655440000', 'agent');

-- Insert demo custom fields
INSERT INTO custom_fields (tenant_id, name, field_type, is_required, sort_order) VALUES 
('550e8400-e29b-41d4-a716-446655440000', 'Customer Type', 'select', false, 1),
('550e8400-e29b-41d4-a716-446655440000', 'Estimated Hours', 'number', false, 2),
('550e8400-e29b-41d4-a716-446655440000', 'Department', 'select', true, 3);

-- Update custom fields with options
UPDATE custom_fields SET options = '["Enterprise", "SMB", "Individual"]' WHERE name = 'Customer Type';
UPDATE custom_fields SET options = '["IT", "HR", "Finance", "Operations", "Marketing"]' WHERE name = 'Department';

-- Insert demo tickets
INSERT INTO tickets (id, tenant_id, title, description, status, priority, category, created_by, assigned_to, custom_fields) VALUES 
(
    '990e8400-e29b-41d4-a716-446655440000',
    '550e8400-e29b-41d4-a716-446655440000',
    'Login Issues with New Employee Accounts',
    'Several new employees are unable to log into their accounts. The password reset functionality doesn''t seem to be working for newly created accounts.',
    'open',
    'high',
    'Technical',
    '770e8400-e29b-41d4-a716-446655440000',
    '880e8400-e29b-41d4-a716-446655440000',
    '{
        "Customer Type": "Enterprise",
        "Department": "IT",
        "Estimated Hours": 4
    }'
),
(
    'aa0e8400-e29b-41d4-a716-446655440000',
    '550e8400-e29b-41d4-a716-446655440000',
    'Request for Additional Software Licenses',
    'Our design team needs 5 additional licenses for Adobe Creative Suite. Please process this request and update our billing.',
    'in_progress',
    'medium',
    'Request',
    '770e8400-e29b-41d4-a716-446655440000',
    '880e8400-e29b-41d4-a716-446655440000',
    '{
        "Customer Type": "Enterprise",
        "Department": "Operations",
        "Estimated Hours": 2
    }'
),
(
    'bb0e8400-e29b-41d4-a716-446655440000',
    '550e8400-e29b-41d4-a716-446655440000',
    'Printer Not Working in Conference Room B',
    'The printer in Conference Room B is showing an error message and won''t print any documents. It was working fine yesterday.',
    'closed',
    'low',
    'Technical',
    '770e8400-e29b-41d4-a716-446655440000',
    '880e8400-e29b-41d4-a716-446655440000',
    '{
        "Customer Type": "Enterprise",
        "Department": "IT",
        "Estimated Hours": 1
    }'
);

-- Update resolved ticket
UPDATE tickets SET resolved_at = NOW() - INTERVAL '2 hours' WHERE id = 'bb0e8400-e29b-41d4-a716-446655440000';

-- Insert demo comments
INSERT INTO ticket_comments (ticket_id, user_id, content, is_internal) VALUES 
(
    '990e8400-e29b-41d4-a716-446655440000',
    '880e8400-e29b-41d4-a716-446655440000',
    'I''ve confirmed the issue with the password reset functionality. It appears to be related to the email verification process for new accounts. Working on a fix now.',
    false
),
(
    '990e8400-e29b-41d4-a716-446655440000',
    '660e8400-e29b-41d4-a716-446655440000',
    'This is a high priority issue. Please keep me updated on the progress.',
    true
),
(
    'aa0e8400-e29b-41d4-a716-446655440000',
    '880e8400-e29b-41d4-a716-446655440000',
    'I''ve reached out to Adobe to process the additional licenses. Waiting for confirmation and billing details.',
    false
),
(
    'bb0e8400-e29b-41d4-a716-446655440000',
    '880e8400-e29b-41d4-a716-446655440000',
    'Issue resolved. The printer was out of toner. Replaced the cartridge and it''s working normally now.',
    false
);

-- Insert ticket history entries
INSERT INTO ticket_history (ticket_id, user_id, action, field_name, old_value, new_value) VALUES 
('990e8400-e29b-41d4-a716-446655440000', '880e8400-e29b-41d4-a716-446655440000', 'assigned', 'assigned_to', null, '880e8400-e29b-41d4-a716-446655440000'),
('aa0e8400-e29b-41d4-a716-446655440000', '880e8400-e29b-41d4-a716-446655440000', 'status_changed', 'status', 'open', 'in_progress'),
('bb0e8400-e29b-41d4-a716-446655440000', '880e8400-e29b-41d4-a716-446655440000', 'status_changed', 'status', 'in_progress', 'closed');
