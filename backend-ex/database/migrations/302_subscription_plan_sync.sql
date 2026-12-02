-- Subscriptions seeded before the plan catalog (migration 301) carry the old plan names and placeholder prices.
-- Bring the display name in line with subscription_plans and replace the placeholder list prices of the three seeded plans.
UPDATE tenant_subscriptions ts
   SET plan_name = sp.name, updated_at = NOW()
  FROM subscription_plans sp
 WHERE sp.id = ts.plan_id AND ts.plan_name IS DISTINCT FROM sp.name;

UPDATE tenant_subscriptions ts
   SET price_per_month = sp.price_monthly, updated_at = NOW()
  FROM subscription_plans sp
 WHERE sp.id = ts.plan_id AND ts.billing_cycle = 'monthly'
   AND ts.price_per_month IN (29.99, 79.99, 199.99);
