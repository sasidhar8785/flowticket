const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || `postgresql://${process.env.DB_USER || 'flowticket'}:${process.env.DB_PASSWORD ?? 'flowticket123'}@${process.env.DB_HOST || 'localhost'}:${process.env.DB_PORT || 5434}/${process.env.DB_NAME || 'flowticket'}`
});

async function testDB() {
  try {
    const client = await pool.connect();
    
    // Test 1: Basic connection
    const result = await client.query('SELECT NOW()');
    console.log('✅ Database connected:', result.rows[0].now);
    
    // Test 2: Check key tables
    const tables = await client.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      ORDER BY table_name
    `);
    console.log('✅ Tables found:', tables.rows.length);
    console.log('Key tables:', tables.rows.slice(0, 15).map(r => r.table_name).join(', '));
    
    // Test 3: Check tenant data
    const tenants = await client.query('SELECT id, name FROM tenants LIMIT 3');
    console.log('✅ Sample tenants:', tenants.rows);
    
    // Test 4: Check tickets
    const tickets = await client.query('SELECT COUNT(*) as count FROM tickets');
    console.log('✅ Total tickets:', tickets.rows[0].count);
    
    client.release();
  } catch (err) {
    console.error('❌ Database error:', err.message);
  } finally {
    await pool.end();
  }
}

testDB();