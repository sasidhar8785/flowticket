/**
 * Core ticket metrics: the ONE place that defines the numbers every screen shows for tickets.
 *
 * Dashboard, Analytics, Reports, Dashboards panels, Operations center, SLA management, admin overviews and the tenant
 * report all call this module (directly, or through analytics-service GET /api/analytics/metrics/core), so the same
 * metric always has the same value for the same period.
 *
 * DEFINITIONS (all tenant-scoped, tickets with status "deleted" are never counted)
 *
 *   period            A rolling window ending now: 24h, 7d, 30d, 90d, 1y or all. The "cohort" is every ticket CREATED in
 *                     the period. Every period metric below is measured on that cohort, so "resolved 39 of 71 created"
 *                     always adds up.
 *   open              status in (open, in_progress, waiting). `openNow` is the live backlog (not limited to the period);
 *                     `openInPeriod` is the part of the cohort that is still open.
 *   resolved          status in (resolved, closed). `resolutionRate` = resolved / created, in percent.
 *   resolution time   resolved_at - created_at (wall clock hours) of the resolved tickets in the cohort. Average and
 *                     median. Never updated_at: that column also moves when a ticket is edited, commented or closed.
 *   first response    first_response_at - created_at (wall clock hours) of the cohort tickets that have one. first_response_at
 *                     is written by the SLA engine (first public reply by someone other than the requester).
 *   SLA compliance    sla_metrics (the SLA engine's table, one row per tracked ticket) joined to the cohort. A ticket
 *                     "met" its SLA when resolution_time_breached is false; first-response compliance is the same on
 *                     first_response_breached. `ticketsMissedTarget` counts each ticket once even when it missed both.
 *   CSAT              good / (good + neutral + bad) in percent, over the ratings SUBMITTED in the period (ticket_csat).
 */

export const CORE_RANGES = ['24h', '7d', '30d', '90d', '1y', 'all'];

const OPEN_STATUSES = ['open', 'in_progress', 'waiting'];
const RESOLVED_STATUSES = ['resolved', 'closed'];

const HOUR_MS = 3_600_000;

/**
 * Normalise a range/period/timeframe query value into { key, label, since, until, hours }. Unknown input -> 30d.
 * Besides the presets, `{ from, to }` (Dates or ISO strings) gives a custom window, e.g. the Reports date picker.
 */
export function resolveRange(input, now = Date.now()) {
  if (input && typeof input === 'object' && (input.from || input.since)) {
    const from = new Date(input.from || input.since);
    const to = input.to || input.until ? new Date(input.to || input.until) : null;
    if (!Number.isNaN(from.getTime()) && (!to || !Number.isNaN(to.getTime()))) {
      const day = (d) => d.toISOString().slice(0, 10);
      const hours = Math.round(((to ? to.getTime() : now) - from.getTime()) / HOUR_MS);
      const presetDays = hours % 24 === 0 ? hours / 24 : null;
      return {
        key: 'custom',
        label: presetDays && [7, 30, 90].includes(presetDays) && Math.abs((to ? to.getTime() : now) - now) < 2 * 86_400_000
          ? `Last ${presetDays} days`
          : `${day(from)} to ${day(to || new Date(now))}`,
        since: from, until: to, hours,
      };
    }
  }
  const raw = String(input ?? '30d').trim().toLowerCase();
  if (raw === 'all' || raw === 'all-time' || raw === 'alltime') {
    return { key: 'all', label: 'All time', since: null, until: null, hours: null };
  }
  if (raw === '1y' || raw === '365d' || raw === '12m') {
    return { key: '1y', label: 'Last 12 months', since: new Date(now - 365 * 24 * HOUR_MS), until: null, hours: 365 * 24 };
  }
  const m = raw.match(/^(\d{1,4})\s*([hdwm])$/);
  let hours = 30 * 24;
  if (m) {
    const n = Math.max(1, parseInt(m[1], 10));
    hours = { h: n, d: n * 24, w: n * 24 * 7, m: n * 24 * 30 }[m[2]];
  }
  let key;
  let label;
  if (hours % 24 === 0) {
    const days = hours / 24;
    key = `${days}d`;
    label = days === 1 ? 'Last 24 hours' : `Last ${days} days`;
  } else {
    key = `${hours}h`;
    label = `Last ${hours} hours`;
  }
  if (hours === 24) key = '24h';
  return { key, label, since: new Date(now - hours * HOUR_MS), until: null, hours };
}

const num = (v, digits = 1) => {
  if (v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};
const pct = (part, whole) => (whole > 0 ? num((part / whole) * 100, 1) : null);

/**
 * @param {{ query: Function }} db  pg Pool or Client
 * @param {string} tenantId
 * @param {string} [range]          24h | 7d | 30d | 90d | 1y | all (also 12h, 14d, ...)
 */
export async function getCoreMetrics(db, tenantId, range = '30d') {
  const r = resolveRange(range);

  // Sequential on purpose: one request borrows one connection (the dev stack runs ~30 services against one database).
  const allTime = await db.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status::text = ANY($2))::int AS open_now,
            COUNT(*) FILTER (WHERE status::text = ANY($2) AND assigned_to IS NULL)::int AS unassigned_open,
            COUNT(*) FILTER (WHERE status::text = ANY($3))::int AS resolved_total
       FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted'`,
    [tenantId, OPEN_STATUSES, RESOLVED_STATUSES]
  );
  const cohort = await db.query(
    `SELECT COUNT(*)::int AS created,
            COUNT(*) FILTER (WHERE status::text = ANY($3))::int AS open_in_period,
            COUNT(*) FILTER (WHERE status::text = ANY($4))::int AS resolved,
            COUNT(*) FILTER (WHERE status::text = 'cancelled')::int AS cancelled,
            COUNT(*) FILTER (WHERE status::text = ANY($4) AND resolved_at IS NOT NULL AND resolved_at >= created_at)::int AS res_n,
            AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600.0)
              FILTER (WHERE status::text = ANY($4) AND resolved_at IS NOT NULL AND resolved_at >= created_at) AS res_avg_h,
            (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600.0)
              FILTER (WHERE status::text = ANY($4) AND resolved_at IS NOT NULL AND resolved_at >= created_at)) AS res_med_h,
            COUNT(*) FILTER (WHERE first_response_at IS NOT NULL AND first_response_at >= created_at)::int AS fr_n,
            AVG(EXTRACT(EPOCH FROM (first_response_at - created_at)) / 3600.0)
              FILTER (WHERE first_response_at IS NOT NULL AND first_response_at >= created_at) AS fr_avg_h,
            (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_response_at - created_at)) / 3600.0)
              FILTER (WHERE first_response_at IS NOT NULL AND first_response_at >= created_at)) AS fr_med_h
       FROM tickets
      WHERE tenant_id = $1 AND status::text <> 'deleted' AND ($2::timestamptz IS NULL OR created_at >= $2) AND ($5::timestamptz IS NULL OR created_at <= $5)`,
    [tenantId, r.since, OPEN_STATUSES, RESOLVED_STATUSES, r.until]
  );
  const sla = await db.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE NOT COALESCE(sm.resolution_time_breached, false))::int AS resolution_met,
            COUNT(*) FILTER (WHERE NOT COALESCE(sm.first_response_breached, false))::int AS first_response_met,
            COUNT(*) FILTER (WHERE COALESCE(sm.first_response_breached, false) OR COALESCE(sm.resolution_time_breached, false))::int AS missed_any
       FROM tickets t
       JOIN sla_metrics sm ON sm.ticket_id = t.id
      WHERE t.tenant_id = $1 AND t.status::text <> 'deleted' AND ($2::timestamptz IS NULL OR t.created_at >= $2)
        AND ($3::timestamptz IS NULL OR t.created_at <= $3)`,
    [tenantId, r.since, r.until]
  );
  const csat = await db.query(
    `SELECT COUNT(*) FILTER (WHERE rating = 'good')::int AS good,
            COUNT(*) FILTER (WHERE rating = 'neutral')::int AS neutral,
            COUNT(*) FILTER (WHERE rating = 'bad')::int AS bad
       FROM ticket_csat WHERE tenant_id = $1 AND ($2::timestamptz IS NULL OR created_at >= $2)
        AND ($3::timestamptz IS NULL OR created_at <= $3)`,
    [tenantId, r.since, r.until]
  ).catch(() => ({ rows: [{ good: 0, neutral: 0, bad: 0 }] }));

  const a = allTime.rows[0];
  const c = cohort.rows[0];
  const s = sla.rows[0];
  const f = csat.rows[0];
  const csatTotal = f.good + f.neutral + f.bad;

  return {
    range: r.key,
    label: r.label,
    since: r.since ? r.since.toISOString() : null,
    until: r.until ? r.until.toISOString() : null,
    generatedAt: new Date().toISOString(),
    tickets: {
      totalAllTime: a.total,
      openNow: a.open_now,
      unassignedOpenNow: a.unassigned_open,
      created: c.created,
      resolved: c.resolved,
      cancelled: c.cancelled,
      openInPeriod: c.open_in_period,
      resolutionRate: pct(c.resolved, c.created),
    },
    resolution: { count: c.res_n, avgHours: num(c.res_avg_h), medianHours: num(c.res_med_h) },
    firstResponse: { count: c.fr_n, avgHours: num(c.fr_avg_h, 2), medianHours: num(c.fr_med_h, 2) },
    sla: {
      tracked: s.total,
      resolutionMet: s.resolution_met,
      resolutionBreached: s.total - s.resolution_met,
      ticketsMissedTarget: s.missed_any,
      firstResponseMet: s.first_response_met,
      firstResponseBreached: s.total - s.first_response_met,
      resolutionCompliance: pct(s.resolution_met, s.total),
      firstResponseCompliance: pct(s.first_response_met, s.total),
    },
    csat: { total: csatTotal, good: f.good, neutral: f.neutral, bad: f.bad, percent: pct(f.good, csatTotal) },
  };
}

export const hoursToMinutes = (h) => (h == null ? null : num(h * 60, 1));
