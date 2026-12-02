import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Building2, Check, CreditCard, Crown, RefreshCw, Ticket, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { PlanEnforcementNote } from '@/components/admin/PlanEnforcementNote';
import { useAuth } from '@/contexts/AuthContext';
import { isGlobalAdmin } from '@/lib/permissions';
import { planService, type PlanInfo, type SubscriptionInfo, type UsageLimits, type UsageMeter } from '@/services/planService';
import { platformService, type TenantSubscriptionRow } from '@/services/platformService';
import { getErrorMessage } from '@/lib/form-errors';

type Cycle = 'monthly' | 'yearly';

const fmt = (n: number) => new Intl.NumberFormat().format(n);
const limit = (n: number | null | undefined, unit = '') => (n === null || n === undefined || n < 0 || n > 99999 ? 'Unlimited' : `${fmt(n)}${unit}`);
const storage = (n: number | null | undefined) => (n === null || n === undefined || n < 0 ? 'Unlimited' : n < 1 ? 'Under 1 GB' : `${fmt(n)} GB`);
const humanize = (s: string) => { const t = s.replace(/_/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
const day = (v?: string | null) => (v ? new Date(v).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '-');
const price = (plan: PlanInfo | undefined, cycle: Cycle) => {
  if (!plan) return '-';
  if (plan.contact_sales) return 'Custom';
  const v = Number(cycle === 'yearly' ? plan.price_yearly : plan.price_monthly);
  if (!v) return 'Free';
  return `${new Intl.NumberFormat(undefined, { style: 'currency', currency: plan.currency || 'USD', maximumFractionDigits: 2 }).format(v)}/${cycle === 'yearly' ? 'yr' : 'mo'}`;
};

const STATUS_STYLE: Record<string, string> = {
  active: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  trialing: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  past_due: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  cancelled: 'border-destructive/40 bg-destructive/10 text-destructive',
};

const StatusBadge: React.FC<{ status: string }> = ({ status }) => (
  <Badge variant="outline" className={STATUS_STYLE[status] || ''}>{status === 'trialing' ? 'Trial' : humanize(status)}</Badge>
);

const PlanBadge: React.FC<{ id: string; plans: PlanInfo[] }> = ({ id, plans }) => {
  const plan = plans.find((p) => p.id === id.toLowerCase() || p.name.toLowerCase() === id.toLowerCase());
  return (
    <Badge variant="secondary" className="gap-1">
      {plan?.contact_sales && <Crown className="h-3 w-3" aria-hidden="true" />}
      {plan?.name || humanize(id)}
    </Badge>
  );
};

const Meter: React.FC<{ label: string; meter: UsageMeter }> = ({ label, meter }) => {
  const unit = meter.unit ? ` ${meter.unit}` : '';
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-muted-foreground">{fmt(meter.current)}{unit} {meter.unlimited ? 'used, no limit' : `of ${fmt(meter.limit)}${unit}`}</span>
      </div>
      {!meter.unlimited && <Progress value={Math.min(100, meter.percentage)} aria-label={`${label} usage`} />}
    </div>
  );
};

/**
 * Admin > Subscriptions. Platform administrators manage every organization's plan; organization admins see their own plan,
 * usage and the plan catalog. Self-hosted installs do not enforce plan limits (shown as a note).
 */
export const SubscriptionManagement: React.FC = () => {
  const { user } = useAuth();
  const platformAdmin = isGlobalAdmin(user?.role);
  const { confirm, confirmDialog } = useConfirm();

  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [plans, setPlans] = useState<PlanInfo[]>([]);
  const [subs, setSubs] = useState<TenantSubscriptionRow[]>([]);
  const [own, setOwn] = useState<SubscriptionInfo | null>(null);
  const [usage, setUsage] = useState<UsageLimits | null>(null);
  const [metrics, setMetrics] = useState<Array<{ metric_type: string; metric_value: number; period_start: string }>>([]);
  const [cycle, setCycle] = useState<Cycle>('monthly');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState('loading');
    setError('');
    try {
      const [p, u, o, s, m] = await Promise.all([
        planService.getPlans(),
        planService.getUsageLimits().catch(() => null),
        planService.getSubscriptionInfo().catch(() => null),
        platformAdmin ? platformService.getSubscriptions() : Promise.resolve([] as TenantSubscriptionRow[]),
        platformService.getUsage().catch(() => []),
      ]);
      setPlans(Array.isArray(p) ? p : []);
      setUsage(u);
      setOwn(o);
      setSubs(Array.isArray(s) ? s : []);
      setMetrics(Array.isArray(m) ? m : []);
      setState('ready');
    } catch (e) {
      setError(getErrorMessage(e, "Couldn't load subscriptions."));
      setState('error');
    }
  }, [platformAdmin]);

  useEffect(() => { void load(); }, [load]);

  const planName = useCallback((id: string) => plans.find((p) => p.id === id)?.name || humanize(id), [plans]);
  const currentPlanId = own?.planId;

  const changeTenantPlan = async (row: TenantSubscriptionRow, planId: string) => {
    if (planId === row.plan) return;
    const ok = await confirm({
      title: `Move ${row.tenants?.name || 'this organization'} to ${planName(planId)}?`,
      description: 'The change applies immediately. Billing is not charged automatically.',
      confirmLabel: 'Change plan',
    });
    if (!ok) return;
    setBusy(row.tenant_id);
    try {
      await platformService.changeTenantPlan(row.tenant_id, planId, cycle);
      toast.success('Plan updated', `${row.tenants?.name || 'The organization'} is now on ${planName(planId)}.`);
      await load();
    } catch (e) {
      toast.error("Couldn't change the plan", getErrorMessage(e, 'Try again.'));
    } finally {
      setBusy(null);
    }
  };

  const upgradeOwn = async (plan: PlanInfo) => {
    if (plan.contact_sales) return;
    const ok = await confirm({ title: `Switch to ${plan.name}?`, description: 'The change applies immediately.', confirmLabel: `Switch to ${plan.name}` });
    if (!ok) return;
    setBusy(plan.id);
    try {
      await platformService.upgradeOwnPlan(plan.id);
      toast.success('Plan updated', `Your organization is now on ${plan.name}.`);
      await load();
    } catch (e) {
      toast.error("Couldn't change the plan", getErrorMessage(e, 'Try again.'));
    } finally {
      setBusy(null);
    }
  };

  const catalog = useMemo(() => [...plans].sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0)), [plans]);

  if (state === 'loading') {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading subscriptions">
        <Skeleton className="h-14 w-full" />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-56" />)}</div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (state === 'error') {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
        <AlertCircle className="h-8 w-8 text-destructive" aria-hidden="true" />
        <p className="font-medium">Couldn't load subscriptions</p>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" className="min-h-[44px] gap-2" onClick={() => void load()}><RefreshCw className="h-4 w-4" aria-hidden="true" />Try again</Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Subscriptions</h2>
          <p className="text-sm text-muted-foreground">
            {platformAdmin ? 'Plans and billing for every organization on the platform.' : 'Your organization’s plan, usage and the available plans.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ToggleGroup type="single" value={cycle} onValueChange={(v) => v && setCycle(v as Cycle)} aria-label="Billing cycle" className="rounded-lg border p-0.5">
            <ToggleGroupItem value="monthly" className="min-h-[40px] px-3 text-sm">Monthly</ToggleGroupItem>
            <ToggleGroupItem value="yearly" className="min-h-[40px] px-3 text-sm">Yearly</ToggleGroupItem>
          </ToggleGroup>
          <Button variant="outline" className="min-h-[44px] gap-2" onClick={() => void load()}><RefreshCw className="h-4 w-4" aria-hidden="true" />Refresh</Button>
        </div>
      </div>

      <PlanEnforcementNote enforced={usage?.plan_enforcement ?? own?.planEnforcement} />

      <section aria-labelledby="plan-catalog" className="space-y-3">
        <h3 id="plan-catalog" className="text-base font-semibold">Available plans</h3>
        {catalog.length === 0 ? (
          <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">No plans are configured yet.</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {catalog.map((plan) => {
              const current = !platformAdmin && currentPlanId === plan.id;
              return (
                <Card key={plan.id} className={current ? 'border-primary' : undefined}>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-base">{plan.name}</CardTitle>
                      {current ? <Badge>Current plan</Badge> : plan.is_popular ? <Badge variant="secondary">Popular</Badge> : null}
                    </div>
                    <CardDescription>{plan.description}</CardDescription>
                    <p className="pt-1 text-2xl font-semibold tabular-nums">{price(plan, cycle)}</p>
                  </CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    <dl className="grid grid-cols-2 gap-y-1">
                      <dt className="text-muted-foreground">Users</dt><dd className="text-right font-medium">{limit(plan.max_users)}</dd>
                      <dt className="text-muted-foreground">Tickets / month</dt><dd className="text-right font-medium">{limit(plan.max_tickets_per_month)}</dd>
                      <dt className="text-muted-foreground">Storage</dt><dd className="text-right font-medium">{storage(plan.max_storage_gb)}</dd>
                    </dl>
                    <ul className="space-y-1">
                      {plan.included_features.slice(0, 5).map((f) => (
                        <li key={f} className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />{humanize(f)}</li>
                      ))}
                      {plan.included_features.length > 5 && <li className="pl-6 text-xs text-muted-foreground">+{plan.included_features.length - 5} more</li>}
                    </ul>
                    {!platformAdmin && !current && !plan.contact_sales && usage?.plan_enforcement !== true && (
                      <Button variant="outline" className="min-h-[44px] w-full" disabled={busy !== null} onClick={() => void upgradeOwn(plan)}>
                        {busy === plan.id ? 'Switching…' : `Switch to ${plan.name}`}
                      </Button>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {usage && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Usage in your organization</CardTitle>
            <CardDescription>
              {usage.plan} plan{usage.plan_enforcement === false ? ', limits shown for reference' : ''}. Resets {day(usage.reset_date)}.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <Meter label="Team members" meter={usage.usage.users} />
            <Meter label="Tickets this month" meter={usage.usage.tickets} />
            <Meter label="Storage" meter={usage.usage.storage} />
            <Meter label="API activity this month" meter={usage.usage.api_calls} />
            {metrics.length > 0 && (
              <p className="text-xs text-muted-foreground md:col-span-2">
                Recorded usage: {metrics.slice(0, 6).map((m) => `${humanize(m.metric_type)} ${fmt(Number(m.metric_value))}`).join(' · ')}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {platformAdmin ? (
        <section aria-labelledby="tenant-subscriptions" className="space-y-3">
          <h3 id="tenant-subscriptions" className="text-base font-semibold">Organizations</h3>
          {subs.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
              <AlertCircle className="h-8 w-8 opacity-50" aria-hidden="true" />
              <p>No organization has a subscription yet. Choose a plan for an organization from Enterprise tenants.</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {subs.map((sub) => (
                <li key={sub.id} className="rounded-xl border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10"><Building2 className="h-5 w-5 text-primary" aria-hidden="true" /></span>
                      <div className="min-w-0">
                        <p className="truncate font-medium">{sub.tenants?.name || 'Unknown organization'}</p>
                        <p className="truncate text-sm text-muted-foreground">{sub.tenants?.domain || sub.tenant_id}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2"><PlanBadge id={sub.plan} plans={plans} /><StatusBadge status={sub.status} /></div>
                  </div>
                  <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="flex items-center gap-2">
                      <CreditCard className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <div>
                        <p className="text-sm font-medium tabular-nums">{plans.find((p) => p.id === sub.plan)?.contact_sales ? 'Custom pricing' : Number(sub.price_per_month) ? `${new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(Number(sub.price_per_month))}/month` : 'No charge'}</p>
                        <p className="text-xs text-muted-foreground capitalize">{sub.billing_cycle || 'monthly'} billing{sub.auto_renew ? ', auto-renews' : ''}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Users className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <div><p className="text-sm font-medium">{limit(sub.max_users)}</p><p className="text-xs text-muted-foreground">Max users</p></div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Ticket className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <div><p className="text-sm font-medium">{limit(sub.max_tickets)}</p><p className="text-xs text-muted-foreground">Tickets per month</p></div>
                    </div>
                    <Select value={sub.plan} onValueChange={(v) => void changeTenantPlan(sub, v)} disabled={busy === sub.tenant_id}>
                      <SelectTrigger className="min-h-[44px] w-full" aria-label={`Plan for ${sub.tenants?.name || 'organization'}`}><SelectValue placeholder="Change plan" /></SelectTrigger>
                      <SelectContent>
                        {catalog.map((p) => <SelectItem key={p.id} value={p.id}>{p.name} ({price(p, cycle)})</SelectItem>)}
                        {!catalog.some((p) => p.id === sub.plan) && <SelectItem value={sub.plan}>{humanize(sub.plan)}</SelectItem>}
                      </SelectContent>
                    </Select>
                  </div>
                  {sub.current_period_start && sub.current_period_end && (
                    <p className="mt-3 text-xs text-muted-foreground">Period {day(sub.current_period_start)} to {day(sub.current_period_end)}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : own ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your subscription</CardTitle>
            <CardDescription>
              {own.planName} plan{own.subscription?.subscription_status ? `, ${own.subscription.subscription_status}` : ''}
              {own.subscription?.billing_cycle ? `, billed ${own.subscription.billing_cycle}` : ''}
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {usage?.plan_enforcement === true ? 'Plan changes for paid tiers are handled by your platform administrator.' : 'Pick any plan above to switch.'}
          </CardContent>
        </Card>
      ) : null}
      {confirmDialog}
    </div>
  );
};

export default SubscriptionManagement;
