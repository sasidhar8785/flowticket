const { Pool } = require('pg');

const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD ?? 'flowticket123', // dev default; override via DB_PASSWORD
  port: parseInt(process.env.DB_PORT || '5434', 10),
});

async function enhanceSecurityOptions() {
  const client = await pool.connect();
  try {
    console.log('Enhancing data source security options...');
    
    // Add source_type column if not exists
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN source_type VARCHAR(20) DEFAULT 'api' 
        CHECK (source_type IN ('api', 'database', 'file', 'webhook'));
      `);
      console.log('Added source_type column');
    } catch (e) {
      console.log('source_type column already exists');
    }
    
    // Add enhanced auth configuration column
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN enhanced_auth_config JSONB DEFAULT '{}';
      `);
      console.log('Added enhanced_auth_config column');
    } catch (e) {
      console.log('enhanced_auth_config column already exists');
    }
    
    // Add database configuration column
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN db_config JSONB DEFAULT '{}';
      `);
      console.log('Added db_config column');
    } catch (e) {
      console.log('db_config column already exists');
    }
    
    // Add file configuration column
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN file_config JSONB DEFAULT '{}';
      `);
      console.log('Added file_config column');
    } catch (e) {
      console.log('file_config column already exists');
    }
    
    // Add SSL/TLS options
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN ssl_config JSONB DEFAULT '{}';
      `);
      console.log('Added ssl_config column');
    } catch (e) {
      console.log('ssl_config column already exists');
    }
    
    // Update existing API sources to have proper source_type
    await client.query(`
      UPDATE custom_field_data_sources 
      SET source_type = 'api' 
      WHERE source_type IS NULL OR source_type = '';
    `);
    
    console.log('Enhanced security options setup completed!');
    
  } catch (error) {
    console.error('Error enhancing security options:', error);
  } finally {
    client.release();
    process.exit(0);
  }
}

enhanceSecurityOptions();
