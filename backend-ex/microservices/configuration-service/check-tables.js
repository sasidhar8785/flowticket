import { Pool } from 'pg';

const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD ?? 'flowticket123', // dev default; override via DB_PASSWORD
  port: parseInt(process.env.DB_PORT || '5434', 10),
});

async function checkTables() {
  try {
    console.log('Checking existing tables...');
    
    // Check if tables exist
    const tables = await pool.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_name LIKE '%custom%'
    `);
    
    console.log('Existing custom tables:', tables.rows);
    
    // Check columns in data sources table
    const columns = await pool.query(`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_name = 'custom_field_data_sources'
    `);
    
    console.log('Data sources table columns:', columns.rows);
    
  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await pool.end();
  }
}

checkTables();
