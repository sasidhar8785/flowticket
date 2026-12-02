-- Data Source Cache Table
-- Stores cached data from external APIs for faster access

CREATE TABLE IF NOT EXISTS data_source_cache (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  data_source_id UUID NOT NULL,
  tenant_id VARCHAR(255) NOT NULL,
  cache_key VARCHAR(255) NOT NULL,
  value_field VARCHAR(255) NOT NULL,
  label_field VARCHAR(255) NOT NULL,
  raw_data JSONB NOT NULL,
  cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMP,
  
  -- Indexes for performance
  FOREIGN KEY (data_source_id) REFERENCES custom_field_data_sources(id) ON DELETE CASCADE
);

-- Create indexes
CREATE INDEX IF NOT EXISTS idx_data_source_cache_source_tenant ON data_source_cache(data_source_id, tenant_id);
CREATE INDEX IF NOT EXISTS idx_data_source_cache_expires ON data_source_cache(expires_at);
CREATE INDEX IF NOT EXISTS idx_data_source_cache_key ON data_source_cache(cache_key);

-- Add cache_mode column to existing data sources table
ALTER TABLE custom_field_data_sources 
ADD COLUMN IF NOT EXISTS cache_mode VARCHAR(20) DEFAULT 'realtime' CHECK (cache_mode IN ('cache', 'realtime'));

-- Add cache_ttl_hours column for cache expiration
ALTER TABLE custom_field_data_sources 
ADD COLUMN IF NOT EXISTS cache_ttl_hours INTEGER DEFAULT 24;

-- Add last_sync_at column to track sync status
ALTER TABLE custom_field_data_sources 
ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMP;

-- Add sync_status column to track sync status
ALTER TABLE custom_field_data_sources 
ADD COLUMN IF NOT EXISTS sync_status VARCHAR(20) DEFAULT 'idle' CHECK (sync_status IN ('idle', 'syncing', 'success', 'error'));

-- Add cached_record_count to track how many records are cached
ALTER TABLE custom_field_data_sources 
ADD COLUMN IF NOT EXISTS cached_record_count INTEGER DEFAULT 0;

COMMENT ON TABLE data_source_cache IS 'Caches data from external APIs for custom field data sources';
COMMENT ON COLUMN data_source_cache.cache_key IS 'Unique identifier for cached item (e.g., user_id, country_code)';
COMMENT ON COLUMN data_source_cache.value_field IS 'The actual value to be stored in custom field';
COMMENT ON COLUMN data_source_cache.label_field IS 'The display label for the option';
COMMENT ON COLUMN data_source_cache.raw_data IS 'Complete raw data from external API';
COMMENT ON COLUMN custom_field_data_sources.cache_mode IS 'Cache mode: cache (store in DB) or realtime (always fetch)';
COMMENT ON COLUMN custom_field_data_sources.cache_ttl_hours IS 'Cache time-to-live in hours';
