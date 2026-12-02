/**
 * Workflow metrics: written by workflow-service (action "update_metrics") through a service-key endpoint,
 * read by staff through GET /api/analytics/workflow-metrics.
 */
import express from 'express';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { requireServiceKey } = require('../../shared/service-key.cjs');

export const METRIC_TYPES = ['counter', 'gauge', 'timer'];
const NAME_RE = /^[a-z][a-z0-9_.-]{0,63}$/;
const LABEL_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,31}$/;

/** Validate a metric write. Returns { error } or { value }. */
export function parseMetric(body = {}) {
  const name = String(body.name ?? '').trim();
  if (!NAME_RE.test(name)) return { error: 'name must start with a letter and use only a-z, 0-9, "_", "." or "-" (max 64 characters)' };
  const type = String(body.type ?? '').trim();
  if (!METRIC_TYPES.includes(type)) return { error: `type must be one of ${METRIC_TYPES.join(', ')}` };
  const value = Number(body.value);
  if (!Number.isFinite(value) || Math.abs(value) > 1e15) return { error: 'value must be a finite number' };
  if (type === 'timer' && value < 0) return { error: 'a timer value cannot be negative' };
  const labels = {};
  if (body.labels !== undefined && body.labels !== null) {
    if (typeof body.labels !== 'object' || Array.isArray(body.labels)) return { error: 'labels must be an object' };
    const entries = Object.entries(body.labels);
    if (entries.length > 5) return { error: 'at most 5 labels' };
    for (const [k, v] of entries) {
      if (!LABEL_KEY_RE.test(k)) return { error: `label name "${k}" is not valid` };
      labels[k] = String(v).slice(0, 100);
    }
  }
  const text = (v) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, 100));
  return { value: { name, type, value, labels, workflowId: text(body.workflowId), executionId: text(body.executionId), ticketId: text(body.ticketId) } };
}

export function createWorkflowMetricsRoutes({ pool, authenticate, log = console }) {
  const router = express.Router();

  // service-to-service write (tenant comes from X-Tenant-Id, never from the body)
  router.post('/internal/metrics', requireServiceKey, async (req, res) => {
    const parsed = parseMetric(req.body);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const m = parsed.value;
    try {
      const r = await pool.query(
        `INSERT INTO workflow_custom_metrics (tenant_id, name, metric_type, value, labels, workflow_id, execution_id, ticket_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, recorded_at`,
        [req.serviceCall.tenantId, m.name, m.type, m.value, JSON.stringify(m.labels), m.workflowId, m.executionId, m.ticketId]
      );
      res.status(201).json({ success: true, data: { id: r.rows[0].id, recordedAt: r.rows[0].recorded_at } });
    } catch (error) {
      if (error.code === '42P01') return res.status(503).json({ success: false, error: 'workflow_custom_metrics table is missing (run the database migrations)' });
      log.error?.('workflow metric insert failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not record the metric' });
    }
  });

  // staff read: one row per metric name, or the recent points of one metric
  router.get('/api/analytics/workflow-metrics', authenticate, async (req, res) => {
    const tenantId = req.user?.tenantId;
    if (!tenantId) return res.status(400).json({ success: false, error: 'Tenant required' });
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const since = new Date(Date.now() - days * 86_400_000);
    try {
      if (req.query.name) {
        const name = String(req.query.name);
        if (!NAME_RE.test(name)) return res.status(400).json({ success: false, error: 'Invalid metric name' });
        const r = await pool.query(
          `SELECT metric_type AS type, value, labels, workflow_id AS "workflowId", ticket_id AS "ticketId", recorded_at AS "recordedAt"
             FROM workflow_custom_metrics WHERE tenant_id = $1 AND name = $2 AND recorded_at >= $3 ORDER BY recorded_at DESC LIMIT 200`,
          [tenantId, name, since]
        );
        return res.json({ success: true, data: { name, points: r.rows } });
      }
      const r = await pool.query(
        `SELECT name, metric_type AS type, COUNT(*)::int AS samples, SUM(value) AS total, AVG(value) AS average,
                MIN(value) AS min, MAX(value) AS max, MAX(recorded_at) AS "lastRecordedAt",
                (ARRAY_AGG(value ORDER BY recorded_at DESC))[1] AS latest
           FROM workflow_custom_metrics WHERE tenant_id = $1 AND recorded_at >= $2
          GROUP BY name, metric_type ORDER BY MAX(recorded_at) DESC LIMIT 200`,
        [tenantId, since]
      );
      res.json({ success: true, data: { days, metrics: r.rows } });
    } catch (error) {
      if (error.code === '42P01') return res.json({ success: true, data: { days, metrics: [] } });
      log.error?.('workflow metrics read failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not load workflow metrics' });
    }
  });

  return router;
}
