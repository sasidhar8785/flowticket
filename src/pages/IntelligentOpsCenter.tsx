import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Progress } from '@/components/ui/progress';
import { formatHours, formatMinutes } from '@/lib/format-metrics';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AlertTriangle, CheckCircle2, RefreshCw, Loader2, ArrowUpRight, ArrowDownRight, Minus, Search } from 'lucide-react';
import HeavyAnalyticsChart from '@/components/analytics/HeavyAnalyticsChart';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/components/common/appToast';
import { getErrorMessage } from '@/lib/form-errors';

// Shapes below mirror what the intelligent-ops-center service returns.
interface HealthScore {
  overall: number;
  components: {
    ticketVolume: number;
    responseTime: number; // computed from agent workload balance by the service
    resolution: number;
    slaCompliance: number;
    sentiment?: number | null; // from customer satisfaction answers; null when there is no feedback yet
  };
  sentimentSource?: 'csat' | 'ticket_sentiment' | null;
  sentimentSamples?: number;
  trend: 'improving' | 'stable' | 'declining';
  lastUpdated: string;
}

interface Anomaly {
  id: string;
  type: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  details?: Record<string, unknown>;
  detected_at: string;
  acknowledged?: boolean;
  acknowledged_at?: string | null;
}

interface Staffing {
  currentUtilization: number;
  openTickets: number;
  activeAgents: number;
  ticketsPerAgent: number;
  status: string;
  recommendations: Array<{ action: string; count: number; priority: string; reason: string }>;
}

interface Benchmark {
  status: 'ok' | 'insufficient_peers' | 'insufficient_data';
  message?: string;
  peers: number;
  your_metrics?: { total_tickets: number; avg_resolution_hours: number | null; sla_compliance_rate: number | null };
  peer_average?: { total_tickets: number | null; avg_resolution_hours: number | null; sla_compliance_rate: number | null };
  comparison?: { tickets_vs_avg: string; resolution_vs_avg: string | null; sla_vs_avg: string | null };
  better_than_percent?: { resolution_time: number | null; sla_compliance: number | null };
  privacy_note?: string;
}

interface PerformanceMetrics {
  ticket_metrics: { total_created: number; total_resolved: number; total_closed: number; resolution_rate: number; throughput: number };
  response_time: { average_minutes: number; median_minutes: number };
  resolution_time: { average_hours: number; median_hours: number };
  agent_performance: { active_agents: number; current_open_tickets: number; avg_tickets_per_agent: number; workload_status: string };
  current_state: { open_tickets: number };
  last_updated: string;
}

interface CapacityForecast {
  status?: 'insufficient_data';
  message?: string;
  forecast?: Array<{ date: string; predicted_tickets: number; confidence_interval: { lower: number; upper: number } }>;
  summary?: { average_daily_volume: number; trend_direction: 'increasing' | 'stable' | 'decreasing'; trend_percent: number; peak_forecast: number };
  capacity_planning?: { current_agents: number; recommended_agents: number; staffing_gap: number; recommendation: string };
}

interface IocDashboard {
  active_incidents: number;
  critical_incidents: number;
  capacity_status: { open_tickets: number; active_agents: number; tickets_per_agent: number; status: string };
}

interface CorrelationGroup {
  correlation_id: string;
  master_incident: string;
  related_incidents: string[];
  correlation_reason: string[];
  ticket_count: number;
  category?: string;
  priority?: string;
  recommendation: string;
}

interface Correlations {
  correlation_groups: CorrelationGroup[];
  total_correlated: number;
  uncorrelated_tickets: number;
}

interface EscalationAdvice {
  ticket_id: string;
  current_status: string;
  current_assignee?: string | null;
  duration_hours: number;
  escalation_recommended: boolean;
  escalation_level: number;
  escalation_reasons: string[];
  recommended_assignee?: { id: string; name: string; email: string } | null;
  previous_escalations: number;
}

interface ImpactAnalysis {
  incident_id: string;
  impact_score: number;
  impact_level: string;
  impact_factors: Array<{ factor: string; value: string | number; contribution: number | string }>;
  affected_assets: Array<{ id: string; name: string; type?: string; criticality?: string }>;
  recommendations: Array<{ priority: string; action: string }>;
}

const SEVERITY_STYLES: Record<string, string> = {
  critical: 'border-destructive/30 bg-destructive/10 text-destructive',
  high: 'border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400',
  medium: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  low: 'border-primary/30 bg-primary/10 text-primary',
};

const labelize = (value: string) => {
  const text = (value || '').replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const scoreTone = (score: number) =>
  score >= 80 ? 'text-emerald-600 dark:text-emerald-400' : score >= 50 ? 'text-amber-600 dark:text-amber-400' : 'text-destructive';

const summarizeDetails = (details?: Record<string, unknown>) =>
  details ? Object.entries(details).map(([key, value]) => `${labelize(key)}: ${String(value)}`).join(' · ') : '';

export default function IntelligentOpsCenter() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeframe, setTimeframe] = useState('30d');
  const [health, setHealth] = useState<HealthScore | null>(null);
  const [anomalies, setAnomalies] = useState<Anomaly[]>([]);
  const [capacity, setCapacity] = useState<CapacityForecast | null>(null);
  const [metrics, setMetrics] = useState<PerformanceMetrics | null>(null);
  const [dashboard, setDashboard] = useState<IocDashboard | null>(null);
  const [staffing, setStaffing] = useState<Staffing | null>(null);
  const [benchmark, setBenchmark] = useState<Benchmark | null>(null);
  const [acknowledging, setAcknowledging] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<string[]>([]);

  const [activeTab, setActiveTab] = useState('health');
  const [correlations, setCorrelations] = useState<Correlations | null>(null);
  const [correlating, setCorrelating] = useState(false);
  const [correlationError, setCorrelationError] = useState<string | null>(null);

  const [ticketId, setTicketId] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [escalation, setEscalation] = useState<EscalationAdvice | null>(null);
  const [impact, setImpact] = useState<ImpactAnalysis | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    // Each part loads on its own: one endpoint failing must not hide the others.
    const [healthRes, anomaliesRes, capacityRes, metricsRes, dashboardRes, staffingRes, benchmarkRes] = await Promise.allSettled([
      apiClient.get('/api/ioc/health-score', { params: { timeframe } }),
      apiClient.get('/api/ioc/anomalies', { params: { timeframe } }),
      apiClient.get('/api/ioc/capacity/forecast', { params: { periods: 7 } }),
      apiClient.get('/api/ioc/metrics/performance', { params: { timeframe } }),
      apiClient.get('/api/ioc/dashboard'),
      apiClient.get('/api/ioc/capacity/staffing'),
      apiClient.get('/api/ioc/benchmark', { params: { timeframe } }),
    ]);
    const value = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === 'fulfilled' ? r.value : null);
    const results = [healthRes, anomaliesRes, capacityRes, metricsRes, dashboardRes, staffingRes, benchmarkRes];

    if (results.every((r) => r.status === 'rejected')) {
      const reason = (healthRes as PromiseRejectedResult).reason;
      setError(reason instanceof Error ? reason.message : "Couldn't load operations data.");
    } else {
      setError(null);
      setHealth(value(healthRes) as HealthScore | null);
      const anomalyList = value(anomaliesRes);
      setAnomalies(Array.isArray(anomalyList) ? anomalyList : []);
      setCapacity(value(capacityRes) as CapacityForecast | null);
      setMetrics(value(metricsRes) as PerformanceMetrics | null);
      const dash = value(dashboardRes) as IocDashboard | null;
      setDashboard(dash);
      setStaffing(value(staffingRes) as Staffing | null);
      setBenchmark(value(benchmarkRes) as Benchmark | null);
      const labels = ['Health score', 'Unusual activity', 'Forecast', 'Performance', 'Incident counts', 'Staffing', 'Benchmark'];
      setUnavailable(labels.filter((_, i) => results[i].status === 'rejected'));
      if (isRefresh) toast.success('Operations data refreshed');
    }
    setLoading(false);
    setRefreshing(false);
  }, [timeframe]);

  useEffect(() => {
    load();
    const timer = setInterval(() => load(), 60000);
    return () => clearInterval(timer);
  }, [load]);

  const findRelated = useCallback(async () => {
    setCorrelating(true);
    setCorrelationError(null);
    try {
      setCorrelations(await apiClient.post<Correlations>('/api/ioc/correlate-incidents', { auto_detect: true }));
    } catch (err) {
      setCorrelationError(getErrorMessage(err, "Couldn't look for related tickets."));
    } finally {
      setCorrelating(false);
    }
  }, []);

  const checkTicket = async (idOverride?: string) => {
    const id = (idOverride ?? ticketId).trim();
    if (!id) return;
    setChecking(true);
    setCheckError(null);
    try {
      const [esc, imp] = await Promise.all([
        apiClient.post<EscalationAdvice>('/api/ioc/escalation-recommendation', { ticket_id: id }),
        apiClient.post<ImpactAnalysis>('/api/ioc/impact-analysis', { incident_id: id, include_cmdb: true }),
      ]);
      setEscalation(esc);
      setImpact(imp);
    } catch (err) {
      setEscalation(null);
      setImpact(null);
      setCheckError(err instanceof Error && err.message ? err.message : `Couldn't analyze ${id}. Check the ticket number.`);
    } finally {
      setChecking(false);
    }
  };

  const acknowledge = async (id: string) => {
    setAcknowledging(id);
    try {
      await apiClient.post(`/api/ioc/anomalies/${encodeURIComponent(id)}/acknowledge`);
      setAnomalies((prev) => prev.map((a) => (a.id === id ? { ...a, acknowledged: true, acknowledged_at: new Date().toISOString() } : a)));
      toast.success('Marked as seen');
    } catch (err) {
      toast.error("Couldn't mark it as seen", getErrorMessage(err, 'Try again.'));
    } finally {
      setAcknowledging(null);
    }
  };

  const openTicketCheck = (id: string) => {
    setTicketId(id);
    setActiveTab('check');
    void checkTicket(id);
  };

  const onTabChange = (tab: string) => {
    setActiveTab(tab);
    if (tab === 'incidents' && !correlations && !correlating) void findRelated();
  };

  const TrendIcon = ({ trend }: { trend: string }) =>
    trend === 'increasing' ? <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
    : trend === 'decreasing' ? <ArrowDownRight className="h-4 w-4" aria-hidden="true" />
    : <Minus className="h-4 w-4" aria-hidden="true" />;

  if (loading) {
    return (
      <div role="status" className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
        <span className="sr-only">Loading operations data</span>
      </div>
    );
  }

  const periodText = ({ '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days' } as Record<string, string>)[timeframe] ?? 'Last 30 days';

  const components = health
    ? [
        { name: 'Backlog', score: health.components.ticketVolume, hint: 'Open and critical tickets' },
        { name: 'Agent workload', score: health.components.responseTime, hint: 'Tickets per active agent' },
        { name: 'Resolution speed', score: health.components.resolution, hint: `Average time to resolve · ${periodText.toLowerCase()}` },
        { name: 'SLA compliance', score: health.components.slaCompliance, hint: `Resolution targets met · ${periodText.toLowerCase()}` },
        ...(typeof health.components.sentiment === 'number'
          ? [{
              name: 'Customer sentiment',
              score: health.components.sentiment,
              hint: `From ${health.sentimentSamples ?? 0} ${health.sentimentSource === 'csat' ? 'satisfaction answers' : 'scored tickets'} in this timeframe`,
            }]
          : []),
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Operations center</h1>
          <p className="text-muted-foreground">Ticket health, unusual activity and workload forecast, calculated from your tickets.</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={timeframe} onValueChange={setTimeframe}>
            <SelectTrigger aria-label="Timeframe" className="min-h-[44px] w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="24h">Last 24 hours</SelectItem>
              <SelectItem value="7d">Last 7 days</SelectItem>
              <SelectItem value="30d">Last 30 days</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" className="min-h-[44px]" onClick={() => load(true)} disabled={refreshing}>
            <RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {error ? (
        <Card>
          <CardContent className="space-y-3 py-8 text-center">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            <Button variant="outline" className="min-h-[44px]" onClick={() => load(true)}>Try again</Button>
          </CardContent>
        </Card>
      ) : (
        <>
          {unavailable.length > 0 && (
            <p className="text-sm text-muted-foreground" role="status">
              {unavailable.join(', ')} couldn't be loaded right now. The rest of the page is up to date.
            </p>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium">Health score</CardTitle>
              </CardHeader>
              <CardContent>
                <div className={`text-3xl font-semibold ${health ? scoreTone(health.overall) : ''}`}>
                  {health ? `${health.overall}%` : '—'}
                </div>
                {health && (
                  <>
                    <Progress value={health.overall} className="mt-3" aria-label="Health score" />
                    <p className="mt-2 text-xs text-muted-foreground">Trend: {labelize(health.trend)}</p>
                  </>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium">Open tickets</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-3xl font-semibold">{metrics?.current_state?.open_tickets ?? dashboard?.capacity_status.open_tickets ?? '—'}</div>
                <p className="text-xs text-muted-foreground">
                  Open now{metrics ? ` · ${metrics.agent_performance.avg_tickets_per_agent} per agent` : ''}
                  {dashboard ? ` · ${dashboard.critical_incidents} critical` : ''}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium">Resolution rate</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-3xl font-semibold">{metrics ? `${Math.round(metrics.ticket_metrics.resolution_rate)}%` : "—"}</div>
                <p className="text-xs text-muted-foreground">
                  {metrics ? `${metrics.ticket_metrics.total_resolved} of ${metrics.ticket_metrics.total_created} tickets created · ${periodText.toLowerCase()}` : ''}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium">Average time to resolve</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-3xl font-semibold">{metrics ? formatHours(metrics.resolution_time.average_hours) : '—'}</div>
                <p className="text-xs text-muted-foreground">
                  {metrics ? `Median ${formatHours(metrics.resolution_time.median_hours)} · ${periodText.toLowerCase()}` : ''}
                </p>
              </CardContent>
            </Card>
          </div>

          <Tabs value={activeTab} onValueChange={onTabChange} className="space-y-4">
            <TabsList className="h-auto flex-wrap">
              <TabsTrigger value="health" className="min-h-[44px]">Health</TabsTrigger>
              <TabsTrigger value="anomalies" className="min-h-[44px] gap-2">
                Unusual activity
                {anomalies.filter((a) => !a.acknowledged).length > 0 && <Badge variant="destructive">{anomalies.filter((a) => !a.acknowledged).length}</Badge>}
              </TabsTrigger>
              <TabsTrigger value="capacity" className="min-h-[44px]">Forecast</TabsTrigger>
              <TabsTrigger value="staffing" className="min-h-[44px]">Staffing</TabsTrigger>
              <TabsTrigger value="benchmark" className="min-h-[44px]">Benchmark</TabsTrigger>
              <TabsTrigger value="incidents" className="min-h-[44px]">Related incidents</TabsTrigger>
              <TabsTrigger value="check" className="min-h-[44px]">Ticket check</TabsTrigger>
            </TabsList>

            <TabsContent value="health">
              <Card>
                <CardHeader>
                  <CardTitle>What makes up the score</CardTitle>
                  <CardDescription>Each part is scored from 0 to 100 using your recent tickets.</CardDescription>
                </CardHeader>
                <CardContent>
                  {components.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">No health data is available yet.</p>
                  ) : (
                    <div className="space-y-4">
                      {components.map((component) => (
                        <div key={component.name} className="flex items-center justify-between gap-4 rounded-lg border p-4">
                          <div>
                            <p className="font-medium">{component.name}</p>
                            <p className="text-sm text-muted-foreground">{component.hint}</p>
                          </div>
                          <div className="w-32 text-right">
                            <p className={`font-semibold ${scoreTone(component.score)}`}>{component.score}%</p>
                            <Progress value={component.score} className="mt-1 h-2" aria-label={`${component.name} score`} />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {metrics && (
                    <dl className="mt-6 grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
                      <div><dt className="text-muted-foreground">Tickets created · {periodText.toLowerCase()}</dt><dd className="font-medium">{metrics.ticket_metrics.total_created}</dd></div>
                      <div><dt className="text-muted-foreground">Agents on the team</dt><dd className="font-medium">{metrics.agent_performance.active_agents}</dd></div>
                      <div><dt className="text-muted-foreground">Average first response</dt><dd className="font-medium">{formatMinutes(metrics.response_time.average_minutes)}</dd></div>
                      <div><dt className="text-muted-foreground">Workload</dt><dd className="font-medium capitalize">{metrics.agent_performance.workload_status}</dd></div>
                    </dl>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="anomalies">
              <Card>
                <CardHeader>
                  <CardTitle>Unusual activity</CardTitle>
                  <CardDescription>Ticket volume or response times that differ sharply from the recent average.</CardDescription>
                </CardHeader>
                <CardContent>
                  {anomalies.length === 0 ? (
                    <div className="py-8 text-center text-muted-foreground">
                      <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      <p>Nothing unusual in this timeframe.</p>
                    </div>
                  ) : (
                    <ul className="space-y-3">
                      {anomalies.map((anomaly) => (
                        <li key={anomaly.id} className="flex items-start justify-between gap-4 rounded-lg border p-4">
                          <div className="flex items-start gap-3">
                            <AlertTriangle className="mt-0.5 h-5 w-5 text-muted-foreground" aria-hidden="true" />
                            <div>
                              <p className="font-medium">{anomaly.description}</p>
                              <p className="mt-1 text-sm text-muted-foreground">{labelize(anomaly.type)} · {new Date(anomaly.detected_at).toLocaleString()}</p>
                              {anomaly.details && <p className="mt-1 text-sm text-muted-foreground">{summarizeDetails(anomaly.details)}</p>}
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-2">
                            <Badge variant="outline" className={SEVERITY_STYLES[anomaly.severity] || 'bg-muted text-muted-foreground'}>
                              {labelize(anomaly.severity)}
                            </Badge>
                            {anomaly.acknowledged ? (
                              <span className="flex items-center gap-1 text-xs text-muted-foreground"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />Seen</span>
                            ) : (
                              <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => void acknowledge(anomaly.id)} disabled={acknowledging === anomaly.id}>
                                {acknowledging === anomaly.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                                Mark as seen
                              </Button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="capacity">
              <Card>
                <CardHeader>
                  <CardTitle>Ticket volume forecast</CardTitle>
                  <CardDescription>
                    A simple projection from the last 90 days of ticket volume. It assumes one agent handles about 10 tickets per day.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  {!capacity?.forecast ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                      {capacity?.message || 'There is not enough ticket history to forecast yet. At least 14 days of data is needed.'}
                    </p>
                  ) : (
                    <>
                      {capacity.summary && (
                        <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
                          <div><dt className="text-muted-foreground">Average per day</dt><dd className="text-lg font-semibold">{capacity.summary.average_daily_volume}</dd></div>
                          <div>
                            <dt className="text-muted-foreground">Trend</dt>
                            <dd className="flex items-center gap-1 text-lg font-semibold capitalize">
                              <TrendIcon trend={capacity.summary.trend_direction} />
                              {capacity.summary.trend_direction} ({capacity.summary.trend_percent}%)
                            </dd>
                          </div>
                          <div><dt className="text-muted-foreground">Peak day forecast</dt><dd className="text-lg font-semibold">{capacity.summary.peak_forecast}</dd></div>
                          {capacity.capacity_planning && (
                            <div><dt className="text-muted-foreground">Agents now / suggested</dt><dd className="text-lg font-semibold">{capacity.capacity_planning.current_agents} / {capacity.capacity_planning.recommended_agents}</dd></div>
                          )}
                        </dl>
                      )}
                      {capacity.capacity_planning && (
                        <p className="rounded-lg border bg-muted/50 p-3 text-sm">{capacity.capacity_planning.recommendation}</p>
                      )}
                      <HeavyAnalyticsChart
                        type="line"
                        height={240}
                        labels={capacity.forecast.map((d) => new Date(d.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}
                        series={[
                          { name: 'Expected', data: capacity.forecast.map((d) => d.predicted_tickets) },
                          { name: 'Low', data: capacity.forecast.map((d) => d.confidence_interval.lower) },
                          { name: 'High', data: capacity.forecast.map((d) => d.confidence_interval.upper) },
                        ]}
                      />
                      <div className="overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Date</TableHead>
                              <TableHead className="text-right">Expected tickets</TableHead>
                              <TableHead className="text-right">Likely range</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {capacity.forecast.map((day) => (
                              <TableRow key={day.date}>
                                <TableCell>{new Date(day.date).toLocaleDateString()}</TableCell>
                                <TableCell className="text-right">{day.predicted_tickets}</TableCell>
                                <TableCell className="text-right">{day.confidence_interval.lower} to {day.confidence_interval.upper}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="staffing">
              <Card>
                <CardHeader>
                  <CardTitle>Staffing</CardTitle>
                  <CardDescription>Current workload per agent and what the forecast suggests.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {!staffing ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">Staffing data isn't available right now.</p>
                  ) : (
                    <>
                      <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
                        <div><dt className="text-muted-foreground">Open tickets</dt><dd className="text-lg font-semibold">{staffing.openTickets}</dd></div>
                        <div><dt className="text-muted-foreground">Agents working on tickets</dt><dd className="text-lg font-semibold">{staffing.activeAgents}</dd></div>
                        <div><dt className="text-muted-foreground">Open per agent</dt><dd className="text-lg font-semibold">{staffing.ticketsPerAgent}</dd></div>
                        <div><dt className="text-muted-foreground">Workload</dt><dd className="text-lg font-semibold capitalize">{staffing.status}</dd></div>
                      </dl>
                      <div>
                        <div className="mb-1 flex justify-between text-sm"><span>Utilization</span><span>{staffing.currentUtilization}%</span></div>
                        <Progress value={Math.min(100, staffing.currentUtilization)} className="h-2" aria-label="Utilization" />
                        <p className="mt-1 text-xs text-muted-foreground">100% is the point where the workload counts as overloaded (15 open tickets per agent).</p>
                      </div>
                      {staffing.recommendations.length === 0 ? (
                        <p className="rounded-lg border bg-muted/50 p-3 text-sm">No staffing changes suggested.</p>
                      ) : (
                        <ul className="space-y-2">
                          {staffing.recommendations.map((r) => (
                            <li key={r.action} className="flex items-start justify-between gap-3 rounded-lg border p-3 text-sm">
                              <span>{r.reason}</span>
                              <Badge variant="outline" className={SEVERITY_STYLES[r.priority === 'high' ? 'high' : r.priority === 'medium' ? 'medium' : 'low']}>{labelize(r.priority)}</Badge>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="benchmark">
              <Card>
                <CardHeader>
                  <CardTitle>Benchmark</CardTitle>
                  <CardDescription>How you compare with other organizations on this server, using anonymous averages.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {!benchmark ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">The benchmark isn't available right now.</p>
                  ) : benchmark.status !== 'ok' ? (
                    <div className="space-y-3">
                      <p className="rounded-lg border bg-muted/50 p-3 text-sm">{benchmark.message}</p>
                      {benchmark.your_metrics && (
                        <dl className="grid grid-cols-3 gap-4 text-sm">
                          <div><dt className="text-muted-foreground">Your tickets</dt><dd className="text-lg font-semibold">{benchmark.your_metrics.total_tickets}</dd></div>
                          <div><dt className="text-muted-foreground">Hours to resolve</dt><dd className="text-lg font-semibold">{benchmark.your_metrics.avg_resolution_hours ?? '—'}</dd></div>
                          <div><dt className="text-muted-foreground">SLA compliance</dt><dd className="text-lg font-semibold">{benchmark.your_metrics.sla_compliance_rate ?? '—'}%</dd></div>
                        </dl>
                      )}
                    </div>
                  ) : (
                    <>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Measure</TableHead>
                            <TableHead className="text-right">You</TableHead>
                            <TableHead className="text-right">Average of {benchmark.peers} others</TableHead>
                            <TableHead className="text-right">Better than</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          <TableRow>
                            <TableCell>Tickets in the period</TableCell>
                            <TableCell className="text-right">{benchmark.your_metrics?.total_tickets}</TableCell>
                            <TableCell className="text-right">{benchmark.peer_average?.total_tickets ?? '—'}</TableCell>
                            <TableCell className="text-right">—</TableCell>
                          </TableRow>
                          <TableRow>
                            <TableCell>Hours to resolve</TableCell>
                            <TableCell className="text-right">{benchmark.your_metrics?.avg_resolution_hours ?? '—'}</TableCell>
                            <TableCell className="text-right">{benchmark.peer_average?.avg_resolution_hours ?? '—'}</TableCell>
                            <TableCell className="text-right">{benchmark.better_than_percent?.resolution_time ?? '—'}{benchmark.better_than_percent?.resolution_time != null ? '%' : ''}</TableCell>
                          </TableRow>
                          <TableRow>
                            <TableCell>SLA compliance</TableCell>
                            <TableCell className="text-right">{benchmark.your_metrics?.sla_compliance_rate ?? '—'}%</TableCell>
                            <TableCell className="text-right">{benchmark.peer_average?.sla_compliance_rate ?? '—'}%</TableCell>
                            <TableCell className="text-right">{benchmark.better_than_percent?.sla_compliance ?? '—'}{benchmark.better_than_percent?.sla_compliance != null ? '%' : ''}</TableCell>
                          </TableRow>
                        </TableBody>
                      </Table>
                      {benchmark.privacy_note && <p className="text-xs text-muted-foreground">{benchmark.privacy_note}</p>}
                    </>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="incidents">
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <CardTitle>Related incidents</CardTitle>
                      <CardDescription>
                        Open tickets from the last 24 hours that look like the same problem: same category and priority, service, error code or similar titles.
                      </CardDescription>
                    </div>
                    <Button variant="outline" className="min-h-[44px]" onClick={() => void findRelated()} disabled={correlating}>
                      <RefreshCw className={`mr-2 h-4 w-4 ${correlating ? 'animate-spin' : ''}`} aria-hidden="true" />
                      Look again
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  {correlationError ? (
                    <div className="space-y-2 py-4 text-center">
                      <p role="alert" className="text-sm text-destructive">{correlationError}</p>
                      <Button variant="outline" className="min-h-[44px]" onClick={() => void findRelated()}>Try again</Button>
                    </div>
                  ) : correlating && !correlations ? (
                    <div role="status" className="flex items-center justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-primary" aria-hidden="true" /><span className="sr-only">Looking for related tickets</span></div>
                  ) : !correlations || correlations.correlation_groups.length === 0 ? (
                    <div className="py-8 text-center text-muted-foreground">
                      <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      <p>No groups of related tickets right now.</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <p className="text-sm text-muted-foreground">
                        {correlations.total_correlated} tickets in {correlations.correlation_groups.length} groups. {correlations.uncorrelated_tickets} recent tickets are on their own.
                      </p>
                      <ul className="space-y-3">
                        {correlations.correlation_groups.map((group) => (
                          <li key={group.correlation_id} className="space-y-2 rounded-lg border p-4">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">{group.ticket_count} related tickets</span>
                              {group.category && <Badge variant="secondary">{group.category}</Badge>}
                              {group.priority && <Badge variant="outline" className={SEVERITY_STYLES[group.priority] || ''}>{labelize(group.priority)}</Badge>}
                              {group.correlation_reason.map((reason) => <Badge key={reason} variant="outline">{labelize(reason)}</Badge>)}
                            </div>
                            <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                              {[group.master_incident, ...group.related_incidents].map((id) => (
                                <span key={id} className="inline-flex items-center gap-1">
                                  <Link to={`/tickets/${encodeURIComponent(id)}`} className="font-mono underline underline-offset-4">{id}</Link>
                                  <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={() => openTicketCheck(id)}>Check</Button>
                                </span>
                              ))}
                            </p>
                            <p className="text-sm text-muted-foreground">{group.recommendation}</p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="check">
              <Card>
                <CardHeader>
                  <CardTitle>Ticket check</CardTitle>
                  <CardDescription>See whether a ticket should be escalated and how much of the business it affects.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  <form
                    className="flex flex-wrap items-end gap-3"
                    onSubmit={(e) => { e.preventDefault(); void checkTicket(); }}
                  >
                    <div className="space-y-2">
                      <Label htmlFor="ioc-ticket-id">Ticket number</Label>
                      <Input id="ioc-ticket-id" value={ticketId} onChange={(e) => setTicketId(e.target.value)} placeholder="For example TICK-0001" className="min-h-[44px] w-64" />
                    </div>
                    <Button type="submit" className="min-h-[44px]" disabled={checking || !ticketId.trim()}>
                      {checking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="mr-2 h-4 w-4" aria-hidden="true" />}
                      Analyze
                    </Button>
                  </form>
                  {checkError && <p role="alert" className="text-sm text-destructive">{checkError}</p>}
                  {escalation && impact && (
                    <div className="grid gap-4 lg:grid-cols-2">
                      <section aria-label="Escalation" className="space-y-3 rounded-lg border p-4">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="font-medium">Escalation</h3>
                          <Badge variant="outline" className={escalation.escalation_recommended ? SEVERITY_STYLES.high : SEVERITY_STYLES.low}>
                            {escalation.escalation_recommended ? `Escalate to level ${escalation.escalation_level}` : 'No escalation needed'}
                          </Badge>
                        </div>
                        <p className="text-sm text-muted-foreground">
                          <Link to={`/tickets/${encodeURIComponent(escalation.ticket_id)}`} className="underline underline-offset-4">{escalation.ticket_id}</Link>
                          {' '}is {labelize(escalation.current_status).toLowerCase()}, open for {escalation.duration_hours} h, assigned to {escalation.current_assignee || 'nobody'}.
                        </p>
                        {escalation.escalation_reasons.length > 0 && (
                          <ul className="list-disc space-y-1 pl-5 text-sm">{escalation.escalation_reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                        )}
                        {escalation.recommended_assignee && (
                          <p className="text-sm">Suggested owner: <span className="font-medium">{escalation.recommended_assignee.name}</span></p>
                        )}
                        <p className="text-xs text-muted-foreground">Earlier escalations: {escalation.previous_escalations}</p>
                      </section>
                      <section aria-label="Impact" className="space-y-3 rounded-lg border p-4">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="font-medium">Impact</h3>
                          <Badge variant="outline" className={SEVERITY_STYLES[impact.impact_level] || ''}>{labelize(impact.impact_level)}</Badge>
                        </div>
                        <div>
                          <p className="text-sm text-muted-foreground">Impact score</p>
                          <p className="text-2xl font-semibold">{impact.impact_score} / 100</p>
                          <Progress value={impact.impact_score} className="mt-2 h-2" aria-label="Impact score" />
                        </div>
                        {impact.impact_factors.length > 0 && (
                          <ul className="space-y-1 text-sm">
                            {impact.impact_factors.map((f) => (
                              <li key={f.factor} className="flex justify-between gap-2">
                                <span>{labelize(f.factor)}: {String(f.value)}</span>
                                <span className="text-muted-foreground">{typeof f.contribution === 'number' ? `+${f.contribution}` : labelize(String(f.contribution))}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {impact.affected_assets.length > 0 && (
                          <div>
                            <p className="text-sm text-muted-foreground">Affected assets</p>
                            <ul className="mt-1 flex flex-wrap gap-2">
                              {impact.affected_assets.map((a) => <li key={a.id}><Badge variant="secondary">{a.name}{a.criticality ? ` · ${a.criticality}` : ''}</Badge></li>)}
                            </ul>
                          </div>
                        )}
                        {impact.recommendations.length > 0 && (
                          <ul className="list-disc space-y-1 pl-5 text-sm">{impact.recommendations.map((r) => <li key={r.action}>{r.action}</li>)}</ul>
                        )}
                      </section>
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
