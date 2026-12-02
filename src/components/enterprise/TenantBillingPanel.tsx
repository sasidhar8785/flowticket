import React, { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { apiClient } from '@/lib/api-client';
import type { Invoice } from '@/services/planService';

const money = (v: string | number | null | undefined, currency = 'USD') =>
  v === null || v === undefined || v === '' ? '-' : new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(v));
const day = (v?: string | null) => (v ? new Date(v).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '-');

export interface BillingSubscription {
  plan_name?: string; status?: string; price_per_month?: number | string; billing_cycle?: string; next_billing_date?: string; is_trial?: boolean;
}

/** Billing tab of the tenant dialog: subscription summary and invoices (GET /tenant/billing for that tenant). */
export const TenantBillingPanel: React.FC<{ tenantId: string; planName: string; customPricing?: boolean; subscription?: BillingSubscription | null }> = ({ tenantId, planName, customPricing, subscription }) => {
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    setInvoices(null);
    setError(false);
    apiClient.request('/api/tenant/billing', { headers: { 'X-Tenant-ID': tenantId } })
      .then((r) => { if (active) setInvoices(Array.isArray(r) ? r : (r?.data ?? [])); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [tenantId]);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Subscription</CardTitle>
          <CardDescription>Current plan and billing details</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-3 text-sm">
            <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Plan</dt><dd className="font-medium">{planName}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Status</dt><dd><Badge variant={subscription?.status === 'active' ? 'default' : 'secondary'} className="capitalize">{subscription?.status || 'No subscription'}</Badge></dd></div>
            <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Monthly price</dt><dd className="font-medium tabular-nums">{customPricing ? 'Custom pricing' : subscription ? (Number(subscription.price_per_month) ? money(subscription.price_per_month) : 'No charge') : '-'}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Billing cycle</dt><dd className="capitalize">{subscription?.billing_cycle || '-'}</dd></div>
            {subscription?.next_billing_date && <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Next billing</dt><dd>{day(subscription.next_billing_date)}</dd></div>}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Invoices</CardTitle></CardHeader>
        <CardContent>
          {error ? (
            <p role="alert" className="py-6 text-center text-sm text-muted-foreground">Invoices could not be loaded.</p>
          ) : invoices === null ? (
            <Skeleton className="h-24 w-full" aria-busy="true" />
          ) : invoices.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No invoices yet.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader><TableRow><TableHead>Invoice</TableHead><TableHead>Period</TableHead><TableHead>Due</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
                <TableBody>
                  {invoices.map((inv) => (
                    <TableRow key={inv.id}>
                      <TableCell className="font-medium">{inv.invoice_number}</TableCell>
                      <TableCell>{day(inv.billing_period_start)} to {day(inv.billing_period_end)}</TableCell>
                      <TableCell>{day(inv.due_date)}</TableCell>
                      <TableCell><Badge variant={inv.status === 'paid' ? 'default' : 'secondary'} className="capitalize">{inv.status}</Badge></TableCell>
                      <TableCell className="text-right tabular-nums">{money(inv.total_amount, inv.currency)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
      <Button asChild variant="outline" className="min-h-[44px]"><Link to="/admin?tab=subscriptions">Manage plans in Admin</Link></Button>
    </div>
  );
};

export default TenantBillingPanel;
