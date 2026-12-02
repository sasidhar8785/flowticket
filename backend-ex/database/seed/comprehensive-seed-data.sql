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

-- FlowTicket Enterprise Comprehensive Seed Data
-- Version: 2.0.0 - Updated for Current Production Schema
-- Date: 2025-09-06
-- Purpose: Complete seed data matching current database structure

BEGIN;

-- =====================================================================
-- CORE USERS & TENANTS
-- =====================================================================

-- Insert Global Admin User
INSERT INTO users (id, email, name, password_hash, is_active, email_verified, two_factor_enabled)
VALUES 
    ('00000000-0000-0000-0000-000000000001', 'admin@flowticket.com', 'Global Admin', 
     '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true, false)
ON CONFLICT (id) DO NOTHING;
-- Password: admin123

-- Insert Demo Tenant
INSERT INTO tenants (id, name, domain, is_active)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'FlowTicket Demo Corporation', 'demo.flowticket.com', true)
ON CONFLICT (id) DO NOTHING;

-- Insert Tenant Settings
INSERT INTO tenant_settings (tenant_id, support_email, primary_color, ticket_categories, 
                           custom_fields_enabled, workflows_enabled, analytics_enabled, settings)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'support@demo.flowticket.com', '#0ea5e9', 
     ARRAY['General', 'Technical', 'Billing', 'Feature Request', 'Bug Report', 'Security'], 
     true, true, true, 
     '{"sla_enabled": true, "auto_assignment": true, "email_notifications": true}')
ON CONFLICT (tenant_id) DO UPDATE SET
    custom_fields_enabled = EXCLUDED.custom_fields_enabled,
    workflows_enabled = EXCLUDED.workflows_enabled,
    analytics_enabled = EXCLUDED.analytics_enabled;

-- Insert Demo Users
INSERT INTO users (id, email, name, password_hash, is_active, email_verified, two_factor_enabled)
VALUES 
    ('00000000-0000-0000-0000-000000000002', 'tenant.admin@demo.flowticket.com', 'Demo Tenant Admin', 
     '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true, false),
    ('00000000-0000-0000-0000-000000000003', 'agent1@demo.flowticket.com', 'Senior Support Agent', 
     '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true, false),
    ('00000000-0000-0000-0000-000000000004', 'agent2@demo.flowticket.com', 'Junior Support Agent', 
     '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true, false),
    ('00000000-0000-0000-0000-000000000005', 'customer1@demo.flowticket.com', 'Enterprise Customer', 
     '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true, false),
    ('00000000-0000-0000-0000-000000000006', 'customer2@demo.flowticket.com', 'Premium Customer', 
     '$2b$10$8OxhhWI6Sr/4.nxGJs4d8OGhRQWQNVXs1w8QQo1kZ5VjK3YXGzF/m', true, true, false)
ON CONFLICT (id) DO NOTHING;

-- Insert Tenant Memberships
INSERT INTO tenant_memberships (user_id, tenant_id, role, is_active)
VALUES 
    ('00000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'global_admin', true),
    ('00000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'tenant_admin', true),
    ('00000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'agent', true),
    ('00000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 'agent', true),
    ('00000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000001', 'viewer', true),
    ('00000000-0000-0000-0000-000000000006', '10000000-0000-0000-0000-000000000001', 'viewer', true)
ON CONFLICT (user_id, tenant_id) DO UPDATE SET
    role = EXCLUDED.role,
    is_active = EXCLUDED.is_active;

-- =====================================================================
-- CUSTOM FIELDS SYSTEM
-- =====================================================================

-- Insert Custom Field Data Sources
INSERT INTO custom_field_data_sources (id, tenant_id, name, description, source_type, url, 
                                     auth_config, cache_duration_ms, validate_response)
VALUES 
    ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 
     'Systems Registry', 'IT Systems and Applications', 'api', 'https://api.demo.com/systems',
     '{"type": "bearer", "token": "demo-token"}', 300000, true),
    ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 
     'Departments List', 'Company Departments', 'static', '',
     '{"type": "none"}', 86400000, false)
ON CONFLICT (id) DO NOTHING;

-- Insert Custom Field Definitions
INSERT INTO custom_field_definitions (id, tenant_id, name, field_type, options, required, 
                                    order_index, category, data_source_id, data_source_type)
VALUES 
    ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 
     'Affected System', 'select', 
     '{"options": ["CRM", "ERP", "Website", "Mobile App", "Database", "Network Infrastructure"]}', 
     false, 1, 'Technical', null, 'none'),
    
    ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 
     'Business Impact', 'select', 
     '{"options": ["Low - Minor inconvenience", "Medium - Affects some users", "High - Affects many users", "Critical - Business disruption"]}', 
     true, 2, 'Assessment', null, 'none'),
    
    ('20000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 
     'Customer Type', 'select', 
     '{"options": ["Free Tier", "Basic Plan", "Premium Plan", "Enterprise Plan"]}', 
     false, 3, 'Customer', null, 'none'),
    
    ('20000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 
     'Department', 'select', 
     '{"options": ["IT", "Sales", "Marketing", "Finance", "HR", "Operations"]}', 
     false, 4, 'Organization', '30000000-0000-0000-0000-000000000002', 'api'),
    
    ('20000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000001', 
     'Resolution Time Estimate', 'number', 
     '{"min": 0, "max": 720, "unit": "hours"}', 
     false, 5, 'Planning', null, 'none'),
    
    ('20000000-0000-0000-0000-000000000006', '10000000-0000-0000-0000-000000000001', 
     'Resolution Details', 'textarea', 
     '{"placeholder": "Detailed steps taken to resolve the issue", "maxLength": 2000}', 
     false, 6, 'Resolution', null, 'none'),
    
    ('20000000-0000-0000-0000-000000000007', '10000000-0000-0000-0000-000000000001', 
     'Requires Approval', 'boolean', 
     '{"default": false}', 
     false, 7, 'Process', null, 'none'),
    
    ('20000000-0000-0000-0000-000000000008', '10000000-0000-0000-0000-000000000001', 
     'Follow-up Date', 'date', 
     '{}', 
     false, 8, 'Planning', null, 'none')
ON CONFLICT (id) DO NOTHING;

-- =====================================================================
-- DEMO TICKETS WITH REALISTIC DATA
-- =====================================================================

-- Insert Demo Tickets
INSERT INTO tickets (id, title, description, status, priority, category, assigned_to, created_by, 
                    tenant_id, tags, due_date, sla_due_date, estimated_hours, workflow_state)
VALUES 
    ('DEMO-001', 'CRM System Login Issues - Multiple Users Affected', 
     'Multiple users are reporting authentication failures when attempting to access the CRM system. Error message displays "Invalid credentials" despite users confirming their passwords are correct. This appears to have started around 9:00 AM today and is affecting approximately 15% of our sales team.',
     'open', 'high', 'Technical', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000005', 
     '10000000-0000-0000-0000-000000000001', ARRAY['crm', 'authentication', 'urgent', 'sales-impact'], 
     NOW() + INTERVAL '4 hours', NOW() + INTERVAL '2 hours', 6.0, 
     '{"workflow_id": null, "current_step": null, "auto_assigned": true}'),

    ('DEMO-002', 'Request: Additional Storage Allocation for Document Management', 
     'Our document management system is approaching capacity limits. We need an additional 500GB allocation to accommodate Q4 project documentation and client deliverables. Current usage is at 87% of allocated 2TB.',
     'in_progress', 'medium', 'General', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000002',
     '10000000-0000-0000-0000-000000000001', ARRAY['storage', 'infrastructure', 'capacity-planning'], 
     NOW() + INTERVAL '3 days', NOW() + INTERVAL '2 days', 4.0,
     '{"workflow_id": null, "current_step": "approval_pending", "approval_required": true}'),

    ('DEMO-003', 'Website Performance Degradation - Mobile Users', 
     'Our company website is experiencing significant performance issues, particularly affecting mobile users. Page load times have increased to 8-12 seconds (previously 2-3 seconds). This is impacting our conversion rates and customer experience.',
     'waiting', 'high', 'Technical', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000005',
     '10000000-0000-0000-0000-000000000001', ARRAY['website', 'performance', 'mobile', 'customer-impact'], 
     NOW() + INTERVAL '2 days', NOW() + INTERVAL '6 hours', 12.0,
     '{"workflow_id": null, "current_step": "external_vendor", "waiting_for": "hosting_provider"}'),

    ('DEMO-004', 'New Employee IT Setup - John Smith (Marketing)', 
     'Complete IT setup for new Marketing Coordinator John Smith starting Monday. Requirements: laptop, software licenses (Adobe Creative Suite, Office 365), network access, email account, and security training scheduling.',
     'resolved', 'low', 'General', '00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000002',
     '10000000-0000-0000-0000-000000000001', ARRAY['onboarding', 'setup', 'marketing', 'completed'], 
     NOW() - INTERVAL '2 days', NOW() - INTERVAL '3 days', 3.0,
     '{"workflow_id": null, "current_step": "completed", "completion_verified": true}'),

    ('DEMO-005', 'CRITICAL: Database Backup System Failure', 
     'Automated database backup system failed during last night\'s scheduled backup window (2:00-4:00 AM). Error logs indicate storage connectivity issues. Manual backup verification shows last successful backup was 48 hours ago. Immediate attention required to ensure data protection compliance.',
     'open', 'critical', 'Technical', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000002',
     '10000000-0000-0000-0000-000000000001', ARRAY['database', 'backup', 'critical', 'data-protection'], 
     NOW() + INTERVAL '2 hours', NOW() + INTERVAL '1 hour', 8.0,
     '{"workflow_id": null, "current_step": "escalated", "sla_breach_risk": true}'),

    ('DEMO-006', 'Email System Integration with New CRM Module', 
     'Configure email integration between our existing email system and the newly deployed CRM customer communication module. This will enable automated email tracking and response management for customer support tickets.',
     'open', 'medium', 'Technical', '00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000002',
     '10000000-0000-0000-0000-000000000001', ARRAY['email', 'crm', 'integration', 'automation'], 
     NOW() + INTERVAL '5 days', NOW() + INTERVAL '4 days', 16.0,
     '{"workflow_id": null, "current_step": "requirements_gathering", "project_phase": "planning"}')
ON CONFLICT (id) DO NOTHING;

-- Insert Custom Field Values for Demo Tickets
INSERT INTO custom_field_values (ticket_id, field_id, tenant_id, value)
VALUES 
    -- DEMO-001 values
    ('DEMO-001', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'CRM'),
    ('DEMO-001', '20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'High - Affects many users'),
    ('DEMO-001', '20000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'Enterprise Plan'),
    ('DEMO-001', '20000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 'Sales'),
    ('DEMO-001', '20000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000001', '6'),
    
    -- DEMO-002 values
    ('DEMO-002', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Database'),
    ('DEMO-002', '20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Medium - Affects some users'),
    ('DEMO-002', '20000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 'Operations'),
    ('DEMO-002', '20000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000001', '4'),
    ('DEMO-002', '20000000-0000-0000-0000-000000000007', '10000000-0000-0000-0000-000000000001', 'true'),
    
    -- DEMO-005 values
    ('DEMO-005', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Database'),
    ('DEMO-005', '20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Critical - Business disruption'),
    ('DEMO-005', '20000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 'IT'),
    ('DEMO-005', '20000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000001', '8'),
    ('DEMO-005', '20000000-0000-0000-0000-000000000007', '10000000-0000-0000-0000-000000000001', 'true')
ON CONFLICT (ticket_id, field_id) DO NOTHING;

-- =====================================================================
-- WORKFLOWS SYSTEM
-- =====================================================================

-- Insert Demo Workflows
INSERT INTO workflows (id, tenant_id, name, description, definition, status, is_active, created_by, updated_by)
VALUES 
    ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 
     'Critical Issue Auto-Assignment', 
     'Automatically assigns critical priority tickets to senior agents and sends immediate notifications',
     '{
       "nodes": [
         {"id": "start", "type": "trigger", "config": {"trigger_type": "ticket_created"}},
         {"id": "check_priority", "type": "condition", "config": {"field": "priority", "operator": "equals", "value": "critical"}},
         {"id": "assign_senior", "type": "action", "config": {"action_type": "assign", "target": "senior_agent"}},
         {"id": "notify_management", "type": "action", "config": {"action_type": "notify", "recipients": ["tenant_admin"]}}
       ],
       "edges": [
         {"from": "start", "to": "check_priority"},
         {"from": "check_priority", "to": "assign_senior", "condition": true},
         {"from": "assign_senior", "to": "notify_management"}
       ]
     }', 
     'active', true, '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000002'),

    ('40000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 
     'Storage Request Approval Workflow', 
     'Routes storage requests through appropriate approval channels based on request size',
     '{
       "nodes": [
         {"id": "start", "type": "trigger", "config": {"trigger_type": "ticket_created"}},
         {"id": "check_category", "type": "condition", "config": {"field": "category", "operator": "equals", "value": "General"}},
         {"id": "check_storage_request", "type": "condition", "config": {"field": "title", "operator": "contains", "value": "storage"}},
         {"id": "request_approval", "type": "action", "config": {"action_type": "request_approval", "approver": "tenant_admin"}},
         {"id": "auto_approve_small", "type": "action", "config": {"action_type": "approve", "condition": "size < 100GB"}}
       ],
       "edges": [
         {"from": "start", "to": "check_category"},
         {"from": "check_category", "to": "check_storage_request", "condition": true},
         {"from": "check_storage_request", "to": "request_approval", "condition": true}
       ]
     }', 
     'active', true, '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000002')
ON CONFLICT (id) DO NOTHING;

-- Insert Workflow System Configuration
INSERT INTO workflow_system_configuration (tenant_id, enhanced_system_enabled, fallback_enabled, 
                                         performance_monitoring_enabled, audit_level, configuration)
VALUES 
    ('10000000-0000-0000-0000-000000000001', true, true, true, 'detailed', 
     '{
       "execution_timeout": 300,
       "max_concurrent_executions": 10,
       "retry_attempts": 3,
       "notification_settings": {
         "on_failure": true,
         "on_success": false,
         "recipients": ["tenant_admin"]
       }
     }')
ON CONFLICT (tenant_id) DO UPDATE SET
    enhanced_system_enabled = EXCLUDED.enhanced_system_enabled,
    performance_monitoring_enabled = EXCLUDED.performance_monitoring_enabled;

-- =====================================================================
-- TICKET ACTIVITIES & AUDIT TRAIL
-- =====================================================================

-- Insert Ticket Activities
INSERT INTO ticket_activities (ticket_id, user_id, action, details)
VALUES 
    ('DEMO-001', '00000000-0000-0000-0000-000000000005', 'created', 
     '{"message": "Ticket created via email integration", "source": "email"}'),
    ('DEMO-001', '00000000-0000-0000-0000-000000000003', 'assigned', 
     '{"assigned_to": "Senior Support Agent", "auto_assigned": true, "reason": "high_priority"}'),
    ('DEMO-001', '00000000-0000-0000-0000-000000000003', 'commented', 
     '{"comment": "Investigating authentication service logs. Initial findings suggest token expiration issue."}'),
    
    ('DEMO-002', '00000000-0000-0000-0000-000000000002', 'created', 
     '{"message": "Storage request submitted", "source": "portal"}'),
    ('DEMO-002', '00000000-0000-0000-0000-000000000003', 'status_changed', 
     '{"from": "open", "to": "in_progress", "reason": "Investigation started"}'),
    ('DEMO-002', '00000000-0000-0000-0000-000000000003', 'custom_field_updated', 
     '{"field": "Requires Approval", "old_value": "false", "new_value": "true"}'),
    
    ('DEMO-003', '00000000-0000-0000-0000-000000000005', 'created', 
     '{"message": "Performance issue reported", "source": "portal"}'),
    ('DEMO-003', '00000000-0000-0000-0000-000000000003', 'status_changed', 
     '{"from": "open", "to": "waiting", "reason": "Waiting for hosting provider response"}'),
    
    ('DEMO-004', '00000000-0000-0000-0000-000000000002', 'created', 
     '{"message": "New employee setup request", "source": "hr_system"}'),
    ('DEMO-004', '00000000-0000-0000-0000-000000000004', 'status_changed', 
     '{"from": "open", "to": "resolved", "reason": "Setup completed successfully"}'),
    
    ('DEMO-005', '00000000-0000-0000-0000-000000000002', 'created', 
     '{"message": "Critical backup failure detected", "source": "monitoring"}'),
    ('DEMO-005', '00000000-0000-0000-0000-000000000003', 'priority_changed', 
     '{"from": "high", "to": "critical", "reason": "Data protection compliance risk"}')
ON CONFLICT DO NOTHING;

-- =====================================================================
-- ANALYTICS & PERFORMANCE DATA
-- =====================================================================

-- Insert Analytics Cache (sample performance data)
INSERT INTO analytics_cache (tenant_id, cache_key, cache_data, cache_type, expires_at)
VALUES 
    ('10000000-0000-0000-0000-000000000001', 'ticket_metrics_daily', 
     '{
       "total_tickets": 156,
       "open_tickets": 23,
       "resolved_today": 12,
       "avg_resolution_time": 18.5,
       "sla_compliance": 94.2,
       "by_priority": {"low": 45, "medium": 78, "high": 28, "critical": 5}
     }', 
     'metrics', NOW() + INTERVAL '1 hour'),
    
    ('10000000-0000-0000-0000-000000000001', 'workflow_performance', 
     '{
       "total_executions": 89,
       "successful_executions": 85,
       "failed_executions": 4,
       "avg_execution_time": 2.3,
       "most_used_workflows": ["Critical Issue Auto-Assignment", "Storage Request Approval"]
     }', 
     'workflow_stats', NOW() + INTERVAL '30 minutes')
ON CONFLICT (tenant_id, cache_key) DO UPDATE SET
    cache_data = EXCLUDED.cache_data,
    expires_at = EXCLUDED.expires_at;

COMMIT;

-- =====================================================================
-- SEED DATA COMPLETE
-- =====================================================================

\echo ''
\echo '✅ FlowTicket Enterprise seed data inserted successfully!'
\echo ''
\echo '📊 Summary:'
\echo '   - 6 demo users (1 global admin, 1 tenant admin, 2 agents, 2 customers)'
\echo '   - 1 demo tenant with full configuration'
\echo '   - 8 custom field definitions with various types'
\echo '   - 6 demo tickets with realistic scenarios'
\echo '   - 2 demo workflows for automation'
\echo '   - Sample analytics and performance data'
\echo ''
\echo '🔑 Default Login Credentials:'
\echo '   Global Admin: admin@flowticket.com / admin123'
\echo '   Tenant Admin: tenant.admin@demo.flowticket.com / admin123'
\echo '   Senior Agent: agent1@demo.flowticket.com / admin123'
\echo '   Customer: customer1@demo.flowticket.com / admin123'
\echo ''
\echo '⚠️  Remember to change default passwords in production!'
\echo ''
