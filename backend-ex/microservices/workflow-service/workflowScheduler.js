/**
 * Durable scheduler for the workflow service.
 *
 * One poller (every few seconds, in every workflow-service instance) does three things:
 *  1. resumes paused executions whose workflow_waits row is due. Rows are claimed with
 *     SELECT ... FOR UPDATE SKIP LOCKED so several instances never resume the same wait, and a row whose claimer
 *     died (restart) is claimed again after `claimTimeoutSeconds`;
 *  2. fires scheduled triggers: workflow_schedules.next_run_at is advanced in the same transaction that claims the
 *     row, so a slot runs at most once, and after downtime only ONE catch-up run happens (no burst of missed runs);
 *  3. keeps workflow_schedules in sync with the workflows (trigger node "schedule") and fails executions that were
 *     'running' when a service died.
 * All state lives in PostgreSQL, so nothing is lost across restarts.
 */

import crypto from 'node:crypto';
import { nextRunAfter, parseScheduleSpec, ScheduleError } from './workflowTime.js';
import { MAX_ATTEMPTS } from './workflowExecutionService.js';

const hash = (obj) => crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');

const readTriggerConfig = (definition) => {
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const trigger = nodes.find((n) => {
    const d = n?.data || {};
    const cfg = d.config && typeof d.config === 'object' ? d.config : {};
    return ['trigger', 'schedule'].includes(n.type) && (n.type === 'schedule' || (cfg.triggerType ?? d.triggerType) === 'schedule');
  });
  if (trigger) {
    const d = trigger.data || {};
    const cfg = d.config && typeof d.config === 'object' && !Array.isArray(d.config) ? d.config : {};
    return { ...d, ...cfg };
  }
  if (definition?.triggerType === 'schedule') return { ...(definition.scheduleConfig || {}), schedule: definition.schedule, ...(definition.schedule_config || {}) };
  return null;
};

/** The schedule spec a workflow definition asks for: {spec} | {error} | null (no schedule trigger). */
export function scheduleFromDefinition(definition) {
  const cfg = readTriggerConfig(definition);
  if (!cfg) return null;
  try {
    const spec = parseScheduleSpec(cfg);
    if (cfg.ticketFilter && typeof cfg.ticketFilter === 'object' && !Array.isArray(cfg.ticketFilter)) spec.ticketFilter = cfg.ticketFilter;
    return { spec };
  } catch (e) {
    return { error: e instanceof ScheduleError ? e.message : `Invalid schedule: ${e.message}` };
  }
}

export function createScheduler({
  db, service, instanceId = `wf-${process.pid}-${crypto.randomBytes(3).toString('hex')}`, now = () => new Date(), log = console,
  pollIntervalMs = 15_000, reconcileEveryMs = 60_000, claimTimeoutSeconds = 300, batchSize = 20, staleRunningMinutes = 15,
  onStaleFailed = null // (count) => void: called after executions were failed as interrupted (feeds workflow_executions_total{status="failed"})
}) {
  let timer = null;
  let running = false;
  let lastReconcile = 0;

  // ------------------------------------------------------------------ waits

  async function claimDueWaits(limit = batchSize) {
    const res = await db.query(
      `UPDATE workflow_waits w
          SET status = 'claimed', claimed_at = NOW(), claimed_by = $1, attempts = w.attempts + 1, updated_at = NOW()
        WHERE w.id IN (
          SELECT id FROM workflow_waits
           WHERE (status = 'waiting' AND resume_at IS NOT NULL AND resume_at <= NOW())
              OR (status = 'claimed' AND claimed_at < NOW() - ($3::numeric * INTERVAL '1 second'))
           ORDER BY resume_at ASC NULLS LAST
           LIMIT $2
           FOR UPDATE SKIP LOCKED)
        RETURNING w.*`,
      [instanceId, limit, claimTimeoutSeconds]
    );
    return res.rows;
  }

  async function processWaits() {
    const claimed = await claimDueWaits();
    const out = { resumed: 0, skipped: 0, retried: 0, failed: 0 };
    for (const wait of claimed) {
      if (wait.attempts > MAX_ATTEMPTS) {
        await service.failStuckWait(wait, `Could not resume after ${MAX_ATTEMPTS} attempts: ${wait.last_error || 'unknown error'}`);
        out.failed++;
        continue;
      }
      try {
        const r = await service.resumeWait(wait);
        if (r.outcome === 'resumed') out.resumed++;
        else if (r.outcome === 'skipped') out.skipped++;
        else out.retried++;
      } catch (e) {
        log.error?.(`[workflow-scheduler] resume of wait ${wait.id} failed (attempt ${wait.attempts}): ${e.message}`);
        const backoff = Math.min(30 * 2 ** (wait.attempts - 1), 900);
        await db.query(
          "UPDATE workflow_waits SET status = 'waiting', claimed_at = NULL, claimed_by = NULL, resume_at = NOW() + ($2::numeric * INTERVAL '1 second'), last_error = $3, updated_at = NOW() WHERE id = $1 AND status = 'claimed'",
          [wait.id, backoff, String(e.message).slice(0, 1000)]
        ).catch(() => undefined);
        out.retried++;
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ schedules

  async function reconcileSchedules() {
    const res = await db.query(
      `SELECT id, tenant_id, definition FROM workflows WHERE status = 'active' AND definition::text ILIKE '%schedule%'`
    );
    const wanted = new Map();
    for (const row of res.rows) {
      const definition = typeof row.definition === 'string' ? JSON.parse(row.definition) : row.definition;
      const s = scheduleFromDefinition(definition);
      if (s) wanted.set(row.id, { tenantId: row.tenant_id, ...s });
    }
    const existing = await db.query('SELECT workflow_id, spec_hash, status FROM workflow_schedules');
    const byId = new Map(existing.rows.map((r) => [r.workflow_id, r]));
    let upserted = 0;
    for (const [workflowId, w] of wanted) {
      if (w.error) {
        await db.query(
          `INSERT INTO workflow_schedules (workflow_id, tenant_id, spec, spec_hash, status, last_error, next_run_at)
           VALUES ($1, $2, '{}'::jsonb, $3, 'invalid', $4, NULL)
           ON CONFLICT (workflow_id) DO UPDATE SET status = 'invalid', last_error = EXCLUDED.last_error, spec_hash = EXCLUDED.spec_hash, next_run_at = NULL, updated_at = NOW()`,
          [workflowId, w.tenantId, hash({ error: w.error }), w.error]
        );
        upserted++;
        continue;
      }
      const h = hash(w.spec);
      const cur = byId.get(workflowId);
      if (cur && cur.spec_hash === h && cur.status === 'active') continue;
      await db.query(
        `INSERT INTO workflow_schedules (workflow_id, tenant_id, spec, spec_hash, status, next_run_at, last_error)
         VALUES ($1, $2, $3, $4, 'active', $5, NULL)
         ON CONFLICT (workflow_id) DO UPDATE SET spec = EXCLUDED.spec, spec_hash = EXCLUDED.spec_hash, status = 'active',
                next_run_at = EXCLUDED.next_run_at, last_error = NULL, updated_at = NOW()`,
        [workflowId, w.tenantId, JSON.stringify(w.spec), h, nextRunAfter(w.spec, now())]
      );
      upserted++;
    }
    const gone = [...byId.keys()].filter((id) => !wanted.has(id));
    if (gone.length) await db.query('DELETE FROM workflow_schedules WHERE workflow_id = ANY($1::uuid[])', [gone]);
    return { upserted, removed: gone.length };
  }

  let reconcileTimer = null;
  /** Re-sync schedules shortly after a workflow was saved (debounced), instead of waiting for the next minute. */
  function reconcileSoon() {
    if (reconcileTimer) return;
    reconcileTimer = setTimeout(() => {
      reconcileTimer = null;
      reconcileSchedules().catch((e) => log.error?.(`[workflow-scheduler] schedule sync failed: ${e.message}`));
    }, 300);
    reconcileTimer.unref?.();
  }

  async function claimDueSchedules(limit = batchSize) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const due = await client.query(
        `SELECT s.workflow_id, s.tenant_id, s.spec, s.next_run_at
           FROM workflow_schedules s JOIN workflows w ON w.id = s.workflow_id AND w.status = 'active'
          WHERE s.status = 'active' AND s.next_run_at IS NOT NULL AND s.next_run_at <= NOW()
          ORDER BY s.next_run_at ASC
          LIMIT $1
          FOR UPDATE OF s SKIP LOCKED`,
        [limit]
      );
      const claimed = [];
      for (const row of due.rows) {
        const spec = typeof row.spec === 'string' ? JSON.parse(row.spec) : row.spec;
        let next = null;
        let bad = null;
        try { next = nextRunAfter(spec, now()); } catch (e) { bad = e.message; }
        await client.query(
          `UPDATE workflow_schedules SET next_run_at = $2, last_run_at = NOW(), run_count = run_count + 1,
                  status = CASE WHEN $3::text IS NULL THEN status ELSE 'invalid' END, last_error = $3, updated_at = NOW()
            WHERE workflow_id = $1`,
          [row.workflow_id, next, bad]
        );
        if (!bad) claimed.push({ ...row, spec, scheduledAt: row.next_run_at });
      }
      await client.query('COMMIT');
      return claimed;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch { /* connection gone */ }
      throw e;
    } finally {
      client.release();
    }
  }

  async function processSchedules() {
    const claimed = await claimDueSchedules();
    const out = { fired: 0, failures: 0 };
    for (const row of claimed) {
      let result;
      try {
        result = await service.runScheduled({ workflow_id: row.workflow_id, tenant_id: row.tenant_id, spec: row.spec, scheduledAt: now() });
      } catch (e) {
        result = { runs: 0, failures: 1, error: e.message };
      }
      out.fired++;
      out.failures += result.failures || 0;
      await db.query(
        'UPDATE workflow_schedules SET last_status = $2, last_error = $3, updated_at = NOW() WHERE workflow_id = $1',
        [row.workflow_id, result.skipped ? 'skipped' : result.failures ? (result.failures >= result.runs ? 'failed' : 'partial') : 'ok', result.error ? String(result.error).slice(0, 1000) : null]
      ).catch(() => undefined);
    }
    return out;
  }

  // ------------------------------------------------------------------ housekeeping

  async function failStaleRunning() {
    const res = await db.query(
      `UPDATE workflow_executions e
          SET status = 'failed', completed_at = CURRENT_TIMESTAMP,
              error_message = 'Interrupted: the workflow service stopped while this execution was running'
         FROM workflows w
        WHERE w.id = e.workflow_id AND e.status = 'running'
          AND COALESCE(e.last_activity_at, e.executed_at) < NOW() - ($1::numeric * INTERVAL '1 minute')
        RETURNING e.id`,
      [staleRunningMinutes]
    );
    if (res.rowCount > 0 && onStaleFailed) {
      try { onStaleFailed(res.rowCount); } catch (e) { log.error?.(`[workflow-scheduler] stale callback failed: ${e.message}`); }
    }
    return res.rowCount;
  }

  // ------------------------------------------------------------------ loop

  async function tick() {
    if (running) return { skipped: true };
    running = true;
    try {
      const result = {};
      if (Date.now() - lastReconcile >= reconcileEveryMs) {
        lastReconcile = Date.now();
        try { result.reconcile = await reconcileSchedules(); } catch (e) { log.error?.(`[workflow-scheduler] schedule sync failed: ${e.message}`); }
        try { result.stale = await failStaleRunning(); } catch (e) { log.error?.(`[workflow-scheduler] stale check failed: ${e.message}`); }
      }
      try { result.waits = await processWaits(); } catch (e) { log.error?.(`[workflow-scheduler] wait processing failed: ${e.message}`); }
      try { result.schedules = await processSchedules(); } catch (e) { log.error?.(`[workflow-scheduler] schedule processing failed: ${e.message}`); }
      return result;
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { tick().catch((e) => log.error?.(`[workflow-scheduler] tick failed: ${e.message}`)); }, pollIntervalMs);
    timer.unref?.();
    tick().catch((e) => log.error?.(`[workflow-scheduler] first tick failed: ${e.message}`));
    log.info?.(`[workflow-scheduler] started as ${instanceId} (poll ${pollIntervalMs}ms)`);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { start, stop, tick, processWaits, processSchedules, reconcileSchedules, reconcileSoon, claimDueWaits, claimDueSchedules, failStaleRunning, instanceId };
}
