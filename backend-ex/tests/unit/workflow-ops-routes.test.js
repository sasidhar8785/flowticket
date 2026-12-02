import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createOpsRouter } from '../../microservices/workflow-service/workflowOpsRoutes.js';
import { createApprovals, ApprovalError } from '../../microservices/workflow-service/workflowApprovals.js';

const T1 = '10000000-0000-0000-0000-000000000001';
const U1 = '20000000-0000-0000-0000-000000000001';
const EXEC = '30000000-0000-0000-0000-000000000001';
const WF = '40000000-0000-0000-0000-000000000001';
const APPROVAL = '50000000-0000-0000-0000-000000000001';

function build({ role = 'agent', rows = {}, service = {}, approvals = {} } = {}) {
  const queries = [];
  const db = {
    async query(sql, params) {
      const t = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: t, params });
      for (const [re, r] of Object.entries(rows)) if (new RegExp(re).test(t)) return { rows: typeof r === 'function' ? r(params) : r };
      return { rows: [] };
    }
  };
  const svc = {
    cancelExecution: vi.fn(async () => ({ ok: true })),
    testWorkflow: vi.fn(async () => ({ success: true, status: 'completed', steps: [] })),
    ...service
  };
  const appr = {
    list: vi.fn(async () => []),
    decide: vi.fn(async () => ({ id: APPROVAL, status: 'approved' })),
    toDto: (a) => ({ id: a.id }),
    ...approvals
  };
  const scheduler = { tick: vi.fn(async () => ({})) };
  const authenticateToken = (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ success: false, error: 'no token' });
    req.user = { id: U1, tenantId: T1, role };
    next();
  };
  const app = express();
  app.use(express.json());
  app.use(createOpsRouter({ db, service: svc, approvals: appr, scheduler, authenticateToken, log: { error() {} } }));
  return { app, queries, svc, appr, scheduler };
}
const auth = { Authorization: 'Bearer x' };

describe('workflow ops routes', () => {
  it('require authentication', async () => {
    const { app } = build();
    for (const [m, p] of [['get', '/executions'], ['get', `/executions/${EXEC}`], ['post', `/executions/${EXEC}/cancel`], ['post', '/workflows/test'], ['get', '/workflows/approvals'], ['post', `/workflows/approvals/${APPROVAL}/decision`], ['get', '/workflows/schedules']]) {
      expect((await request(app)[m](p)).status, `${m} ${p}`).toBe(401);
    }
  });

  it('GET /executions is scoped to the caller tenant and validates filters', async () => {
    const { app, queries } = build({ rows: { 'FROM workflow_executions we': [{ id: EXEC, workflow_id: WF, workflow_name: 'W', status: 'waiting', executed_at: new Date('2026-12-04T10:00:00Z'), completed_at: null, resume_at: new Date('2026-12-05T10:00:00Z'), pending_approvals: 1 }] } });
    const res = await request(app).get(`/executions?workflowId=${WF}&status=waiting&timeFilter=24h&limit=500`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ id: EXEC, status: 'waiting', canCancel: true, pendingApprovals: 1, resumeAt: '2026-12-05T10:00:00.000Z' });
    const q = queries[0];
    expect(q.sql).toMatch(/w\.tenant_id = \$1/);
    expect(q.params[0]).toBe(T1);
    expect(q.params).toEqual(expect.arrayContaining([WF, 'waiting', 24, 100, 0]));
    expect((await request(app).get('/executions?workflowId=nope').set(auth)).status).toBe(400);
    expect((await request(app).get('/executions?status=exploded').set(auth)).status).toBe(400);
    expect((await request(app).get('/executions?timeFilter=1y').set(auth)).status).toBe(400);
  });

  it('GET /executions/:id returns steps with node labels, waits and approvals - 404 for other tenants', async () => {
    const definition = { nodes: [{ id: 'n1', type: 'action', data: { label: 'Escalate ticket' } }] };
    const { app, queries } = build({ rows: {
      'FROM workflow_executions we JOIN workflows w': (p) => (p[1] === T1 ? [{ id: EXEC, workflow_id: WF, workflow_name: 'W', status: 'waiting', executed_at: new Date(), completed_at: null, definition, ticket_id: 'T-1', context: {} }] : []),
      'FROM workflow_execution_logs': [{ id: 'l1', node_id: 'n1', node_type: 'action', status: 'success', output_data: { a: 1 }, error_message: null, message: 'done', duration_ms: 12, timestamp: new Date() }, { id: 'l2', node_id: 'n1', node_type: 'action', status: 'error', output_data: {}, error_message: 'boom', timestamp: new Date() }],
      'FROM workflow_waits': [{ id: 'w1', node_id: 'n1', wait_type: 'delay', resume_at: new Date(), status: 'waiting', attempts: 0, payload: { message: 'Waiting 2h' }, created_at: new Date() }],
      'FROM workflow_approvals a': [{ id: APPROVAL }]
    } });
    const res = await request(app).get(`/executions/${EXEC}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.executionSteps.map((s) => [s.stepName, s.status])).toEqual([['Escalate ticket', 'completed'], ['Escalate ticket', 'failed']]);
    expect(res.body.waits[0]).toMatchObject({ nodeName: 'Escalate ticket', type: 'delay', message: 'Waiting 2h' });
    expect(res.body.approvals).toEqual([{ id: APPROVAL }]);
    expect(res.body.canCancel).toBe(true);
    for (const q of queries.filter((x) => /workflow_waits|workflow_approvals/.test(x.sql))) expect(q.params).toContain(T1);
    expect((await request(app).get('/executions/not-a-uuid').set(auth)).status).toBe(400);
    const none = build();
    expect((await request(none.app).get(`/executions/${EXEC}`).set(auth)).status).toBe(404);
  });

  it('POST /executions/:id/cancel maps outcomes (200, 404, 409) and blocks viewers', async () => {
    const ok = build();
    const res = await request(ok.app).post(`/executions/${EXEC}/cancel`).set(auth).send({ reason: 'not needed' });
    expect(res.status).toBe(200);
    expect(ok.svc.cancelExecution).toHaveBeenCalledWith({ tenantId: T1, executionId: EXEC, userId: U1, reason: 'not needed' });
    const missing = build({ service: { cancelExecution: async () => ({ ok: false, reason: 'not_found' }) } });
    expect((await request(missing.app).post(`/executions/${EXEC}/cancel`).set(auth)).status).toBe(404);
    const done = build({ service: { cancelExecution: async () => ({ ok: false, reason: 'not_cancellable', status: 'completed' }) } });
    const r409 = await request(done.app).post(`/executions/${EXEC}/cancel`).set(auth);
    expect(r409.status).toBe(409);
    expect(r409.body.error).toMatch(/already completed/);
    const viewer = build({ role: 'viewer' });
    expect((await request(viewer.app).post(`/executions/${EXEC}/cancel`).set(auth)).status).toBe(403);
    expect(viewer.svc.cancelExecution).not.toHaveBeenCalled();
    expect((await request(ok.app).post('/executions/zzz/cancel').set(auth)).status).toBe(400);
  });

  it('POST /workflows/test validates the body and returns the dry run; /workflows/:id/test maps unknown workflow/ticket to 404', async () => {
    const { app, svc } = build();
    expect((await request(app).post('/workflows/test').set(auth).send({})).status).toBe(400);
    expect((await request(app).post('/workflows/test').set(auth).send({ definition: { nodes: [] }, ticketId: 5 })).status).toBe(400);
    expect((await request(app).post('/workflows/test').set(auth).send({ definition: { nodes: [] }, sampleTicket: [1] })).status).toBe(400);
    expect((await request(app).post('/workflows/test').set(auth).send({ definition: { nodes: [] }, samplePayload: [1] })).status).toBe(400);
    const withPayload = await request(app).post('/workflows/test').set(auth).send({ definition: { nodes: [{ id: 't', type: 'trigger' }] }, samplePayload: { customer: 'x' } });
    expect(withPayload.status).toBe(200);
    expect(svc.testWorkflow).toHaveBeenLastCalledWith(expect.objectContaining({ samplePayload: { customer: 'x' } }));
    const ok = await request(app).post('/workflows/test').set(auth).send({ definition: { nodes: [{ id: 't', type: 'trigger' }] }, sampleTicket: { priority: 'high' }, approvalDecision: 'rejected' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('completed');
    expect(svc.testWorkflow).toHaveBeenCalledWith(expect.objectContaining({ tenantId: T1, userId: U1, workflowId: undefined, sampleTicket: { priority: 'high' }, approvalDecision: 'rejected' }));
    expect((await request(app).post('/workflows/not-a-uuid/test').set(auth).send({})).status).toBe(400);
    const saved = await request(app).post(`/workflows/${WF}/test`).set(auth).send({});
    expect(saved.status).toBe(200);
    expect(svc.testWorkflow).toHaveBeenLastCalledWith(expect.objectContaining({ workflowId: WF, tenantId: T1 }));
    const nf = build({ service: { testWorkflow: async () => ({ notFound: 'ticket' }) } });
    const r404 = await request(nf.app).post(`/workflows/${WF}/test`).set(auth).send({ ticketId: 'T-9' });
    expect(r404.status).toBe(404);
    expect(r404.body.error).toBe('Ticket not found');
    const bad = build({ service: { testWorkflow: async () => { throw Object.assign(new Error('Sample ticket priority must be one of: low'), { statusCode: 400 }); } } });
    expect((await request(bad.app).post('/workflows/test').set(auth).send({ definition: { nodes: [] }, sampleTicket: { priority: 'x' } })).status).toBe(400);
    expect((await request(build({ role: 'viewer' }).app).post('/workflows/test').set(auth).send({ definition: { nodes: [] } })).status).toBe(403);
  });

  it('approvals: list is scoped, decision errors map to HTTP codes and a successful decision nudges the scheduler', async () => {
    const { app, appr, scheduler } = build();
    expect((await request(app).get('/workflows/approvals?status=bogus').set(auth)).status).toBe(400);
    expect((await request(app).get('/workflows/approvals').set(auth)).status).toBe(200);
    expect(appr.list).toHaveBeenCalledWith(expect.objectContaining({ tenantId: T1, userId: U1, role: 'agent', status: 'pending' }));

    const res = await request(app).post(`/workflows/approvals/${APPROVAL}/decision`).set(auth).send({ decision: 'approved', comment: 'fine' });
    expect(res.status).toBe(200);
    expect(appr.decide).toHaveBeenCalledWith({ tenantId: T1, approvalId: APPROVAL, userId: U1, role: 'agent', decision: 'approved', comment: 'fine' });
    expect(scheduler.tick).toHaveBeenCalled();
    expect((await request(app).post('/workflows/approvals/xyz/decision').set(auth).send({ decision: 'approved' })).status).toBe(400);
    for (const [status, code] of [[403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [409, 'NOT_PENDING'], [400, 'INVALID_DECISION']]) {
      const e = build({ approvals: { decide: async () => { throw new ApprovalError('nope', status, code); } } });
      const r = await request(e.app).post(`/workflows/approvals/${APPROVAL}/decision`).set(auth).send({ decision: 'approved' });
      expect(r.status).toBe(status);
      expect(r.body.code).toBe(code);
      expect(e.scheduler.tick).not.toHaveBeenCalled();
    }
  });

  it('GET /workflows/schedules is tenant scoped', async () => {
    const { app, queries } = build({ rows: { 'FROM workflow_schedules s': [{ workflow_id: WF, name: 'W', spec: { kind: 'interval', everyMinutes: 5 }, status: 'active', next_run_at: new Date('2026-12-05T10:00:00Z'), last_run_at: null, last_status: null, last_error: null, run_count: 0 }] } });
    const res = await request(app).get('/workflows/schedules').set(auth);
    expect(res.body.data[0]).toMatchObject({ workflowId: WF, schedule: { kind: 'interval' }, nextRunAt: '2026-12-05T10:00:00.000Z' });
    expect(queries[0].params).toEqual([T1]);
    expect(queries[0].sql).toMatch(/w\.tenant_id = \$1 AND|tenant_id = \$1/);
  });
});

describe('approvals module (permissions)', () => {
  function fakeApprovalDb(row) {
    const log = [];
    const client = {
      async query(sql, params) {
        const t = sql.replace(/\s+/g, ' ').trim();
        log.push({ sql: t, params });
        if (/^SELECT \* FROM workflow_approvals/.test(t)) return { rows: params[1] === T1 && row ? [row] : [] };
        if (/^UPDATE workflow_approvals SET status/.test(t)) return { rows: [{ ...row, status: params[2], decision_comment: params[4], decided_by: params[3] }] };
        return { rows: [], rowCount: 1 };
      },
      release() {}
    };
    return { connect: async () => client, query: client.query, log };
  }
  const pending = { id: APPROVAL, tenant_id: T1, status: 'pending', approver_ids: [U1], execution_id: EXEC, workflow_id: WF, node_id: 'n1', ticket_id: 'T-1' };

  it('only a listed approver or a tenant admin may decide, once, inside the tenant; the wait is made due in the same transaction', async () => {
    const db = fakeApprovalDb(pending);
    const approvals = createApprovals({ db });
    const d = await approvals.decide({ tenantId: T1, approvalId: APPROVAL, userId: U1, role: 'agent', decision: 'approved', comment: ' ok ' });
    expect(d).toMatchObject({ status: 'approved', decisionComment: 'ok' });
    const sqls = db.log.map((l) => l.sql);
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls.some((s) => /^UPDATE workflow_waits SET resume_at = NOW\(\)/.test(s))).toBe(true);
    expect(sqls.some((s) => /^INSERT INTO ticket_activities/.test(s))).toBe(true);
    expect(sqls.at(-1)).toBe('COMMIT');
    await expect(approvals.decide({ tenantId: T1, approvalId: APPROVAL, userId: 'someone-else', role: 'agent', decision: 'approved' })).rejects.toMatchObject({ status: 403 });
    await expect(approvals.decide({ tenantId: T1, approvalId: APPROVAL, userId: 'admin', role: 'tenant_admin', decision: 'rejected' })).resolves.toMatchObject({ status: 'rejected' });
    await expect(approvals.decide({ tenantId: '10000000-0000-0000-0000-0000000000ff', approvalId: APPROVAL, userId: U1, role: 'global_admin', decision: 'approved' })).rejects.toMatchObject({ status: 404 });
    await expect(approvals.decide({ tenantId: T1, approvalId: APPROVAL, userId: U1, role: 'agent', decision: 'perhaps' })).rejects.toMatchObject({ status: 400 });
    const decided = createApprovals({ db: fakeApprovalDb({ ...pending, status: 'approved' }) });
    await expect(decided.decide({ tenantId: T1, approvalId: APPROVAL, userId: U1, role: 'agent', decision: 'rejected' })).rejects.toMatchObject({ status: 409 });
    expect(db.log.filter((l) => l.sql === 'ROLLBACK').length).toBeGreaterThan(0);
  });
});
