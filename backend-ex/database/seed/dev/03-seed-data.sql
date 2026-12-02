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

-- FlowTicket Enterprise Seed Data
-- Version: 1.0.0
-- Created: 2025-08-15

-- Insert default global admin user
INSERT INTO users (id, email, name, password_hash, is_active, email_verified)
VALUES 
    ('00000000-0000-0000-0000-000000000001', 'admin@flowticket.com', 'Global Admin', '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true);
-- Password is 'admin123' - change this in production!

-- Insert demo tenant
INSERT INTO tenants (id, name, domain, is_active)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'FlowTicket Demo', 'demo.flowticket.com', true);

-- Insert global admin membership
INSERT INTO tenant_memberships (user_id, tenant_id, role, is_active)
VALUES 
    ('00000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'global_admin', true);

-- Insert tenant settings
INSERT INTO tenant_settings (tenant_id, support_email, primary_color, ticket_categories)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'support@demo.flowticket.com', '#0ea5e9', 
     ARRAY['General', 'Technical', 'Billing', 'Feature Request', 'Bug Report']);

-- Insert demo users
INSERT INTO users (id, email, name, password_hash, is_active, email_verified)
VALUES 
    ('00000000-0000-0000-0000-000000000002', 'demo.admin@flowticket.com', 'Demo Admin', '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true),
    ('00000000-0000-0000-0000-000000000003', 'demo.agent@flowticket.com', 'Demo Agent', '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true),
    ('00000000-0000-0000-0000-000000000004', 'demo.user@flowticket.com', 'Demo User', '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true);

-- Insert demo user memberships
INSERT INTO tenant_memberships (user_id, tenant_id, role, is_active)
VALUES 
    ('00000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'tenant_admin', true),
    ('00000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'agent', true),
    ('00000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 'viewer', true);

-- Insert demo subscription
INSERT INTO subscriptions (tenant_id, plan, status, max_users, max_tickets, price_cents, billing_cycle)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'enterprise', 'active', 1000, -1, 9900, 'monthly');

-- Insert custom field definitions
INSERT INTO custom_field_definitions (id, tenant_id, name, field_type, options, required, order_index)
VALUES 
    ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Affected System', 'select', 
     '{"options": ["CRM", "ERP", "Website", "Mobile App", "Database", "Network"]}', false, 1),
    ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Business Impact', 'select', 
     '{"options": ["Low", "Medium", "High", "Critical"]}', true, 2),
    ('20000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'Customer Type', 'select', 
     '{"options": ["Free", "Basic", "Premium", "Enterprise"]}', false, 3),
    ('20000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 'Resolution Notes', 'textarea', 
     '{"placeholder": "Detailed resolution steps"}', false, 4);

-- Insert demo tickets
INSERT INTO tickets (id, title, description, status, priority, category, assigned_to, created_by, tenant_id, tags, due_date)
VALUES 
    ('DEMO-001', 'Unable to login to CRM system', 
     'Users are reporting that they cannot login to the CRM system. Error message shows "Invalid credentials" even with correct passwords.',
     'open', 'high', 'Technical', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000004', 
     '10000000-0000-0000-0000-000000000001', ARRAY['login', 'crm', 'urgent'], NOW() + INTERVAL '2 days'),
    
    ('DEMO-002', 'Request for additional storage space',
     'We need additional 500GB storage for our document management system.',
     'in_progress', 'medium', 'General', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000002',
     '10000000-0000-0000-0000-000000000001', ARRAY['storage', 'infrastructure'], NOW() + INTERVAL '5 days'),
    
    ('DEMO-003', 'Website loading slowly',
     'The company website is loading very slowly, especially on mobile devices. Page load times are over 10 seconds.',
     'waiting', 'medium', 'Technical', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000004',
     '10000000-0000-0000-0000-000000000001', ARRAY['website', 'performance', 'mobile'], NOW() + INTERVAL '3 days'),
    
    ('DEMO-004', 'New employee onboarding setup',
     'Set up IT equipment and accounts for John Smith who starts next Monday.',
     'resolved', 'low', 'General', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000002',
     '10000000-0000-0000-0000-000000000001', ARRAY['onboarding', 'setup'], NOW() - INTERVAL '1 day'),
    
    ('DEMO-005', 'Database backup failure',
     'Automated database backup failed last night. Need to investigate and ensure data integrity.',
     'open', 'critical', 'Technical', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000002',
     '10000000-0000-0000-0000-000000000001', ARRAY['database', 'backup', 'critical'], NOW() + INTERVAL '1 day');

-- Insert custom field values for demo tickets
INSERT INTO custom_field_values (ticket_id, field_id, value)
VALUES 
    ('DEMO-001', '20000000-0000-0000-0000-000000000001', 'CRM'),
    ('DEMO-001', '20000000-0000-0000-0000-000000000002', 'High'),
    ('DEMO-001', '20000000-0000-0000-0000-000000000003', 'Enterprise'),
    
    ('DEMO-002', '20000000-0000-0000-0000-000000000001', 'Database'),
    ('DEMO-002', '20000000-0000-0000-0000-000000000002', 'Medium'),
    ('DEMO-002', '20000000-0000-0000-0000-000000000003', 'Premium'),
    
    ('DEMO-005', '20000000-0000-0000-0000-000000000001', 'Database'),
    ('DEMO-005', '20000000-0000-0000-0000-000000000002', 'Critical'),
    ('DEMO-005', '20000000-0000-0000-0000-000000000003', 'Enterprise');

-- Insert ticket activities
INSERT INTO ticket_activities (ticket_id, user_id, action, details)
VALUES 
    ('DEMO-001', '00000000-0000-0000-0000-000000000004', 'created', '{"message": "Ticket created"}'),
    ('DEMO-001', '00000000-0000-0000-0000-000000000003', 'assigned', '{"assigned_to": "Demo Agent"}'),
    ('DEMO-002', '00000000-0000-0000-0000-000000000002', 'created', '{"message": "Ticket created"}'),
    ('DEMO-002', '00000000-0000-0000-0000-000000000003', 'status_changed', '{"from": "open", "to": "in_progress"}'),
    ('DEMO-003', '00000000-0000-0000-0000-000000000004', 'created', '{"message": "Ticket created"}'),
    ('DEMO-003', '00000000-0000-0000-0000-000000000003', 'status_changed', '{"from": "open", "to": "waiting"}'),
    ('DEMO-004', '00000000-0000-0000-0000-000000000002', 'created', '{"message": "Ticket created"}'),
    ('DEMO-004', '00000000-0000-0000-0000-000000000003', 'status_changed', '{"from": "open", "to": "resolved"}'),
    ('DEMO-005', '00000000-0000-0000-0000-000000000002', 'created', '{"message": "Ticket created"}');

-- Insert SLA policies
INSERT INTO sla_policies (tenant_id, name, description, response_time_hours, resolution_time_hours, priority_levels, is_active)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'Critical Issues SLA', 'SLA for critical priority tickets', 2, 8, ARRAY['critical'], true),
    ('10000000-0000-0000-0000-000000000001', 'High Priority SLA', 'SLA for high priority tickets', 4, 24, ARRAY['high'], true),
    ('10000000-0000-0000-0000-000000000001', 'Standard SLA', 'Standard SLA for medium and low priority tickets', 8, 48, ARRAY['medium', 'low'], true);

-- Insert demo workflows
INSERT INTO workflows (tenant_id, name, description, trigger_type, conditions, actions, is_active)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'Auto-assign Critical Tickets', 
     'Automatically assign critical tickets to senior agents',
     'ticket_created',
     '[{"field": "priority", "operator": "equals", "value": "critical"}]',
     '[{"type": "assign", "value": "00000000-0000-0000-0000-000000000003"}]',
     true),
    
    ('10000000-0000-0000-0000-000000000001', 'SLA Breach Notification',
     'Send notification when SLA is about to be breached',
     'sla_breached',
     '[]',
     '[{"type": "notify", "recipients": ["admin"], "template": "sla_breach"}]',
     true);

-- Insert notification templates
INSERT INTO notification_templates (tenant_id, name, subject, body, variables)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'ticket_created', 
     'New Ticket Created: {{ticket_id}}',
     'A new ticket has been created:\n\nTitle: {{title}}\nPriority: {{priority}}\nCreated by: {{created_by}}\n\nPlease review and assign as appropriate.',
     ARRAY['ticket_id', 'title', 'priority', 'created_by']),
    
    ('10000000-0000-0000-0000-000000000001', 'ticket_assigned',
     'Ticket Assigned: {{ticket_id}}',
     'You have been assigned a new ticket:\n\nTitle: {{title}}\nPriority: {{priority}}\nDue Date: {{due_date}}\n\nPlease review and begin work.',
     ARRAY['ticket_id', 'title', 'priority', 'due_date']),
    
    ('10000000-0000-0000-0000-000000000001', 'sla_breach',
     'SLA Breach Alert: {{ticket_id}}',
     'ALERT: SLA breach detected for ticket {{ticket_id}}.\n\nTitle: {{title}}\nSLA Due: {{sla_due}}\nCurrent Status: {{status}}\n\nImmediate attention required.',
     ARRAY['ticket_id', 'title', 'sla_due', 'status']);

-- Insert demo CMDB items
INSERT INTO configuration_items (tenant_id, name, type, environment, status, properties)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'Production Web Server 1', 'server', 'production', 'active', 
     '{"ip": "10.0.1.10", "os": "Ubuntu 20.04", "cpu": "4 cores", "memory": "16GB", "disk": "500GB"}'),
    
    ('10000000-0000-0000-0000-000000000001', 'Production Database Server', 'database', 'production', 'active',
     '{"ip": "10.0.1.20", "type": "PostgreSQL", "version": "15.0", "storage": "1TB"}'),
    
    ('10000000-0000-0000-0000-000000000001', 'Load Balancer', 'network', 'production', 'active',
     '{"ip": "10.0.1.5", "type": "HAProxy", "backends": ["10.0.1.10", "10.0.1.11"]}'),
    
    ('10000000-0000-0000-0000-000000000001', 'CRM Application', 'application', 'production', 'active',
     '{"version": "2.1.5", "port": "8080", "dependencies": ["database", "redis"]}');

-- Insert CI relationships
INSERT INTO ci_relationships (source_id, target_id, relationship_type)
SELECT 
    ci1.id as source_id,
    ci2.id as target_id,
    'depends_on' as relationship_type
FROM configuration_items ci1, configuration_items ci2
WHERE ci1.name = 'CRM Application' AND ci2.name = 'Production Database Server'
   OR ci1.name = 'Production Web Server 1' AND ci2.name = 'Load Balancer'
   OR ci1.name = 'CRM Application' AND ci2.name = 'Production Web Server 1';
