import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { formatHours } from '@/lib/format-metrics';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Download, RefreshCw } from 'lucide-react';
import { advancedAnalyticsService, type AdvancedDashboard, type AnalyticsRange } from '@/services/advancedAnalyticsService';
import { toast } from '@/components/common/appToast';
import { getErrorMessage } from '@/lib/form-errors';

export interface MetricCardData {
  id: string;
  label: string;
  value: string;
  hint?: string;
}

export const RANGE_OPTIONS: Array<{ value: AnalyticsRange; label: string }> = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
];

const hours = (value: number | null | undefined) => {
  const n = Number(value) || 0;
  if (n <= 0) return 'No data yet';
  return formatHours(n);
};

/** Key figures of the selected period, straight from the advanced analytics service (no estimates, no comparisons it cannot compute). */
export function metricsFromDashboard(d: AdvancedDashboard): MetricCardData[] {
  const noTickets = d.summary.total_tickets === 0;
  return [
    { id: 'total', label: 'Tickets created', value: String(d.summary.total_tickets) },
    { id: 'open', label: 'Still open', value: String(d.tickets.open + d.tickets.in_progress + (d.tickets.waiting ?? 0)), hint: `Open, in progress or waiting · ${d.tickets.critical} critical, ${d.tickets.high} high priority` },
    { id: 'resolved', label: 'Resolved or closed', value: String(d.tickets.resolved) },
    { id: 'rate', label: 'Resolution rate', value: noTickets ? 'No data yet' : `${Math.round(d.performance.resolution_rate * 100)}%` },
    { id: 'response', label: 'Average first response', value: hours(d.performance.avg_response_time) },
    { id: 'resolution', label: 'Average resolution time', value: hours(d.performance.avg_resolution_hours) },
    { id: 'sla', label: 'SLA compliance', value: d.sla.total === 0 ? 'No data yet' : `${d.sla.compliance_rate}%`, hint: `Resolution targets met · ${d.sla.breached} of ${d.sla.total} tracked tickets missed` },
    { id: 'users', label: 'Active people', value: String(d.users.active_users), hint: `of ${d.users.total_users} in your organization` },
  ];
}

export const MetricCard = memo(function MetricCard({ metric }: { metric: MetricCardData }) {
  return (
    <Card>
      <CardContent className="space-y-1 p-4">
        <p className="text-sm font-medium text-muted-foreground">{metric.label}</p>
        <p className="text-2xl font-semibold tracking-tight">{metric.value}</p>
        {metric.hint && <p className="text-xs text-muted-foreground">{metric.hint}</p>}
      </CardContent>
    </Card>
  );
});

interface AnalyticsDashboardProps {
  title?: string;
  /** Ready-made cards. Without them the component loads the figures itself. */
  metrics?: MetricCardData[];
  /** Controlled mode: the parent owns the range and the data (see AdvancedAnalyticsDashboard). */
  range?: AnalyticsRange;
  onRangeChange?: (range: AnalyticsRange) => void;
  data?: AdvancedDashboard | null;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
}

function downloadCsv(rows: MetricCardData[], range: string) {
  const escape = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const csv = ['Metric,Value,Note', ...rows.map((r) => [r.label, r.value, r.hint ?? ''].map(escape).join(','))].join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `key-figures-${range}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const AnalyticsDashboard = memo(function AnalyticsDashboard(props: AnalyticsDashboardProps) {
  const { title = 'Key figures', metrics } = props;
  const controlled = props.data !== undefined || props.onRangeChange !== undefined;

  const [ownRange, setOwnRange] = useState<AnalyticsRange>('7d');
  const [ownData, setOwnData] = useState<AdvancedDashboard | null>(null);
  const [ownLoading, setOwnLoading] = useState(!metrics && !controlled);
  const [ownError, setOwnError] = useState<string | null>(null);

  const range = props.range ?? ownRange;

  const load = useCallback(async () => {
    setOwnLoading(true);
    setOwnError(null);
    try {
      setOwnData(await advancedAnalyticsService.getDashboard(ownRange));
    } catch (e) {
      setOwnError(getErrorMessage(e, "The figures couldn't be loaded."));
    } finally {
      setOwnLoading(false);
    }
  }, [ownRange]);

  useEffect(() => {
    if (!metrics && !controlled) void load();
  }, [metrics, controlled, load]);

  const data = controlled ? props.data : ownData;
  const loading = controlled ? props.loading : ownLoading;
  const error = controlled ? props.error : ownError;
  const cards = useMemo(() => metrics ?? (data ? metricsFromDashboard(data) : []), [metrics, data]);

  const changeRange = (value: string) => {
    if (props.onRangeChange) props.onRangeChange(value as AnalyticsRange);
    else setOwnRange(value as AnalyticsRange);
  };
  const refresh = props.onRefresh ?? load;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>{title}</CardTitle>
            <CardDescription>Figures for tickets created in the selected period.</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!metrics && (
              <Select value={range} onValueChange={changeRange}>
                <SelectTrigger aria-label="Time range" className="min-h-[44px] w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RANGE_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            <Button variant="outline" className="min-h-[44px]" onClick={refresh} disabled={loading}>
              <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </Button>
            <Button
              variant="outline"
              className="min-h-[44px]"
              disabled={cards.length === 0}
              onClick={() => { downloadCsv(cards, range); toast.success('Key figures downloaded'); }}
            >
              <Download className="mr-2 h-4 w-4" aria-hidden="true" />
              Export CSV
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {error ? (
          <div className="space-y-3 py-6 text-center">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            <Button variant="outline" className="min-h-[44px]" onClick={refresh}>Try again</Button>
          </div>
        ) : loading && cards.length === 0 ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" role="status" aria-label="Loading key figures">
            {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-24 w-full" />)}
          </div>
        ) : cards.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">There are no figures for this period yet.</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {cards.map((metric) => <MetricCard key={metric.id} metric={metric} />)}
          </div>
        )}
      </CardContent>
    </Card>
  );
});

export default AnalyticsDashboard;
