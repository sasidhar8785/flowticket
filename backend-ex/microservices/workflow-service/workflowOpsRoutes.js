/**
 * HTTP API for the durable-execution features of the workflow service:
 *   GET  /executions                       tenant execution history (status, waiting-until, pending approvals)
 *   GET  /executions/:id                   one execution with per-node results, waits and approvals
 *   POST /executions/:id/cancel            cancel a running / waiting execution
 *   POST /workflows/test                   dry run of an (unsaved) definition against a sample or real ticket
 *   POST /workflows/:id/test               dry run of a saved workflow (optionally with the unsaved definition)
 *   GET  /workflows/approvals              approvals the caller can see (?status=pending|all|approved|rejected|expired|cancelled)
 *   POST /workflows/approvals/:id/decision approve / reject (approver or tenant admin)
 *   GET  /workflows/schedules              scheduled triggers of the tenant with their next run
 *
 * Mounted BEFORE the legacy routes in server.js: it owns /executions and /executions/:id because the legacy
 * handlers were not tenant scoped. Every query is scoped to the caller's tenant.
 */

import express from 'express';
import { ApprovalError } from './workflowApprovals.js';
import { nextRunAfter } from './workflowTime.js';

const STATUS_FILTER = new Set(['pending', 'running', 'waiting', 'completed', 'failed', 'cancelled']);
const TIME_FILTERS = { '1h': 1, '24h': 24, '7d': 24 * 7, '30d': 24 * 30 };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const nodeLabelOf = (definition, nodeId) => {
  const n = (definition?.nodes || []).find((x) => x.id === nodeId);
  return n?.data?.label || n?.data?.config?.label || (n ? n.type : nodeId);
};

const asJson = (v) => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return v; } })() : v);

export function createOpsRouter({ db, service, approvals, scheduler, authenticateToken, limiters = {}, log = console }) {
  const router = express.Router();
  const general = limiters.general || ((req, res, next) => next());
  const strict = limiters.strict || ((req, res, next) => next());

  const notViewer = (req, res, next) => {
    if (req.user?.role === 'viewer') return res.status(403).json({ success: false, error: 'Viewers cannot change or test workflows' });
    return next();
  };
  const fail = (res, error, fallback) => {
    if (error instanceof ApprovalError) return res.status(error.status).json({ success: false, error: error.message, code: error.code });
    if (error?.statusCode === 400) return res.status(400).json({ success: false, error: error.message });
    log.error?.(`[workflow-ops] ${fallback}:`, error.message);
    return res.status(500).json({ success: false, error: fallback });
  };

  // ------------------------------------------------------------------ executions

  router.get('/executions', general, authenticateToken, async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const { workflowId, status, timeFilter } = req.query;
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const params = [tenantId];
      const where = ['w.tenant_id = $1'];
      if (workflowId) {
        if (!UUID_RE.test(String(workflowId))) return res.status(400).json({ success: false, error: 'Invalid workflow ID' });
        where.push(`we.workflow_id = $${params.push(String(workflowId))}`);
      }
      if (status && status !== 'all') {
        if (!STATUS_FILTER.has(String(status))) return res.status(400).json({ success: false, error: 'Invalid status filter' });
        where.push(`we.status = $${params.push(String(status))}`);
      }
      if (timeFilter && timeFilter !== 'all') {
        const hours = TIME_FILTERS[String(timeFilter)];
        if (!hours) return res.status(400).json({ success: false, error: 'Invalid time filter' });
        where.push(`we.executed_at >= NOW() - ($${params.push(hours)}::numeric * INTERVAL '1 hour')`);
      }
      params.push(limit, offset);
      const result = await db.query(
        `SELECT we.id, we.workflow_id, we.ticket_id, we.status, we.error_message, we.triggered_by, we.executed_at, we.completed_at,
                w.name AS workflow_name,
                (SELECT MIN(ww.resume_at) FROM workflow_waits ww WHERE ww.execution_id = we.id AND ww.status IN ('waiting', 'claimed')) AS resume_at,
                (SELECT COUNT(*)::int FROM workflow_approvals a WHERE a.execution_id = we.id AND a.status = 'pending') AS pending_approvals
           FROM workflow_executions we
           JOIN workflows w ON w.id = we.workflow_id
          WHERE ${where.join(' AND ')}
          ORDER BY we.executed_at DESC NULLS LAST
          LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      res.json(result.rows.map((row) => ({
        id: row.id,
        workflowId: row.workflow_id,
        workflowName: row.workflow_name || 'Unknown workflow',
        ticketId: row.ticket_id || null,
        status: row.status,
        startedAt: row.executed_at,
        completedAt: row.completed_at,
        duration: row.completed_at && row.executed_at ? new Date(row.completed_at) - new Date(row.executed_at) : null,
        resumeAt: row.resume_at || null,
        pendingApprovals: row.pending_approvals || 0,
        errorMessage: row.error_message,
        triggeredBy: row.triggered_by || 'system',
        canCancel: ['running', 'waiting', 'pending'].includes(row.status)
      })));
    } catch (error) {
      fail(res, error, 'Failed to fetch execution history');
    }
  });

  router.get('/executions/:id', general, authenticateToken, async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const { id } = req.params;
      if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'Invalid execution ID format' });
      const ex = await db.query(
        `SELECT we.*, w.name AS workflow_name, w.definition
           FROM workflow_executions we JOIN workflows w ON w.id = we.workflow_id
          WHERE we.id = $1 AND w.tenant_id = $2`,
        [id, tenantId]
      );
      if (ex.rows.length === 0) return res.status(404).json({ success: false, error: 'Execution not found' });
      const e = ex.rows[0];
      const definition = asJson(e.definition);

      const [logs, waits, apprs] = await Promise.all([
        db.query(
          `SELECT id, node_id, node_type, status, output_data, error_message, message, duration_ms, timestamp
             FROM workflow_execution_logs WHERE execution_id = $1 ORDER BY timestamp ASC, id ASC`,
          [id]
        ),
        db.query(
          `SELECT id, node_id, wait_type, resume_at, status, attempts, last_error, payload, created_at, resumed_at
             FROM workflow_waits WHERE execution_id = $1 AND tenant_id = $2 ORDER BY created_at ASC`,
          [id, tenantId]
        ),
        db.query(
          `SELECT a.*, u.name AS decided_by_name FROM workflow_approvals a LEFT JOIN users u ON u.id = a.decided_by
            WHERE a.execution_id = $1 AND a.tenant_id = $2 ORDER BY a.created_at ASC`,
          [id, tenantId]
        )
      ]);

      const executionSteps = logs.rows.map((r) => ({
        id: r.id,
        nodeId: r.node_id,
        stepType: r.node_type,
        stepName: nodeLabelOf(definition, r.node_id),
        status: r.status === 'success' ? 'completed' : r.status === 'error' ? 'failed' : r.status, // completed | failed | skipped | waiting
        startedAt: r.timestamp,
        completedAt: r.timestamp,
        duration: r.duration_ms ?? 0,
        output: r.output_data || {},
        message: r.message || null,
        errorMessage: r.error_message || null
      }));

      res.json({
        id: e.id,
        workflowId: e.workflow_id,
        workflowName: e.workflow_name || 'Unknown workflow',
        ticketId: e.ticket_id || null,
        status: e.status,
        startedAt: e.executed_at,
        completedAt: e.completed_at,
        duration: e.completed_at && e.executed_at ? new Date(e.completed_at) - new Date(e.executed_at) : null,
        errorMessage: e.error_message,
        triggeredBy: e.triggered_by || 'system',
        canCancel: ['running', 'waiting', 'pending'].includes(e.status),
        executionSteps,
        waits: waits.rows.map((w) => ({
          id: w.id, nodeId: w.node_id, nodeName: nodeLabelOf(definition, w.node_id), type: w.wait_type, resumeAt: w.resume_at, status: w.status,
          attempts: w.attempts, lastError: w.last_error, message: w.payload?.message || null, createdAt: w.created_at, resumedAt: w.resumed_at
        })),
        approvals: apprs.rows.map((a) => approvals.toDto(a, req.user.id, req.user.role)),
        triggerData: { ticketId: e.ticket_id, context: e.context || {} }
      });
    } catch (error) {
      fail(res, error, 'Failed to fetch execution details');
    }
  });

  router.post('/executions/:id/cancel', strict, authenticateToken, notViewer, async (req, res) => {
    try {
      const { id } = req.params;
      if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'Invalid execution ID format' });
      const out = await service.cancelExecution({ tenantId: req.user.tenantId, executionId: id, userId: req.user.id, reason: req.body?.reason });
      if (!out.ok && out.reason === 'not_found') return res.status(404).json({ success: false, error: 'Execution not found' });
      if (!out.ok) return res.status(409).json({ success: false, error: `This execution is already ${out.status} and cannot be cancelled` });
      res.json({ success: true, data: { id, status: 'cancelled' }, message: 'Execution cancelled' });
    } catch (error) {
      fail(res, error, 'Failed to cancel execution');
    }
  });

  // ------------------------------------------------------------------ test run (dry run)

  async function handleTest(req, res, workflowId) {
    try {
      const { definition, ticketId, sampleTicket, samplePayload, approvalDecision } = req.body || {};
      if (!workflowId && (!definition || typeof definition !== 'object' || !Array.isArray(definition.nodes))) {
        return res.status(400).json({ success: false, error: 'A definition with a nodes array is required' });
      }
      if (ticketId !== undefined && typeof ticketId !== 'string') return res.status(400).json({ success: false, error: 'ticketId must be a string' });
      if (sampleTicket !== undefined && (sampleTicket === null || typeof sampleTicket !== 'object' || Array.isArray(sampleTicket))) {
        return res.status(400).json({ success: false, error: 'sampleTicket must be an object' });
      }
      // a webhook / API call workflow reads {{payload.*}}: let the test run supply a sample of it
      if (samplePayload !== undefined && (samplePayload === null || typeof samplePayload !== 'object' || Array.isArray(samplePayload) || JSON.stringify(samplePayload).length > 64 * 1024)) {
        return res.status(400).json({ success: false, error: 'samplePayload must be a JSON object of at most 64 KB' });
      }
      const out = await service.testWorkflow({
        tenantId: req.user.tenantId, userId: req.user.id, workflowId, samplePayload,
        definition: definition && typeof definition === 'object' ? definition : undefined,
        ticketId, sampleTicket, approvalDecision
      });
      if (out.notFound) return res.status(404).json({ success: false, error: out.notFound === 'ticket' ? 'Ticket not found' : 'Workflow not found' });
      res.json({ success: true, data: out });
    } catch (error) {
      fail(res, error, 'Failed to run the test');
    }
  }

  router.post('/workflows/test', strict, authenticateToken, notViewer, (req, res) => handleTest(req, res, undefined));
  router.post('/workflows/:id/test', strict, authenticateToken, notViewer, (req, res) => {
    if (!UUID_RE.test(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid workflow ID' });
    return handleTest(req, res, req.params.id);
  });

  // ------------------------------------------------------------------ approvals

  router.get('/workflows/approvals', general, authenticateToken, async (req, res) => {
    try {
      const status = String(req.query.status || 'pending');
      if (!['pending', 'all', 'approved', 'rejected', 'expired', 'cancelled'].includes(status)) return res.status(400).json({ success: false, error: 'Invalid status filter' });
      const data = await approvals.list({ tenantId: req.user.tenantId, userId: req.user.id, role: req.user.role, status, limit: req.query.limit, offset: req.query.offset });
      res.json({ success: true, data });
    } catch (error) {
      fail(res, error, 'Failed to fetch approvals');
    }
  });

  router.post('/workflows/approvals/:id/decision', strict, authenticateToken, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid approval ID' });
      const data = await approvals.decide({
        tenantId: req.user.tenantId, approvalId: req.params.id, userId: req.user.id, role: req.user.role,
        decision: req.body?.decision, comment: req.body?.comment
      });
      // resume right away instead of waiting for the next poll (the wait is already due, so a crash here loses nothing)
      Promise.resolve(scheduler?.tick?.()).catch(() => undefined);
      res.json({ success: true, data, message: `Request ${data.status}` });
    } catch (error) {
      fail(res, error, 'Failed to record the decision');
    }
  });

  // ------------------------------------------------------------------ schedules

  router.get('/workflows/schedules', general, authenticateToken, async (req, res) => {
    try {
      const result = await db.query(
        `SELECT s.workflow_id, w.name, s.spec, s.status, s.next_run_at, s.last_run_at, s.last_status, s.last_error, s.run_count
           FROM workflow_schedules s JOIN workflows w ON w.id = s.workflow_id AND w.tenant_id = $1
          WHERE s.tenant_id = $1 ORDER BY w.name ASC LIMIT 200`,
        [req.user.tenantId]
      );
      // ?from=&to= (ISO dates) also lists when each ACTIVE schedule fires inside that window (calendar view), at most 100 per schedule
      const from = req.query.from ? new Date(String(req.query.from)) : null;
      const to = req.query.to ? new Date(String(req.query.to)) : null;
      const windowed = from && to && !Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime()) && to > from
        && to.getTime() - from.getTime() <= 100 * 86_400_000;
      const occurrencesOf = (r) => {
        if (!windowed || r.status !== 'active' || !r.spec) return undefined;
        const out = [];
        try {
          let cursor = new Date(from.getTime() - 1);
          while (out.length < 100) {
            const next = nextRunAfter(r.spec, cursor);
            if (!next || next > to) break;
            out.push(next.toISOString());
            cursor = next;
          }
        } catch { /* a schedule that cannot be projected just has no occurrences */ }
        return out;
      };
      res.json({
        success: true,
        data: result.rows.map((r) => ({
          workflowId: r.workflow_id, workflowName: r.name, schedule: r.spec, status: r.status, nextRunAt: r.next_run_at,
          lastRunAt: r.last_run_at, lastStatus: r.last_status, lastError: r.last_error, runCount: r.run_count,
          occurrences: occurrencesOf(r)
        }))
      });
    } catch (error) {
      fail(res, error, 'Failed to fetch schedules');
    }
  });

  return router;
}
