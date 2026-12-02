-- Fix tenant_overview view - patch for 005_enterprise_tenant_management
-- Migration: 005_enterprise_tenant_management_patch
-- Created: 2025-08-20

-- Check current structure of tenant_subscriptions table
-- (psql meta-command removed) \d tenant_subscriptions;

-- Add missing columns if they don't exist
ALTER TABLE tenant_subscriptions 
ADD COLUMN IF NOT EXISTS next_billing_date TIMESTAMP;

-- Update next_billing_date for existing records
UPDATE tenant_subscriptions 
SET next_billing_date = current_period_end 
WHERE next_billing_date IS NULL;

-- Create corrected tenant overview view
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

SELECT 'Tenant Overview View Fixed Successfully' as status;
