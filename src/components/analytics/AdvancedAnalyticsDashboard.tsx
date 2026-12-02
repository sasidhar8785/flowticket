import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertTriangle, Loader2, Radio, TrendingDown, TrendingUp } from 'lucide-react';
import AnalyticsDashboard from '@/components/analytics/AnalyticsDashboard';
import HeavyAnalyticsChart from '@/components/analytics/HeavyAnalyticsChart';
import {
  advancedAnalyticsService,
  METRIC_OPTIONS,
  type AdvancedDashboard,
  type AnalyticsRange,
  type AnomalyResult,
  type ChartResult,
  type ChartType,
  type ForecastResult,
  type LiveMetrics,
} from '@/services/advancedAnalyticsService';
import { ANALYTICS_SOCKET_PATH, ANALYTICS_WEBSOCKET_URL } from '@/lib/websocket-url';

const TOKEN_KEY = (import.meta.env.VITE_JWT_STORAGE_KEY as string | undefined) || 'flowticket_auth_token';

const shortDate = (label: string) => {
  const d = new Date(label);
  return Number.isNaN(d.getTime()) ? label : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const trendLabel = (period: string, range: AnalyticsRange) => {
  const d = new Date(period);
  if (Number.isNaN(d.getTime())) return period;
  return range === '24h'
    ? d.toLocaleTimeString(undefined, { hour: 'numeric' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const metricLabel = (value: string) => METRIC_OPTIONS.find((m) => m.value === value)?.label ?? value;
const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

type LiveState = 'off' | 'connecting' | 'live' | 'unavailable';

/**
 * Live and predictive analytics: key figures, ticket trend, a chart builder, forecasts, anomaly detection and
 * live counts over a Socket.IO connection (authenticated with the user's token; the tenant comes from the token).
 */
export default function AdvancedAnalyticsDashboard() {
  const [range, setRange] = useState<AnalyticsRange>('7d');
  const [dashboard, setDashboard] = useState<AdvancedDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // chart builder
  const [chartType, setChartType] = useState<ChartType>('line');
  const [chartMetrics, setChartMetrics] = useState<string[]>(['tickets', 'tickets_resolved']);
  const [chart, setChart] = useState<ChartResult | null>(null);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState<string | null>(null);

  // forecast
  const [forecastMetric, setForecastMetric] = useState('tickets');
  const [forecastModel, setForecastModel] = useState<'linear' | 'polynomial' | 'trend'>('linear');
  const [forecastDays, setForecastDays] = useState('14');
  const [forecast, setForecast] = useState<ForecastResult | null>(null);
  const [forecastLoading, setForecastLoading] = useState(false);
  const [forecastError, setForecastError] = useState<string | null>(null);

  // anomalies
  const [anomalyMetric, setAnomalyMetric] = useState('tickets');
  const [sensitivity, setSensitivity] = useState('0.05');
  const [anomalies, setAnomalies] = useState<AnomalyResult | null>(null);
  const [anomalyLoading, setAnomalyLoading] = useState(false);
  const [anomalyError, setAnomalyError] = useState<string | null>(null);

  // live counts
  const [liveEnabled, setLiveEnabled] = useState(true);
  const [liveState, setLiveState] = useState<LiveState>('connecting');
  const [live, setLive] = useState<LiveMetrics | null>(null);
  const [liveAt, setLiveAt] = useState<Date | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDashboard(await advancedAnalyticsService.getDashboard(range));
    } catch (e) {
      setError(errorText(e, "The analytics couldn't be loaded."));
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => { void loadDashboard(); }, [loadDashboard]);

  const buildChart = useCallback(async () => {
    if (chartMetrics.length === 0) return;
    setChartLoading(true);
    setChartError(null);
    try {
      setChart(await advancedAnalyticsService.getChart(chartType, chartMetrics, range));
    } catch (e) {
      setChartError(errorText(e, "The chart couldn't be built."));
    } finally {
      setChartLoading(false);
    }
  }, [chartType, chartMetrics, range]);

  // the chart follows the selected range and settings
  useEffect(() => { void buildChart(); }, [buildChart]);

  const runForecast = async () => {
    setForecastLoading(true);
    setForecastError(null);
    try {
      setForecast(await advancedAnalyticsService.getForecast(forecastMetric, forecastModel, Number(forecastDays)));
    } catch (e) {
      setForecast(null);
      setForecastError(errorText(e, "The forecast couldn't be calculated."));
    } finally {
      setForecastLoading(false);
    }
  };

  const runAnomalies = async () => {
    setAnomalyLoading(true);
    setAnomalyError(null);
    try {
      setAnomalies(await advancedAnalyticsService.getAnomalies(anomalyMetric, Number(sensitivity)));
    } catch (e) {
      setAnomalies(null);
      setAnomalyError(errorText(e, "Anomaly detection didn't run."));
    } finally {
      setAnomalyLoading(false);
    }
  };

  // Live counts. Same-origin URL helper + the shared socket authentication: the server verifies the token in the
  // handshake and joins the socket to its own tenant, so no tenant id is sent from here.
  useEffect(() => {
    if (!liveEnabled) {
      setLiveState('off');
      return undefined;
    }
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) {
      setLiveState('unavailable');
      return undefined;
    }
    setLiveState('connecting');
    const socket: Socket = io(ANALYTICS_WEBSOCKET_URL, {
      path: ANALYTICS_SOCKET_PATH,
      auth: (cb) => cb({ token: localStorage.getItem(TOKEN_KEY) || token }),
      transports: ['websocket', 'polling'],
      timeout: 20000,
      reconnectionAttempts: 5,
    });
    socket.on('connect', () => {
      setLiveState('live');
      socket.emit('subscribe-metrics', { metrics: ['tickets', 'users', 'performance'] });
    });
    socket.on('metrics-update', (data: LiveMetrics) => {
      setLive(data);
      setLiveAt(new Date());
    });
    // the service refreshes its cache every five minutes and tells us
    socket.on('analytics-refresh', () => { void loadDashboard(); });
    socket.on('connect_error', () => setLiveState('unavailable'));
    socket.on('disconnect', () => setLiveState((s) => (s === 'live' ? 'connecting' : s)));
    return () => { socket.removeAllListeners(); socket.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveEnabled]);

  const toggleMetric = (value: string, checked: boolean) =>
    setChartMetrics((prev) => (checked ? [...prev, value] : prev.filter((m) => m !== value)));

  const trendSeries = useMemo(() => {
    const trends = dashboard?.trends ?? [];
    return {
      labels: trends.map((t) => trendLabel(t.period, range)),
      series: [
        { name: 'Created', data: trends.map((t) => t.created) },
        { name: 'Resolved', data: trends.map((t) => t.resolved) },
      ],
    };
  }, [dashboard, range]);

  const forecastView = useMemo(() => {
    if (!forecast) return null;
    const points = forecast.prediction.predictions;
    return { labels: points.map((p) => p.date), series: [{ name: metricLabel(forecast.metric), data: points.map((p) => p.predicted_value) }] };
  }, [forecast]);

  const num = (v: string | number | null | undefined) => (v === null || v === undefined ? '0' : String(Number(v)));

  return (
    <div className="space-y-6">
      <AnalyticsDashboard
        title="Key figures"
        range={range}
        onRangeChange={setRange}
        data={dashboard}
        loading={loading}
        error={error}
        onRefresh={loadDashboard}
      />

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Radio className="h-4 w-4" aria-hidden="true" />
                Right now
              </CardTitle>
              <CardDescription>Live counts of tickets and people, updated about every 10 seconds.</CardDescription>
            </div>
            <div className="flex items-center gap-3">
              <Badge variant="outline" role="status">
                {liveState === 'live' ? 'Live' : liveState === 'connecting' ? 'Connecting…' : liveState === 'off' ? 'Paused' : 'Unavailable'}
              </Badge>
              <div className="flex min-h-[44px] items-center gap-2">
                <Switch id="live-updates" checked={liveEnabled} onCheckedChange={setLiveEnabled} />
                <Label htmlFor="live-updates">Live updates</Label>
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {live?.tickets ? (
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4 lg:grid-cols-6">
              {[
                ['Tickets in total', num(live.tickets.total)],
                ['Open', num(live.tickets.open)],
                ['In progress', num(live.tickets.in_progress)],
                ['Resolved', num(live.tickets.resolved)],
                ['Created in the last hour', num(live.tickets.last_hour)],
                ['Signed in today', num(live.users?.active_today)],
              ].map(([label, value]) => (
                <div key={label} className="space-y-1">
                  <p className="text-sm text-muted-foreground">{label}</p>
                  <p className="text-2xl font-semibold">{value}</p>
                </div>
              ))}
            </div>
          ) : liveState === 'unavailable' ? (
            <p className="text-sm text-muted-foreground">Live updates can't connect right now. The figures above still work; refresh to update them.</p>
          ) : liveState === 'off' ? (
            <p className="text-sm text-muted-foreground">Live updates are paused. Turn them on to see current counts.</p>
          ) : (
            <Skeleton className="h-16 w-full" />
          )}
          {liveAt && <p className="mt-3 text-xs text-muted-foreground">Updated {liveAt.toLocaleTimeString()}</p>}
        </CardContent>
      </Card>

      <HeavyAnalyticsChart
        title="Tickets created and resolved"
        description="Tickets created in the selected period, by day (by hour for the last 24 hours)."
        labels={trendSeries.labels}
        series={trendSeries.series}
        type="area"
      />

      <Card>
        <CardHeader>
          <CardTitle>Chart builder</CardTitle>
          <CardDescription>Compare metrics over the selected period.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-2">
              <Label htmlFor="chart-type">Chart type</Label>
              <Select value={chartType} onValueChange={(v) => setChartType(v as ChartType)}>
                <SelectTrigger id="chart-type" className="min-h-[44px] w-40"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="line">Line</SelectItem>
                  <SelectItem value="area">Area</SelectItem>
                  <SelectItem value="bar">Bar</SelectItem>
                  <SelectItem value="pie">Pie (totals)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Metrics</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {METRIC_OPTIONS.map((m) => (
                  <div key={m.value} className="flex min-h-[44px] items-center gap-2">
                    <Checkbox id={`metric-${m.value}`} checked={chartMetrics.includes(m.value)} onCheckedChange={(c) => toggleMetric(m.value, c === true)} />
                    <Label htmlFor={`metric-${m.value}`} className="font-normal">{m.label}</Label>
                  </div>
                ))}
              </div>
            </fieldset>
          </div>
          {chartMetrics.length === 0 ? (
            <p className="text-sm text-muted-foreground">Choose at least one metric.</p>
          ) : chartLoading && !chart ? (
            <Skeleton className="h-64 w-full" />
          ) : chartError ? (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">{chartError}</p>
              <Button variant="outline" className="min-h-[44px]" onClick={buildChart}>Try again</Button>
            </div>
          ) : chart ? (
            <HeavyAnalyticsChart
              type={chart.chart_type}
              labels={chart.data.labels ?? []}
              series={chart.data.datasets.map((d) => ({ name: metricLabel(d.label), data: d.data }))}
              formatLabel={shortDate}
            />
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Forecast</CardTitle>
            <CardDescription>Projects a metric forward from the last 30 days of history.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-2">
                <Label htmlFor="forecast-metric">Metric</Label>
                <Select value={forecastMetric} onValueChange={setForecastMetric}>
                  <SelectTrigger id="forecast-metric" className="min-h-[44px] w-48"><SelectValue /></SelectTrigger>
                  <SelectContent>{METRIC_OPTIONS.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="forecast-model">Method</Label>
                <Select value={forecastModel} onValueChange={(v) => setForecastModel(v as typeof forecastModel)}>
                  <SelectTrigger id="forecast-model" className="min-h-[44px] w-36"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="linear">Linear</SelectItem>
                    <SelectItem value="polynomial">Curved</SelectItem>
                    <SelectItem value="trend">Recent trend</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="forecast-days">Days ahead</Label>
                <Select value={forecastDays} onValueChange={setForecastDays}>
                  <SelectTrigger id="forecast-days" className="min-h-[44px] w-28"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {['7', '14', '30', '60'].map((d) => <SelectItem key={d} value={d}>{d} days</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button className="min-h-[44px]" onClick={runForecast} disabled={forecastLoading}>
                {forecastLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Forecast
              </Button>
            </div>
            {forecastError && <p role="alert" className="text-sm text-muted-foreground">{forecastError}</p>}
            {forecast && forecastView ? (
              <div className="space-y-2">
                <HeavyAnalyticsChart type="line" labels={forecastView.labels} series={forecastView.series} formatLabel={shortDate} height={220} />
                <p className="text-sm text-muted-foreground">
                  Confidence {Math.round(forecast.prediction.confidence * 100)}%
                  {forecast.prediction.trend_direction ? `, trend ${forecast.prediction.trend_direction}` : ''}.
                </p>
              </div>
            ) : !forecastError && <p className="text-sm text-muted-foreground">Pick a metric and choose Forecast.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Unusual days</CardTitle>
            <CardDescription>Days in the last 60 that were far from normal.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-2">
                <Label htmlFor="anomaly-metric">Metric</Label>
                <Select value={anomalyMetric} onValueChange={setAnomalyMetric}>
                  <SelectTrigger id="anomaly-metric" className="min-h-[44px] w-48"><SelectValue /></SelectTrigger>
                  <SelectContent>{METRIC_OPTIONS.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="anomaly-sensitivity">Sensitivity</Label>
                <Select value={sensitivity} onValueChange={setSensitivity}>
                  <SelectTrigger id="anomaly-sensitivity" className="min-h-[44px] w-36"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0.01">Low</SelectItem>
                    <SelectItem value="0.05">Medium</SelectItem>
                    <SelectItem value="0.1">High</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button className="min-h-[44px]" onClick={runAnomalies} disabled={anomalyLoading}>
                {anomalyLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Look for unusual days
              </Button>
            </div>
            {anomalyError && <p role="alert" className="text-sm text-destructive">{anomalyError}</p>}
            {anomalies ? (
              anomalies.anomalies.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing unusual found for {metricLabel(anomalies.metric).toLowerCase()}.</p>
              ) : (
                <ul className="space-y-2">
                  {anomalies.anomalies.map((a) => (
                    <li key={a.date} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
                      <div className="flex items-center gap-2">
                        {a.direction === 'spike'
                          ? <TrendingUp className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                          : <TrendingDown className="h-4 w-4 text-primary" aria-hidden="true" />}
                        <span className="font-medium">{shortDate(a.date)}</span>
                        <span className="text-muted-foreground">{a.direction === 'spike' ? 'Spike' : 'Drop'}</span>
                      </div>
                      <span>{a.value} <span className="text-muted-foreground">(usually about {Math.round(a.expected)})</span></span>
                    </li>
                  ))}
                </ul>
              )
            ) : !anomalyError && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                Needs at least a week of history.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
