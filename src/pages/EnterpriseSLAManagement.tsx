import { useConfirm } from '@/components/common/ConfirmDialog';
import React, { useState, useEffect, useCallback } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { SlaBreachList } from '@/components/sla/SlaBreachList';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/common/appToast';
import { CheckCircle, Plus, Edit, Trash2, AlertCircle, FileText, Clock, Loader2 } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { SlaHolidays } from '@/components/sla/SlaHolidays';
import { HelpLink } from '@/components/help/HelpLink';
import { getErrorMessage } from '@/lib/form-errors';

interface SLAPolicy {
  id: string;
  name: string;
  description: string;
  priority: string;
  category: string;
  first_response_time: number;
  response_time: number;
  resolution_time: number;
  business_hours_only: boolean;
  business_hours_start: string;
  business_hours_end: string;
  business_days: string[];
  timezone: string;
  escalation_enabled: boolean;
  escalation_time: number;
  escalation_assignee_id: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

interface SLADashboard {
  performance: {
    totalTickets: number;
    firstResponseRate: number;
    responseTimeRate: number;
    resolutionRate: number;
    avgFirstResponseTime: number;
    avgResponseTime: number;
    avgResolutionTime: number;
    resolutionBreached?: number;
    firstResponseBreached?: number;
    ticketsMissedTarget?: number;
  };
  timeframe_label?: string;
  breaches: Array<{
    breach_type: string;
    severity: string;
    breach_count: number;
  }>;
  policyPerformance: Array<{
    policy_name: string;
    policy_id: string;
    tickets_count: string;
    first_response_met: string;
    resolution_met: string;
  }>;
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;

// The API stores targets in minutes; this form edits hours.
const toMinutes = (hours: number) => Math.round(hours * 60);
const toHours = (minutes: number | null | undefined, fallback: number) =>
  minutes == null ? fallback : Math.round((minutes / 60) * 100) / 100;

const DEFAULT_FORM = {
  name: '',
  description: '',
  priority: 'medium',
  category: 'general',
  first_response_time: 1,
  resolution_time: 24,
  business_hours_only: false,
  business_hours_start: '09:00:00',
  business_hours_end: '17:00:00',
  business_days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
  timezone: 'UTC',
  escalation_enabled: false,
  escalation_time: 2,
  escalation_assignee_id: '',
};

// Tinted semantic colors that stay readable in light and dark mode.
const PRIORITY_STYLES: Record<string, string> = {
  critical: 'border-destructive/30 bg-destructive/10 text-destructive',
  high: 'border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400',
  medium: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  low: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
};

const formatHours = (hours: number) => {
  if (hours < 1) return `${Math.round(hours * 60)} minutes`;
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'}`;
};

const labelize = (value: string) => {
  const text = (value || '').replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const EnterpriseSLAManagement: React.FC = () => {
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const [policies, setPolicies] = useState<SLAPolicy[]>([]);
  const [dashboard, setDashboard] = useState<SLADashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState<SLAPolicy | null>(null);
  const [formDirty, setFormDirty] = useState(false);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [timeframe, setTimeframe] = useState('30d');
  const [formData, setFormData] = useState(DEFAULT_FORM);

  const dialogOpen = showCreateDialog || !!editingPolicy;

  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({
    when: formDirty && dialogOpen,
  });

  const periodLabel = ({ '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days' } as Record<string, string>)[timeframe] ?? 'Last 30 days';
  const activePolicies = policies.filter((p) => p.is_active !== false).length;
  const totalBreaches = (dashboard?.breaches ?? [])
    .filter((b) => b.breach_type !== 'escalation')
    .reduce((sum, b) => sum + Number(b.breach_count || 0), 0);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [policiesRes, dashboardRes] = await Promise.all([
        apiClient.request('/api/sla/policies', { method: 'GET' }),
        apiClient.request(`/api/sla/dashboard?timeframe=${timeframe}`, { method: 'GET' }),
      ]);
      setPolicies(Array.isArray(policiesRes) ? policiesRes : []);
      setDashboard(dashboardRes);
    } catch (error) {
      console.error('Error loading SLA data:', error);
      setLoadError(getErrorMessage(error, "Couldn't load SLA data."));
    } finally {
      setLoading(false);
    }
  }, [timeframe]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const updateForm = (changes: Partial<typeof DEFAULT_FORM>) => {
    setFormDirty(true);
    setFormData((prev) => ({ ...prev, ...changes }));
  };

  const closeDialog = () => {
    setFormDirty(false);
    setShowCreateDialog(false);
    setEditingPolicy(null);
    setFormErrors({});
    setFormData(DEFAULT_FORM);
  };

  const requestClose = async () => {
    if (formDirty) {
      const discard = await confirmAction({
        title: 'Discard your changes?',
        description: 'The policy has unsaved changes that will be lost.',
        confirmLabel: 'Discard',
        cancelLabel: 'Keep editing',
        destructive: true,
      });
      if (!discard) return;
    }
    closeDialog();
  };

  const validate = () => {
    const errors: Record<string, string> = {};
    if (!formData.name.trim()) errors.name = 'Enter a policy name.';
    if (!(formData.first_response_time > 0)) errors.first_response_time = 'Must be greater than 0.';
    if (!(formData.resolution_time > 0)) errors.resolution_time = 'Must be greater than 0.';
    if (formData.resolution_time > 0 && formData.first_response_time > formData.resolution_time) {
      errors.first_response_time = 'First response must not take longer than resolution.';
    }
    if (formData.escalation_enabled && !(formData.escalation_time > 0)) errors.escalation_time = 'Must be greater than 0.';
    if (formData.business_hours_only && formData.business_days.length === 0) errors.business_days = 'Pick at least one business day.';
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const toPayload = (f: typeof DEFAULT_FORM) => ({
    ...f,
    first_response_time: toMinutes(f.first_response_time),
    resolution_time: toMinutes(f.resolution_time),
    escalation_time: toMinutes(f.escalation_time),
    escalation_assignee_id: f.escalation_assignee_id || null,
  });

  const handleSavePolicy = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!validate()) return;
    setSaving(true);
    try {
      if (editingPolicy) {
        await apiClient.request(`/api/sla/policies/${editingPolicy.id}`, { method: 'PUT', body: JSON.stringify(toPayload(formData)) });
        toast.success('Policy updated');
      } else {
        await apiClient.request('/api/sla/policies', { method: 'POST', body: JSON.stringify(toPayload(formData)) });
        toast.success('Policy created');
      }
      closeDialog();
      await loadData();
    } catch (error) {
      console.error('Error saving policy:', error);
      toast.error("Couldn't save the policy", getErrorMessage(error, 'Try again.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePolicy = async (policy: SLAPolicy) => {
    const ok = await confirmAction({
      title: `Delete "${policy.name}"?`,
      description: "Tickets stop being tracked against this policy. This can't be undone.",
      confirmLabel: 'Delete policy',
      destructive: true,
    });
    if (!ok) return;

    setDeletingId(policy.id);
    try {
      await apiClient.request(`/api/sla/policies/${policy.id}`, { method: 'DELETE' });
      toast.success('Policy deleted');
      await loadData();
    } catch (error) {
      console.error('Error deleting policy:', error);
      toast.error("Couldn't delete the policy", getErrorMessage(error, 'Try again.'));
    } finally {
      setDeletingId(null);
    }
  };

  const openEditDialog = (policy: SLAPolicy) => {
    setFormData({
      name: policy.name,
      description: policy.description || '',
      priority: policy.priority || 'medium',
      category: policy.category || 'general',
      first_response_time: toHours(policy.first_response_time, 1),
      resolution_time: toHours(policy.resolution_time, 24),
      business_hours_only: policy.business_hours_only || false,
      business_hours_start: (policy.business_hours_start || '09:00:00').slice(0, 5),
      business_hours_end: (policy.business_hours_end || '17:00:00').slice(0, 5),
      business_days: policy.business_days || DEFAULT_FORM.business_days,
      timezone: policy.timezone || 'UTC',
      escalation_enabled: policy.escalation_enabled || false,
      escalation_time: toHours(policy.escalation_time, 2),
      escalation_assignee_id: policy.escalation_assignee_id || '',
    });
    setFormDirty(false);
    setEditingPolicy(policy);
  };

  const numberChange = (field: keyof typeof DEFAULT_FORM) => (e: React.ChangeEvent<HTMLInputElement>) =>
    updateForm({ [field]: parseFloat(e.target.value) || 0 } as Partial<typeof DEFAULT_FORM>);

  const fieldError = (key: string) =>
    formErrors[key] ? <p id={`${key}-error`} className="mt-1 text-sm text-destructive">{formErrors[key]}</p> : null;

  if (loading) {
    return (
      <div role="status" className="flex min-h-[40vh] flex-col items-center justify-center gap-4">
        <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">Loading SLA data…</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex min-h-[40vh] flex-col items-center justify-center gap-4 text-center">
        <p className="text-sm text-destructive">{loadError}</p>
        <Button variant="outline" className="min-h-[44px]" onClick={loadData}>Try again</Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">SLA management</h1>
          <p className="text-muted-foreground">Set response and resolution targets and see how tickets perform against them.</p>
          <HelpLink doc="guides/SLA_MANAGEMENT_GUIDE" className="-ml-1">Read the guide</HelpLink>
        </div>
        <div className="flex items-center gap-3">
          <Select value={timeframe} onValueChange={setTimeframe}>
            <SelectTrigger aria-label="Timeframe" className="min-h-[44px] w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7d">Last 7 days</SelectItem>
              <SelectItem value="30d">Last 30 days</SelectItem>
              <SelectItem value="90d">Last 90 days</SelectItem>
            </SelectContent>
          </Select>
          <Button className="min-h-[44px]" onClick={() => setShowCreateDialog(true)}>
            <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
            New policy
          </Button>
        </div>
      </div>

      <Tabs defaultValue="dashboard" className="w-full space-y-6">
        <TabsList>
          <TabsTrigger value="dashboard" className="min-h-[44px]">Overview</TabsTrigger>
          <TabsTrigger value="policies" className="min-h-[44px]">Policies</TabsTrigger>
          <TabsTrigger value="breaches" className="min-h-[44px]">Breaches</TabsTrigger>
          <TabsTrigger value="holidays" className="min-h-[44px]">Holidays</TabsTrigger>
        </TabsList>

        <TabsContent value="dashboard" className="space-y-6">
          {dashboard ? (
            <>
              <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Active policies</CardTitle>
                    <FileText className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{activePolicies}</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Tickets that missed a target</CardTitle>
                    <AlertCircle className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  </CardHeader>
                  <CardContent>
                    <div className={`text-2xl font-semibold ${(dashboard.performance?.ticketsMissedTarget ?? totalBreaches) > 0 ? 'text-destructive' : ''}`}>{dashboard.performance?.ticketsMissedTarget ?? totalBreaches}</div>
                    <p className="text-xs text-muted-foreground">
                      {dashboard.performance?.firstResponseBreached ?? 0} first response · {dashboard.performance?.resolutionBreached ?? 0} resolution · {periodLabel}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Resolution target met</CardTitle>
                    <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{(dashboard.performance?.totalTickets ?? 0) > 0 ? `${Math.round(dashboard.performance?.resolutionRate ?? 0)}%` : 'None yet'}</div>
                    <p className="text-xs text-muted-foreground">Of tracked tickets · {periodLabel}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">First response on time</CardTitle>
                    <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{(dashboard.performance?.totalTickets ?? 0) > 0 ? `${Math.round(dashboard.performance?.firstResponseRate ?? 0)}%` : 'None yet'}</div>
                    <p className="text-xs text-muted-foreground">Of tracked tickets · {periodLabel}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Tickets tracked</CardTitle>
                    <FileText className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{dashboard.performance?.totalTickets ?? 0}</div>
                    <p className="text-xs text-muted-foreground">Created in the {periodLabel.toLowerCase()}</p>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>Performance by policy</CardTitle>
                  <CardDescription>Tickets that met each policy's targets in the selected timeframe.</CardDescription>
                </CardHeader>
                <CardContent>
                  {(dashboard.policyPerformance ?? []).length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">No tickets were tracked against a policy in this timeframe.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Policy</TableHead>
                            <TableHead className="text-right">Tickets</TableHead>
                            <TableHead className="text-right">First response met</TableHead>
                            <TableHead className="text-right">Resolution met</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {dashboard.policyPerformance.map((row) => (
                            <TableRow key={row.policy_id}>
                              <TableCell className="font-medium">{row.policy_name}</TableCell>
                              <TableCell className="text-right">{row.tickets_count}</TableCell>
                              <TableCell className="text-right">{row.first_response_met}</TableCell>
                              <TableCell className="text-right">{row.resolution_met}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          ) : (
            <Card>
              <CardContent className="p-6 text-center text-muted-foreground">
                <p className="mb-1 text-lg font-medium">No SLA data yet</p>
                <p className="text-sm">Create a policy and tickets will be tracked against it.</p>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="policies" className="space-y-6">
          <div className="grid gap-6">
            {policies.length > 0 ? (
              policies.map((policy) => (
                <Card key={policy.id}>
                  <CardHeader>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <CardTitle className="flex flex-wrap items-center gap-2">
                          {policy.name}
                          <Badge variant="outline" className={PRIORITY_STYLES[policy.priority] || 'bg-muted text-muted-foreground'}>
                            {labelize(policy.priority)}
                          </Badge>
                          {!policy.is_active && <Badge variant="secondary">Inactive</Badge>}
                        </CardTitle>
                        <CardDescription>{policy.description}</CardDescription>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-11 w-11"
                          aria-label={`Edit ${policy.name}`}
                          onClick={() => openEditDialog(policy)}
                        >
                          <Edit className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-11 w-11 text-destructive hover:text-destructive"
                          aria-label={`Delete ${policy.name}`}
                          disabled={deletingId === policy.id}
                          onClick={() => handleDeletePolicy(policy)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                      <div className="space-y-2">
                        <div className="text-sm font-medium text-muted-foreground">Targets</div>
                        <div className="space-y-1 text-sm">
                          <div>First response: {formatHours(policy.first_response_time / 60)}</div>
                          <div>Resolution: {formatHours(policy.resolution_time / 60)}</div>
                        </div>
                      </div>
                      <div className="space-y-2">
                        <div className="text-sm font-medium text-muted-foreground">Business hours</div>
                        <div className="space-y-1 text-sm">
                          <div>{policy.business_hours_only ? 'Business hours only' : 'Calendar hours (around the clock)'}</div>
                          {policy.business_hours_only && (
                            <>
                              <div>{(policy.business_hours_start || '').slice(0, 5)} to {(policy.business_hours_end || '').slice(0, 5)}, {policy.timezone}</div>
                              <div className="capitalize">{(policy.business_days || []).map((d) => d.slice(0, 3)).join(', ')}</div>
                            </>
                          )}
                          <div className="text-muted-foreground">The clock pauses while a ticket is waiting on the requester.</div>
                        </div>
                      </div>
                      <div className="space-y-2">
                        <div className="text-sm font-medium text-muted-foreground">Escalation</div>
                        <div className="space-y-1 text-sm">
                          <div>{policy.escalation_enabled ? `After ${formatHours(policy.escalation_time / 60)} unresolved` : 'Off'}</div>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))
            ) : (
              <Card>
                <CardContent className="p-6 text-center text-muted-foreground">
                  <p className="mb-2 text-lg font-medium">No SLA policies yet</p>
                  <p className="text-sm">A policy sets how fast tickets of a given priority should get a response and a resolution.</p>
                  <Button className="mt-4 min-h-[44px]" onClick={() => setShowCreateDialog(true)}>
                    <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                    Create policy
                  </Button>
                </CardContent>
              </Card>
            )}
          </div>
        </TabsContent>

        <TabsContent value="holidays" className="space-y-6">
          <SlaHolidays />
        </TabsContent>

        <TabsContent value="breaches" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Breaches</CardTitle>
              <CardDescription>Missed targets in the selected timeframe, by type and severity.</CardDescription>
            </CardHeader>
            <CardContent>
              {!dashboard || totalBreaches === 0 ? (
                <div className="py-8 text-center">
                  <CheckCircle className="mx-auto mb-4 h-10 w-10 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <h3 className="mb-1 text-lg font-medium">No breaches</h3>
                  <p className="text-muted-foreground">No SLA targets were missed in this timeframe.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Type</TableHead>
                        <TableHead>Severity</TableHead>
                        <TableHead className="text-right">Count</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {dashboard.breaches.map((breach, index) => (
                        <TableRow key={`${breach.breach_type}-${breach.severity}-${index}`}>
                          <TableCell>{labelize(breach.breach_type)}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className={PRIORITY_STYLES[breach.severity] || 'bg-muted text-muted-foreground'}>
                              {labelize(breach.severity)}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">{breach.breach_count}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
          <SlaBreachList />
        </TabsContent>
      </Tabs>

      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open) requestClose(); }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <form onSubmit={handleSavePolicy} noValidate className="space-y-6">
            <DialogHeader>
              <DialogTitle>{editingPolicy ? 'Edit SLA policy' : 'New SLA policy'}</DialogTitle>
              <DialogDescription>Set how quickly tickets should get a response and a resolution.</DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <div>
                <Label htmlFor="name">Policy name</Label>
                <Input
                  id="name"
                  className="min-h-[44px]"
                  value={formData.name}
                  aria-invalid={!!formErrors.name}
                  aria-describedby={formErrors.name ? 'name-error' : undefined}
                  onChange={(e) => updateForm({ name: e.target.value })}
                  placeholder="Critical issues"
                />
                {fieldError('name')}
              </div>

              <div>
                <Label htmlFor="description">Description</Label>
                <Textarea
                  id="description"
                  value={formData.description}
                  onChange={(e) => updateForm({ description: e.target.value })}
                  placeholder="When this policy applies"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="priority">Priority</Label>
                  <Select value={formData.priority} onValueChange={(value) => updateForm({ priority: value })}>
                    <SelectTrigger id="priority" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="critical">Critical</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="low">Low</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="category">Category</Label>
                  <Select value={formData.category} onValueChange={(value) => updateForm({ category: value })}>
                    <SelectTrigger id="category" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="general">General</SelectItem>
                      <SelectItem value="technical">Technical</SelectItem>
                      <SelectItem value="billing">Billing</SelectItem>
                      <SelectItem value="feature_request">Feature request</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <h4 className="font-medium">Targets (hours)</h4>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="first_response_time">First response</Label>
                  <Input
                    id="first_response_time"
                    className="min-h-[44px]"
                    type="number"
                    min="0.25"
                    step="0.25"
                    value={formData.first_response_time}
                    aria-invalid={!!formErrors.first_response_time}
                    aria-describedby={formErrors.first_response_time ? 'first_response_time-error' : undefined}
                    onChange={numberChange('first_response_time')}
                  />
                  {fieldError('first_response_time')}
                </div>
                <div>
                  <Label htmlFor="resolution_time">Resolution</Label>
                  <Input
                    id="resolution_time"
                    className="min-h-[44px]"
                    type="number"
                    min="1"
                    step="1"
                    value={formData.resolution_time}
                    aria-invalid={!!formErrors.resolution_time}
                    aria-describedby={formErrors.resolution_time ? 'resolution_time-error' : undefined}
                    onChange={numberChange('resolution_time')}
                  />
                  {fieldError('resolution_time')}
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Switch
                  id="business_hours_only"
                  checked={formData.business_hours_only}
                  onCheckedChange={(checked) => updateForm({ business_hours_only: checked })}
                />
                <Label htmlFor="business_hours_only">Count business hours only</Label>
              </div>
              {!formData.business_hours_only && (
                <p className="text-sm text-muted-foreground">
                  Calendar hours: the clock runs around the clock, including nights, weekends and holidays. It still pauses while a ticket is waiting on the requester.
                </p>
              )}
              {formData.business_hours_only && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="business_hours_start">Start</Label>
                    <Input
                      id="business_hours_start"
                      className="min-h-[44px]"
                      type="time"
                      value={formData.business_hours_start}
                      onChange={(e) => updateForm({ business_hours_start: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="business_hours_end">End</Label>
                    <Input
                      id="business_hours_end"
                      className="min-h-[44px]"
                      type="time"
                      value={formData.business_hours_end}
                      onChange={(e) => updateForm({ business_hours_end: e.target.value })}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <Label htmlFor="timezone">Time zone</Label>
                    <Input
                      id="timezone"
                      className="min-h-[44px]"
                      value={formData.timezone}
                      onChange={(e) => updateForm({ timezone: e.target.value })}
                      placeholder="Europe/Berlin"
                    />
                    <p className="mt-1 text-xs text-muted-foreground">
                      IANA name such as America/New_York. Leave UTC to use your organization's time zone when it has one.
                    </p>
                  </div>
                  <fieldset className="sm:col-span-2">
                    <legend className="mb-2 text-sm font-medium">Business days</legend>
                    <div className="flex flex-wrap gap-2">
                      {WEEKDAYS.map((day) => {
                        const on = formData.business_days.includes(day);
                        return (
                          <Button
                            key={day}
                            type="button"
                            variant={on ? 'default' : 'outline'}
                            aria-pressed={on}
                            className="min-h-[44px] capitalize"
                            onClick={() => updateForm({ business_days: on ? formData.business_days.filter((d) => d !== day) : [...formData.business_days, day] })}
                          >
                            {day.slice(0, 3)}
                          </Button>
                        );
                      })}
                    </div>
                    {fieldError('business_days')}
                  </fieldset>
                </div>
              )}
            </div>

            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Switch
                  id="escalation_enabled"
                  checked={formData.escalation_enabled}
                  onCheckedChange={(checked) => updateForm({ escalation_enabled: checked })}
                />
                <Label htmlFor="escalation_enabled">Enable escalation</Label>
              </div>
              {formData.escalation_enabled && (
                <div>
                  <Label htmlFor="escalation_time">Escalate after (hours)</Label>
                  <Input
                    id="escalation_time"
                    className="min-h-[44px]"
                    type="number"
                    min="0.25"
                    step="0.25"
                    value={formData.escalation_time}
                    aria-invalid={!!formErrors.escalation_time}
                    aria-describedby={formErrors.escalation_time ? 'escalation_time-error' : undefined}
                    onChange={numberChange('escalation_time')}
                  />
                  {fieldError('escalation_time')}
                </div>
              )}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={requestClose} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px]" disabled={saving}>
                {saving ? 'Saving…' : editingPolicy ? 'Save policy' : 'Create policy'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
      {confirmDialog}
    </div>
  );
};

export default EnterpriseSLAManagement;
