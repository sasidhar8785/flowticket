import { Pool } from 'pg';

const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD ?? 'flowticket123', // dev default; override via DB_PASSWORD
  port: parseInt(process.env.DB_PORT || '5434', 10),
});

async function checkTenants() {
  try {
    console.log('Checking available tenants...');
    
    const tenants = await pool.query('SELECT id, name FROM tenants LIMIT 5');
    console.log('Available tenants:', tenants.rows);
    
    if (tenants.rows.length === 0) {
      console.log('No tenants found. Creating a test tenant...');
      
      const newTenant = await pool.query(`
        INSERT INTO tenants (id, name, subscription_plan, created_at) 
        VALUES ($1, $2, $3, CURRENT_TIMESTAMP) 
        RETURNING id, name
      `, [
        '550e8400-e29b-41d4-a716-446655440000',
        'Demo Tenant',
        'enterprise'
      ]);
      
      console.log('✅ Created tenant:', newTenant.rows[0]);
    }
    
  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await pool.end();
  }
}

checkTenants();
