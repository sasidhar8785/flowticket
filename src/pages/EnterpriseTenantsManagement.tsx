import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { getErrorMessage } from '@/lib/form-errors';
import { LIMITS, focusFirstInvalidSoon } from '@/lib/validation';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Progress } from '@/components/ui/progress';
import { Building2, Plus, Eye, Shield, RefreshCw, LineChart, Activity, FileBarChart } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import EnterpriseAnalytics from '@/components/enterprise/EnterpriseAnalytics';
import EnterpriseSecurity from '@/components/enterprise/EnterpriseSecurity';
import EnterpriseAuditLogs from '@/components/enterprise/EnterpriseAuditLogs';
import TenantReports from '@/components/enterprise/TenantReports';
import TenantBillingPanel from '@/components/enterprise/TenantBillingPanel';
import TenantApiKeysPanel from '@/components/enterprise/TenantApiKeysPanel';
import { ListToolbar, FilterSelect, ListPagination, ListEmptyState, type FilterChip } from '@/components/list';
import { useUrlListState } from '@/hooks/useUrlListState';
import type { ListStateOptions } from '@/lib/list-state';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';

// The tenant cards are searched, filtered and paged here (the whole list is loaded once)
const TENANT_LIST_OPTIONS: ListStateOptions = {
  prefix: 'tn',
  filters: { plan: {}, status: { allowed: ['trial', 'active', 'inactive'] } },
  sorts: ['created', 'name'],
  defaultSort: 'created',
  defaultDir: 'desc',
  defaultSize: 12,
  sizes: [12, 24, 48],
};
const TENANT_STATUSES = [
  { value: 'trial', label: 'On trial' },
  { value: 'active', label: 'Active plan' },
  { value: 'inactive', label: 'No active plan' },
];

interface Tenant {
  id: string;
  plan?: string | null;
  name: string;
  domain: string;
  created_at: string;
  subscription?: {
    plan_id: string;
    plan_name: string;
    status: string;
    is_trial: boolean;
    trial_ends_at?: string;
  };
  user_count?: number;
}

interface SubscriptionPlan {
  id: string;
  name: string;
  description: string;
  max_users: number;
  max_storage_gb: number;
  max_api_calls_per_month: number;
  included_features: string[];
  contact_sales?: boolean;
}

interface TenantUsage {
  metric_type: string;
  metric_value: number;
  period_start: string;
  period_end: string;
}

interface TenantFeature {
  feature_name: string;
  feature_category: string;
  is_enabled: boolean;
  limit_value?: number;
  usage_count: number;
}

const EMPTY_TENANT = { name: '', domain: '', plan: '' };
const DOMAIN_PATTERN = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

const USAGE_METRICS: { key: string; label: string; unit: string }[] = [
  { key: 'users', label: 'Users', unit: 'users' },
  { key: 'storage_gb', label: 'Storage', unit: 'GB' },
  { key: 'api_calls', label: 'API calls', unit: 'calls per month' },
  { key: 'tickets', label: 'Tickets', unit: 'tickets' },
];

const EnterpriseTenantsManagement = () => {
  const { user } = useAuth();
  const userRole = user?.role;
  const { confirm, confirmDialog } = useConfirm();

  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [subscriptionPlans, setSubscriptionPlans] = useState<SubscriptionPlan[]>([]);
  const [selectedTenant, setSelectedTenant] = useState<Tenant | null>(null);
  const [tenantUsage, setTenantUsage] = useState<TenantUsage[]>([]);
  const [tenantFeatures, setTenantFeatures] = useState<TenantFeature[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showDetailsDialog, setShowDetailsDialog] = useState(false);
  const [newTenant, setNewTenant] = useState(EMPTY_TENANT);
  const [formErrors, setFormErrors] = useState<{ name?: string; domain?: string; plan?: string }>({});
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // Set once the tenant row exists, so a retry after a failed plan assignment does not create a second tenant
  const createdTenantId = React.useRef<string | null>(null);
  const createFormRef = React.useRef<HTMLFormElement>(null);
  const [updatingSubscription, setUpdatingSubscription] = useState<string | null>(null);
  const [formDirty, setFormDirty] = useState(false);

  // "New tenant" in the sidebar Create menu links here with ?new=1: open the create dialog once, then drop the flag.
  const [searchParams, setSearchParams] = useSearchParams();
  const tenantList = useUrlListState(TENANT_LIST_OPTIONS);
  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setShowCreateDialog(true);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({
    when: formDirty && showCreateDialog,
  });

  const loadTenants = useCallback(async () => {
    const tenantsData = await apiClient.getTenants();
    const list: Tenant[] = Array.isArray(tenantsData) ? tenantsData : [];
    let planFailures = 0;
    const withSubscriptions = await Promise.all(
      list.map(async (tenant) => {
        try {
          const response = await apiClient.request('/api/tenant/subscription', {
            headers: { 'X-Tenant-ID': tenant.id },
          });
          return { ...tenant, subscription: response?.data || response };
        } catch (error) {
          // A tenant created without a subscription row simply has none yet: it falls back to tenants.plan.
          if (!(error instanceof Error && /no subscription/i.test(error.message))) {
            console.error(`Error loading plan for tenant ${tenant.id}:`, error);
            planFailures += 1;
          }
          return tenant;
        }
      })
    );
    setTenants(withSubscriptions);
    if (planFailures > 0) {
      toast.error(
        "Couldn't load some plans",
        `The plan of ${planFailures} ${planFailures === 1 ? 'tenant' : 'tenants'} could not be loaded and shows as "No plan".`
      );
    }
  }, []);

  const loadSubscriptionPlans = useCallback(async () => {
    try {
      // The tenant-service answers {success, data: [...]}; request() unwraps that to the bare array.
      // Also accept {data: [...]} / {plans: [...]} in case the envelope is passed through untouched.
      const response = await apiClient.request('/api/plans');
      const plans = Array.isArray(response) ? response : (response?.data ?? response?.plans);
      if (!Array.isArray(plans)) {
        throw new Error('Unexpected response from /api/plans');
      }
      setSubscriptionPlans(plans);
    } catch (error) {
      console.error('Error loading plans:', error);
      toast.error("Couldn't load subscription plans", getErrorMessage(error, 'Try again.'));
    }
  }, []);

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      await Promise.all([loadTenants(), loadSubscriptionPlans()]);
    } catch (error) {
      console.error('Error loading tenants:', error);
      setLoadError(getErrorMessage(error, "Couldn't load tenants."));
    } finally {
      setLoading(false);
    }
  }, [loadTenants, loadSubscriptionPlans]);

  useEffect(() => {
    if (userRole === 'global_admin') {
      loadInitialData();
    }
  }, [userRole, loadInitialData]);

  const loadTenantDetails = async (tenant: Tenant) => {
    setSelectedTenant(tenant);
    setShowDetailsDialog(true);
    setDetailsLoading(true);
    setTenantUsage([]);
    setTenantFeatures([]);
    try {
      const headers = { 'X-Tenant-ID': tenant.id };
      const [usage, features] = await Promise.all([
        apiClient.request('/api/tenant/usage', { headers }),
        apiClient.request('/api/tenant/features', { headers }),
      ]);
      setTenantUsage(usage?.data ?? (Array.isArray(usage) ? usage : []));
      setTenantFeatures(features?.data ?? (Array.isArray(features) ? features : []));
    } catch (error) {
      console.error('Error loading tenant details:', error);
      toast.error("Couldn't load tenant details", 'Close this dialog and try again.');
    } finally {
      setDetailsLoading(false);
    }
  };

  const validateNewTenant = () => {
    const errors: typeof formErrors = {};
    if (!newTenant.name.trim()) errors.name = 'Enter a tenant name.';
    if (!newTenant.domain.trim()) errors.domain = 'Enter a domain.';
    else if (!DOMAIN_PATTERN.test(newTenant.domain.trim())) errors.domain = 'Enter a domain like acme.com.';
    if (!newTenant.plan) errors.plan = 'Choose a plan.';
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const createTenant = async () => {
    setCreateError(null);
    if (!validateNewTenant()) { focusFirstInvalidSoon(createFormRef.current); return; }
    setCreating(true);
    try {
      const domain = newTenant.domain.trim();
      if (!createdTenantId.current) {
        const tenant = await apiClient.createTenant({
          name: newTenant.name.trim(),
          domain,
          subdomain: domain.split('.')[0],
          support_email: `support@${domain}`,
        });
        createdTenantId.current = tenant.id;
      }

      await apiClient.request('/api/tenant/subscription', {
        method: 'PUT',
        headers: { 'X-Tenant-ID': createdTenantId.current },
        body: JSON.stringify({ plan_id: newTenant.plan, billing_cycle: 'monthly', auto_renew: true }),
      });

      toast.success('Tenant created', `${newTenant.name.trim()} is ready.`);
      createdTenantId.current = null;
      setFormDirty(false);
      setShowCreateDialog(false);
      setNewTenant(EMPTY_TENANT);
      await loadTenants();
    } catch (error) {
      setCreateError(getErrorMessage(error, 'We could not create the tenant. What you entered is still here. Try again.')
        + (createdTenantId.current ? ' The tenant itself was created; pressing Create tenant again only retries assigning the plan.' : ''));
    } finally {
      setCreating(false);
    }
  };

  const updateSubscription = async (tenant: Tenant, planId: string) => {
    const plan = subscriptionPlans.find((p) => p.id === planId);
    const ok = await confirm({
      title: `Change ${tenant.name} to ${plan?.name || 'this plan'}?`,
      description: 'Usage limits for this tenant change immediately.',
      confirmLabel: 'Change plan',
    });
    if (!ok) return;

    setUpdatingSubscription(tenant.id);
    try {
      await apiClient.request('/api/tenant/subscription', {
        method: 'PUT',
        headers: { 'X-Tenant-ID': tenant.id },
        body: JSON.stringify({ plan_id: planId, billing_cycle: 'monthly', auto_renew: true }),
      });
      const response = await apiClient.request('/api/tenant/subscription', { headers: { 'X-Tenant-ID': tenant.id } });
      const subscription = response?.data || response;
      setTenants((prev) => prev.map((t) => (t.id === tenant.id ? { ...t, subscription } : t)));
      toast.success('Plan changed', `${tenant.name} is now on ${plan?.name || 'the new plan'}.`);
    } catch (error) {
      toast.error("Couldn't change the plan", getErrorMessage(error, 'Try again.'));
    } finally {
      setUpdatingSubscription(null);
    }
  };

  const closeCreateDialog = () => {
    setShowCreateDialog(false);
    setFormDirty(false);
    setFormErrors({});
    setCreateError(null);
    createdTenantId.current = null;
    setNewTenant(EMPTY_TENANT);
  };

  const requestCloseCreate = async () => {
    if (formDirty) {
      const discard = await confirm({
        title: 'Discard this tenant?',
        description: 'The details you entered will be lost.',
        confirmLabel: 'Discard',
        cancelLabel: 'Keep editing',
        destructive: true,
      });
      if (!discard) return;
    }
    closeCreateDialog();
  };

  if (userRole !== 'global_admin') {
    return (
      <div className="py-12 text-center">
        <h1 className="text-2xl font-semibold">Access denied</h1>
        <p className="text-muted-foreground">Only global administrators can manage tenants.</p>
      </div>
    );
  }

  const tenantPicker = (
    <Card>
      <CardContent className="flex flex-col gap-2 pt-6 sm:flex-row sm:items-center sm:gap-4">
        <Label htmlFor="tenant-picker" className="shrink-0">Tenant</Label>
        <Select
          value={selectedTenant?.id || ''}
          onValueChange={(value) => {
            const tenant = tenants.find((t) => t.id === value);
            if (tenant) setSelectedTenant(tenant);
          }}
        >
          <SelectTrigger id="tenant-picker" className="min-h-[44px] w-full sm:max-w-md">
            <SelectValue placeholder="Choose a tenant" />
          </SelectTrigger>
          <SelectContent>
            {tenants.map((tenant) => (
              <SelectItem key={tenant.id} value={tenant.id}>
                {tenant.name} ({tenant.domain})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardContent>
    </Card>
  );

  const planLabel = (tenant: Tenant) =>
    subscriptionPlans.find((p) => p.id === (tenant.subscription?.plan_id || tenant.plan))?.name || tenant.subscription?.plan_name || (tenant.plan ? tenant.plan.charAt(0).toUpperCase() + tenant.plan.slice(1) : 'Free');

  const tenantStatusOf = (tenant: Tenant) => (tenant.subscription?.is_trial ? 'trial' : tenant.subscription?.status === 'active' ? 'active' : 'inactive');
  const tq = tenantList.state.q.trim().toLowerCase();
  const filteredTenants = tenants
    .filter((t) => (!tq || `${t.name} ${t.domain}`.toLowerCase().includes(tq))
      && (!tenantList.state.filters.plan || planLabel(t) === tenantList.state.filters.plan)
      && (!tenantList.state.filters.status || tenantStatusOf(t) === tenantList.state.filters.status))
    .sort((a, b) => {
      const sign = tenantList.state.dir === 'asc' ? 1 : -1;
      return (tenantList.state.sort === 'name' ? a.name.localeCompare(b.name) : (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0)) * sign;
    });
  const pagedTenants = filteredTenants.slice((tenantList.state.page - 1) * tenantList.state.size, tenantList.state.page * tenantList.state.size);
  const tenantPlanOptions = [...new Set(tenants.map(planLabel))].sort().map((value) => ({ value, label: value }));
  const tenantChips: FilterChip[] = [];
  if (tenantList.state.q) tenantChips.push({ key: 'q', label: `Search: “${tenantList.state.q}”`, onRemove: () => tenantList.setQuery('') });
  if (tenantList.state.filters.plan) tenantChips.push({ key: 'plan', label: `Plan: ${tenantList.state.filters.plan}`, onRemove: () => tenantList.setFilter('plan', '') });
  if (tenantList.state.filters.status) tenantChips.push({ key: 'status', label: TENANT_STATUSES.find((o) => o.value === tenantList.state.filters.status)?.label ?? '', onRemove: () => tenantList.setFilter('status', '') });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Tenants</h1>
        <p className="text-muted-foreground">Create tenants, assign plans and review usage, security and audit activity.</p>
      </div>

      <Tabs defaultValue="tenants" className="space-y-6">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="tenants" className="min-h-[44px] gap-2">
            <Building2 className="h-4 w-4" aria-hidden="true" />
            Tenants
          </TabsTrigger>
          <TabsTrigger value="analytics" className="min-h-[44px] gap-2">
            <LineChart className="h-4 w-4" aria-hidden="true" />
            Usage
          </TabsTrigger>
          <TabsTrigger value="security" className="min-h-[44px] gap-2">
            <Shield className="h-4 w-4" aria-hidden="true" />
            Security
          </TabsTrigger>
          <TabsTrigger value="audit" className="min-h-[44px] gap-2">
            <Activity className="h-4 w-4" aria-hidden="true" />
            Audit logs
          </TabsTrigger>
          <TabsTrigger value="reports" className="min-h-[44px] gap-2">
            <FileBarChart className="h-4 w-4" aria-hidden="true" />
            Reports
          </TabsTrigger>
        </TabsList>

        <TabsContent value="tenants" className="space-y-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xl font-semibold">All tenants</h2>
            <div className="flex gap-2">
              <Button variant="outline" className="min-h-[44px]" onClick={loadInitialData} disabled={loading}>
                <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                Refresh
              </Button>
              <Button className="min-h-[44px]" onClick={() => setShowCreateDialog(true)}>
                <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                Create tenant
              </Button>
            </div>
          </div>

          {loading ? (
            <div role="status" className="py-8 text-center text-sm text-muted-foreground">Loading tenants…</div>
          ) : loadError ? (
            <Card>
              <CardContent className="space-y-3 py-8 text-center">
                <p className="text-sm text-destructive">{loadError}</p>
                <Button variant="outline" className="min-h-[44px]" onClick={loadInitialData}>Try again</Button>
              </CardContent>
            </Card>
          ) : tenants.length === 0 ? (
            <Card>
              <CardContent className="space-y-3 py-12 text-center">
                <Building2 className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm text-muted-foreground">No tenants yet. Create the first one to get started.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
            <ListToolbar
              query={tenantList.state.q}
              onQueryChange={tenantList.setQuery}
              searchLabel="Search tenants"
              searchPlaceholder="Search by name or domain"
              chips={tenantChips}
              onClearAll={tenantList.clearFilters}
              actions={
                <Select value={`${tenantList.state.sort}:${tenantList.state.dir}`} onValueChange={(v) => { const [f, d] = v.split(':'); tenantList.setSort(f, d as 'asc' | 'desc'); }}>
                  <SelectTrigger className="h-11 w-full sm:w-[12rem]" aria-label="Sort tenants"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="created:desc">Newest first</SelectItem>
                    <SelectItem value="created:asc">Oldest first</SelectItem>
                    <SelectItem value="name:asc">Name A to Z</SelectItem>
                    <SelectItem value="name:desc">Name Z to A</SelectItem>
                  </SelectContent>
                </Select>
              }
            >
              <FilterSelect label="Plan" anyLabel="All plans" value={tenantList.state.filters.plan} onChange={(v) => tenantList.setFilter('plan', v)} options={tenantPlanOptions} />
              <FilterSelect label="Plan status" anyLabel="Any plan status" value={tenantList.state.filters.status} onChange={(v) => tenantList.setFilter('status', v)} options={TENANT_STATUSES} />
            </ListToolbar>
            {filteredTenants.length === 0 && (
              <ListEmptyState filtered onClear={tenantList.clearFilters} title="No tenants" noun="tenants" />
            )}
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
              {pagedTenants.map((tenant) => (
                <Card key={tenant.id}>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="truncate text-lg">{tenant.name}</CardTitle>
                      <div className="flex shrink-0 gap-2">
                        {tenant.subscription?.is_trial && <Badge variant="secondary">Trial</Badge>}
                        <Badge variant={tenant.subscription?.status === 'active' ? 'default' : 'secondary'}>
                          {planLabel(tenant)}
                        </Badge>
                      </div>
                    </div>
                    <CardDescription>{tenant.domain}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <dl className="space-y-2 text-sm">
                      {tenant.subscription?.status && (
                        <div className="flex justify-between">
                          <dt className="text-muted-foreground">Plan status</dt>
                          <dd className="capitalize">{tenant.subscription.status}</dd>
                        </div>
                      )}
                      {tenant.subscription?.trial_ends_at && (
                        <div className="flex justify-between">
                          <dt className="text-muted-foreground">Trial ends</dt>
                          <dd>{new Date(tenant.subscription.trial_ends_at).toLocaleDateString()}</dd>
                        </div>
                      )}
                      <div className="flex justify-between">
                        <dt className="text-muted-foreground">Created</dt>
                        <dd>{new Date(tenant.created_at).toLocaleDateString()}</dd>
                      </div>
                    </dl>

                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" className="min-h-[44px] flex-1" onClick={() => loadTenantDetails(tenant)}>
                        <Eye className="mr-2 h-4 w-4" aria-hidden="true" />
                        Details
                      </Button>
                      {subscriptionPlans.length > 0 && (
                        <Select
                          key={`plan-${tenant.id}-${tenant.subscription?.plan_id || tenant.plan}`}
                          value={tenant.subscription?.plan_id || tenant.plan || 'free'}
                          onValueChange={(value) => updateSubscription(tenant, value)}
                          disabled={updatingSubscription === tenant.id}
                        >
                          <SelectTrigger aria-label={`Plan for ${tenant.name}`} className="min-h-[44px] w-full sm:w-36">
                            {updatingSubscription === tenant.id ? (
                              <span className="text-sm">Updating…</span>
                            ) : (
                              <SelectValue placeholder="Choose plan" />
                            )}
                          </SelectTrigger>
                          <SelectContent>
                            {subscriptionPlans.map((plan) => (
                              <SelectItem key={plan.id} value={plan.id}>{plan.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  </CardContent>
 </Card>
              ))}
            </div>
            <ListPagination page={tenantList.state.page} size={tenantList.state.size} total={filteredTenants.length} sizes={[12, 24, 48]} onPageChange={tenantList.setPage} onSizeChange={tenantList.setSize} noun="tenants" />
            </div>
          )}
        </TabsContent>

        <TabsContent value="analytics" className="space-y-6">
          {tenantPicker}
          <EnterpriseAnalytics tenantId={selectedTenant?.id} />
        </TabsContent>

        <TabsContent value="security" className="space-y-6">
          {tenantPicker}
          <EnterpriseSecurity key={selectedTenant?.id} tenantId={selectedTenant?.id} />
        </TabsContent>

        <TabsContent value="audit" className="space-y-6">
          {tenantPicker}
          {selectedTenant ? (
            <EnterpriseAuditLogs tenantId={selectedTenant.id} urlPrefix="audit" />
          ) : (
            <Card>
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                Choose a tenant above to see its audit logs.
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="reports" className="space-y-6">
          <TenantReports />
        </TabsContent>
      </Tabs>

      <Dialog open={showCreateDialog} onOpenChange={(open) => { if (open) setShowCreateDialog(true); else requestCloseCreate(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create tenant</DialogTitle>
            <DialogDescription>Set up a new tenant and choose its plan.</DialogDescription>
          </DialogHeader>
          <form
            ref={createFormRef}
            className="space-y-4"
            noValidate
            onSubmit={(e) => { e.preventDefault(); createTenant(); }}
          >
            <div className="space-y-2">
              <Label htmlFor="tenant-name">Name<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></Label>
              <Input
                id="tenant-name"
                className="min-h-[44px]"
                maxLength={LIMITS.short}
                autoComplete="off"
                aria-required="true"
                value={newTenant.name}
                aria-invalid={!!formErrors.name}
                aria-describedby={formErrors.name ? 'tenant-name-error' : undefined}
                onChange={(e) => { setFormDirty(true); setNewTenant({ ...newTenant, name: e.target.value }); }}
                placeholder="Acme Corporation"
              />
              {formErrors.name && <p id="tenant-name-error" className="text-sm text-destructive">{formErrors.name}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="tenant-domain">Domain<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></Label>
              <Input
                id="tenant-domain"
                className="min-h-[44px]"
                maxLength={253}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                inputMode="url"
                aria-required="true"
                value={newTenant.domain}
                aria-invalid={!!formErrors.domain}
                aria-describedby={formErrors.domain ? 'tenant-domain-error' : undefined}
                onChange={(e) => { setFormDirty(true); setNewTenant({ ...newTenant, domain: e.target.value }); }}
                placeholder="acme.com"
              />
              {formErrors.domain && <p id="tenant-domain-error" className="text-sm text-destructive">{formErrors.domain}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="tenant-plan">Plan<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></Label>
              <Select value={newTenant.plan} onValueChange={(value) => { setFormDirty(true); setNewTenant({ ...newTenant, plan: value }); }}>
                <SelectTrigger id="tenant-plan" className="min-h-[44px]" aria-required="true" aria-invalid={!!formErrors.plan} aria-describedby={formErrors.plan ? 'tenant-plan-error' : undefined}>
                  <SelectValue placeholder="Choose a plan" />
                </SelectTrigger>
                <SelectContent>
                  {subscriptionPlans.length > 0 ? subscriptionPlans.map((plan) => (
                    <SelectItem key={plan.id} value={plan.id}>{plan.name}</SelectItem>
                  )) : (
                    <SelectItem value="no-plans" disabled>No plans available</SelectItem>
                  )}
                </SelectContent>
              </Select>
              {formErrors.plan && <p id="tenant-plan-error" className="text-sm text-destructive">{formErrors.plan}</p>}
            </div>
            <FormAlert message={createError} />
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={requestCloseCreate} disabled={creating}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px]" disabled={creating}>
                {creating ? 'Creating…' : 'Create tenant'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={showDetailsDialog} onOpenChange={setShowDetailsDialog}>
        <DialogContent className="max-h-[80vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{selectedTenant?.name}</DialogTitle>
            <DialogDescription>Plan, usage against plan limits, features and API keys.</DialogDescription>
          </DialogHeader>

          {selectedTenant && (
            <Tabs defaultValue="overview" className="space-y-4">
              <TabsList className="h-auto flex-wrap">
                <TabsTrigger value="overview" className="min-h-[44px]">Overview</TabsTrigger>
                <TabsTrigger value="usage" className="min-h-[44px]">Usage</TabsTrigger>
                <TabsTrigger value="features" className="min-h-[44px]">Features</TabsTrigger>
                <TabsTrigger value="api-keys" className="min-h-[44px]">API keys</TabsTrigger>
                <TabsTrigger value="billing" className="min-h-[44px]">Billing</TabsTrigger>
              </TabsList>

              <TabsContent value="overview">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm font-medium">Plan</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{planLabel(selectedTenant)}</div>
                    <p className="text-xs text-muted-foreground">
                      {selectedTenant.subscription?.is_trial ? 'Trial' : 'Standard'}
                    </p>
                    <div className="mt-2">
                      <Badge variant={selectedTenant.subscription?.status === 'active' ? 'default' : 'secondary'}>
                        {selectedTenant.subscription?.status || 'No plan'}
                      </Badge>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="usage">
                {detailsLoading ? (
                  <div role="status" className="py-8 text-center text-sm text-muted-foreground">Loading usage…</div>
                ) : (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {USAGE_METRICS.map(({ key, label, unit }) => {
                      const currentPlan = subscriptionPlans.find((p) => p.id === (selectedTenant.subscription?.plan_id || selectedTenant.plan));
                      const usageValue = tenantUsage.find((u) => u.metric_type === key)?.metric_value || 0;
                      const limit =
                        key === 'users' ? currentPlan?.max_users
                        : key === 'storage_gb' ? currentPlan?.max_storage_gb
                        : key === 'api_calls' ? currentPlan?.max_api_calls_per_month
                        : undefined;
                      const hasLimit = typeof limit === 'number' && limit > 0;
                      const percentage = hasLimit ? Math.min((usageValue / limit) * 100, 100) : 0;

                      return (
                        <Card key={key}>
                          <CardHeader className="pb-2">
                            <CardTitle className="text-sm font-medium">{label}</CardTitle>
                          </CardHeader>
                          <CardContent>
                            <div className="text-2xl font-semibold">
                              {usageValue.toLocaleString()}
                              <span className="ml-1 text-sm font-normal text-muted-foreground">
                                {hasLimit ? `of ${limit.toLocaleString()} ${unit}` : limit === -1 ? `${unit}, unlimited` : unit}
                              </span>
                            </div>
                            {hasLimit && (
                              <div className="mt-2">
                                <Progress value={percentage} className="h-2" aria-label={`${label} used`} />
                                <p className="mt-1 text-xs text-muted-foreground">{percentage.toFixed(0)}% of plan limit</p>
                              </div>
                            )}
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </TabsContent>

              <TabsContent value="features">
                {detailsLoading ? (
                  <div role="status" className="py-8 text-center text-sm text-muted-foreground">Loading features…</div>
                ) : tenantFeatures.length === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">No feature flags are set for this tenant.</p>
                ) : (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {tenantFeatures.map((feature) => (
                      <Card key={feature.feature_name}>
                        <CardHeader className="pb-2">
                          <div className="flex items-center justify-between gap-2">
                            <CardTitle className="text-sm font-medium capitalize">{feature.feature_name.replace(/_/g, ' ')}</CardTitle>
                            <Badge variant={feature.is_enabled ? 'default' : 'secondary'}>
                              {feature.is_enabled ? 'Enabled' : 'Disabled'}
                            </Badge>
                          </div>
                        </CardHeader>
                        <CardContent className="space-y-1">
                          <div className="flex items-center gap-2">
                            <Badge variant="outline" className="text-xs">{feature.feature_category}</Badge>
                            {feature.limit_value ? <span className="text-xs text-muted-foreground">Limit {feature.limit_value}</span> : null}
                          </div>
                          {feature.usage_count > 0 && (
                            <p className="text-xs text-muted-foreground">Used {feature.usage_count} times</p>
                          )}
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}
              </TabsContent>

              <TabsContent value="api-keys">
                <TenantApiKeysPanel tenantId={selectedTenant.id} />
              </TabsContent>

              <TabsContent value="billing">
                <TenantBillingPanel tenantId={selectedTenant.id} planName={planLabel(selectedTenant)} customPricing={subscriptionPlans.find((p) => p.id === (selectedTenant.subscription?.plan_id || selectedTenant.plan))?.contact_sales} subscription={selectedTenant.subscription} />
              </TabsContent>
            </Tabs>
          )}
        </DialogContent>
      </Dialog>

      {confirmDialog}
      <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
    </div>
  );
};

export default EnterpriseTenantsManagement;
