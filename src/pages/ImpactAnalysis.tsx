import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, CheckCircle2, Copy, Layers, Loader2, Network, Search, XCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/common/appToast';
import { apiClient } from '@/lib/api-client';
import { getErrorMessage } from '@/lib/form-errors';

// ---- API shapes (intelligent-ops-center /api/impact-analysis/*) ----
type Level = 'critical' | 'high' | 'medium' | 'low' | 'unknown';
interface ServiceInfo { name: string; port?: number; type: string; description?: string; dependencies?: string[] }
interface ServicesPayload { services: Record<string, ServiceInfo>; impactGroups: Record<string, { description: string; services: string[] }>; serviceCount: number }
interface HealthPayload { services: Array<{ name: string; status: 'running' | 'down' | 'unknown'; impactLevel: Level }>; summary: { running: number; down: number; unknown: number; total: number }; source: string | null }
interface TreeNode { name: string; type?: string; port?: number; children: TreeNode[] }
interface Report {
  service: string;
  serviceInfo: ServiceInfo;
  impactLevel: Level;
  upstream: { directDependencies: string[]; allDependencies: string[]; dependencyCount: number; criticalDependencies: string[] };
  downstream: { directlyAffected: string[]; totalAffected: string[]; affectedCount: number; impactPath: Array<{ service: string; depth: number; path: string }> };
  tree: { upstream: TreeNode; downstream: TreeNode };
  mermaidDiagram: string;
}
interface UiImpact {
  uiImpact: {
    affectedPages: Array<{ page: string; name: string; route: string; severity: 'critical' | 'high' | 'medium'; affectedApis: Array<{ endpoint: string; method: string }> }>;
    affectedPageCount: number; totalPages: number; impactPercentage: number;
    affectedFeatures: Array<{ feature: string; description: string; affectedPages: string[] }>;
    severity: Level;
  };
}
interface PageMappings {
  pages: Record<string, { name: string; route: string; description: string; apis: Array<{ endpoint: string; service: string; method: string }> }>;
  pageCount: number;
  featureCount: number;
}
interface FeatureEntry { description: string; services: string[]; pages: string[] }

const LEVEL_STYLE: Record<Level, 'destructive' | 'default' | 'secondary' | 'outline'> = { critical: 'destructive', high: 'destructive', medium: 'default', low: 'secondary', unknown: 'outline' };
const message = (e: unknown) => (getErrorMessage(e, 'Try again.'));
const get = async <T,>(path: string): Promise<T> => (await apiClient.request(`/api/impact-analysis/${path}`)) as T;

function ErrorBox({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
      <span>{text}</span>
      <Button variant="outline" className="min-h-[44px]" onClick={onRetry}>Try again</Button>
    </div>
  );
}

function Tree({ node, depth = 0 }: { node: TreeNode; depth?: number }) {
  return (
    <li>
      <div className="flex items-center gap-2 py-1 text-sm" style={{ paddingLeft: depth * 16 }}>
        {depth > 0 && <span className="text-muted-foreground" aria-hidden="true">└</span>}
        <span className={depth === 0 ? 'font-semibold' : ''}>{node.name}</span>
        {node.type && <Badge variant="outline" className="text-xs">{node.type}</Badge>}
      </div>
      {node.children.length > 0 && <ul>{node.children.map((c) => <Tree key={c.name} node={c} depth={depth + 1} />)}</ul>}
    </li>
  );
}

const ImpactAnalysis: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => { document.title = 'Impact analysis | FlowTicket'; }, []);

  const [catalog, setCatalog] = useState<ServicesPayload | null>(null);
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const loadCatalog = useCallback(async () => {
    setCatalogError(null);
    try {
      const [c, h] = await Promise.all([get<ServicesPayload>('services'), get<HealthPayload>('health').catch(() => null)]);
      setCatalog(c);
      setHealth(h);
    } catch (e) {
      setCatalogError(message(e));
    }
  }, []);
  useEffect(() => { void loadCatalog(); }, [loadCatalog]);

  const names = useMemo(() => (catalog ? Object.keys(catalog.services).sort() : []), [catalog]);
  const [filter, setFilter] = useState(searchParams.get('q') || '');
  const service = searchParams.get('service') || '';

  // A link from a configuration item or ticket passes ?q=<name>: select the best match once the catalog is known
  useEffect(() => {
    if (!catalog || service) return;
    const q = (searchParams.get('q') || '').trim().toLowerCase();
    if (!q) return;
    const exact = names.find((n) => n === q || catalog.services[n].name.toLowerCase() === q);
    const partial = names.find((n) => n.includes(q) || catalog.services[n].name.toLowerCase().includes(q) || q.includes(n.replace(/-service$/, '')));
    const match = exact || partial;
    if (match) setSearchParams({ service: match }, { replace: true });
  }, [catalog, names, searchParams, service, setSearchParams]);

  const visibleNames = names.filter((n) => !filter.trim() || n.includes(filter.trim().toLowerCase()) || catalog?.services[n].name.toLowerCase().includes(filter.trim().toLowerCase()));
  const status = (name: string) => health?.services.find((s) => s.name === name)?.status ?? 'unknown';

  // ---- selected service ----
  const [report, setReport] = useState<Report | null>(null);
  const [ui, setUi] = useState<UiImpact | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const loadDetail = useCallback(async () => {
    if (!service) { setReport(null); setUi(null); return; }
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const [r, u] = await Promise.all([get<Report>(`report/${encodeURIComponent(service)}`), get<UiImpact>(`service/${encodeURIComponent(service)}/ui-impact`)]);
      setReport(r);
      setUi(u);
    } catch (e) {
      setDetailError(message(e));
    } finally {
      setLoadingDetail(false);
    }
  }, [service]);
  useEffect(() => { void loadDetail(); }, [loadDetail]);

  // ---- pages & features (whole product) ----
  const [mappings, setMappings] = useState<PageMappings | null>(null);
  const [features, setFeatures] = useState<Record<string, FeatureEntry> | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [openPage, setOpenPage] = useState<string | null>(null);
  const [pageDetail, setPageDetail] = useState<{ servicesUsed: string[]; apiCount: number } | null>(null);
  const loadMappings = useCallback(async () => {
    setMapError(null);
    try {
      const [m, f] = await Promise.all([get<PageMappings>('page-mappings'), get<{ features: Record<string, FeatureEntry> }>('features')]);
      setMappings(m);
      setFeatures(f.features);
    } catch (e) {
      setMapError(message(e));
    }
  }, []);
  const showPage = async (id: string) => {
    if (openPage === id) { setOpenPage(null); return; }
    setOpenPage(id);
    setPageDetail(null);
    try { setPageDetail(await get<{ servicesUsed: string[]; apiCount: number }>(`page/${encodeURIComponent(id)}`)); } catch { setPageDetail(null); }
  };

  // ---- planned change ----
  const [plan, setPlan] = useState<string[]>([]);
  const [planResult, setPlanResult] = useState<{ services: string[]; affected: string[]; pages: Map<string, { name: string; route: string; severity: string }>; features: Set<string>; worst: Level } | null>(null);
  const [planning, setPlanning] = useState(false);
  const assess = async () => {
    setPlanning(true);
    try {
      const results = await Promise.all(plan.map(async (name) => ({ report: await get<Report>(`report/${encodeURIComponent(name)}`), ui: await get<UiImpact>(`service/${encodeURIComponent(name)}/ui-impact`) })));
      const affected = new Set<string>();
      const pages = new Map<string, { name: string; route: string; severity: string }>();
      const featureSet = new Set<string>();
      const order: Level[] = ['unknown', 'low', 'medium', 'high', 'critical'];
      let worst: Level = 'unknown';
      for (const r of results) {
        r.report.downstream.totalAffected.forEach((a) => affected.add(a));
        r.ui.uiImpact.affectedPages.forEach((p) => pages.set(p.page, { name: p.name, route: p.route, severity: p.severity }));
        r.ui.uiImpact.affectedFeatures.forEach((f) => featureSet.add(f.feature));
        if (order.indexOf(r.report.impactLevel) > order.indexOf(worst)) worst = r.report.impactLevel;
      }
      plan.forEach((p) => affected.delete(p));
      setPlanResult({ services: [...plan], affected: [...affected].sort(), pages, features: featureSet, worst });
    } catch (e) {
      toast.error("Couldn't assess the change", message(e));
    } finally {
      setPlanning(false);
    }
  };

  const copyDiagram = async () => {
    try {
      await navigator.clipboard.writeText(report?.mermaidDiagram || '');
      toast.success('Diagram copied', 'Paste it into any Mermaid viewer.');
    } catch {
      toast.error("Couldn't copy", 'Select the text and copy it manually.');
    }
  };

  const StatusDot = ({ name }: { name: string }) => {
    const s = status(name);
    return s === 'running'
      ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><CheckCircle2 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />Running</span>
      : s === 'down'
        ? <span className="inline-flex items-center gap-1 text-xs text-destructive"><XCircle className="h-3.5 w-3.5" aria-hidden="true" />Down</span>
        : <span className="text-xs text-muted-foreground">Status unknown</span>;
  };

  return (
    <div className="page-wide space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Impact analysis</h1>
          <p className="mt-1 text-muted-foreground">See what depends on a service, which pages and features break if it fails, and what a planned change would touch.</p>
        </div>
        {health && (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {health.summary.running} of {health.summary.total} services running{health.summary.down > 0 ? `, ${health.summary.down} down` : ''}
            {health.source ? ` (${health.source})` : ''}
          </p>
        )}
      </div>

      {catalogError ? (
        <ErrorBox text={`Couldn't load the service map. ${catalogError}`} onRetry={() => void loadCatalog()} />
      ) : !catalog ? (
        <Skeleton className="h-40" role="status" aria-label="Loading" />
      ) : (
        <Tabs defaultValue="service" className="space-y-6" onValueChange={(v) => { if (v === 'pages' && !mappings && !mapError) void loadMappings(); }}>
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="service" className="min-h-[44px]">Service</TabsTrigger>
            <TabsTrigger value="change" className="min-h-[44px]">Plan a change</TabsTrigger>
            <TabsTrigger value="pages" className="min-h-[44px]">Pages and features</TabsTrigger>
          </TabsList>

          {/* --------------------------------------------- one service ---------------------------------------------- */}
          <TabsContent value="service" className="mt-0 space-y-6">
            <Card>
              <CardContent className="grid gap-4 p-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="impact-filter">Find a service</Label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input id="impact-filter" className="min-h-[44px] pl-10" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="ticket, auth, database…" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="impact-service">Service</Label>
                  <Select value={service} onValueChange={(v) => setSearchParams({ service: v }, { replace: true })}>
                    <SelectTrigger id="impact-service" className="min-h-[44px]"><SelectValue placeholder={`Choose from ${visibleNames.length} services`} /></SelectTrigger>
                    <SelectContent className="max-h-72">
                      {visibleNames.map((n) => <SelectItem key={n} value={n}>{catalog.services[n].name}</SelectItem>)}
                      {visibleNames.length === 0 && <div className="p-3 text-sm text-muted-foreground">No service matches “{filter}”.</div>}
                    </SelectContent>
                  </Select>
                </div>
              </CardContent>
            </Card>

            {!service ? (
              <div className="rounded-lg border p-8 text-center text-muted-foreground">
                <Network className="mx-auto mb-2 h-8 w-8 opacity-50" aria-hidden="true" />
                {searchParams.get('q') ? <>No service named “{searchParams.get('q')}” is in the dependency map. Choose one above.</> : 'Choose a service to see its impact.'}
              </div>
            ) : detailError ? (
              <ErrorBox text={`Couldn't analyse ${service}. ${detailError}`} onRetry={() => void loadDetail()} />
            ) : loadingDetail || !report || !ui ? (
              <Skeleton className="h-64" role="status" aria-label="Loading" />
            ) : (
              <>
                <Card>
                  <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                    <div className="space-y-1.5">
                      <CardTitle className="flex flex-wrap items-center gap-2">
                        {report.serviceInfo.name}
                        <Badge variant={LEVEL_STYLE[report.impactLevel]} className="capitalize">{report.impactLevel === 'unknown' ? 'Impact not rated' : `${report.impactLevel} impact`}</Badge>
                      </CardTitle>
                      <CardDescription>{report.serviceInfo.description}{report.serviceInfo.port ? ` · port ${report.serviceInfo.port}` : ''} · <StatusDot name={service} /></CardDescription>
                    </div>
                    <dl className="flex gap-6 text-sm">
                      <div><dt className="text-muted-foreground">Fails together</dt><dd className="text-2xl font-semibold tabular-nums">{report.downstream.affectedCount}</dd></div>
                      <div><dt className="text-muted-foreground">Pages hit</dt><dd className="text-2xl font-semibold tabular-nums">{ui.uiImpact.affectedPageCount}</dd></div>
                      <div><dt className="text-muted-foreground">Needs</dt><dd className="text-2xl font-semibold tabular-nums">{report.upstream.dependencyCount}</dd></div>
                    </dl>
                  </CardHeader>
                </Card>

                <div className="grid gap-6 lg:grid-cols-2">
                  <Card>
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2 text-lg"><ArrowDownToLine className="h-5 w-5" aria-hidden="true" /> If it goes down</CardTitle>
                      <CardDescription>Services that depend on it, directly or through others.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {report.downstream.affectedCount === 0 ? (
                        <p className="text-sm text-muted-foreground">Nothing else depends on this service.</p>
                      ) : (
                        <>
                          <div>
                            <h3 className="mb-1 text-sm font-medium">Directly affected</h3>
                            <div className="flex flex-wrap gap-2">{report.downstream.directlyAffected.map((s) => <Badge key={s} variant="secondary">{s}</Badge>)}</div>
                          </div>
                          <div>
                            <h3 className="mb-1 text-sm font-medium">Dependency tree</h3>
                            <ul className="rounded-lg border p-2"><Tree node={report.tree.downstream} /></ul>
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2 text-lg"><ArrowUpFromLine className="h-5 w-5" aria-hidden="true" /> What it needs</CardTitle>
                      <CardDescription>Services that must be running for it to work.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {report.upstream.dependencyCount === 0 ? (
                        <p className="text-sm text-muted-foreground">It does not depend on any other service.</p>
                      ) : (
                        <>
                          <div>
                            <h3 className="mb-1 text-sm font-medium">Direct dependencies</h3>
                            <div className="flex flex-wrap gap-2">{report.upstream.directDependencies.map((s) => <Badge key={s} variant={report.upstream.criticalDependencies.includes(s) ? 'destructive' : 'secondary'}>{s}</Badge>)}</div>
                            {report.upstream.criticalDependencies.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Red: the whole system depends on it.</p>}
                          </div>
                          <div>
                            <h3 className="mb-1 text-sm font-medium">Dependency tree</h3>
                            <ul className="rounded-lg border p-2"><Tree node={report.tree.upstream} /></ul>
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>
                </div>

                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-lg"><Layers className="h-5 w-5" aria-hidden="true" /> What users would notice</CardTitle>
                    <CardDescription>
                      {ui.uiImpact.affectedPageCount} of {ui.uiImpact.totalPages} pages use this service ({ui.uiImpact.impactPercentage}%), {ui.uiImpact.affectedFeatures.length} {ui.uiImpact.affectedFeatures.length === 1 ? 'feature' : 'features'} rely on it.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {ui.uiImpact.affectedPages.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No page calls this service directly.</p>
                    ) : (
                      <ul className="divide-y rounded-lg border">
                        {ui.uiImpact.affectedPages.map((p) => (
                          <li key={p.page} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                            <Badge variant={p.severity === 'medium' ? 'default' : 'destructive'} className="capitalize">{p.severity}</Badge>
                            <span className="min-w-0 flex-1"><span className="font-medium">{p.name}</span> <span className="text-muted-foreground">{p.route}</span></span>
                            <span className="text-xs text-muted-foreground">{p.affectedApis.length} {p.affectedApis.length === 1 ? 'call' : 'calls'}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {ui.uiImpact.affectedFeatures.length > 0 && (
                      <div className="flex flex-wrap gap-2">{ui.uiImpact.affectedFeatures.map((f) => <Badge key={f.feature} variant="outline" title={f.description}>{f.feature}</Badge>)}</div>
                    )}
                  </CardContent>
                </Card>

                <details className="rounded-lg border p-4">
                  <summary className="min-h-[44px] cursor-pointer text-sm font-medium">Diagram source (Mermaid)</summary>
                  <div className="mt-3 space-y-2">
                    <pre className="max-h-64 overflow-auto rounded bg-muted p-3 text-xs">{report.mermaidDiagram}</pre>
                    <Button variant="outline" className="min-h-[44px]" onClick={() => void copyDiagram()}><Copy className="mr-2 h-4 w-4" aria-hidden="true" /> Copy diagram</Button>
                  </div>
                </details>
              </>
            )}
          </TabsContent>

          {/* ------------------------------------------- planned change --------------------------------------------- */}
          <TabsContent value="change" className="mt-0 space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Services this change touches</CardTitle>
                <CardDescription>Tick every service you will restart, upgrade or take offline. The combined effect is calculated from the dependency map.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid max-h-72 gap-1 overflow-y-auto rounded-lg border p-2 sm:grid-cols-2 lg:grid-cols-3">
                  {names.map((n) => (
                    <label key={n} htmlFor={`plan-${n}`} className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded px-2 hover:bg-accent/60">
                      <Checkbox id={`plan-${n}`} checked={plan.includes(n)} onCheckedChange={(c) => { setPlanResult(null); setPlan((p) => (c === true ? [...p, n] : p.filter((x) => x !== n))); }} />
                      <span className="min-w-0 flex-1 truncate text-sm">{catalog.services[n].name}</span>
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Button className="min-h-[44px]" disabled={plan.length === 0 || plan.length > 8 || planning} onClick={() => void assess()}>
                    {planning && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                    Assess {plan.length > 0 ? `${plan.length} ${plan.length === 1 ? 'service' : 'services'}` : 'change'}
                  </Button>
                  {plan.length > 8 && <span className="text-sm text-destructive">Choose at most 8 services at a time.</span>}
                  {plan.length > 0 && <Button variant="ghost" className="min-h-[44px]" onClick={() => { setPlan([]); setPlanResult(null); }}>Clear</Button>}
                </div>
              </CardContent>
            </Card>

            {planResult && (
              <Card aria-live="polite">
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    Combined impact
                    <Badge variant={LEVEL_STYLE[planResult.worst]} className="capitalize">{planResult.worst === 'unknown' ? 'Not rated' : `${planResult.worst} at worst`}</Badge>
                  </CardTitle>
                  <CardDescription>Changing {planResult.services.join(', ')} also affects {planResult.affected.length} other {planResult.affected.length === 1 ? 'service' : 'services'}, {planResult.pages.size} {planResult.pages.size === 1 ? 'page' : 'pages'} and {planResult.features.size} {planResult.features.size === 1 ? 'feature' : 'features'}.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {planResult.worst === 'critical' && (
                    <Alert variant="destructive">
                      <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                      <AlertTitle>Plan a maintenance window</AlertTitle>
                      <AlertDescription>At least one service in this change affects the whole system. Do it outside working hours and tell your users first.</AlertDescription>
                    </Alert>
                  )}
                  {planResult.affected.length > 0 && (
                    <div><h3 className="mb-1 text-sm font-medium">Other services affected</h3><div className="flex flex-wrap gap-2">{planResult.affected.map((s) => <Badge key={s} variant="secondary">{s}</Badge>)}</div></div>
                  )}
                  {planResult.pages.size > 0 && (
                    <div><h3 className="mb-1 text-sm font-medium">Pages that will misbehave</h3>
                      <ul className="divide-y rounded-lg border">
                        {[...planResult.pages.values()].map((p) => (
                          <li key={p.route} className="flex items-center gap-3 p-3 text-sm"><Badge variant={p.severity === 'medium' ? 'default' : 'destructive'} className="capitalize">{p.severity}</Badge><span className="font-medium">{p.name}</span><span className="text-muted-foreground">{p.route}</span></li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {planResult.features.size > 0 && (
                    <div><h3 className="mb-1 text-sm font-medium">Features</h3><div className="flex flex-wrap gap-2">{[...planResult.features].map((f) => <Badge key={f} variant="outline">{f}</Badge>)}</div></div>
                  )}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* ------------------------------------------- pages & features ------------------------------------------- */}
          <TabsContent value="pages" className="mt-0 space-y-6">
            {mapError ? (
              <ErrorBox text={`Couldn't load the page map. ${mapError}`} onRetry={() => void loadMappings()} />
            ) : !mappings || !features ? (
              <Skeleton className="h-48" role="status" aria-label="Loading" />
            ) : (
              <div className="grid gap-6 lg:grid-cols-2">
                <Card>
                  <CardHeader><CardTitle>Pages ({mappings.pageCount})</CardTitle><CardDescription>The backend calls each page makes. Select a page for its services.</CardDescription></CardHeader>
                  <CardContent>
                    <ul className="divide-y rounded-lg border">
                      {Object.entries(mappings.pages).map(([id, page]) => (
                        <li key={id}>
                          <button type="button" onClick={() => void showPage(id)} aria-expanded={openPage === id} className="flex min-h-[44px] w-full items-center justify-between gap-3 p-3 text-left text-sm hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            <span><span className="font-medium">{page.name}</span> <span className="text-muted-foreground">{page.route}</span></span>
                            <span className="text-xs text-muted-foreground">{page.apis.length} calls</span>
                          </button>
                          {openPage === id && (
                            <div className="space-y-2 border-t bg-muted/30 p-3 text-xs">
                              <p className="text-muted-foreground">{page.description}</p>
                              {pageDetail && <div className="flex flex-wrap gap-1">{pageDetail.servicesUsed.map((s) => <Badge key={s} variant="secondary" className="cursor-pointer" onClick={() => setSearchParams({ service: s })}>{s}</Badge>)}</div>}
                              <ul className="space-y-0.5 font-mono">{page.apis.map((a, i) => <li key={i}>{a.method} {a.endpoint} <span className="text-muted-foreground">({a.service})</span></li>)}</ul>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader><CardTitle>Features ({mappings.featureCount})</CardTitle><CardDescription>Which services each feature relies on.</CardDescription></CardHeader>
                  <CardContent>
                    <ul className="divide-y rounded-lg border">
                      {Object.entries(features).map(([name, f]) => (
                        <li key={name} className="space-y-1 p-3 text-sm">
                          <p className="font-medium">{name}</p>
                          <p className="text-xs text-muted-foreground">{f.description}</p>
                          <div className="flex flex-wrap gap-1">{f.services.map((s) => <Badge key={s} variant="outline" className="text-xs">{s}</Badge>)}</div>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}
      <p className="text-xs text-muted-foreground">
        The dependency map is maintained with the platform. <Link to="/ops-center" className="underline underline-offset-4">Open the operations center</Link> for live incidents.
      </p>
    </div>
  );
};

export default ImpactAnalysis;
