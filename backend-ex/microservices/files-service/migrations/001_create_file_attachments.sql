-- Migration: Add file attachment support
-- Create ticket_attachments table for file management

CREATE TABLE IF NOT EXISTS ticket_attachments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR(20) NOT NULL,
    tenant_id UUID NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    original_name VARCHAR(255) NOT NULL,
    file_size BIGINT NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    storage_provider VARCHAR(50) NOT NULL DEFAULT 'local',
    storage_key TEXT,
    uploaded_by UUID NOT NULL,
    uploaded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_ticket_attachments_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
    CONSTRAINT fk_ticket_attachments_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_ticket_attachments_user FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE RESTRICT
);

-- Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_ticket_id ON ticket_attachments(ticket_id);
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_tenant_id ON ticket_attachments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_uploaded_by ON ticket_attachments(uploaded_by);
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_uploaded_at ON ticket_attachments(uploaded_at);
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_storage_provider ON ticket_attachments(storage_provider);

-- Create tenant_settings table for configuration management
CREATE TABLE IF NOT EXISTS tenant_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    config_key VARCHAR(100) NOT NULL,
    config_value JSONB NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraint
    CONSTRAINT fk_tenant_settings_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Unique constraint to prevent duplicate settings
    UNIQUE(tenant_id, config_key)
);

-- Create index for tenant settings
CREATE INDEX IF NOT EXISTS idx_tenant_settings_tenant_config ON tenant_settings(tenant_id, config_key);

-- Insert default file storage configuration for existing tenants
INSERT INTO tenant_settings (tenant_id, config_key, config_value)
SELECT 
    t.id,
    'file_storage_config',
    '{
        "provider": "local",
        "maxFileSize": 52428800,
        "allowedTypes": [
            "image/jpeg", "image/png", "image/gif", "image/webp",
            "application/pdf", "text/plain", "text/csv",
            "application/msword", 
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/zip", "application/json"
        ],
        "local": {
            "uploadDir": "./uploads",
            "baseUrl": "http://localhost:3010/files"
        }
    }'::jsonb
FROM tenants t
WHERE NOT EXISTS (
    SELECT 1 FROM tenant_settings ts 
    WHERE ts.tenant_id = t.id AND ts.config_key = 'file_storage_config'
);

-- Add file attachment count to tickets view (optional performance enhancement)
-- This could be used to show attachment counts in ticket lists

-- Create a function to update attachment counts (for future use)
CREATE OR REPLACE FUNCTION update_ticket_attachment_count()
RETURNS TRIGGER AS $$
BEGIN
    -- This function can be used with triggers to maintain attachment counts
    -- Implementation can be added later if needed for performance
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Add comments for documentation
COMMENT ON TABLE ticket_attachments IS 'Stores file attachments for tickets with support for multiple storage providers';
COMMENT ON TABLE tenant_settings IS 'Stores tenant-specific configuration settings including file storage configuration';

COMMENT ON COLUMN ticket_attachments.storage_provider IS 'Storage provider used: local, aws, or azure';
COMMENT ON COLUMN ticket_attachments.storage_key IS 'Provider-specific key/path for the file';
COMMENT ON COLUMN tenant_settings.config_value IS 'JSON configuration values for the setting';
