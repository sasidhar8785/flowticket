import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { AlertCircle, Check, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { UsageDashboard } from '@/components/UsageDashboard';
import { PlanEnforcementNote } from '@/components/admin/PlanEnforcementNote';
import { useAuth } from '@/contexts/AuthContext';
import { isGlobalAdmin } from '@/lib/permissions';
import { planService, type Invoice, type PlanInfo, type SubscriptionInfo } from '@/services/planService';

const humanize = (feature: string) => {
  const s = feature.replace(/_/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const limitText = (n: number | null | undefined, unit = '') =>
  n === null || n === undefined || n < 0 ? 'Unlimited' : `${new Intl.NumberFormat().format(n)}${unit}`;
const money = (v: string | number | null | undefined, currency = 'USD') =>
  v === null || v === undefined ? '-' : new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(v));
const date = (v?: string | null) => (v ? new Date(v).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '-');

/** Plan & usage: current plan, usage against its limits, the available plans and invoices. */
const PlanUsage: React.FC = () => {
  const { user } = useAuth();
  const [plans, setPlans] = useState<PlanInfo[]>([]);
  const [info, setInfo] = useState<SubscriptionInfo | null>(null);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>('monthly');

  const load = useCallback(async () => {
    setState('loading');
    try {
      const [p, i, b] = await Promise.all([planService.getPlans(), planService.getSubscriptionInfo(), planService.getInvoices()]);
      setPlans(p);
      setInfo(i);
      setInvoices(b);
      if (i.subscription?.billing_cycle === 'yearly') setCycle('yearly');
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);

  useEffect(() => { document.title = 'Plan & usage | FlowTicket'; void load(); }, [load]);

  const sub = info?.subscription;

  return (
    <div className="page-wide space-y-8 py-2">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Plan & usage</h1>
        <p className="text-muted-foreground">Your organization's plan, what it includes and how much of it you are using.</p>
      </div>

      {state === 'loading' && (
        <div className="space-y-4" role="status" aria-live="polite" aria-label="Loading plan">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}

      {state === 'error' && (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
          <AlertCircle className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">Plan details could not be loaded.</p>
          <Button variant="outline" className="min-h-[44px]" onClick={() => void load()}>
            <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Try again
          </Button>
        </div>
      )}

      {state === 'ready' && info && (
        <>
          <PlanEnforcementNote enforced={info.planEnforcement} />
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center gap-3">
                <CardTitle className="text-xl">{info.planName}</CardTitle>
                {sub?.subscription_status && <Badge variant={sub.subscription_status === 'active' ? 'default' : 'secondary'} className="capitalize">{sub.subscription_status}</Badge>}
              </div>
              <CardDescription>
                {sub?.price ? `${money(sub.price)} per ${sub.billing_cycle === 'yearly' ? 'year' : 'month'}` : 'No price on record'}
                {sub?.end_date ? ` · renews ${date(sub.end_date)}` : ''}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
              <span>Plan changes are made by a platform administrator.</span>
              {isGlobalAdmin(user?.role) && (
                <Button asChild variant="outline" className="min-h-[44px]"><Link to="/tenant-management">Manage in Tenants</Link></Button>
              )}
            </CardContent>
          </Card>

          <section aria-labelledby="usage-heading" className="space-y-3">
            <h2 id="usage-heading" className="text-xl font-semibold">Usage</h2>
            <UsageDashboard />
          </section>

          <section aria-labelledby="plans-heading" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="plans-heading" className="text-xl font-semibold">Compare plans</h2>
              <ToggleGroup type="single" value={cycle} onValueChange={(v) => v && setCycle(v as 'monthly' | 'yearly')} aria-label="Billing cycle">
                <ToggleGroupItem value="monthly" className="min-h-[44px] px-4">Monthly</ToggleGroupItem>
                <ToggleGroupItem value="yearly" className="min-h-[44px] px-4">Yearly</ToggleGroupItem>
              </ToggleGroup>
            </div>
            {plans.length === 0 ? (
              <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">No plans are published yet.</p>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {plans.map((plan) => {
                  const current = plan.id === info.planId;
                  return (
                    <Card key={plan.id} className={current ? 'border-primary ring-1 ring-primary' : undefined}>
                      <CardHeader>
                        <div className="flex items-center justify-between gap-2">
                          <CardTitle className="text-lg">{plan.name}</CardTitle>
                          {current && <Badge>Current plan</Badge>}
                        </div>
                        <CardDescription>{plan.description}</CardDescription>
                        {plan.contact_sales ? (
                          <p className="pt-2 text-3xl font-semibold">Contact sales</p>
                        ) : (
                          <p className="pt-2 text-3xl font-semibold tabular-nums">
                            {money(cycle === 'yearly' ? plan.price_yearly : plan.price_monthly)}
                            <span className="ml-1 text-sm font-normal text-muted-foreground">/{cycle === 'yearly' ? 'year' : 'month'}</span>
                          </p>
                        )}
                      </CardHeader>
                      <CardContent className="space-y-4">
                        <dl className="grid grid-cols-2 gap-y-1 text-sm">
                          <dt className="text-muted-foreground">Users</dt><dd className="text-right font-medium">{limitText(plan.max_users)}</dd>
                          <dt className="text-muted-foreground">Storage</dt><dd className="text-right font-medium">{limitText(plan.max_storage_gb, ' GB')}</dd>
                          <dt className="text-muted-foreground">API calls</dt><dd className="text-right font-medium">{limitText(plan.max_api_calls_per_month)} / mo</dd>
                          <dt className="text-muted-foreground">Tickets</dt><dd className="text-right font-medium">{limitText(plan.max_tickets_per_month)}</dd>
                        </dl>
                        <ul className="space-y-1.5 text-sm">
                          {plan.included_features.map((f) => (
                            <li key={f} className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />{humanize(f)}</li>
                          ))}
                        </ul>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </section>

          <section aria-labelledby="invoices-heading" className="space-y-3">
            <h2 id="invoices-heading" className="text-xl font-semibold">Invoices</h2>
            {invoices.length === 0 ? (
              <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">No invoices yet.</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Invoice</TableHead><TableHead>Period</TableHead><TableHead>Due</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {invoices.map((inv) => (
                      <TableRow key={inv.id}>
                        <TableCell className="font-medium">{inv.invoice_number}</TableCell>
                        <TableCell>{date(inv.billing_period_start)} to {date(inv.billing_period_end)}</TableCell>
                        <TableCell>{date(inv.due_date)}</TableCell>
                        <TableCell><Badge variant={inv.status === 'paid' ? 'default' : 'secondary'} className="capitalize">{inv.status}</Badge></TableCell>
                        <TableCell className="text-right tabular-nums">{money(inv.total_amount, inv.currency)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};

export default PlanUsage;
