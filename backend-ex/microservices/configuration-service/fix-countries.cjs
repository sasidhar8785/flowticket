const { Pool } = require('pg');

const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD ?? 'flowticket123', // dev default; override via DB_PASSWORD
  port: parseInt(process.env.DB_PORT || '5434', 10),
});

async function fixCountriesAPI() {
  const client = await pool.connect();
  try {
    console.log('Fixing Countries API label field...');
    
    const result = await client.query(`
      UPDATE custom_field_data_sources 
      SET label_field = 'name.common'
      WHERE name = 'Countries API'
      RETURNING id, name, value_field, label_field;
    `);
    
    console.log('Updated:', result.rows);
    
  } catch (error) {
    console.error('Error updating countries API:', error);
  } finally {
    client.release();
    process.exit(0);
  }
}

fixCountriesAPI();
