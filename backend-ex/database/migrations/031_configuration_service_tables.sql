-- Consolidated into the canonical migration set from: microservices/configuration-service/setup-custom-fields-tables.sql + setup-data-source-cache.sql
-- (the original file is kept next to its service for reference; this copy is what `npm run migrate` applies)

-- Custom Fields Database Schema
-- Create tables for data sources and dynamic custom fields

-- custom_field_data_sources is defined in 000_base_schema.sql (ticket-service shape); the extra columns the
-- configuration-service writes (type, configuration, is_active, data_count, ...) are added in 091_missing_columns.sql.

-- Dynamic Custom Fields Table
CREATE TABLE IF NOT EXISTS dynamic_custom_fields (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    name VARCHAR(255) NOT NULL,
    field_key VARCHAR(255) NOT NULL,
    field_type VARCHAR(50) NOT NULL CHECK (field_type IN ('text', 'textarea', 'number', 'date', 'datetime', 'select', 'multi_select', 'checkbox', 'radio', 'searchable_select', 'dynamic_select', 'file')),
    category VARCHAR(100),
    is_required BOOLEAN DEFAULT false,
    display_order INTEGER DEFAULT 0,
    static_options JSONB,
    data_source_id UUID REFERENCES custom_field_data_sources(id) ON DELETE SET NULL,
    validation_rules JSONB DEFAULT '{}',
    display_config JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(tenant_id, field_key)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_dynamic_custom_fields_tenant_id ON dynamic_custom_fields(tenant_id);
CREATE INDEX IF NOT EXISTS idx_dynamic_custom_fields_category ON dynamic_custom_fields(category);
CREATE INDEX IF NOT EXISTS idx_dynamic_custom_fields_display_order ON dynamic_custom_fields(display_order);

-- Update trigger for updated_at columns
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ language 'plpgsql';

DROP TRIGGER IF EXISTS update_dynamic_custom_fields_updated_at ON dynamic_custom_fields;
CREATE TRIGGER update_dynamic_custom_fields_updated_at BEFORE UPDATE
    ON dynamic_custom_fields FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- (sample data sources / fields removed: they pointed at a tenant that does not exist on a fresh database)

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
