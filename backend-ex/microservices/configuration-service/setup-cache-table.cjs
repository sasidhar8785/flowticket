const { Pool } = require('pg');

const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD ?? 'flowticket123', // dev default; override via DB_PASSWORD
  port: parseInt(process.env.DB_PORT || '5434', 10),
});

async function setupCacheTable() {
  const client = await pool.connect();
  try {
    console.log('Setting up data source cache table...');
    
    // Create cache table
    await client.query(`
      CREATE TABLE IF NOT EXISTS data_source_cache (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        data_source_id UUID NOT NULL,
        tenant_id VARCHAR(255) NOT NULL,
        cache_key VARCHAR(255) NOT NULL,
        value_field VARCHAR(255) NOT NULL,
        label_field VARCHAR(255) NOT NULL,
        raw_data JSONB NOT NULL,
        cached_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMPTZ
      );
    `);
    
    // Create indexes
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_data_source_cache_source_tenant 
      ON data_source_cache(data_source_id, tenant_id);
    `);
    
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_data_source_cache_expires 
      ON data_source_cache(expires_at);
    `);
    
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_data_source_cache_key 
      ON data_source_cache(cache_key);
    `);
    
    // Add columns to existing table
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN cache_mode VARCHAR(20) DEFAULT 'realtime';
      `);
    } catch (e) {
      console.log('cache_mode column already exists');
    }
    
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN cache_ttl_hours INTEGER DEFAULT 24;
      `);
    } catch (e) {
      console.log('cache_ttl_hours column already exists');
    }
    
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN last_sync_at TIMESTAMPTZ;
      `);
    } catch (e) {
      console.log('last_sync_at column already exists');
    }
    
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN sync_status VARCHAR(20) DEFAULT 'idle';
      `);
    } catch (e) {
      console.log('sync_status column already exists');
    }
    
    try {
      await client.query(`
        ALTER TABLE custom_field_data_sources 
        ADD COLUMN cached_record_count INTEGER DEFAULT 0;
      `);
    } catch (e) {
      console.log('cached_record_count column already exists');
    }
    
    console.log('Cache table setup completed successfully!');
    
  } catch (error) {
    console.error('Error setting up cache table:', error);
  } finally {
    client.release();
    process.exit(0);
  }
}

setupCacheTable();
