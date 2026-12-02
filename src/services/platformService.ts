import { apiClient } from '@/lib/api-client';

export interface MaintenanceState { enabled: boolean; message: string | null }
export interface PlatformStatus { maintenance: MaintenanceState; planEnforcement: boolean }

export interface PlatformSettings {
  maintenance_mode: { enabled: boolean; message: string; updated_at: string | null };
  debug_mode: { enabled: boolean; updated_at: string | null };
  email_notifications: { enabled: boolean; updated_at: string | null };
  auto_approve_users: { enabled: boolean; updated_at: string | null };
}
export type PlatformSettingsPatch = {
  maintenance_mode?: { enabled: boolean; message?: string };
  debug_mode?: { enabled: boolean };
  email_notifications?: { enabled: boolean };
  auto_approve_users?: { enabled: boolean };
};

export type ServiceState = 'up' | 'degraded' | 'down';
export interface ServiceHealth {
  key: string; name: string; port: number; status: ServiceState; latencyMs: number; httpStatus: number | null; detail: string | null;
}
export interface SystemHealth {
  status: 'healthy' | 'degraded' | 'down';
  checkedAt: string;
  summary: { total: number; up: number; degraded: number; down: number };
  uptimeSeconds: number;
  services: ServiceHealth[];
}

export interface PlatformTenantRow {
  id: string; name: string; domain: string; active: boolean; plan: string; createdAt: string;
  userCount: number; ticketCount: number; openTickets: number; lastActivity: string | null;
}
export interface PlatformAlert {
  source: 'security_event' | 'security_incident' | 'quota';
  title: string; severity: string; detail: string; tenant_name: string | null; at: string;
}
export interface PlatformOverview {
  totals: {
    tenants: number; activeTenants: number; users: number; tickets: number; openTickets: number;
    tenantsThisMonth: number; usersThisMonth: number; ticketsThisMonth: number; ticketsLastMonth: number;
  };
  growth: Array<{ month: string; tenants: number; users: number }>;
  planDistribution: Array<{ plan: string; count: number }>;
  monthlyActivity: Array<{ month: string; created: number; resolved: number }>;
  recentAlerts: PlatformAlert[];
  tenants: PlatformTenantRow[];
  generatedAt: string;
}

export interface TenantReportRow {
  id: string; name: string; domain: string; active: boolean; plan: string; createdAt: string;
  users: number; ticketsTotal: number; tickets30d: number; ticketsOpen: number; resolved30d: number;
  avgResolutionHours: number | null; slaBreaches: number; activityEventsMonth: number;
  maxUsers: number | null; maxTicketsPerMonth: number | null; lastActivity: string | null;
}
export interface TenantReportDetail {
  tenant: TenantReportRow;
  byStatus: Array<{ status: string; count: number }>;
  byPriority: Array<{ priority: string; count: number }>;
  monthly: Array<{ month: string; created: number; resolved: number }>;
  membersByRole: Array<{ role: string; count: number }>;
}

export interface MigrationStatus {
  applied: number; pending: number; pendingKnown: boolean; latest: string | null;
  items: Array<{ filename: string; applied_at: string }>; pendingItems: string[]; command: string;
}

export interface SetupItem { key: string; label: string; configured: boolean; count?: number; detail: string; path: string }
export interface SetupStatus { items: SetupItem[]; configured: number; total: number }

export interface TenantSubscriptionRow {
  id: string; tenant_id: string; plan: string; status: string; billing_cycle: string; price_per_month: number | string;
  max_users: number; max_tickets: number | null; features: string[] | null;
  current_period_start: string | null; current_period_end: string | null; auto_renew: boolean;
  tenants: { name: string; domain: string };
}

/** Platform administration (tenant-service + gateway). apiClient already unwraps the {success, data} envelope. */
export const platformService = {
  getStatus: () => apiClient.get<PlatformStatus>('/api/platform/status'),
  getSettings: () => apiClient.get<PlatformSettings>('/api/tenant/platform-settings'),
  updateSettings: (patch: PlatformSettingsPatch) => apiClient.put<PlatformSettings>('/api/tenant/platform-settings', patch),
  getSystemHealth: () => apiClient.get<SystemHealth>('/api/system/health'),
  getOverview: () => apiClient.get<PlatformOverview>('/api/tenant/admin/overview'),
  getTenantReports: () => apiClient.get<{ generatedAt: string; tenants: TenantReportRow[] }>('/api/tenant/admin/reports/tenants'),
  getTenantReport: (id: string) => apiClient.get<TenantReportDetail>(`/api/tenant/admin/reports/tenants/${id}`),
  setTenantActive: (id: string, active: boolean) => apiClient.put(`/api/tenant/admin/tenants/${id}/status`, { active }),
  getMigrations: () => apiClient.get<MigrationStatus>('/api/tenant/system/migrations'),
  getSetupStatus: () => apiClient.get<SetupStatus>('/api/tenant/setup-status'),
  getSubscriptions: () => apiClient.get<TenantSubscriptionRow[]>('/api/tenant/subscriptions'),
  /** Platform administrators: move a tenant to a plan (PUT /tenant/subscription, tenant chosen by x-tenant-id). */
  changeTenantPlan: (tenantId: string, planId: string, billingCycle: 'monthly' | 'yearly') =>
    apiClient.request('/api/tenant/subscription', {
      method: 'PUT',
      headers: { 'x-tenant-id': tenantId },
      body: JSON.stringify({ plan_id: planId, billing_cycle: billingCycle }),
    }),
  /** Tenant admins: upgrade their own organization (POST /tenant/upgrade-plan). */
  upgradeOwnPlan: (newPlan: string) => apiClient.post('/api/tenant/upgrade-plan', { newPlan }),
  getUsage: () => apiClient.get<Array<{ metric_type: string; metric_value: number; period_start: string; period_end: string }>>('/api/tenant/usage'),
};
