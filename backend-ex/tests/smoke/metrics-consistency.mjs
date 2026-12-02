#!/usr/bin/env node
/**
 * Metric consistency check: logs in to a RUNNING stack and asserts that every screen that reports a core ticket metric
 * (count, open, resolved, average resolution, first response, SLA compliance, CSAT) shows the same value for the same
 * period as the single source of truth, GET /api/analytics/metrics/core (backend-ex/shared/ticket-metrics.js).
 *
 *   npm run smoke:metrics
 *
 * Environment (all optional):
 *   SMOKE_BASE_URL         gateway URL                                   (default http://localhost:3080)
 *   SMOKE_ADMIN_EMAIL      user to sign in as                            (default admin@demo.flowticket.local)
 *   SMOKE_ADMIN_PASSWORD   its password (also SEED_ADMIN_PASSWORD / SEED_DEMO_PASSWORD; default: the demo seed password)
 *   METRICS_RANGES         comma separated periods to check              (default 7d,30d,90d)
 *
 * Screens covered: Dashboard, Analytics (overview, tickets, SLA tabs, live/advanced tab), Reports (summary), Dashboards
 * (panel queries), Operations center, SLA management, CSAT, tenant reports and the platform overview.
 * Exit code 0 = every comparison matched within rounding.
 */
import { loadEnv } from '../../scripts/lib/env.js';
import { DEMO_PASSWORD_DEFAULT } from '../../scripts/demo/lib.js';

const env = loadEnv();
const BASE = (process.env.SMOKE_BASE_URL || `http://localhost:${env.API_GATEWAY_PORT || 3080}`).replace(/\/+$/, '');
const EMAIL = process.env.SMOKE_ADMIN_EMAIL || 'admin@demo.flowticket.local';
const PASSWORD = process.env.SMOKE_ADMIN_PASSWORD || process.env.SEED_ADMIN_PASSWORD || env.SEED_DEMO_PASSWORD || DEMO_PASSWORD_DEFAULT;
const RANGES = (process.env.METRICS_RANGES || '7d,30d,90d').split(',').map((s) => s.trim()).filter(Boolean);

let token = null;
let tenantId = null;

async function http(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text };
}

async function get(path) {
  const r = await http('GET', path);
  if (r.status !== 200 || !r.json) throw new Error(`GET ${path} -> HTTP ${r.status} ${r.text.slice(0, 160)}`);
  return r.json.data ?? r.json;
}

const results = [];
let currentScreen = '';
function check(label, actual, expected, tolerance = 0) {
  const a = actual == null ? null : Number(actual);
  const e = expected == null ? null : Number(expected);
  const ok = (a === null && e === null) || (a !== null && e !== null && Number.isFinite(a) && Number.isFinite(e) && Math.abs(a - e) <= tolerance + 1e-9);
  results.push({ screen: currentScreen, label, actual: a, expected: e, ok });
}
const R1 = 0.06; // an hour value rounded to one decimal
const R2 = 0.011; // rounded to two decimals
const PCT = 0.51; // a percentage shown as a whole number

async function run() {
  const login = await http('POST', '/api/auth/login', { email: EMAIL, password: PASSWORD });
  if (login.status !== 200 || !login.json?.data?.accessToken) {
    throw new Error(`Could not sign in as ${EMAIL} (HTTP ${login.status}). Set SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD.`);
  }
  token = login.json.data.accessToken;
  tenantId = login.json.data.user.tenantId;

  const status = await get('/api/dashboard/tickets-by-status');
  const tenantTotal = status.reduce((n, r) => n + Number(r.count), 0);

  for (const range of RANGES) {
    const days = parseInt(range, 10);
    const core = await get(`/api/analytics/metrics/core?range=${range}`);
    const c = core;
    const created = c.tickets.created;
    const rateRounded = c.tickets.resolutionRate == null ? 0 : Math.round(c.tickets.resolutionRate);

    currentScreen = `Dashboard (${range})`;
    const dash = await get(`/api/dashboard/stats?range=${range}`);
    check('total tickets (all time)', dash.summary.totalTickets, c.tickets.totalAllTime);
    check('total tickets vs status chart', dash.summary.totalTickets, tenantTotal);
    check('open now', dash.summary.openTickets, c.tickets.openNow);
    check('created in period', dash.summary.createdInPeriod, created);
    check('resolved in period', dash.summary.closedTickets, c.tickets.resolved);
    check('average resolution (h)', dash.summary.averageResolutionHours, c.resolution.avgHours, R1);
    check('resolution rate (%)', dash.trends.resolutionRate, rateRounded, PCT);

    currentScreen = `Analytics overview (${range})`;
    const pro = await get(`/api/analytics-pro/dashboard?period=${range}`);
    check('tickets created', pro.totalTickets, created);
    check('resolved', pro.resolvedTickets, c.tickets.resolved);
    check('resolution rate (%)', pro.resolutionRate, c.tickets.resolutionRate ?? 0, PCT);
    check('average resolution (h)', pro.avgResolutionTime, c.resolution.avgHours ?? 0, R1);
    check('SLA compliance (%)', pro.slaCompliance, c.sla.resolutionCompliance ?? 0, PCT);

    currentScreen = `Analytics tickets tab (${range})`;
    const pt = await get(`/api/analytics-pro/tickets?period=${range}`);
    check('status distribution adds up to created', pt.statusDistribution.reduce((n, r) => n + r.count, 0), created);
    check('priority distribution adds up to created', pt.priorityDistribution.reduce((n, r) => n + r.count, 0), created);
    const resolvedByPriority = pt.resolutionTimeByPriority.reduce((n, r) => n + r.count, 0);
    check('resolved tickets by priority', resolvedByPriority, c.resolution.count);
    const weighted = resolvedByPriority > 0 ? pt.resolutionTimeByPriority.reduce((n, r) => n + r.avgHours * r.count, 0) / resolvedByPriority : null;
    check('average resolution across priorities (h)', weighted, c.resolution.avgHours, 0.1);

    currentScreen = `Analytics SLA tab (${range})`;
    const psla = await get(`/api/analytics-pro/sla?period=${range}`);
    check('tracked tickets', psla.complianceByPriority.reduce((n, r) => n + r.total, 0), c.sla.tracked);
    check('resolution targets met', psla.complianceByPriority.reduce((n, r) => n + r.met, 0), c.sla.resolutionMet);

    currentScreen = `Analytics team tab (${range})`;
    const prod = await get(`/api/analytics-pro/productivity?period=${range}`);
    const handled = prod.users.reduce((n, u) => n + u.ticketsHandled, 0);
    const assigned = (await get(`/api/analytics-pro/tickets?period=${range}`)).statusDistribution.reduce((n, r) => n + r.count, 0);
    check('tickets handled never exceed created', Math.min(handled, created), handled);
    check('created matches ticket tab', assigned, created);

    if (['7d', '30d', '90d'].includes(range)) {
      currentScreen = `Analytics live and forecasts (${range})`;
      const adv = await get(`/api/analytics/advanced/dashboard?range=${range}`);
      check('tickets created', adv.summary.total_tickets, created);
      check('resolved', adv.tickets.resolved, c.tickets.resolved);
      check('average resolution (h)', adv.performance.avg_resolution_hours, c.resolution.avgHours ?? 0, R2);
      check('average first response (h)', adv.performance.avg_response_time, c.firstResponse.avgHours ?? 0, R2);
      check('SLA compliance (%)', adv.sla.compliance_rate, c.sla.resolutionCompliance ?? 100, R2);
      check('SLA tracked tickets', adv.sla.total, c.sla.tracked);
    }

    currentScreen = `Reports summary (${range})`;
    const rep = (await get(`/api/reports/dashboard?startDate=${encodeURIComponent(c.since)}&endDate=${encodeURIComponent(c.generatedAt)}`)).dashboard;
    check('tickets created', rep.total_tickets, created);
    check('resolved', rep.closed_tickets, c.tickets.resolved);
    check('open from this range', rep.open_tickets, c.tickets.openInPeriod);
    check('open now', rep.open_now, c.tickets.openNow);
    check('average resolution (h)', rep.avg_resolution_hours, c.resolution.avgHours ?? 0, R1);
    check('average first response (h)', rep.avg_first_response_hours, c.firstResponse.avgHours, R2);
    check('SLA compliance (%)', rep.sla_compliance_rate, c.sla.resolutionCompliance, R1);
    check('SLA tracked tickets', rep.sla_tracked_tickets, c.sla.tracked);
    check('resolution rate (%)', rep.resolution_rate, c.tickets.resolutionRate ?? 0, R1);

    currentScreen = `Operations center (${range})`;
    const perf = await get(`/api/ioc/metrics/performance?timeframe=${range}`);
    check('tickets created', perf.ticket_metrics.total_created, created);
    check('resolved', perf.ticket_metrics.total_resolved, c.tickets.resolved);
    check('resolution rate (%)', perf.ticket_metrics.resolution_rate, c.tickets.resolutionRate ?? 0, R1);
    check('average resolution (h)', perf.resolution_time.average_hours, c.resolution.avgHours ?? 0, R1);
    check('median resolution (h)', perf.resolution_time.median_hours, c.resolution.medianHours ?? 0, R1);
    check('average first response (min)', perf.response_time.average_minutes, (c.firstResponse.avgHours ?? 0) * 60, 0.2);
    check('open now', perf.current_state.open_tickets, c.tickets.openNow);
    const health = await get(`/api/ioc/health-score?timeframe=${range}`);
    // the score is rounded to a whole number and computed a moment after `core` (the SLA engine may re-evaluate in between)
    check('health: SLA compliance (%)', health.components.slaCompliance, c.sla.resolutionCompliance ?? 100, 1.1);
    if (health.components.sentiment != null && c.csat.total > 0 && health.sentimentSource === 'csat') {
      check('health: sentiment from CSAT answers', health.sentimentSamples, c.csat.total);
    }

    currentScreen = `SLA management (${range})`;
    const sla = await get(`/api/sla/dashboard?timeframe=${range}`);
    check('tracked tickets', sla.performance.totalTickets, c.sla.tracked);
    check('resolution target met (%)', sla.performance.resolutionRate, c.sla.resolutionCompliance ?? 100, R1);
    check('first response on time (%)', sla.performance.firstResponseRate, c.sla.firstResponseCompliance ?? 100, R1);
    check('tickets that missed a target', sla.performance.ticketsMissedTarget, c.sla.ticketsMissedTarget);
    check('resolution misses by type adds up', sla.breaches.filter((b) => b.breach_type === 'resolution').reduce((n, b) => n + b.breach_count, 0), c.sla.resolutionBreached);
    check('first response misses by type adds up', sla.breaches.filter((b) => b.breach_type === 'first_response').reduce((n, b) => n + b.breach_count, 0), c.sla.firstResponseBreached);
    check('policy table adds up to tracked', sla.policyPerformance.reduce((n, p) => n + p.tickets_count, 0), c.sla.tracked);
    check('average resolution (min)', sla.performance.avgResolutionTime, (c.resolution.avgHours ?? 0) * 60, 0.6);
    check('average first response (min)', sla.performance.avgFirstResponseTime, (c.firstResponse.avgHours ?? 0) * 60, 0.6);

    currentScreen = `CSAT card (${range})`;
    const csat = await get(`/api/csat/summary?days=${days}`);
    check('ratings', csat.total, c.csat.total);
    check('CSAT (%)', csat.csatPercent, c.csat.percent, R1);

    currentScreen = `Dashboards panels (${range})`;
    const to = new Date(c.generatedAt);
    const from = new Date(c.since);
    const panel = async (filters) => {
      const r = await http('POST', '/api/dashboards/query', {
        queries: [{ id: 'q', dataSource: 'tickets', metrics: [{ field: '*', aggregation: 'count', alias: 'value' }], groupBy: [], filters }],
        timeRange: { from: `custom:${from.toISOString()}`, to: `custom:${to.toISOString()}` },
      });
      if (r.status !== 200) throw new Error(`dashboard query -> HTTP ${r.status} ${r.text.slice(0, 160)}`);
      return Number(r.json.data?.[0]?.value ?? 0);
    };
    check('tickets created', await panel([]), created);
    check('open tickets (open, in progress, waiting)', await panel([{ field: 'status', operator: 'in', value: ['open', 'in_progress', 'waiting'], enabled: true }]), c.tickets.openInPeriod);
    check('tickets that missed an SLA target', await panel([{ field: 'sla_breached', operator: 'eq', value: true, enabled: true }]), c.sla.ticketsMissedTarget);
  }

  currentScreen = 'Tenant reports (30d)';
  const core30 = await get('/api/analytics/metrics/core?range=30d');
  const trep = await get('/api/tenant/admin/reports/tenants').catch(() => null);
  if (trep) {
    const mine = trep.tenants.find((t) => t.id === tenantId);
    if (mine) {
      check('tickets, last 30 days', mine.tickets30d, core30.tickets.created);
      check('resolved, last 30 days', mine.resolved30d, core30.tickets.resolved);
      check('average resolution (h)', mine.avgResolutionHours, core30.resolution.avgHours, R1);
      check('missed SLA targets', mine.slaBreaches, core30.sla.resolutionBreached);
      check('tickets total', mine.ticketsTotal, core30.tickets.totalAllTime);
      check('open now', mine.ticketsOpen, core30.tickets.openNow);
    }
    currentScreen = 'Platform overview';
    const over = await get('/api/tenant/admin/overview');
    check('tickets across all tenants', over.totals.tickets, trep.tenants.reduce((n, t) => n + t.ticketsTotal, 0));
    check('open tickets across all tenants', over.totals.openTickets, trep.tenants.reduce((n, t) => n + t.ticketsOpen, 0));
    const row = over.tenants.find((t) => t.id === tenantId);
    if (row) check('this tenant: open tickets', row.openTickets, core30.tickets.openNow);
  }
}

try {
  await run();
} catch (e) {
  console.error(`\nmetrics-consistency: ${e.message}`);
  process.exit(2);
}

const failed = results.filter((r) => !r.ok);
let lastScreen = '';
for (const r of results) {
  if (r.screen !== lastScreen) { console.log(`\n${r.screen}`); lastScreen = r.screen; }
  console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${r.label}: ${r.actual}${r.ok ? '' : ` (expected ${r.expected})`}`);
}
console.log(`\n${results.length - failed.length}/${results.length} comparisons matched${failed.length ? `, ${failed.length} FAILED` : ''}`);
process.exit(failed.length ? 1 : 0);
