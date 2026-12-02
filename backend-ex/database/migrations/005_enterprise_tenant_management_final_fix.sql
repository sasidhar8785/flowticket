-- Add missing columns to tenant_subscriptions and fix view
-- Migration: 005_enterprise_tenant_management_final_fix
-- Created: 2025-08-20

-- Add missing columns to tenant_subscriptions
ALTER TABLE tenant_subscriptions 
ADD COLUMN IF NOT EXISTS plan_type VARCHAR(50) DEFAULT 'standard',
ADD COLUMN IF NOT EXISTS currency VARCHAR(3) DEFAULT 'USD',
ADD COLUMN IF NOT EXISTS is_trial BOOLEAN DEFAULT false,
ADD COLUMN IF NOT EXISTS trial_days_remaining INTEGER,
ADD COLUMN IF NOT EXISTS payment_method_id VARCHAR(255),
ADD COLUMN IF NOT EXISTS last_payment_date TIMESTAMP,
ADD COLUMN IF NOT EXISTS last_payment_amount DECIMAL(10,2),
ADD COLUMN IF NOT EXISTS created_by UUID;

-- Add foreign key constraint for created_by (if users table exists)
-- ALTER TABLE tenant_subscriptions ADD CONSTRAINT fk_tenant_subscriptions_created_by 
-- FOREIGN KEY (created_by) REFERENCES users(id);

-- Create index for next_billing_date that was missing
CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_billing_date ON tenant_subscriptions(next_billing_date);

-- Update existing records to set trial status based on trial_ends_at
UPDATE tenant_subscriptions 
SET is_trial = CASE 
    WHEN trial_ends_at IS NOT NULL AND trial_ends_at > CURRENT_TIMESTAMP THEN true 
    ELSE false 
END
WHERE is_trial IS NULL;

-- Calculate trial days remaining
UPDATE tenant_subscriptions 
SET trial_days_remaining = CASE 
    WHEN is_trial AND trial_ends_at > CURRENT_TIMESTAMP 
    THEN EXTRACT(days FROM (trial_ends_at - CURRENT_TIMESTAMP))::INTEGER
    ELSE 0
END;

-- Now create the corrected tenant overview view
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

-- Test the view
SELECT COUNT(*) as tenant_count FROM tenant_overview;

SELECT 'Enterprise Tenant Management Migration Completed Successfully' as status;
