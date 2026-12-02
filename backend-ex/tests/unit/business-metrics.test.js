import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const simple = require('../../shared/simple-metrics.cjs');
const business = require('../../shared/business-metrics.cjs');

async function sample(name, labels = {}) {
  const text = await simple.register.metrics();
  const want = Object.entries(labels).map(([k, v]) => `${k}="${v}"`);
  const line = text.split('\n').find((l) => (l.startsWith(`${name}{`) || l.startsWith(`${name} `)) && want.every((w) => l.includes(w)));
  return line ? Number(line.split(' ').pop()) : undefined;
}

describe('route label (bounded cardinality)', () => {
  it('uses the declared route and collapses ids of unmatched paths', () => {
    expect(simple.routeLabel({ route: { path: '/tickets/:id' }, path: '/tickets/TICK-1' })).toBe('/tickets/:id');
    expect(simple.routeLabel({ path: '/api/tickets/123/comments/550e8400-e29b-41d4-a716-446655440000/x/y/z' })).toBe('/api/tickets/:id/comments');
    expect(simple.routeLabel({ baseUrl: '/api', path: '/' })).toBe('/api');
    expect(simple.routeLabel({})).toBe('unknown');
  });

  it('counts requests, errors and durations per response', async () => {
    const handlers = {};
    const res = { statusCode: 503, on: (e, fn) => { handlers[e] = fn; } };
    simple.metricsMiddleware({ method: 'GET', route: { path: '/zz-metrics-test' }, path: '/zz-metrics-test' }, res, () => {});
    handlers.finish();
    expect(await sample('http_requests_total', { route: '/zz-metrics-test', status_code: '503' })).toBe(1);
    expect(await sample('http_errors_total', { route: '/zz-metrics-test', error_type: 'server_error' })).toBe(1);
    expect(await sample('http_request_duration_seconds_count', { route: '/zz-metrics-test' })).toBe(1);
  });
});

describe('business metrics: bounded labels and zero samples', () => {
  it('bounded() maps unknown values to "other"', () => {
    expect(business.bounded('Failure', ['success', 'failure'])).toBe('failure');
    expect(business.bounded('user-42@example.com', ['success', 'failure'])).toBe('other');
    expect(business.bounded(undefined, ['a'])).toBe('other');
  });

  it('init.auth starts every result at 0, then record adds one', async () => {
    business.init.auth();
    for (const result of ['success', 'failure', 'locked', 'mfa_failed']) {
      expect(await sample('auth_attempts_total', { result, method: 'password' })).toBe(0);
    }
    business.businessMetrics.recordAuthAttempt('failure', 'password');
    business.businessMetrics.recordAuthAttempt('mfa_failed', 'mfa');
    business.businessMetrics.recordAuthAttempt('user-supplied-text', 'weird');
    expect(await sample('auth_attempts_total', { result: 'failure', method: 'password' })).toBe(1);
    expect(await sample('auth_attempts_total', { result: 'mfa_failed', method: 'mfa' })).toBe(1);
    expect(await sample('auth_attempts_total', { result: 'other', method: 'other' })).toBe(1);
  });

  it('tickets, SLA and workflow counters', async () => {
    business.init.tickets();
    business.init.sla();
    business.init.workflow();
    expect(await sample('ticket_operations_total', { operation: 'create', priority: 'high' })).toBe(0);
    business.businessMetrics.recordTicketOperation('create', 'high');
    business.businessMetrics.recordStatusChange('open', 'resolved');
    business.businessMetrics.recordStatusChange('some free text', 'closed');
    business.businessMetrics.recordSLABreach('critical', 'resolution');
    business.businessMetrics.recordWorkflowExecution('failed');
    expect(await sample('ticket_operations_total', { operation: 'create', priority: 'high' })).toBe(1);
    expect(await sample('ticket_status_changes_total', { from_status: 'open', to_status: 'resolved' })).toBe(1);
    expect(await sample('ticket_status_changes_total', { from_status: 'other', to_status: 'closed' })).toBe(1);
    expect(await sample('sla_breaches_total', { priority: 'critical', breach_type: 'resolution' })).toBe(1);
    expect(await sample('sla_breaches_total', { priority: 'low', breach_type: 'first_response' })).toBe(0);
    expect(await sample('workflow_executions_total', { status: 'failed' })).toBe(1);
    expect(await sample('workflow_executions_total', { status: 'completed' })).toBe(0);
  });

  it('tenant isolation counter exists at 0 and cache operations are counted', async () => {
    expect(await sample('tenant_isolation_violations_total')).toBe(0);
    business.businessMetrics.recordTenantIsolationViolation();
    expect(await sample('tenant_isolation_violations_total')).toBe(1);
    business.businessMetrics.recordCacheOperation('get', 'hit');
    business.businessMetrics.recordCacheOperation('get', 'miss');
    business.businessMetrics.recordCacheOperation('get', 'unavailable');
    business.businessMetrics.recordCacheOperation('set', 'ok');
    expect(await sample('cache_hits_total')).toBe(1);
    expect(await sample('cache_misses_total')).toBe(2);
    expect(await sample('cache_operations_total', { operation: 'set', result: 'ok' })).toBe(1);
  });
});

describe('database pool helper', () => {
  it('exports no pool samples before a pool is registered', async () => {
    expect(await sample('db_pool_connections', { state: 'total' })).toBeUndefined();
  });

  it('exports pool size on every scrape and times promise queries', async () => {
    const pool = {
      totalCount: 7, idleCount: 3, waitingCount: 2, options: { max: 20 },
      query(sql) { return (typeof sql === 'string' ? sql : sql.text).startsWith('BAD') ? Promise.reject(Object.assign(new Error('x'), { code: '23505' })) : Promise.resolve({ rows: [] }); },
    };
    expect(business.instrumentPool(pool)).toBe(pool);
    business.instrumentPool(pool); // twice is fine
    await pool.query('SELECT 1');
    await pool.query('  with x as (select 1) select * from x');
    await expect(pool.query('BAD insert')).rejects.toThrow('x');
    await pool.query({ text: 'UPDATE t SET a = 1' });

    expect(await sample('db_pool_connections', { state: 'total' })).toBe(7);
    expect(await sample('db_pool_connections', { state: 'idle' })).toBe(3);
    expect(await sample('db_pool_connections', { state: 'waiting' })).toBe(2);
    expect(await sample('db_pool_connections', { state: 'active' })).toBe(4);
    expect(await sample('db_pool_max_connections')).toBe(20);
    expect(await sample('db_queries_total', { operation: 'select', status: 'success' })).toBe(2);
    expect(await sample('db_queries_total', { operation: 'update', status: 'success' })).toBe(1);
    expect(await sample('db_queries_total', { operation: 'other', status: 'error' })).toBe(1);
    expect(await sample('db_errors_total', { operation: 'other', error_type: '23' })).toBe(1);
    expect(await sample('db_query_duration_ms_count', { operation: 'select' })).toBe(2);
  });

  it('callback style queries are passed through untouched', () => {
    const calls = [];
    const pool = { query: (...args) => { calls.push(args); return 'cb'; }, options: {} };
    business.instrumentPool(pool);
    const cb = () => {};
    expect(pool.query('SELECT 1', cb)).toBe('cb');
    expect(calls[0][1]).toBe(cb);
  });
});

describe('gauges refreshed from the database', () => {
  it('tickets_by_status, tickets_active and CSAT', async () => {
    const pool = {
      async query(sql) {
        if (sql.includes('FROM tickets')) return { rows: [{ status: 'open', n: 5 }, { status: 'in_progress', n: 2 }, { status: 'closed', n: 9 }] };
        if (sql.includes('ticket_csat')) return { rows: [{ n: 4, good: 3 }] };
        throw new Error(sql);
      },
    };
    await business.refreshTicketGauges(pool);
    expect(await sample('tickets_by_status', { status: 'open' })).toBe(5);
    expect(await sample('tickets_by_status', { status: 'waiting' })).toBe(0);
    expect(await sample('tickets_active')).toBe(7);
    expect(await sample('csat_responses')).toBe(4);
    expect(await sample('csat_satisfied_ratio')).toBe(0.75);
  });

  it('CSAT gauges disappear when there are no answers (no fake number)', async () => {
    const pool = { async query(sql) { return sql.includes('ticket_csat') ? { rows: [{ n: 0, good: 0 }] } : { rows: [] }; } };
    await business.refreshTicketGauges(pool);
    expect(await sample('csat_satisfied_ratio')).toBeUndefined();
    expect(await sample('csat_responses')).toBe(0);
  });

  it('active sessions and SLA compliance', async () => {
    await business.refreshActiveSessions({ query: async () => ({ rows: [{ n: 12 }] }) });
    expect(await sample('auth_active_sessions')).toBe(12);
    await business.refreshSlaCompliance({ query: async () => ({ rows: [{ n: 10, met: 8 }] }) });
    expect(await sample('sla_compliance_ratio')).toBe(0.8);
    expect(await sample('sla_tracked_tickets')).toBe(10);
  });

  it('websocket gauge reads the live count on every scrape', async () => {
    let count = 3;
    business.trackWebsocketConnections(() => count);
    expect(await sample('websocket_connections_active')).toBe(3);
    count = 9;
    expect(await sample('websocket_connections_active')).toBe(9);
  });
});

describe('SLA warnings', () => {
  it('counts once per ticket and type, and a seeding pass only remembers', async () => {
    expect(business.slaWarningsSeeded()).toBe(false);
    expect(business.noteSlaWarning('T-1', 'high', 'resolution', { seed: true })).toBe(false); // remembered, not counted
    expect(business.noteSlaWarning('T-1', 'high', 'resolution')).toBe(false); // already known
    expect(business.noteSlaWarning('T-2', 'high', 'resolution')).toBe(true);
    expect(business.noteSlaWarning('T-2', 'high', 'resolution')).toBe(false);
    expect(business.noteSlaWarning('T-2', 'high', 'first_response')).toBe(true);
    business.markSlaWarningsSeeded();
    expect(business.slaWarningsSeeded()).toBe(true);
    expect(await sample('sla_warnings_total', { priority: 'high', warning_type: 'resolution' })).toBe(1);
    expect(await sample('sla_warnings_total', { priority: 'high', warning_type: 'first_response' })).toBe(1);
  });
});
