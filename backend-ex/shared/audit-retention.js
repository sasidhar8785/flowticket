/**
 * Daily audit-log retention: deletes audit entries older than each tenant's stored
 * `audit_log_retention_days` (tenant_security_settings; 90 for tenants that never saved a policy).
 *
 * Covers tenant_audit_logs and audit_logs (API call log). Archived entries (tenant_audit_logs_archive) are not
 * touched: archiving is the explicit "keep it longer in cold storage" path. Deletes run in batches so a large
 * backlog never holds a long lock.
 *
 * Env: AUDIT_RETENTION_JOB=off disables the schedule; AUDIT_RETENTION_INTERVAL_HOURS (default 24).
 */
import { mergePolicy } from './security-policy.js';

export const AUDIT_TABLES = Object.freeze(['tenant_audit_logs', 'audit_logs']);
const BATCH = 5000;

/** Removes expired rows for one tenant / table. Returns the number of deleted rows. */
async function purgeTable(pool, table, tenantId, days) {
  let total = 0;
  for (;;) {
    const r = await pool.query(
      `DELETE FROM ${table} WHERE ctid IN (
         SELECT ctid FROM ${table} WHERE tenant_id = $1 AND created_at < NOW() - ($2 || ' days')::interval LIMIT ${BATCH})`,
      [tenantId, String(days)]
    );
    const n = r.rowCount || 0;
    total += n;
    if (n < BATCH) return total;
  }
}

/** One pass over every tenant. Never throws: a failing tenant / table is logged and skipped. */
export async function purgeExpiredAuditLogs(pool, { log = console } = {}) {
  const summary = { tenants: 0, deleted: 0, errors: 0 };
  let tenants;
  try {
    tenants = await pool.query(
      `SELECT t.id, s.settings FROM tenants t LEFT JOIN tenant_security_settings s ON s.tenant_id = t.id`
    );
  } catch (error) {
    log.error?.('audit-retention: could not list tenants:', error.message);
    summary.errors += 1;
    return summary;
  }
  for (const row of tenants.rows) {
    const days = mergePolicy(row.settings).audit_log_retention_days;
    summary.tenants += 1;
    for (const table of AUDIT_TABLES) {
      try {
        const n = await purgeTable(pool, table, row.id, days);
        summary.deleted += n;
        if (n > 0) log.log?.(`audit-retention: removed ${n} ${table} rows older than ${days} days`);
      } catch (error) {
        // 42P01: the table does not exist in this deployment
        if (error?.code !== '42P01') { summary.errors += 1; log.error?.(`audit-retention: ${table}:`, error.message); }
      }
    }
  }
  return summary;
}

/** Runs the purge shortly after start-up and then every AUDIT_RETENTION_INTERVAL_HOURS. Returns a stop function. */
export function startAuditRetentionJob(pool, { env = process.env, log = console, firstRunDelayMs = 60 * 1000 } = {}) {
  if (String(env.AUDIT_RETENTION_JOB || '').toLowerCase() === 'off') {
    log.log?.('audit-retention: disabled (AUDIT_RETENTION_JOB=off)');
    return () => {};
  }
  const hours = Math.max(1, parseInt(env.AUDIT_RETENTION_INTERVAL_HOURS || '24', 10) || 24);
  const run = () => purgeExpiredAuditLogs(pool, { log }).catch((e) => log.error?.('audit-retention failed:', e.message));
  const first = setTimeout(run, firstRunDelayMs);
  const timer = setInterval(run, hours * 3600 * 1000);
  first.unref?.(); timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}
