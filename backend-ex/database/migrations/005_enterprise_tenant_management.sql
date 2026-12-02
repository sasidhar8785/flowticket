-- Enterprise Tenant Management System Database Schema
-- Migration: 005_enterprise_tenant_management
-- Created: 2025-08-20
-- Purpose: Add enterprise-grade tenant management features

-- ====================================
-- TENANT SUBSCRIPTION MANAGEMENT
-- ====================================

-- Tenant subscription plans and billing
CREATE TABLE IF NOT EXISTS tenant_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Plan details
    plan_id VARCHAR(50) NOT NULL DEFAULT 'basic',
    plan_name VARCHAR(100) NOT NULL DEFAULT 'Basic Plan',
    plan_type VARCHAR(50) NOT NULL DEFAULT 'standard', -- trial, standard, enterprise, custom
    
    -- Subscription status and billing
    status VARCHAR(20) DEFAULT 'active', -- active, suspended, cancelled, trial, past_due
    billing_cycle VARCHAR(20) DEFAULT 'monthly', -- monthly, yearly, one_time
    price_per_month DECIMAL(10,2) DEFAULT 29.99,
    currency VARCHAR(3) DEFAULT 'USD',
    
    -- Trial management
    is_trial BOOLEAN DEFAULT false,
    trial_ends_at TIMESTAMP,
    trial_days_remaining INTEGER,
    
    -- Billing periods
    current_period_start TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    current_period_end TIMESTAMP DEFAULT (CURRENT_TIMESTAMP + INTERVAL '1 month'),
    next_billing_date TIMESTAMP,
    
    -- Auto-renewal and payment
    auto_renew BOOLEAN DEFAULT true,
    payment_method_id VARCHAR(255), -- Stripe payment method ID
    last_payment_date TIMESTAMP,
    last_payment_amount DECIMAL(10,2),
    
    -- Metadata
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    created_by UUID REFERENCES users(id),
    
    CONSTRAINT unique_tenant_subscription UNIQUE(tenant_id)
);

-- Indexes for subscription queries
CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_tenant_id ON tenant_subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_status ON tenant_subscriptions(status);
CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_billing_date ON tenant_subscriptions(next_billing_date);

-- ====================================
-- TENANT USAGE TRACKING
-- ====================================

-- Track tenant resource usage for billing and limits
CREATE TABLE IF NOT EXISTS tenant_usage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Usage metrics
    metric_type VARCHAR(50) NOT NULL, -- users, storage_gb, api_calls, tickets, notifications
    metric_value BIGINT NOT NULL DEFAULT 0,
    metric_unit VARCHAR(20) DEFAULT 'count', -- count, bytes, gb, mb
    
    -- Time tracking
    recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    period_start TIMESTAMP NOT NULL DEFAULT DATE_TRUNC('month', CURRENT_TIMESTAMP),
    period_end TIMESTAMP NOT NULL DEFAULT (DATE_TRUNC('month', CURRENT_TIMESTAMP) + INTERVAL '1 month'),
    
    -- Additional metadata
    source VARCHAR(50), -- api, ui, system, integration
    details JSONB DEFAULT '{}',
    
    CONSTRAINT unique_tenant_usage_period UNIQUE(tenant_id, metric_type, period_start)
);

-- Indexes for usage queries
CREATE INDEX IF NOT EXISTS idx_tenant_usage_tenant_metric ON tenant_usage(tenant_id, metric_type);
CREATE INDEX IF NOT EXISTS idx_tenant_usage_period ON tenant_usage(period_start, period_end);
CREATE INDEX IF NOT EXISTS idx_tenant_usage_recorded_at ON tenant_usage(recorded_at);

-- ====================================
-- TENANT FEATURE MANAGEMENT
-- ====================================

-- Manage tenant-specific feature permissions and limits
CREATE TABLE IF NOT EXISTS tenant_features (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Feature configuration
    feature_name VARCHAR(100) NOT NULL, -- advanced_analytics, api_access, sso, custom_branding
    feature_category VARCHAR(50) DEFAULT 'core', -- core, premium, enterprise, addon
    is_enabled BOOLEAN DEFAULT false,
    
    -- Usage limits
    limit_value INTEGER, -- null = unlimited
    usage_count INTEGER DEFAULT 0,
    limit_type VARCHAR(20) DEFAULT 'monthly', -- daily, weekly, monthly, total
    
    -- Time tracking
    last_reset_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    next_reset_at TIMESTAMP,
    
    -- Feature metadata
    feature_description TEXT,
    configuration JSONB DEFAULT '{}', -- Feature-specific configuration
    
    -- Timestamps
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    enabled_at TIMESTAMP,
    disabled_at TIMESTAMP,
    
    CONSTRAINT unique_tenant_feature UNIQUE(tenant_id, feature_name)
);

-- Indexes for feature queries
CREATE INDEX IF NOT EXISTS idx_tenant_features_tenant_id ON tenant_features(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_features_enabled ON tenant_features(tenant_id, is_enabled);
CREATE INDEX IF NOT EXISTS idx_tenant_features_category ON tenant_features(feature_category);

-- ====================================
-- TENANT BILLING MANAGEMENT
-- ====================================

-- Track billing history and invoices
CREATE TABLE IF NOT EXISTS tenant_billing (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    subscription_id UUID REFERENCES tenant_subscriptions(id),
    
    -- Invoice details
    invoice_number VARCHAR(50) UNIQUE NOT NULL,
    invoice_type VARCHAR(20) DEFAULT 'subscription', -- subscription, usage, addon, credit
    
    -- Amounts and currency
    subtotal DECIMAL(10,2) NOT NULL DEFAULT 0,
    tax_amount DECIMAL(10,2) DEFAULT 0,
    discount_amount DECIMAL(10,2) DEFAULT 0,
    total_amount DECIMAL(10,2) NOT NULL,
    currency VARCHAR(3) DEFAULT 'USD',
    
    -- Billing period
    billing_period_start TIMESTAMP,
    billing_period_end TIMESTAMP,
    
    -- Payment status
    status VARCHAR(20) DEFAULT 'pending', -- pending, paid, failed, refunded, cancelled
    due_date TIMESTAMP,
    paid_at TIMESTAMP,
    payment_method VARCHAR(50), -- stripe, credit_card, bank_transfer, manual
    
    -- External integration
    stripe_invoice_id VARCHAR(255),
    stripe_payment_intent_id VARCHAR(255),
    
    -- Usage breakdown (for usage-based billing)
    usage_details JSONB DEFAULT '{}',
    line_items JSONB DEFAULT '[]',
    
    -- Timestamps
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for billing queries
CREATE INDEX IF NOT EXISTS idx_tenant_billing_tenant_id ON tenant_billing(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_billing_status ON tenant_billing(status);
CREATE INDEX IF NOT EXISTS idx_tenant_billing_due_date ON tenant_billing(due_date);
CREATE INDEX IF NOT EXISTS idx_tenant_billing_period ON tenant_billing(billing_period_start, billing_period_end);

-- ====================================
-- TENANT API KEY MANAGEMENT
-- ====================================

-- Manage API keys for tenant integrations
CREATE TABLE IF NOT EXISTS tenant_api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Key details
    key_name VARCHAR(100) NOT NULL,
    key_description TEXT,
    api_key VARCHAR(255) UNIQUE NOT NULL,
    api_secret VARCHAR(255), -- For OAuth-style integrations
    
    -- Permissions and scope
    permissions JSONB DEFAULT '["read"]', -- read, write, admin, specific endpoints
    scope VARCHAR(255) DEFAULT 'api', -- api, webhooks, integrations
    rate_limit INTEGER DEFAULT 1000, -- Requests per hour
    
    -- Status and expiration
    is_active BOOLEAN DEFAULT true,
    expires_at TIMESTAMP,
    last_used_at TIMESTAMP,
    usage_count BIGINT DEFAULT 0,
    
    -- Security
    allowed_ips INET[], -- IP whitelist
    webhook_url VARCHAR(500), -- For webhook integrations
    
    -- Metadata
    created_by UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_rotated_at TIMESTAMP
);

-- Indexes for API key queries
CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_tenant_id ON tenant_api_keys(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_active ON tenant_api_keys(is_active);
CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_expires ON tenant_api_keys(expires_at);

-- ====================================
-- TENANT AUDIT LOGS
-- ====================================

-- Comprehensive audit logging for compliance and security
CREATE TABLE IF NOT EXISTS tenant_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Actor information
    user_id UUID REFERENCES users(id),
    user_email VARCHAR(255),
    api_key_id UUID REFERENCES tenant_api_keys(id),
    
    -- Action details
    action VARCHAR(100) NOT NULL, -- create, update, delete, login, logout, api_call
    action_category VARCHAR(50) DEFAULT 'general', -- auth, billing, user_mgmt, data, system
    entity_type VARCHAR(50), -- user, ticket, setting, subscription, etc.
    entity_id UUID,
    
    -- Change tracking
    old_values JSONB,
    new_values JSONB,
    changes_summary TEXT,
    
    -- Request context
    ip_address INET,
    user_agent TEXT,
    request_id VARCHAR(100),
    session_id VARCHAR(100),
    
    -- Risk assessment
    risk_level VARCHAR(20) DEFAULT 'low', -- low, medium, high, critical
    compliance_flags VARCHAR[] DEFAULT '{}', -- gdpr, hipaa, sox, pci
    
    -- Additional metadata
    metadata JSONB DEFAULT '{}',
    
    -- Timestamps
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for audit log queries (optimized for compliance reporting)
CREATE INDEX IF NOT EXISTS idx_tenant_audit_logs_tenant_id ON tenant_audit_logs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_audit_logs_user_id ON tenant_audit_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_tenant_audit_logs_action ON tenant_audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_tenant_audit_logs_created_at ON tenant_audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_tenant_audit_logs_entity ON tenant_audit_logs(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_tenant_audit_logs_risk_level ON tenant_audit_logs(risk_level);

-- ====================================
-- TENANT PLAN DEFINITIONS
-- ====================================

-- Predefined subscription plans
CREATE TABLE IF NOT EXISTS subscription_plans (
    id VARCHAR(50) PRIMARY KEY, -- basic, professional, enterprise, custom
    name VARCHAR(100) NOT NULL,
    description TEXT,
    
    -- Pricing
    price_monthly DECIMAL(10,2) NOT NULL,
    price_yearly DECIMAL(10,2), -- Annual discount pricing
    currency VARCHAR(3) DEFAULT 'USD',
    
    -- Plan limits
    max_users INTEGER DEFAULT 10,
    max_storage_gb INTEGER DEFAULT 5,
    max_api_calls_per_month INTEGER DEFAULT 10000,
    max_tickets_per_month INTEGER,
    
    -- Feature inclusions
    included_features JSONB DEFAULT '[]',
    addon_features JSONB DEFAULT '[]',
    
    -- Plan metadata
    is_active BOOLEAN DEFAULT true,
    is_trial_available BOOLEAN DEFAULT true,
    trial_duration_days INTEGER DEFAULT 14,
    
    -- Display and marketing
    display_order INTEGER DEFAULT 0,
    is_popular BOOLEAN DEFAULT false,
    marketing_description TEXT,
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Insert default subscription plans
INSERT INTO subscription_plans (id, name, description, price_monthly, price_yearly, max_users, max_storage_gb, max_api_calls_per_month, included_features) VALUES
('basic', 'Basic Plan', 'Perfect for small teams getting started', 29.99, 299.99, 10, 5, 10000, '["ticket_management", "basic_reporting", "email_support"]'),
('professional', 'Professional Plan', 'Advanced features for growing businesses', 79.99, 799.99, 50, 25, 50000, '["ticket_management", "advanced_reporting", "priority_support", "api_access", "custom_fields"]'),
('enterprise', 'Enterprise Plan', 'Full-featured solution for large organizations', 199.99, 1999.99, -1, 100, 200000, '["all_features", "sso", "advanced_analytics", "priority_support", "custom_branding", "audit_logs"]')
ON CONFLICT (id) DO NOTHING;

-- ====================================
-- VIEWS FOR COMMON QUERIES
-- ====================================

-- Tenant overview with subscription and usage info
CREATE OR REPLACE VIEW tenant_overview AS
SELECT 
    t.id,
    t.name,
    t.domain,
    t.is_active,
    t.created_at,
    
    -- Subscription info
    ts.plan_name,
    ts.status as subscription_status,
    ts.price_per_month,
    ts.next_billing_date,
    ts.is_trial,
    ts.trial_ends_at,
    
    -- Current usage
    COALESCE(u_users.metric_value, 0) as current_users,
    COALESCE(u_storage.metric_value, 0) as current_storage_gb,
    COALESCE(u_tickets.metric_value, 0) as monthly_tickets,
    
    -- Plan limits
    sp.max_users as plan_max_users,
    sp.max_storage_gb as plan_max_storage_gb,
    sp.max_tickets_per_month as plan_max_tickets
    
FROM tenants t
LEFT JOIN tenant_subscriptions ts ON t.id = ts.tenant_id
LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
LEFT JOIN tenant_usage u_users ON t.id = u_users.tenant_id 
    AND u_users.metric_type = 'users'
    AND u_users.period_start = DATE_TRUNC('month', CURRENT_TIMESTAMP)
LEFT JOIN tenant_usage u_storage ON t.id = u_storage.tenant_id 
    AND u_storage.metric_type = 'storage_gb'
    AND u_storage.period_start = DATE_TRUNC('month', CURRENT_TIMESTAMP)
LEFT JOIN tenant_usage u_tickets ON t.id = u_tickets.tenant_id 
    AND u_tickets.metric_type = 'tickets'
    AND u_tickets.period_start = DATE_TRUNC('month', CURRENT_TIMESTAMP);

-- ====================================
-- TRIGGERS FOR AUTOMATIC UPDATES
-- ====================================

-- Update tenant subscription updated_at timestamp
CREATE OR REPLACE FUNCTION update_tenant_subscription_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_update_tenant_subscription_updated_at
    BEFORE UPDATE ON tenant_subscriptions
    FOR EACH ROW EXECUTE FUNCTION update_tenant_subscription_updated_at();

-- Update tenant features updated_at timestamp
CREATE OR REPLACE FUNCTION update_tenant_features_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    IF NEW.is_enabled != OLD.is_enabled THEN
        IF NEW.is_enabled THEN
            NEW.enabled_at = CURRENT_TIMESTAMP;
        ELSE
            NEW.disabled_at = CURRENT_TIMESTAMP;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_update_tenant_features_updated_at
    BEFORE UPDATE ON tenant_features
    FOR EACH ROW EXECUTE FUNCTION update_tenant_features_updated_at();

-- ====================================
-- FUNCTIONS FOR TENANT MANAGEMENT
-- ====================================

-- Function to initialize default features for a new tenant
CREATE OR REPLACE FUNCTION initialize_tenant_features(tenant_uuid UUID, plan_type VARCHAR DEFAULT 'basic')
RETURNS VOID AS $$
DECLARE
    feature_list JSONB;
    feature_name TEXT;
BEGIN
    -- Get features for the plan
    SELECT included_features INTO feature_list 
    FROM subscription_plans 
    WHERE id = plan_type;
    
    -- Insert default features
    FOR feature_name IN SELECT jsonb_array_elements_text(feature_list)
    LOOP
        INSERT INTO tenant_features (tenant_id, feature_name, is_enabled, feature_category)
        VALUES (tenant_uuid, feature_name, true, 'core')
        ON CONFLICT (tenant_id, feature_name) DO NOTHING;
    END LOOP;
END;
$$ LANGUAGE plpgsql;

-- Function to create default subscription for new tenant
CREATE OR REPLACE FUNCTION initialize_tenant_subscription(tenant_uuid UUID, plan_id VARCHAR DEFAULT 'basic')
RETURNS VOID AS $$
DECLARE
    plan_info subscription_plans%ROWTYPE;
BEGIN
    -- Get plan details
    SELECT * INTO plan_info FROM subscription_plans WHERE id = plan_id;
    
    -- Create subscription
    INSERT INTO tenant_subscriptions (
        tenant_id, 
        plan_id, 
        plan_name, 
        price_per_month,
        is_trial,
        trial_ends_at,
        status
    ) VALUES (
        tenant_uuid,
        plan_info.id,
        plan_info.name,
        plan_info.price_monthly,
        plan_info.is_trial_available,
        CASE WHEN plan_info.is_trial_available 
             THEN CURRENT_TIMESTAMP + INTERVAL '1 day' * plan_info.trial_duration_days
             ELSE NULL 
        END,
        CASE WHEN plan_info.is_trial_available THEN 'trial' ELSE 'active' END
    ) ON CONFLICT (tenant_id) DO NOTHING;
    
    -- Initialize features
    PERFORM initialize_tenant_features(tenant_uuid, plan_id);
END;
$$ LANGUAGE plpgsql;

-- ====================================
-- SECURITY AND PERMISSIONS
-- ====================================

-- Tenant security settings
CREATE TABLE IF NOT EXISTS tenant_security_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    
    -- Security configuration
    settings JSONB NOT NULL DEFAULT '{
        "two_factor_required": false,
        "ip_whitelist": [],
        "session_timeout_minutes": 480,
        "password_policy": {
            "min_length": 8,
            "require_uppercase": true,
            "require_lowercase": true,
            "require_numbers": true,
            "require_symbols": false
        },
        "audit_log_retention_days": 90
    }'::jsonb,
    
    -- Metadata
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_by UUID REFERENCES users(id),
    
    CONSTRAINT unique_tenant_security UNIQUE(tenant_id)
);

-- Row Level Security (if needed for multi-tenant access)
-- ALTER TABLE tenant_subscriptions ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE tenant_usage ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE tenant_features ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE tenant_billing ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE tenant_api_keys ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE tenant_audit_logs ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE tenant_security_settings ENABLE ROW LEVEL SECURITY;

-- ====================================
-- COMMENTS FOR DOCUMENTATION
-- ====================================

COMMENT ON TABLE tenant_subscriptions IS 'Manages tenant subscription plans, billing cycles, and payment information';
COMMENT ON TABLE tenant_usage IS 'Tracks tenant resource usage for billing and limit enforcement';
COMMENT ON TABLE tenant_features IS 'Controls feature access and usage limits per tenant';
COMMENT ON TABLE tenant_billing IS 'Records billing history, invoices, and payment transactions';
COMMENT ON TABLE tenant_api_keys IS 'Manages API keys and external integrations for tenants';
COMMENT ON TABLE tenant_audit_logs IS 'Comprehensive audit trail for compliance and security monitoring';
COMMENT ON TABLE subscription_plans IS 'Defines available subscription plans and their features';
COMMENT ON TABLE tenant_security_settings IS 'Stores security configuration and policies per tenant';

-- Migration completed successfully
SELECT 'Enterprise Tenant Management Schema Created Successfully' as status;
