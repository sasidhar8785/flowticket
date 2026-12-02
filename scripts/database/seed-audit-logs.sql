-- CMDB Audit Logs Seed Data
-- This script inserts sample audit log data for testing the audit log viewer

BEGIN;

-- First, ensure we have the necessary assets (configuration items) that the audit logs reference
INSERT INTO configuration_items (
    id, tenant_id, name, type, environment, status, properties, created_at, updated_at
) VALUES 
    ('server-001', '00000000-0000-0000-0000-000000000001', 'Web Server 01', 'server', 'production', 'active', 
     '{"cpu_cores": 8, "memory_gb": 16, "disk_gb": 500, "os": "Ubuntu 22.04"}', 
     NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 hour'),
    ('server-002', '00000000-0000-0000-0000-000000000001', 'Database Server 01', 'server', 'production', 'active', 
     '{"cpu_cores": 4, "memory_gb": 32, "disk_gb": 1000, "os": "CentOS 8"}', 
     NOW() - INTERVAL '2 days', NOW() - INTERVAL '6 hours'),
    ('database-001', '00000000-0000-0000-0000-000000000001', 'Main Database', 'database', 'production', 'active', 
     '{"engine": "PostgreSQL", "version": "14.0", "port": 5432}', 
     NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day')
ON CONFLICT (id) DO UPDATE SET 
    name = EXCLUDED.name,
    type = EXCLUDED.type,
    environment = EXCLUDED.environment,
    status = EXCLUDED.status,
    properties = EXCLUDED.properties,
    updated_at = EXCLUDED.updated_at;

-- Insert audit log entries that match your API response format
INSERT INTO audit_logs (
    id, tenant_id, user_id, action, resource_type, resource_id, old_values, new_values, 
    ip_address, user_agent, created_at
) VALUES 
    -- CPU cores update on server-001
    ('37d4d8de-23a5-4665-a60b-acbc02928f17', 
     '00000000-0000-0000-0000-000000000001', 
     '00000000-0000-0000-0000-000000000002', 
     'update', 'asset', 'server-001',
     '{"cpu_cores": 4}',
     '{"cpu_cores": 8}',
     '192.168.1.100', 'FlowTicket-UI/1.0',
     '2025-09-07 15:12:47.983+00'),
     
    -- Initial creation of server-001
    ('d66d530b-d534-421f-9b0c-7a66ba91803a', 
     '00000000-0000-0000-0000-000000000001', 
     '00000000-0000-0000-0000-000000000002', 
     'create', 'asset', 'server-001',
     NULL,
     '{"name": "Web Server 01", "type": "server", "environment": "production"}',
     '192.168.1.100', 'FlowTicket-UI/1.0',
     '2025-09-07 14:42:47.983+00'),
     
    -- Status change on server-002
    ('b76631be-a533-4711-96d1-91c3f8330287', 
     '00000000-0000-0000-0000-000000000001', 
     '00000000-0000-0000-0000-000000000003', 
     'update', 'asset', 'server-002',
     '{"status": "development"}',
     '{"status": "production"}',
     '192.168.1.101', 'FlowTicket-UI/1.0',
     '2025-09-07 13:42:47.983+00'),
     
    -- Relationship deletion
    ('3b858f32-683d-4504-9c89-0af969e5f204', 
     '00000000-0000-0000-0000-000000000001', 
     '00000000-0000-0000-0000-000000000002', 
     'delete', 'relationship', 'rel-001',
     '{"type": "depends_on", "source": "server-001", "target": "database-001"}',
     NULL,
     '192.168.1.102', 'FlowTicket-UI/1.0',
     '2025-09-07 12:42:47.983+00'),
     
    -- Database creation
    ('4b7ea40e-2a73-4bba-953b-c133f9ad877c', 
     '00000000-0000-0000-0000-000000000001', 
     '00000000-0000-0000-0000-000000000003', 
     'create', 'asset', 'database-001',
     NULL,
     '{"name": "Main Database", "type": "database", "environment": "production"}',
     '192.168.1.103', 'FlowTicket-API/1.0',
     '2025-09-07 11:42:47.983+00'),

    -- Additional recent entries for better testing
    ('8f4a2c3d-1b5e-4d7f-9c8a-2e6f1a9b3c7d', 
     '00000000-0000-0000-0000-000000000001', 
     '00000000-0000-0000-0000-000000000002', 
     'update', 'asset', 'server-002',
     '{"memory_gb": 16}',
     '{"memory_gb": 32}',
     '192.168.1.100', 'FlowTicket-UI/1.0',
     NOW() - INTERVAL '2 hours'),
     
    ('1a2b3c4d-5e6f-7890-abcd-ef1234567890', 
     '00000000-0000-0000-0000-000000000001', 
     '00000000-0000-0000-0000-000000000003', 
     'create', 'asset', 'load-balancer-001',
     NULL,
     '{"name": "Main Load Balancer", "type": "load_balancer", "environment": "production"}',
     '192.168.1.200', 'FlowTicket-API/1.0',
     NOW() - INTERVAL '30 minutes')

ON CONFLICT (id) DO UPDATE SET 
    action = EXCLUDED.action,
    resource_type = EXCLUDED.resource_type,
    resource_id = EXCLUDED.resource_id,
    old_values = EXCLUDED.old_values,
    new_values = EXCLUDED.new_values,
    ip_address = EXCLUDED.ip_address,
    user_agent = EXCLUDED.user_agent,
    created_at = EXCLUDED.created_at;

-- Verify the data was inserted
SELECT 
    COUNT(*) as total_audit_logs,
    COUNT(DISTINCT tenant_id) as tenants_with_logs,
    MIN(created_at) as oldest_log,
    MAX(created_at) as newest_log
FROM audit_logs 
WHERE tenant_id = '00000000-0000-0000-0000-000000000001';

COMMIT;

-- Show sample of inserted data
SELECT 
    id,
    action,
    resource_type,
    resource_id,
    created_at,
    CASE 
        WHEN old_values IS NOT NULL AND new_values IS NOT NULL THEN 'UPDATE'
        WHEN old_values IS NULL AND new_values IS NOT NULL THEN 'CREATE'
        WHEN old_values IS NOT NULL AND new_values IS NULL THEN 'DELETE'
        ELSE 'OTHER'
    END as change_type
FROM audit_logs 
WHERE tenant_id = '00000000-0000-0000-0000-000000000001'
ORDER BY created_at DESC
LIMIT 10;
