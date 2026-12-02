import pkg from 'pg';
const { Pool } = pkg;
import fs from 'fs';
import path from 'path';

// Database connection configuration
const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT || 5432,
});

async function seedAuditLogs() {
  const client = await pool.connect();
  
  try {
    console.log('🔌 Connected to database...');
    
    // First check what tenants exist
    const tenantsResult = await client.query('SELECT id, name FROM tenants LIMIT 5');
    console.log('📋 Available tenants:');
    tenantsResult.rows.forEach(tenant => {
      console.log(`  - ${tenant.id}: ${tenant.name}`);
    });
    
    // Use the first available tenant or create a demo tenant
    let tenantId = '00000000-0000-0000-0000-000000000001';
    
    if (tenantsResult.rows.length === 0) {
      // Create a demo tenant if none exist
      await client.query(`
        INSERT INTO tenants (id, name, domain, is_active)
        VALUES ($1, 'Demo Tenant', 'demo.flowticket.com', true)
        ON CONFLICT (id) DO NOTHING
      `, [tenantId]);
      console.log('✅ Demo tenant created');
    } else {
      // Use the first available tenant
      tenantId = tenantsResult.rows[0].id;
      console.log(`✅ Using existing tenant: ${tenantId}`);
    }
    
    // Check what users exist for this tenant
    const usersResult = await client.query('SELECT id, email FROM users LIMIT 5');
    console.log('👥 Available users:');
    usersResult.rows.forEach(user => {
      console.log(`  - ${user.id}: ${user.email}`);
    });
    
    // Use existing users or create them
    const userIds = [
      '00000000-0000-0000-0000-000000000002',
      '00000000-0000-0000-0000-000000000003'
    ];
    
    if (usersResult.rows.length === 0) {
      // Create demo users
      await client.query(`
        INSERT INTO users (id, email, name, password_hash, is_active, email_verified)
        VALUES 
          ($1, 'demo.admin@flowticket.com', 'Demo Admin', '$2b$10$dummy', true, true),
          ($2, 'demo.agent@flowticket.com', 'Demo Agent', '$2b$10$dummy', true, true)
        ON CONFLICT (id) DO NOTHING
      `, userIds);
      console.log('✅ Demo users created');
    }
    
    // First, check if configuration_items table exists, if not create it
    const createConfigItemsTable = `
      CREATE TABLE IF NOT EXISTS configuration_items (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        tenant_id UUID NOT NULL,
        name VARCHAR(255) NOT NULL,
        type VARCHAR(100) NOT NULL,
        environment VARCHAR(100),
        status VARCHAR(100) DEFAULT 'active',
        properties JSONB DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;
    
    await client.query(createConfigItemsTable);
    console.log('✅ Configuration items table ready');
    
    // Insert configuration items first (using the actual tenant ID)
    const configItemsData = [
      {
        id: '11111111-1111-1111-1111-111111111001',
        tenant_id: tenantId,
        name: 'Web Server 01',
        type: 'server',
        environment: 'production',
        status: 'active',
        properties: JSON.stringify({
          cpu_cores: 8,
          memory_gb: 16,
          disk_gb: 500,
          os: 'Ubuntu 22.04'
        })
      },
      {
        id: '11111111-1111-1111-1111-111111111002',
        tenant_id: tenantId,
        name: 'Database Server 01',
        type: 'server',
        environment: 'production',
        status: 'active',
        properties: JSON.stringify({
          cpu_cores: 4,
          memory_gb: 32,
          disk_gb: 1000,
          os: 'CentOS 8'
        })
      },
      {
        id: '11111111-1111-1111-1111-111111111003',
        tenant_id: tenantId,
        name: 'Main Database',
        type: 'database',
        environment: 'production',
        status: 'active',
        properties: JSON.stringify({
          engine: 'PostgreSQL',
          version: '14.0',
          port: 5432
        })
      }
    ];
    
    for (const item of configItemsData) {
      await client.query(`
        INSERT INTO configuration_items (id, tenant_id, name, type, environment, status, properties, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 hour')
        ON CONFLICT (id) DO UPDATE SET 
          name = EXCLUDED.name,
          type = EXCLUDED.type,
          environment = EXCLUDED.environment,
          status = EXCLUDED.status,
          properties = EXCLUDED.properties,
          updated_at = EXCLUDED.updated_at
      `, [item.id, item.tenant_id, item.name, item.type, item.environment, item.status, item.properties]);
    }
    
    console.log('✅ Configuration items inserted');
    
    // Insert audit log entries that match your API response format (using actual tenant ID)
    const auditLogsData = [
      {
        id: '37d4d8de-23a5-4665-a60b-acbc02928f17',
        tenant_id: tenantId,
        user_id: userIds[0],
        action: 'update',
        resource_type: 'asset',
        resource_id: 'server-001', // Keep the original string ID for display
        old_values: JSON.stringify({ cpu_cores: 4 }),
        new_values: JSON.stringify({ cpu_cores: 8 }),
        ip_address: '192.168.1.100',
        user_agent: 'FlowTicket-UI/1.0',
        created_at: '2025-09-07 15:12:47.983+00'
      },
      {
        id: 'd66d530b-d534-421f-9b0c-7a66ba91803a',
        tenant_id: tenantId,
        user_id: userIds[0],
        action: 'create',
        resource_type: 'asset',
        resource_id: 'server-001',
        old_values: null,
        new_values: JSON.stringify({
          name: 'Web Server 01',
          type: 'server',
          environment: 'production'
        }),
        ip_address: '192.168.1.100',
        user_agent: 'FlowTicket-UI/1.0',
        created_at: '2025-09-07 14:42:47.983+00'
      },
      {
        id: 'b76631be-a533-4711-96d1-91c3f8330287',
        tenant_id: tenantId,
        user_id: userIds[1],
        action: 'update',
        resource_type: 'asset',
        resource_id: 'server-002',
        old_values: JSON.stringify({ status: 'development' }),
        new_values: JSON.stringify({ status: 'production' }),
        ip_address: '192.168.1.101',
        user_agent: 'FlowTicket-UI/1.0',
        created_at: '2025-09-07 13:42:47.983+00'
      },
      {
        id: '3b858f32-683d-4504-9c89-0af969e5f204',
        tenant_id: tenantId,
        user_id: userIds[0],
        action: 'delete',
        resource_type: 'relationship',
        resource_id: 'rel-001',
        old_values: JSON.stringify({
          type: 'depends_on',
          source: 'server-001',
          target: 'database-001'
        }),
        new_values: null,
        ip_address: '192.168.1.102',
        user_agent: 'FlowTicket-UI/1.0',
        created_at: '2025-09-07 12:42:47.983+00'
      },
      {
        id: '4b7ea40e-2a73-4bba-953b-c133f9ad877c',
        tenant_id: tenantId,
        user_id: userIds[1],
        action: 'create',
        resource_type: 'asset',
        resource_id: 'database-001',
        old_values: null,
        new_values: JSON.stringify({
          name: 'Main Database',
          type: 'database',
          environment: 'production'
        }),
        ip_address: '192.168.1.103',
        user_agent: 'FlowTicket-API/1.0',
        created_at: '2025-09-07 11:42:47.983+00'
      }
    ];
    
    for (const log of auditLogsData) {
      await client.query(`
        INSERT INTO audit_logs (id, tenant_id, user_id, action, resource_type, resource_id, old_values, new_values, ip_address, user_agent, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (id) DO UPDATE SET 
          action = EXCLUDED.action,
          resource_type = EXCLUDED.resource_type,
          resource_id = EXCLUDED.resource_id,
          old_values = EXCLUDED.old_values,
          new_values = EXCLUDED.new_values,
          ip_address = EXCLUDED.ip_address,
          user_agent = EXCLUDED.user_agent,
          created_at = EXCLUDED.created_at
      `, [
        log.id, log.tenant_id, log.user_id, log.action, log.resource_type,
        log.resource_id, log.old_values, log.new_values, log.ip_address,
        log.user_agent, log.created_at
      ]);
    }
    
    console.log('✅ Audit logs inserted');
    
    // Verify the data was inserted
    const countResult = await client.query(`
      SELECT 
        COUNT(*) as total_audit_logs,
        COUNT(DISTINCT tenant_id) as tenants_with_logs,
        MIN(created_at) as oldest_log,
        MAX(created_at) as newest_log
      FROM audit_logs 
      WHERE tenant_id = $1
    `, [tenantId]);
    
    console.log('📊 Audit logs verification:', countResult.rows[0]);
    
    // Show sample of inserted data
    const sampleResult = await client.query(`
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
      WHERE tenant_id = $1
      ORDER BY created_at DESC
      LIMIT 5
    `, [tenantId]);
    
    console.log('🔍 Sample audit logs:');
    sampleResult.rows.forEach((row, index) => {
      console.log(`  ${index + 1}. ${row.action.toUpperCase()} ${row.resource_type} ${row.resource_id} (${row.change_type})`);
    });
    
    console.log('🎉 Audit logs seed data completed successfully!');
    
  } catch (error) {
    console.error('❌ Error seeding audit logs:', error);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

// Run the seeding function
seedAuditLogs()
  .then(() => {
    console.log('✅ Seeding completed');
    process.exit(0);
  })
  .catch((error) => {
    console.error('💥 Seeding failed:', error);
    process.exit(1);
  });
