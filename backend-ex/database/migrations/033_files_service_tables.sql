-- Consolidated into the canonical migration set from: microservices/files-service/migrations/002_create_file_attachments_fixed.sql
-- (the original file is kept next to its service for reference; this copy is what `npm run migrate` applies)

-- Migration: Add file attachment support
-- Create ticket_attachments table and update tenant_settings for file storage config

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

-- Update existing tenant_settings to include file storage configuration
-- Use the existing 'settings' JSONB column to store file storage config
UPDATE tenant_settings 
SET settings = COALESCE(settings, '{}'::jsonb) || '{
    "file_storage": {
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
    }
}'::jsonb
WHERE settings IS NULL OR NOT (settings ? 'file_storage');

-- Add comments for documentation
COMMENT ON TABLE ticket_attachments IS 'Stores file attachments for tickets with support for multiple storage providers';
COMMENT ON COLUMN ticket_attachments.storage_provider IS 'Storage provider used: local, aws, or azure';
COMMENT ON COLUMN ticket_attachments.storage_key IS 'Provider-specific key/path for the file';

-- Create a view for easy access to file storage settings
CREATE OR REPLACE VIEW v_tenant_file_storage_config AS
SELECT 
    ts.tenant_id,
    ts.settings->'file_storage' as file_storage_config,
    COALESCE(ts.settings->'file_storage'->>'provider', 'local') as storage_provider,
    COALESCE((ts.settings->'file_storage'->>'maxFileSize')::bigint, 52428800) as max_file_size
FROM tenant_settings ts
WHERE ts.settings ? 'file_storage';

COMMENT ON VIEW v_tenant_file_storage_config IS 'Easy access to tenant file storage configuration';
