/**
 * Real-database checks of the durable workflow engine (scheduler, pause/resume, cancel, approvals, dry run and the
 * new actions) against PostgreSQL. Skipped unless WF_TEST_DB names a THROWAWAY database that already has the
 * migrations applied:
 *
 *   createdb flowticket_wf_test && DB_NAME=flowticket_wf_test node scripts/run-migrations.js
 *   WF_TEST_DB=flowticket_wf_test npx vitest run tests/unit/workflow-durable.db.test.js --config vitest.unit.config.js
 *
 * Connection settings are read from backend-ex/.env (DB_HOST/DB_PORT/DB_USER/DB_PASSWORD); set WF_TEST_PG_OVERRIDE=1 to let
 * environment variables take precedence.
 *
 * The test creates its own tenants/users with random ids and removes nothing it does not own, but never point it
 * at a database you care about.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { createActionRunner } from '../../microservices/workflow-service/workflowActions.js';
import { createNodeExecutors } from '../../microservices/workflow-service/workflowRunner.js';
import { createExecutionService } from '../../microservices/workflow-service/workflowExecutionService.js';
import { createScheduler } from '../../microservices/workflow-service/workflowScheduler.js';
import { createApprovals, ApprovalError } from '../../microservices/workflow-service/workflowApprovals.js';

const DB = process.env.WF_TEST_DB;
const uuid = () => crypto.randomUUID();
const edge = (source, target, sourceHandle) => ({ id: `${source}-${target}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) });
const trigger = (id = 't', config = {}) => ({ id, type: 'trigger', data: { label: 'Trigger', config: { triggerType: 'manual', ...config } } });
const action = (id, actionType, config = {}) => ({ id, type: 'action', data: { label: id, config: { actionType, ...config } } });
const cond = (id, config) => ({ id, type: 'condition', data: { label: id, config } });

describe.skipIf(!DB)('durable workflow engine against PostgreSQL', () => {
  let pool;
  let T1;
  let T2;
  let owner;
  let agentA;
  let agentB;
  let manager;
  let outsider;
  let team;
  let n = 0;
  const notifications = [];
  const sms = [];
  let svc; // {service, scheduler, approvals, actionRunner}

  const q = (sql, params) => pool.query(sql, params);

  function build() {
    const actionRunner = createActionRunner({
      db: pool,
      notifier: {
        sendNotification: async (tenantId, userId, payload) => { notifications.push({ tenantId, userId, payload }); },
        sendEmail: async () => undefined
      },
      durable: true,
      integrations: { sendSms: async (args) => { sms.push(args); } }
    });
    const nodeExecutors = createNodeExecutors({ actionRunner, db: pool, durable: true });
    const events = [];
    const service = createExecutionService({ db: pool, nodeExecutors, actionRunner, emit: (t, e, p) => events.push({ t, e, p }), log: { warn() {}, error() {}, info() {} } });
    const scheduler = createScheduler({ db: pool, service, log: { warn() {}, error() {}, info() {} }, reconcileEveryMs: 0 });
    return { actionRunner, nodeExecutors, service, scheduler, approvals: createApprovals({ db: pool }), events };
  }

  async function mkUser(name, tenantId, role, extra = {}) {
    const id = uuid();
    await q('INSERT INTO users (id, email, name, is_active, skills, team_id) VALUES ($1, $2, $3, true, $4, $5)', [id, `${name}-${id.slice(0, 8)}@wf.test`, name, extra.skills || null, extra.teamId || null]);
    await q('INSERT INTO tenant_memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, $3, true)', [id, tenantId, role]);
    return id;
  }

  async function mkTicket(tenantId, extra = {}) {
    const id = `WFT-${process.pid}-${++n}`;
    await q(
      `INSERT INTO tickets (id, title, description, category, priority, status, created_by, assigned_to, tenant_id, tags, team_id)
       VALUES ($1, $2, 'd', $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, extra.title || 'Printer on fire', extra.category || 'Hardware', extra.priority || 'medium', extra.status || 'open', owner, extra.assignedTo || null, tenantId, extra.tags || [], extra.teamId || null]
    );
    return id;
  }

  async function mkWorkflow(tenantId, name, definition, status = 'active') {
    const id = uuid();
    await q('INSERT INTO workflows (id, tenant_id, name, definition, status, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $6)', [id, tenantId, `${name} ${id.slice(0, 6)}`, JSON.stringify(definition), status, owner]);
    return id;
  }

  const ticketRow = async (id) => (await q('SELECT * FROM tickets WHERE id = $1', [id])).rows[0];
  const activities = async (id) => (await q('SELECT action, details, user_id FROM ticket_activities WHERE ticket_id = $1 ORDER BY created_at, id', [id])).rows;
  const execRow = async (id) => (await q('SELECT * FROM workflow_executions WHERE id = $1', [id])).rows[0];
  const makeDue = (executionId) => q("UPDATE workflow_waits SET resume_at = NOW() - INTERVAL '1 second' WHERE execution_id = $1 AND status = 'waiting'", [executionId]);

  beforeAll(async () => {
    // credentials come from backend-ex/.env (the unit config injects a placeholder DB_PASSWORD into process.env, which must not win here)
    const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.env');
    const fileEnv = fs.existsSync(envFile) ? dotenv.parse(fs.readFileSync(envFile)) : {};
    const pick = (k, d) => process.env.WF_TEST_PG_OVERRIDE === '1' ? (process.env[k] ?? fileEnv[k] ?? d) : (fileEnv[k] ?? d);
    pool = new pg.Pool({
      host: pick('DB_HOST', 'localhost'), port: Number(pick('DB_PORT', '5434')), user: pick('DB_USER', 'flowticket'),
      password: pick('DB_PASSWORD', 'flowticket123'), database: DB, max: 8
    });
    await q('SELECT 1');
    T1 = uuid(); T2 = uuid();
    for (const [id, name] of [[T1, 'wf-t1'], [T2, 'wf-t2']]) {
      await q('INSERT INTO tenants (id, name, domain) VALUES ($1, $2, $3)', [id, name, `${name}-${id.slice(0, 8)}.test`]);
    }
    team = uuid();
    owner = await mkUser('owner', T1, 'tenant_admin');
    manager = await mkUser('manager', T1, 'agent');
    await q('INSERT INTO teams (id, tenant_id, name, manager_id) VALUES ($1, $2, $3, $4)', [team, T1, 'Support', manager]);
    agentA = await mkUser('agent-a', T1, 'agent', { teamId: team, skills: 'network, vpn' });
    agentB = await mkUser('agent-b', T1, 'agent', { teamId: team, skills: 'printers' });
    outsider = await mkUser('outsider', T2, 'agent');
    svc = build();
  });

  afterAll(async () => {
    await pool?.end();
  });

  describe('durable waits', () => {
    it('pauses on a long delay, survives a "restart" (new service instances) and resumes against the fresh ticket', async () => {
      const ticketId = await mkTicket(T1);
      const wf = await mkWorkflow(T1, 'long delay', {
        nodes: [trigger(), action('w', 'wait', { duration: 2, unit: 'hours' }), cond('c', { conditionType: 'field_comparison', field: 'priority', operator: 'equals', value: 'critical' }), action('esc', 'set_status', { status: 'in_progress' }), action('p', 'set_priority', { priority: 'high' })],
        edges: [edge('t', 'w'), edge('w', 'c'), edge('c', 'esc', 'true'), edge('c', 'p', 'false')]
      });
      const out = await svc.service.executeWorkflow(wf, { trigger: 'manual', ticket: { id: ticketId } }, T1);
      expect(out.status).toBe('waiting');
      expect((await execRow(out.executionId)).status).toBe('waiting');
      const waits = (await q('SELECT * FROM workflow_waits WHERE execution_id = $1', [out.executionId])).rows;
      expect(waits).toHaveLength(1);
      expect(waits[0]).toMatchObject({ status: 'waiting', wait_type: 'delay', tenant_id: T1, node_id: 'w' });
      expect((await ticketRow(ticketId)).priority).toBe('medium');

      // the ticket changes while the execution sleeps; the condition after the wait must see the NEW state
      await q("UPDATE tickets SET priority = 'critical' WHERE id = $1", [ticketId]);
      // not due yet: a tick does nothing
      const early = build();
      expect((await early.scheduler.processWaits()).resumed).toBe(0);
      await makeDue(out.executionId);

      const restarted = build(); // new objects = restarted process; all state comes from PostgreSQL
      const r = await restarted.scheduler.processWaits();
      expect(r.resumed).toBe(1);
      const ex = await execRow(out.executionId);
      expect(ex.status).toBe('completed');
      expect((await ticketRow(ticketId)).status).toBe('in_progress'); // true branch ran (fresh ticket was critical)
      expect((await ticketRow(ticketId)).priority).toBe('critical'); // false branch (set_priority high) was skipped
      const acts = (await activities(ticketId)).map((a) => a.action);
      expect(acts).toEqual(expect.arrayContaining(['workflow_paused', 'workflow_resumed', 'status_changed']));
      expect((await q('SELECT status FROM workflow_waits WHERE execution_id = $1', [out.executionId])).rows[0].status).toBe('resumed');
      // per-node log has the wait, the condition and the action, each once
      const logs = (await q('SELECT node_id, status FROM workflow_execution_logs WHERE execution_id = $1 ORDER BY timestamp, id', [out.executionId])).rows;
      expect(logs.map((l) => `${l.node_id}:${l.status}`).sort()).toEqual(['c:success', 'esc:success', 'p:skipped', 't:success', 'w:success', 'w:waiting']);
    });

    it('two pollers racing for one due wait resume it exactly once (FOR UPDATE SKIP LOCKED)', async () => {
      const ticketId = await mkTicket(T1);
      const wf = await mkWorkflow(T1, 'race', { nodes: [trigger(), action('w', 'wait', { duration: 3, unit: 'hours' }), action('c', 'add_comment', { comment: 'woke up' })], edges: [edge('t', 'w'), edge('w', 'c')] });
      const out = await svc.service.executeWorkflow(wf, { ticket: { id: ticketId } }, T1);
      await makeDue(out.executionId);
      const [a, b] = [build(), build()];
      const [ra, rb] = await Promise.all([a.scheduler.processWaits(), b.scheduler.processWaits()]);
      expect(ra.resumed + rb.resumed).toBe(1);
      expect((await q('SELECT COUNT(*)::int AS c FROM comments WHERE ticket_id = $1', [ticketId])).rows[0].c).toBe(1);
      expect((await execRow(out.executionId)).status).toBe('completed');
    });

    it('re-claims a wait whose claimer died, and fails the execution after too many attempts', async () => {
      const ticketId = await mkTicket(T1);
      const wf = await mkWorkflow(T1, 'dead claimer', { nodes: [trigger(), action('w', 'wait', { duration: 2, unit: 'hours' }), action('c', 'add_tags', { tags: 'resumed' })], edges: [edge('t', 'w'), edge('w', 'c')] });
      const out = await svc.service.executeWorkflow(wf, { ticket: { id: ticketId } }, T1);
      // a previous process claimed it 10 minutes ago and died
      await q("UPDATE workflow_waits SET status = 'claimed', claimed_by = 'dead', claimed_at = NOW() - INTERVAL '10 minutes', resume_at = NOW() - INTERVAL '10 minutes', attempts = 1 WHERE execution_id = $1", [out.executionId]);
      expect((await svc.scheduler.processWaits()).resumed).toBe(1);
      expect((await ticketRow(ticketId)).tags).toEqual(['resumed']);

      const t2 = await mkTicket(T1);
      const out2 = await svc.service.executeWorkflow(wf, { ticket: { id: t2 } }, T1);
      await q("UPDATE workflow_waits SET status = 'claimed', claimed_at = NOW() - INTERVAL '10 minutes', resume_at = NOW() - INTERVAL '10 minutes', attempts = 5, last_error = 'boom' WHERE execution_id = $1", [out2.executionId]);
      const r = await svc.scheduler.processWaits();
      expect(r.failed).toBe(1);
      const ex = await execRow(out2.executionId);
      expect(ex.status).toBe('failed');
      expect(ex.error_message).toMatch(/after 5 attempts/);
    });

    it('cancel marks the execution + waits cancelled, the poller skips it, other tenants cannot cancel', async () => {
      const ticketId = await mkTicket(T1);
      const wf = await mkWorkflow(T1, 'cancel me', { nodes: [trigger(), action('w', 'wait', { duration: 5, unit: 'hours' }), action('p', 'set_priority', { priority: 'critical' })], edges: [edge('t', 'w'), edge('w', 'p')] });
      const out = await svc.service.executeWorkflow(wf, { ticket: { id: ticketId } }, T1);

      expect(await svc.service.cancelExecution({ tenantId: T2, executionId: out.executionId, userId: outsider })).toEqual({ ok: false, reason: 'not_found' });
      expect((await execRow(out.executionId)).status).toBe('waiting');

      const c = await svc.service.cancelExecution({ tenantId: T1, executionId: out.executionId, userId: owner });
      expect(c.ok).toBe(true);
      expect((await execRow(out.executionId)).status).toBe('cancelled');
      expect((await q('SELECT status FROM workflow_waits WHERE execution_id = $1', [out.executionId])).rows[0].status).toBe('cancelled');
      expect((await activities(ticketId)).map((a) => a.action)).toContain('workflow_cancelled');

      await q("UPDATE workflow_waits SET resume_at = NOW() - INTERVAL '1 second', status = 'waiting' WHERE execution_id = $1", [out.executionId]); // even a due wait must not resume a cancelled execution
      const r = await svc.scheduler.processWaits();
      expect(r.resumed).toBe(0);
      expect(r.skipped).toBe(1);
      expect((await ticketRow(ticketId)).priority).toBe('medium');
      expect((await execRow(out.executionId)).status).toBe('cancelled');

      expect(await svc.service.cancelExecution({ tenantId: T1, executionId: out.executionId, userId: owner })).toMatchObject({ ok: false, reason: 'not_cancellable', status: 'cancelled' });
    });

    it('schedule_task waits until a date and time_based conditions pause until the window opens', async () => {
      const ticketId = await mkTicket(T1);
      const at = new Date(Date.now() + 3 * 3600_000).toISOString();
      const wf = await mkWorkflow(T1, 'schedule task', { nodes: [trigger(), action('s', 'schedule_task', { runAt: at }), action('c', 'add_tags', { tags: 'scheduled' })], edges: [edge('t', 's'), edge('s', 'c')] });
      const out = await svc.service.executeWorkflow(wf, { ticket: { id: ticketId } }, T1);
      expect(out.status).toBe('waiting');
      const w = (await q('SELECT wait_type, resume_at FROM workflow_waits WHERE execution_id = $1', [out.executionId])).rows[0];
      expect(w.wait_type).toBe('schedule_task');
      expect(Math.abs(new Date(w.resume_at).getTime() - new Date(at).getTime())).toBeLessThan(1000);

      // a time_based condition that is false right now (a window that is never "now": no business days that match) -> uses outside/within
      const t2 = await mkTicket(T1);
      const wf2 = await mkWorkflow(T1, 'time cond', {
        nodes: [trigger(), cond('c', { conditionType: 'time_based', timeMode: 'ticket_age', operator: 'greater_than', duration: 6, unit: 'hours', waitUntilMet: true }), action('y', 'add_tags', { tags: 'old-enough' }), action('n', 'add_tags', { tags: 'too-young' })],
        edges: [edge('t', 'c'), edge('c', 'y', 'true'), edge('c', 'n', 'false')]
      });
      const o2 = await svc.service.executeWorkflow(wf2, { ticket: { id: t2 } }, T1);
      expect(o2.status).toBe('waiting');
      const w2 = (await q('SELECT wait_type, resume_at FROM workflow_waits WHERE execution_id = $1', [o2.executionId])).rows[0];
      expect(w2.wait_type).toBe('time_condition');
      expect(new Date(w2.resume_at).getTime()).toBeGreaterThan(Date.now() + 5 * 3600_000);
      await makeDue(o2.executionId);
      await svc.scheduler.processWaits();
      expect((await ticketRow(t2)).tags).toEqual(['old-enough']);
    });

    it('fails executions that were running when a service died (stale), keeps fresh ones', async () => {
      const wf = await mkWorkflow(T1, 'stale', { nodes: [trigger()], edges: [] });
      const stale = (await q("INSERT INTO workflow_executions (workflow_id, status, tenant_id, last_activity_at, executed_at) VALUES ($1, 'running', $2, NOW() - INTERVAL '2 hours', NOW() - INTERVAL '2 hours') RETURNING id", [wf, T1])).rows[0].id;
      const fresh = (await q("INSERT INTO workflow_executions (workflow_id, status, tenant_id) VALUES ($1, 'running', $2) RETURNING id", [wf, T1])).rows[0].id;
      await svc.scheduler.failStaleRunning();
      expect((await execRow(stale)).status).toBe('failed');
      expect((await execRow(fresh)).status).toBe('running');
    });
  });

  describe('approvals', () => {
    async function startApproval(extra = {}, after = [action('ok', 'add_tags', { tags: 'approved' })]) {
      const ticketId = await mkTicket(T1);
      const wf = await mkWorkflow(T1, 'approval', {
        nodes: [trigger(), action('ap', 'approval_request', { approvers: [agentA], message: 'Please approve the purchase', ...extra }), ...after],
        edges: [edge('t', 'ap'), ...after.map((x) => edge('ap', x.id))]
      });
      const out = await svc.service.executeWorkflow(wf, { ticket: { id: ticketId } }, T1);
      const approval = (await q('SELECT * FROM workflow_approvals WHERE execution_id = $1', [out.executionId])).rows[0];
      return { ticketId, out, approval };
    }

    it('creates a pending approval, notifies the approver, lists it tenant/approver scoped and resumes on approve', async () => {
      notifications.length = 0;
      const { ticketId, out, approval } = await startApproval();
      expect(out.status).toBe('waiting');
      expect(approval).toMatchObject({ status: 'pending', tenant_id: T1, ticket_id: ticketId });
      expect(approval.approver_ids).toEqual([agentA]);
      expect(notifications.some((x) => x.userId === agentA && x.tenantId === T1)).toBe(true);

      expect((await svc.approvals.list({ tenantId: T1, userId: agentA, role: 'agent' })).map((a) => a.id)).toContain(approval.id);
      expect((await svc.approvals.list({ tenantId: T1, userId: agentB, role: 'agent' })).map((a) => a.id)).not.toContain(approval.id);
      expect((await svc.approvals.list({ tenantId: T2, userId: outsider, role: 'tenant_admin' })).map((a) => a.id)).not.toContain(approval.id);
      expect((await svc.approvals.list({ tenantId: T1, userId: owner, role: 'tenant_admin' })).map((a) => a.id)).toContain(approval.id);

      // not an approver / other tenant / wrong decision
      await expect(svc.approvals.decide({ tenantId: T1, approvalId: approval.id, userId: agentB, role: 'agent', decision: 'approved' })).rejects.toMatchObject({ status: 403 });
      await expect(svc.approvals.decide({ tenantId: T2, approvalId: approval.id, userId: outsider, role: 'tenant_admin', decision: 'approved' })).rejects.toMatchObject({ status: 404 });
      await expect(svc.approvals.decide({ tenantId: T1, approvalId: approval.id, userId: agentA, role: 'agent', decision: 'maybe' })).rejects.toMatchObject({ status: 400 });
      expect((await q('SELECT status FROM workflow_approvals WHERE id = $1', [approval.id])).rows[0].status).toBe('pending');

      const decided = await svc.approvals.decide({ tenantId: T1, approvalId: approval.id, userId: agentA, role: 'agent', decision: 'approved', comment: 'ok by me' });
      expect(decided).toMatchObject({ status: 'approved', decisionComment: 'ok by me' });
      await expect(svc.approvals.decide({ tenantId: T1, approvalId: approval.id, userId: agentA, role: 'agent', decision: 'rejected' })).rejects.toBeInstanceOf(ApprovalError);

      expect((await svc.scheduler.processWaits()).resumed).toBe(1);
      expect((await execRow(out.executionId)).status).toBe('completed');
      expect((await ticketRow(ticketId)).tags).toEqual(['approved']);
      const acts = await activities(ticketId);
      expect(acts.map((a) => a.action)).toEqual(expect.arrayContaining(['approval_requested', 'approval_approved', 'workflow_resumed']));
      expect(acts.find((a) => a.action === 'approval_approved').user_id).toBe(agentA);
    });

    it('a rejection stops the branch (default), onReject continue carries on, onReject fail fails the execution', async () => {
      const a = await startApproval();
      await svc.approvals.decide({ tenantId: T1, approvalId: a.approval.id, userId: agentA, role: 'agent', decision: 'rejected' });
      await svc.scheduler.processWaits();
      expect((await execRow(a.out.executionId)).status).toBe('completed');
      expect((await ticketRow(a.ticketId)).tags).toEqual([]); // downstream skipped

      const b = await startApproval({ onReject: 'continue' });
      await svc.approvals.decide({ tenantId: T1, approvalId: b.approval.id, userId: owner, role: 'tenant_admin', decision: 'rejected' });
      await svc.scheduler.processWaits();
      expect((await ticketRow(b.ticketId)).tags).toEqual(['approved']);

      const c = await startApproval({ onReject: 'fail' });
      await svc.approvals.decide({ tenantId: T1, approvalId: c.approval.id, userId: agentA, role: 'agent', decision: 'rejected' });
      await svc.scheduler.processWaits();
      const ex = await execRow(c.out.executionId);
      expect(ex.status).toBe('failed');
      expect(ex.error_message).toMatch(/rejected/i);
    });

    it('times out: pending approval expires, onTimeout approve continues; cancelling closes the approval', async () => {
      const a = await startApproval({ timeoutHours: 1, onTimeout: 'approve' });
      await q("UPDATE workflow_waits SET resume_at = NOW() - INTERVAL '1 second' WHERE execution_id = $1", [a.out.executionId]);
      await svc.scheduler.processWaits();
      expect((await q('SELECT status FROM workflow_approvals WHERE id = $1', [a.approval.id])).rows[0].status).toBe('expired');
      expect((await ticketRow(a.ticketId)).tags).toEqual(['approved']);
      expect((await activities(a.ticketId)).map((x) => x.action)).toContain('approval_expired');

      const b = await startApproval();
      await svc.service.cancelExecution({ tenantId: T1, executionId: b.out.executionId, userId: owner });
      expect((await q('SELECT status FROM workflow_approvals WHERE id = $1', [b.approval.id])).rows[0].status).toBe('cancelled');
      await expect(svc.approvals.decide({ tenantId: T1, approvalId: b.approval.id, userId: agentA, role: 'agent', decision: 'approved' })).rejects.toMatchObject({ status: 409 });
    });
  });

  describe('scheduled triggers', () => {
    it('syncs schedule triggers from workflows, fires them once per slot, advances next_run_at and removes them with the workflow', async () => {
      const before = (await q('SELECT COUNT(*)::int AS c FROM tickets WHERE tenant_id = $1', [T1])).rows[0].c;
      const wf = await mkWorkflow(T1, 'every 5 min', {
        nodes: [trigger('t', { triggerType: 'schedule', schedule: 'every 5 minutes' }), action('mk', 'create_ticket', { title: 'Weekly check {{scheduledAt}}', description: 'recurring', category: 'Ops', priority: 'low' })],
        edges: [edge('t', 'mk')]
      });
      const bad = await mkWorkflow(T1, 'bad cron', { nodes: [trigger('t', { triggerType: 'schedule', schedule: '99 * * * *' })], edges: [] });
      await svc.scheduler.reconcileSchedules();
      const row = (await q('SELECT * FROM workflow_schedules WHERE workflow_id = $1', [wf])).rows[0];
      expect(row).toMatchObject({ status: 'active', tenant_id: T1 });
      expect(new Date(row.next_run_at).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
      expect((await q('SELECT status, last_error FROM workflow_schedules WHERE workflow_id = $1', [bad])).rows[0]).toMatchObject({ status: 'invalid' });

      // not due -> nothing
      expect((await svc.scheduler.processSchedules()).fired).toBe(0);
      await q("UPDATE workflow_schedules SET next_run_at = NOW() - INTERVAL '1 minute' WHERE workflow_id = $1", [wf]);
      const [a, b] = [build(), build()];
      const [ra, rb] = await Promise.all([a.scheduler.processSchedules(), b.scheduler.processSchedules()]);
      expect(ra.fired + rb.fired).toBe(1); // claimed once even with two pollers
      const after = (await q('SELECT COUNT(*)::int AS c FROM tickets WHERE tenant_id = $1', [T1])).rows[0].c;
      expect(after - before).toBe(1);
      const next = (await q('SELECT * FROM workflow_schedules WHERE workflow_id = $1', [wf])).rows[0];
      expect(next.run_count).toBe(1);
      expect(next.last_status).toBe('ok');
      expect(new Date(next.next_run_at).getTime()).toBeGreaterThan(Date.now());
      const ex = (await q('SELECT status, triggered_by, tenant_id FROM workflow_executions WHERE workflow_id = $1', [wf])).rows;
      expect(ex).toEqual([{ status: 'completed', triggered_by: 'schedule', tenant_id: T1 }]);

      await q("UPDATE workflows SET status = 'inactive' WHERE id = $1", [wf]);
      await svc.scheduler.reconcileSchedules();
      expect((await q('SELECT 1 FROM workflow_schedules WHERE workflow_id = $1', [wf])).rows).toHaveLength(0);
    });

    it('a ticket filter runs the workflow per matching ticket of the tenant only, with a cooldown', async () => {
      const stale = await mkTicket(T1, { priority: 'low', category: 'SchedFilter' });
      const other = await mkTicket(T2 === T1 ? T1 : T1, { priority: 'high', category: 'SchedFilter' });
      await q("UPDATE tickets SET created_at = NOW() - INTERVAL '3 days' WHERE id = ANY($1)", [[stale, other]]);
      // T2 ticket with the same category must never be touched by a T1 workflow
      await q('INSERT INTO users (id, email, name) VALUES ($1, $2, $3)', [uuid(), `x-${n}@wf.test`, 'x']).catch(() => undefined);
      const t2Ticket = `WFT-${process.pid}-${++n}`;
      await q("INSERT INTO tickets (id, title, description, category, priority, status, created_by, tenant_id, created_at) VALUES ($1, 'other tenant', 'd', 'SchedFilter', 'low', 'open', $2, $3, NOW() - INTERVAL '3 days')", [t2Ticket, outsider, T2]);
      const wf = await mkWorkflow(T1, 'stale low', {
        nodes: [trigger('t', { triggerType: 'schedule', schedule: 'every 30 minutes', ticketFilter: { priorities: ['low'], olderThanHours: 24, category: 'SchedFilter' } }), action('tag', 'add_tags', { tags: 'stale-swept' })],
        edges: [edge('t', 'tag')]
      });
      await svc.scheduler.reconcileSchedules();
      await q("UPDATE workflow_schedules SET next_run_at = NOW() - INTERVAL '1 minute' WHERE workflow_id = $1", [wf]);
      await svc.scheduler.processSchedules();
      expect((await ticketRow(stale)).tags).toEqual(['stale-swept']);
      expect((await ticketRow(other)).tags).toEqual([]); // priority high: filtered out
      expect((await ticketRow(t2Ticket)).tags).toEqual([]); // other tenant
      // second run within the cooldown does not touch the ticket again
      await q("UPDATE tickets SET tags = '{}' WHERE id = $1", [stale]);
      await q("UPDATE workflow_schedules SET next_run_at = NOW() - INTERVAL '1 minute' WHERE workflow_id = $1", [wf]);
      await svc.scheduler.processSchedules();
      expect((await ticketRow(stale)).tags).toEqual([]);
    });
  });

  describe('new actions (real SQL)', () => {
    const run = async (ticketId, node, extraNodes = []) => {
      const wf = await mkWorkflow(T1, `a-${node.id}`, { nodes: [trigger(), node, ...extraNodes], edges: [edge('t', node.id), ...extraNodes.map((x) => edge(node.id, x.id))] });
      return svc.service.executeWorkflow(wf, { ticket: ticketId ? { id: ticketId } : undefined }, T1);
    };

    it('escalate raises priority, reassigns to the target, records the escalation level and notifies', async () => {
      notifications.length = 0;
      const ticketId = await mkTicket(T1, { priority: 'medium', assignedTo: agentB });
      const out = await run(ticketId, action('e', 'escalate', { escalateTo: manager, reason: 'SLA about to breach' }));
      expect(out.status).toBe('completed');
      const t = await ticketRow(ticketId);
      expect(t.priority).toBe('high');
      expect(t.assigned_to).toBe(manager);
      const esc = (await q('SELECT * FROM ticket_escalations WHERE ticket_id = $1', [ticketId])).rows;
      expect(esc).toHaveLength(1);
      expect(esc[0]).toMatchObject({ tenant_id: T1, from_user_id: agentB, to_user_id: manager, escalation_level: 1 });
      expect(notifications.map((x) => x.userId).sort()).toEqual([agentB, manager].sort());
      const act = (await activities(ticketId)).find((a) => a.action === 'escalated');
      expect(act.details).toMatchObject({ reason: 'SLA about to breach', from: { priority: 'medium' }, to: { priority: 'high' } });
      // second escalation -> level 2, critical
      await run(ticketId, action('e2', 'escalate', { escalateTo: manager }));
      expect((await ticketRow(ticketId)).priority).toBe('critical');
      expect((await q('SELECT MAX(escalation_level)::int AS l FROM ticket_escalations WHERE ticket_id = $1', [ticketId])).rows[0].l).toBe(2);
      // a target from another tenant is refused
      const bad = await run(await mkTicket(T1), action('e3', 'escalate', { escalateTo: outsider })).catch((e) => e);
      expect(bad.message).toMatch(/not an active member/);
    });

    it('create_ticket and create_subtask create tenant-scoped tickets with the parent link and audit both sides', async () => {
      const parent = await mkTicket(T1, { priority: 'high', category: 'Network', assignedTo: agentA });
      const out = await run(parent, action('sub', 'create_subtask', { title: 'Replace switch', assignee: 'inherit' }));
      const subId = out.result.sub.data.ticketId;
      const sub = await ticketRow(subId);
      expect(sub).toMatchObject({ tenant_id: T1, priority: 'high', category: 'Network', assigned_to: agentA, status: 'open', created_by: owner });
      expect((await q('SELECT source_ticket_id, target_ticket_id, link_type, tenant_id FROM ticket_links WHERE target_ticket_id = $1', [subId])).rows).toEqual([{ source_ticket_id: parent, target_ticket_id: subId, link_type: 'parent', tenant_id: T1 }]);
      expect((await activities(subId)).map((a) => a.action)).toContain('created');
      expect((await activities(parent)).find((a) => a.action === 'subtask_created').details.childTicketId).toBe(subId);

      const o2 = await run(null, action('mk', 'create_ticket', { title: 'Follow up', description: 'x', category: 'Ops', priority: 'low', tags: 'a, b', assignee: agentB, team: 'Support' }));
      const created = await ticketRow(o2.result.mk.data.ticketId);
      expect(created).toMatchObject({ tenant_id: T1, assigned_to: agentB, team_id: team, tags: ['a', 'b'], priority: 'low' });

      // sub-task needs a ticket; parent from another tenant is refused
      await expect(run(null, action('sub2', 'create_subtask', { title: 'x' }))).rejects.toThrow(/needs a ticket/);
      await expect(run(null, action('mk2', 'create_ticket', { title: 'x', parentTicketId: (await q("SELECT id FROM tickets WHERE tenant_id = $1 LIMIT 1", [T2])).rows[0]?.id || 'NOPE-1' }))).rejects.toThrow(/not found in this tenant/);
    });

    it('assign_team: round robin rotates over the team, least_busy picks the lightest agent, skill_based matches skills, manager/queue work', async () => {
      const picks = [];
      for (let i = 0; i < 4; i++) {
        const id = await mkTicket(T1);
        await run(id, action('rr', 'assign_team', { team: 'Support', strategy: 'round_robin' }));
        const t = await ticketRow(id);
        expect(t.team_id).toBe(team);
        picks.push(t.assigned_to);
      }
      expect(new Set(picks)).toEqual(new Set([agentA, agentB]));
      expect(picks[0]).not.toBe(picks[1]);
      expect(picks[0]).toBe(picks[2]);

      // load agent B with open tickets -> least busy is A
      for (let i = 0; i < 3; i++) await mkTicket(T1, { assignedTo: agentB });
      const lb = await mkTicket(T1);
      await run(lb, action('lb', 'assign_team', { team: team, strategy: 'least_busy' }));
      expect((await ticketRow(lb)).assigned_to).toBe(agentA);

      const sk = await mkTicket(T1, { category: 'printers' });
      await run(sk, action('sk', 'assign', { assignmentType: 'skill_based', team: 'Support' }));
      expect((await ticketRow(sk)).assigned_to).toBe(agentB); // B has the printers skill although A is less busy
      const sk2 = await mkTicket(T1, { category: 'quantum' });
      await expect(run(sk2, action('sk2', 'assign', { assignmentType: 'skill_based', skills: 'quantum' }))).rejects.toThrow(/No agent .* has any of the skills/);

      const mg = await mkTicket(T1);
      await run(mg, action('mg', 'assign_team', { team: 'Support', strategy: 'manager' }));
      expect((await ticketRow(mg)).assigned_to).toBe(manager);
      const q1 = await mkTicket(T1);
      await run(q1, action('q', 'assign_team', { team: 'Support', strategy: 'queue' }));
      expect(await ticketRow(q1)).toMatchObject({ team_id: team, assigned_to: null });

      // tenant isolation: the team of another tenant is not visible
      const other = uuid();
      await q('INSERT INTO teams (id, tenant_id, name) VALUES ($1, $2, $3)', [other, T2, 'OtherTeam']);
      await expect(run(await mkTicket(T1), action('x', 'assign_team', { team: other }))).rejects.toThrow(/does not exist in this tenant/);
      // round robin without a team uses the whole tenant and stays inside it
      const rr = await mkTicket(T1);
      await run(rr, action('rr2', 'round_robin', {}));
      expect([agentA, agentB, manager, owner]).toContain((await ticketRow(rr)).assigned_to);
    });

    it('set_sla applies a policy (tickets.sla_policy_id + due time from the SLA engine) and refuses policies the SLA service would not keep', async () => {
      const goldName = `Gold ${crypto.randomUUID().slice(0, 8)}`;
      const gold = (await q(
        `INSERT INTO sla_policies (tenant_id, name, priority, first_response_time, response_time, resolution_time, is_active, business_hours_only) VALUES ($1, $2, 'high', 30, 60, 240, true, false) RETURNING id`,
        [T1, goldName]
      )).rows[0];
      const lowPolicy = (await q(
        `INSERT INTO sla_policies (tenant_id, name, priority, first_response_time, response_time, resolution_time, is_active, business_hours_only) VALUES ($1, $2, 'low', 60, 60, 600, true, false) RETURNING id`,
        [T1, `Bronze ${n}`]
      )).rows[0];
      const foreign = (await q(
        `INSERT INTO sla_policies (tenant_id, name, first_response_time, response_time, resolution_time, is_active) VALUES ($1, $2, 1, 1, 1, true) RETURNING id`,
        [T2, `Foreign ${n}`]
      )).rows[0];
      const ticketId = await mkTicket(T1, { priority: 'high' });
      const out = await run(ticketId, action('sla', 'set_sla', { policyId: gold.id }));
      const t = await ticketRow(ticketId);
      expect(t.sla_policy_id).toBe(gold.id);
      expect(new Date(t.sla_due_at).getTime() - new Date(t.created_at).getTime()).toBe(240 * 60_000); // 24x7 calendar
      expect(new Date(t.sla_first_response_due_at).getTime() - new Date(t.created_at).getTime()).toBe(30 * 60_000);
      expect(out.result.sla.data.alreadyApplied).toBe(false);
      expect((await activities(ticketId)).map((a) => a.action)).toContain('sla_policy_set');
      // automatic selection picks the policy sla-service would pick, and re-applying is idempotent
      const t2 = await mkTicket(T1, { priority: 'high' });
      await run(t2, action('sla2', 'set_sla', { auto: true }));
      expect((await ticketRow(t2)).sla_policy_id).toBe(gold.id);
      const again = await run(ticketId, action('sla3', 'set_sla', { policyName: goldName }));
      expect(again.result.sla3.data.alreadyApplied).toBe(true);
      // a policy for another priority would be replaced by sla-service on its next run -> refused with an explanation
      await expect(run(ticketId, action('sla4', 'set_sla', { policyId: lowPolicy.id }))).rejects.toThrow(/does not apply to a high/);
      // another tenant's policy does not exist for this tenant
      await expect(run(await mkTicket(T1), action('sla5', 'set_sla', { policyId: foreign.id }))).rejects.toThrow(/does not exist/);
    });

    it('cmdb_link links a configuration item once (idempotent), tenant scoped, with an activity', async () => {
      const ciId = uuid();
      await q("INSERT INTO configuration_items (id, tenant_id, name, type) VALUES ($1, $2, $3, 'server')", [ciId, T1, `srv-${ciId.slice(0, 6)}`]);
      const ciName = (await q('SELECT name FROM configuration_items WHERE id = $1', [ciId])).rows[0].name;
      const foreignCi = uuid();
      await q("INSERT INTO configuration_items (id, tenant_id, name, type) VALUES ($1, $2, $3, 'server')", [foreignCi, T2, `foreign-${foreignCi.slice(0, 6)}`]);
      const ticketId = await mkTicket(T1);
      const o1 = await run(ticketId, action('ci', 'cmdb_link', { ciName, linkType: 'affected' }));
      expect(o1.result.ci.data.alreadyLinked).toBe(false);
      const o2 = await run(ticketId, action('ci', 'cmdb_link', { ciId }));
      expect(o2.result.ci.data.alreadyLinked).toBe(true);
      expect((await q('SELECT COUNT(*)::int AS c FROM ticket_ci_links WHERE ticket_id = $1', [ticketId])).rows[0].c).toBe(1);
      expect((await activities(ticketId)).filter((a) => a.action === 'ci_linked')).toHaveLength(1);
      await expect(run(ticketId, action('ci2', 'cmdb_link', { ciId: foreignCi }))).rejects.toThrow(/does not exist in this tenant/);
    });

    it('kb_search attaches published articles of the tenant as an internal comment', async () => {
      await q(`CREATE TABLE IF NOT EXISTS kb_articles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL, title VARCHAR(500) NOT NULL, content TEXT NOT NULL, summary TEXT,
        category_id UUID, author_id UUID NOT NULL, author_name VARCHAR(255) NOT NULL, status VARCHAR(20) DEFAULT 'draft', tags TEXT[], version INTEGER DEFAULT 1,
        view_count INTEGER DEFAULT 0, helpful_count INTEGER DEFAULT 0, not_helpful_count INTEGER DEFAULT 0, published_at TIMESTAMP, metadata JSONB DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
      const word = `zorblax${n}`;
      await q("INSERT INTO kb_articles (tenant_id, title, content, summary, author_id, author_name, status, tags) VALUES ($1, $2, 'how to fix', 'Fix it', $3, 'o', 'published', '{}')", [T1, `Fixing ${word}`, owner]);
      await q("INSERT INTO kb_articles (tenant_id, title, content, author_id, author_name, status, tags) VALUES ($1, $2, 'draft text', $3, 'o', 'draft', '{}')", [T1, `Draft ${word}`, owner]);
      await q("INSERT INTO kb_articles (tenant_id, title, content, author_id, author_name, status, tags) VALUES ($1, $2, 'x', $3, 'o', 'published', '{}')", [T2, `Foreign ${word}`, outsider]);
      const ticketId = await mkTicket(T1, { title: `${word} is broken` });
      const out = await run(ticketId, action('kb', 'kb_search', { query: '{{ticket.title}}' }));
      expect(out.result.kb.data.count).toBe(1);
      expect(out.result.kb.data.attached).toBe(true);
      const c = (await q('SELECT content, user_id FROM comments WHERE ticket_id = $1', [ticketId])).rows;
      expect(c).toHaveLength(1);
      expect(c[0].content).toMatch(/Fixing zorblax/);
      expect(c[0].content).not.toMatch(/Foreign|Draft/);
      const none = await run(await mkTicket(T1), action('kb2', 'kb_search', { query: 'nothingmatchesthis' }));
      expect(none.result.kb2.data.count).toBe(0);
    });

    it('send_sms goes through the integration client and validates numbers', async () => {
      sms.length = 0;
      const ticketId = await mkTicket(T1);
      await run(ticketId, action('sms', 'send_sms', { to: '+15551234567, +4915112345678', message: 'Ticket {{ticket.title}}' }));
      expect(sms).toEqual([
        { tenantId: T1, to: '+15551234567', message: 'Ticket Printer on fire' },
        { tenantId: T1, to: '+4915112345678', message: 'Ticket Printer on fire' }
      ]);
      await expect(run(ticketId, action('sms2', 'send_sms', { to: '0176123', message: 'x' }))).rejects.toThrow(/international phone number/);
    });
  });

  describe('dry run (test run)', () => {
    const counts = async () => (await q(
      `SELECT (SELECT COUNT(*) FROM tickets WHERE tenant_id = $1) AS tickets, (SELECT COUNT(*) FROM ticket_activities) AS acts,
              (SELECT COUNT(*) FROM comments) AS comments, (SELECT COUNT(*) FROM workflow_executions) AS execs, (SELECT COUNT(*) FROM workflow_waits) AS waits,
              (SELECT COUNT(*) FROM workflow_approvals) AS approvals, (SELECT COUNT(*) FROM ticket_escalations) AS escalations, (SELECT COUNT(*) FROM sla_metrics) AS sla`, [T1]
    )).rows[0];

    it('reports what every node WOULD do against a real ticket without writing anything or sending anything', async () => {
      notifications.length = 0; sms.length = 0;
      const ticketId = await mkTicket(T1, { priority: 'low', assignedTo: agentB });
      const def = {
        nodes: [
          trigger(),
          action('pr', 'set_priority', { priority: 'high' }),
          cond('c', { conditionType: 'field_comparison', field: 'priority', operator: 'equals', value: 'high' }),
          action('esc', 'escalate', { escalateTo: manager }),
          action('mk', 'create_subtask', { title: 'Follow up' }),
          action('team', 'assign_team', { team: 'Support', strategy: 'round_robin' }),
          action('w', 'wait', { duration: 2, unit: 'days' }),
          action('ap', 'approval_request', { approvers: [agentA] }),
          action('sms', 'send_sms', { to: '+15551234567', message: 'hi' }),
          action('note', 'send_notification', { recipients: [agentA], message: 'hello' }),
          action('cm', 'add_comment', { comment: 'hi' }),
          action('never', 'add_tags', { tags: 'never' })
        ],
        edges: [edge('t', 'pr'), edge('pr', 'c'), edge('c', 'esc', 'true'), edge('c', 'never', 'false'), edge('esc', 'mk'), edge('mk', 'team'), edge('team', 'w'), edge('w', 'ap'), edge('ap', 'sms'), edge('sms', 'note'), edge('note', 'cm')]
      };
      const before = await counts();
      const beforeTicket = await ticketRow(ticketId);
      const out = await svc.service.testWorkflow({ tenantId: T1, userId: owner, definition: def, ticketId });
      expect(out.success).toBe(true);
      expect(out.ticketSource).toBe('ticket');
      const byId = Object.fromEntries(out.steps.map((s) => [s.nodeId, s]));
      expect(byId.pr.message).toMatch(/^Test run:|Priority changed/);
      expect(byId.esc.message).toMatch(/would escalate/);
      expect(byId.mk.message).toMatch(/would create sub-task/);
      expect(byId.team.message).toMatch(/would assign via round robin/);
      expect(byId.w.message).toMatch(/would wait/);
      expect(byId.ap.message).toMatch(/would ask 1 approver/);
      expect(byId.sms.message).toMatch(/would send an SMS/);
      expect(byId.note.message).toMatch(/would notify/);
      expect(byId.cm.message).toMatch(/would add a comment/);
      expect(byId.never.status).toBe('skipped');
      // the simulated ticket flowed through: priority changed by the first node, escalated one level, reassigned
      expect(out.ticketChanges.priority.to).toBe('critical');
      expect(out.ticketChanges.team_id.to).toBe(team);

      expect(await counts()).toEqual(before);
      expect(await ticketRow(beforeTicket.id)).toEqual(beforeTicket);
      expect(notifications).toHaveLength(0);
      expect(sms).toHaveLength(0);
    });

    it('works on an unsaved definition with a sample ticket, validates sample fields, reports failures and unsupported actions', async () => {
      const def = { nodes: [trigger(), cond('c', { conditionType: 'simple', condition: 'ticket.priority == "critical"' }), action('a', 'set_status', { status: 'resolved' })], edges: [edge('t', 'c'), edge('c', 'a', 'true')] };
      const before = await counts();
      const hit = await svc.service.testWorkflow({ tenantId: T1, userId: owner, definition: def, sampleTicket: { priority: 'critical' } });
      expect(hit.success).toBe(true);
      expect(hit.ticketSource).toBe('sample');
      expect(hit.ticketChanges.status).toEqual({ from: 'open', to: 'resolved' });
      const miss = await svc.service.testWorkflow({ tenantId: T1, userId: owner, definition: def, sampleTicket: { priority: 'low' } });
      expect(miss.steps.find((s) => s.nodeId === 'a').status).toBe('skipped');
      await expect(svc.service.testWorkflow({ tenantId: T1, userId: owner, definition: def, sampleTicket: { priority: 'urgent' } })).rejects.toThrow(/priority must be one of/);

      const bad = await svc.service.testWorkflow({ tenantId: T1, userId: owner, definition: { nodes: [trigger(), action('x', 'do_nothing_useful')], edges: [edge('t', 'x')] }, sampleTicket: {} });
      expect(bad.success).toBe(false);
      expect(bad.failedNodeId).toBe('x');
      expect(bad.issues[0]).toMatchObject({ nodeId: 'x', level: 'error' });
      expect(bad.error).toMatch(/Unknown action type/);

      // a ticket of another tenant is "not found", never simulated
      const foreign = `WFT-${process.pid}-${++n}`;
      await q("INSERT INTO tickets (id, title, description, category, priority, status, created_by, tenant_id) VALUES ($1, 't', 'd', 'c', 'low', 'open', $2, $3)", [foreign, outsider, T2]);
      expect(await svc.service.testWorkflow({ tenantId: T1, userId: owner, definition: def, ticketId: foreign })).toEqual({ notFound: 'ticket' });
      expect(await counts()).toEqual(before);
    });

    it('a time_based condition that waits and approvals continue as if resolved in a test run (approvalDecision rejected stops the branch)', async () => {
      const def = {
        nodes: [trigger(), action('ap', 'approval_request', { approvers: [agentA], onReject: 'stop' }), action('after', 'add_tags', { tags: 'x' })],
        edges: [edge('t', 'ap'), edge('ap', 'after')]
      };
      const ok = await svc.service.testWorkflow({ tenantId: T1, userId: owner, definition: def, sampleTicket: {}, approvalDecision: 'approved' });
      expect(ok.steps.find((s) => s.nodeId === 'after').status).toBe('would_run');
      const rejected = await svc.service.testWorkflow({ tenantId: T1, userId: owner, definition: def, sampleTicket: {}, approvalDecision: 'rejected' });
      expect(rejected.steps.find((s) => s.nodeId === 'after').status).toBe('skipped');
    });
  });
});
