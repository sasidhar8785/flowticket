-- Consolidated into the canonical migration set from: microservices/api-security/schema.sql
-- (the original file is kept next to its service for reference; this copy is what `npm run migrate` applies)

-- API Security Database Schema
-- Tables for secure external API access and OAuth 2.0

-- API Keys table
CREATE TABLE IF NOT EXISTS api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    key_hash VARCHAR(64) NOT NULL UNIQUE, -- SHA-256 hash of the API key
    scopes JSONB NOT NULL DEFAULT '[]', -- Array of permission scopes
    expires_at TIMESTAMP WITH TIME ZONE,
    ip_whitelist JSONB DEFAULT '[]', -- Array of allowed IP addresses
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMP WITH TIME ZONE,
    usage_count INTEGER DEFAULT 0,
    is_active BOOLEAN DEFAULT true,
    revoked_at TIMESTAMP WITH TIME ZONE,
    tenant_id UUID REFERENCES tenants(id)
);

-- OAuth Applications table
CREATE TABLE IF NOT EXISTS oauth_applications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id VARCHAR(255) NOT NULL UNIQUE,
    client_secret VARCHAR(255) NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    redirect_uris JSONB NOT NULL DEFAULT '[]', -- Array of allowed redirect URIs
    scopes JSONB NOT NULL DEFAULT '[]', -- Array of available scopes
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN DEFAULT true,
    tenant_id UUID REFERENCES tenants(id)
);

-- OAuth Authorization Codes table (temporary storage)
CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(255) NOT NULL UNIQUE,
    client_id VARCHAR(255) NOT NULL REFERENCES oauth_applications(client_id),
    redirect_uri TEXT NOT NULL,
    scope TEXT,
    user_id UUID, -- References users table if user consent is required
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    used_at TIMESTAMP WITH TIME ZONE
);

-- OAuth Refresh Tokens table
CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token VARCHAR(255) NOT NULL UNIQUE,
    client_id VARCHAR(255) NOT NULL REFERENCES oauth_applications(client_id),
    scope TEXT,
    user_id UUID, -- References users table
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMP WITH TIME ZONE
);

-- Webhooks table
CREATE TABLE IF NOT EXISTS webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    url TEXT NOT NULL,
    events JSONB NOT NULL DEFAULT '[]', -- Array of event types to listen to
    secret VARCHAR(255) NOT NULL, -- For signature verification
    headers JSONB DEFAULT '{}', -- Custom headers to send
    active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_triggered_at TIMESTAMP WITH TIME ZONE,
    success_count INTEGER DEFAULT 0,
    failure_count INTEGER DEFAULT 0,
    auth_type VARCHAR(50), -- 'api_key' or 'oauth'
    auth_client_id VARCHAR(255), -- Reference to API key or OAuth client
    tenant_id UUID REFERENCES tenants(id)
);

-- Webhook Delivery Log table
CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    webhook_id UUID NOT NULL REFERENCES webhooks(id),
    event_type VARCHAR(100) NOT NULL,
    payload JSONB NOT NULL,
    response_status INTEGER,
    response_body TEXT,
    response_time_ms INTEGER,
    delivered_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    success BOOLEAN,
    retry_count INTEGER DEFAULT 0,
    next_retry_at TIMESTAMP WITH TIME ZONE
);

-- Security Audit Log table
CREATE TABLE IF NOT EXISTS security_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type VARCHAR(100) NOT NULL, -- 'failed_auth', 'rate_limit_exceeded', etc.
    details JSONB,
    ip_address INET,
    user_agent TEXT,
    auth_type VARCHAR(50), -- 'api_key', 'oauth', 'session'
    auth_client_id VARCHAR(255),
    tenant_id UUID REFERENCES tenants(id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Third-party Integration Credentials table
CREATE TABLE IF NOT EXISTS integration_credentials (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    integration_name VARCHAR(100) NOT NULL, -- 'slack', 'teams', 'github', etc.
    credential_type VARCHAR(50) NOT NULL, -- 'api_key', 'oauth', 'webhook_secret'
    encrypted_credentials TEXT NOT NULL, -- Encrypted JSON with credentials
    encryption_key_id VARCHAR(255), -- Reference to encryption key
    scopes JSONB DEFAULT '[]', -- OAuth scopes or API permissions
    expires_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN DEFAULT true,
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    created_by UUID REFERENCES users(id)
);

-- Integration Usage Log table
CREATE TABLE IF NOT EXISTS integration_usage_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    integration_name VARCHAR(100) NOT NULL,
    operation_type VARCHAR(100) NOT NULL, -- 'send_message', 'create_issue', etc.
    request_data JSONB,
    response_data JSONB,
    status VARCHAR(50) NOT NULL, -- 'success', 'failure', 'retry'
    execution_time_ms INTEGER,
    error_message TEXT,
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    triggered_by UUID REFERENCES users(id),
    workflow_execution_id UUID, -- Reference to workflow execution if applicable
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- External API Rate Limits table
CREATE TABLE IF NOT EXISTS external_api_rate_limits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    integration_name VARCHAR(100) NOT NULL,
    endpoint_pattern VARCHAR(255) NOT NULL,
    requests_per_minute INTEGER,
    requests_per_hour INTEGER,
    requests_per_day INTEGER,
    current_minute_count INTEGER DEFAULT 0,
    current_hour_count INTEGER DEFAULT 0,
    current_day_count INTEGER DEFAULT 0,
    last_reset_minute TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_reset_hour TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_reset_day TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    tenant_id UUID NOT NULL REFERENCES tenants(id)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);
CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON api_keys(tenant_id);
CREATE INDEX IF NOT EXISTS idx_oauth_apps_client_id ON oauth_applications(client_id);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_code ON oauth_authorization_codes(code);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires ON oauth_authorization_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_token ON oauth_refresh_tokens(token);
CREATE INDEX IF NOT EXISTS idx_webhooks_tenant ON webhooks(tenant_id);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook ON webhook_deliveries(webhook_id);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_event ON webhook_deliveries(event_type);
CREATE INDEX IF NOT EXISTS idx_security_audit_event ON security_audit_log(event_type);
CREATE INDEX IF NOT EXISTS idx_security_audit_tenant ON security_audit_log(tenant_id);
CREATE INDEX IF NOT EXISTS idx_security_audit_created ON security_audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_integration_creds_tenant ON integration_credentials(tenant_id);
CREATE INDEX IF NOT EXISTS idx_integration_creds_name ON integration_credentials(integration_name);
CREATE INDEX IF NOT EXISTS idx_integration_usage_tenant ON integration_usage_log(tenant_id);
CREATE INDEX IF NOT EXISTS idx_integration_usage_name ON integration_usage_log(integration_name);
CREATE INDEX IF NOT EXISTS idx_integration_usage_created ON integration_usage_log(created_at);
CREATE INDEX IF NOT EXISTS idx_rate_limits_integration ON external_api_rate_limits(integration_name);
CREATE INDEX IF NOT EXISTS idx_rate_limits_tenant ON external_api_rate_limits(tenant_id);

-- Cleanup function for expired tokens and codes
CREATE OR REPLACE FUNCTION cleanup_expired_auth_data()
RETURNS void AS $$
BEGIN
    -- Clean up expired authorization codes
    DELETE FROM oauth_authorization_codes 
    WHERE expires_at < CURRENT_TIMESTAMP - INTERVAL '1 hour';
    
    -- Clean up expired refresh tokens
    DELETE FROM oauth_refresh_tokens 
    WHERE expires_at < CURRENT_TIMESTAMP;
    
    -- Clean up old webhook deliveries (keep last 30 days)
    DELETE FROM webhook_deliveries 
    WHERE delivered_at < CURRENT_TIMESTAMP - INTERVAL '30 days';
    
    -- Clean up old security audit logs (keep last 90 days)
    DELETE FROM security_audit_log 
    WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '90 days';
    
    -- Clean up old integration usage logs (keep last 90 days)
    DELETE FROM integration_usage_log 
    WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '90 days';
END;
$$ LANGUAGE plpgsql;

-- Function to check API rate limits
CREATE OR REPLACE FUNCTION check_api_rate_limit(
    p_integration_name VARCHAR(100),
    p_endpoint_pattern VARCHAR(255),
    p_tenant_id UUID
)
RETURNS BOOLEAN AS $$
DECLARE
    rate_limit_record RECORD;
    current_time TIMESTAMP WITH TIME ZONE := CURRENT_TIMESTAMP;
BEGIN
    -- Get or create rate limit record
    SELECT * INTO rate_limit_record 
    FROM external_api_rate_limits 
    WHERE integration_name = p_integration_name 
    AND endpoint_pattern = p_endpoint_pattern 
    AND tenant_id = p_tenant_id;
    
    IF NOT FOUND THEN
        -- No rate limit configured, allow request
        RETURN TRUE;
    END IF;
    
    -- Reset counters if time windows have passed
    IF current_time - rate_limit_record.last_reset_minute > INTERVAL '1 minute' THEN
        UPDATE external_api_rate_limits 
        SET current_minute_count = 0, last_reset_minute = current_time
        WHERE id = rate_limit_record.id;
        rate_limit_record.current_minute_count := 0;
    END IF;
    
    IF current_time - rate_limit_record.last_reset_hour > INTERVAL '1 hour' THEN
        UPDATE external_api_rate_limits 
        SET current_hour_count = 0, last_reset_hour = current_time
        WHERE id = rate_limit_record.id;
        rate_limit_record.current_hour_count := 0;
    END IF;
    
    IF current_time - rate_limit_record.last_reset_day > INTERVAL '1 day' THEN
        UPDATE external_api_rate_limits 
        SET current_day_count = 0, last_reset_day = current_time
        WHERE id = rate_limit_record.id;
        rate_limit_record.current_day_count := 0;
    END IF;
    
    -- Check limits
    IF rate_limit_record.requests_per_minute IS NOT NULL 
       AND rate_limit_record.current_minute_count >= rate_limit_record.requests_per_minute THEN
        RETURN FALSE;
    END IF;
    
    IF rate_limit_record.requests_per_hour IS NOT NULL 
       AND rate_limit_record.current_hour_count >= rate_limit_record.requests_per_hour THEN
        RETURN FALSE;
    END IF;
    
    IF rate_limit_record.requests_per_day IS NOT NULL 
       AND rate_limit_record.current_day_count >= rate_limit_record.requests_per_day THEN
        RETURN FALSE;
    END IF;
    
    -- Increment counters
    UPDATE external_api_rate_limits 
    SET current_minute_count = current_minute_count + 1,
        current_hour_count = current_hour_count + 1,
        current_day_count = current_day_count + 1
    WHERE id = rate_limit_record.id;
    
    RETURN TRUE;
END;
$$ LANGUAGE plpgsql;

-- Create API scopes table if it doesn't exist
CREATE TABLE IF NOT EXISTS api_scopes (
    scope VARCHAR(100) PRIMARY KEY,
    description TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Sample API scopes
INSERT INTO api_scopes (scope, description) VALUES
('tickets:read', 'Read access to tickets'),
('tickets:write', 'Create and update tickets'),
('tickets:delete', 'Delete tickets'),
('users:read', 'Read access to user information'),
('users:write', 'Create and update users'),
('workflows:read', 'Read access to workflows'),
('workflows:write', 'Create and update workflows'),
('workflows:execute', 'Execute workflows'),
('webhooks:read', 'Read webhook configurations'),
('webhooks:write', 'Create and manage webhooks'),
('custom_fields:read', 'Read custom field definitions'),
('custom_fields:write', 'Create and update custom fields'),
('reports:read', 'Access to reports and analytics'),
('admin', 'Full administrative access'),
('integrations:read', 'Read integration configurations'),
('integrations:write', 'Create and manage integrations')
ON CONFLICT (scope) DO NOTHING;
