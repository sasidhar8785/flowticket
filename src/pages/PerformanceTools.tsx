import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, Database, Flame, Gauge, Loader2, Play, RefreshCw, Trash2, Zap } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { useAuth } from '@/contexts/AuthContext';
import { apiClient } from '@/lib/api-client';
import { isGlobalAdmin } from '@/lib/permissions';
import { formatDateTime } from '@/lib/datetime';
import { getErrorMessage } from '@/lib/form-errors';

// ---- API shapes (performance-optimization-service) ----
interface Metrics {
  timeRange: string;
  database: { connections: number; poolTotal: number; poolIdle: number; poolWaiting: number; cacheHitRatioPercent: number | null };
  activity: { auditEvents: number; ticketsCreated: number };
  cache: { available: boolean; keys?: number; hitRatePercent?: number | null; usedMemory?: string };
}
interface CacheStats {
  available: boolean;
  reason?: string;
  usedMemory?: string | null;
  totalKeys?: number;
  hits?: number;
  misses?: number;
  hitRatePercent?: number | null;
  tenantKeyCount?: number;
}
interface Analysis {
  summary: { databaseBytes: number; connections: number; cacheHitRatioPercent: number | null; tablesChecked: number; suggestionCount: number };
  suggestions: Array<{ kind: string; severity: 'high' | 'medium' | 'low'; table: string; message: string }>;
  tables: Array<{ table: string; rows: number; deadRows: number; seqScans: number; indexScans: number; bytes: number }>;
  unusedIndexes: Array<{ table: string; index: string; bytes: number }>;
  slowQueries: { enabled: boolean; rows: Array<{ query: string; calls: number; mean_ms: number }> };
  applied: { analyzedTables: string[] } | null;
}
interface LoadTestTarget { id: string; name: string; port: number }
interface LoadTestRun {
  id: string; testType: string; target: { id: string; name: string }; targetRps: number; durationSeconds: number;
  status: 'running' | 'completed'; startedAt: string; finishedAt: string | null; progressPercent: number;
  sent: number; completed: number; ok: number; failed: number; inFlight: number; skipped: number;
  statusCodes: Record<string, number>; errors: Record<string, number>;
  timeline: Array<{ second: number; requests: number; failed: number; p50: number; p95: number }>;
  results: { achievedRps: number; errorRatePercent: number; latencyMs: { min: number; p50: number; p95: number; p99: number; max: number } } | null;
}
interface LoadTestInfo {
  limits: { maxRps: number; maxSeconds: number; maxInFlight: number };
  targets: LoadTestTarget[];
  runs: Array<Pick<LoadTestRun, 'id' | 'testType' | 'target' | 'targetRps' | 'durationSeconds' | 'status' | 'startedAt' | 'sent' | 'failed' | 'results'>>;
}

const bytes = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const num = (n: number) => n.toLocaleString();
const message = (e: unknown) => (getErrorMessage(e, 'Try again.'));

const TEST_TYPES: Array<{ value: string; label: string; hint: string }> = [
  { value: 'volume', label: 'Volume', hint: 'A steady request rate for the whole test' },
  { value: 'stress', label: 'Stress', hint: 'Ramps from 10% up to the target rate' },
  { value: 'spike', label: 'Spike', hint: 'A quiet baseline with a short burst at the target rate' },
  { value: 'endurance', label: 'Endurance', hint: 'Half the target rate, held for the whole test' },
];

function StatCard({ label, value, hint, icon: Icon }: { label: string; value: React.ReactNode; hint?: string; icon: React.ComponentType<{ className?: string }> }) {
  return (
    <Card>
      <CardContent className="flex items-start gap-3 p-4">
        <Icon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="text-2xl font-semibold tabular-nums">{value}</p>
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function ErrorBox({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
      <span>{text}</span>
      <Button variant="outline" className="min-h-[44px]" onClick={onRetry}>Try again</Button>
    </div>
  );
}

/** Requests per second as bars, failures in the destructive colour, with the p95 latency on hover. */
function Timeline({ points }: { points: LoadTestRun['timeline'] }) {
  if (points.length === 0) return <p className="text-sm text-muted-foreground">Waiting for the first second of data…</p>;
  const max = Math.max(...points.map((p) => p.requests), 1);
  return (
    <div role="img" aria-label={`Requests per second over ${points.length} seconds, peak ${max}`} className="flex h-24 items-end gap-0.5">
      {points.map((p) => (
        <div
          key={p.second}
          title={`Second ${p.second + 1}: ${p.requests} requests, ${p.failed} failed, p95 ${p.p95} ms`}
          className={`min-w-[3px] flex-1 rounded-t ${p.failed > 0 ? 'bg-destructive' : 'bg-primary'}`}
          style={{ height: `${Math.max(4, (p.requests / max) * 100)}%` }}
        />
      ))}
    </div>
  );
}

const PerformanceTools: React.FC = () => {
  const { user } = useAuth();
  const platformAdmin = isGlobalAdmin(user?.role);
  const { confirm, confirmDialog } = useConfirm();

  useEffect(() => { document.title = 'Performance | FlowTicket'; }, []);

  // ---- overview + cache ----
  const [range, setRange] = useState('1h');
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [cache, setCache] = useState<CacheStats | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [cacheBusy, setCacheBusy] = useState<'warm' | 'clear' | null>(null);

  const loadOverview = useCallback(async () => {
    setOverviewError(null);
    try {
      const [m, c] = await Promise.all([
        apiClient.request(`/api/performance/metrics?range=${range}`),
        apiClient.request('/api/performance/cache', { method: 'POST', body: JSON.stringify({ action: 'stats' }) }),
      ]);
      setMetrics(m as Metrics);
      setCache((c as { results: CacheStats }).results);
    } catch (e) {
      setOverviewError(message(e));
    }
  }, [range]);
  useEffect(() => { void loadOverview(); }, [loadOverview]);

  const cacheAction = async (action: 'warm' | 'clear') => {
    if (action === 'clear') {
      const ok = await confirm({
        title: 'Clear this organization’s cache?',
        description: 'Cached ticket and user lists are removed and rebuilt on demand. Pages may load a little slower for a moment.',
        confirmLabel: 'Clear cache',
        destructive: true,
      });
      if (!ok) return;
    }
    setCacheBusy(action);
    try {
      const res = (await apiClient.request('/api/performance/cache', { method: 'POST', body: JSON.stringify({ action }) })) as { results: { clearedKeys?: number; entries?: number } };
      toast.success(action === 'clear' ? `Cleared ${res.results.clearedKeys ?? 0} cached ${res.results.clearedKeys === 1 ? 'item' : 'items'}` : `Warmed the cache with ${res.results.entries ?? 0} records`);
      await loadOverview();
    } catch (e) {
      toast.error(action === 'clear' ? "Couldn't clear the cache" : "Couldn't warm the cache", message(e));
    } finally {
      setCacheBusy(null);
    }
  };

  // ---- database ----
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analysing, setAnalysing] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const analyse = async (apply = false) => {
    setAnalysing(true);
    setAnalysisError(null);
    try {
      setAnalysis((await apiClient.request('/api/performance/optimize-database', { method: 'POST', body: JSON.stringify({ optimization_type: 'all', apply }) })) as Analysis);
      if (apply) toast.success('Planner statistics refreshed');
    } catch (e) {
      setAnalysisError(message(e));
    } finally {
      setAnalysing(false);
    }
  };

  // ---- load test ----
  const [info, setInfo] = useState<LoadTestInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [form, setForm] = useState({ target: 'gateway', test_type: 'volume', target_rps: 20, duration_seconds: 10 });
  const [run, setRun] = useState<LoadTestRun | null>(null);
  const [starting, setStarting] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadInfo = useCallback(async () => {
    if (!platformAdmin) return;
    setInfoError(null);
    try {
      const data = (await apiClient.request('/api/performance/load-test')) as LoadTestInfo;
      setInfo(data);
      setForm((f) => ({
        ...f,
        target_rps: Math.min(f.target_rps, data.limits.maxRps),
        duration_seconds: Math.min(f.duration_seconds, data.limits.maxSeconds),
        target: data.targets.some((t) => t.id === f.target) ? f.target : data.targets[0]?.id ?? f.target,
      }));
    } catch (e) {
      setInfoError(message(e));
    }
  }, [platformAdmin]);
  useEffect(() => { void loadInfo(); }, [loadInfo]);
  useEffect(() => () => { if (poll.current) clearInterval(poll.current); }, []);

  const track = (id: string) => {
    if (poll.current) clearInterval(poll.current);
    poll.current = setInterval(async () => {
      try {
        const next = (await apiClient.request(`/api/performance/load-test/${id}`)) as LoadTestRun;
        setRun(next);
        if (next.status === 'completed') {
          if (poll.current) clearInterval(poll.current);
          void loadInfo();
        }
      } catch {
        if (poll.current) clearInterval(poll.current);
      }
    }, 1000);
  };

  const startTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!info) return;
    const target = info.targets.find((t) => t.id === form.target);
    const ok = await confirm({
      title: 'Start the load test?',
      description: `${form.target_rps} requests per second against the ${target?.name ?? form.target} health endpoint for ${form.duration_seconds} seconds. Other users of this server may notice it.`,
      confirmLabel: 'Start test',
    });
    if (!ok) return;
    setStarting(true);
    try {
      const started = (await apiClient.request('/api/performance/load-test', { method: 'POST', body: JSON.stringify(form) })) as LoadTestRun;
      setRun(started);
      track(started.id);
    } catch (err) {
      toast.error("Couldn't start the load test", message(err));
    } finally {
      setStarting(false);
    }
  };

  const running = run?.status === 'running';

  return (
    <div className="page-wide space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Performance</h1>
        <p className="mt-1 text-muted-foreground">Cache, database suggestions and load testing for this server.</p>
      </div>

      <Tabs defaultValue="overview" className="space-y-6">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="overview" className="min-h-[44px]">Overview</TabsTrigger>
          <TabsTrigger value="database" className="min-h-[44px]">Database</TabsTrigger>
          <TabsTrigger value="load" className="min-h-[44px]">Load test</TabsTrigger>
        </TabsList>

        {/* ------------------------------------------------ overview ------------------------------------------------ */}
        <TabsContent value="overview" className="mt-0 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Label htmlFor="perf-range" className="text-sm">Time range</Label>
              <Select value={range} onValueChange={setRange}>
                <SelectTrigger id="perf-range" className="min-h-[44px] w-40"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="1h">Last hour</SelectItem>
                  <SelectItem value="24h">Last 24 hours</SelectItem>
                  <SelectItem value="7d">Last 7 days</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => void loadOverview()}>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Refresh
            </Button>
          </div>

          {overviewError ? (
            <ErrorBox text={`Couldn't load performance data. ${overviewError}`} onRetry={() => void loadOverview()} />
          ) : !metrics ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" role="status" aria-label="Loading">
              {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard icon={Database} label="Database connections" value={metrics.database.connections} hint={`Pool: ${metrics.database.poolTotal} open, ${metrics.database.poolIdle} idle`} />
              <StatCard icon={Gauge} label="Database cache hits" value={metrics.database.cacheHitRatioPercent === null ? '—' : `${metrics.database.cacheHitRatioPercent}%`} hint="Reads served from memory" />
              <StatCard icon={Activity} label="Audit events" value={num(metrics.activity.auditEvents)} hint={`In the ${metrics.timeRange === '1h' ? 'last hour' : metrics.timeRange === '24h' ? 'last 24 hours' : 'last 7 days'}`} />
              <StatCard icon={Zap} label="Tickets created" value={num(metrics.activity.ticketsCreated)} hint="In the same period" />
            </div>
          )}

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
              <div className="space-y-1.5">
                <CardTitle>Cache</CardTitle>
                <CardDescription>Redis, shared by all organizations. Warm and clear only affect your organization’s entries.</CardDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" className="min-h-[44px]" disabled={!cache?.available || cacheBusy !== null} onClick={() => void cacheAction('warm')}>
                  {cacheBusy === 'warm' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Flame className="mr-2 h-4 w-4" aria-hidden="true" />}
                  Warm cache
                </Button>
                <Button variant="outline" className="min-h-[44px] text-destructive hover:text-destructive" disabled={!cache?.available || cacheBusy !== null} onClick={() => void cacheAction('clear')}>
                  {cacheBusy === 'clear' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />}
                  Clear cache
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {!cache ? (
                overviewError ? null : <Skeleton className="h-16" />
              ) : !cache.available ? (
                <Alert>
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  <AlertTitle>Cache is not running</AlertTitle>
                  <AlertDescription>{cache.reason || 'Redis is not reachable, so nothing is cached right now.'}</AlertDescription>
                </Alert>
              ) : (
                <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                  {[
                    ['Hit rate', cache.hitRatePercent === null || cache.hitRatePercent === undefined ? '—' : `${cache.hitRatePercent}%`],
                    ['Hits / misses', `${num(cache.hits ?? 0)} / ${num(cache.misses ?? 0)}`],
                    ['Memory used', cache.usedMemory || '—'],
                    ['Keys on server', num(cache.totalKeys ?? 0)],
                    ['Your keys', num(cache.tenantKeyCount ?? 0)],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-sm text-muted-foreground">{label}</dt>
                      <dd className="text-lg font-semibold tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ------------------------------------------------ database ------------------------------------------------ */}
        <TabsContent value="database" className="mt-0 space-y-6">
          {!platformAdmin ? (
            <Alert>
              <Database className="h-4 w-4" aria-hidden="true" />
              <AlertTitle>Platform administrators only</AlertTitle>
              <AlertDescription>The database is shared by every organization on this server, so its statistics are limited to platform administrators.</AlertDescription>
            </Alert>
          ) : (
            <>
              <Card>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                  <div className="space-y-1.5">
                    <CardTitle>Database suggestions</CardTitle>
                    <CardDescription>Reads the database’s own statistics. Nothing is changed unless you refresh planner statistics.</CardDescription>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button className="min-h-[44px]" disabled={analysing} onClick={() => void analyse(false)}>
                      {analysing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="mr-2 h-4 w-4" aria-hidden="true" />}
                      {analysis ? 'Analyze again' : 'Analyze database'}
                    </Button>
                    {analysis && (
                      <Button variant="outline" className="min-h-[44px]" disabled={analysing} onClick={() => void analyse(true)} title="Runs ANALYZE on tables that have no statistics yet">
                        Refresh planner statistics
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="space-y-6">
                  {analysisError ? (
                    <ErrorBox text={`The analysis failed. ${analysisError}`} onRetry={() => void analyse(false)} />
                  ) : !analysis ? (
                    <p className="text-sm text-muted-foreground">Run an analysis to see missing indexes, unused indexes and slow queries.</p>
                  ) : (
                    <>
                      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                        <StatCard icon={Database} label="Database size" value={bytes(analysis.summary.databaseBytes)} />
                        <StatCard icon={Activity} label="Connections" value={analysis.summary.connections} />
                        <StatCard icon={Gauge} label="Cache hit ratio" value={analysis.summary.cacheHitRatioPercent === null ? '—' : `${analysis.summary.cacheHitRatioPercent}%`} />
                        <StatCard icon={AlertTriangle} label="Suggestions" value={analysis.summary.suggestionCount} hint={`${analysis.summary.tablesChecked} tables checked`} />
                      </div>
                      {analysis.applied && (
                        <Alert>
                          <AlertTitle>Planner statistics refreshed</AlertTitle>
                          <AlertDescription>{analysis.applied.analyzedTables.length ? `Analyzed ${analysis.applied.analyzedTables.join(', ')}.` : 'Every table already has statistics.'}</AlertDescription>
                        </Alert>
                      )}
                      <section aria-label="Suggestions">
                        <h3 className="mb-2 text-base font-medium">Suggestions</h3>
                        {analysis.suggestions.length === 0 ? (
                          <p className="rounded-lg border p-4 text-sm text-muted-foreground">Nothing to improve right now. Indexes are being used and there is no notable bloat.</p>
                        ) : (
                          <ul className="divide-y rounded-lg border">
                            {analysis.suggestions.map((s, i) => (
                              <li key={`${s.table}-${s.kind}-${i}`} className="flex items-start gap-3 p-3 text-sm">
                                <Badge variant={s.severity === 'high' ? 'destructive' : s.severity === 'medium' ? 'default' : 'secondary'} className="mt-0.5 shrink-0 capitalize">{s.severity}</Badge>
                                <span>{s.message}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                      <section aria-label="Largest tables">
                        <h3 className="mb-2 text-base font-medium">Largest tables</h3>
                        <div className="overflow-x-auto rounded-lg border">
                          <table className="w-full text-sm">
                            <thead className="bg-muted/50 text-left text-muted-foreground">
                              <tr><th className="p-3 font-medium">Table</th><th className="p-3 text-right font-medium">Rows</th><th className="p-3 text-right font-medium">Size</th><th className="p-3 text-right font-medium">Index scans</th><th className="p-3 text-right font-medium">Sequential scans</th></tr>
                            </thead>
                            <tbody>
                              {analysis.tables.map((t) => (
                                <tr key={t.table} className="border-t">
                                  <td className="p-3 font-mono text-xs">{t.table}</td>
                                  <td className="p-3 text-right tabular-nums">{num(t.rows)}</td>
                                  <td className="p-3 text-right tabular-nums">{bytes(t.bytes)}</td>
                                  <td className="p-3 text-right tabular-nums">{num(t.indexScans)}</td>
                                  <td className="p-3 text-right tabular-nums">{num(t.seqScans)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </section>
                      <section aria-label="Slow queries">
                        <h3 className="mb-2 text-base font-medium">Slow queries</h3>
                        {!analysis.slowQueries.enabled ? (
                          <p className="rounded-lg border p-4 text-sm text-muted-foreground">Query timing is not enabled on this database. Enable the <span className="font-mono">pg_stat_statements</span> extension to list queries slower than 100 ms.</p>
                        ) : analysis.slowQueries.rows.length === 0 ? (
                          <p className="rounded-lg border p-4 text-sm text-muted-foreground">No query averages above 100 ms.</p>
                        ) : (
                          <ul className="divide-y rounded-lg border">
                            {analysis.slowQueries.rows.map((q, i) => (
                              <li key={i} className="p-3 text-sm"><span className="font-mono text-xs">{q.query}</span><span className="ml-2 text-muted-foreground">{q.mean_ms} ms average, {num(Number(q.calls))} calls</span></li>
                            ))}
                          </ul>
                        )}
                      </section>
                    </>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </TabsContent>

        {/* ------------------------------------------------ load test ----------------------------------------------- */}
        <TabsContent value="load" className="mt-0 space-y-6">
          {!platformAdmin ? (
            <Alert>
              <Zap className="h-4 w-4" aria-hidden="true" />
              <AlertTitle>Platform administrators only</AlertTitle>
              <AlertDescription>A load test puts traffic on shared services, so only platform administrators can run one.</AlertDescription>
            </Alert>
          ) : infoError ? (
            <ErrorBox text={`Couldn't load the load test settings. ${infoError}`} onRetry={() => void loadInfo()} />
          ) : !info ? (
            <Skeleton className="h-64" role="status" aria-label="Loading" />
          ) : (
            <>
              <Card>
                <CardHeader>
                  <CardTitle>Run a load test</CardTitle>
                  <CardDescription>
                    Sends requests to the health endpoint of one FlowTicket service. Safe limits: at most {info.limits.maxRps} requests per second for {info.limits.maxSeconds} seconds,
                    never more than {info.limits.maxInFlight} at once, one test at a time.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form onSubmit={startTest} className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="lt-target">Service</Label>
                      <Select value={form.target} onValueChange={(v) => setForm((f) => ({ ...f, target: v }))} disabled={running}>
                        <SelectTrigger id="lt-target" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                        <SelectContent className="max-h-72">
                          {info.targets.map((t) => <SelectItem key={t.id} value={t.id}>{t.name} (port {t.port})</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="lt-type">Test type</Label>
                      <Select value={form.test_type} onValueChange={(v) => setForm((f) => ({ ...f, test_type: v }))} disabled={running}>
                        <SelectTrigger id="lt-type" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {TEST_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">{TEST_TYPES.find((t) => t.value === form.test_type)?.hint}</p>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="lt-rps">Target requests per second</Label>
                      <Input id="lt-rps" type="number" inputMode="numeric" className="min-h-[44px]" min={1} max={info.limits.maxRps} value={form.target_rps} disabled={running}
                        onChange={(e) => setForm((f) => ({ ...f, target_rps: Math.max(1, Math.min(info.limits.maxRps, parseInt(e.target.value, 10) || 1)) }))} />
                      <p className="text-xs text-muted-foreground">1 to {info.limits.maxRps}</p>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="lt-seconds">Duration (seconds)</Label>
                      <Input id="lt-seconds" type="number" inputMode="numeric" className="min-h-[44px]" min={3} max={info.limits.maxSeconds} value={form.duration_seconds} disabled={running}
                        onChange={(e) => setForm((f) => ({ ...f, duration_seconds: Math.max(3, Math.min(info.limits.maxSeconds, parseInt(e.target.value, 10) || 3)) }))} />
                      <p className="text-xs text-muted-foreground">3 to {info.limits.maxSeconds}</p>
                    </div>
                    <div className="sm:col-span-2">
                      <Button type="submit" className="min-h-[44px]" disabled={running || starting}>
                        {running || starting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="mr-2 h-4 w-4" aria-hidden="true" />}
                        {running ? 'Test running…' : 'Start load test'}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>

              {run && (
                <Card aria-live="polite">
                  <CardHeader>
                    <CardTitle className="flex flex-wrap items-center gap-2">
                      {run.status === 'running' ? 'Running' : 'Results'}
                      <Badge variant="outline" className="capitalize">{run.testType}</Badge>
                      <Badge variant="secondary">{run.target.name}</Badge>
                    </CardTitle>
                    <CardDescription>{run.targetRps} requests per second target, {run.durationSeconds} seconds</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {run.status === 'running' && <Progress value={run.progressPercent} aria-label="Load test progress" />}
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                      <StatCard icon={Zap} label="Requests sent" value={num(run.sent)} hint={run.skipped ? `${num(run.skipped)} held back by the in-flight limit` : undefined} />
                      <StatCard icon={Activity} label="Succeeded / failed" value={`${num(run.ok)} / ${num(run.failed)}`} />
                      <StatCard icon={Gauge} label="Achieved rate" value={run.results ? `${run.results.achievedRps}/s` : '…'} />
                      <StatCard icon={AlertTriangle} label="Error rate" value={run.results ? `${run.results.errorRatePercent}%` : '…'} />
                    </div>
                    {run.results && (
                      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
                        {([['Fastest', run.results.latencyMs.min], ['Median (p50)', run.results.latencyMs.p50], ['p95', run.results.latencyMs.p95], ['p99', run.results.latencyMs.p99], ['Slowest', run.results.latencyMs.max]] as Array<[string, number]>).map(([label, value]) => (
                          <div key={label}>
                            <dt className="text-sm text-muted-foreground">{label}</dt>
                            <dd className="text-lg font-semibold tabular-nums">{value} ms</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    <div>
                      <h3 className="mb-2 text-sm font-medium">Requests per second</h3>
                      <Timeline points={run.timeline} />
                    </div>
                    {(Object.keys(run.statusCodes).length > 0 || Object.keys(run.errors).length > 0) && (
                      <p className="text-sm text-muted-foreground">
                        {Object.entries(run.statusCodes).map(([code, n]) => `HTTP ${code}: ${num(n)}`).concat(Object.entries(run.errors).map(([k, n]) => `${k}: ${num(n)}`)).join(' · ')}
                      </p>
                    )}
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader>
                  <CardTitle>Recent runs</CardTitle>
                  <CardDescription>Kept until the performance service restarts.</CardDescription>
                </CardHeader>
                <CardContent>
                  {info.runs.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No load tests have run yet.</p>
                  ) : (
                    <ul className="divide-y rounded-lg border">
                      {info.runs.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                          <span><span className="font-medium capitalize">{r.testType}</span> on {r.target.name}, {r.targetRps}/s for {r.durationSeconds}s</span>
                          <span className="text-muted-foreground">
                            {formatDateTime(r.startedAt)} · {r.results ? `p95 ${r.results.latencyMs.p95} ms, ${r.results.errorRatePercent}% errors` : r.status}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </TabsContent>
      </Tabs>
      {confirmDialog}
    </div>
  );
};

export default PerformanceTools;
