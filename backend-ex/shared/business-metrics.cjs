/**
 * Business and infrastructure metrics shared by the services (Prometheus, prom-client).
 *
 * Every family is registered on the registry that /metrics already serves (shared/simple-metrics.cjs), so a service
 * only has to call the record* helpers (or an init*() function) to see the samples appear. The set of families is the
 * one the alert rules and Grafana dashboards under backend-ex/monitoring use; `npm run check:monitoring` verifies that
 * every metric a rule or a panel needs is declared here (or in simple-metrics.cjs).
 *
 * Label rules (never break them): labels have a small, fixed set of values. No user ids, e-mail addresses, ticket ids,
 * tenant ids, URLs or free text. Values that come from a request go through bounded() first.
 *
 * Counters that belong to a service are started at 0 by that service's init*() function, so rate(), increase() and
 * absent() work from the first scrape and dashboards are not empty before the first event.
 */

const promClient = require('prom-client');
const { register } = require('./simple-metrics.cjs');

const TICKET_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];
const TICKET_PRIORITIES = ['low', 'medium', 'high', 'critical'];
const AUTH_RESULTS = ['success', 'failure', 'locked', 'mfa_failed'];
const AUTH_METHODS = ['password', 'mfa', 'sso'];
const TOKEN_OPERATIONS = ['issue', 'refresh', 'revoke'];
const TOKEN_RESULTS = ['success', 'failure'];
const TICKET_OPERATIONS = ['create', 'update', 'delete', 'bulk_update', 'bulk_delete'];
const SLA_BREACH_TYPES = ['first_response', 'resolution', 'escalation'];
const SLA_WARNING_TYPES = ['first_response', 'resolution'];
const WORKFLOW_STATUSES = ['completed', 'failed', 'waiting', 'cancelled'];
const DB_OPERATIONS = ['select', 'insert', 'update', 'delete', 'other'];
const DB_POOL_STATES = ['total', 'active', 'idle', 'waiting'];
const CACHE_OPERATIONS = ['get', 'set', 'del', 'other'];
const CACHE_RESULTS = ['hit', 'miss', 'ok', 'unavailable'];

/** A value from a closed list, or 'other' (also used for the previous status of a bulk update: 'unknown'). */
function bounded(value, allowed, fallback = 'other') {
  const v = String(value == null ? '' : value).toLowerCase();
  return allowed.includes(v) ? v : fallback;
}

function counter(name, help, labelNames = []) {
  return new promClient.Counter({ name, help, labelNames, registers: [register] });
}
function gauge(name, help, labelNames = [], collect) {
  return new promClient.Gauge({ name, help, labelNames, registers: [register], ...(collect ? { collect } : {}) });
}

// ---- authentication (auth-service, sso-service) -------------------------------------------------------------------
const authAttempts = counter(
  'auth_attempts_total',
  'Sign-in attempts. result: success (credentials accepted; an account with two-step verification counts again at the mfa step), failure (wrong credentials or denied by the tenant security policy), locked (refused by the per-IP / per-account failure limit), mfa_failed (wrong second-factor code).',
  ['result', 'method']
);
const tokenOperations = counter(
  'auth_token_operations_total',
  'Session token operations: issue (new session), refresh (refresh-token rotation; a refused or replayed refresh token is a failure), revoke (logout).',
  ['operation', 'result']
);
const activeSessions = gauge('auth_active_sessions', 'Signed-in sessions that are still valid (unused, unrevoked, unexpired refresh tokens).');

// ---- tickets (ticket-service) ---------------------------------------------------------------------------------------
const ticketOperations = counter('ticket_operations_total', 'Ticket write operations handled by the ticket-service.', ['operation', 'priority']);
const ticketStatusChanges = counter(
  'ticket_status_changes_total',
  'Ticket status transitions. from_status is "other" when the previous status was not read (bulk update).',
  ['from_status', 'to_status']
);
const ticketsByStatus = gauge('tickets_by_status', 'Tickets per status across all tenants (refreshed every 30s from one grouped COUNT).', ['status']);
const activeTickets = gauge('tickets_active', 'Tickets that still need work (open, in_progress or waiting) across all tenants.');
// The ratios carry a constant `window` label on purpose: a prom-client gauge without labels cannot be removed (reset() leaves a 0),
// but "no data" must not be reported as 0%.
const csatSatisfiedRatio = gauge('csat_satisfied_ratio', 'Share of customer satisfaction answers rated "good" in the last 30 days (0 to 1). Absent when there are no answers.', ['window']);
const csatResponses = gauge('csat_responses', 'Customer satisfaction answers received in the last 30 days.');

// ---- SLA (sla-service) -------------------------------------------------------------------------------------------------
const slaBreaches = counter('sla_breaches_total', 'SLA breaches recorded (each ticket / policy / type is counted once).', ['priority', 'breach_type']);
const slaComplianceRatio = gauge('sla_compliance_ratio', 'Share of SLA-tracked tickets created in the last 30 days that met both their first-response and resolution target (0 to 1). Absent when no ticket is tracked.', ['window']);
const slaTrackedTickets = gauge('sla_tracked_tickets', 'SLA-tracked tickets created in the last 30 days (the sample behind sla_compliance_ratio).');
const slaWarnings = counter('sla_warnings_total', 'Tickets that reached 80% of their SLA time without a breach yet (counted once per ticket and type).', ['priority', 'warning_type']);

// ---- workflows (workflow-service) ------------------------------------------------------------------------------------
const workflowExecutions = counter('workflow_executions_total', 'Workflow execution outcomes.', ['status']);

// ---- websocket-service --------------------------------------------------------------------------------------------------
const websocketConnections = gauge('websocket_connections_active', 'Authenticated Socket.IO connections currently open.');

// ---- tenant isolation (every service that uses shared/central-auth.js) -----------------------------------------------
const tenantIsolationViolations = counter(
  'tenant_isolation_violations_total',
  'Requests blocked because the signed-in user asked for another tenant (x-tenant-id differs from the token). Blocked with 403; no data was returned.'
);

// ---- database (every service that creates its pool with microservices/shared/database.js) ---------------------------
const dbPoolConnections = gauge('db_pool_connections', 'Database pool connections by state (total = open, active = in use, idle, waiting = callers queued for a connection).', ['state']);
const dbPoolMax = gauge('db_pool_max_connections', 'Configured maximum size of the database pool (sum over the service\'s pools).');
const dbQueries = counter('db_queries_total', 'Queries issued through pool.query() by statement type.', ['operation', 'status']);
const dbQueryDuration = new promClient.Histogram({
  name: 'db_query_duration_ms',
  help: 'Duration of queries issued through pool.query() in milliseconds.',
  labelNames: ['operation'],
  buckets: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
  registers: [register]
});
const dbErrors = counter('db_errors_total', 'Failed queries by PostgreSQL error class (first 2 characters of the SQLSTATE code, e.g. 23 = constraint violation).', ['operation', 'error_type']);

// ---- cache (shared/optional-redis.cjs) -------------------------------------------------------------------------------
const cacheOperations = counter('cache_operations_total', 'Redis cache commands. result: hit / miss for get, ok for set and del, unavailable when Redis is not connected.', ['operation', 'result']);
const cacheHits = counter('cache_hits_total', 'Cache reads that found a value.');
const cacheMisses = counter('cache_misses_total', 'Cache reads that found nothing (or Redis was unavailable).');

// ---- zero samples -----------------------------------------------------------------------------------------------------
function touch(metric, labelSets) {
  for (const labels of labelSets) metric.labels(...labels).inc(0);
}
function product(...lists) {
  return lists.reduce((acc, list) => acc.flatMap((a) => list.map((b) => [...a, b])), [[]]);
}

const init = {
  auth() {
    touch(authAttempts, product(AUTH_RESULTS, AUTH_METHODS));
    touch(tokenOperations, product(TOKEN_OPERATIONS, TOKEN_RESULTS));
    activeSessions.set(0);
  },
  tickets() {
    touch(ticketOperations, product(TICKET_OPERATIONS, TICKET_PRIORITIES));
    for (const s of TICKET_STATUSES) ticketsByStatus.set({ status: s }, 0);
    activeTickets.set(0);
  },
  sla() {
    touch(slaBreaches, product(TICKET_PRIORITIES, SLA_BREACH_TYPES));
    touch(slaWarnings, product(TICKET_PRIORITIES, SLA_WARNING_TYPES));
  },
  workflow() {
    touch(workflowExecutions, product(WORKFLOW_STATUSES));
  },
  websocket() {
    websocketConnections.set(0);
  },
};

// Families every service shares start at 0 as soon as the module is loaded.
tenantIsolationViolations.inc(0);
touch(cacheOperations, product(CACHE_OPERATIONS, CACHE_RESULTS));
cacheHits.inc(0);
cacheMisses.inc(0);

// ---- recording helpers ----------------------------------------------------------------------------------------------------
// Extra trailing arguments (the old tenant id / category parameters) are accepted and ignored on purpose.
const businessMetrics = {
  recordAuthAttempt(result, method = 'password') {
    authAttempts.labels(bounded(result, AUTH_RESULTS), bounded(method, AUTH_METHODS)).inc();
  },
  recordTokenOperation(operation, result = 'success') {
    tokenOperations.labels(bounded(operation, TOKEN_OPERATIONS), bounded(result, TOKEN_RESULTS)).inc();
  },
  updateActiveSessions(count) {
    activeSessions.set(Number(count) || 0);
  },
  recordTicketOperation(operation, priority = 'medium') {
    ticketOperations.labels(bounded(operation, TICKET_OPERATIONS), bounded(priority, TICKET_PRIORITIES)).inc();
  },
  recordStatusChange(fromStatus, toStatus) {
    ticketStatusChanges.labels(bounded(fromStatus, TICKET_STATUSES), bounded(toStatus, TICKET_STATUSES)).inc();
  },
  recordSLABreach(priority, breachType) {
    slaBreaches.labels(bounded(priority, TICKET_PRIORITIES), bounded(breachType, SLA_BREACH_TYPES)).inc();
  },
  recordSLAWarning(priority, warningType) {
    slaWarnings.labels(bounded(priority, TICKET_PRIORITIES), bounded(warningType, SLA_WARNING_TYPES)).inc();
  },
  recordWorkflowExecution(status) {
    workflowExecutions.labels(bounded(status, WORKFLOW_STATUSES)).inc();
  },
  recordTenantIsolationViolation() {
    tenantIsolationViolations.inc();
  },
  recordCacheOperation(operation, result) {
    cacheOperations.labels(bounded(operation, CACHE_OPERATIONS), bounded(result, CACHE_RESULTS)).inc();
    if (operation === 'get' && result === 'hit') cacheHits.inc();
    if (operation === 'get' && (result === 'miss' || result === 'unavailable')) cacheMisses.inc();
  },
};

/** Counts a query (type = first SQL word) and its duration; `error` is the pg error object of a failed one. */
function recordDbQuery(sqlOrOperation, durationMs, error = null) {
  const first = String(sqlOrOperation || '').trim().split(/\s+/, 1)[0].toLowerCase();
  const operation = bounded(first === 'with' ? 'select' : first, DB_OPERATIONS);
  dbQueries.labels(operation, error ? 'error' : 'success').inc();
  dbQueryDuration.labels(operation).observe(Number(durationMs) || 0);
  if (error) dbErrors.labels(operation, String((error && error.code) || 'unknown').slice(0, 2)).inc();
}

// ---- pool gauges + query timing (one helper for every service) ---------------------------------------------------------
const pools = new Set();

dbPoolConnections.collect = function collectPools() {
  if (pools.size === 0) { this.reset(); return; } // a service without a pool exports no pool samples at all
  let total = 0, idle = 0, waiting = 0;
  for (const pool of pools) {
    total += pool.totalCount || 0;
    idle += pool.idleCount || 0;
    waiting += pool.waitingCount || 0;
  }
  this.set({ state: 'total' }, total);
  this.set({ state: 'idle' }, idle);
  this.set({ state: 'waiting' }, waiting);
  this.set({ state: 'active' }, Math.max(0, total - idle));
};
// A service may build a second pool it never uses (the default one exported by microservices/shared/database.js), so the
// limit only counts pools that have been used; with none used yet it is the largest configured size.
const usedPools = new WeakSet();
dbPoolMax.collect = function collectPoolMax() {
  if (pools.size === 0) { this.reset(); return; }
  const sizeOf = (pool) => (pool.options && Number(pool.options.max)) || 0;
  let used = 0, largest = 0;
  for (const pool of pools) {
    if (pool.totalCount > 0) usedPools.add(pool);
    largest = Math.max(largest, sizeOf(pool));
    if (usedPools.has(pool)) used += sizeOf(pool);
  }
  this.set(used || largest);
};

/**
 * Registers a pg Pool: its size is exported on every scrape (db_pool_connections, db_pool_max_connections) and
 * promise-style pool.query() calls are counted and timed (db_queries_total, db_query_duration_ms, db_errors_total).
 * Safe to call twice for the same pool. Returns the pool.
 */
function instrumentPool(pool) {
  if (!pool || pools.has(pool)) return pool;
  pools.add(pool);
  if (typeof pool.query === 'function' && !pool.query.__ftMetrics) {
    const original = pool.query.bind(pool);
    const wrapped = function query(...args) {
      if (typeof args[args.length - 1] === 'function') return original(...args); // callback style: not timed
      usedPools.add(pool);
      const started = process.hrtime.bigint();
      const sql = typeof args[0] === 'string' ? args[0] : args[0] && args[0].text;
      const done = (error) => {
        try { recordDbQuery(sql, Number(process.hrtime.bigint() - started) / 1e6, error); } catch { /* metrics never break a query */ }
      };
      const result = original(...args);
      if (!result || typeof result.then !== 'function') return result;
      return result.then((rows) => { done(null); return rows; }, (error) => { done(error || {}); throw error; });
    };
    wrapped.__ftMetrics = true;
    pool.query = wrapped;
  }
  return pool;
}

// ---- gauges refreshed from the database on a timer -----------------------------------------------------------------------
function startTimer(fn, intervalMs) {
  const run = async () => { try { await fn(); } catch (e) { console.warn(`[metrics] refresh failed: ${e.message}`); } };
  run();
  const timer = setInterval(run, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

/** ticket-service: tickets_by_status, tickets_active and the CSAT gauges (two cheap aggregate queries every 30s). */
async function refreshTicketGauges(pool) {
  const byStatus = await pool.query('SELECT status::text AS status, COUNT(*)::int AS n FROM tickets GROUP BY status');
  const counts = new Map(byStatus.rows.map((r) => [r.status, r.n]));
  for (const s of TICKET_STATUSES) ticketsByStatus.set({ status: s }, counts.get(s) || 0);
  activeTickets.set(['open', 'in_progress', 'waiting'].reduce((sum, s) => sum + (counts.get(s) || 0), 0));
  try {
    const csat = await pool.query(
      "SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE rating = 'good')::int AS good FROM ticket_csat WHERE created_at > NOW() - INTERVAL '30 days'"
    );
    const { n, good } = csat.rows[0] || { n: 0, good: 0 };
    csatResponses.set(n);
    if (n > 0) csatSatisfiedRatio.set({ window: '30d' }, good / n); else csatSatisfiedRatio.reset();
  } catch (e) {
    // the ticket_csat table comes from migration 223; without it the CSAT gauges stay absent
    csatResponses.reset();
    csatSatisfiedRatio.reset();
  }
}
function startTicketGauges(pool, intervalMs = 30000) {
  return startTimer(() => refreshTicketGauges(pool), intervalMs);
}

/** sla-service: sla_compliance_ratio / sla_tracked_tickets every 60s, from sla_metrics (the table every SLA number reads). */
async function refreshSlaCompliance(pool) {
  const r = await pool.query(
    `SELECT COUNT(*)::int AS n,
            COUNT(*) FILTER (WHERE NOT (COALESCE(first_response_breached, false) OR COALESCE(resolution_time_breached, false)))::int AS met
       FROM sla_metrics WHERE created_at > NOW() - INTERVAL '30 days'`
  );
  const { n, met } = r.rows[0];
  slaTrackedTickets.set(n);
  if (n > 0) slaComplianceRatio.set({ window: '30d' }, met / n); else slaComplianceRatio.reset();
}
function startSlaComplianceGauge(pool, intervalMs = 60000) {
  return startTimer(() => refreshSlaCompliance(pool), intervalMs);
}

/** auth-service: auth_active_sessions every 30s. */
async function refreshActiveSessions(pool) {
  const r = await pool.query('SELECT COUNT(*)::int AS n FROM auth_refresh_tokens WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()');
  activeSessions.set(r.rows[0].n);
}
function startActiveSessionGauge(pool, intervalMs = 30000) {
  return startTimer(() => refreshActiveSessions(pool), intervalMs);
}

/** websocket-service: gauge read from a callback on every scrape. */
function trackWebsocketConnections(getCount) {
  websocketConnections.collect = function collectConnections() {
    this.set(Number(getCount()) || 0);
  };
}

// ---- SLA warnings: counted once per ticket and type ---------------------------------------------------------------------
const warned = new Set();
let warningsSeeded = false;
/**
 * Counts an SLA warning the first time it is seen. The first full evaluation after a start only remembers what is
 * already past 80% (seed = true), so a restart does not count the same tickets again.
 */
function noteSlaWarning(ticketId, priority, warningType, { seed = false } = {}) {
  const key = `${ticketId}:${warningType}`;
  if (warned.has(key)) return false;
  if (warned.size > 100000) warned.clear();
  warned.add(key);
  if (!seed) businessMetrics.recordSLAWarning(priority, warningType);
  return !seed;
}
function markSlaWarningsSeeded() { warningsSeeded = true; }
function slaWarningsSeeded() { return warningsSeeded; }

module.exports = {
  bounded,
  init,
  businessMetrics,
  recordDbQuery,
  instrumentPool,
  startTicketGauges,
  refreshTicketGauges,
  startActiveSessionGauge,
  refreshActiveSessions,
  startSlaComplianceGauge,
  refreshSlaCompliance,
  trackWebsocketConnections,
  noteSlaWarning,
  markSlaWarningsSeeded,
  slaWarningsSeeded,
  TICKET_STATUSES,
  TICKET_PRIORITIES,
  metrics: {
    authAttempts,
    tokenOperations,
    activeSessions,
    ticketOperations,
    ticketStatusChanges,
    ticketsByStatus,
    activeTickets,
    csatSatisfiedRatio,
    csatResponses,
    slaBreaches,
    slaWarnings,
    slaComplianceRatio,
    slaTrackedTickets,
    workflowExecutions,
    websocketConnections,
    tenantIsolationViolations,
    dbPoolConnections,
    dbPoolMax,
    dbQueries,
    dbQueryDuration,
    dbErrors,
    cacheOperations,
    cacheHits,
    cacheMisses,
  },
};
