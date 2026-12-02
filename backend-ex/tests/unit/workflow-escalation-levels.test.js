import { describe, it, expect, vi } from 'vitest';
import { createActionRunner } from '../../microservices/workflow-service/workflowActions.js';
import { ESCALATION_LEVELS, ESCALATION_REASONS } from '../../microservices/workflow-service/workflowActionsAdvanced.js';
import { createPushClient } from '../../microservices/workflow-service/workflowPush.js';

const T1 = '10000000-0000-0000-0000-000000000001';
const OWNER = '20000000-0000-0000-0000-000000000009';
const ALICE = '20000000-0000-0000-0000-000000000001'; // assignee, agent
const LEAD = '20000000-0000-0000-0000-000000000002'; // job title "Team Lead"
const MGR = '20000000-0000-0000-0000-000000000003'; // job title "Support Manager"
const DIRECTOR = '20000000-0000-0000-0000-000000000004'; // "Director of Operations"
const CHIEF = '20000000-0000-0000-0000-000000000005'; // "Chief Technology Officer"
const REPORTER = '20000000-0000-0000-0000-000000000006';
const WATCHER = '20000000-0000-0000-0000-000000000007';
const TEAM = '30000000-0000-0000-0000-000000000001';

function makeDb(state) {
  const handlers = [
    [/^SELECT id, status, priority, assigned_to, category, due_date, tags, team_id FROM tickets WHERE id = \$1 AND tenant_id = \$2 FOR UPDATE$/, (p) => [{ ...state.ticket }]],
    [/^UPDATE tickets SET escalation_level = GREATEST/, (p) => { state.ticket.escalation_level = Math.max(state.ticket.escalation_level || 0, p[2]); return { rows: [], rowCount: 1 }; }],
    [/^UPDATE tickets SET (.+), updated_at = NOW\(\) WHERE id = \$(\d+) AND tenant_id = \$(\d+) RETURNING \*$/, (p, sql) => {
      const m = /^UPDATE tickets SET (.+), updated_at = NOW\(\)/.exec(sql);
      for (const part of m[1].split(', ')) { const [col, ph] = part.split(' = '); state.ticket[col] = p[Number(ph.slice(1)) - 1]; }
      return [{ ...state.ticket }];
    }],
    [/^INSERT INTO ticket_activities/, (p) => { state.activities.push({ action: p[3], details: JSON.parse(p[4]) }); return { rows: [], rowCount: 1 }; }],
    [/^INSERT INTO ticket_escalations/, (p) => { state.escalations.push({ level: p[4], reason: p[5], reasonCode: p[6], notes: p[7], to: p[3], from: p[2] }); return { rows: [], rowCount: 1 }; }],
    [/^SELECT COALESCE\(MAX\(escalation_level\)/, () => [{ level: 1 }]],
    [/AND \(u.id::text = \$2 OR LOWER\(u.email\) = LOWER\(\$2\)\)/, (p) => state.users.filter((u) => u.id === p[1] || u.email === p[1])],
    // job-title candidates
    [/u.job_title ~\* ANY\(\$4\)/, (p) => {
      const patterns = p[3].map((x) => new RegExp(x.replace(/\\m/g, '\\b').replace(/\\M/g, '\\b'), 'i'));
      return state.users.filter((u) => !p[2].includes(u.id) && u.title && patterns.some((re) => re.test(u.title))).map((u) => ({ ...u, open_count: 0 }));
    }],
    [/ORDER BY \(m.role::text = 'tenant_admin'\) DESC/, (p) => state.users.filter((u) => ['tenant_admin', 'global_admin'].includes(u.role) && !p[2].includes(u.id))],
    [/m.role::text = \$2 AND COALESCE\(m.is_active, true\)/, (p) => state.users.filter((u) => u.role === p[1] && !p[2].includes(u.id))],
    [/^SELECT tm.manager_id FROM teams tm/, () => (state.teamManager ? [{ manager_id: state.teamManager }] : [])],
    [/^SELECT created_by FROM tickets/, () => [{ created_by: REPORTER }]],
    [/FROM ticket_watchers w/, () => state.watchers.map((user_id) => ({ user_id }))]
  ];
  const run = async (sql, params = []) => {
    const t = sql.replace(/\s+/g, ' ').trim();
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(t)) return { rows: [], rowCount: 0 };
    for (const [re, fn] of handlers) {
      if (re.test(t)) { const r = await fn(params, t); const rows = Array.isArray(r) ? r : r?.rows ?? []; return { rows, rowCount: r?.rowCount ?? rows.length }; }
    }
    throw new Error(`unexpected SQL: ${t.slice(0, 200)}`);
  };
  return { query: run, connect: async () => ({ query: run, release() {} }) };
}

function setup({ users, teamManager = MGR, settings = {} } = {}) {
  const state = {
    ticket: { id: 'TICK-1', tenant_id: T1, status: 'open', priority: 'medium', assigned_to: ALICE, category: 'Network', due_date: null, tags: [], team_id: TEAM, title: 'Switch down' },
    activities: [], escalations: [], watchers: [WATCHER], teamManager,
    users: users || [
      { id: ALICE, email: 'alice@t1.test', name: 'Alice', role: 'agent', title: 'Agent' },
      { id: LEAD, email: 'lead@t1.test', name: 'Lena Lead', role: 'agent', title: 'Team Lead' },
      { id: MGR, email: 'mgr@t1.test', name: 'Max Manager', role: 'agent', title: 'Support Manager' },
      { id: DIRECTOR, email: 'dir@t1.test', name: 'Dora Director', role: 'agent', title: 'Director of Operations' },
      { id: CHIEF, email: 'cto@t1.test', name: 'Cora Chief', role: 'tenant_admin', title: 'Chief Technology Officer' },
      { id: OWNER, email: 'owner@t1.test', name: 'Owner', role: 'tenant_admin', title: null },
      { id: REPORTER, email: 'rep@t1.test', name: 'Reporter', role: 'viewer', title: null },
      { id: WATCHER, email: 'w@t1.test', name: 'Watcher', role: 'agent', title: null }
    ]
  };
  const sent = [];
  const deps = {
    db: makeDb(state),
    notifier: { sendNotification: vi.fn(async (tenantId, userId, payload) => { sent.push({ userId, payload }); }), sendEmail: vi.fn() },
    tenantSettings: { get: vi.fn(async () => settings) },
    durable: true
  };
  const runner = createActionRunner(deps);
  const ctx = (extra = {}) => ({ tenantId: T1, ticket: { ...state.ticket }, workflowId: 'wf', executionId: 'ex', nodeId: 'n', actorUserId: OWNER, vars: {}, ...extra });
  return { state, runner, sent, deps, ctx };
}

describe('escalation levels L1-L4', () => {
  it('defines the HEAD levels and reasons', () => {
    expect(Object.entries(ESCALATION_LEVELS).map(([k, v]) => [k, v.label])).toEqual([['L1', 'Team lead'], ['L2', 'Manager'], ['L3', 'Director'], ['L4', 'Executive']]);
    expect(Object.keys(ESCALATION_REASONS)).toEqual(['sla_breach', 'customer_request', 'complexity', 'vip_customer', 'priority_change']);
  });

  it.each([['L1', LEAD], ['L2', MGR], ['L3', DIRECTOR], ['L4', CHIEF]])('%s picks the user whose job title matches and stores level + reason on the escalation and the activity', async (level, expected) => {
    const s = setup();
    const r = await s.runner.run('escalate', { level, reasonCode: 'vip_customer', reason: 'CEO is waiting' }, s.ctx());
    expect(s.state.ticket.assigned_to).toBe(expected);
    expect(s.state.ticket.escalation_level).toBe(Number(level[1]));
    expect(s.state.escalations[0]).toMatchObject({ level: Number(level[1]), reasonCode: 'vip_customer', to: expected, from: ALICE });
    expect(s.state.escalations[0].reason).toBe('VIP customer: CEO is waiting');
    const act = s.state.activities.find((a) => a.action === 'escalated').details;
    expect(act).toMatchObject({ level, levelLabel: ESCALATION_LEVELS[level].label, reasonCode: 'vip_customer', notes: 'CEO is waiting', escalatedTo: expected });
    expect(r.data).toMatchObject({ levelName: level, level: Number(level[1]) });
    expect(r.message).toContain(`Escalated to ${level}`);
  });

  it('falls back to the team manager (L1/L2) and a tenant admin (L3/L4) when no job title matches', async () => {
    const users = [
      { id: ALICE, email: 'alice@t1.test', name: 'Alice', role: 'agent', title: null },
      { id: MGR, email: 'mgr@t1.test', name: 'Max', role: 'agent', title: null },
      { id: OWNER, email: 'owner@t1.test', name: 'Owner', role: 'tenant_admin', title: null }
    ];
    for (const [level, expected] of [['L1', MGR], ['L2', MGR], ['L3', OWNER], ['L4', OWNER]]) {
      const s = setup({ users });
      await s.runner.run('escalate', { level }, s.ctx());
      expect(s.state.ticket.assigned_to, level).toBe(expected);
    }
  });

  it('a tenant setting maps a level to a user, a role or the team manager (and skips the current assignee)', async () => {
    const s = setup({ settings: { escalationLevels: { L2: DIRECTOR, L3: ['role:tenant_admin'], L1: ['alice@t1.test', 'team_manager'] } } });
    await s.runner.run('escalate', { level: 'L2' }, s.ctx());
    expect(s.state.ticket.assigned_to).toBe(DIRECTOR);
    const s2 = setup({ settings: { escalationLevels: { L3: 'role:tenant_admin' } } });
    await s2.runner.run('escalate', { level: 'L3' }, s2.ctx());
    expect([CHIEF, OWNER]).toContain(s2.state.ticket.assigned_to);
    const s3 = setup({ settings: { escalationLevels: { L1: ['alice@t1.test', 'team_manager'] } } });
    await s3.runner.run('escalate', { level: 'L1' }, s3.ctx());
    expect(s3.state.ticket.assigned_to).toBe(MGR); // Alice is the assignee, so the next entry wins
  });

  it('an explicit target wins over the level but the level is still recorded', async () => {
    const s = setup();
    await s.runner.run('escalate', { level: 'L4', escalateTo: 'lead@t1.test' }, s.ctx());
    expect(s.state.ticket.assigned_to).toBe(LEAD);
    expect(s.state.escalations[0].level).toBe(4);
  });

  it('accepts the old builder shape: reason is a reason code, notes is free text, level is optional', async () => {
    const s = setup();
    await s.runner.run('escalate', { level: 'L2', reason: 'sla_breach', notes: 'Due in 30 minutes' }, s.ctx());
    expect(s.state.escalations[0]).toMatchObject({ reasonCode: 'sla_breach', notes: 'Due in 30 minutes', reason: 'SLA breach risk: Due in 30 minutes' });
    const s2 = setup();
    await s2.runner.run('escalate', { escalateTo: MGR, reason: 'Breach soon' }, s2.ctx());
    expect(s2.state.escalations[0]).toMatchObject({ level: 1, reasonCode: null, reason: 'Breach soon' });
    expect(s2.state.ticket.escalation_level).toBeUndefined();
  });

  it('rejects an unknown level or reason code and reports when nobody matches', async () => {
    const s = setup();
    await expect(s.runner.run('escalate', { level: 'L9' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(s.runner.run('escalate', { level: 'L2', reasonCode: 'because' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    const lonely = setup({ users: [{ id: ALICE, email: 'alice@t1.test', name: 'Alice', role: 'agent', title: null }], teamManager: null });
    await expect(lonely.runner.run('escalate', { level: 'L3' }, lonely.ctx())).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_FOUND' });
  });

  it('notifyAll notifies target, previous assignee, reporter and watchers over in-app and email; default only target and previous assignee', async () => {
    const s = setup();
    await s.runner.run('escalate', { level: 'L2', notifyAll: true }, s.ctx());
    expect(new Set(s.sent.map((x) => x.userId))).toEqual(new Set([MGR, ALICE, REPORTER, WATCHER]));
    expect(s.sent[0].payload.channels).toEqual(['in_app', 'email']);
    const s2 = setup();
    await s2.runner.run('escalate', { level: 'L2' }, s2.ctx());
    expect(new Set(s2.sent.map((x) => x.userId))).toEqual(new Set([MGR, ALICE]));
    expect(s2.sent[0].payload.channels).toEqual(['in_app']);
  });

  it('a dry run resolves the level target without writing anything', async () => {
    const s = setup();
    const r = await s.runner.run('escalate', { level: 'L3', reasonCode: 'complexity' }, s.ctx({ dryRun: true }));
    expect(r.message).toMatch(/would escalate ticket to L3/);
    expect(r.data.escalatedTo.id).toBe(DIRECTOR);
    expect(s.state.escalations).toEqual([]);
    expect(s.state.ticket.assigned_to).toBe(ALICE);
  });
});

describe('send_notification push and all', () => {
  function notifySetup({ push, sms = true } = {}) {
    const s = setup();
    const http = vi.fn(async () => ({ status: 200, body: '{}' }));
    const pushed = [];
    const smsSent = [];
    const runner = createActionRunner({
      ...s.deps, http, assertSafeUrl: async () => undefined,
      push: push === null ? undefined : { toUser: vi.fn(async (a) => { if (push === 'fail') throw new Error('realtime down'); pushed.push(a); }) },
      integrations: sms ? { sendSms: vi.fn(async (a) => { if (sms === 'fail') throw new Error('Twilio SMS is not configured for this workspace'); smsSent.push(a); }) } : undefined
    });
    return { s, runner, http, pushed, smsSent };
  }

  it('push stores the in-app notification and pushes a toast to each recipient', async () => {
    const { s, runner, pushed } = notifySetup();
    const r = await runner.run('send_notification', { channel: 'push', recipients: 'alice@t1.test, mgr@t1.test', title: 'Heads up', message: 'Switch is down' }, s.ctx());
    expect(s.sent.map((x) => x.userId).sort()).toEqual([ALICE, MGR].sort());
    expect(s.sent[0].payload.channels).toEqual(['in_app']);
    expect(pushed.map((p) => p.userId).sort()).toEqual([ALICE, MGR].sort());
    expect(pushed[0]).toMatchObject({ tenantId: T1, title: 'Heads up', message: 'Switch is down', ticketId: 'TICK-1' });
    expect(r.data.channels.used.sort()).toEqual(['in_app', 'push']);
  });

  it('push without the realtime client still delivers in-app and says push was skipped', async () => {
    const { s, runner } = notifySetup({ push: null });
    const r = await runner.run('send_notification', { channel: 'push', recipients: 'alice@t1.test', message: 'x' }, s.ctx());
    expect(r.data.channels.used).toEqual(['in_app']);
    expect(r.data.channels.skipped[0]).toMatchObject({ channel: 'push' });
    const failing = notifySetup({ push: 'fail' });
    const r2 = await failing.runner.run('send_notification', { channel: 'push', recipients: 'alice@t1.test', message: 'x' }, failing.s.ctx());
    expect(r2.data.channels.skipped[0].reason).toMatch(/realtime down/);
  });

  it('all uses in-app, push and email for people, every webhook (Slack/Teams/generic by host) and SMS numbers', async () => {
    const { s, runner, http, pushed, smsSent } = notifySetup();
    const r = await runner.run('send_notification', {
      channel: 'all', message: 'Major incident',
      recipients: 'alice@t1.test, https://hooks.slack.com/services/T/B/x, https://example.webhook.office.com/webhookb2/abc, https://hooks.example.com/in, +15551234567'
    }, s.ctx());
    expect(s.sent[0].payload.channels).toEqual(['in_app', 'email']);
    expect(pushed).toHaveLength(1);
    expect(http).toHaveBeenCalledTimes(3);
    expect(smsSent).toEqual([{ tenantId: T1, to: '+15551234567', message: 'Major incident' }]);
    expect(r.data.channels.used.sort()).toEqual(['email', 'in_app', 'push', 'slack', 'sms', 'teams', 'webhook']);
    expect(r.data.channels.skipped).toEqual([]);
  });

  it('all skips channels that are not configured instead of failing, but fails when nothing was delivered', async () => {
    const { s, runner } = notifySetup({ sms: 'fail', push: 'fail' });
    const r = await runner.run('send_notification', { channel: 'all', message: 'x', recipients: 'alice@t1.test, +15551234567' }, s.ctx());
    expect(r.data.channels.used).toEqual(['in_app', 'email']);
    expect(r.data.channels.skipped.map((c) => c.channel).sort()).toEqual(['push', 'sms']);
    await expect(runner.run('send_notification', { channel: 'all', message: 'x', recipients: 'nobody-here' }, s.ctx())).rejects.toMatchObject({ code: 'NOTIFY_FAILED' });
  });

  it('dry run reports the channels it would use and sends nothing', async () => {
    const { s, runner, http, pushed } = notifySetup();
    const r = await runner.run('send_notification', { channel: 'all', message: 'x', recipients: 'alice@t1.test, +15551234567' }, s.ctx({ dryRun: true }));
    expect(r.data.channels).toEqual(['in_app', 'push', 'email', 'sms']);
    expect(s.sent).toEqual([]);
    expect(pushed).toEqual([]);
    expect(http).not.toHaveBeenCalled();
  });
});

describe('push client', () => {
  it('posts the toast to websocket-service with the service key', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }));
    const client = createPushClient({ fetchImpl, baseUrl: () => 'http://ws.test', env: { SERVICE_KEY: 'k'.repeat(40) } });
    await client.toUser({ tenantId: T1, userId: ALICE, title: 'T', message: 'M', ticketId: 'TICK-1' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://ws.test/internal/push');
    expect(init.headers['X-Service-Key']).toBe('k'.repeat(40));
    expect(JSON.parse(init.body)).toMatchObject({ tenantId: T1, userId: ALICE, event: 'notification', payload: { title: 'T', message: 'M', ticketId: 'TICK-1' } });
  });
  it('fails clearly without a service key or when the service refuses', async () => {
    await expect(createPushClient({ fetchImpl: vi.fn(), env: {} }).toUser({})).rejects.toThrow(/SERVICE_KEY/);
    const refused = createPushClient({ fetchImpl: vi.fn(async () => ({ ok: false, status: 403 })), baseUrl: () => 'http://x', env: { SERVICE_KEY: 'k'.repeat(40) } });
    await expect(refused.toUser({ tenantId: T1, userId: ALICE })).rejects.toThrow(/HTTP 403/);
  });
});

describe('websocket-service /internal/push', () => {
  const ROOM = (t, u) => `tenant:${t}:user:${u}`;
  async function call(headers, body, key = 'good') {
    const { createInternalPushHandler } = await import('../../microservices/websocket-service/internalPush.js');
    const emitted = [];
    const io = { to: vi.fn((room) => ({ emit: (event, payload) => emitted.push({ room, event, payload }) })) };
    const handler = createInternalPushHandler({ io, isValidServiceKey: (k) => k === key, userRoom: ROOM });
    const listeners = {};
    const req = { headers, on: (e, fn) => { listeners[e] = fn; } };
    const res = { status: null, body: null, writeHead(s) { this.status = s; }, end(b) { this.body = JSON.parse(b); } };
    handler(req, res);
    if (listeners.data) { listeners.data(typeof body === 'string' ? body : JSON.stringify(body)); listeners.end(); }
    return { res, emitted };
  }
  it('emits a notification to exactly one tenant-scoped user room', async () => {
    const { res, emitted } = await call({ 'x-service-key': 'good' }, { tenantId: T1, userId: ALICE, event: 'notification', payload: { title: 'T', message: 'M' } });
    expect(res.status).toBe(200);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ room: ROOM(T1, ALICE), event: 'notification', payload: { title: 'T', message: 'M' } });
  });
  it('refuses a wrong key, other events, malformed ids and bad JSON', async () => {
    expect((await call({ 'x-service-key': 'bad' }, {})).res.status).toBe(403);
    expect((await call({}, {})).res.status).toBe(403);
    expect((await call({ 'x-service-key': 'good' }, { tenantId: T1, userId: ALICE, event: 'ticket:created', payload: {} })).res.status).toBe(400);
    expect((await call({ 'x-service-key': 'good' }, { tenantId: 'x', userId: ALICE, event: 'notification' })).res.status).toBe(400);
    expect((await call({ 'x-service-key': 'good' }, '{nope')).res.status).toBe(400);
    const big = await call({ 'x-service-key': 'good' }, 'x'.repeat(20000));
    expect(big.res.status).toBe(413);
    expect(big.emitted).toEqual([]);
  });
});
