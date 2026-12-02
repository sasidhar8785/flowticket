import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import {
  Activity, AlertCircle, AlertTriangle, Building2, CheckCircle2, Clock, RefreshCw, Server, Shield, ShieldAlert, Ticket, Users, XCircle,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { useAuth } from '@/contexts/AuthContext';
import { platformService, type PlatformOverview, type PlatformTenantRow, type ServiceState, type SystemHealth } from '@/services/platformService';
import { getErrorMessage } from '@/lib/form-errors';

const PLAN_COLORS: Record<string, string> = {
  free: 'hsl(var(--muted-foreground))',
  starter: 'hsl(199 89% 48%)',
  professional: 'hsl(var(--primary))',
  enterprise: 'hsl(262 83% 58%)',
};
const FALLBACK_COLORS = ['hsl(160 60% 40%)', 'hsl(38 92% 50%)', 'hsl(340 75% 55%)'];
const planColor = (plan: string, index: number) => PLAN_COLORS[plan] || FALLBACK_COLORS[index % FALLBACK_COLORS.length];

const nf = new Intl.NumberFormat();
const monthLabel = (ym: string) => new Date(`${ym}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short' });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
const ago = (iso?: string | null) => {
  if (!iso) return 'No activity yet';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};
const uptime = (s: number) => {
  const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};

const AXIS = { fontSize: 12, fill: 'hsl(var(--muted-foreground))' };
const TOOLTIP_STYLE = { background: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: 8, color: 'hsl(var(--popover-foreground))' };

const STATE_META: Record<ServiceState, { label: string; icon: React.ComponentType<{ className?: string }>; className: string }> = {
  up: { label: 'Healthy', icon: CheckCircle2, className: 'text-emerald-600 dark:text-emerald-400' },
  degraded: { label: 'Degraded', icon: AlertTriangle, className: 'text-amber-600 dark:text-amber-400' },
  down: { label: 'Down', icon: XCircle, className: 'text-destructive' },
};

const SEVERITY_CLASS: Record<string, string> = {
  critical: 'border-destructive/50 bg-destructive/10 text-destructive',
  high: 'border-destructive/40 bg-destructive/10 text-destructive',
  medium: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  low: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
};

const Kpi: React.FC<{ label: string; value: string; hint: string; icon: React.ComponentType<{ className?: string }> }> = ({ label, value, hint, icon: Icon }) => (
  <Card>
    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
      <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
      <Icon className="h-4 w-4 text-muted-foreground" />
    </CardHeader>
    <CardContent>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </CardContent>
  </Card>
);

const EmptyChart: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="flex h-[280px] items-center justify-center rounded-lg border border-dashed px-6 text-center text-sm text-muted-foreground">{children}</div>
);

const delta = (now: number, last: number) => {
  if (last === 0) return now === 0 ? 'No tickets in either month' : `${nf.format(now)} this month, none last month`;
  const pct = Math.round(((now - last) / last) * 100);
  return `${nf.format(now)} this month (${pct >= 0 ? '+' : ''}${pct}% vs last month)`;
};

/** Admin > Operations: platform-wide numbers from the database, service health from the gateway, alerts from security events. */
export const AdminOperationsDashboard: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { confirm, confirmDialog } = useConfirm();
  const platformAdmin = user?.role === 'global_admin';

  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [tab, setTab] = useState('overview');
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [healthState, setHealthState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [busyTenant, setBusyTenant] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState((s) => (s === 'ready' ? s : 'loading'));
    setError('');
    try {
      setOverview(await platformService.getOverview());
      setState('ready');
    } catch (e) {
      setError(getErrorMessage(e, "Couldn't load the platform overview."));
      setState('error');
    }
  }, []);

  const loadHealth = useCallback(async () => {
    setHealthState((s) => (s === 'ready' ? s : 'loading'));
    try {
      setHealth(await platformService.getSystemHealth());
      setHealthState('ready');
    } catch {
      setHealthState('error');
    }
  }, []);

  useEffect(() => { if (platformAdmin) void load(); }, [platformAdmin, load]);

  // System health: fetched when the tab opens, then every 30 s while it stays open.
  useEffect(() => {
    if (!platformAdmin || tab !== 'system') return undefined;
    void loadHealth();
    const timer = window.setInterval(() => void loadHealth(), 30_000);
    return () => window.clearInterval(timer);
  }, [platformAdmin, tab, loadHealth]);

  const refreshAll = () => { void load(); if (tab === 'system') void loadHealth(); };

  const toggleTenant = async (tenant: PlatformTenantRow) => {
    if (tenant.active) {
      const ok = await confirm({
        title: `Suspend ${tenant.name}?`,
        description: 'Its users lose access until you activate the organization again.',
        confirmLabel: 'Suspend organization',
        destructive: true,
      });
      if (!ok) return;
    }
    setBusyTenant(tenant.id);
    try {
      await platformService.setTenantActive(tenant.id, !tenant.active);
      toast.success(tenant.active ? 'Organization suspended' : 'Organization activated');
      await load();
    } catch (e) {
      toast.error(`Couldn't ${tenant.active ? 'suspend' : 'activate'} the organization`, getErrorMessage(e, 'Try again.'));
    } finally {
      setBusyTenant(null);
    }
  };

  if (!platformAdmin) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="text-center">
          <Shield className="mx-auto mb-4 h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <h3 className="text-lg font-semibold">Platform administrators only</h3>
          <p className="text-muted-foreground">This view covers every tenant on the platform.</p>
        </div>
      </div>
    );
  }

  if (state === 'loading') {
    return (
      <div className="space-y-6" aria-busy="true" aria-label="Loading operations">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}</div>
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  if (state === 'error' || !overview) {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
        <AlertCircle className="h-8 w-8 text-destructive" aria-hidden="true" />
        <p className="font-medium">Couldn't load operations data</p>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" className="min-h-[44px] gap-2" onClick={() => void load()}><RefreshCw className="h-4 w-4" aria-hidden="true" />Try again</Button>
      </div>
    );
  }

  const { totals } = overview;
  const growth = overview.growth.map((g) => ({ ...g, label: monthLabel(g.month) }));
  const activity = overview.monthlyActivity.map((g) => ({ ...g, label: monthLabel(g.month) }));
  const hasGrowth = growth.some((g) => g.tenants > 0 || g.users > 0);
  const hasActivity = activity.some((g) => g.created > 0 || g.resolved > 0);
  const topTenants = [...overview.tenants].sort((a, b) => b.ticketCount - a.ticketCount).slice(0, 6);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Operations</h2>
          <p className="text-sm text-muted-foreground">Platform-wide numbers, updated {ago(overview.generatedAt)}.</p>
        </div>
        <Button variant="outline" className="min-h-[44px] gap-2" onClick={refreshAll}><RefreshCw className="h-4 w-4" aria-hidden="true" />Refresh</Button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Organizations" value={nf.format(totals.tenants)} icon={Building2}
          hint={`${nf.format(totals.activeTenants)} active, ${nf.format(totals.tenantsThisMonth)} new this month`} />
        <Kpi label="Users" value={nf.format(totals.users)} icon={Users} hint={`${nf.format(totals.usersThisMonth)} new this month`} />
        <Kpi label="Tickets" value={nf.format(totals.tickets)} icon={Ticket} hint={delta(totals.ticketsThisMonth, totals.ticketsLastMonth)} />
        <Kpi label="Open tickets" value={nf.format(totals.openTickets)} icon={Activity}
          hint={totals.tickets ? `${Math.round((totals.openTickets / totals.tickets) * 100)}% of all tickets` : 'No tickets yet'} />
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-6">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="overview" className="min-h-[44px]">Overview</TabsTrigger>
          <TabsTrigger value="analytics" className="min-h-[44px]">Analytics</TabsTrigger>
          <TabsTrigger value="system" className="min-h-[44px]">System health</TabsTrigger>
          <TabsTrigger value="tenants" className="min-h-[44px]">Tenants</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Growth trends</CardTitle>
                <CardDescription>Organizations and users over the last 12 months (cumulative)</CardDescription>
              </CardHeader>
              <CardContent>
                {!hasGrowth ? <EmptyChart>Growth appears once organizations and users have been created.</EmptyChart> : (
                  <div className="h-[280px]" role="img" aria-label="Line chart of organizations and users per month">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={growth} margin={{ left: -16, right: 8, top: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} />
                        <YAxis allowDecimals={false} tick={AXIS} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                        <Legend />
                        <Area type="monotone" dataKey="users" name="Users" stroke="hsl(var(--primary))" fill="hsl(var(--primary) / 0.15)" strokeWidth={2} />
                        <Area type="monotone" dataKey="tenants" name="Organizations" stroke="hsl(262 83% 58%)" fill="hsl(262 83% 58% / 0.15)" strokeWidth={2} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Plan distribution</CardTitle>
                <CardDescription>Organizations by subscription plan</CardDescription>
              </CardHeader>
              <CardContent>
                {overview.planDistribution.length === 0 ? <EmptyChart>No organizations yet.</EmptyChart> : (
                  <div className="h-[280px]" role="img" aria-label="Donut chart of organizations by plan">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={overview.planDistribution.map((p) => ({ name: cap(p.plan), value: p.count, plan: p.plan }))}
                          dataKey="value" nameKey="name" innerRadius={60} outerRadius={95} paddingAngle={2}
                          label={({ name, value }) => `${name} ${value}`}>
                          {overview.planDistribution.map((p, i) => <Cell key={p.plan} fill={planColor(p.plan, i)} stroke="hsl(var(--background))" />)}
                        </Pie>
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="analytics" className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Monthly activity</CardTitle>
                <CardDescription>Tickets created and resolved per month, all organizations</CardDescription>
              </CardHeader>
              <CardContent>
                {!hasActivity ? <EmptyChart>Ticket activity appears once tickets are created.</EmptyChart> : (
                  <div className="h-[280px]" role="img" aria-label="Bar chart of tickets created and resolved per month">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={activity} margin={{ left: -16, right: 8, top: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                        <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} />
                        <YAxis allowDecimals={false} tick={AXIS} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: 'hsl(var(--muted) / 0.5)' }} />
                        <Legend />
                        <Bar dataKey="created" name="Created" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="resolved" name="Resolved" fill="hsl(160 60% 40%)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Busiest organizations</CardTitle>
                <CardDescription>By total tickets</CardDescription>
              </CardHeader>
              <CardContent>
                {topTenants.length === 0 ? <EmptyChart>No organizations yet.</EmptyChart> : (
                  <ul className="space-y-3">
                    {topTenants.map((t) => {
                      const max = Math.max(1, topTenants[0].ticketCount);
                      return (
                        <li key={t.id} className="space-y-1">
                          <div className="flex items-baseline justify-between text-sm">
                            <span className="truncate font-medium">{t.name}</span>
                            <span className="tabular-nums text-muted-foreground">{nf.format(t.ticketCount)} tickets, {nf.format(t.userCount)} users</span>
                          </div>
                          <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${(t.ticketCount / max) * 100}%` }} /></div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="system" className="space-y-6">
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
                <div>
                  <CardTitle className="text-base">Services</CardTitle>
                  <CardDescription>
                    {health ? `${health.summary.up} of ${health.summary.total} healthy, checked ${ago(health.checkedAt)}, gateway up ${uptime(health.uptimeSeconds)}` : 'Asked live from the API gateway'}
                  </CardDescription>
                </div>
                <Button variant="outline" size="sm" className="min-h-[44px] gap-2" onClick={() => void loadHealth()} disabled={healthState === 'loading'}>
                  <RefreshCw className={`h-4 w-4 ${healthState === 'loading' ? 'animate-spin' : ''}`} aria-hidden="true" />Check now
                </Button>
              </CardHeader>
              <CardContent>
                {healthState === 'loading' && !health && <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10" />)}</div>}
                {healthState === 'error' && !health && (
                  <div role="alert" className="flex flex-col items-center gap-3 p-6 text-center">
                    <AlertCircle className="h-6 w-6 text-destructive" aria-hidden="true" />
                    <p className="text-sm text-muted-foreground">The gateway didn't return service health.</p>
                    <Button variant="outline" className="min-h-[44px]" onClick={() => void loadHealth()}>Try again</Button>
                  </div>
                )}
                {health && (
                  <>
                    <div className="mb-3 flex flex-wrap gap-2">
                      <Badge variant="outline" className={STATE_META.up.className}>{health.summary.up} healthy</Badge>
                      {health.summary.degraded > 0 && <Badge variant="outline" className={STATE_META.degraded.className}>{health.summary.degraded} degraded</Badge>}
                      {health.summary.down > 0 && <Badge variant="outline" className={STATE_META.down.className}>{health.summary.down} down</Badge>}
                    </div>
                    <ul className="divide-y rounded-lg border">
                      {[...health.services].sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'up' ? 1 : b.status === 'up' ? -1 : 0)).map((s) => {
                        const meta = STATE_META[s.status];
                        return (
                          <li key={s.key} className="flex min-h-[44px] flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                            <meta.icon className={`h-4 w-4 shrink-0 ${meta.className}`} />
                            <span className="min-w-0 flex-1 truncate text-sm font-medium"><Server className="mr-1.5 inline h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />{s.name}</span>
                            <span className="text-xs text-muted-foreground">:{s.port}</span>
                            <span className="w-16 text-right text-xs tabular-nums text-muted-foreground">{s.latencyMs} ms</span>
                            <span className={`w-20 text-right text-xs font-medium ${meta.className}`}>{meta.label}</span>
                            {s.detail && <span className="basis-full pl-7 text-xs text-muted-foreground">{s.detail}</span>}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Recent alerts</CardTitle>
                <CardDescription>Security events, incidents and quota warnings</CardDescription>
              </CardHeader>
              <CardContent>
                {overview.recentAlerts.length === 0 ? (
                  <p className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4" aria-hidden="true" />No alerts to show.</p>
                ) : (
                  <ul className="space-y-4">
                    {overview.recentAlerts.map((a, i) => (
                      <li key={`${a.source}-${a.at}-${i}`} className="flex items-start gap-3">
                        {a.source === 'quota' ? <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-medium">{cap(a.title)}</p>
                            <Badge variant="outline" className={SEVERITY_CLASS[a.severity] || ''}>{cap(a.severity)}</Badge>
                          </div>
                          {a.detail && a.detail !== a.title && <p className="truncate text-xs text-muted-foreground">{a.detail}</p>}
                          <p className="text-xs text-muted-foreground">{a.tenant_name ? `${a.tenant_name}, ` : ''}{ago(a.at)}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <Button variant="link" className="mt-2 min-h-[44px] px-0" onClick={() => navigate('/security-center')}>Open the security center</Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="tenants" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Tenant management</CardTitle>
              <CardDescription>All organizations on the platform</CardDescription>
            </CardHeader>
            <CardContent>
              {overview.tenants.length === 0 ? (
                <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">No organizations yet.</p>
              ) : (
                <ul className="space-y-3">
                  {overview.tenants.map((t) => (
                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="font-semibold">{t.name}</h4>
                          <Badge variant={t.active ? 'secondary' : 'destructive'}>{t.active ? 'Active' : 'Suspended'}</Badge>
                          <Badge variant="outline" className="capitalize">{t.plan}</Badge>
                        </div>
                        <p className="text-sm text-muted-foreground">{t.domain}</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {nf.format(t.userCount)} users · {nf.format(t.ticketCount)} tickets ({nf.format(t.openTickets)} open) · Last activity {ago(t.lastActivity)}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <Button variant="outline" className="min-h-[44px]" onClick={() => navigate('/tenant-management')}>View details</Button>
                        <Button variant={t.active ? 'outline' : 'default'} className="min-h-[44px]" disabled={busyTenant === t.id} onClick={() => void toggleTenant(t)}>
                          {t.active ? 'Suspend' : 'Activate'}
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      {confirmDialog}
    </div>
  );
};

export default AdminOperationsDashboard;
