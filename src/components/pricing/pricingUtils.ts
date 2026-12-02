import { useCallback, useEffect, useState } from 'react';
import { planService, type PlanInfo } from '@/services/planService';

export const REPO_URL = 'https://github.com/sasidhar8785/flowticket';
export const CONTACT_URL = `${REPO_URL}/issues/new`;
/** Where people reach us for support, sales and privacy requests. */
export const SUPPORT_EMAIL: string = import.meta.env.VITE_SUPPORT_EMAIL || 'support@growvityhub.com';
export const SALES_MAILTO = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('FlowTicket support or hosting')}`;

export type Currency = { code: string; symbol: string; name: string; rate: number };

/**
 * Indicative conversion rates (USD to X), fixed at build time. Nothing is fetched from a third party:
 * the switcher is a convenience for reading prices, billing is always in USD.
 */
export const CURRENCIES: Currency[] = [
  { code: 'USD', symbol: '$', name: 'US dollar', rate: 1 },
  { code: 'EUR', symbol: '€', name: 'Euro', rate: 0.92 },
  { code: 'GBP', symbol: '£', name: 'British pound', rate: 0.79 },
  { code: 'INR', symbol: '₹', name: 'Indian rupee', rate: 83 },
  { code: 'JPY', symbol: '¥', name: 'Japanese yen', rate: 150 },
  { code: 'CAD', symbol: 'CA$', name: 'Canadian dollar', rate: 1.36 },
  { code: 'AUD', symbol: 'A$', name: 'Australian dollar', rate: 1.52 },
];

export const CURRENCY_NOTE = 'Indicative conversion. You are billed in USD.';

export type BillingCycle = 'monthly' | 'annual';

/** Price per month in the chosen currency; annual billing uses the plan's yearly price divided by 12. */
export function monthlyPrice(plan: PlanInfo, cycle: BillingCycle, currency: Currency): number {
  const usd = cycle === 'annual' && plan.price_yearly != null ? Number(plan.price_yearly) / 12 : Number(plan.price_monthly ?? 0);
  return usd * currency.rate;
}

export function formatMoney(value: number, currency: Currency): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.code, maximumFractionDigits: 0 }).format(Math.round(value));
  } catch {
    return `${currency.symbol}${Math.round(value).toLocaleString('en-US')}`;
  }
}

export function annualTotal(plan: PlanInfo, currency: Currency): number {
  return Number(plan.price_yearly ?? 0) * currency.rate;
}

export const isFree = (plan: PlanInfo) => !plan.contact_sales && Number(plan.price_monthly ?? 0) === 0;

/** Same labels as backend-ex/shared/feature-gating.js FEATURES. */
export const FEATURE_LABELS: Record<string, { label: string; description: string }> = {
  ticket_management: { label: 'Ticket management', description: 'Create, assign, comment on and track tickets' },
  basic_reporting: { label: 'Basic reporting', description: 'Built-in dashboards and ticket statistics' },
  email_support: { label: 'Email notifications', description: 'Email updates for ticket activity' },
  knowledge_base: { label: 'Knowledge base', description: 'Articles for your team and customers' },
  advanced_reporting: { label: 'Advanced reporting', description: 'Custom reports, schedules and shared report links' },
  priority_support: { label: 'Priority support', description: 'Priority handling of support requests' },
  api_access: { label: 'API access', description: 'REST API and API keys' },
  custom_fields: { label: 'Custom fields', description: 'Your own ticket fields and data sources' },
  workflow_automation: { label: 'Workflow automation', description: 'Rule builder and visual workflow canvas' },
  sla_management: { label: 'SLA management', description: 'Response and resolution targets with breach tracking' },
  bulk_operations: { label: 'Bulk operations', description: 'Update many tickets at once' },
  sso: { label: 'Single sign-on', description: 'Per-organization OpenID Connect SSO' },
  advanced_analytics: { label: 'Advanced analytics', description: 'Deeper analytics and trend views' },
  custom_branding: { label: 'Custom branding', description: 'Logo and look of your workspace' },
  audit_logs: { label: 'Audit logs', description: 'Who did what, and when' },
  audit_log_archival: { label: 'Audit log archival', description: 'Archive old audit entries' },
  audit_log_export: { label: 'Audit log export', description: 'Export audit entries to other systems' },
  cmdb: { label: 'Asset management (CMDB)', description: 'Configuration items and relationships' },
  intelligent_ops_center: { label: 'Intelligent ops center', description: 'Operations health view (experimental)' },
  zero_trust_security: { label: 'Zero-trust security gateway', description: 'Continuous request verification (experimental)' },
  multi_tenant_management: { label: 'Multi-tenant management', description: 'Run several organizations side by side' },
  unlimited_users: { label: 'Unlimited users', description: 'No user cap' },
  advanced_integrations: { label: 'Advanced integrations', description: 'Webhooks and external integrations' },
  data_retention_custom: { label: 'Custom data retention', description: 'Choose how long data is kept' },
  compliance_reports: { label: 'Compliance reports', description: 'Reports to support your own compliance work' },
  dedicated_support: { label: 'Dedicated support', description: 'Named support contact' },
  ai_ticket_routing: { label: 'AI ticket routing', description: 'Route tickets by skills and workload (experimental)' },
  sentiment_analysis: { label: 'Sentiment analysis', description: 'Spot frustrated customers (experimental)' },
  predictive_analytics: { label: 'Predictive analytics', description: 'Forecasts from ticket history (experimental)' },
};

export const FEATURE_GROUPS: { title: string; keys: string[] }[] = [
  { title: 'Core', keys: ['ticket_management', 'basic_reporting', 'email_support', 'knowledge_base'] },
  { title: 'Automation', keys: ['workflow_automation', 'sla_management', 'bulk_operations', 'custom_fields', 'ai_ticket_routing'] },
  { title: 'Analytics and reporting', keys: ['advanced_reporting', 'advanced_analytics', 'predictive_analytics', 'sentiment_analysis'] },
  { title: 'Security and compliance', keys: ['sso', 'audit_logs', 'audit_log_archival', 'audit_log_export', 'zero_trust_security', 'compliance_reports', 'data_retention_custom'] },
  { title: 'Platform', keys: ['api_access', 'advanced_integrations', 'cmdb', 'intelligent_ops_center', 'multi_tenant_management', 'custom_branding', 'priority_support', 'dedicated_support'] },
];

const ALL_FEATURE_KEYS = Object.keys(FEATURE_LABELS);

/** The enterprise row in the database may list "all_features"; expand it. */
export function planFeatureSet(plan: PlanInfo): Set<string> {
  const list = plan.included_features ?? [];
  if (plan.id === 'enterprise' || list.includes('all_features')) return new Set(ALL_FEATURE_KEYS);
  return new Set(list);
}

export const humanizeFeature = (key: string) => FEATURE_LABELS[key]?.label ?? key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export const limitText = (n: number | null | undefined, unit = '') =>
  n === null || n === undefined || n < 0 ? 'Unlimited' : `${new Intl.NumberFormat('en-US').format(n)}${unit}`;

export function planLimits(plan: PlanInfo): { label: string; value: string }[] {
  return [
    { label: 'Users', value: limitText(plan.max_users) },
    { label: 'Tickets per month', value: limitText(plan.max_tickets_per_month) },
    { label: 'Storage', value: plan.max_storage_gb === 0 ? 'Under 1 GB' : limitText(plan.max_storage_gb, ' GB') },
    { label: 'API calls per month', value: limitText(plan.max_api_calls_per_month) },
  ];
}

/** Bullet list for a card: what this plan adds over the previous one. */
export function planHighlights(plan: PlanInfo, previous?: PlanInfo): { intro?: string; items: string[] } {
  const own = planFeatureSet(plan);
  if (plan.id === 'enterprise') return { intro: previous ? `Everything in ${previous.name}, plus` : undefined, items: ['All features', 'SSO, audit log archive and export', 'Docker Compose or Kubernetes deployment'] };
  const before = previous ? planFeatureSet(previous) : new Set<string>();
  const added = ALL_FEATURE_KEYS.filter((k) => own.has(k) && !before.has(k)).map(humanizeFeature);
  return { intro: previous ? `Everything in ${previous.name}, plus` : undefined, items: added };
}

export function sortPlans(plans: PlanInfo[]): PlanInfo[] {
  return [...plans].sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0) || Number(a.price_monthly ?? 0) - Number(b.price_monthly ?? 0));
}

/** Loads the public plan catalog (GET /api/plans). */
export function usePublicPlans() {
  const [plans, setPlans] = useState<PlanInfo[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const load = useCallback(async () => {
    setState('loading');
    try {
      setPlans(sortPlans(await planService.getPublicPlans()));
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return { plans, state, reload: load };
}
