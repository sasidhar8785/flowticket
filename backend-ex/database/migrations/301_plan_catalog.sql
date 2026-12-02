-- Plan catalog shown on /pricing, in Admin > Subscriptions and in the sign-up plan picker.
-- Prices (USD / month): Free 0, Starter 79, Professional 249, Enterprise = contact sales. Annual billing is 20% cheaper.
-- Limits match backend-ex/shared/feature-gating.js (PLANS). Self-hosted installs run with FLOWTICKET_PLAN_ENFORCEMENT off,
-- so these limits are informational there.

ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS contact_sales BOOLEAN NOT NULL DEFAULT false;

INSERT INTO subscription_plans
    (id, name, description, price_monthly, price_yearly, currency, max_users, max_storage_gb, max_api_calls_per_month,
     max_tickets_per_month, included_features, is_active, display_order, is_popular, contact_sales)
VALUES
    ('free', 'Free', 'Perfect for trying out FlowTicket', 0, 0, 'USD', 2, 0.25, 500, 25,
     '["ticket_management","basic_reporting","email_support"]'::jsonb, true, 1, false, false),
    ('starter', 'Starter', 'Perfect for small teams getting started', 79, 758.40, 'USD', 10, 10, 10000, 500,
     '["ticket_management","basic_reporting","email_support","knowledge_base"]'::jsonb, true, 2, true, false)
ON CONFLICT (id) DO NOTHING;

-- The base schema seeded generic "professional" / "enterprise" rows; align them with the catalog.
UPDATE subscription_plans SET
    name = 'Professional', description = 'Best value for scaling teams',
    price_monthly = 249, price_yearly = 2390.40, currency = 'USD',
    max_users = 50, max_storage_gb = 100, max_api_calls_per_month = 50000, max_tickets_per_month = 5000,
    included_features = '["ticket_management","basic_reporting","email_support","advanced_reporting","priority_support","api_access","custom_fields","workflow_automation","knowledge_base","sla_management","bulk_operations"]'::jsonb,
    display_order = 3, is_popular = false, contact_sales = false, updated_at = NOW()
WHERE id = 'professional' AND price_monthly = 79.99;

UPDATE subscription_plans SET
    name = 'Enterprise', description = 'SaaS, BYOC or on-premise: you choose',
    price_monthly = 0, price_yearly = 0, display_order = 4, contact_sales = true, updated_at = NOW()
WHERE id = 'enterprise' AND price_monthly = 199.99;

-- "Basic" was a generic placeholder that is not part of the catalog; keep the row for history but stop offering it.
UPDATE subscription_plans SET is_active = false, display_order = 90, updated_at = NOW()
WHERE id = 'basic' AND NOT EXISTS (SELECT 1 FROM tenant_subscriptions ts WHERE ts.plan_id = 'basic');
