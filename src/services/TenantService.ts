// Tenant Service - Replace Supabase calls
import { apiClient } from '@/lib/api-client';

export interface Tenant {
  id?: string;
  name: string;
  domain?: string;
  settings?: any;
  status?: 'active' | 'inactive' | 'suspended';
  created_at?: string;
  updated_at?: string;
  subscription?: TenantSubscription;
}

export interface TenantSubscription {
  id?: string;
  tenant_id: string;
  plan_id: string;
  plan_name: string;
  plan_type: string;
  status: string;
  billing_cycle: string;
  price_per_month: number;
  currency: string;
  is_trial: boolean;
  trial_ends_at?: string;
  current_period_start?: string;
  current_period_end?: string;
  next_billing_date?: string;
  auto_renew: boolean;
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  description: string;
  price_monthly: number;
  price_yearly: number;
  currency: string;
  max_users: number;
  max_storage_gb: number;
  max_api_calls_per_month: number;
  max_tickets_per_month?: number;
  included_features: string[];
  addon_features: string[];
  is_active: boolean;
  is_trial_available: boolean;
  trial_duration_days: number;
}

export interface TenantUsage {
  id?: string;
  tenant_id: string;
  metric_type: string;
  metric_value: number;
  metric_unit: string;
  recorded_at?: string;
  period_start: string;
  period_end: string;
  source?: string;
  details?: any;
}

export interface TenantFeature {
  id?: string;
  tenant_id: string;
  feature_name: string;
  feature_category: string;
  is_enabled: boolean;
  limit_value?: number;
  usage_count: number;
  limit_type?: string;
  feature_description?: string;
  configuration?: any;
}

// Roles accepted by tenant-service: it normalises the legacy aliases admin -> tenant_admin and
// customer -> viewer. global_admin can never be assigned through the API.
export type TenantRole = 'tenant_admin' | 'agent' | 'viewer';
export type TenantMemberRole = TenantRole | 'global_admin';

export interface TenantMembership {
  id?: string;
  tenant_id: string;
  user_id: string;
  role: TenantMemberRole;
  status?: 'active' | 'pending' | 'inactive';
  joined_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface TenantMemberWithUser {
  id: string; // User ID
  tenant_id?: string; // not returned by /tenant/members (scoped by request tenant); kept optional for callers that filter on it
  name: string;
  email: string;
  role: TenantMemberRole;
  is_active: boolean;
  last_login?: string;
  joined_at: string;
}

export interface TenantSettings {
  id?: string;
  tenant_id: string;
  settings: any;
  // Legacy top-level fields some callers fall back to when `settings` JSON lacks them
  name?: string;
  domain?: string;
  supportEmail?: string;
  primaryColor?: string;
  ticketCategories?: string[];
  created_at?: string;
  updated_at?: string;
}

export interface TenantAuditLog {
  id?: string;
  tenant_id: string;
  user_id: string;
  action: string;
  entity_type: string;
  entity_id?: string;
  details: any;
  ip_address?: string;
  user_agent?: string;
  created_at: string;
  first_name?: string;
  last_name?: string;
  // joined from users by the tenant service
  name?: string;
  email?: string;
}

export interface TenantAuditLogPage {
  logs: TenantAuditLog[];
  /** Number of entries matching the filters (all pages), for pagination. */
  total: number;
}

export interface TenantSecurityPolicy {
  two_factor_required: boolean;
  ip_whitelist: string[];
  /** Sign users out after this many minutes without activity (refresh-token lifetime). */
  session_timeout_minutes: number;
  /** Hard cap on a session in hours regardless of activity; 0 = no cap. */
  max_session_age_hours?: number;
  password_policy: {
    min_length: number;
    require_uppercase: boolean;
    require_lowercase: boolean;
    require_numbers: boolean;
    require_symbols: boolean;
    /** Reject the last N passwords; 0 = off. */
    history_count?: number;
  };
  audit_log_retention_days: number;
  /** The address the request came from, so an admin can add it to the allowlist. */
  current_ip?: string | null;
  /** true when nothing has been saved for the tenant yet (the values are the server defaults). */
  is_default?: boolean;
  updated_at?: string | null;
}

export interface UsageAnalytics {
  tenant_id: string;
  period_start: string;
  period_end: string;
  total_users: number;
  active_users: number;
  api_calls: number;
  storage_used_gb: number;
  tickets_created: number;
  tickets_resolved: number;
  average_response_time?: number;
}

// apiClient.request() unwraps the backend envelope {success, data}. Only an envelope with `data: null`
// is handed back as is, so tolerate both shapes here.
const payload = <T = any>(response: any): T =>
  (response && typeof response === 'object' && !Array.isArray(response) && 'success' in response && 'data' in response
    ? response.data
    : response) as T;

// Global admins can act on another tenant by sending its id in x-tenant-id (the services reject this for
// everybody else). Only set the header when a specific tenant is requested.
const tenantHeaders = (tenantId?: string): Record<string, string> => (tenantId ? { 'x-tenant-id': tenantId } : {});

class TenantService {
  /**
   * Get all tenants (global admin only): GET /tenant/all
   */
  async getTenants(): Promise<Tenant[]> {
    try {
      const response = await apiClient.request('/api/tenant/all');
      return payload<Tenant[]>(response) || [];
    } catch (error) {
      console.error('Error fetching tenants:', error);
      throw new Error('Failed to fetch tenants');
    }
  }

  /**
   * Get a tenant (with its settings) by ID: GET /tenant/:id/settings
   */
  async getTenant(id: string): Promise<Tenant | null> {
    try {
      const response = await apiClient.request(`/api/tenant/${id}/settings`);
      return payload<Tenant>(response) || null;
    } catch (error) {
      console.error('Error fetching tenant:', error);
      throw new Error('Failed to fetch tenant');
    }
  }

  /**
   * Update a tenant: PUT /tenant updates the tenant selected by the x-tenant-id header
   * (the caller's own tenant, or any tenant for a global admin).
   */
  async updateTenant(id: string, updates: Partial<Tenant>): Promise<Tenant> {
    try {
      const response = await apiClient.request('/api/tenant', {
        method: 'PUT',
        headers: tenantHeaders(id),
        body: JSON.stringify(updates)
      });
      return payload<Tenant>(response);
    } catch (error) {
      console.error('Error updating tenant:', error);
      throw new Error('Failed to update tenant');
    }
  }

  /**
   * Get the members of the current tenant: GET /tenant/members -> {members, pagination}
   */
  async getTenantMemberships(tenantId?: string): Promise<TenantMemberWithUser[]> {
    try {
      const response = await apiClient.request('/api/tenant/members', { headers: tenantHeaders(tenantId) });
      const data = payload<any>(response);
      return Array.isArray(data) ? data : (data?.members ?? []);
    } catch (error) {
      console.error('Error fetching tenant memberships:', error);
      throw new Error('Failed to fetch tenant memberships');
    }
  }

  /**
   * Invite a user (by e-mail) into the current tenant: POST /tenant/invite.
   * An existing account is added straight away, an unknown address receives an invitation.
   */
  async inviteUserToTenant(email: string, role: TenantRole = 'agent', tenantId?: string): Promise<any> {
    try {
      const response = await apiClient.request('/api/tenant/invite', {
        method: 'POST',
        headers: tenantHeaders(tenantId),
        body: JSON.stringify({ email, role })
      });
      return payload(response);
    } catch (error) {
      console.error('Error inviting user to tenant:', error);
      throw new Error(error instanceof Error ? error.message : 'Failed to invite user to tenant');
    }
  }

  /**
   * Change the role of a member: PUT /tenant/members/:userId/role
   */
  async updateUserRole(tenantId: string, userId: string, role: string): Promise<TenantMembership> {
    try {
      const response = await apiClient.request(`/api/tenant/members/${userId}/role`, {
        method: 'PUT',
        headers: tenantHeaders(tenantId),
        body: JSON.stringify({ role })
      });
      return payload<TenantMembership>(response);
    } catch (error) {
      console.error('Error updating user role:', error);
      throw new Error('Failed to update user role');
    }
  }

  /**
   * Remove a member from the tenant: DELETE /tenant/members/:userId
   */
  async removeUserFromTenant(tenantId: string, userId: string): Promise<void> {
    try {
      await apiClient.request(`/api/tenant/members/${userId}`, {
        method: 'DELETE',
        headers: tenantHeaders(tenantId)
      });
    } catch (error) {
      console.error('Error removing user from tenant:', error);
      throw new Error('Failed to remove user from tenant');
    }
  }

  /**
   * Get tenant settings: GET /tenant/:id/settings
   */
  async getTenantSettings(tenantId: string): Promise<TenantSettings | null> {
    try {
      const response = await apiClient.request(`/api/tenant/${tenantId}/settings`);
      return payload<TenantSettings>(response) || null;
    } catch (error) {
      console.error('Error fetching tenant settings:', error);
      throw new Error('Failed to fetch tenant settings');
    }
  }

  /**
   * Update tenant settings: PUT /tenant {settings}
   */
  async updateTenantSettings(tenantId: string, settings: any): Promise<TenantSettings> {
    try {
      const response = await apiClient.request('/api/tenant', {
        method: 'PUT',
        headers: tenantHeaders(tenantId),
        body: JSON.stringify({ settings })
      });
      return payload<TenantSettings>(response);
    } catch (error) {
      console.error('Error updating tenant settings:', error);
      throw new Error('Failed to update tenant settings');
    }
  }

  /**
   * Get dashboard statistics for the tenant: GET /tenant/stats
   */
  async getDashboardStats(tenantId?: string): Promise<any> {
    try {
      const response = await apiClient.request('/api/tenant/stats', { headers: tenantHeaders(tenantId) });
      return payload(response) || {};
    } catch (error) {
      console.error('Error fetching dashboard stats:', error);
      throw new Error('Failed to fetch dashboard stats');
    }
  }

  // ====================================
  // SUBSCRIPTION / USAGE / FEATURES / API KEYS
  // ====================================

  /**
   * Get subscription plans: GET /plans
   */
  async getSubscriptionPlans(): Promise<SubscriptionPlan[]> {
    try {
      const response = await apiClient.request('/api/plans');
      return payload<SubscriptionPlan[]>(response) || [];
    } catch (error) {
      console.error('Error fetching subscription plans:', error);
      throw new Error('Failed to fetch subscription plans');
    }
  }

  /**
   * Get tenant subscription: GET /tenant/subscription
   */
  async getTenantSubscription(tenantId?: string): Promise<TenantSubscription | null> {
    try {
      const response = await apiClient.request('/api/tenant/subscription', { headers: tenantHeaders(tenantId) });
      return payload<TenantSubscription>(response) || null;
    } catch (error) {
      console.error('Error fetching tenant subscription:', error);
      return null;
    }
  }

  /**
   * Update tenant subscription: PUT /tenant/subscription
   */
  async updateTenantSubscription(
    planId: string,
    billingCycle: string = 'monthly',
    tenantId?: string
  ): Promise<TenantSubscription> {
    try {
      const response = await apiClient.request('/api/tenant/subscription', {
        method: 'PUT',
        headers: tenantHeaders(tenantId),
        body: JSON.stringify({
          plan_id: planId,
          billing_cycle: billingCycle,
          auto_renew: true
        })
      });
      return payload<TenantSubscription>(response);
    } catch (error) {
      console.error('Error updating tenant subscription:', error);
      throw new Error('Failed to update tenant subscription');
    }
  }

  /**
   * Get tenant usage: GET /tenant/usage
   */
  async getTenantUsage(tenantId?: string, metricType?: string): Promise<TenantUsage[]> {
    try {
      const params = metricType ? `?metric_type=${encodeURIComponent(metricType)}` : '';
      const response = await apiClient.request(`/api/tenant/usage${params}`, { headers: tenantHeaders(tenantId) });
      return payload<TenantUsage[]>(response) || [];
    } catch (error) {
      console.error('Error fetching tenant usage:', error);
      return [];
    }
  }

  /**
   * Record tenant usage: POST /tenant/usage
   */
  async recordTenantUsage(
    metricType: string,
    metricValue: number,
    metricUnit: string = 'count',
    source: string = 'api',
    tenantId?: string
  ): Promise<TenantUsage> {
    try {
      const response = await apiClient.request('/api/tenant/usage', {
        method: 'POST',
        headers: tenantHeaders(tenantId),
        body: JSON.stringify({
          metric_type: metricType,
          metric_value: metricValue,
          metric_unit: metricUnit,
          source
        })
      });
      return payload<TenantUsage>(response);
    } catch (error) {
      console.error('Error recording tenant usage:', error);
      throw new Error('Failed to record tenant usage');
    }
  }

  /**
   * Get tenant features: GET /tenant/features
   */
  async getTenantFeatures(tenantId?: string): Promise<TenantFeature[]> {
    try {
      const response = await apiClient.request('/api/tenant/features', { headers: tenantHeaders(tenantId) });
      return payload<TenantFeature[]>(response) || [];
    } catch (error) {
      console.error('Error fetching tenant features:', error);
      return [];
    }
  }

  /**
   * Update tenant feature: PUT /tenant/features/:featureName
   */
  async updateTenantFeature(
    featureName: string,
    isEnabled: boolean,
    limitValue?: number,
    configuration?: any,
    tenantId?: string
  ): Promise<TenantFeature> {
    try {
      const response = await apiClient.request(`/api/tenant/features/${featureName}`, {
        method: 'PUT',
        headers: tenantHeaders(tenantId),
        body: JSON.stringify({
          is_enabled: isEnabled,
          limit_value: limitValue,
          configuration
        })
      });
      return payload<TenantFeature>(response);
    } catch (error) {
      console.error('Error updating tenant feature:', error);
      throw new Error('Failed to update tenant feature');
    }
  }

  /**
   * One page of members with server side search / role / status / sort: GET /tenant/members
   * `counts` holds the tenant's members per role (not affected by the filters).
   */
  async queryTenantMembers(
    query: { q?: string; role?: string; status?: string; sort?: string; dir?: 'asc' | 'desc'; page?: number; limit?: number },
    tenantId?: string,
  ): Promise<{ members: TenantMemberWithUser[]; total: number; counts: Record<string, number> }> {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => { if (value !== undefined && value !== '') params.append(key, String(value)); });
    const response = await apiClient.request(`/api/tenant/members?${params.toString()}`, { headers: tenantHeaders(tenantId) });
    const data = payload<any>(response);
    const members: TenantMemberWithUser[] = Array.isArray(data) ? data : (data?.members ?? []);
    return { members, total: data?.pagination?.total ?? members.length, counts: data?.counts ?? {} };
  }

  /** The actions, entity types and people that appear in this tenant's audit log (for the filter menus). */
  async getAuditLogFacets(tenantId?: string): Promise<{
    actions: Array<{ value: string; count: number }>;
    entityTypes: Array<{ value: string; count: number }>;
    actors: Array<{ id: string; name: string; count: number }>;
  }> {
    const response = await apiClient.request('/api/tenant/audit-logs/facets', { headers: tenantHeaders(tenantId) });
    const data = payload<any>(response);
    return { actions: data?.actions ?? [], entityTypes: data?.entityTypes ?? [], actors: data?.actors ?? [] };
  }

  /** Audit log page with server side search, filters, date range and order: GET /tenant/audit-logs */
  async queryAuditLogs(
    query: { q?: string; action?: string; entity_type?: string; user_id?: string; start_date?: string; end_date?: string; dir?: 'asc' | 'desc'; limit: number; offset: number },
    tenantId?: string,
  ): Promise<TenantAuditLogPage> {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => { if (value !== undefined && value !== '') params.append(key, String(value)); });
    const response = await apiClient.request(`/api/tenant/audit-logs?${params.toString()}`, { headers: tenantHeaders(tenantId) });
    const data = payload<any>(response);
    const logs: TenantAuditLog[] = Array.isArray(data?.logs) ? data.logs : [];
    return { logs, total: typeof data?.total === 'number' ? data.total : logs.length };
  }

  /**
   * Get tenant audit logs: GET /tenant/audit-logs  ->  { logs, total }
   * Errors are thrown (the caller decides how to show them); they are no longer turned into an empty list.
   */
  async getTenantAuditLogs(
    tenantId?: string,
    action?: string,
    userId?: string,
    entityType?: string,
    limit: number = 50,
    offset: number = 0
  ): Promise<TenantAuditLogPage> {
    const params = new URLSearchParams();
    if (action) params.append('action', action);
    if (userId) params.append('user_id', userId);
    if (entityType) params.append('entity_type', entityType);
    params.append('limit', limit.toString());
    params.append('offset', offset.toString());

    const response = await apiClient.request(`/api/tenant/audit-logs?${params.toString()}`, { headers: tenantHeaders(tenantId) });
    const data = payload<any>(response);
    // Older servers returned a bare array
    if (Array.isArray(data)) return { logs: data, total: data.length };
    const logs: TenantAuditLog[] = Array.isArray(data?.logs) ? data.logs : [];
    return { logs, total: typeof data?.total === 'number' ? data.total : logs.length };
  }

  /**
   * Get usage analytics for a tenant: GET /tenant/analytics
   */
  async getUsageAnalytics(
    tenantId?: string,
    startDate?: string,
    endDate?: string,
    granularity: 'day' | 'week' | 'month' = 'month'
  ): Promise<UsageAnalytics[]> {
    try {
      const params = new URLSearchParams();
      if (startDate) params.append('start_date', startDate);
      if (endDate) params.append('end_date', endDate);
      params.append('granularity', granularity);

      const response = await apiClient.request(`/api/tenant/analytics?${params.toString()}`, { headers: tenantHeaders(tenantId) });
      return payload<UsageAnalytics[]>(response) || [];
    } catch (error) {
      console.error('Error fetching usage analytics:', error);
      return [];
    }
  }

  /**
   * Get real-time tenant metrics: GET /tenant/metrics/realtime
   */
  async getRealtimeMetrics(tenantId?: string): Promise<any> {
    try {
      const response = await apiClient.request('/api/tenant/metrics/realtime', { headers: tenantHeaders(tenantId) });
      return payload(response) || {};
    } catch (error) {
      console.error('Error fetching realtime metrics:', error);
      return {};
    }
  }

  /**
   * Get the stored tenant security policy: GET /tenant/security (tenant admins only).
   * Throws on failure so the form never silently falls back to defaults and overwrites the stored policy.
   */
  async getSecuritySettings(tenantId?: string): Promise<TenantSecurityPolicy> {
    const response = await apiClient.request('/api/tenant/security', { headers: tenantHeaders(tenantId) });
    return payload<TenantSecurityPolicy>(response);
  }

  /**
   * Update tenant security settings: PUT /tenant/security
   */
  async updateSecuritySettings(
    securitySettings: {
      two_factor_required?: boolean;
      ip_whitelist?: string[];
      session_timeout_minutes?: number;
      max_session_age_hours?: number;
      password_policy?: any;
      audit_log_retention_days?: number;
    },
    tenantId?: string
  ): Promise<void> {
    try {
      await apiClient.request('/api/tenant/security', {
        method: 'PUT',
        headers: tenantHeaders(tenantId),
        body: JSON.stringify(securitySettings)
      });
    } catch (error) {
      console.error('Error updating security settings:', error);
      // The server explains refusals that matter (e.g. an allowlist that would lock the admin out): pass them on.
      throw error instanceof Error && error.message ? error : new Error('Failed to update security settings');
    }
  }
}

export const tenantService = new TenantService();
export default tenantService;
