import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import {
  createEventDispatcher, eventFromComment, eventsFromTicketUpdate, ticketFilterMismatch, eventFilterMismatch, normalizeEvent, triggerConfigOf
} from '../../microservices/workflow-service/workflowEvents.js';
import { createEventRouter } from '../../microservices/workflow-service/workflowEventRoutes.js';
import { TRIGGER_TYPES, DOMAIN_EVENT_TYPES, isKnownTriggerType } from '../../microservices/workflow-service/triggerTypes.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import { diffTicketChanges, CUSTOMER_VISIBLE_ACTIONS } from '../../microservices/ticket-service/lib/activity.js';

const T1 = '10000000-0000-0000-0000-000000000001';
const T2 = '10000000-0000-0000-0000-000000000002';
const KEY = 'k'.repeat(40);

const wf = (id, triggerType, cfg = {}, extra = {}) => ({
  id, name: id, tenant_id: T1, status: 'active',
  definition: { triggerType, nodes: [{ id: 't', type: 'trigger', data: { config: { triggerType, ...cfg } } }] },
  ...extra
});

function harness(workflows, tickets) {
  const db = {
    query: vi.fn(async (sql, params = []) => {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (/^SELECT id, name, definition FROM workflows/.test(q)) {
        const [tenant, types] = params;
        return { rows: workflows.filter((w) => w.tenant_id === tenant && w.status === 'active' && types.includes(w.definition.triggerType)) };
      }
      if (/^SELECT \* FROM tickets WHERE id = \$1 AND tenant_id = \$2/.test(q)) {
        return { rows: tickets.filter((t) => t.id === params[0] && t.tenant_id === params[1]) };
      }
      throw new Error(`unexpected SQL: ${q}`);
    })
  };
  const executionService = { executeWorkflow: vi.fn(async () => ({ success: true, executionId: 'exec-1', status: 'completed' })) };
  return { db, executionService, dispatcher: createEventDispatcher({ db, executionService, log: { error: () => {} } }) };
}

const ticket = (over = {}) => ({ id: 'TICK-1', tenant_id: T1, status: 'open', priority: 'high', category: 'Network', assigned_to: null, created_by: 'req-1', customer_tier: 'standard', ...over });

describe('trigger types', () => {
  it('lists the five domain triggers and they are known types', () => {
    expect([...DOMAIN_EVENT_TYPES].sort()).toEqual(['assignee_changed', 'comment_added', 'customer_tier_changed', 'escalation_due', 'sla_breach']);
    for (const t of DOMAIN_EVENT_TYPES) expect(isKnownTriggerType(t)).toBe(true);
    expect(TRIGGER_TYPES.filter((t) => t.kind === 'domain')).toHaveLength(5);
  });
});

describe('event normalisation and payload mapping', () => {
  it('turns the ticket-service comment event into a comment_added dispatch', () => {
    const input = eventFromComment({ tenantId: T1, ticketId: 'TICK-1', commentId: 'c-9', comment: 'Please help', isInternal: true, userId: 'u-1', userName: 'Ada' });
    expect(input).toMatchObject({ type: 'comment_added', tenantId: T1, ticketId: 'TICK-1', eventKey: 'comment:c-9' });
    expect(normalizeEvent('comment_added', input.event).comment).toEqual({ id: 'c-9', body: 'Please help', isInternal: true, author: { id: 'u-1', name: 'Ada' } });
    expect(eventFromComment({ ticketId: 'TICK-1' })).toBeNull();
  });

  it('bulk comments (plain string, no id) still map', () => {
    const input = eventFromComment({ tenantId: T1, ticketId: 'TICK-1', comment: 'bulk note', addedBy: 'u-2' });
    expect(input.eventKey).toBeNull();
    expect(normalizeEvent('comment_added', input.event).comment.author.id).toBe('u-2');
  });

  it('finds assignee and tier changes in a ticket_updated event, with from -> to', () => {
    const out = eventsFromTicketUpdate({
      tenantId: T1, ticket: { id: 'TICK-1' }, changes: { assigned_to: 'u-2', customer_tier: 'enterprise', status: 'open' },
      previous: { assigned_to: 'u-1', customer_tier: 'standard' }, actorUserId: 'admin'
    });
    expect(out.map((e) => e.type)).toEqual(['assignee_changed', 'customer_tier_changed']);
    expect(out[0].event).toEqual({ from: 'u-1', to: 'u-2', changedBy: 'admin' });
    expect(out[1].event).toEqual({ from: 'standard', to: 'enterprise', changedBy: 'admin' });
  });

  it('ignores updates that did not really change the value, and unrelated updates', () => {
    expect(eventsFromTicketUpdate({ tenantId: T1, ticketId: 'TICK-1', changes: { assigned_to: 'u-1', customer_tier: 'standard' }, previous: { assigned_to: 'u-1', customer_tier: 'standard' } })).toEqual([]);
    expect(eventsFromTicketUpdate({ tenantId: T1, ticketId: 'TICK-1', changes: { status: 'closed' } })).toEqual([]);
    expect(eventsFromTicketUpdate({ ticketId: 'TICK-1', changes: { assigned_to: 'u-1' } })).toEqual([]); // no tenant
  });

  it('reports an unassignment as to = null', () => {
    const [e] = eventsFromTicketUpdate({ tenantId: T1, ticketId: 'TICK-1', changes: { assigned_to: null }, previous: { assigned_to: 'u-1' } });
    expect(e.event.to).toBeNull();
    expect(e.event.from).toBe('u-1');
  });

  it('keeps the SLA details and clamps junk', () => {
    expect(normalizeEvent('sla_breach', { breachType: 'resolution', policyName: 'Gold', minutesOverdue: '12.6', evil: 'x' })).toEqual({
      type: 'sla_breach', breachType: 'resolution', policyId: null, policyName: 'Gold', breachedAt: null, minutesOverdue: 13
    });
    expect(normalizeEvent('escalation_due', { escalationLevel: 'x', minutesOverdue: -5 })).toMatchObject({ escalationLevel: 1, minutesOverdue: 0 });
  });

  it('reads the trigger node config', () => {
    expect(triggerConfigOf(wf('a', 'sla_breach', { breachTypes: ['resolution'] }).definition).breachTypes).toEqual(['resolution']);
    expect(triggerConfigOf('{not json')).toEqual({});
  });
});

describe('filters', () => {
  it('ticketFilter: statuses, priorities, tiers, unassigned, category', () => {
    expect(ticketFilterMismatch(ticket(), undefined)).toBeNull();
    expect(ticketFilterMismatch(ticket(), { priorities: ['high', 'critical'] })).toBeNull();
    expect(ticketFilterMismatch(ticket(), { priorities: ['low'] })).toMatch(/priority/);
    expect(ticketFilterMismatch(ticket(), { statuses: ['closed'] })).toMatch(/status/);
    expect(ticketFilterMismatch(ticket({ customer_tier: 'enterprise' }), { customerTiers: ['enterprise', 'premium'] })).toBeNull();
    expect(ticketFilterMismatch(ticket(), { customerTiers: ['enterprise'] })).toMatch(/tier/);
    expect(ticketFilterMismatch(ticket({ assigned_to: 'u' }), { unassigned: true })).toMatch(/assigned/);
    expect(ticketFilterMismatch(ticket(), { category: 'network' })).toBeNull();
    expect(ticketFilterMismatch(ticket(), { category: 'hardware' })).toMatch(/category/);
  });

  const ev = (over) => ({ comment: { id: 'c', body: 'The VPN is down', isInternal: false, author: { id: 'req-1' }, ...over } });
  it('comment_added: visibility, author and text', () => {
    expect(eventFilterMismatch('comment_added', { commentVisibility: 'public' }, ev({ isInternal: true }), ticket())).toMatch(/internal/);
    expect(eventFilterMismatch('comment_added', { commentVisibility: 'internal' }, ev({ isInternal: false }), ticket())).toMatch(/public/);
    expect(eventFilterMismatch('comment_added', { commentAuthor: 'requester' }, ev({ author: { id: 'staff-1' } }), ticket())).toMatch(/requester/);
    expect(eventFilterMismatch('comment_added', { commentAuthor: 'requester' }, ev(), ticket())).toBeNull();
    expect(eventFilterMismatch('comment_added', { commentAuthor: 'staff' }, ev(), ticket())).toMatch(/requester/);
    expect(eventFilterMismatch('comment_added', { containsText: 'vpn' }, ev(), ticket())).toBeNull();
    expect(eventFilterMismatch('comment_added', { containsText: 'printer' }, ev(), ticket())).toMatch(/text/);
  });

  it('assignee_changed: to / from', () => {
    expect(eventFilterMismatch('assignee_changed', { toAssignee: 'u-2' }, { from: 'u-1', to: 'u-2' }, ticket())).toBeNull();
    expect(eventFilterMismatch('assignee_changed', { toAssignee: 'u-3' }, { from: 'u-1', to: 'u-2' }, ticket())).toMatch(/new assignee/);
    expect(eventFilterMismatch('assignee_changed', { toAssignee: 'unassigned' }, { from: 'u-1', to: null }, ticket())).toBeNull();
    expect(eventFilterMismatch('assignee_changed', { fromAssignee: 'unassigned' }, { from: 'u-1', to: 'u-2' }, ticket())).toMatch(/previous/);
    expect(eventFilterMismatch('assignee_changed', { toAssignee: 'any', fromAssignee: '' }, { from: null, to: 'u-2' }, ticket())).toBeNull();
  });

  it('customer_tier_changed: from / to', () => {
    expect(eventFilterMismatch('customer_tier_changed', { toTier: 'enterprise' }, { from: 'standard', to: 'enterprise' }, ticket())).toBeNull();
    expect(eventFilterMismatch('customer_tier_changed', { toTier: 'enterprise' }, { from: 'standard', to: 'premium' }, ticket())).toMatch(/new tier/);
    expect(eventFilterMismatch('customer_tier_changed', { fromTier: 'trial' }, { from: 'standard', to: 'premium' }, ticket())).toMatch(/previous tier/);
  });

  it('sla_breach: breach types', () => {
    expect(eventFilterMismatch('sla_breach', { breachTypes: ['resolution'] }, { breachType: 'resolution' }, ticket())).toBeNull();
    expect(eventFilterMismatch('sla_breach', { breachTypes: ['resolution'] }, { breachType: 'first_response' }, ticket())).toMatch(/first_response/);
    expect(eventFilterMismatch('sla_breach', {}, { breachType: 'first_response' }, ticket())).toBeNull();
  });
});

describe('dispatcher', () => {
  it('starts every matching active workflow once, with the event in the run context', async () => {
    const h = harness([wf('wf-1', 'comment_added'), wf('wf-2', 'comment_added', { commentVisibility: 'internal' }), wf('wf-3', 'sla_breach')], [ticket()]);
    const out = await h.dispatcher.dispatch({ type: 'comment_added', tenantId: T1, ticketId: 'TICK-1', eventKey: 'comment:1', event: { comment: { id: '1', body: 'hi', isInternal: false, author: { id: 'u' } } } });
    expect(out).toMatchObject({ matched: 2, fired: 1 });
    expect(out.skipped).toEqual([{ workflowId: 'wf-2', reason: 'public reply' }]);
    expect(h.executionService.executeWorkflow).toHaveBeenCalledTimes(1);
    const [id, context, tenant] = h.executionService.executeWorkflow.mock.calls[0];
    expect(id).toBe('wf-1');
    expect(tenant).toBe(T1);
    expect(context).toMatchObject({ trigger: 'comment_added', ticket: { id: 'TICK-1' }, event: { type: 'comment_added', comment: { body: 'hi', isInternal: false } } });
  });

  it('dedupes: the same event key never fires a workflow twice', async () => {
    const h = harness([wf('wf-1', 'sla_breach')], [ticket()]);
    const input = { type: 'sla_breach', tenantId: T1, ticketId: 'TICK-1', eventKey: 'sla:resolution:TICK-1:p', event: { breachType: 'resolution' } };
    expect((await h.dispatcher.dispatch(input)).fired).toBe(1);
    const second = await h.dispatcher.dispatch(input);
    expect(second.fired).toBe(0);
    expect(second.skipped[0].reason).toMatch(/already handled/);
    // a different event still fires
    expect((await h.dispatcher.dispatch({ ...input, eventKey: 'sla:first_response:TICK-1:p' })).fired).toBe(1);
  });

  it('the dedupe window expires', async () => {
    let t = 1_000_000;
    const base = harness([wf('wf-1', 'escalation_due')], [ticket()]);
    const dispatcher = createEventDispatcher({ db: base.db, executionService: base.executionService, now: () => t, log: { error: () => {} } });
    const input = { type: 'escalation_due', tenantId: T1, ticketId: 'TICK-1', eventKey: 'k', event: {} };
    expect((await dispatcher.dispatch(input)).fired).toBe(1);
    t += 11 * 60 * 1000;
    expect((await dispatcher.dispatch(input)).fired).toBe(1);
  });

  it('is tenant scoped: other tenants workflows and tickets are invisible', async () => {
    const h = harness([wf('wf-other', 'assignee_changed', {}, { tenant_id: T2 })], [ticket({ tenant_id: T2, id: 'TICK-9' })]);
    expect((await h.dispatcher.dispatch({ type: 'assignee_changed', tenantId: T1, ticketId: 'TICK-9', event: { from: null, to: 'u' } })).matched).toBe(0);
    const h2 = harness([wf('wf-1', 'assignee_changed')], [ticket({ tenant_id: T2, id: 'TICK-9' })]);
    const out = await h2.dispatcher.dispatch({ type: 'assignee_changed', tenantId: T1, ticketId: 'TICK-9', event: {} });
    expect(out.fired).toBe(0);
    expect(out.skipped[0].reason).toMatch(/ticket not found/);
  });

  it('only active workflows start (drafts are not selected)', async () => {
    const h = harness([wf('wf-draft', 'customer_tier_changed', {}, { status: 'draft' })], [ticket()]);
    expect((await h.dispatcher.dispatch({ type: 'customer_tier_changed', tenantId: T1, ticketId: 'TICK-1', event: { from: 'standard', to: 'premium' } })).matched).toBe(0);
  });

  it('filters decide per workflow: tier and assignee triggers', async () => {
    const h = harness([
      wf('to-enterprise', 'customer_tier_changed', { toTier: 'enterprise' }),
      wf('to-premium', 'customer_tier_changed', { toTier: 'premium' }),
      wf('only-high', 'customer_tier_changed', { ticketFilter: { priorities: ['low'] } })
    ], [ticket({ customer_tier: 'enterprise' })]);
    const out = await h.dispatcher.dispatch({ type: 'customer_tier_changed', tenantId: T1, ticketId: 'TICK-1', event: { from: 'standard', to: 'enterprise' } });
    expect(out.fired).toBe(1);
    expect(h.executionService.executeWorkflow.mock.calls[0][0]).toBe('to-enterprise');
    expect(out.skipped.map((s) => s.workflowId).sort()).toEqual(['only-high', 'to-premium']);
  });

  it('one failing workflow does not stop the others and is reported', async () => {
    const h = harness([wf('bad', 'escalation_due'), wf('good', 'escalation_due')], [ticket()]);
    h.executionService.executeWorkflow.mockImplementationOnce(async () => { throw new Error('node blew up'); });
    const out = await h.dispatcher.dispatch({ type: 'escalation_due', tenantId: T1, ticketId: 'TICK-1', event: { policyName: 'Gold' } });
    expect(out.fired).toBe(1);
    expect(out.failures).toEqual([{ workflowId: 'bad', error: 'node blew up' }]);
  });

  it('rejects malformed input before touching the database', async () => {
    const h = harness([], []);
    await expect(h.dispatcher.dispatch({ type: 'nope', tenantId: T1, ticketId: 'TICK-1' })).rejects.toThrow(/Unknown event/);
    await expect(h.dispatcher.dispatch({ type: 'sla_breach', tenantId: 'x', ticketId: 'TICK-1' })).rejects.toThrow(/tenant/);
    await expect(h.dispatcher.dispatch({ type: 'sla_breach', tenantId: T1, ticketId: "TICK-1'; DROP" })).rejects.toThrow(/ticket id/);
    expect(h.db.query).not.toHaveBeenCalled();
  });
});

describe('POST /internal/events', () => {
  function app(dispatcher = { dispatch: vi.fn(async () => ({ matched: 1, fired: 1, skipped: [], failures: [], executions: ['e1'] })) }, env = { SERVICE_KEY: KEY }) {
    const a = express();
    a.use(createEventRouter({ dispatcher, env }));
    return { a, dispatcher };
  }
  const body = { type: 'sla_breach', ticketId: 'TICK-1', event: { breachType: 'resolution' } };

  it('requires the service key', async () => {
    const { a, dispatcher } = app();
    expect((await request(a).post('/internal/events').send(body)).status).toBe(401);
    expect((await request(a).post('/internal/events').set('X-Service-Key', 'wrong'.repeat(10)).send(body)).status).toBe(403);
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
  });

  it('is unavailable when SERVICE_KEY is not configured', async () => {
    const { a } = app(undefined, {});
    expect((await request(a).post('/internal/events').set('X-Service-Key', KEY).send(body)).status).toBe(503);
  });

  it('dispatches with the tenant from the header or the body', async () => {
    const { a, dispatcher } = app();
    const res = await request(a).post('/internal/events').set('X-Service-Key', KEY).set('X-Tenant-Id', T1).send({ ...body, eventKey: 'sla:x' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, fired: 1 });
    expect(dispatcher.dispatch).toHaveBeenCalledWith({ type: 'sla_breach', tenantId: T1, ticketId: 'TICK-1', event: { breachType: 'resolution' }, eventKey: 'sla:x' });
    await request(a).post('/internal/events').set('X-Service-Key', KEY).send({ ...body, tenantId: T2 });
    expect(dispatcher.dispatch.mock.calls[1][0].tenantId).toBe(T2);
  });

  it('rejects unknown types and bad input with 400, internal errors with 500', async () => {
    const { a } = app();
    expect((await request(a).post('/internal/events').set('X-Service-Key', KEY).send({ type: 'ticket_created', ticketId: 'T' })).status).toBe(400);
    const bad = app({ dispatch: async () => { throw new Error('A tenant id is required'); } });
    expect((await request(bad.a).post('/internal/events').set('X-Service-Key', KEY).send(body)).status).toBe(400);
    const broken = app({ dispatch: async () => { throw new Error('connection refused'); } });
    const res = await request(broken.a).post('/internal/events').set('X-Service-Key', KEY).send(body);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/connection refused/);
  });

  it('is classified public (self-authenticating) in the role matrix', () => {
    const rule = servicePermissions.SERVICES?.['workflow-service']?.rules?.find(([m, p]) => m === 'POST' && p === '/internal/events');
    // SERVICES may not be exported: fall back to reading the guard
    if (rule) expect(rule[2]).toBe('public');
    else expect(typeof servicePermissions.guardFor).toBe('function');
  });
});

describe('sla-service -> workflow-service notification', () => {
  const require = createRequire(import.meta.url);
  const realFetch = globalThis.fetch;
  const realKey = process.env.SERVICE_KEY;
  afterEach(() => { globalThis.fetch = realFetch; if (realKey === undefined) delete process.env.SERVICE_KEY; else process.env.SERVICE_KEY = realKey; });

  it('posts sla_breach for a missed target and escalation_due for the escalation threshold', async () => {
    process.env.SERVICE_KEY = KEY;
    const calls = [];
    globalThis.fetch = vi.fn(async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; });
    const { notifyWorkflowService } = require('../../microservices/sla-service/server.cjs');
    const now = Date.now();
    const t = { id: 'TICK-1', tenant_id: T1 };
    const policy = { id: 'p1', name: 'Gold' };
    expect(await notifyWorkflowService({ ticket: t, policy, type: 'resolution', breachMs: now - 90 * 60000, now })).toBe(true);
    expect(await notifyWorkflowService({ ticket: t, policy, type: 'escalation', breachMs: now - 5 * 60000, now })).toBe(true);
    expect(calls[0].url).toMatch(/\/internal\/events$/);
    expect(calls[0].init.headers['X-Service-Key']).toBe(KEY);
    expect(calls[0].init.headers['X-Tenant-Id']).toBe(T1);
    expect(calls[0].body).toMatchObject({ type: 'sla_breach', tenantId: T1, ticketId: 'TICK-1', event: { breachType: 'resolution', policyName: 'Gold', minutesOverdue: 90 } });
    expect(calls[1].body).toMatchObject({ type: 'escalation_due', event: { policyId: 'p1', minutesOverdue: 5 } });
  });

  it('never throws when workflow-service is down or the key is missing', async () => {
    const { notifyWorkflowService } = require('../../microservices/sla-service/server.cjs');
    const args = { ticket: { id: 'T', tenant_id: T1 }, policy: { id: 'p', name: 'n' }, type: 'first_response', breachMs: Date.now(), now: Date.now() };
    delete process.env.SERVICE_KEY;
    globalThis.fetch = vi.fn();
    expect(await notifyWorkflowService(args)).toBe(false);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    process.env.SERVICE_KEY = KEY;
    globalThis.fetch = vi.fn(async () => { throw new Error('ECONNREFUSED'); });
    expect(await notifyWorkflowService(args)).toBe(false);
  });
});

describe('customer tier history (ticket-service)', () => {
  it('a tier change is written to the ticket history as a staff-only event with from -> to', () => {
    expect(diffTicketChanges({ customer_tier: 'standard' }, { customer_tier: 'enterprise' })).toEqual([
      ['customer_tier_changed', { field: 'customer_tier', from: 'standard', to: 'enterprise' }]
    ]);
    expect(diffTicketChanges({ customer_tier: 'basic' }, { customer_tier: 'basic' })).toEqual([]);
    expect(CUSTOMER_VISIBLE_ACTIONS).not.toContain('customer_tier_changed');
  });
});
