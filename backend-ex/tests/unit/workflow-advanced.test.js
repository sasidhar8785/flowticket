import { describe, it, expect, vi } from 'vitest';
import { createActionRunner, ActionError, UNSUPPORTED_ACTIONS, ACTION_ALIASES } from '../../microservices/workflow-service/workflowActions.js';
import { createNodeExecutors, runGraph, ExecutionCancelledError } from '../../microservices/workflow-service/workflowRunner.js';
import { lintDefinition, buildScheduledTicketQuery } from '../../microservices/workflow-service/workflowExecutionService.js';
import { scheduleFromDefinition } from '../../microservices/workflow-service/workflowScheduler.js';

const T1 = '10000000-0000-0000-0000-000000000001';
const T2 = '10000000-0000-0000-0000-000000000002';
const OWNER = '20000000-0000-0000-0000-000000000009';
const ALICE = '20000000-0000-0000-0000-000000000001';
const BOB = '20000000-0000-0000-0000-000000000002';
const MANAGER = '20000000-0000-0000-0000-000000000003';
const TEAM = '30000000-0000-0000-0000-000000000001';
const POLICY = '40000000-0000-0000-0000-000000000001';
const CI = '50000000-0000-0000-0000-000000000001';

/** Scripted stand-in for pg: handlers are [regex, fn(params) -> rows | {rows,rowCount}] matched on the normalised SQL. */
function scriptedDb(state) {
  const log = [];
  const handlers = [
    [/^SELECT id, status, priority, assigned_to, category, due_date, tags, team_id FROM tickets WHERE id = \$1 AND tenant_id = \$2 FOR UPDATE$/, (p) => {
      const t = state.tickets.get(p[0]);
      return t && t.tenant_id === p[1] ? [{ ...t }] : [];
    }],
    [/^UPDATE tickets SET (.+), updated_at = NOW\(\) WHERE id = \$(\d+) AND tenant_id = \$(\d+) RETURNING \*$/, (p, sql) => {
      const m = /^UPDATE tickets SET (.+), updated_at = NOW\(\) WHERE id = \$(\d+) AND tenant_id = \$(\d+)/.exec(sql);
      const t = state.tickets.get(p[m[2] - 1]);
      if (!t || t.tenant_id !== p[m[3] - 1]) return [];
      for (const part of m[1].split(', ')) { const [col, ph] = part.split(' = '); t[col] = p[Number(ph.slice(1)) - 1]; }
      return [{ ...t }];
    }],
    [/^INSERT INTO ticket_activities/, (p) => {
      const t = state.tickets.get(p[0]);
      if (!t || t.tenant_id !== p[1]) return { rows: [], rowCount: 0 };
      state.activities.push({ ticket_id: p[0], user_id: p[2], action: p[3], details: JSON.parse(p[4]) });
      return { rows: [], rowCount: 1 };
    }],
    [/FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = \$1 AND COALESCE\(m.is_active, true\) AND COALESCE\(u.is_active, true\) AND \(u.id::text = \$2/, (p) =>
      state.users.filter((u) => u.tenants.includes(p[0]) && (u.id === p[1] || u.email.toLowerCase() === String(p[1]).toLowerCase()))],
    [/^SELECT id, name, manager_id FROM teams WHERE tenant_id = \$1 AND \(id::text = \$2 OR LOWER\(name\) = LOWER\(\$2\)\) LIMIT 2$/, (p) =>
      state.teams.filter((t) => t.tenant_id === p[0] && (t.id === p[1] || t.name.toLowerCase() === String(p[1]).toLowerCase()))],
    [/SELECT u.id, u.name, u.skills, COUNT\(t.id\)::int AS open_count/, (p) =>
      state.users.filter((u) => u.tenants.includes(p[0]) && u.role !== 'viewer' && (p[1] ? u.team_id === p[1] : true))
        .map((u) => ({ id: u.id, name: u.name, skills: u.skills || null, open_count: u.open || 0 }))],
    [/^SELECT u.id FROM users u JOIN tenant_memberships m ON m.user_id = u.id LEFT JOIN tickets t/, (p) =>
      state.users.filter((u) => u.tenants.includes(p[0]) && ['agent', 'tenant_admin'].includes(u.role)).sort((a, b) => (a.open || 0) - (b.open || 0)).slice(0, 1).map((u) => ({ id: u.id }))],
    [/^INSERT INTO workflow_assignment_cursors/, () => ({ rows: [], rowCount: 1 })],
    [/^SELECT last_user_id FROM workflow_assignment_cursors/, (p) => (state.cursors[`${p[0]}|${p[1]}`] ? [{ last_user_id: state.cursors[`${p[0]}|${p[1]}`] }] : [])],
    [/^UPDATE workflow_assignment_cursors SET last_user_id = \$3/, (p) => { state.cursors[`${p[0]}|${p[1]}`] = p[2]; return { rows: [], rowCount: 1 }; }],
    [/^SELECT COALESCE\(MAX\(escalation_level\), 0\) \+ 1 AS level FROM ticket_escalations/, () => [{ level: state.escalations.length + 1 }]],
    [/^INSERT INTO ticket_escalations/, (p) => { state.escalations.push({ ticket_id: p[0], tenant_id: p[1], from: p[2], to: p[3], level: p[4], reason: p[5] }); return { rows: [], rowCount: 1 }; }],
    [/^SELECT COALESCE\(MAX\(SUBSTRING/, () => [{ max_number: state.maxTicket }]],
    [/^INSERT INTO tickets \(id, title/, (p) => {
      state.maxTicket += 1;
      const row = { id: p[0], title: p[1], description: p[2], category: p[3], priority: p[4], status: 'open', created_by: p[5], assigned_to: p[6], tenant_id: p[7], tags: p[8], due_date: p[9], team_id: p[10] };
      state.tickets.set(row.id, row);
      state.created.push(row);
      return [row];
    }],
    [/^INSERT INTO ticket_links/, (p) => { state.links.push({ tenant_id: p[0], source: p[1], target: p[2], created_by: p[3] }); return { rows: [], rowCount: 1 }; }],
    [/^SELECT id, title, category, priority, assigned_to FROM tickets WHERE id = \$1 AND tenant_id = \$2$/, (p) => {
      const t = state.tickets.get(p[0]);
      return t && t.tenant_id === p[1] ? [t] : [];
    }],
    [/^SELECT source_ticket_id FROM ticket_links/, (p) => { const l = state.links.find((x) => x.tenant_id === p[0] && x.target === p[1]); return l ? [{ source_ticket_id: l.source }] : []; }],
    [/^INSERT INTO workflow_approvals/, (p) => { state.approvals.push({ tenant_id: p[0], execution_id: p[1], workflow_id: p[2], node_id: p[3], ticket_id: p[4], title: p[5], approvers: p[7], role: p[8], expires: p[9], on_timeout: p[10], on_reject: p[11] }); return [{ id: 'approval-1' }]; }],
    [/FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = \$1 AND m.role::text IN \('tenant_admin'\)/, (p) => state.users.filter((u) => u.tenants.includes(p[0]) && u.role === 'tenant_admin')],
    [/FROM kb_articles a/, (p) => state.kb.filter((a) => a.tenant_id === p[0] && a.status === 'published')],
    [/^SELECT id, name, type FROM configuration_items/, (p) => state.cis.filter((c) => c.tenant_id === p[0] && (c.id === p[1] || c.name.toLowerCase() === String(p[1]).toLowerCase()))],
    [/^SELECT id FROM tickets WHERE id = \$1 AND tenant_id = \$2 FOR UPDATE$/, (p) => { const t = state.tickets.get(p[0]); return t && t.tenant_id === p[1] ? [{ id: t.id }] : []; }],
    [/^SELECT id FROM ticket_ci_links/, (p) => state.ciLinks.filter((l) => l.ticket_id === p[0] && l.ci === p[1]).map(() => ({ id: 'x' }))],
    [/^INSERT INTO ticket_ci_links/, (p) => { state.ciLinks.push({ ticket_id: p[0], ci: p[1], type: p[2], by: p[3] }); return { rows: [], rowCount: 1 }; }],
    [/FROM sla_policies WHERE tenant_id = \$1/, (p) => state.policies.filter((x) => x.tenant_id === p[0])],
    [/FROM sla_holidays/, () => []],
    [/FROM tenants t LEFT JOIN tenant_settings/, () => []],
    [/FROM ticket_status_history/, () => []],
    [/^SELECT id, status::text AS status, priority::text AS priority, category, created_at, updated_at, resolved_at, sla_policy_id, sla_due_at FROM tickets/, (p) => {
      const t = state.tickets.get(p[0]);
      return t && t.tenant_id === p[1] ? [{ ...t, created_at: t.created_at || new Date('2026-12-04T10:00:00Z'), updated_at: new Date(), resolved_at: null }] : [];
    }],
    [/^UPDATE tickets SET sla_policy_id/, (p) => { const t = state.tickets.get(p[0]); if (t && t.tenant_id === p[1]) Object.assign(t, { sla_policy_id: p[2], sla_due_at: p[3] }); return { rows: [], rowCount: 1 }; }]
  ];
  const run = async (sql, params = []) => {
    const t = sql.replace(/\s+/g, ' ').trim();
    log.push({ sql: t, params });
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(t)) return { rows: [], rowCount: 0 };
    for (const [re, fn] of handlers) {
      if (re.test(t)) {
        const r = await fn(params, t);
        const rows = Array.isArray(r) ? r : r?.rows ?? [];
        return { rows, rowCount: r?.rowCount ?? rows.length };
      }
    }
    throw new Error(`scriptedDb: unexpected SQL: ${t.slice(0, 220)}`);
  };
  return { query: run, connect: async () => ({ query: run, release() {} }), log, writes: () => log.filter((l) => /^(INSERT|UPDATE|DELETE)/.test(l.sql)) };
}

function setup(overrides = {}) {
  const state = {
    tickets: new Map(), activities: [], escalations: [], created: [], links: [], approvals: [], ciLinks: [], cursors: {}, maxTicket: 41,
    users: [
      { id: ALICE, email: 'alice@t1.test', name: 'Alice', tenants: [T1], role: 'agent', team_id: TEAM, skills: 'network, vpn', open: 3 },
      { id: BOB, email: 'bob@t1.test', name: 'Bob', tenants: [T1], role: 'agent', team_id: TEAM, skills: 'printers', open: 1 },
      { id: MANAGER, email: 'mgr@t1.test', name: 'Manager', tenants: [T1], role: 'agent', team_id: null },
      { id: OWNER, email: 'owner@t1.test', name: 'Owner', tenants: [T1], role: 'tenant_admin', team_id: null },
      { id: 'eve', email: 'eve@t2.test', name: 'Eve', tenants: [T2], role: 'agent', team_id: null }
    ],
    teams: [{ id: TEAM, tenant_id: T1, name: 'Support', manager_id: MANAGER }, { id: 'other-team', tenant_id: T2, name: 'Other', manager_id: null }],
    kb: [{ id: 'kb-1', tenant_id: T1, title: 'Fix printer', summary: 'Turn it off and on', status: 'published' }, { id: 'kb-2', tenant_id: T2, title: 'Foreign', summary: null, status: 'published' }, { id: 'kb-3', tenant_id: T1, title: 'Draft', summary: null, status: 'draft' }],
    cis: [{ id: CI, tenant_id: T1, name: 'srv-1', type: 'server' }, { id: 'ci-foreign', tenant_id: T2, name: 'srv-x', type: 'server' }],
    policies: [{ id: POLICY, tenant_id: T1, name: 'Gold', priority: 'high', category: null, first_response_time: 30, response_time: 60, resolution_time: 240, business_hours_only: false, is_active: true }],
    ...overrides
  };
  const add = (t) => state.tickets.set(t.id, { status: 'open', priority: 'medium', assigned_to: null, category: 'Network', due_date: null, tags: [], created_by: OWNER, title: 'Switch down', description: 'd', team_id: null, created_at: new Date('2026-12-04T10:00:00Z'), ...t });
  add({ id: 'TICK-1', tenant_id: T1 });
  add({ id: 'TICK-X', tenant_id: T2 });
  const db = scriptedDb(state);
  const sent = [];
  const sms = [];
  const deps = {
    db,
    notifier: { sendNotification: vi.fn(async (tenantId, userId, payload) => { sent.push({ tenantId, userId, payload }); }), sendEmail: vi.fn() },
    durable: true,
    integrations: { sendSms: vi.fn(async (a) => { sms.push(a); }) },
    checkTicketQuota: vi.fn(async () => ({ allowed: true })),
    afterTicketCreate: vi.fn(async () => undefined),
    ...overrides.deps
  };
  const actionRunner = createActionRunner(deps);
  const ctx = (extra = {}) => ({ tenantId: T1, ticket: { ...state.tickets.get('TICK-1') }, workflowId: 'wf-1', executionId: 'exec-1', nodeId: 'n1', actorUserId: OWNER, vars: {}, ...extra });
  return { state, db, actionRunner, deps, sent, sms, ctx };
}

describe('workflow action catalogue', () => {
  it('every action the builder offers is implemented, the rest is explicit', () => {
    for (const a of ['escalate', 'create_ticket', 'create_subtask', 'assign_team', 'round_robin', 'skill_based', 'least_busy', 'set_sla', 'approval_request', 'schedule_task', 'kb_search', 'cmdb_link', 'send_sms']) {
      expect(ACTION_ALIASES[a], a).toBeTruthy();
      expect(UNSUPPORTED_ACTIONS[a], a).toBeUndefined();
    }
    // every restored builder action has an implementation now; nothing is parked as "unsupported"
    for (const a of ['ai_classify', 'ai_suggest', 'custom_script', 'create_channel', 'archive_channel', 'create_document', 'send_survey', 'update_metrics', 'data_transform', 'cmdb_update']) {
      expect(ACTION_ALIASES[a], a).toBeTruthy();
      expect(UNSUPPORTED_ACTIONS[a], a).toBeUndefined();
    }
  });

  it('lintDefinition reports unsupported / unknown / empty actions and missing triggers before anything runs', () => {
    expect(lintDefinition({ nodes: [] })[0].message).toMatch(/no nodes/);
    const issues = lintDefinition({ nodes: [{ id: 'a', type: 'action', data: { config: { actionType: 'do_nothing_useful' } } }, { id: 'b', type: 'action', data: { config: { actionType: 'do_magic' } } }, { id: 'c', type: 'action', data: { config: {} } }] });
    expect(issues.map((i) => i.message).join('|')).toMatch(/no trigger node.*Unknown action type "do_nothing_useful".*Unknown action type "do_magic".*no type selected/);
    expect(lintDefinition({ nodes: [{ id: 't', type: 'trigger' }, { id: 'a', type: 'action', data: { config: { actionType: 'escalate' } } }] })).toEqual([]);
  });
});

describe('pausing actions', () => {
  it('wait above the inline cap pauses (durable), at or below it sleeps inline, and a non-durable engine refuses instead of skipping', async () => {
    const s = setup();
    const r = await s.actionRunner.run('wait', { duration: 2, unit: 'hours' }, s.ctx());
    expect(r).toMatchObject({ success: true, paused: true, pause: { type: 'delay' } });
    expect(new Date(r.pause.resumeAt).getTime()).toBeGreaterThan(Date.now() + 119 * 60_000);

    const sleeps = [];
    const s2 = setup({ deps: { sleep: async (ms) => { sleeps.push(ms); } } });
    const inline = await s2.actionRunner.run('wait', { duration: 30, unit: 'seconds' }, s2.ctx());
    expect(inline.paused).toBeUndefined();
    expect(sleeps).toEqual([30_000]);

    const s3 = setup({ deps: { durable: false } });
    await expect(s3.actionRunner.run('wait', { duration: 2, unit: 'hours' }, s3.ctx())).rejects.toMatchObject({ code: 'DELAY_TOO_LONG' });
    await expect(s.actionRunner.run('wait', { duration: 400, unit: 'days' }, s.ctx())).rejects.toMatchObject({ code: 'DELAY_TOO_LONG' });
  });

  it('schedule_task needs a valid future time or delay, caps at a year and pauses', async () => {
    const s = setup();
    const at = new Date(Date.now() + 5 * 3600_000).toISOString();
    const r = await s.actionRunner.run('schedule_task', { runAt: at }, s.ctx());
    expect(r.pause).toMatchObject({ type: 'schedule_task', resumeAt: at });
    expect((await s.actionRunner.run('schedule_task', { runAt: '+2d' }, s.ctx())).paused).toBe(true);
    expect((await s.actionRunner.run('schedule_task', { delay: 3, unit: 'hours' }, s.ctx())).paused).toBe(true);
    await expect(s.actionRunner.run('schedule_task', {}, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('schedule_task', { runAt: 'whenever' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('schedule_task', { runAt: '+500d' }, s.ctx())).rejects.toMatchObject({ code: 'DELAY_TOO_LONG' });
    // a time in the past resumes immediately (due now)
    const past = await s.actionRunner.run('schedule_task', { runAt: '2020-01-01T00:00:00Z' }, s.ctx());
    expect(new Date(past.pause.resumeAt).getTime()).toBeLessThanOrEqual(Date.now() + 5);
  });

  it('approval_request records a tenant scoped pending approval, notifies approvers and pauses without a resume time (or with the timeout)', async () => {
    const s = setup();
    const r = await s.actionRunner.run('approval_request', { approvers: [ALICE, 'bob@t1.test'], message: 'Buy it?', timeoutHours: 4, onTimeout: 'approve' }, s.ctx());
    expect(r.paused).toBe(true);
    expect(r.pause).toMatchObject({ type: 'approval', approvalId: 'approval-1' });
    expect(new Date(r.pause.resumeAt).getTime()).toBeGreaterThan(Date.now() + 3.9 * 3600_000);
    expect(s.state.approvals[0]).toMatchObject({ tenant_id: T1, execution_id: 'exec-1', node_id: 'n1', ticket_id: 'TICK-1', approvers: [ALICE, BOB], on_timeout: 'approve', on_reject: 'stop' });
    expect(s.sent.map((x) => x.userId).sort()).toEqual([ALICE, BOB].sort());
    expect(s.state.activities.find((a) => a.action === 'approval_requested')).toBeTruthy();

    const open = await s.actionRunner.run('approval_request', {}, s.ctx()); // no approvers -> tenant admins
    expect(open.pause.resumeAt).toBeNull();
    expect(s.state.approvals[1].approvers).toEqual([OWNER]);

    await expect(s.actionRunner.run('approval_request', { approvers: ['eve@t2.test'] }, s.ctx())).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_FOUND' }); // other tenant
    await expect(s.actionRunner.run('approval_request', { approvers: [ALICE], timeoutHours: 0 }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('approval_request', { approvers: [ALICE], onReject: 'explode' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('approval_request', { approvers: [ALICE] }, s.ctx({ executionId: undefined }))).rejects.toThrow(/persisted execution/);
  });

  it('resolveWait turns due waits into node results (delay, time condition, approval decisions and timeouts)', async () => {
    const approvalRow = (over) => ({ id: 'approval-1', tenant_id: T1, status: 'approved', on_timeout: 'reject', on_reject: 'stop', decided_by: ALICE, decision_comment: 'ok', ticket_id: null, execution_id: 'exec-1', ...over });
    const run = async (row, wait) => {
      const s = setup();
      const q = s.db.query;
      s.db.query = async (sql, p) => {
        if (/^SELECT \* FROM workflow_approvals/.test(sql.replace(/\s+/g, ' ').trim())) return { rows: [row], rowCount: 1 };
        if (/^UPDATE workflow_approvals SET status = 'expired'/.test(sql.replace(/\s+/g, ' ').trim())) return { rows: [{ ...row, status: 'expired' }], rowCount: 1 };
        return q(sql, p);
      };
      return s.actionRunner.resolveWait({ tenant_id: T1, payload: { approvalId: 'approval-1' }, ...wait }, s.ctx());
    };
    expect(await run(null, { wait_type: 'delay', resume_at: new Date('2026-12-04T12:00:00Z') })).toMatchObject({ success: true, data: { resumed: true } });
    expect(await run(null, { wait_type: 'time_condition' })).toMatchObject({ success: true, data: { conditionMet: true } });
    expect(await run(approvalRow({}), { wait_type: 'approval' })).toMatchObject({ success: true, data: { decision: 'approved', decidedBy: ALICE, comment: 'ok', timedOut: false } });
    expect(await run(approvalRow({ status: 'rejected' }), { wait_type: 'approval' })).toMatchObject({ success: true, data: { decision: 'rejected', stopBranch: true } });
    expect(await run(approvalRow({ status: 'rejected', on_reject: 'continue' }), { wait_type: 'approval' })).toMatchObject({ success: true, data: { decision: 'rejected' } });
    expect(await run(approvalRow({ status: 'rejected', on_reject: 'fail' }), { wait_type: 'approval' })).toMatchObject({ success: false });
    expect(await run(approvalRow({ status: 'pending' }), { wait_type: 'approval' })).toMatchObject({ success: true, data: { decision: 'rejected', timedOut: true, stopBranch: true } });
    expect(await run(approvalRow({ status: 'pending', on_timeout: 'approve' }), { wait_type: 'approval' })).toMatchObject({ success: true, data: { decision: 'approved', timedOut: true } });
    expect(await run(approvalRow({ status: 'pending', on_timeout: 'fail' }), { wait_type: 'approval' })).toMatchObject({ success: false });
    await expect(run(null, { wait_type: 'teleport' })).rejects.toThrow(/Unknown wait type/);
  });
});

describe('escalate', () => {
  it('raises the priority one step, reassigns to the target, records the level and notifies old and new assignee', async () => {
    const s = setup();
    s.state.tickets.get('TICK-1').assigned_to = BOB;
    const r = await s.actionRunner.run('escalate', { escalateTo: MANAGER, reason: 'Breach soon' }, s.ctx({ ticket: { ...s.state.tickets.get('TICK-1') } }));
    const t = s.state.tickets.get('TICK-1');
    expect(t).toMatchObject({ priority: 'high', assigned_to: MANAGER });
    expect(s.state.escalations).toEqual([{ ticket_id: 'TICK-1', tenant_id: T1, from: BOB, to: MANAGER, level: 1, reason: 'Breach soon' }]);
    expect(s.state.activities.find((a) => a.action === 'escalated').details).toMatchObject({ reason: 'Breach soon', from: { priority: 'medium' }, to: { priority: 'high' } });
    expect(s.sent.map((x) => x.userId).sort()).toEqual([BOB, MANAGER].sort());
    expect(r.data.level).toBe(1);
  });

  it('supports "manager", a team manager, an explicit priority, no reassignment and refuses empty / foreign targets', async () => {
    const s = setup();
    await s.actionRunner.run('escalate', { team: 'Support', priority: 'critical' }, s.ctx());
    expect(s.state.tickets.get('TICK-1')).toMatchObject({ priority: 'critical', assigned_to: MANAGER, team_id: TEAM });
    const s2 = setup();
    await s2.actionRunner.run('escalate', {}, s2.ctx()); // priority only
    expect(s2.state.tickets.get('TICK-1')).toMatchObject({ priority: 'high', assigned_to: null });
    await expect(s2.actionRunner.run('escalate', { raisePriority: false }, s2.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s2.actionRunner.run('escalate', { escalateTo: 'eve@t2.test' }, s2.ctx())).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_FOUND' });
    await expect(s2.actionRunner.run('escalate', { team: 'Other' }, s2.ctx())).rejects.toMatchObject({ code: 'TEAM_NOT_FOUND' });
    await expect(s2.actionRunner.run('escalate', { priority: 'urgentish' }, s2.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    // a ticket of another tenant is untouchable
    await expect(s2.actionRunner.run('escalate', {}, s2.ctx({ ticket: { id: 'TICK-X' } }))).rejects.toMatchObject({ code: 'TICKET_NOT_FOUND' });
    expect(s2.state.tickets.get('TICK-X').priority).toBe('medium');
  });

  it('a notification failure does not undo the escalation; it is reported', async () => {
    const s = setup();
    s.deps.notifier.sendNotification.mockRejectedValue(new Error('notification-service down'));
    const r = await s.actionRunner.run('escalate', { escalateTo: MANAGER }, s.ctx());
    expect(s.state.tickets.get('TICK-1').assigned_to).toBe(MANAGER);
    expect(r.data.notification.failed[0].error).toMatch(/down/);
    expect(r.message).toMatch(/notification\(s\) failed/);
  });
});

describe('team assignment strategies', () => {
  it('round robin walks the team in id order and continues after the cursor', async () => {
    const s = setup();
    const picks = [];
    for (let i = 0; i < 3; i++) {
      s.state.tickets.get('TICK-1').assigned_to = null;
      await s.actionRunner.run('assign_team', { team: TEAM, strategy: 'round_robin' }, s.ctx({ ticket: { ...s.state.tickets.get('TICK-1') } }));
      picks.push(s.state.tickets.get('TICK-1').assigned_to);
    }
    expect(picks).toEqual([ALICE, BOB, ALICE]);
    expect(s.state.tickets.get('TICK-1').team_id).toBe(TEAM);
    expect(s.state.cursors[`${T1}|team:${TEAM}`]).toBe(ALICE);
  });

  it('least_busy picks the agent with fewest open tickets, skill_based matches skills / category, manager and queue modes work', async () => {
    const s = setup();
    await s.actionRunner.run('assign_team', { team: 'support', strategy: 'least_busy' }, s.ctx());
    expect(s.state.tickets.get('TICK-1').assigned_to).toBe(BOB); // 1 open vs 3
    s.state.tickets.get('TICK-1').assigned_to = null;
    await s.actionRunner.run('assign', { assignmentType: 'skill_based', skills: 'vpn', team: 'Support' }, s.ctx({ ticket: { ...s.state.tickets.get('TICK-1') } }));
    expect(s.state.tickets.get('TICK-1').assigned_to).toBe(ALICE); // only Alice has vpn although Bob is less busy
    s.state.tickets.get('TICK-1').category = 'printers';
    await s.actionRunner.run('skill_based', { team: 'Support' }, s.ctx({ ticket: { ...s.state.tickets.get('TICK-1') } })); // skills derived from the category
    expect(s.state.tickets.get('TICK-1').assigned_to).toBe(BOB);
    await expect(s.actionRunner.run('skill_based', { skills: 'quantum' }, s.ctx())).rejects.toMatchObject({ code: 'NO_ASSIGNEE' });
    await s.actionRunner.run('assign_team', { team: 'Support', strategy: 'manager' }, s.ctx());
    expect(s.state.tickets.get('TICK-1').assigned_to).toBe(MANAGER);
    await s.actionRunner.run('assign_team', { team: 'Support', strategy: 'queue' }, s.ctx());
    expect(s.state.tickets.get('TICK-1').team_id).toBe(TEAM);
  });

  it('is tenant scoped and validates the configuration', async () => {
    const s = setup();
    await expect(s.actionRunner.run('assign_team', { team: 'Other' }, s.ctx())).rejects.toMatchObject({ code: 'TEAM_NOT_FOUND' });
    await expect(s.actionRunner.run('assign_team', {}, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('assign_team', { team: 'Support', strategy: 'dice' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('skill_based', { team: 'Support' }, s.ctx({ ticket: { id: 'TICK-1', category: '', tags: [] } }))).rejects.toThrow(/needs skills/);
    const s2 = setup();
    s2.state.users = s2.state.users.filter((u) => u.id !== ALICE && u.id !== BOB);
    await expect(s2.actionRunner.run('assign_team', { team: 'Support', strategy: 'least_busy' }, s2.ctx())).rejects.toMatchObject({ code: 'NO_ASSIGNEE' });
    // every candidate query carries the tenant id
    for (const l of s.db.log.filter((x) => /FROM users u/.test(x.sql))) expect(l.params[0]).toBe(T1);
  });
});

describe('create_ticket / create_subtask', () => {
  it('creates a tenant scoped ticket with the next number, tags, team and activity, and calls the post-create hook', async () => {
    const s = setup();
    const r = await s.actionRunner.run('create_ticket', { title: 'Follow up {{ticket.title}}', description: 'x', category: 'Ops', priority: 'low', tags: 'a, b', assignee: 'bob@t1.test', team: 'Support', dueDate: '+2d' }, s.ctx());
    expect(r.data.ticketId).toBe('TICK-042');
    expect(s.state.created[0]).toMatchObject({ title: 'Follow up Switch down', tenant_id: T1, assigned_to: BOB, team_id: TEAM, tags: ['a', 'b'], priority: 'low', created_by: OWNER });
    expect(s.state.activities.map((a) => `${a.ticket_id}:${a.action}`)).toEqual(['TICK-042:created', 'TICK-1:workflow_ticket_created']);
    expect(s.deps.afterTicketCreate).toHaveBeenCalledWith(expect.objectContaining({ tenantId: T1, actorUserId: OWNER }));
    expect(r.data.ticketId).toBe(s.state.created[0].id);
  });

  it('refuses without a title/owner, over the plan quota, for foreign assignees / teams / parents', async () => {
    const s = setup();
    await expect(s.actionRunner.run('create_ticket', {}, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('create_ticket', { title: 'x' }, s.ctx({ actorUserId: null }))).rejects.toMatchObject({ code: 'NO_ACTOR' });
    s.deps.checkTicketQuota.mockResolvedValue({ allowed: false, current: 100, limit: 100 });
    await expect(s.actionRunner.run('create_ticket', { title: 'x' }, s.ctx())).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
    s.deps.checkTicketQuota.mockResolvedValue({ allowed: true });
    await expect(s.actionRunner.run('create_ticket', { title: 'x', assignee: 'eve@t2.test' }, s.ctx())).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_FOUND' });
    await expect(s.actionRunner.run('create_ticket', { title: 'x', team: 'Other' }, s.ctx())).rejects.toMatchObject({ code: 'TEAM_NOT_FOUND' });
    await expect(s.actionRunner.run('create_ticket', { title: 'x', parentTicketId: 'TICK-X' }, s.ctx())).rejects.toMatchObject({ code: 'TICKET_NOT_FOUND' });
    expect(s.state.created).toHaveLength(0);
  });

  it('create_subtask links child to parent through ticket_links (parent is the source), inherits fields and limits nesting', async () => {
    const s = setup();
    s.state.tickets.get('TICK-1').assigned_to = ALICE;
    s.state.tickets.get('TICK-1').priority = 'high';
    const r = await s.actionRunner.run('create_subtask', { title: 'Replace cable', assignee: 'inherit' }, s.ctx({ ticket: { ...s.state.tickets.get('TICK-1') } }));
    expect(s.state.created[0]).toMatchObject({ priority: 'high', category: 'Network', assigned_to: ALICE, tenant_id: T1 });
    expect(s.state.links).toEqual([{ tenant_id: T1, source: 'TICK-1', target: r.data.ticketId, created_by: OWNER }]);
    expect(s.state.activities.find((a) => a.action === 'subtask_created')).toMatchObject({ ticket_id: 'TICK-1', details: { childTicketId: r.data.ticketId } });
    expect(r.data.parentTicketId).toBe('TICK-1');
    await expect(s.actionRunner.run('create_subtask', { title: 'x' }, s.ctx({ ticket: undefined }))).rejects.toMatchObject({ code: 'NO_TICKET' });
    // nesting deeper than 5 levels is refused
    let parent = 'TICK-1';
    for (let i = 0; i < 6; i++) {
      const id = `CHAIN-${i}`;
      s.state.tickets.set(id, { id, tenant_id: T1, title: id, category: 'c', priority: 'low', assigned_to: null });
      s.state.links.push({ tenant_id: T1, source: parent, target: id });
      parent = id;
    }
    await expect(s.actionRunner.run('create_subtask', { title: 'too deep' }, s.ctx({ ticket: { id: parent } }))).rejects.toThrow(/at most 5 levels/);
  });
});

describe('set_sla, kb_search, cmdb_link, send_sms', () => {
  it('set_sla applies the policy the SLA service would select, computes the due time and refuses mismatching / foreign policies', async () => {
    const s = setup();
    s.state.tickets.get('TICK-1').priority = 'high';
    const r = await s.actionRunner.run('set_sla', { policyId: POLICY }, s.ctx({ ticket: { ...s.state.tickets.get('TICK-1') } }));
    expect(r.data).toMatchObject({ policyId: POLICY, alreadyApplied: false });
    expect(new Date(r.data.resolutionDueAt).getTime() - new Date('2026-12-04T10:00:00Z').getTime()).toBe(240 * 60_000);
    expect(s.state.tickets.get('TICK-1').sla_policy_id).toBe(POLICY);
    expect(s.state.activities.find((a) => a.action === 'sla_policy_set').details.policy).toBe('Gold');
    await expect(s.actionRunner.run('set_sla', { auto: true }, s.ctx({ ticket: { ...s.state.tickets.get('TICK-1') } }))).resolves.toMatchObject({ data: { policyId: POLICY } });
    s.state.tickets.get('TICK-1').priority = 'low';
    await expect(s.actionRunner.run('set_sla', { policyId: POLICY }, s.ctx())).rejects.toMatchObject({ code: 'POLICY_NOT_APPLICABLE' });
    await expect(s.actionRunner.run('set_sla', { policyId: 'nope' }, s.ctx())).rejects.toMatchObject({ code: 'POLICY_NOT_FOUND' });
    await expect(s.actionRunner.run('set_sla', {}, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  });

  it('kb_search attaches an internal comment with the tenant\'s articles, reports none, and explains a missing KB', async () => {
    const s = setup();
    const comments = [];
    const q = s.db.query;
    s.db.query = async (sql, p) => {
      const t = sql.replace(/\s+/g, ' ').trim();
      if (/^INSERT INTO comments/.test(t)) { comments.push({ tenant: p[1], content: p[3], internal: p[4] }); return { rows: [{ id: 1, created_at: new Date() }], rowCount: 1 }; }
      return q(sql, p);
    };
    s.db.connect = async () => ({ query: (sql, p) => s.db.query(sql, p), release() {} });
    const r = await s.actionRunner.run('kb_search', { query: 'printer jam' }, s.ctx());
    expect(r.data.count).toBe(1);
    expect(comments).toHaveLength(1);
    expect(comments[0].content).toMatch(/Fix printer/);
    expect(comments[0].internal).toBe(true); // suggestions are staff-only notes
    expect(comments[0].content).not.toMatch(/Foreign/);
    // the search itself is tenant scoped
    const search = s.db.log.find((l) => /FROM kb_articles/.test(l.sql));
    expect(search.params[0]).toBe(T1);
    expect(search.params[1]).toBe('printer or jam');
    await expect(s.actionRunner.run('kb_search', { query: 'x' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    s.state.kb = [];
    expect(await s.actionRunner.run('kb_search', { query: 'printer jam' }, s.ctx())).toMatchObject({ data: { count: 0, attached: false } });
    await expect(s.actionRunner.run('kb_search', { query: 'printer jam', failIfNone: true }, s.ctx())).rejects.toMatchObject({ code: 'KB_NO_RESULTS' });
    const missing = setup();
    const mq = missing.db.query;
    missing.db.query = async (sql, p) => { if (/FROM kb_articles/.test(sql)) throw Object.assign(new Error('relation "kb_articles" does not exist'), { code: '42P01' }); return mq(sql, p); };
    await expect(missing.actionRunner.run('kb_search', { query: 'printer' }, missing.ctx())).rejects.toMatchObject({ code: 'KB_UNAVAILABLE' });
  });

  it('cmdb_link links once, is idempotent and never sees another tenant\'s CIs', async () => {
    const s = setup();
    const first = await s.actionRunner.run('cmdb_link', { ciName: 'SRV-1', linkType: 'affected' }, s.ctx());
    expect(first.data.alreadyLinked).toBe(false);
    expect(s.state.ciLinks).toEqual([{ ticket_id: 'TICK-1', ci: CI, type: 'affected', by: OWNER }]);
    const again = await s.actionRunner.run('cmdb_link', { ciId: CI }, s.ctx());
    expect(again.data.alreadyLinked).toBe(true);
    expect(s.state.ciLinks).toHaveLength(1);
    expect(s.state.activities.filter((a) => a.action === 'ci_linked')).toHaveLength(1);
    await expect(s.actionRunner.run('cmdb_link', { ciId: 'ci-foreign' }, s.ctx())).rejects.toMatchObject({ code: 'CI_NOT_FOUND' });
    await expect(s.actionRunner.run('cmdb_link', { ciId: CI, linkType: 'owns' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('cmdb_link', {}, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  });

  it('send_sms validates E.164 numbers, goes through the integration client with the tenant and reports partial / total failure', async () => {
    const s = setup();
    const r = await s.actionRunner.run('send_sms', { to: '+15551234567, +4915112345678', message: 'Ticket {{ticket.title}}' }, s.ctx());
    expect(r.data.sent).toBe(2);
    expect(s.sms).toEqual([{ tenantId: T1, to: '+15551234567', message: 'Ticket Switch down' }, { tenantId: T1, to: '+4915112345678', message: 'Ticket Switch down' }]);
    s.deps.integrations.sendSms.mockRejectedValueOnce(new Error('rate limited'));
    const partial = await s.actionRunner.run('send_sms', { to: '+15551234567, +15557654321', message: 'x' }, s.ctx());
    expect(partial.data).toMatchObject({ sent: 1, failed: [{ to: '+15551234567' }] });
    s.deps.integrations.sendSms.mockRejectedValue(new Error('Twilio SMS is not configured'));
    await expect(s.actionRunner.run('send_sms', { to: '+15551234567', message: 'x' }, s.ctx())).rejects.toMatchObject({ code: 'SMS_FAILED' });
    await expect(s.actionRunner.run('send_sms', { to: '12345', message: 'x' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('send_sms', { to: '+15551234567', message: '' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.actionRunner.run('send_sms', { to: Array.from({ length: 6 }, (_, i) => `+1555000000${i}`), message: 'x' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    const unconfigured = setup({ deps: { integrations: undefined } });
    await expect(unconfigured.actionRunner.run('send_sms', { to: '+15551234567', message: 'x' }, unconfigured.ctx())).rejects.toMatchObject({ code: 'NO_SMS' });
    // notification type "sms" routes to the same implementation
    const s2 = setup();
    await s2.actionRunner.run('send_notification', { notificationType: 'sms', recipients: '+15551234567', message: 'hi' }, s2.ctx());
    expect(s2.sms).toHaveLength(1);
  });
});

describe('dry run (ctx.dryRun) never writes or sends', () => {
  const DRY_CASES = [
    ['set_status', { status: 'resolved' }], ['set_priority', { priority: 'high' }], ['assign', { assignee: ALICE }], ['assign_ticket', { assignmentType: 'least_busy' }],
    ['add_tags', { tags: 'a' }], ['remove_tags', { tags: 'a' }], ['set_due_date', { dueDate: '+2d' }], ['add_comment', { comment: 'hi' }],
    ['escalate', { escalateTo: MANAGER }], ['create_ticket', { title: 'x' }], ['create_subtask', { title: 'x' }],
    ['assign_team', { team: 'Support', strategy: 'round_robin' }], ['round_robin', {}], ['skill_based', { skills: 'vpn' }], ['least_busy', { team: 'Support' }],
    ['set_sla', { auto: true }], ['approval_request', { approvers: [ALICE] }], ['schedule_task', { runAt: '+1d' }], ['wait', { duration: 2, unit: 'days' }],
    ['kb_search', { query: 'printer jam' }], ['cmdb_link', { ciId: CI }], ['send_sms', { to: '+15551234567', message: 'x' }],
    ['send_notification', { notificationType: 'in_app', recipients: ALICE, message: 'x' }], ['send_email', { to: 'a@b.co', subject: 's', body: 'b' }]
  ];

  it.each(DRY_CASES)('%s only reports', async (name, cfg) => {
    const s = setup();
    s.state.tickets.get('TICK-1').priority = 'high';
    const out = await s.actionRunner.run(name, cfg, s.ctx({ dryRun: true, ticket: { ...s.state.tickets.get('TICK-1') } }));
    expect(out.success).toBe(true);
    expect(out.paused).toBeUndefined(); // a test run never pauses
    expect(out.message).toMatch(/^Test run:|Status|Priority|Assigned|Tags|Due|Waited|Comment|\d+ article/i);
    expect(s.db.writes(), `${name} wrote: ${JSON.stringify(s.db.writes().map((w) => w.sql.slice(0, 60)))}`).toEqual([]);
    expect(s.deps.notifier.sendNotification).not.toHaveBeenCalled();
    expect(s.deps.notifier.sendEmail).not.toHaveBeenCalled();
    expect(s.deps.integrations.sendSms).not.toHaveBeenCalled();
    expect(s.deps.afterTicketCreate).not.toHaveBeenCalled();
    expect(s.state.tickets.get('TICK-1').priority).toBe('high'); // DB row untouched
  });

  it('the simulated ticket flows through: later nodes see the would-be state', async () => {
    const s = setup();
    const ctx = s.ctx({ dryRun: true });
    await s.actionRunner.run('set_priority', { priority: 'critical' }, ctx);
    await s.actionRunner.run('assign_team', { team: 'Support', strategy: 'queue' }, ctx);
    await s.actionRunner.run('add_tags', { tags: 'x, y' }, ctx);
    expect(ctx.ticket).toMatchObject({ priority: 'critical', team_id: TEAM, tags: ['x', 'y'] });
    expect(s.state.tickets.get('TICK-1')).toMatchObject({ priority: 'medium', team_id: null, tags: [] });
  });
});

describe('graph runner: pause, resume (memo), cancel, stop branch', () => {
  const edge = (source, target, sourceHandle) => ({ id: `${source}-${target}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) });
  const node = (id, type = 'action', config = {}) => ({ id, type, data: { label: id, config } });
  const fakeExecutors = (calls, pauseOn = []) => ({
    trigger: async () => ({ success: true, data: {}, message: 'ok' }),
    action: async (n, ctx) => {
      calls.push(n.id);
      if (pauseOn.includes(n.id)) return { success: true, paused: true, pause: { type: 'delay', resumeAt: '2030-01-01T00:00:00.000Z' }, data: { paused: true }, message: 'paused' };
      return { success: true, data: { ranWith: ctx.tenantId }, message: 'ran' };
    },
    condition: async (n, ctx) => ({ success: true, data: { conditionMet: ctx.ticket?.priority === 'high' }, message: 'c' })
  });
  const ctxOf = () => ({ tenantId: T1, ticket: { priority: 'high' }, vars: {} });

  it('stops at a paused node, leaves its successors unrun and reports it as paused', async () => {
    const calls = [];
    const seen = [];
    const def = { nodes: [node('t', 'trigger'), node('a'), node('p'), node('z')], edges: [edge('t', 'a'), edge('a', 'p'), edge('p', 'z')] };
    const results = await runGraph(def, ctxOf(), { executors: fakeExecutors(calls, ['p']), onNode: async (n, r, status) => { seen.push(`${n.id}:${status}`); } });
    expect(calls).toEqual(['a', 'p']);
    expect(results.p.paused).toBe(true);
    expect(results.z).toBeUndefined();
    expect(seen).toEqual(['t:success', 'a:success', 'p:paused']);
  });

  it('replays with memo: finished nodes are not executed again, the woken node continues, a later pause is kept', async () => {
    const calls = [];
    const seen = [];
    const def = { nodes: [node('t', 'trigger'), node('a'), node('c', 'condition'), node('hi'), node('lo'), node('p'), node('z')], edges: [edge('t', 'a'), edge('a', 'c'), edge('c', 'hi', 'true'), edge('c', 'lo', 'false'), edge('hi', 'p'), edge('p', 'z')] };
    const first = await runGraph(def, ctxOf(), { executors: fakeExecutors(calls, ['p']) });
    expect(calls).toEqual(['a', 'hi', 'p']);
    calls.length = 0;
    // resume: p is woken (memo holds its resume result), everything else comes from the first pass
    const memo = { ...first, p: { success: true, data: { resumed: true }, message: 'woke', nodeType: 'action' } };
    const second = await runGraph(def, ctxOf(), { executors: fakeExecutors(calls, []), memo, onNode: async (n, r, status) => { seen.push(`${n.id}:${status}`); } });
    expect(calls).toEqual(['z']); // only the successor ran
    expect(seen).toEqual(['z:success']); // memoized nodes are not logged again
    expect(second.lo.skipped).toBe(true);
    expect(second.p.data.resumed).toBe(true);
    // the branch decision of a memoized condition comes from its stored result, not from re-evaluation
    calls.length = 0;
    const flipped = { ...ctxOf(), ticket: { priority: 'low' } };
    await runGraph(def, flipped, { executors: fakeExecutors(calls, []), memo });
    expect(calls).toEqual(['z']);
    // a still-paused node stays paused (no second wait row is created)
    calls.length = 0;
    const again = await runGraph(def, ctxOf(), { executors: fakeExecutors(calls, []), memo: first, onNode: async (n, r, status) => { seen.push(`again:${n.id}:${status}`); } });
    expect(again.p.paused).toBe(true);
    expect(calls).toEqual([]);
    expect(seen.filter((x) => x.startsWith('again:'))).toEqual([]);
  });

  it('exposes earlier results to later nodes as nodes.<id>.data', async () => {
    const captured = [];
    const ex = { trigger: async () => ({ success: true, data: {} }), action: async (n, ctx) => { captured.push(ctx.nodes.a?.data); return { success: true, data: { v: n.id } }; } };
    await runGraph({ nodes: [node('t', 'trigger'), node('a'), node('b')], edges: [edge('t', 'a'), edge('a', 'b')] }, ctxOf(), { executors: ex });
    expect(captured).toEqual([undefined, { v: 'a' }]);
  });

  it('stopBranch results kill the branch; a pause inside a loop body is refused', async () => {
    const calls = [];
    const ex = { ...fakeExecutors(calls), action: async (n) => { calls.push(n.id); return n.id === 'ap' ? { success: true, data: { decision: 'rejected', stopBranch: true } } : { success: true, data: {} }; } };
    const results = await runGraph({ nodes: [node('t', 'trigger'), node('ap'), node('after')], edges: [edge('t', 'ap'), edge('ap', 'after')] }, ctxOf(), { executors: ex });
    expect(calls).toEqual(['ap']);
    expect(results.after.skipped).toBe(true);

    const loopDef = { nodes: [node('t', 'trigger'), { id: 'l', type: 'loop', data: { config: { loopType: 'for', endValue: 2 } } }, node('body')], edges: [edge('t', 'l'), edge('l', 'body', 'loop-body')] };
    await expect(runGraph(loopDef, ctxOf(), { executors: fakeExecutors([], ['body']) })).rejects.toThrow(/cannot pause inside a loop body/);
  });

  it('shouldStop is checked before every node and aborts with ExecutionCancelledError (not recorded as a node failure)', async () => {
    const calls = [];
    const seen = [];
    let n = 0;
    const def = { nodes: [node('t', 'trigger'), node('a'), node('b')], edges: [edge('t', 'a'), edge('a', 'b')] };
    await expect(runGraph(def, ctxOf(), { executors: fakeExecutors(calls), shouldStop: async () => ++n > 2, onNode: async (nd, r, st) => { seen.push(`${nd.id}:${st}`); } })).rejects.toBeInstanceOf(ExecutionCancelledError);
    expect(calls).toEqual(['a']);
    expect(seen).toEqual(['t:success', 'a:success']);
  });

  it('time_based conditions pause (waitUntilMet) or evaluate, data_validation branches', async () => {
    const actionRunner = setup().actionRunner;
    const ex = createNodeExecutors({ actionRunner, durable: true });
    const cond = (config) => node('c', 'condition', config);
    const run = (config, ctx) => ex.condition(cond(config), { tenantId: T1, ticket: { created_at: new Date(Date.now() - 3600_000).toISOString(), priority: 'high', title: 'x' }, vars: {}, ...ctx });
    const waiting = await run({ conditionType: 'time_based', timeMode: 'ticket_age', operator: 'greater_than', duration: 5, unit: 'hours', waitUntilMet: true });
    expect(waiting).toMatchObject({ success: true, paused: true, pause: { type: 'time_condition' } });
    expect((await run({ conditionType: 'time_based', timeMode: 'ticket_age', operator: 'greater_than', duration: 5, unit: 'hours' })).data.conditionMet).toBe(false);
    expect((await run({ conditionType: 'time_based', timeMode: 'ticket_age', operator: 'greater_than', duration: 30, unit: 'minutes', waitUntilMet: true })).data.conditionMet).toBe(true);
    expect((await run({ conditionType: 'time_based', timeMode: 'ticket_age', operator: 'greater_than', duration: 5, unit: 'hours', waitUntilMet: true }, { dryRun: true })).data).toMatchObject({ conditionMet: true, dryRun: true });
    await expect(run({ conditionType: 'time_based', timeMode: 'ticket_age', operator: 'less_than', duration: 5, unit: 'hours', waitUntilMet: true })).resolves.toMatchObject({ data: { conditionMet: true } });
    // "future" is false for a past date and can never become true by waiting: refuse instead of waiting forever
    await expect(run({ conditionType: 'time_based', timeMode: 'date_compare', operator: 'future', field: 'created_at', waitUntilMet: true })).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    const never = createNodeExecutors({ actionRunner, durable: false });
    await expect(never.condition(cond({ conditionType: 'time_based', timeMode: 'ticket_age', operator: 'greater_than', duration: 5, unit: 'hours', waitUntilMet: true }), { tenantId: T1, ticket: { created_at: new Date().toISOString() } })).rejects.toMatchObject({ code: 'SCHEDULER_UNAVAILABLE' });
    expect((await run({ conditionType: 'data_validation', validationRules: [{ field: 'title', rule: 'required' }] })).data.conditionMet).toBe(true);
    expect((await run({ conditionType: 'data_validation', validationRules: [{ field: 'priority', rule: 'one_of', value: 'low,medium' }] })).data.conditionMet).toBe(false);
  });
});

describe('scheduled trigger plumbing', () => {
  it('reads schedule specs (and invalid ones) from trigger nodes', () => {
    const def = (config) => ({ nodes: [{ id: 't', type: 'trigger', data: { config: { triggerType: 'schedule', ...config } } }] });
    expect(scheduleFromDefinition(def({ schedule: 'every 20 minutes' }))).toEqual({ spec: { kind: 'interval', everyMinutes: 20, timezone: 'UTC' } });
    expect(scheduleFromDefinition(def({ schedule: '0 9 * * 1-5', timezone: 'Europe/Paris', ticketFilter: { priorities: ['high'] } })).spec).toMatchObject({ kind: 'cron', timezone: 'Europe/Paris', ticketFilter: { priorities: ['high'] } });
    expect(scheduleFromDefinition(def({ schedule: 'nonsense' })).error).toMatch(/Cron expression needs 5 fields/);
    expect(scheduleFromDefinition({ nodes: [{ id: 't', type: 'trigger', data: { config: { triggerType: 'ticket_created' } } }] })).toBeNull();
    expect(scheduleFromDefinition({ nodes: [] })).toBeNull();
  });

  it('builds a tenant scoped, validated ticket query with a cooldown (nothing is interpolated)', () => {
    const q = buildScheduledTicketQuery(T1, 'wf-1', { statuses: ['open'], priorities: ['high', 'critical'], unassigned: true, olderThanHours: 4, notUpdatedForHours: 2, category: 'Net', limit: 500 });
    expect(q.sql).toMatch(/t\.tenant_id = \$1/);
    expect(q.sql).toMatch(/LIMIT 50$/);
    expect(q.params[0]).toBe(T1);
    expect(q.params).toEqual(expect.arrayContaining([['open'], ['high', 'critical'], 4, 2, 'Net', 'wf-1', 24]));
    expect(q.sql).not.toMatch(/Net|open'/);
    expect(buildScheduledTicketQuery(T1, 'wf-1', {}).sql).toMatch(/IN \('open', 'in_progress', 'waiting'\)/);
    expect(buildScheduledTicketQuery(T1, 'wf-1', { cooldownHours: 0 }).sql).not.toMatch(/NOT EXISTS/);
    expect(() => buildScheduledTicketQuery(T1, 'wf-1', { statuses: ['bogus'] })).toThrow(/Unknown ticket status/);
    expect(() => buildScheduledTicketQuery(T1, 'wf-1', { priorities: ['urgent'] })).toThrow(/Unknown ticket priority/);
    expect(() => buildScheduledTicketQuery(T1, 'wf-1', { olderThanHours: -1 })).toThrow(/between 1 and 8760/);
    expect(() => buildScheduledTicketQuery(T1, 'wf-1', { cooldownHours: 'x' })).toThrow(/cooldownHours/);
  });
});
