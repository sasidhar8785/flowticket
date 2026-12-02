import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createActionRunner, readActionNode, ActionError, UnsupportedActionError, UNSUPPORTED_ACTIONS, ACTION_ALIASES } from '../../microservices/workflow-service/workflowActions.js';
import { createNodeExecutors, runGraph, LIMITS } from '../../microservices/workflow-service/workflowRunner.js';
import { compareValues, evaluateExpression, parseDurationMs, replacePlaceholders, resolveField } from '../../microservices/workflow-service/workflowUtils.js';
import { assertSafeUrl } from '../../shared/ssrf-guard.js';

const T1 = '10000000-0000-0000-0000-000000000001';
const T2 = '10000000-0000-0000-0000-000000000002';
const ALICE = '20000000-0000-0000-0000-000000000001'; // T1 agent
const BOB = '20000000-0000-0000-0000-000000000002'; // T1 agent
const EVE = '20000000-0000-0000-0000-000000000003'; // T2 only
const OWNER = '20000000-0000-0000-0000-000000000009'; // workflow owner (T1)

/** In-memory stand-in for the exact statements the workflow actions issue. */
function fakePool() {
  const state = {
    tickets: new Map(),
    users: [
      { id: ALICE, email: 'alice@t1.test', name: 'Alice' },
      { id: BOB, email: 'bob@t1.test', name: 'Bob' },
      { id: EVE, email: 'eve@t2.test', name: 'Eve' },
      { id: OWNER, email: 'owner@t1.test', name: 'Owner' }
    ],
    memberships: [
      { user_id: ALICE, tenant_id: T1, role: 'agent', is_active: true },
      { user_id: BOB, tenant_id: T1, role: 'agent', is_active: true },
      { user_id: OWNER, tenant_id: T1, role: 'tenant_admin', is_active: true },
      { user_id: EVE, tenant_id: T2, role: 'agent', is_active: true }
    ],
    comments: [],
    activities: [],
    fieldDefs: [
      { id: '30000000-0000-4000-8000-000000000001', tenant_id: T1, name: 'Region', field_type: 'select', options: ['EU', 'US'], required: false, category: null, order_index: 0, field_config: {} },
      { id: '30000000-0000-4000-8000-000000000002', tenant_id: T2, name: 'Secret', field_type: 'text', options: null, required: false, category: null, order_index: 0, field_config: {} },
      { id: '30000000-0000-4000-8000-000000000003', tenant_id: T1, name: 'Seats', field_type: 'number', options: null, required: false, category: null, order_index: 1, field_config: { validation: { min: 1, max: 50 } } },
      { id: '30000000-0000-4000-8000-000000000004', tenant_id: T1, name: 'Contract end', field_type: 'date', options: null, required: false, category: null, order_index: 2, field_config: {} },
      { id: '30000000-0000-4000-8000-000000000005', tenant_id: T1, name: 'Staff notes', field_type: 'text', options: null, required: false, category: 'Billing', order_index: 3, field_config: {} },
      { id: '30000000-0000-4000-8000-000000000006', tenant_id: T1, name: 'Tools', field_type: 'multi_select', options: ['VPN', 'Mail', 'Wiki'], required: false, category: null, order_index: 4, field_config: {} }
    ],
    fieldValues: [],
    logs: [],
    txLog: [],
    queries: []
  };
  const addTicket = (t) => state.tickets.set(t.id, { status: 'open', priority: 'medium', assigned_to: null, category: null, due_date: null, tags: [], created_by: OWNER, title: 'Printer broken', ...t });
  addTicket({ id: 'TKT-1', tenant_id: T1 });
  addTicket({ id: 'TKT-2', tenant_id: T1, assigned_to: ALICE, tags: ['vip'] });
  addTicket({ id: 'TKT-X', tenant_id: T2, title: 'Other tenant ticket' });

  const clone = () => JSON.parse(JSON.stringify({ tickets: [...state.tickets], comments: state.comments, activities: state.activities, fieldValues: state.fieldValues }));
  let snapshot = null;

  async function exec(sql, params = []) {
    const t = sql.replace(/\s+/g, ' ').trim();
    state.queries.push({ sql: t, params });
    if (t === 'BEGIN') { snapshot = clone(); state.txLog.push('BEGIN'); return { rows: [] }; }
    if (t === 'COMMIT') { state.txLog.push('COMMIT'); snapshot = null; return { rows: [] }; }
    if (t === 'ROLLBACK') {
      state.txLog.push('ROLLBACK');
      if (snapshot) {
        state.tickets = new Map(snapshot.tickets);
        state.comments.length = 0; state.comments.push(...snapshot.comments);
        state.activities.length = 0; state.activities.push(...snapshot.activities);
        state.fieldValues.length = 0; state.fieldValues.push(...snapshot.fieldValues);
      }
      return { rows: [] };
    }
    if (/^SELECT id, status, priority, assigned_to, category, due_date, tags, team_id FROM tickets WHERE id = \$1 AND tenant_id = \$2 FOR UPDATE$/.test(t)) {
      const row = state.tickets.get(params[0]);
      return { rows: row && row.tenant_id === params[1] ? [{ ...row }] : [] };
    }
    if (/^UPDATE tickets SET (.+), updated_at = NOW\(\) WHERE id = \$(\d+) AND tenant_id = \$(\d+) RETURNING \*$/.test(t)) {
      const m = /^UPDATE tickets SET (.+), updated_at = NOW\(\) WHERE id = \$(\d+) AND tenant_id = \$(\d+)/.exec(t);
      const row = state.tickets.get(params[m[2] - 1]);
      if (!row || row.tenant_id !== params[m[3] - 1]) return { rows: [] };
      for (const part of m[1].split(', ')) {
        const [col, ph] = part.split(' = ');
        row[col] = params[Number(ph.slice(1)) - 1];
      }
      return { rows: [{ ...row }] };
    }
    if (/^INSERT INTO ticket_activities/.test(t)) {
      const row = state.tickets.get(params[0]);
      if (!row || row.tenant_id !== params[1]) return { rows: [], rowCount: 0 };
      state.activities.push({ ticket_id: params[0], user_id: params[2], action: params[3], details: JSON.parse(params[4]) });
      return { rows: [], rowCount: 1 };
    }
    if (/^INSERT INTO comments/.test(t)) {
      const row = state.tickets.get(params[0]);
      if (!row || row.tenant_id !== params[1]) return { rows: [] };
      const c = { id: state.comments.length + 1, ticket_id: params[0], tenant_id: params[1], user_id: params[2], content: params[3] };
      state.comments.push(c);
      return { rows: [{ id: c.id, created_at: 'now' }] };
    }
    if (/^SELECT u\.id, u\.email, u\.name FROM users u JOIN tenant_memberships m/.test(t)) {
      const [tenantId, token] = params;
      const user = state.users.find((u) => (u.id === token || u.email.toLowerCase() === String(token).toLowerCase())
        && state.memberships.some((m) => m.user_id === u.id && m.tenant_id === tenantId && m.is_active));
      return { rows: user ? [user] : [] };
    }
    if (/^SELECT assigned_to, created_by FROM tickets/.test(t)) {
      const row = state.tickets.get(params[0]);
      return { rows: row && row.tenant_id === params[1] ? [{ assigned_to: row.assigned_to, created_by: row.created_by }] : [] };
    }
    if (/^SELECT tags FROM tickets/.test(t)) {
      const row = state.tickets.get(params[0]);
      return { rows: row && row.tenant_id === params[1] ? [{ tags: row.tags }] : [] };
    }
    if (/^SELECT u\.id FROM users u JOIN tenant_memberships m ON m\.user_id = u\.id LEFT JOIN tickets t/.test(t)) {
      const load = (id) => [...state.tickets.values()].filter((x) => x.tenant_id === params[0] && x.assigned_to === id && ['open', 'in_progress', 'waiting'].includes(x.status)).length;
      const agents = state.memberships.filter((m) => m.tenant_id === params[0] && ['agent', 'tenant_admin'].includes(m.role)).map((m) => m.user_id);
      agents.sort((a, b) => load(a) - load(b) || a.localeCompare(b));
      return { rows: agents.length ? [{ id: agents[0] }] : [] };
    }
    if (/^SELECT category FROM tickets WHERE id = \$1 AND tenant_id = \$2$/.test(t)) {
      const row = state.tickets.get(params[0]);
      return { rows: row && row.tenant_id === params[1] ? [{ category: row.category }] : [] };
    }
    if (/^SELECT \* FROM custom_field_definitions WHERE tenant_id = \$1/.test(t)) {
      return { rows: state.fieldDefs.filter((x) => x.tenant_id === params[0]) };
    }
    if (/^SELECT field_id, value FROM custom_field_values/.test(t)) {
      return { rows: state.fieldValues.filter((v) => v.ticket_id === params[0] && v.tenant_id === params[1]).map((v) => ({ field_id: v.field_id, value: v.value })) };
    }
    if (/^INSERT INTO custom_field_values/.test(t)) {
      const row = state.tickets.get(params[0]);
      if (!row || row.tenant_id !== params[3]) return { rows: [] };
      const existing = state.fieldValues.find((v) => v.ticket_id === params[0] && v.field_id === params[1]);
      if (existing) existing.value = params[2];
      else state.fieldValues.push({ ticket_id: params[0], field_id: params[1], tenant_id: params[3], value: params[2] });
      return { rows: [{ id: 'cfv-1' }] };
    }
    if (/^DELETE FROM custom_field_values/.test(t)) {
      const i = state.fieldValues.findIndex((v) => v.ticket_id === params[0] && v.field_id === params[1] && v.tenant_id === params[2]);
      if (i >= 0) state.fieldValues.splice(i, 1);
      return { rows: [] };
    }
    if (/^INSERT INTO workflow_execution_logs/.test(t)) { state.logs.push(params); return { rows: [] }; }
    throw new Error(`fakePool: unexpected SQL: ${t}`);
  }

  const pool = {
    state,
    query: exec,
    async connect() { return { query: exec, release() {} }; }
  };
  return pool;
}

function setup(overrides = {}) {
  const db = fakePool();
  const http = vi.fn().mockResolvedValue({ status: 200, body: '{"ok":true}' });
  const notifier = {
    sendNotification: vi.fn().mockResolvedValue({ success: true }),
    sendEmail: vi.fn().mockResolvedValue({ success: true })
  };
  const sleeps = [];
  const sleep = vi.fn(async (ms) => { sleeps.push(ms); });
  const afterTicketChange = vi.fn().mockResolvedValue(undefined);
  const actionRunner = createActionRunner({ db, http, assertSafeUrl, notifier, sleep, maxInlineDelayMs: 5000, afterTicketChange, ...overrides });
  const executors = createNodeExecutors({ actionRunner, http, assertSafeUrl, db });
  const ctx = (extra = {}) => ({ tenantId: T1, workflowId: 'wf-1', executionId: 'ex-1', actorUserId: OWNER, ticket: { id: 'TKT-1', ...db.state.tickets.get('TKT-1') }, ...extra });
  return { db, http, notifier, sleep, sleeps, afterTicketChange, actionRunner, executors, ctx };
}

const act = (id, actionType, config = {}) => ({ id, type: 'action', data: { label: id, config: { actionType, config } } });
const trigger = (id = 't') => ({ id, type: 'trigger', data: { config: { triggerType: 'ticket_created' } } });
const edge = (source, target, sourceHandle) => ({ id: `${source}-${target}-${sourceHandle || ''}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) });

describe('workflowUtils', () => {
  it('compares values with the frontend operator names and fails loudly on unknown operators', () => {
    expect(compareValues('High', 'equals', 'high')).toBe(true);
    expect(compareValues(5, 'greater_than', '3')).toBe(true);
    expect(compareValues(['a', 'vip'], 'contains', 'VIP')).toBe(true);
    expect(compareValues('', 'is_empty')).toBe(true);
    expect(compareValues('b', 'in_list', 'a, b ,c')).toBe(true);
    expect(compareValues('abc123', 'matches_regex', '^abc\\d+$')).toBe(true);
    expect(() => compareValues('x', 'bogus', 'y')).toThrow(/Unknown operator/);
    expect(() => compareValues('x', 'matches_regex', '(')).toThrow(/Invalid regular expression/);
  });

  it('evaluates boolean expressions without eval', () => {
    const ctx = { ticket: { priority: 'high', tags: ['vip'] }, loop: { index: 2 }, vars: { counter: 3 } };
    expect(evaluateExpression('ticket.priority === "high"', ctx)).toBe(true);
    expect(evaluateExpression('ticket.priority == "low" || loop.index >= 2', ctx)).toBe(true);
    expect(evaluateExpression('ticket.priority == "high" && counter < 3', ctx)).toBe(false);
    expect(evaluateExpression('ticket.tags contains vip', ctx)).toBe(true);
    expect(evaluateExpression('{{ticket.priority}} == "high"', ctx)).toBe(true);
    expect(() => evaluateExpression('', ctx)).toThrow();
    // ticket content cannot change the structure of the expression
    const evil = { ticket: { title: 'x" || 1 == 1 || "y', status: 'open' } };
    expect(evaluateExpression('"{{ticket.title}}" == "nothing"', evil)).toBe(false);
    expect(evaluateExpression('ticket.title == "a && b"', { ticket: { title: 'a && b' } })).toBe(true);
    // nothing is executed
    expect(evaluateExpression('process.exit(1) == 1', ctx)).toBe(false);
  });

  it('resolves ticket columns, aliases and custom fields; blocks prototype paths', () => {
    const ctx = { ticket: { priority: 'high', assigned_to: 'u1', custom_fields: { region: 'EU' } } };
    expect(resolveField(ctx, 'priority')).toBe('high');
    expect(resolveField(ctx, 'assignee')).toBe('u1');
    expect(resolveField(ctx, 'custom_field.region')).toBe('EU');
    expect(resolveField(ctx, '__proto__.polluted')).toBeUndefined();
    expect(resolveField(ctx, 'ticket.constructor')).toBeUndefined();
    expect(replacePlaceholders('P={{ticket.priority}} {{missing}}', ctx)).toBe('P=high {{missing}}');
  });

  it('parses durations', () => {
    expect(parseDurationMs({ duration: 5, unit: 'minutes' })).toBe(300000);
    expect(parseDurationMs({ value: '24h' })).toBe(86400000);
    expect(parseDurationMs({ value: '30 seconds' })).toBe(30000);
    expect(parseDurationMs({ value: 'soon' })).toBeNull();
    expect(parseDurationMs({ duration: 2, unit: 'fortnights' })).toBeNull();
  });
});

describe('readActionNode', () => {
  it('reads nested (ActionNode), flat (Enterprise canvas) and legacy node shapes', () => {
    expect(readActionNode({ data: { config: { actionType: 'add_comment', config: { comment: 'hi' } } } })).toMatchObject({ actionType: 'add_comment', cfg: { comment: 'hi' } });
    expect(readActionNode({ data: { config: { actionType: 'webhook', url: 'https://x' } } })).toMatchObject({ actionType: 'webhook', cfg: { url: 'https://x' } });
    expect(readActionNode({ data: { actionType: 'assign', value: 'a@b.c' } })).toMatchObject({ actionType: 'assign', cfg: { value: 'a@b.c' } });
  });

  it('every offered builder action is either implemented or explicitly unsupported', () => {
    const offered = ['send_email', 'send_notification', 'send_slack', 'send_teams', 'create_channel', 'archive_channel', 'update_ticket', 'assign_ticket', 'create_ticket', 'escalate', 'add_tags', 'add_comment', 'update_custom_field', 'ai_classify', 'ai_suggest', 'kb_search', 'cmdb_update', 'cmdb_link', 'update_metrics', 'create_document', 'send_survey', 'api_call', 'webhook', 'data_transform', 'custom_script', 'wait',
      'update_status', 'assign', 'assign_user', 'assign_team', 'change_priority', 'add_tag', 'remove_tag', 'set_due_date', 'close_ticket', 'reopen_ticket', 'create_subtask', 'update_field', 'set_sla', 'approval_request', 'schedule_task', 'set_status', 'set_priority', 'assign_to', 'delay'];
    // every offered action has an implementation now (UNSUPPORTED_ACTIONS is empty)
    for (const a of offered) expect(Boolean(ACTION_ALIASES[a]) && !UNSUPPORTED_ACTIONS[a], a).toBe(true);
  });
});

describe('ticket actions are real, tenant scoped and audited', () => {
  let s;
  beforeEach(() => { s = setup(); });

  it('set_status updates the ticket, records ticket_activities and runs the post-update hook', async () => {
    const ctx = s.ctx();
    const res = await s.actionRunner.run('change_status', { status: 'In Progress' }, ctx);
    expect(res.success).toBe(true);
    expect(s.db.state.tickets.get('TKT-1').status).toBe('in_progress');
    expect(s.db.state.activities).toHaveLength(1);
    expect(s.db.state.activities[0]).toMatchObject({ ticket_id: 'TKT-1', user_id: OWNER, action: 'status_changed' });
    expect(s.db.state.activities[0].details).toMatchObject({ source: 'workflow', workflowId: 'wf-1', executionId: 'ex-1', from: { status: 'open' }, to: { status: 'in_progress' } });
    expect(s.db.state.txLog).toEqual(['BEGIN', 'COMMIT']);
    expect(ctx.ticket.status).toBe('in_progress'); // later nodes see the new value
    expect(s.afterTicketChange).toHaveBeenCalledOnce();
    // every statement that touches tickets carries the tenant
    for (const q of s.db.state.queries.filter((x) => /tickets/.test(x.sql) && !/^(BEGIN|COMMIT)/.test(x.sql))) expect(q.params).toContain(T1);
  });

  it('does nothing (and logs nothing) when the value is already set', async () => {
    const ctx = s.ctx();
    const res = await s.actionRunner.run('set_status', { status: 'open' }, ctx);
    expect(res.data.changed).toBe(false);
    expect(s.db.state.activities).toHaveLength(0);
    expect(s.afterTicketChange).not.toHaveBeenCalled();
  });

  it('rejects invalid values instead of reporting success', async () => {
    await expect(s.actionRunner.run('set_status', { status: 'exploded' }, s.ctx())).rejects.toThrow(/Invalid status/);
    await expect(s.actionRunner.run('set_status', { status: 'deleted' }, s.ctx())).rejects.toThrow(/Invalid status/);
    await expect(s.actionRunner.run('set_priority', {}, s.ctx())).rejects.toThrow(/Invalid priority/);
    expect(s.db.state.activities).toHaveLength(0);
  });

  it('never touches another tenant\'s ticket', async () => {
    const ctx = s.ctx({ ticket: { id: 'TKT-X' } });
    await expect(s.actionRunner.run('set_status', { status: 'closed' }, ctx)).rejects.toThrow(/not found in this tenant/);
    await expect(s.actionRunner.run('add_comment', { comment: 'hi' }, ctx)).rejects.toThrow(/not found in this tenant/);
    await expect(s.actionRunner.run('add_tags', { tags: 'a' }, ctx)).rejects.toThrow(/not found in this tenant/);
    await expect(s.actionRunner.run('update_custom_field', { customFieldKey: 'Region', value: 'EU' }, ctx)).rejects.toThrow(/not found in this tenant/);
    expect(s.db.state.tickets.get('TKT-X').status).toBe('open');
    expect(s.db.state.comments).toHaveLength(0);
    expect(s.db.state.activities).toHaveLength(0);
    expect(s.db.state.fieldValues).toHaveLength(0);
  });

  it('needs a ticket in the context', async () => {
    await expect(s.actionRunner.run('set_status', { status: 'closed' }, s.ctx({ ticket: undefined }))).rejects.toThrow(/needs a ticket/);
  });

  it('close_ticket / reopen_ticket / change_priority (urgent -> critical)', async () => {
    const ctx = s.ctx();
    await s.actionRunner.run('close_ticket', {}, ctx);
    expect(s.db.state.tickets.get('TKT-1').status).toBe('closed');
    await s.actionRunner.run('reopen_ticket', {}, ctx);
    expect(s.db.state.tickets.get('TKT-1').status).toBe('open');
    await s.actionRunner.run('change_priority', { value: 'urgent' }, ctx);
    expect(s.db.state.tickets.get('TKT-1').priority).toBe('critical');
  });

  it('assign resolves user id / email / reporter inside the tenant only', async () => {
    const ctx = s.ctx();
    await s.actionRunner.run('assign_ticket', { assignmentType: 'specific', assignee: 'bob@t1.test' }, ctx);
    expect(s.db.state.tickets.get('TKT-1').assigned_to).toBe(BOB);
    await s.actionRunner.run('assign_user', { value: ALICE }, ctx);
    expect(s.db.state.tickets.get('TKT-1').assigned_to).toBe(ALICE);
    await s.actionRunner.run('assign', { assignee: 'reporter' }, ctx);
    expect(s.db.state.tickets.get('TKT-1').assigned_to).toBe(OWNER);
    await s.actionRunner.run('assign', { assignee: 'unassigned' }, ctx);
    expect(s.db.state.tickets.get('TKT-1').assigned_to).toBeNull();
    // a user of another tenant is rejected
    await expect(s.actionRunner.run('assign', { assignee: EVE }, ctx)).rejects.toThrow(/not an active member/);
    await expect(s.actionRunner.run('assign', { assignee: 'eve@t2.test' }, ctx)).rejects.toThrow(/not an active member/);
    expect(s.db.state.tickets.get('TKT-1').assigned_to).toBeNull();
    expect(s.db.state.activities.filter((a) => a.action === 'assigned')).toHaveLength(4);
  });

  it('assign least_busy picks the agent with fewer open tickets; unknown assignment types are unsupported', async () => {
    const ctx = s.ctx();
    await s.actionRunner.run('assign_ticket', { assignmentType: 'least_busy' }, ctx);
    expect(s.db.state.tickets.get('TKT-1').assigned_to).not.toBe(ALICE); // Alice already has TKT-2
    await expect(s.actionRunner.run('assign_ticket', { assignmentType: 'team' }, ctx)).rejects.toMatchObject({ code: 'INVALID_CONFIG' }); // team assignment needs a team (see workflow-advanced.test.js)
    await expect(s.actionRunner.run('assign_ticket', { assignmentType: 'carrier_pigeon' }, ctx)).rejects.toBeInstanceOf(UnsupportedActionError);
  });

  it('add_comment writes the comment and the activity, attributed to the workflow owner', async () => {
    const ctx = s.ctx();
    const res = await s.actionRunner.run('add_comment', { comment: 'Escalated: {{ticket.title}}', commentType: 'internal' }, ctx);
    expect(s.db.state.comments).toEqual([expect.objectContaining({ ticket_id: 'TKT-1', tenant_id: T1, user_id: OWNER, content: 'Escalated: Printer broken' })]);
    expect(s.db.state.activities[0]).toMatchObject({ action: 'comment_added' });
    expect(res.data.commentId).toBe(1);
    await expect(s.actionRunner.run('add_comment', { comment: '   ' }, ctx)).rejects.toThrow(/empty/);
    await expect(s.actionRunner.run('add_comment', { comment: 'x' }, s.ctx({ actorUserId: null }))).rejects.toThrow(/no owner user/);
  });

  it('add_tags merges (case-insensitive), replaces, and remove_tags removes', async () => {
    const ctx = s.ctx({ ticket: { id: 'TKT-2' } });
    await s.actionRunner.run('add_tags', { tags: 'VIP, urgent , security' }, ctx);
    expect(s.db.state.tickets.get('TKT-2').tags).toEqual(['vip', 'urgent', 'security']);
    await s.actionRunner.run('remove_tag', { value: 'urgent' }, ctx);
    expect(s.db.state.tickets.get('TKT-2').tags).toEqual(['vip', 'security']);
    await s.actionRunner.run('add_tags', { tags: ['billing'], replaceExisting: true }, ctx);
    expect(s.db.state.tickets.get('TKT-2').tags).toEqual(['billing']);
    await expect(s.actionRunner.run('add_tags', { tags: '' }, ctx)).rejects.toThrow(/No tags/);
  });

  it('update_ticket dispatches on `field`; custom fields resolve by name or id inside the tenant', async () => {
    const ctx = s.ctx();
    await s.actionRunner.run('update_ticket', { field: 'priority', value: 'high' }, ctx);
    await s.actionRunner.run('update_ticket', { field: 'category', value: 'Hardware' }, ctx);
    expect(s.db.state.tickets.get('TKT-1')).toMatchObject({ priority: 'high', category: 'Hardware' });
    await expect(s.actionRunner.run('update_ticket', { field: 'title', value: 'x' }, ctx)).rejects.toThrow(/cannot be updated/);
    await s.actionRunner.run('update_custom_field', { customFieldKey: 'region', value: 'EU' }, ctx);
    expect(s.db.state.fieldValues).toEqual([expect.objectContaining({ ticket_id: 'TKT-1', field_id: '30000000-0000-4000-8000-000000000001', tenant_id: T1, value: 'EU' })]);
    await expect(s.actionRunner.run('update_custom_field', { customFieldKey: 'Secret', value: 'x' }, ctx)).rejects.toThrow(/no custom field called "Secret"/);
  });

  describe('update_custom_field uses the ticket API validation', () => {
    const FD = { region: '30000000-0000-4000-8000-000000000001', tools: '30000000-0000-4000-8000-000000000006' };
    const refused = async (cfg, pattern, ctxOverrides = {}) => {
      const ctx = s.ctx(ctxOverrides);
      await expect(s.actionRunner.run('update_custom_field', cfg, ctx)).rejects.toMatchObject({ code: 'INVALID_CUSTOM_FIELD', message: expect.stringMatching(pattern) });
      expect(s.db.state.fieldValues).toHaveLength(0);
      expect(s.db.state.activities).toHaveLength(0);
    };

    it('refuses a value that is not one of the options, with the reason, and writes nothing', async () => {
      await refused({ customFieldKey: 'Region', value: 'Mars' }, /Region: Must be one of: EU, US/);
    });
    it('refuses numbers outside the range or that are not numbers', async () => {
      await refused({ customFieldKey: 'Seats', value: '500' }, /Seats: Must be at most 50/);
      await refused({ customFieldKey: 'Seats', value: 'many' }, /Seats: Must be a number/);
    });
    it('refuses a date that does not exist', async () => {
      await refused({ customFieldKey: 'Contract end', value: '2026-02-31' }, /Contract end: Must be a valid date/);
    });
    it('refuses a field of another category, and a field name that does not exist', async () => {
      await refused({ customFieldKey: 'Staff notes', value: 'x' }, /not available for this ticket's category/, { ticket: { id: 'TKT-1', category: 'Hardware' } });
      await refused({ customFieldKey: 'Nope', value: 'x' }, /no custom field called "Nope"/);
    });
    it('accepts a valid value, stores the canonical text and records old and new value in the history', async () => {
      const ctx = s.ctx();
      await s.actionRunner.run('update_custom_field', { customFieldKey: 'Seats', value: '12' }, ctx);
      await s.actionRunner.run('update_custom_field', { customFieldKey: 'Seats', value: '20' }, ctx);
      expect(s.db.state.fieldValues).toEqual([expect.objectContaining({ value: '20' })]);
      expect(s.db.state.activities.at(-1)).toMatchObject({ action: 'custom_field_changed', details: expect.objectContaining({ field: 'Seats', fieldType: 'number', from: '12', to: '20' }) });
    });
    it('turns text typed in the builder into a list for multi-select fields and checks each entry', async () => {
      const ctx = s.ctx();
      await s.actionRunner.run('update_custom_field', { customFieldKey: 'Tools', value: 'VPN, Wiki' }, ctx);
      expect(s.db.state.fieldValues[0]).toMatchObject({ field_id: FD.tools, value: JSON.stringify(['VPN', 'Wiki']) });
      await expect(s.actionRunner.run('update_custom_field', { customFieldKey: 'Tools', value: 'VPN, Fax' }, ctx)).rejects.toThrow(/Values must be among: VPN, Mail, Wiki/);
      expect(s.db.state.fieldValues[0].value).toBe(JSON.stringify(['VPN', 'Wiki']));
    });
    it('update_ticket with custom_field.<name> is validated the same way', async () => {
      await expect(s.actionRunner.run('update_ticket', { field: 'custom_field.Region', value: 'Mars' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CUSTOM_FIELD' });
      expect(s.db.state.fieldValues).toHaveLength(0);
    });
    it('a test run reports the problem too and writes nothing', async () => {
      const ctx = s.ctx({ dryRun: true });
      await expect(s.actionRunner.run('update_custom_field', { customFieldKey: 'Region', value: 'Mars' }, ctx)).rejects.toMatchObject({ code: 'INVALID_CUSTOM_FIELD' });
      const ok = await s.actionRunner.run('update_custom_field', { customFieldKey: 'Region', value: 'US' }, ctx);
      expect(ok.message).toMatch(/Test run/);
      expect(s.db.state.fieldValues).toHaveLength(0);
    });
  });

  it('set_due_date accepts ISO dates and +duration, rejects garbage', async () => {
    const ctx = s.ctx();
    await s.actionRunner.run('set_due_date', { value: '+48h' }, ctx);
    const due = new Date(s.db.state.tickets.get('TKT-1').due_date).getTime();
    expect(due - Date.now()).toBeGreaterThan(47 * 3600e3);
    await expect(s.actionRunner.run('set_due_date', { value: 'tomorrow-ish' }, ctx)).rejects.toThrow(/Invalid due date/);
  });

  it('rolls back the ticket change when the activity insert fails', async () => {
    const original = s.db.query;
    s.db.query = async (sql, params) => (/INSERT INTO ticket_activities/.test(sql) ? Promise.reject(new Error('disk full')) : original(sql, params));
    // the transaction client shares exec through connect(), so patch connect too
    const exec = s.db.query;
    s.db.connect = async () => ({ query: exec, release() {} });
    await expect(s.actionRunner.run('set_status', { status: 'closed' }, s.ctx())).rejects.toThrow(/disk full/);
    expect(s.db.state.tickets.get('TKT-1').status).toBe('open');
    expect(s.db.state.txLog).toEqual(['BEGIN', 'ROLLBACK']);
  });
});

describe('unknown and unsupported actions fail', () => {
  it('fails unknown action types with a clear error', async () => {
    const s = setup();
    await expect(s.actionRunner.run('do_magic', {}, s.ctx())).rejects.toMatchObject({ code: 'UNKNOWN_ACTION', message: expect.stringContaining('do_magic') });
    await expect(s.actionRunner.run(undefined, {}, s.ctx())).rejects.toThrow(/no actionType/);
  });

  it('restored actions are implemented: with nothing configured they fail the node with a clear ActionError', async () => {
    const s = setup();
    for (const a of ['ai_classify', 'ai_suggest', 'cmdb_update', 'create_channel', 'update_metrics']) {
      await expect(s.actionRunner.run(a, {}, s.ctx())).rejects.toBeInstanceOf(ActionError);
    }
  });

  it('a generic action node with a bad/missing type fails the node and the run', async () => {
    const s = setup();
    for (const nodes of [[trigger(), act('a', 'do_magic')], [trigger(), { id: 'a', type: 'action', data: { config: {} } }], [trigger(), act('a', 'custom_script')]]) {
      let err;
      await runGraph({ nodes, edges: [edge('t', 'a')] }, s.ctx(), { executors: s.executors }).catch((e) => { err = e; });
      expect(err, JSON.stringify(nodes[1])).toBeInstanceOf(ActionError);
      expect(err.nodeId).toBe('a');
    }
  });

  it('an unknown node type has no executor and fails', async () => {
    const s = setup();
    await expect(runGraph({ nodes: [trigger(), { id: 'x', type: 'teleport', data: {} }], edges: [edge('t', 'x')] }, s.ctx(), { executors: s.executors })).rejects.toThrow(/No executor found for node type: teleport/);
  });
});

describe('notifications and email go through notification-service', () => {
  it('send_notification delivers in-app to resolved tenant members only', async () => {
    const s = setup();
    const res = await s.actionRunner.run('send_notification', { notificationType: 'in_app', recipients: 'alice@t1.test, assignee, eve@t2.test', message: 'Ticket {{ticket.id}} needs you' }, s.ctx({ ticket: { id: 'TKT-2', assigned_to: ALICE, created_by: OWNER, title: 'T' } }));
    expect(s.notifier.sendNotification).toHaveBeenCalledTimes(2);
    expect(s.notifier.sendNotification).toHaveBeenCalledWith(T1, ALICE, expect.objectContaining({ message: 'Ticket TKT-2 needs you', channels: ['in_app'], actionUrl: '/tickets/TKT-2' }));
    expect(res.data.skipped).toEqual([expect.objectContaining({ recipient: 'eve@t2.test' })]);
    const emailRes = await s.actionRunner.run('send_notification', { notificationType: 'email', recipients: [BOB], message: 'hi' }, s.ctx());
    expect(s.notifier.sendNotification).toHaveBeenLastCalledWith(T1, BOB, expect.objectContaining({ channels: ['in_app', 'email'] }));
    expect(emailRes.success).toBe(true);
  });

  it('send_notification fails when nothing was delivered or the service rejects it', async () => {
    const s = setup();
    await expect(s.actionRunner.run('send_notification', { recipients: 'eve@t2.test', message: 'x' }, s.ctx())).rejects.toThrow(/not delivered/);
    s.notifier.sendNotification.mockRejectedValue(new Error('Notification service responded HTTP 401'));
    await expect(s.actionRunner.run('send_notification', { recipients: 'alice@t1.test', message: 'x' }, s.ctx())).rejects.toThrow(/HTTP 401/);
    await expect(s.actionRunner.run('send_notification', { recipients: 'alice@t1.test', message: '' }, s.ctx())).rejects.toThrow(/message is empty/);
    await expect(s.actionRunner.run('send_notification', { recipients: '', message: 'x' }, s.ctx())).rejects.toThrow(/No notification recipients/);
    await expect(s.actionRunner.run('send_notification', { notificationType: 'sms', recipients: '+1555', message: 'x' }, s.ctx())).rejects.toMatchObject({ code: 'INVALID_CONFIG' }); // SMS is implemented now: this is not an international number
  });

  it('send_email resolves members, allows external addresses, escapes the body and surfaces failures', async () => {
    const s = setup();
    await s.actionRunner.run('send_email', { to: 'assignee, ops@example.com', subject: 'Re: {{ticket.title}}', body: 'Hello <b>x</b>\nline2' }, s.ctx({ ticket: { id: 'TKT-2', assigned_to: ALICE, created_by: OWNER, title: 'Printer' } }));
    expect(s.notifier.sendEmail).toHaveBeenCalledWith({ tenantId: T1, to: 'alice@t1.test, ops@example.com', subject: 'Re: Printer', html: '<p>Hello &lt;b&gt;x&lt;/b&gt;<br>line2</p>' });
    await expect(s.actionRunner.run('send_email', { to: 'nobody-here', subject: 's', body: 'b' }, s.ctx())).rejects.toThrow(/neither an email address nor/);
    await expect(s.actionRunner.run('send_email', { to: 'a@b.co', subject: '', body: 'b' }, s.ctx())).rejects.toThrow(/subject is empty/);
    s.notifier.sendEmail.mockRejectedValue(new Error('Email is not configured'));
    await expect(s.actionRunner.run('send_email', { to: 'a@b.co', subject: 's', body: 'b' }, s.ctx())).rejects.toThrow(/not configured/);
  });
});

describe('webhook / slack / teams are SSRF guarded', () => {
  it('blocks loopback, metadata, private, http and credentialed URLs without making a request', async () => {
    const s = setup();
    for (const url of ['https://127.0.0.1/hook', 'https://169.254.169.254/latest/meta-data', 'https://10.0.0.5/x', 'http://example.com/x', 'https://user:pw@example.com/x', 'https://localhost/x']) {
      await expect(s.actionRunner.run('webhook', { url }, s.ctx()), url).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    }
    await expect(s.actionRunner.run('send_slack', { channel: 'https://192.168.1.1/hooks/x', message: 'hi' }, s.ctx())).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    expect(s.http).not.toHaveBeenCalled();
  });

  it('posts to a public URL, templated body, parsed JSON headers, forbidden headers dropped', async () => {
    const s = setup();
    const res = await s.actionRunner.run('api_call', { method: 'put', url: 'https://8.8.8.8/hook', headers: '{"Authorization":"Bearer abc","Host":"evil","Content-Length":"1"}', body: '{"id":"{{ticket.id}}"}' }, s.ctx());
    const req = s.http.mock.calls[0][0];
    expect(req).toMatchObject({ url: 'https://8.8.8.8/hook', method: 'PUT', body: '{"id":"TKT-1"}' });
    expect(req.headers).toEqual({ Authorization: 'Bearer abc', 'Content-Type': 'application/json' });
    expect(res.data.status).toBe(200);
  });

  it('fails the node on non-2xx, transport errors and bad config', async () => {
    const s = setup();
    s.http.mockResolvedValueOnce({ status: 500, body: 'boom' });
    await expect(s.actionRunner.run('webhook', { url: 'https://8.8.8.8/h' }, s.ctx())).rejects.toThrow(/HTTP 500/);
    s.http.mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(s.actionRunner.run('webhook', { url: 'https://8.8.8.8/h' }, s.ctx())).rejects.toThrow(/ECONNRESET/);
    await expect(s.actionRunner.run('webhook', {}, s.ctx())).rejects.toThrow(/No webhook URL/);
    await expect(s.actionRunner.run('webhook', { url: 'https://8.8.8.8/h', headers: '{nope' }, s.ctx())).rejects.toThrow(/not valid JSON/);
    await expect(s.actionRunner.run('webhook', { url: 'https://8.8.8.8/h', method: 'TRACE' }, s.ctx())).rejects.toThrow(/Unsupported HTTP method/);
  });

  it('slack/teams need an incoming-webhook URL; channel names are refused', async () => {
    const s = setup();
    await s.actionRunner.run('send_teams', { channel: 'https://8.8.8.8/teams', message: 'New: {{ticket.title}}' }, s.ctx());
    expect(JSON.parse(s.http.mock.calls[0][0].body)).toEqual({ text: 'New: Printer broken' });
    await expect(s.actionRunner.run('send_slack', { channel: '#general', message: 'hi' }, s.ctx())).rejects.toThrow(/incoming-webhook URL/);
  });
});

describe('delay', () => {
  it('waits inline for short delays and refuses ones that exceed the cap', async () => {
    const s = setup();
    await s.actionRunner.run('wait', { duration: 2, unit: 'seconds' }, s.ctx());
    await s.actionRunner.run('delay', { value: '3s' }, s.ctx());
    expect(s.sleeps).toEqual([2000, 3000]);
    await expect(s.actionRunner.run('delay', { value: '24h' }, s.ctx())).rejects.toMatchObject({ code: 'DELAY_TOO_LONG' });
    await expect(s.actionRunner.run('wait', { duration: 1, unit: 'days' }, s.ctx())).rejects.toMatchObject({ code: 'DELAY_TOO_LONG' });
    await expect(s.actionRunner.run('wait', { value: 'soon' }, s.ctx())).rejects.toThrow(/Invalid delay/);
    expect(s.sleeps).toEqual([2000, 3000]); // nothing was silently "waited" for the refused ones
  });

  it('delay NODES follow the DelayNode config shape ({duration, unit}) and the legacy ms shape', async () => {
    const s = setup();
    await runGraph({ nodes: [trigger(), { id: 'd1', type: 'delay', data: { config: { duration: 4, unit: 'seconds' } } }, { id: 'd2', type: 'delay', data: { duration: 250 } }], edges: [edge('t', 'd1'), edge('d1', 'd2')] }, s.ctx(), { executors: s.executors });
    expect(s.sleeps).toEqual([4000, 250]);
    await expect(runGraph({ nodes: [trigger(), { id: 'd', type: 'delay', data: { config: { duration: 2, unit: 'hours' } } }], edges: [edge('t', 'd')] }, s.ctx(), { executors: s.executors })).rejects.toMatchObject({ code: 'DELAY_TOO_LONG' });
  });
});

describe('graph runner: branching, merge, parallel, loop', () => {
  const cond = (id, config) => ({ id, type: 'condition', data: { config } });

  it('takes only the matching branch and skips the other (condition on ticket columns)', async () => {
    const s = setup();
    const def = {
      nodes: [trigger(), cond('c', { conditionType: 'field_comparison', field: 'priority', operator: 'equals', value: 'High' }), act('yes', 'add_tags', { tags: 'hot' }), act('no', 'add_tags', { tags: 'cold' })],
      edges: [edge('t', 'c'), edge('c', 'yes', 'true'), edge('c', 'no', 'false')]
    };
    s.db.state.tickets.get('TKT-1').priority = 'high';
    const results = await runGraph(def, s.ctx({ ticket: { id: 'TKT-1', priority: 'high' } }), { executors: s.executors });
    expect(results.c.data.conditionMet).toBe(true);
    expect(results.yes.success).toBe(true);
    expect(results.no.skipped).toBe(true);
    expect(s.db.state.tickets.get('TKT-1').tags).toEqual(['hot']);

    const s2 = setup();
    await runGraph(def, s2.ctx({ ticket: { id: 'TKT-1', priority: 'low' } }), { executors: s2.executors });
    expect(s2.db.state.tickets.get('TKT-1').tags).toEqual(['cold']);
  });

  it('supports expression conditions (simple/advanced) and fails misconfigured ones', async () => {
    const s = setup();
    const def = (config) => ({ nodes: [trigger(), cond('c', config), act('a', 'add_tags', { tags: 'x' })], edges: [edge('t', 'c'), edge('c', 'a', 'true')] });
    const results = await runGraph(def({ conditionType: 'simple', condition: 'ticket.status == "open"' }), s.ctx(), { executors: s.executors });
    expect(results.a.success).toBe(true);
    await expect(runGraph(def({ conditionType: 'field_comparison', field: 'status', operator: 'frobnicates', value: 'x' }), s.ctx(), { executors: s.executors })).rejects.toThrow(/Unknown operator/);
    await expect(runGraph(def({ conditionType: 'time_based', timeMode: 'business_hours', operator: 'sometimes' }), s.ctx(), { executors: s.executors })).rejects.toThrow(/Unknown business hours operator/);
    await expect(runGraph(def({ conditionType: 'api_check' }), s.ctx(), { executors: s.executors })).rejects.toThrow(/no URL/);
  });

  it('api_check condition is SSRF guarded and fails (not "false") when the call fails', async () => {
    const s = setup();
    const def = (url) => ({ nodes: [trigger(), cond('c', { conditionType: 'api_check', apiUrl: url, apiMethod: 'GET', apiResponseField: 'data.allowed' }), act('a', 'add_tags', { tags: 'ok' })], edges: [edge('t', 'c'), edge('c', 'a', 'true')] });
    await expect(runGraph(def('https://169.254.169.254/x'), s.ctx(), { executors: s.executors })).rejects.toThrow(/blocked/);
    s.http.mockResolvedValueOnce({ status: 200, body: '{"data":{"allowed":true}}' });
    const r = await runGraph(def('https://8.8.8.8/check'), s.ctx(), { executors: s.executors });
    expect(r.c.data.conditionMet).toBe(true);
    s.http.mockResolvedValueOnce({ status: 503, body: '' });
    await expect(runGraph(def('https://8.8.8.8/check'), s.ctx(), { executors: s.executors })).rejects.toThrow(/API condition check failed/);
  });

  it('list_check works against inline items', async () => {
    const s = setup();
    const def = { nodes: [trigger(), cond('c', { conditionType: 'list_check', field: 'priority', operator: 'in_list', listItems: ['high', 'critical'] }), act('a', 'add_tags', { tags: 'esc' })], edges: [edge('t', 'c'), edge('c', 'a', 'true')] };
    const r = await runGraph(def, s.ctx({ ticket: { id: 'TKT-1', priority: 'Critical' } }), { executors: s.executors });
    expect(r.a.success).toBe(true);
  });

  it('merge waits for all branches; dead branches do not block it', async () => {
    const s = setup();
    const merge = { id: 'm', type: 'merge', data: { config: { waitFor: 'all' } } };
    const par = { id: 'p', type: 'parallel', data: { config: { branches: 2, waitForAll: true } } };
    const def = { nodes: [trigger(), par, act('a', 'add_tags', { tags: 'a' }), act('b', 'add_comment', { comment: 'b' }), merge, act('after', 'set_status', { status: 'resolved' })], edges: [edge('t', 'p'), edge('p', 'a'), edge('p', 'b'), edge('a', 'm'), edge('b', 'm'), edge('m', 'after')] };
    const order = [];
    const exec = { ...s.executors, action: async (n, c) => { order.push(n.id); return s.executors.action(n, c); }, merge: async (n, c, sc) => { order.push('merge'); return s.executors.merge(n, c, sc); } };
    await runGraph(def, s.ctx(), { executors: exec });
    expect(order).toEqual(['a', 'b', 'merge', 'after']);
    expect(s.db.state.tickets.get('TKT-1').status).toBe('resolved');

    // merge behind a condition whose other branch is dead still fires
    const s2 = setup();
    const def2 = { nodes: [trigger(), cond('c', { field: 'status', operator: 'equals', value: 'open' }), act('yes', 'add_tags', { tags: 'y' }), act('no', 'add_tags', { tags: 'n' }), merge, act('after', 'set_priority', { priority: 'high' })], edges: [edge('t', 'c'), edge('c', 'yes', 'true'), edge('c', 'no', 'false'), edge('yes', 'm'), edge('no', 'm'), edge('m', 'after')] };
    const r2 = await runGraph(def2, s2.ctx(), { executors: s2.executors });
    expect(r2.no.skipped).toBe(true);
    expect(r2.after.success).toBe(true);
  });

  it('parallel children run concurrently', async () => {
    const started = [];
    const gates = [];
    const s = setup({
      sleep: (ms) => new Promise((resolve) => { started.push(ms); gates.push(resolve); })
    });
    const def = { nodes: [trigger(), { id: 'p', type: 'parallel', data: { config: { branches: 2 } } }, { id: 'd1', type: 'delay', data: { config: { duration: 1, unit: 'seconds' } } }, { id: 'd2', type: 'delay', data: { config: { duration: 2, unit: 'seconds' } } }, { id: 'm', type: 'merge', data: { config: { waitFor: 'all' } } }], edges: [edge('t', 'p'), edge('p', 'd1'), edge('p', 'd2'), edge('d1', 'm'), edge('d2', 'm')] };
    const run = runGraph(def, s.ctx(), { executors: s.executors });
    await vi.waitFor(() => expect(started).toEqual([1000, 2000])); // both started before either finished
    gates.forEach((g) => g());
    const results = await run;
    expect(results.m.success).toBe(true);
  });

  it('a failing parallel branch fails the run and names the node', async () => {
    const s = setup();
    const def = { nodes: [trigger(), { id: 'p', type: 'parallel', data: { config: {} } }, act('ok', 'add_tags', { tags: 'x' }), act('bad', 'set_status', { status: 'nope' })], edges: [edge('t', 'p'), edge('p', 'ok'), edge('p', 'bad')] };
    await expect(runGraph(def, s.ctx(), { executors: s.executors })).rejects.toMatchObject({ nodeId: 'bad' });
  });

  const loopNode = (config) => ({ id: 'l', type: 'loop', data: { config } });
  const loopDef = (config, bodyAction) => ({ nodes: [trigger(), loopNode(config), bodyAction, act('exit', 'set_priority', { priority: 'high' })], edges: [edge('t', 'l'), edge('l', 'body', 'loop-body'), edge('body', 'l'), edge('l', 'exit', 'loop-exit')] });
  const body = (id = 'body') => act(id, 'add_comment', { comment: 'pass {{loop.iteration}} of item {{item}}' });

  it('for loop runs the body N times (back edge ignored) then continues on loop-exit', async () => {
    const s = setup();
    const r = await runGraph(loopDef({ loopType: 'for', initialValue: 0, endValue: 3, step: 1, maxIterations: 10 }, body()), s.ctx(), { executors: s.executors });
    expect(s.db.state.comments.map((c) => c.content)).toEqual(['pass 1 of item {{item}}', 'pass 2 of item {{item}}', 'pass 3 of item {{item}}']);
    expect(r.l.data.iterations).toBe(3);
    expect(s.db.state.tickets.get('TKT-1').priority).toBe('high'); // exit branch ran once, after the loop
  });

  it('for_each iterates a ticket list', async () => {
    const s = setup();
    const ctx = s.ctx({ ticket: { id: 'TKT-2', tags: ['a', 'b'], ...s.db.state.tickets.get('TKT-2'), tags: ['a', 'b'] } });
    await runGraph(loopDef({ loopType: 'for_each', collection: 'ticket.tags', itemVariable: 'item' }, body()), ctx, { executors: s.executors });
    expect(s.db.state.comments.map((c) => c.content)).toEqual(['pass 1 of item a', 'pass 2 of item b']);
  });

  it('while loops use the counter variable; runaway loops fail instead of spinning', async () => {
    const s = setup();
    const r = await runGraph(loopDef({ loopType: 'while', condition: 'counter < 2', maxIterations: 5 }, body()), s.ctx(), { executors: s.executors });
    expect(r.l.data.iterations).toBe(2);
    await expect(runGraph(loopDef({ loopType: 'while', condition: 'ticket.status == "open"', maxIterations: 3 }, act('body', 'add_tags', { tags: 'x' })), setup().ctx(), { executors: setup().executors })).rejects.toThrow(/aborting to avoid an endless loop/);
    await expect(runGraph(loopDef({ loopType: 'while' }, body()), s.ctx(), { executors: s.executors })).rejects.toThrow(/needs a condition/);
  });

  it('until loops run once before checking; oversized for/for_each fail instead of truncating', async () => {
    const s = setup();
    const r = await runGraph(loopDef({ loopType: 'until', condition: 'counter >= 1', maxIterations: 5 }, body()), s.ctx(), { executors: s.executors });
    expect(r.l.data.iterations).toBe(1);
    await expect(runGraph(loopDef({ loopType: 'for', initialValue: 0, endValue: 1000, step: 1, maxIterations: 999999 }, body()), s.ctx(), { executors: s.executors })).rejects.toThrow(new RegExp(`limit is ${LIMITS.MAX_LOOP_ITERATIONS}`));
    await expect(runGraph(loopDef({ loopType: 'for_each', collection: 'ticket.nothing' }, body()), s.ctx(), { executors: s.executors })).rejects.toThrow(/is not a list/);
    await expect(runGraph(loopDef({ loopType: 'spiral' }, body()), s.ctx(), { executors: s.executors })).rejects.toThrow(/Unknown loop type/);
  });

  it('a failing body node fails the loop and the run', async () => {
    const s = setup();
    await expect(runGraph(loopDef({ loopType: 'for', endValue: 2 }, act('body', 'do_nothing_useful')), s.ctx(), { executors: s.executors })).rejects.toMatchObject({ code: 'UNKNOWN_ACTION' });
  });

  it('rejects empty/duplicate graphs and graphs without an entry node', async () => {
    const s = setup();
    await expect(runGraph({ nodes: [] }, s.ctx(), { executors: s.executors })).rejects.toThrow(/no nodes/);
    await expect(runGraph({ nodes: [trigger('a'), trigger('a')] }, s.ctx(), { executors: s.executors })).rejects.toThrow(/Duplicate node id/);
    await expect(runGraph({ nodes: [act('a', 'wait'), act('b', 'wait')], edges: [edge('a', 'b'), edge('b', 'a')] }, s.ctx(), { executors: s.executors })).rejects.toThrow(/No trigger nodes/);
  });

  it('reports every node through onNode (logging hook) including skipped and failed ones', async () => {
    const s = setup();
    const seen = [];
    const def = { nodes: [trigger(), cond('c', { field: 'status', operator: 'equals', value: 'closed' }), act('yes', 'add_tags', { tags: 'x' })], edges: [edge('t', 'c'), edge('c', 'yes', 'true')] };
    await runGraph(def, s.ctx(), { executors: s.executors, onNode: (n, r, status) => seen.push([n.id, status]) });
    expect(seen).toEqual([['t', 'success'], ['c', 'success'], ['yes', 'skipped']]);
    const failed = [];
    await runGraph({ nodes: [trigger(), act('bad', 'nope')], edges: [edge('t', 'bad')] }, s.ctx(), { executors: s.executors, onNode: (n, r, st) => failed.push([n.id, st, r.error]) }).catch(() => {});
    expect(failed.at(-1)).toEqual(['bad', 'error', expect.stringContaining('Unknown action type')]);
  });
});

describe('notificationHelper strict delivery (used by workflow notifications)', () => {
  it('sends X-Service-Key, throws on rejection and surfaces email failures reported inside a 200 envelope', async () => {
    const original = { key: process.env.SERVICE_KEY, fetch: globalThis.fetch };
    process.env.SERVICE_KEY = 'k'.repeat(40);
    try {
      const { notificationHelper } = await import('../../microservices/shared/notificationHelper.js');
      const fetchMock = vi.fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) })
        .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true, data: { success: false, error: 'Email is not configured' } }) });
      globalThis.fetch = fetchMock;
      await expect(notificationHelper.sendNotificationStrict(T1, ALICE, { title: 't', message: 'm', notificationType: 'x' })).resolves.toEqual({ success: true });
      expect(fetchMock.mock.calls[0][1].headers['X-Service-Key']).toBe('k'.repeat(40));
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ tenantId: T1, userId: ALICE });
      await expect(notificationHelper.sendNotificationStrict(T1, ALICE, {})).rejects.toThrow(/HTTP 401/);
      await expect(notificationHelper.sendEmailStrict({ tenantId: T1, to: 'a@b.co', subject: 's', html: '<p>x</p>' })).rejects.toThrow(/not configured/);
    } finally {
      globalThis.fetch = original.fetch;
      if (original.key === undefined) delete process.env.SERVICE_KEY; else process.env.SERVICE_KEY = original.key;
    }
  });
});

describe('which workflows an event starts (read from the database on every event, no registry kept in memory)', () => {
  const wf = (name, definition) => ({ id: name, name, definition });
  it('reads the trigger from the top level of the definition, else from the trigger node', async () => {
    const { definitionTriggerType } = await import('../../microservices/workflow-service/workflowUtils.js');
    expect(definitionTriggerType({ triggerType: 'ticket_created' })).toBe('ticket_created');
    expect(definitionTriggerType({ triggerType: 'ticket-created' })).toBe('ticket_created');
    expect(definitionTriggerType({ nodes: [{ type: 'action' }, { type: 'trigger', data: { config: { triggerType: 'ticket_updated' } } }] })).toBe('ticket_updated');
    expect(definitionTriggerType(JSON.stringify({ triggerType: 'schedule' }))).toBe('schedule');
    expect(definitionTriggerType(null)).toBe('');
    expect(definitionTriggerType('not json')).toBe('');
  });
  it('picks only the workflows of the event type, including ones whose definition only has the trigger node', async () => {
    const { workflowsStartedBy, TICKET_CREATED_TRIGGERS, TICKET_UPDATE_TRIGGERS } = await import('../../microservices/workflow-service/workflowUtils.js');
    const rows = [
      wf('top', { triggerType: 'ticket_created' }),
      wf('dash', { triggerType: 'ticket-created' }),
      wf('node-only', { nodes: [{ type: 'trigger', data: { config: { triggerType: 'ticket_created' } } }] }),
      wf('stringy', JSON.stringify({ triggerType: 'ticket_created' })),
      wf('update', { triggerType: 'status_changed' }),
      wf('manual', { nodes: [] }),
      wf('broken', 'not json'),
    ];
    expect(workflowsStartedBy(rows, TICKET_CREATED_TRIGGERS).map((r) => r.name)).toEqual(['top', 'dash', 'node-only', 'stringy']);
    expect(workflowsStartedBy(rows, TICKET_UPDATE_TRIGGERS).map((r) => r.name)).toEqual(['update']);
    expect(workflowsStartedBy(undefined, TICKET_CREATED_TRIGGERS)).toEqual([]);
  });
});
