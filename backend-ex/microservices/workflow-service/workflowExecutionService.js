/**
 * Workflow execution service: starts, pauses, resumes, cancels and dry-runs executions.
 *
 * Dependency injected (db pool, node executors, event emitter) so it is unit tested with a fake pool and never
 * imports server.js. workflowEngine.js wires it to the real pool / socket server.
 *
 * Durable execution model
 *  - An execution that reaches a node which pauses (long delay, schedule_task, time_based condition, approval)
 *    is stored as status 'waiting': its per-node results are kept in workflow_executions.results and one
 *    workflow_waits row records what it waits for (and until when).
 *  - The poller (workflowScheduler.js) claims due waits with FOR UPDATE SKIP LOCKED and calls resumeWait(): the
 *    graph is replayed with the stored results as memo (finished nodes are not executed again, the woken node gets
 *    its resume result) against a freshly loaded ticket, so a service restart loses nothing.
 *  - Cancelling marks the execution 'cancelled' and its waits/approvals 'cancelled'; the runner checks the status
 *    before every node and the poller skips cancelled executions.
 */

import { runGraph } from './workflowRunner.js';
import { customFieldMapFromRows } from './workflowUtils.js';
import { canonicalActionName, readActionNode, UNSUPPORTED_ACTIONS, TICKET_STATUSES, TICKET_PRIORITIES } from './workflowActions.js';

export const TICKET_DIFF_FIELDS = ['status', 'priority', 'assigned_to', 'category', 'due_date', 'tags', 'team_id', 'sla_due_at'];
const MAX_TEST_NODES = 200;
const MAX_ATTEMPTS = 5;
const SAMPLE_FIELDS = ['title', 'description', 'status', 'priority', 'category', 'assigned_to', 'tags', 'due_date', 'affected_service', 'error_code', 'custom_fields'];

const nodeLabel = (node) => node?.data?.label || node?.data?.config?.label || node?.type || node?.id;
const jsonOrNull = (v) => (v === undefined ? null : JSON.stringify(v));

/** Static checks of a workflow graph: nodes the engine cannot run are reported before anything executes. */
export function lintDefinition(definition) {
  const issues = [];
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  if (nodes.length === 0) return [{ nodeId: null, level: 'error', message: 'The workflow has no nodes' }];
  if (nodes.length > MAX_TEST_NODES) issues.push({ nodeId: null, level: 'error', message: `A workflow can have at most ${MAX_TEST_NODES} nodes` });
  const triggerTypes = new Set(['trigger', 'ticket-created', 'ticket-updated', 'schedule', 'manual']);
  if (!nodes.some((n) => triggerTypes.has(n.type))) issues.push({ nodeId: null, level: 'error', message: 'The workflow has no trigger node' });
  for (const n of nodes) {
    if (n.type !== 'action') continue;
    const { actionType } = readActionNode(n);
    const key = typeof actionType === 'string' ? actionType.trim().toLowerCase() : '';
    if (!key) issues.push({ nodeId: n.id, level: 'error', message: 'Action has no type selected' });
    else if (!canonicalActionName(key)) {
      issues.push({ nodeId: n.id, level: 'error', message: UNSUPPORTED_ACTIONS[key] ? `"${key}" is not supported: ${UNSUPPORTED_ACTIONS[key]}` : `Unknown action type "${key}"` });
    }
  }
  return issues;
}

/** Build the SQL that finds the tickets a scheduled workflow runs for. Pure; the filter is validated, not interpolated. */
export function buildScheduledTicketQuery(tenantId, workflowId, filter = {}) {
  const params = [tenantId];
  const where = ['t.tenant_id = $1'];
  const push = (v) => `$${params.push(v)}`;

  const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  const statuses = list(filter.statuses);
  for (const s of statuses) if (!TICKET_STATUSES.includes(s)) throw new Error(`Unknown ticket status "${s}" in the schedule filter`);
  if (statuses.length) where.push(`t.status::text = ANY(${push(statuses)})`);
  else where.push("t.status::text IN ('open', 'in_progress', 'waiting')");

  const priorities = list(filter.priorities);
  for (const p of priorities) if (!TICKET_PRIORITIES.includes(p)) throw new Error(`Unknown ticket priority "${p}" in the schedule filter`);
  if (priorities.length) where.push(`t.priority::text = ANY(${push(priorities)})`);

  if (filter.unassigned === true || filter.unassigned === 'true') where.push('t.assigned_to IS NULL');
  const hours = (v, label) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n > 24 * 365) throw new Error(`${label} must be between 1 and 8760 hours`);
    return n;
  };
  if (filter.olderThanHours !== undefined && filter.olderThanHours !== '') where.push(`t.created_at < NOW() - (${push(hours(filter.olderThanHours, 'olderThanHours'))}::numeric * INTERVAL '1 hour')`);
  if (filter.notUpdatedForHours !== undefined && filter.notUpdatedForHours !== '') where.push(`t.updated_at < NOW() - (${push(hours(filter.notUpdatedForHours, 'notUpdatedForHours'))}::numeric * INTERVAL '1 hour')`);
  if (filter.category) where.push(`LOWER(t.category) = LOWER(${push(String(filter.category).slice(0, 100))})`);

  // do not run the same workflow again for the same ticket within the cooldown
  const cooldown = filter.cooldownHours === undefined || filter.cooldownHours === '' ? 24 : Number(filter.cooldownHours);
  if (!Number.isFinite(cooldown) || cooldown < 0 || cooldown > 24 * 365) throw new Error('cooldownHours must be between 0 and 8760');
  if (cooldown > 0) {
    where.push(`NOT EXISTS (SELECT 1 FROM workflow_executions we WHERE we.workflow_id = ${push(workflowId)} AND we.ticket_id = t.id AND we.status <> 'failed' AND we.executed_at > NOW() - (${push(cooldown)}::numeric * INTERVAL '1 hour'))`);
  }
  const limit = Math.min(Math.max(parseInt(filter.limit, 10) || 25, 1), 50);
  return { sql: `SELECT t.id FROM tickets t WHERE ${where.join(' AND ')} ORDER BY t.created_at ASC LIMIT ${limit}`, params };
}

export function createExecutionService({ db, nodeExecutors, actionRunner, emit = () => {}, log = console }) {
  // ------------------------------------------------------------------ small helpers

  async function audit(tenantId, ticketId, userId, action, details) {
    if (!ticketId) return;
    try {
      await db.query(
        `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at)
         SELECT t.id, $3, $4, $5, NOW() FROM tickets t WHERE t.id = $1 AND t.tenant_id = $2`,
        [ticketId, tenantId, userId || null, action, JSON.stringify({ source: 'workflow', ...details })]
      );
    } catch (e) {
      log.warn?.(`[workflow] could not audit ${action} on ticket ${ticketId}: ${e.message}`);
    }
  }

  async function loadTicket(tenantId, ticketId) {
    const res = await db.query('SELECT * FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId]);
    const row = res.rows[0];
    if (!row) return null;
    // The values people fill in (custom_field_values) are what `custom_field.<name>` conditions and {{templates}} read.
    const values = await db.query(
      `SELECT d.name, d.field_type, v.value FROM custom_field_values v JOIN custom_field_definitions d ON d.id = v.field_id
        WHERE v.ticket_id = $1 AND v.tenant_id = $2 AND d.tenant_id = $2 AND COALESCE(d.field_config->>'isActive', 'true') <> 'false'`,
      [ticketId, tenantId]
    );
    row.custom_fields = { ...(row.custom_fields && typeof row.custom_fields === 'object' ? row.custom_fields : {}), ...customFieldMapFromRows(values.rows) };
    return row;
  }

  async function isCancelled(executionId) {
    const res = await db.query('SELECT status FROM workflow_executions WHERE id = $1', [executionId]);
    return res.rows[0]?.status === 'cancelled';
  }

  async function logNode(node, executionId, result, status) {
    try {
      await db.query(
        `INSERT INTO workflow_execution_logs (execution_id, node_id, node_type, status, output_data, error_message, message, duration_ms, timestamp)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
        [
          executionId, node.id, String(node.type || 'unknown').slice(0, 50),
          status === 'error' ? 'error' : status === 'skipped' ? 'skipped' : status === 'paused' ? 'waiting' : 'success',
          JSON.stringify(result.data || { skipped: Boolean(result.skipped) }),
          status === 'error' ? (result.error || result.message || 'Execution failed') : null,
          result.message ? String(result.message).slice(0, 2000) : null,
          Number.isFinite(result.durationMs) ? Math.round(result.durationMs) : null
        ]
      );
      await db.query('UPDATE workflow_executions SET last_activity_at = NOW() WHERE id = $1', [executionId]);
    } catch (error) {
      log.error?.('Failed to log node execution:', error.message);
    }
  }

  async function createWait(execution, tenantId, node, result) {
    const p = result.pause || {};
    await db.query(
      `INSERT INTO workflow_waits (tenant_id, execution_id, workflow_id, node_id, wait_type, resume_at, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (execution_id, node_id) WHERE status IN ('waiting', 'claimed') DO NOTHING`,
      [tenantId, execution.id, execution.workflow_id, node.id, p.type || 'delay', p.resumeAt || null,
        JSON.stringify({ nodeType: node.type, label: nodeLabel(node), message: result.message, ...p })]
    );
  }

  const diffTicket = (before, after) => {
    const changes = {};
    if (!before || !after) return changes;
    for (const f of TICKET_DIFF_FIELDS) {
      const a = JSON.stringify(before[f] ?? null);
      const b = JSON.stringify(after[f] ?? null);
      if (a !== b) changes[f] = { from: before[f] ?? null, to: after[f] ?? null };
    }
    return changes;
  };

  // ------------------------------------------------------------------ run / persist

  /**
   * Run (or replay with `memo`) the graph and persist the outcome. Returns {status, results}.
   * status: completed | waiting | cancelled. Throws (after marking the execution failed) when a node fails.
   */
  async function runAndPersist({ execution, tenantId, definition, ctx, memo = {}, resumedWaitId = null }) {
    const results = { ...memo };
    const nodeById = new Map(definition.nodes.map((n) => [n.id, n]));
    let newPauses = 0;
    try {
      await runGraph(definition, ctx, {
        executors: nodeExecutors,
        memo,
        shouldStop: () => isCancelled(execution.id),
        onNode: async (node, result, status) => {
          results[node.id] = result;
          await logNode(node, execution.id, result, status);
          if (status === 'paused') {
            await createWait(execution, tenantId, node, result);
            newPauses++;
            await audit(tenantId, ctx.ticket?.id, ctx.actorUserId, 'workflow_paused', {
              workflowId: ctx.workflowId, executionId: execution.id, nodeId: node.id, waitType: result.pause?.type, resumeAt: result.pause?.resumeAt || null
            });
          }
        }
      });
    } catch (error) {
      if (error.code === 'EXECUTION_CANCELLED') {
        // the cancel endpoint already set the status and closed the waits
        log.info?.(`[workflow] execution ${execution.id} stopped: cancelled`);
        return { status: 'cancelled', results };
      }
      const failedNode = error.nodeId ? nodeById.get(error.nodeId) : null;
      const upd = await db.query(
        `UPDATE workflow_executions SET status = 'failed', error_message = $1, results = $2, completed_at = CURRENT_TIMESTAMP
          WHERE id = $3 AND status = 'running'`,
        [error.message, JSON.stringify(results), execution.id]
      );
      if (upd.rowCount !== 0) {
        await db.query("UPDATE workflow_waits SET status = 'cancelled', updated_at = NOW() WHERE execution_id = $1 AND status IN ('waiting', 'claimed')", [execution.id]);
        await db.query("UPDATE workflow_approvals SET status = 'cancelled', updated_at = NOW() WHERE execution_id = $1 AND status = 'pending'", [execution.id]);
        emit(tenantId, 'workflow_execution_failed', { executionId: execution.id, workflowId: ctx.workflowId, status: 'failed', error: error.message, nodeId: error.nodeId, nodeName: failedNode ? nodeLabel(failedNode) : undefined });
      }
      error.partialResults = results;
      throw error;
    }

    const paused = Object.entries(results).filter(([, r]) => r && r.paused === true);
    if (paused.length > 0) {
      const upd = await db.query(
        "UPDATE workflow_executions SET status = 'waiting', results = $1, last_activity_at = NOW() WHERE id = $2 AND status = 'running'",
        [JSON.stringify(results), execution.id]
      );
      if (upd.rowCount === 0) return { status: 'cancelled', results };
      emit(tenantId, 'workflow_execution_waiting', { executionId: execution.id, workflowId: ctx.workflowId, status: 'waiting', waitingNodes: paused.map(([id]) => id), newPauses });
      return { status: 'waiting', results };
    }

    const upd = await db.query(
      "UPDATE workflow_executions SET status = 'completed', results = $1, completed_at = CURRENT_TIMESTAMP WHERE id = $2 AND status = 'running'",
      [JSON.stringify(results), execution.id]
    );
    if (upd.rowCount === 0) return { status: 'cancelled', results };
    emit(tenantId, 'workflow_execution_completed', { executionId: execution.id, workflowId: ctx.workflowId, status: 'completed', result: results });
    return { status: 'completed', results };
  }

  // ------------------------------------------------------------------ start

  async function executeWorkflow(workflowId, context = {}, tenantId) {
    if (!tenantId) throw new Error('Workflow execution needs a tenant');
    const wf = await db.query('SELECT * FROM workflows WHERE id = $1 AND tenant_id = $2', [workflowId, tenantId]);
    if (wf.rows.length === 0) throw new Error('Workflow not found');
    const workflow = wf.rows[0];
    const definition = typeof workflow.definition === 'string' ? JSON.parse(workflow.definition) : workflow.definition;
    if (!definition || !Array.isArray(definition.nodes)) throw new Error('Workflow definition has no nodes');

    // Reload the ticket from the database (tenant-scoped): never trust a caller-supplied ticket snapshot.
    let ticket = context.ticket;
    if (ticket?.id) {
      const row = await loadTicket(tenantId, ticket.id);
      if (!row) throw new Error(`Ticket ${ticket.id} not found in this tenant`);
      ticket = { ...ticket, ...row };
    }

    const ins = await db.query(
      `INSERT INTO workflow_executions (workflow_id, ticket_id, status, context, triggered_by, trigger_type, tenant_id, executed_at, last_activity_at)
       VALUES ($1, $2, 'running', $3, $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       RETURNING *`,
      [workflowId, ticket?.id || null, JSON.stringify({ ...context, ticket }), String(context.trigger || 'manual').slice(0, 50), String(context.trigger || 'manual').slice(0, 100), tenantId]
    );
    const execution = ins.rows[0];

    // Engine-owned fields are set last so a caller-supplied context cannot override them.
    const ctx = {
      ...context,
      ticket,
      executionId: execution.id,
      workflowId,
      tenantId,
      // workflows have no "run as" user; ticket activity / comments are attributed to the last editor
      actorUserId: workflow.updated_by || workflow.created_by || null,
      dryRun: false,
      dryRunOptions: undefined,
      vars: {}
    };

    try {
      const out = await runAndPersist({ execution, tenantId, definition, ctx });
      return { success: true, executionId: execution.id, status: out.status, result: out.results };
    } catch (error) {
      log.error?.(`Workflow execution failed: ${error.message}`);
      if (error && typeof error === 'object') error.executionId = error.executionId || execution.id;
      throw error;
    }
  }

  // ------------------------------------------------------------------ resume

  async function releaseWait(waitId, delaySeconds, error) {
    await db.query(
      `UPDATE workflow_waits SET status = 'waiting', claimed_at = NULL, claimed_by = NULL, resume_at = NOW() + ($2::numeric * INTERVAL '1 second'),
              last_error = COALESCE($3, last_error), updated_at = NOW() WHERE id = $1 AND status = 'claimed'`,
      [waitId, delaySeconds, error || null]
    );
  }

  async function closeWait(waitId, status, error = null) {
    await db.query(
      'UPDATE workflow_waits SET status = $2, resumed_at = NOW(), last_error = COALESCE($3, last_error), updated_at = NOW() WHERE id = $1',
      [waitId, status, error]
    );
  }

  /**
   * Resume the execution a due (already claimed) workflow_waits row belongs to.
   * Returns {outcome: 'resumed'|'skipped'|'retry', status?}. Never throws for workflow failures (those fail the execution).
   */
  async function resumeWait(wait) {
    const tenantId = wait.tenant_id;
    const res = await db.query(
      `SELECT e.*, w.definition, w.created_by AS wf_created_by, w.updated_by AS wf_updated_by
         FROM workflow_executions e JOIN workflows w ON w.id = e.workflow_id AND w.tenant_id = $2
        WHERE e.id = $1`,
      [wait.execution_id, tenantId]
    );
    const execution = res.rows[0];
    if (!execution) { await closeWait(wait.id, 'cancelled', 'execution not found'); return { outcome: 'skipped' }; }
    if (['cancelled', 'failed', 'completed'].includes(execution.status)) {
      await closeWait(wait.id, 'cancelled', `execution is ${execution.status}`);
      return { outcome: 'skipped' };
    }
    if (execution.status === 'running') { await releaseWait(wait.id, 5); return { outcome: 'retry' }; } // another wait of this execution is being resumed

    const cas = await db.query(
      "UPDATE workflow_executions SET status = 'running', last_activity_at = NOW() WHERE id = $1 AND status = 'waiting' RETURNING id",
      [execution.id]
    );
    if (cas.rowCount === 0) { await releaseWait(wait.id, 5); return { outcome: 'retry' }; }

    const definition = typeof execution.definition === 'string' ? JSON.parse(execution.definition) : execution.definition;
    const stored = (typeof execution.context === 'string' ? JSON.parse(execution.context) : execution.context) || {};
    const prior = (typeof execution.results === 'string' ? JSON.parse(execution.results) : execution.results) || {};
    const node = definition.nodes.find((n) => n.id === wait.node_id);

    const failWith = async (message) => {
      await db.query(
        "UPDATE workflow_executions SET status = 'failed', error_message = $1, results = $2, completed_at = CURRENT_TIMESTAMP WHERE id = $3 AND status = 'running'",
        [message, JSON.stringify(prior), execution.id]
      );
      await db.query("UPDATE workflow_waits SET status = 'cancelled', updated_at = NOW() WHERE execution_id = $1 AND status IN ('waiting', 'claimed')", [execution.id]);
      await closeWait(wait.id, 'resumed', message);
      emit(tenantId, 'workflow_execution_failed', { executionId: execution.id, workflowId: execution.workflow_id, status: 'failed', error: message, nodeId: wait.node_id });
      return { outcome: 'resumed', status: 'failed' };
    };

    if (!node) return failWith(`Node ${wait.node_id} no longer exists in the workflow; the execution cannot be resumed`);

    // fresh ticket: the state may have changed during the wait
    let ticket;
    if (execution.ticket_id) {
      ticket = await loadTicket(tenantId, execution.ticket_id);
      if (!ticket) return failWith(`Ticket ${execution.ticket_id} no longer exists`);
    }
    const ctx = {
      ...stored,
      ticket,
      executionId: execution.id,
      workflowId: execution.workflow_id,
      tenantId,
      actorUserId: execution.wf_updated_by || execution.wf_created_by || null,
      dryRun: false,
      dryRunOptions: undefined,
      resumed: true,
      vars: {},
      nodeId: node.id
    };

    // what the woken node returns
    let resolved;
    try {
      resolved = await actionRunner.resolveWait(wait, ctx);
    } catch (e) {
      resolved = { success: false, error: e.message, message: e.message };
    }
    const memo = { ...prior };
    memo[node.id] = { ...resolved, nodeType: node.type };
    if (resolved.success !== true) {
      await logNode(node, execution.id, { ...resolved, error: resolved.error || resolved.message }, 'error');
      return failWith(resolved.error || resolved.message || 'The wait could not be resolved');
    }
    await logNode(node, execution.id, memo[node.id], 'success');
    await audit(tenantId, ticket?.id, ctx.actorUserId, 'workflow_resumed', { workflowId: execution.workflow_id, executionId: execution.id, nodeId: node.id, waitType: wait.wait_type });
    emit(tenantId, 'workflow_execution_resumed', { executionId: execution.id, workflowId: execution.workflow_id, nodeId: node.id });

    try {
      const out = await runAndPersist({ execution, tenantId, definition, ctx, memo, resumedWaitId: wait.id });
      await closeWait(wait.id, 'resumed');
      return { outcome: 'resumed', status: out.status };
    } catch (error) {
      if (error.nodeId) { // a node failed: runAndPersist already marked the execution failed
        await closeWait(wait.id, 'resumed', error.message);
        return { outcome: 'resumed', status: 'failed' };
      }
      // infrastructure error (database, ...): put the execution back to waiting so the next attempt can retry
      await db.query("UPDATE workflow_executions SET status = 'waiting' WHERE id = $1 AND status = 'running'", [execution.id]);
      throw error;
    }
  }

  /** Fail an execution whose wait cannot be resumed any more (used by the poller after too many attempts). */
  async function failStuckWait(wait, message) {
    await db.query(
      "UPDATE workflow_executions SET status = 'failed', error_message = $2, completed_at = CURRENT_TIMESTAMP WHERE id = $1 AND status IN ('waiting', 'running')",
      [wait.execution_id, message]
    );
    await db.query("UPDATE workflow_waits SET status = 'cancelled', updated_at = NOW() WHERE execution_id = $1 AND status IN ('waiting', 'claimed') AND id <> $2", [wait.execution_id, wait.id]);
    await db.query("UPDATE workflow_waits SET status = 'failed', last_error = $2, updated_at = NOW() WHERE id = $1", [wait.id, message]);
    await db.query("UPDATE workflow_approvals SET status = 'cancelled', updated_at = NOW() WHERE execution_id = $1 AND status = 'pending'", [wait.execution_id]);
    emit(wait.tenant_id, 'workflow_execution_failed', { executionId: wait.execution_id, workflowId: wait.workflow_id, status: 'failed', error: message, nodeId: wait.node_id });
  }

  // ------------------------------------------------------------------ cancel

  /**
   * Cancel a running / waiting execution of this tenant.
   * @returns {{ok: true, execution}|{ok: false, reason: 'not_found'|'not_cancellable', status?: string}}
   */
  async function cancelExecution({ tenantId, executionId, userId, reason }) {
    const upd = await db.query(
      `UPDATE workflow_executions e
          SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP,
              error_message = COALESCE(e.error_message, $3)
         FROM workflows w
        WHERE e.id = $1 AND w.id = e.workflow_id AND w.tenant_id = $2 AND e.status IN ('running', 'waiting', 'pending')
        RETURNING e.id, e.workflow_id, e.ticket_id, e.status`,
      [executionId, tenantId, String(reason || 'Cancelled by user').slice(0, 500)]
    );
    if (upd.rowCount === 0) {
      const ex = await db.query(
        'SELECT e.status FROM workflow_executions e JOIN workflows w ON w.id = e.workflow_id WHERE e.id = $1 AND w.tenant_id = $2',
        [executionId, tenantId]
      );
      if (ex.rows.length === 0) return { ok: false, reason: 'not_found' };
      return { ok: false, reason: 'not_cancellable', status: ex.rows[0].status };
    }
    const execution = upd.rows[0];
    await db.query("UPDATE workflow_waits SET status = 'cancelled', updated_at = NOW() WHERE execution_id = $1 AND status IN ('waiting', 'claimed')", [executionId]);
    await db.query("UPDATE workflow_approvals SET status = 'cancelled', decided_at = NOW(), updated_at = NOW() WHERE execution_id = $1 AND status = 'pending'", [executionId]);
    await audit(tenantId, execution.ticket_id, userId, 'workflow_cancelled', { workflowId: execution.workflow_id, executionId, cancelledBy: userId || null });
    emit(tenantId, 'workflow_execution_cancelled', { executionId, workflowId: execution.workflow_id, status: 'cancelled' });
    return { ok: true, execution };
  }

  // ------------------------------------------------------------------ dry run

  /**
   * Evaluate a workflow graph without side effects. Actions report what they WOULD do; the simulated ticket flows
   * through later conditions so branches behave as they would for real. Nothing is written, sent or paused.
   * @param {{tenantId, userId, workflowId?, definition?, ticketId?, sampleTicket?, samplePayload?, approvalDecision?}} args
   */
  async function testWorkflow({ tenantId, userId, workflowId, definition, ticketId, sampleTicket, samplePayload, approvalDecision }) {
    if (!tenantId) throw new Error('Test run needs a tenant');
    let def = definition;
    let name = null;
    if (workflowId && !def) {
      const wf = await db.query('SELECT name, definition FROM workflows WHERE id = $1 AND tenant_id = $2', [workflowId, tenantId]);
      if (wf.rows.length === 0) return { notFound: 'workflow' };
      def = typeof wf.rows[0].definition === 'string' ? JSON.parse(wf.rows[0].definition) : wf.rows[0].definition;
      name = wf.rows[0].name;
    }
    const issues = lintDefinition(def);
    if (issues.some((i) => i.level === 'error' && i.nodeId === null)) {
      return { success: false, status: 'invalid', issues, steps: [], error: issues[0].message };
    }

    let ticket;
    let ticketSource = 'none';
    if (ticketId) {
      const row = await loadTicket(tenantId, String(ticketId));
      if (!row) return { notFound: 'ticket' };
      ticket = row;
      ticketSource = 'ticket';
    } else if (sampleTicket !== undefined) {
      const safe = {};
      for (const k of SAMPLE_FIELDS) if (sampleTicket && Object.prototype.hasOwnProperty.call(sampleTicket, k)) safe[k] = sampleTicket[k];
      if (safe.status !== undefined && !TICKET_STATUSES.includes(String(safe.status))) throw Object.assign(new Error(`Sample ticket status must be one of: ${TICKET_STATUSES.join(', ')}`), { statusCode: 400 });
      if (safe.priority !== undefined && !TICKET_PRIORITIES.includes(String(safe.priority))) throw Object.assign(new Error(`Sample ticket priority must be one of: ${TICKET_PRIORITIES.join(', ')}`), { statusCode: 400 });
      ticket = {
        id: 'SAMPLE-1', title: 'Sample ticket', description: 'Sample ticket used for a test run', status: 'open', priority: 'medium', category: 'General',
        tags: [], assigned_to: null, created_by: userId || null, tenant_id: tenantId, created_at: new Date(), updated_at: new Date(), custom_fields: {}, ...safe
      };
      ticketSource = 'sample';
    }

    const startedTicket = ticket ? JSON.parse(JSON.stringify(ticket)) : null;
    const ctx = {
      tenantId, workflowId: workflowId || null, executionId: null, actorUserId: userId || null, trigger: 'test',
      ticket, dryRun: true, dryRunOptions: { approvalDecision: approvalDecision === 'rejected' ? 'rejected' : 'approved' }, vars: {},
      payload: samplePayload && typeof samplePayload === 'object' ? JSON.parse(JSON.stringify(samplePayload)) : undefined
    };
    const steps = [];
    let error = null;
    let failedNodeId = null;
    const started = Date.now();
    const nodeById = new Map((def.nodes || []).map((n) => [n.id, n]));
    try {
      await runGraph(def, ctx, {
        executors: nodeExecutors,
        onNode: async (node, result, status) => {
          steps.push({
            nodeId: node.id, nodeType: node.type, label: nodeLabel(node),
            status: status === 'error' ? 'failed' : status === 'skipped' ? 'skipped' : 'would_run',
            message: result.message, data: result.data || null, durationMs: result.durationMs ?? null
          });
        }
      });
    } catch (e) {
      error = e.message;
      failedNodeId = e.nodeId || null;
    }
    return {
      success: error === null,
      status: error === null ? 'completed' : 'failed',
      name, ticketSource, issues,
      steps,
      error,
      failedNodeId,
      failedNodeLabel: failedNodeId ? nodeLabel(nodeById.get(failedNodeId)) : null,
      ticketChanges: diffTicket(startedTicket, ctx.ticket),
      durationMs: Date.now() - started
    };
  }

  // ------------------------------------------------------------------ scheduled runs

  /** Run a scheduled workflow: once, or once per matching ticket when the schedule has a ticket filter. */
  async function runScheduled({ workflow_id: workflowId, tenant_id: tenantId, spec, scheduledAt }) {
    const wf = await db.query("SELECT id, status FROM workflows WHERE id = $1 AND tenant_id = $2", [workflowId, tenantId]);
    if (wf.rows.length === 0 || wf.rows[0].status !== 'active') return { skipped: true, runs: 0, failures: 0 };
    const base = { trigger: 'schedule', scheduledAt: (scheduledAt || new Date()).toISOString() };
    const filter = spec?.ticketFilter;
    if (!filter || typeof filter !== 'object' || Object.keys(filter).length === 0) {
      try { await executeWorkflow(workflowId, base, tenantId); return { runs: 1, failures: 0 }; }
      catch (e) { return { runs: 1, failures: 1, error: e.message }; }
    }
    const q = buildScheduledTicketQuery(tenantId, workflowId, filter);
    const tickets = await db.query(q.sql, q.params);
    let failures = 0;
    let lastError = null;
    for (const t of tickets.rows) {
      try { await executeWorkflow(workflowId, { ...base, ticket: { id: t.id } }, tenantId); }
      catch (e) { failures++; lastError = e.message; }
    }
    return { runs: tickets.rows.length, failures, ...(lastError ? { error: lastError } : {}) };
  }

  return { executeWorkflow, resumeWait, failStuckWait, cancelExecution, testWorkflow, runScheduled, runAndPersist, MAX_ATTEMPTS };
}

export { MAX_ATTEMPTS };
