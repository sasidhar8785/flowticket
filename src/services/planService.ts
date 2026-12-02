import { apiClient } from '@/lib/api-client';

export interface UsageMeter {
  current: number;
  limit: number;
  unlimited: boolean;
  remaining: number | null;
  percentage: number;
  period?: string;
  unit?: string;
}

export interface UsageLimits {
  plan: string;
  plan_enforcement?: boolean;
  usage: { users: UsageMeter; tickets: UsageMeter; storage: UsageMeter; api_calls: UsageMeter };
  reset_date: string;
}

export interface PlanInfo {
  id: string;
  name: string;
  description: string | null;
  price_monthly: string | null;
  price_yearly: string | null;
  max_users: number | null;
  max_storage_gb: number | null;
  max_api_calls_per_month: number | null;
  max_tickets_per_month: number | null;
  included_features: string[];
  currency?: string | null;
  is_popular?: boolean;
  /** Enterprise: no list price, "contact sales". */
  contact_sales?: boolean;
  display_order?: number;
}

export interface SubscriptionInfo {
  planId: string;
  planName: string;
  planEnforcement?: boolean;
  features: string[];
  subscription?: {
    subscription_status?: string;
    billing_cycle?: string;
    start_date?: string;
    end_date?: string;
    price?: string;
  } | null;
}

export interface Invoice {
  id: string;
  invoice_number: string;
  total_amount: string;
  currency: string;
  status: string;
  billing_period_start?: string | null;
  billing_period_end?: string | null;
  due_date?: string | null;
  plan_name?: string | null;
}

/** apiClient already unwraps the {success, data} envelope; tolerate both shapes. */
const unwrap = <T>(payload: unknown): T => {
  const p = payload as { data?: unknown } | null;
  return (p && !Array.isArray(p) && typeof p === 'object' && 'data' in p ? p.data : payload) as T;
};

/** Plan, usage against the plan's limits and invoices of the current organization (tenant-service). */
export const planService = {
  async getUsageLimits(): Promise<UsageLimits> {
    return apiClient.get<UsageLimits>('/api/tenant/usage-limits');
  },
  /** Public catalog (no sign-in needed): the plans table behind /pricing and the sign-up plan picker. */
  async getPublicPlans(): Promise<PlanInfo[]> {
    return unwrap<PlanInfo[]>(await apiClient.get('/api/plans'));
  },
  async getPlans(): Promise<PlanInfo[]> {
    return apiClient.get<PlanInfo[]>('/api/tenant/subscription-plans');
  },
  async getSubscriptionInfo(): Promise<SubscriptionInfo> {
    return apiClient.get<SubscriptionInfo>('/api/tenant/subscription-info');
  },
  async getInvoices(): Promise<Invoice[]> {
    return apiClient.get<Invoice[]>('/api/tenant/billing');
  },
};
