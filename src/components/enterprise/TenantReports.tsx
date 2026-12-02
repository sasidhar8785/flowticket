import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { formatHours } from '@/lib/format-metrics';
import { AlertCircle, Download, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from '@/components/common/appToast';
import { platformService, type TenantReportDetail, type TenantReportRow } from '@/services/platformService';
import { getErrorMessage } from '@/lib/form-errors';

const nf = new Intl.NumberFormat();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
const dateText = (v?: string | null) => (v ? new Date(v).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'No activity yet');
const limit = (n: number | null | undefined) => (n === null || n === undefined || n < 0 ? 'Unlimited' : nf.format(n));
const monthLabel = (ym: string) => new Date(`${ym}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Spreadsheet formula injection: tenant names are user supplied.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

function exportCsv(rows: TenantReportRow[]) {
  const header = ['Tenant', 'Domain', 'Plan', 'Status', 'Users', 'Max users', 'Tickets total', 'Tickets last 30 days', 'Open tickets', 'Resolved last 30 days', 'Avg resolution last 30 days (hours)', 'Missed SLA targets last 30 days', 'Activity events this month', 'Last activity'];
  const lines = rows.map((r) => [r.name, r.domain, r.plan, r.active ? 'Active' : 'Suspended', r.users, r.maxUsers ?? '', r.ticketsTotal, r.tickets30d, r.ticketsOpen, r.resolved30d, r.avgResolutionHours ?? '', r.slaBreaches, r.activityEventsMonth, r.lastActivity ?? '']);
  const blob = new Blob([[header, ...lines].map((l) => l.map(csvCell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tenant-report-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const Bars: React.FC<{ title: string; rows: Array<{ label: string; count: number }> }> = ({ title, rows }) => {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">{title}</h4>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">No data.</p> : (
        <ul className="space-y-1.5">
          {rows.map((r) => (
            <li key={r.label} className="flex items-center gap-2 text-sm">
              <span className="w-28 shrink-0 truncate text-muted-foreground">{r.label}</span>
              <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-primary" style={{ width: `${(r.count / max) * 100}%` }} /></span>
              <span className="w-10 text-right tabular-nums">{nf.format(r.count)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/** Enterprise tenants > Reports: usage and ticket numbers per tenant, straight from the database. */
export const TenantReports: React.FC = () => {
  const [rows, setRows] = useState<TenantReportRow[]>([]);
  const [generatedAt, setGeneratedAt] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [detail, setDetail] = useState<TenantReportDetail | null>(null);
  const [detailState, setDetailState] = useState<'closed' | 'loading' | 'ready' | 'error'>('closed');

  const load = useCallback(async () => {
    setState('loading');
    try {
      const r = await platformService.getTenantReports();
      setRows(r.tenants);
      setGeneratedAt(r.generatedAt);
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const open = async (id: string) => {
    setDetail(null);
    setDetailState('loading');
    try {
      setDetail(await platformService.getTenantReport(id));
      setDetailState('ready');
    } catch (e) {
      setDetailState('error');
      toast.error("Couldn't load the tenant report", getErrorMessage(e, 'Try again.'));
    }
  };

  const totals = useMemo(() => rows.reduce((t, r) => ({
    users: t.users + r.users, tickets: t.tickets + r.ticketsTotal, tickets30d: t.tickets30d + r.tickets30d, open: t.open + r.ticketsOpen,
  }), { users: 0, tickets: 0, tickets30d: 0, open: 0 }), [rows]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Tenant report</h2>
          <p className="text-sm text-muted-foreground">Usage and ticket activity per tenant{generatedAt ? `, generated ${new Date(generatedAt).toLocaleTimeString()}` : ''}.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" className="min-h-[44px] gap-2" onClick={() => void load()} disabled={state === 'loading'}>
            <RefreshCw className={`h-4 w-4 ${state === 'loading' ? 'animate-spin' : ''}`} aria-hidden="true" />Refresh
          </Button>
          <Button className="min-h-[44px] gap-2" disabled={rows.length === 0} onClick={() => exportCsv(rows)}>
            <Download className="h-4 w-4" aria-hidden="true" />Export CSV
          </Button>
        </div>
      </div>

      {state === 'loading' && <div className="space-y-3" aria-busy="true"><Skeleton className="h-20 w-full" /><Skeleton className="h-64 w-full" /></div>}
      {state === 'error' && (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
          <AlertCircle className="h-8 w-8 text-destructive" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">The report could not be loaded.</p>
          <Button variant="outline" className="min-h-[44px]" onClick={() => void load()}>Try again</Button>
        </div>
      )}
      {state === 'ready' && (rows.length === 0 ? (
        <p className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">No tenants yet.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[['Users', totals.users], ['Tickets', totals.tickets], ['Tickets, last 30 days', totals.tickets30d], ['Open tickets now', totals.open]].map(([label, value]) => (
              <Card key={label as string}><CardContent className="pt-6"><p className="text-2xl font-semibold tabular-nums">{nf.format(value as number)}</p><p className="text-xs text-muted-foreground">{label}</p></CardContent></Card>
            ))}
          </div>
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tenant</TableHead><TableHead>Plan</TableHead>
                  <TableHead className="text-right">Users</TableHead><TableHead className="text-right">Tickets</TableHead>
                  <TableHead className="text-right">Last 30 days</TableHead><TableHead className="text-right">Open now</TableHead>
                  <TableHead className="text-right">Avg resolution, 30 days</TableHead><TableHead className="text-right">Missed SLA targets, 30 days</TableHead>
                  <TableHead>Last activity</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id} className="cursor-pointer" onClick={() => void open(r.id)}>
                    <TableCell>
                      <button type="button" className="min-h-[44px] text-left font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={(e) => { e.stopPropagation(); void open(r.id); }}>
                        {r.name}
                      </button>
                      <div className="text-xs text-muted-foreground">{r.domain}{r.active ? '' : ' (suspended)'}</div>
                    </TableCell>
                    <TableCell><Badge variant="outline" className="capitalize">{r.plan}</Badge></TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">{nf.format(r.users)}<span className="text-muted-foreground"> / {limit(r.maxUsers)}</span></TableCell>
                    <TableCell className="text-right tabular-nums">{nf.format(r.ticketsTotal)}</TableCell>
                    <TableCell className="text-right tabular-nums">{nf.format(r.tickets30d)}</TableCell>
                    <TableCell className="text-right tabular-nums">{nf.format(r.ticketsOpen)}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.avgResolutionHours === null ? '-' : formatHours(r.avgResolutionHours)}</TableCell>
                    <TableCell className="text-right tabular-nums">{nf.format(r.slaBreaches)}</TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{dateText(r.lastActivity)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      ))}

      <Dialog open={detailState !== 'closed'} onOpenChange={(o) => { if (!o) setDetailState('closed'); }}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{detail?.tenant.name || 'Tenant report'}</DialogTitle>
            <DialogDescription>{detail ? `${detail.tenant.domain}, ${cap(detail.tenant.plan)} plan, created ${dateText(detail.tenant.createdAt)}` : 'Loading the report'}</DialogDescription>
          </DialogHeader>
          {detailState === 'loading' && <Skeleton className="h-64 w-full" aria-busy="true" />}
          {detailState === 'error' && <p role="alert" className="py-8 text-center text-sm text-muted-foreground">The report could not be loaded.</p>}
          {detailState === 'ready' && detail && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['Users', detail.tenant.users], ['Tickets', detail.tenant.ticketsTotal],
                  ['Resolved, last 30 days', detail.tenant.resolved30d], ['Missed SLA targets, last 30 days', detail.tenant.slaBreaches],
                ].map(([l, v]) => (
                  <Card key={l as string}><CardHeader className="pb-1"><CardDescription>{l}</CardDescription></CardHeader><CardContent><p className="text-xl font-semibold tabular-nums">{nf.format(v as number)}</p></CardContent></Card>
                ))}
              </div>
              <div className="grid gap-6 md:grid-cols-2">
                <Bars title="Tickets by status" rows={detail.byStatus.map((s) => ({ label: cap(s.status), count: s.count }))} />
                <Bars title="Tickets by priority" rows={detail.byPriority.map((s) => ({ label: cap(s.priority), count: s.count }))} />
                <Bars title="Created, last 6 months" rows={detail.monthly.map((m) => ({ label: monthLabel(m.month), count: m.created }))} />
                <Bars title="Members by role" rows={detail.membersByRole.map((m) => ({ label: cap(m.role), count: m.count }))} />
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default TenantReports;
