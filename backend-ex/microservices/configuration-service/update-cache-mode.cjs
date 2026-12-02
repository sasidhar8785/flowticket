const { Pool } = require('pg');

const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD ?? 'flowticket123', // dev default; override via DB_PASSWORD
  port: parseInt(process.env.DB_PORT || '5434', 10),
});

async function updateCacheMode() {
  const client = await pool.connect();
  try {
    console.log('Updating JSONPlaceholder Users to cache mode...');
    
    const result = await client.query(`
      UPDATE custom_field_data_sources 
      SET cache_mode = 'cache' 
      WHERE name = 'JSONPlaceholder Users'
      RETURNING id, name, cache_mode;
    `);
    
    console.log('Updated:', result.rows);
    
  } catch (error) {
    console.error('Error updating cache mode:', error);
  } finally {
    client.release();
    process.exit(0);
  }
}

updateCacheMode();
