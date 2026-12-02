/**
 * The admin tools of the performance service: cache statistics / warm / clear, database optimization suggestions, real
 * metrics and a load test runner with hard safety limits. Dependency injected (pool, redis), no Express.
 *
 * Safety: database "optimization" only ever READS statistics (plus an optional ANALYZE, which only refreshes planner
 * statistics); nothing is created, dropped or deleted. The load test can only call the /health endpoint of a registered
 * FlowTicket service on this machine's service ports (never an arbitrary URL), at most PERF_LOAD_TEST_MAX_RPS requests per
 * second (default 50) for at most PERF_LOAD_TEST_MAX_SECONDS seconds (default 30), with a bounded number of requests in
 * flight and one test at a time.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const registry = require('../../shared/service-registry.cjs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const assertTenant = (tenantId) => {
  if (!UUID_RE.test(String(tenantId))) throw new Error('A valid tenant is required');
};

// ---------------------------------------------------------------------------------------------------------------------
// Cache (Redis)
// ---------------------------------------------------------------------------------------------------------------------

const redisReady = (redis) => redis && redis.status === 'ready';

async function scanKeys(redis, pattern, { max = 100000 } = {}) {
  const keys = [];
  let cursor = '0';
  do {
    const [next, batch] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
    cursor = next;
    keys.push(...batch);
  } while (cursor !== '0' && keys.length < max);
  return keys;
}

const infoField = (info, name) => info.split('\n').find((line) => line.startsWith(`${name}:`))?.split(':')[1]?.trim();

export async function cacheStats({ redis, tenantId }) {
  assertTenant(tenantId);
  if (!redisReady(redis)) return { available: false, reason: 'Redis is not reachable, so nothing is cached right now.' };
  const [info, keyspace] = await Promise.all([redis.info(), redis.dbsize()]);
  const hits = parseInt(infoField(info, 'keyspace_hits') || '0', 10);
  const misses = parseInt(infoField(info, 'keyspace_misses') || '0', 10);
  const tenantKeys = await scanKeys(redis, `tenant:${tenantId}:*`, { max: 5000 });
  return {
    available: true,
    usedMemory: infoField(info, 'used_memory_human') || null,
    totalKeys: keyspace,
    hits,
    misses,
    hitRatePercent: hits + misses > 0 ? Math.round((hits / (hits + misses)) * 1000) / 10 : null,
    uptimeSeconds: parseInt(infoField(info, 'uptime_in_seconds') || '0', 10),
    tenantKeyCount: tenantKeys.length,
    tenantKeys: tenantKeys.slice(0, 20)
  };
}

export async function clearTenantCache({ redis, tenantId }) {
  assertTenant(tenantId);
  if (!redisReady(redis)) throw new Error('Redis is not reachable');
  const pattern = `tenant:${tenantId}:*`;
  const keys = await scanKeys(redis, pattern);
  for (let i = 0; i < keys.length; i += 500) await redis.del(...keys.slice(i, i + 500));
  return { clearedKeys: keys.length, pattern };
}

export async function warmTenantCache({ redis, pool, tenantId }) {
  assertTenant(tenantId);
  if (!redisReady(redis)) throw new Error('Redis is not reachable');
  const prefix = `tenant:${tenantId}:performance:warm`;
  const tickets = await pool.query('SELECT id, title, status, priority, updated_at FROM tickets WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 100', [tenantId]);
  await redis.setex(`${prefix}:tickets`, 3600, JSON.stringify(tickets.rows));
  const users = await pool.query(
    `SELECT u.id, u.name, u.email FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id WHERE tm.tenant_id = $1 LIMIT 500`,
    [tenantId]
  );
  await redis.setex(`${prefix}:users`, 3600, JSON.stringify(users.rows));
  return { cached: ['tickets', 'users'], ttlSeconds: 3600, entries: tickets.rows.length + users.rows.length };
}

// ---------------------------------------------------------------------------------------------------------------------
// Database suggestions
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Reads pg_stat_* views and returns suggestions. Nothing is changed unless `apply` is true, which only runs ANALYZE on the
 * tables that look stale (planner statistics, harmless).
 */
export async function analyzeDatabase({ pool, apply = false }) {
  const tables = (await pool.query(`
    SELECT s.relname AS table, s.n_live_tup::bigint AS rows, s.n_dead_tup::bigint AS dead_rows,
           s.seq_scan::bigint AS seq_scans, s.seq_tup_read::bigint AS seq_rows_read, COALESCE(s.idx_scan, 0)::bigint AS index_scans,
           pg_total_relation_size(s.relid)::bigint AS bytes, s.last_autovacuum, s.last_autoanalyze, s.last_analyze
      FROM pg_stat_user_tables s
     WHERE s.schemaname = 'public'
     ORDER BY pg_total_relation_size(s.relid) DESC
     LIMIT 40
  `)).rows;

  const suggestions = [];
  for (const t of tables) {
    const rows = Number(t.rows);
    const seq = Number(t.seq_scans);
    const idx = Number(t.index_scans);
    const dead = Number(t.dead_rows);
    if (rows > 5000 && seq > 100 && seq > idx * 2) {
      suggestions.push({
        kind: 'index', severity: seq > 5000 ? 'high' : 'medium', table: t.table,
        message: `${t.table} (${rows.toLocaleString('en-US')} rows) was read by ${seq.toLocaleString('en-US')} sequential scans but only ${idx.toLocaleString('en-US')} index scans. Add an index on the columns used in its WHERE clauses.`
      });
    }
    if (rows > 1000 && dead > rows * 0.2) {
      suggestions.push({
        kind: 'bloat', severity: dead > rows ? 'high' : 'medium', table: t.table,
        message: `${t.table} has ${dead.toLocaleString('en-US')} dead rows (${Math.round((dead / Math.max(rows, 1)) * 100)}% of live rows). A VACUUM will reclaim the space; check that autovacuum is running.`
      });
    }
  }

  const unusedIndexes = (await pool.query(`
    SELECT s.relname AS table, s.indexrelname AS index, s.idx_scan::bigint AS scans, pg_relation_size(s.indexrelid)::bigint AS bytes
      FROM pg_stat_user_indexes s
      JOIN pg_index i ON i.indexrelid = s.indexrelid
     WHERE s.schemaname = 'public' AND s.idx_scan = 0 AND NOT i.indisunique AND NOT i.indisprimary AND pg_relation_size(s.indexrelid) > 65536
     ORDER BY pg_relation_size(s.indexrelid) DESC
     LIMIT 15
  `)).rows;
  for (const u of unusedIndexes.slice(0, 5)) {
    suggestions.push({
      kind: 'unused-index', severity: 'low', table: u.table,
      message: `Index ${u.index} on ${u.table} (${Math.round(Number(u.bytes) / 1024)} KB) has never been used since statistics were last reset. It slows down writes: consider dropping it after checking it is not for rare reports.`
    });
  }

  const extension = (await pool.query(`SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'`)).rows.length > 0;
  let slowQueries = { enabled: false, rows: [] };
  if (extension) {
    try {
      const r = await pool.query(`SELECT left(query, 300) AS query, calls::bigint, round(mean_exec_time::numeric, 1) AS mean_ms FROM pg_stat_statements WHERE mean_exec_time > 100 ORDER BY mean_exec_time DESC LIMIT 10`);
      slowQueries = { enabled: true, rows: r.rows };
    } catch {
      slowQueries = { enabled: false, rows: [] };
    }
  }

  let applied = null;
  if (apply) {
    const stale = tables.filter((t) => !t.last_analyze && !t.last_autoanalyze).map((t) => t.table).filter((n) => /^[a-z_][a-z0-9_]*$/.test(n));
    for (const name of stale) await pool.query(`ANALYZE "${name}"`);
    applied = { analyzedTables: stale };
  }

  const db = (await pool.query(`
    SELECT numbackends, xact_commit::bigint, xact_rollback::bigint, blks_hit::bigint, blks_read::bigint, pg_database_size(current_database())::bigint AS bytes
      FROM pg_stat_database WHERE datname = current_database()
  `)).rows[0];
  return {
    summary: {
      databaseBytes: Number(db?.bytes || 0),
      connections: Number(db?.numbackends || 0),
      cacheHitRatioPercent: db && Number(db.blks_hit) + Number(db.blks_read) > 0 ? Math.round((Number(db.blks_hit) / (Number(db.blks_hit) + Number(db.blks_read))) * 1000) / 10 : null,
      tablesChecked: tables.length,
      suggestionCount: suggestions.length
    },
    suggestions,
    tables: tables.slice(0, 15).map((t) => ({ table: t.table, rows: Number(t.rows), deadRows: Number(t.dead_rows), seqScans: Number(t.seq_scans), indexScans: Number(t.index_scans), bytes: Number(t.bytes) })),
    unusedIndexes: unusedIndexes.map((u) => ({ table: u.table, index: u.index, bytes: Number(u.bytes) })),
    slowQueries,
    applied
  };
}

/** Nightly housekeeping: expired session tokens (audit logs follow their own retention policy and are never touched here). */
export async function housekeeping({ pool }) {
  const tokens = await pool.query(`DELETE FROM auth_refresh_tokens WHERE expires_at < NOW() - INTERVAL '30 days'`);
  const markers = await pool.query(`DELETE FROM auth_revoked_tokens WHERE expires_at < NOW() - INTERVAL '1 day'`);
  return { expiredRefreshTokensDeleted: tokens.rowCount, expiredRevocationMarkersDeleted: markers.rowCount };
}

// ---------------------------------------------------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------------------------------------------------

const INTERVALS = { '1h': '1 hour', '24h': '24 hours', '7d': '7 days' };

export async function performanceMetrics({ pool, redis, tenantId, timeRange = '1h', includeServer = false }) {
  assertTenant(tenantId);
  const range = INTERVALS[timeRange] ? timeRange : '1h';
  const activity = (await pool.query(
    `SELECT COUNT(*)::int AS events FROM audit_logs WHERE tenant_id = $1 AND created_at > NOW() - $2::interval`,
    [tenantId, INTERVALS[range]]
  )).rows[0];
  const tickets = (await pool.query(
    `SELECT COUNT(*)::int AS created FROM tickets WHERE tenant_id = $1 AND created_at > NOW() - $2::interval`,
    [tenantId, INTERVALS[range]]
  )).rows[0];
  const dbStats = (await pool.query(`SELECT numbackends, blks_hit::bigint, blks_read::bigint FROM pg_stat_database WHERE datname = current_database()`)).rows[0];
  const cache = await cacheStats({ redis, tenantId }).catch(() => ({ available: false }));
  return {
    timeRange: range,
    database: {
      connections: Number(dbStats?.numbackends || 0),
      poolTotal: pool.totalCount,
      poolIdle: pool.idleCount,
      poolWaiting: pool.waitingCount,
      cacheHitRatioPercent: dbStats && Number(dbStats.blks_hit) + Number(dbStats.blks_read) > 0 ? Math.round((Number(dbStats.blks_hit) / (Number(dbStats.blks_hit) + Number(dbStats.blks_read))) * 1000) / 10 : null
    },
    activity: { auditEvents: activity.events, ticketsCreated: tickets.created },
    cache: cache.available
      ? { available: true, keys: cache.totalKeys, hitRatePercent: cache.hitRatePercent, usedMemory: cache.usedMemory }
      : { available: false },
    ...(includeServer ? {
      server: { memory: process.memoryUsage(), uptimeSeconds: Math.round(process.uptime()), pid: process.pid }
    } : {})
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Load test
// ---------------------------------------------------------------------------------------------------------------------

export const loadTestLimits = (env = process.env) => ({
  maxRps: Math.min(parseInt(env.PERF_LOAD_TEST_MAX_RPS, 10) || 50, 200),
  maxSeconds: Math.min(parseInt(env.PERF_LOAD_TEST_MAX_SECONDS, 10) || 30, 120),
  maxInFlight: 25,
  requestTimeoutMs: 5000
});

/** The only things a load test may call: the /health endpoint of each registered service on this host. */
export function loadTestTargets(env = process.env) {
  return registry.SERVICES.map((s) => ({
    id: s.key,
    name: s.name,
    port: registry.servicePort ? registry.servicePort(s.key) : s.port,
    url: `http://127.0.0.1:${registry.servicePort ? registry.servicePort(s.key) : s.port}/health`
  })).filter((t) => t.port);
}

const runs = new Map();
let activeRun = null;

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);

function rpsAt(profile, elapsedS, seconds, target) {
  switch (profile) {
    case 'stress': return target * (0.1 + 0.9 * Math.min(1, elapsedS / seconds)); // ramp up to the target
    case 'spike': return elapsedS > seconds * 0.4 && elapsedS < seconds * 0.4 + Math.max(2, seconds * 0.15) ? target : target * 0.2;
    case 'endurance': return target * 0.5;
    default: return target; // volume: constant
  }
}

function getOnce(url, timeoutMs) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const req = http.get(url, { timeout: timeoutMs, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, ms: Number(process.hrtime.bigint() - started) / 1e6 }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, ms: timeoutMs, error: 'timeout' }); });
    req.on('error', (e) => resolve({ ok: false, status: 0, ms: Number(process.hrtime.bigint() - started) / 1e6, error: e.code || 'error' }));
  });
}

/**
 * Starts a load test and returns immediately with { id, status: 'running' }; poll getLoadTest(id).
 * @throws Error with .status for invalid input / a test already running
 */
export function startLoadTest({ tenantId, startedBy, testType, targetId, targetRps, durationSeconds, env = process.env }) {
  const limits = loadTestLimits(env);
  const fail = (message, status = 400) => Object.assign(new Error(message), { status });
  if (!['stress', 'spike', 'volume', 'endurance'].includes(testType)) throw fail('Choose a test type: stress, spike, volume or endurance');
  const target = loadTestTargets(env).find((t) => t.id === targetId);
  if (!target) throw fail('Choose one of the listed services as the target');
  const rps = Math.floor(Number(targetRps));
  if (!Number.isFinite(rps) || rps < 1 || rps > limits.maxRps) throw fail(`Target requests per second must be between 1 and ${limits.maxRps}`);
  const seconds = Math.floor(Number(durationSeconds));
  if (!Number.isFinite(seconds) || seconds < 3 || seconds > limits.maxSeconds) throw fail(`Duration must be between 3 and ${limits.maxSeconds} seconds`);
  if (activeRun) throw fail('A load test is already running. Wait for it to finish.', 409);

  const run = {
    id: crypto.randomUUID(), tenantId, startedBy, testType, target: { id: target.id, name: target.name }, targetRps: rps, durationSeconds: seconds,
    status: 'running', startedAt: new Date().toISOString(), finishedAt: null, progressPercent: 0,
    sent: 0, completed: 0, ok: 0, failed: 0, inFlight: 0, skipped: 0, statusCodes: {}, errors: {}, timeline: [], results: null
  };
  runs.set(run.id, run);
  activeRun = run;
  while (runs.size > 20) runs.delete(runs.keys().next().value);

  const latencies = [];
  const started = Date.now();
  const bucket = { second: 0, sent: 0, failed: 0, ms: [] };
  let carry = 0;
  const flushBucket = () => {
    const sorted = [...bucket.ms].sort((a, b) => a - b);
    run.timeline.push({ second: bucket.second, requests: bucket.sent, failed: bucket.failed, p50: Math.round(percentile(sorted, 50)), p95: Math.round(percentile(sorted, 95)) });
    bucket.second += 1; bucket.sent = 0; bucket.failed = 0; bucket.ms = [];
  };

  const finish = () => {
    clearInterval(timer);
    const poll = setInterval(() => {
      if (run.inFlight > 0 && Date.now() - started < (seconds * 1000) + limits.requestTimeoutMs + 500) return;
      clearInterval(poll);
      flushBucket();
      const sorted = [...latencies].sort((a, b) => a - b);
      const elapsed = Math.max((Date.now() - started) / 1000, 0.001);
      run.results = {
        achievedRps: Math.round((run.sent / elapsed) * 10) / 10,
        errorRatePercent: run.completed ? Math.round((run.failed / run.completed) * 1000) / 10 : 0,
        latencyMs: {
          min: Math.round(sorted[0] || 0), p50: Math.round(percentile(sorted, 50)), p95: Math.round(percentile(sorted, 95)),
          p99: Math.round(percentile(sorted, 99)), max: Math.round(sorted[sorted.length - 1] || 0)
        }
      };
      run.progressPercent = 100;
      run.status = 'completed';
      run.finishedAt = new Date().toISOString();
      activeRun = null;
    }, 100);
  };

  const timer = setInterval(() => {
    const elapsedMs = Date.now() - started;
    run.progressPercent = Math.min(99, Math.round((elapsedMs / (seconds * 1000)) * 100));
    if (Math.floor(elapsedMs / 1000) > bucket.second) flushBucket();
    if (elapsedMs >= seconds * 1000) { finish(); return; }
    carry += rpsAt(testType, elapsedMs / 1000, seconds, rps) * 0.1;
    while (carry >= 1) {
      carry -= 1;
      if (run.inFlight >= limits.maxInFlight) { run.skipped += 1; continue; } // never pile up requests
      run.inFlight += 1; run.sent += 1; bucket.sent += 1;
      getOnce(target.url, limits.requestTimeoutMs).then((r) => {
        run.inFlight -= 1; run.completed += 1;
        latencies.push(r.ms); bucket.ms.push(r.ms);
        if (r.ok) run.ok += 1; else { run.failed += 1; bucket.failed += 1; }
        const key = r.status ? String(r.status) : (r.error || 'error');
        if (r.status) run.statusCodes[key] = (run.statusCodes[key] || 0) + 1; else run.errors[key] = (run.errors[key] || 0) + 1;
      });
    }
  }, 100);

  return publicRun(run);
}

const publicRun = (run) => ({ ...run, timeline: run.timeline.slice(-120) });

export function getLoadTest(id, tenantId) {
  const run = runs.get(id);
  return run && run.tenantId === tenantId ? publicRun(run) : null;
}

export function listLoadTests(tenantId) {
  return [...runs.values()].filter((r) => r.tenantId === tenantId).reverse().map((r) => ({
    id: r.id, testType: r.testType, target: r.target, targetRps: r.targetRps, durationSeconds: r.durationSeconds, status: r.status,
    startedAt: r.startedAt, finishedAt: r.finishedAt, sent: r.sent, failed: r.failed, results: r.results
  }));
}

export const loadTestInProgress = () => !!activeRun;
