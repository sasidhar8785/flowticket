// Router-level tests for ticket merge/links, canned responses and CSAT with a scripted fake pool
// (no database). The live SQL is exercised separately against a throwaway Postgres database.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';

const TENANT = '10000000-0000-0000-0000-000000000001';
const AGENT = '30000000-0000-0000-0000-000000000003';
const ADMIN = '40000000-0000-0000-0000-000000000004';
const CUSTOMER = '50000000-0000-0000-0000-000000000005';
const OTHER_CUSTOMER = '60000000-0000-0000-0000-000000000006';
const LINK_ID = '70000000-0000-0000-0000-000000000007';
const RESP_ID = '80000000-0000-0000-0000-000000000008';

const users = {
  agent: { userId: AGENT, id: AGENT, role: 'agent', tenantId: TENANT, email: 'agent@x.io' },
  admin: { userId: ADMIN, id: ADMIN, role: 'tenant_admin', tenantId: TENANT, email: 'admin@x.io' },
  customer: { userId: CUSTOMER, id: CUSTOMER, role: 'viewer', tenantId: TENANT, email: 'cust@x.io' },
  other: { userId: OTHER_CUSTOMER, id: OTHER_CUSTOMER, role: 'viewer', tenantId: TENANT, email: 'other@x.io' },
};
// Test auth: "Authorization: Bearer <key>" selects the user; anything else is a 401.
const authenticateToken = (req, res, next) => {
  const key = (req.headers.authorization || '').replace('Bearer ', '');
  if (!users[key]) return res.status(401).json({ success: false, error: 'no token' });
  req.user = { ...users[key] };
  req.tenantId = users[key].tenantId;
  next();
};

/** Fake pool: `script` is [[substring, rowsOrFn]]; the first matching entry answers. Every query is recorded. */
function fakePool(script = []) {
  const log = [];
  const run = async (sql, params = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    log.push({ q, params });
    for (const [needle, answer] of script) {
      if (q.includes(needle)) {
        const out = typeof answer === 'function' ? answer(params, q) : answer;
        return Array.isArray(out) ? { rows: out, rowCount: out.length } : out;
      }
    }
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [], rowCount: 0 };
    if (q.startsWith('INSERT INTO ticket_activities')) return { rows: [], rowCount: 1 };
    throw new Error(`unscripted SQL: ${q.slice(0, 120)}`);
  };
  const client = { query: run, release: vi.fn() };
  return { query: run, connect: async () => client, log, client };
}
const activities = (pool) => pool.log.filter((l) => l.q.startsWith('INSERT INTO ticket_activities')).map((l) => ({ ticket: l.params[0], user: l.params[1], action: l.params[2], details: JSON.parse(l.params[3]) }));

let installTicketFeatures; let csat;
beforeAll(async () => {
  ({ installTicketFeatures } = await import('../../microservices/ticket-service/routes/index.js'));
  csat = await import('../../shared/csat.js');
});

function appWith(pool, extra = {}) {
  const app = express();
  app.use(express.json());
  installTicketFeatures(app, { pool, authenticateToken, publicRateLimit: false, ...extra });
  return app;
}
const as = (app, who) => ({
  get: (url) => request(app).get(url).set('Authorization', `Bearer ${who}`),
  post: (url) => request(app).post(url).set('Authorization', `Bearer ${who}`),
  put: (url) => request(app).put(url).set('Authorization', `Bearer ${who}`),
  del: (url) => request(app).delete(url).set('Authorization', `Bearer ${who}`),
});

describe('ticket merge', () => {
  const lockedRows = [
    { id: 'TICK-001', title: 'Printer broken', status: 'open', created_by: CUSTOMER, requester_email: null },
    { id: 'TICK-002', title: 'Printer jammed', status: 'open', created_by: OTHER_CUSTOMER, requester_email: null },
  ];
  const mergeScript = (over = {}) => [
    ['FROM tickets WHERE id = ANY', over.locked || lockedRows],
    ['FROM ticket_links', over.links || []],
    ['UPDATE comments', { rows: [], rowCount: 3 }],
    ['UPDATE ticket_attachments', { rows: [], rowCount: 2 }],
    ['DELETE FROM ticket_links', { rows: [], rowCount: 0 }],
    ['INSERT INTO ticket_links', { rows: [], rowCount: 1 }],
    ['UPDATE tickets SET status', { rows: [], rowCount: 1 }],
    ['INSERT INTO comments', { rows: [], rowCount: 1 }],
  ];

  it('is for agents and admins only', async () => {
    const app = appWith(fakePool());
    expect((await as(app, 'customer').post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-002' })).status).toBe(403);
    expect((await request(app).post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-002' })).status).toBe(401);
  });

  it('validates the target', async () => {
    const app = appWith(fakePool());
    expect((await as(app, 'agent').post('/tickets/TICK-001/merge').send({})).status).toBe(400);
    expect((await as(app, 'agent').post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-001' })).status).toBe(400);
  });

  it('moves comments and attachments, closes the source, audits both tickets and notifies the requester', async () => {
    const pool = fakePool(mergeScript());
    const notificationHelper = { sendNotification: vi.fn(async () => ({})) };
    const emit = vi.fn();
    const onStatusChanged = vi.fn(async () => {});
    const res = await as(appWith(pool, { notificationHelper, emit, onStatusChanged }), 'agent').post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-002' });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ sourceTicketId: 'TICK-001', targetTicketId: 'TICK-002', commentsMoved: 3, attachmentsMoved: 2 });

    const sqls = pool.log.map((l) => l.q);
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls).toContain('COMMIT');
    expect(sqls.some((q) => q.includes('FOR UPDATE'))).toBe(true);
    // everything is tenant scoped
    const moveComments = pool.log.find((l) => l.q.startsWith('UPDATE comments'));
    expect(moveComments.params).toEqual(['TICK-002', 'TICK-001', TENANT]);
    expect(pool.log.find((l) => l.q.startsWith('UPDATE ticket_attachments')).params).toEqual(['TICK-002', 'TICK-001', TENANT]);
    expect(pool.log.find((l) => l.q.startsWith("UPDATE tickets SET status = 'closed'")).params).toEqual(['TICK-001', TENANT]);
    expect(pool.log.find((l) => l.q.startsWith('INSERT INTO comments')).q).toContain("'system'");

    expect(activities(pool).map((a) => `${a.ticket}:${a.action}:${a.details.role}`).sort()).toEqual(['TICK-001:ticket_merged:source', 'TICK-002:ticket_merged:target']);
    expect(activities(pool)[0].user).toBe(AGENT);
    expect(pool.client.release).toHaveBeenCalled();

    expect(notificationHelper.sendNotification).toHaveBeenCalledTimes(1);
    expect(notificationHelper.sendNotification.mock.calls[0].slice(0, 2)).toEqual([TENANT, CUSTOMER]);
    expect(emit).toHaveBeenCalledWith(TENANT, 'ticket_updated', expect.objectContaining({ ticketId: 'TICK-001' }));
    expect(onStatusChanged).toHaveBeenCalledWith('TICK-001', 'closed', TENANT);
  });

  it('does not notify the requester when they performed the merge, and a failing notification does not fail the merge', async () => {
    const pool = fakePool(mergeScript({ locked: [{ ...lockedRows[0], created_by: AGENT }, lockedRows[1]] }));
    const notificationHelper = { sendNotification: vi.fn() };
    expect((await as(appWith(pool, { notificationHelper }), 'agent').post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-002' })).status).toBe(200);
    expect(notificationHelper.sendNotification).not.toHaveBeenCalled();

    const pool2 = fakePool(mergeScript());
    const boom = { sendNotification: vi.fn(async () => { throw new Error('smtp down'); }) };
    expect((await as(appWith(pool2, { notificationHelper: boom }), 'agent').post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-002' })).status).toBe(200);
  });

  it('404s (and rolls back) when the target is not in the tenant', async () => {
    const pool = fakePool(mergeScript({ locked: [lockedRows[0]] }));
    const res = await as(appWith(pool), 'agent').post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-999' });
    expect(res.status).toBe(404);
    expect(pool.log.map((l) => l.q)).toContain('ROLLBACK');
    expect(pool.log.some((l) => l.q.startsWith('UPDATE comments'))).toBe(false);
    expect(pool.client.release).toHaveBeenCalled();
  });

  it('refuses to merge a ticket twice or into an already merged ticket', async () => {
    const twice = fakePool(mergeScript({ links: [{ source_ticket_id: 'TICK-001', target_ticket_id: 'TICK-009' }] }));
    const r1 = await as(appWith(twice), 'agent').post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-002' });
    expect(r1.status).toBe(409);
    expect(r1.body.error).toContain('TICK-009');

    const intoMerged = fakePool(mergeScript({ links: [{ source_ticket_id: 'TICK-002', target_ticket_id: 'TICK-009' }] }));
    const r2 = await as(appWith(intoMerged), 'agent').post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-002' });
    expect(r2.status).toBe(409);
    expect(r2.body.error).toContain('merge into that ticket');
    expect(intoMerged.log.map((l) => l.q)).toContain('ROLLBACK');
  });

  it('rolls back when a statement fails mid-merge', async () => {
    const script = mergeScript();
    script[3] = ['UPDATE ticket_attachments', () => { throw new Error('disk full'); }];
    const pool = fakePool(script);
    const res = await as(appWith(pool), 'agent').post('/tickets/TICK-001/merge').send({ targetTicketId: 'TICK-002' });
    expect(res.status).toBe(500);
    expect(pool.log.map((l) => l.q)).toContain('ROLLBACK');
    expect(pool.log.map((l) => l.q)).not.toContain('COMMIT');
    expect(pool.client.release).toHaveBeenCalled();
  });
});

describe('ticket links', () => {
  it('maps relations to stored directions', async () => {
    const { normalizeLink, relationFor } = await import('../../microservices/ticket-service/routes/merge.js');
    expect(normalizeLink('A', 'B', 'related')).toEqual({ source: 'A', target: 'B', type: 'related' });
    expect(normalizeLink('A', 'B', 'duplicate_of')).toEqual({ source: 'A', target: 'B', type: 'duplicate' });
    expect(normalizeLink('A', 'B', 'has_duplicate')).toEqual({ source: 'B', target: 'A', type: 'duplicate' });
    expect(normalizeLink('A', 'B', 'parent')).toEqual({ source: 'B', target: 'A', type: 'parent' });
    expect(normalizeLink('A', 'B', 'child')).toEqual({ source: 'A', target: 'B', type: 'parent' });
    expect(normalizeLink('A', 'B', 'nope')).toBeNull();
    // the same stored row reads correctly from both ends
    const row = { link_type: 'parent', source_ticket_id: 'B', target_ticket_id: 'A' };
    expect(relationFor(row, 'A')).toBe('parent');
    expect(relationFor(row, 'B')).toBe('child');
    expect(relationFor({ link_type: 'merged', source_ticket_id: 'A' }, 'A')).toBe('merged_into');
  });

  const linkScript = (over = []) => [
    ['SELECT id FROM tickets WHERE id = ANY', [{ id: 'TICK-001' }, { id: 'TICK-002' }]],
    ...over,
    ['INSERT INTO ticket_links', [{ id: LINK_ID, created_at: new Date() }]],
  ];

  it('customers cannot read or change links', async () => {
    const app = appWith(fakePool());
    expect((await as(app, 'customer').get('/tickets/TICK-001/links')).status).toBe(403);
    expect((await as(app, 'customer').post('/tickets/TICK-001/links').send({ targetTicketId: 'TICK-002', relation: 'related' })).status).toBe(403);
    expect((await as(app, 'customer').del(`/tickets/TICK-001/links/${LINK_ID}`)).status).toBe(403);
  });

  it('adds a link, audits both tickets, and validates input', async () => {
    const pool = fakePool(linkScript());
    const app = appWith(pool);
    const res = await as(app, 'agent').post('/tickets/TICK-001/links').send({ targetTicketId: 'TICK-002', relation: 'duplicate_of' });
    expect(res.status).toBe(201);
    expect(pool.log.find((l) => l.q.startsWith('INSERT INTO ticket_links')).params).toEqual([TENANT, 'TICK-001', 'TICK-002', 'duplicate', AGENT]);
    expect(activities(pool).map((a) => `${a.ticket}:${a.action}`)).toEqual(['TICK-001:link_added', 'TICK-002:link_added']);
    expect(activities(pool)[1].details.relation).toBe('has_duplicate');

    expect((await as(app, 'agent').post('/tickets/TICK-001/links').send({ targetTicketId: 'TICK-002', relation: 'friend' })).status).toBe(400);
    expect((await as(app, 'agent').post('/tickets/TICK-001/links').send({ relation: 'related' })).status).toBe(400);
    expect((await as(app, 'agent').post('/tickets/TICK-001/links').send({ targetTicketId: 'TICK-001', relation: 'related' })).status).toBe(400);
  });

  it('404s when either ticket is outside the tenant', async () => {
    const pool = fakePool([['SELECT id FROM tickets WHERE id = ANY', [{ id: 'TICK-001' }]]]);
    expect((await as(appWith(pool), 'agent').post('/tickets/TICK-001/links').send({ targetTicketId: 'TICK-X', relation: 'related' })).status).toBe(404);
  });

  it('answers 409 for an existing pair, a second parent, and a parent cycle', async () => {
    const dup = fakePool(linkScript().map((e) => (e[0] === 'INSERT INTO ticket_links' ? ['INSERT INTO ticket_links', () => { const err = new Error('dup'); err.code = '23505'; throw err; }] : e)));
    expect((await as(appWith(dup), 'agent').post('/tickets/TICK-001/links').send({ targetTicketId: 'TICK-002', relation: 'related' })).status).toBe(409);

    const hasParent = fakePool(linkScript([["link_type = 'parent' AND target_ticket_id = $2", [{ source_ticket_id: 'TICK-009' }]]]));
    const r2 = await as(appWith(hasParent), 'agent').post('/tickets/TICK-001/links').send({ targetTicketId: 'TICK-002', relation: 'child' });
    expect(r2.status).toBe(409);
    expect(r2.body.error).toContain('already has a parent');

    const cyc = fakePool(linkScript([['WITH RECURSIVE', [{ '?column?': 1 }]], ["link_type = 'parent' AND target_ticket_id = $2", []]]));
    const r3 = await as(appWith(cyc), 'agent').post('/tickets/TICK-001/links').send({ targetTicketId: 'TICK-002', relation: 'child' });
    expect(r3.status).toBe(409);
    expect(r3.body.error).toContain('ancestor');
    expect(cyc.log.some((l) => l.q.startsWith('INSERT INTO ticket_links'))).toBe(false);
  });

  it('lists links relative to the ticket and flags merge links as not removable', async () => {
    const pool = fakePool([
      ['SELECT 1 FROM tickets', [{ '?column?': 1 }]],
      ['FROM ticket_links l', [
        { id: LINK_ID, link_type: 'parent', source_ticket_id: 'TICK-002', target_ticket_id: 'TICK-001', created_at: 'x', other_id: 'TICK-002', other_title: 'Epic', other_status: 'open', other_priority: 'high' },
        { id: 'm', link_type: 'merged', source_ticket_id: 'TICK-003', target_ticket_id: 'TICK-001', created_at: 'y', other_id: 'TICK-003', other_title: 'Dup', other_status: 'closed', other_priority: 'low' },
      ]],
    ]);
    const res = await as(appWith(pool), 'agent').get('/tickets/TICK-001/links');
    expect(res.body.data.map((l) => [l.relation, l.removable])).toEqual([['parent', true], ['merged_from', false]]);
  });

  it('removes a link (audited), but never a merge link', async () => {
    const pool = fakePool([
      ['SELECT id, link_type, source_ticket_id, target_ticket_id FROM ticket_links', [{ id: LINK_ID, link_type: 'related', source_ticket_id: 'TICK-001', target_ticket_id: 'TICK-002' }]],
      ['DELETE FROM ticket_links', { rows: [], rowCount: 1 }],
    ]);
    expect((await as(appWith(pool), 'agent').del(`/tickets/TICK-001/links/${LINK_ID}`)).status).toBe(200);
    expect(activities(pool).map((a) => a.action)).toEqual(['link_removed', 'link_removed']);

    const merged = fakePool([['SELECT id, link_type', [{ id: LINK_ID, link_type: 'merged', source_ticket_id: 'TICK-001', target_ticket_id: 'TICK-002' }]]]);
    expect((await as(appWith(merged), 'agent').del(`/tickets/TICK-001/links/${LINK_ID}`)).status).toBe(400);
    expect((await as(appWith(fakePool()), 'agent').del('/tickets/TICK-001/links/not-a-uuid')).status).toBe(404);
  });
});

describe('canned responses', () => {
  const row = (over = {}) => ({ id: RESP_ID, title: 'Greeting', body: 'Hi {{requester.name}}', scope: 'shared', owner_id: null, created_at: 'a', updated_at: 'b', ...over });

  it('is for agents and admins only', async () => {
    const app = appWith(fakePool());
    expect((await as(app, 'customer').get('/canned-responses')).status).toBe(403);
    expect((await as(app, 'customer').post('/canned-responses').send({ title: 't', body: 'b' })).status).toBe(403);
    expect((await as(app, 'customer').post(`/canned-responses/${RESP_ID}/render`).send({ ticketId: 'T' })).status).toBe(403);
  });

  it('lists shared + own personal responses of the tenant only, with canManage flags', async () => {
    const pool = fakePool([['FROM canned_responses', [row(), row({ id: 'p', scope: 'personal', owner_id: AGENT })]]]);
    const res = await as(appWith(pool), 'agent').get('/canned-responses');
    expect(pool.log[0].params.slice(0, 2)).toEqual([TENANT, AGENT]);
    expect(pool.log[0].q).toContain("scope = 'shared' OR owner_id = $2");
    expect(res.body.data.map((r) => [r.scope, r.canManage])).toEqual([['shared', false], ['personal', true]]);
    const admin = await as(appWith(pool), 'admin').get('/canned-responses');
    expect(admin.body.data[0].canManage).toBe(true);
  });

  it('agents create personal responses; shared needs an admin; input is validated', async () => {
    const pool = fakePool([['INSERT INTO canned_responses', (p) => [row({ title: p[1], body: p[2], scope: p[3], owner_id: p[4] })]]]);
    const app = appWith(pool);
    const personal = await as(app, 'agent').post('/canned-responses').send({ title: ' Hello ', body: 'Hi {{agent.name}} {{bogus.key}}' });
    expect(personal.status).toBe(201);
    expect(personal.body.data).toMatchObject({ scope: 'personal', ownerId: AGENT, title: 'Hello', unknownPlaceholders: ['bogus.key'] });

    expect((await as(app, 'agent').post('/canned-responses').send({ title: 'x', body: 'y', scope: 'shared' })).status).toBe(403);
    const shared = await as(app, 'admin').post('/canned-responses').send({ title: 'x', body: 'y', scope: 'shared' });
    expect(shared.status).toBe(201);
    expect(pool.log.at(-1).params).toEqual([TENANT, 'x', 'y', 'shared', null, ADMIN]);

    expect((await as(app, 'agent').post('/canned-responses').send({ title: '', body: 'y' })).status).toBe(400);
    expect((await as(app, 'agent').post('/canned-responses').send({ title: 'x', body: '   ' })).status).toBe(400);
    expect((await as(app, 'agent').post('/canned-responses').send({ title: 'x'.repeat(201), body: 'y' })).status).toBe(400);
    expect((await as(app, 'agent').post('/canned-responses').send({ title: 'x', body: 'y', scope: 'team' })).status).toBe(400);
  });

  it('only admins change shared responses; only the owner changes a personal one; others see 404', async () => {
    const sharedPool = fakePool([['SELECT id, title, body, scope', [row()]], ['UPDATE canned_responses', [row({ title: 'New' })]], ['DELETE FROM canned_responses', { rows: [], rowCount: 1 }]]);
    expect((await as(appWith(sharedPool), 'agent').put(`/canned-responses/${RESP_ID}`).send({ title: 'New' })).status).toBe(403);
    expect((await as(appWith(sharedPool), 'agent').del(`/canned-responses/${RESP_ID}`)).status).toBe(403);
    expect((await as(appWith(sharedPool), 'admin').put(`/canned-responses/${RESP_ID}`).send({ title: 'New' })).status).toBe(200);
    expect((await as(appWith(sharedPool), 'admin').del(`/canned-responses/${RESP_ID}`)).status).toBe(200);

    // someone else's personal response is invisible (the lookup is scoped to owner_id = caller)
    const hidden = fakePool([['SELECT id, title, body, scope', []]]);
    expect((await as(appWith(hidden), 'agent').put(`/canned-responses/${RESP_ID}`).send({ title: 'x' })).status).toBe(404);
    expect(hidden.log[0].params).toEqual([RESP_ID, TENANT, AGENT]);
    expect((await as(appWith(fakePool()), 'agent').put('/canned-responses/nope').send({ title: 'x' })).status).toBe(404);
  });

  it('renders placeholders with the ticket, the requester and the acting agent', async () => {
    const pool = fakePool([
      ['SELECT body FROM canned_responses', [{ body: 'Hi {{requester.name}}, {{agent.name}} here re {{ticket.id}} - {{tenant.name}}' }]],
      ['FROM tickets t', [{ id: 'TICK-5', title: 'T', status: 'open', priority: 'low', requester_name: null, requester_email: null, creator_name: 'Casey', creator_email: 'c@x.io', assignee_name: null, tenant_name: 'Acme' }]],
      ['SELECT name, email FROM users', [{ name: 'Alex Agent', email: 'agent@x.io' }]],
    ]);
    const res = await as(appWith(pool), 'agent').post(`/canned-responses/${RESP_ID}/render`).send({ ticketId: 'TICK-5' });
    expect(res.status).toBe(200);
    expect(res.body.data.text).toBe('Hi Casey, Alex Agent here re TICK-5 - Acme');
    expect(pool.log[0].params).toEqual([RESP_ID, TENANT, AGENT]);
    expect(pool.log[1].params).toEqual(['TICK-5', TENANT]);

    expect((await as(appWith(fakePool([['SELECT body FROM canned_responses', []]])), 'agent').post(`/canned-responses/${RESP_ID}/render`).send({ ticketId: 'T' })).status).toBe(404);
    expect((await as(appWith(fakePool()), 'agent').post(`/canned-responses/${RESP_ID}/render`).send({})).status).toBe(400);
  });
});

describe('CSAT rate limiting', () => {
  it('keys public requests by the client address the gateway forwarded, not by the gateway', async () => {
    const { clientKey } = await import('../../microservices/ticket-service/routes/csat.js');
    const viaGateway = (peer, xff) => clientKey({ socket: { remoteAddress: peer }, headers: xff ? { 'x-forwarded-for': xff } : {} });
    expect(viaGateway('::ffff:127.0.0.1', '203.0.113.9')).toBe('203.0.113.9');
    expect(viaGateway('172.18.0.5', '203.0.113.9, 10.0.0.1')).toBe('203.0.113.9');
    expect(viaGateway('127.0.0.1', '')).toBe('127.0.0.1');
    // a direct public peer cannot choose its own bucket
    expect(viaGateway('198.51.100.7', '203.0.113.9')).toBe('198.51.100.7');
  });

  it('actually throttles when enabled', async () => {
    const app = appWith(fakePool(), { publicRateLimit: { windowMs: 60_000, max: 3 } });
    const codes = [];
    for (let i = 0; i < 5; i += 1) codes.push((await request(app).get('/csat/respond').query({ token: 'x' })).status);
    expect(codes).toEqual([400, 400, 400, 429, 429]);
  });
});

describe('CSAT', () => {
  const ticketRow = (over = {}) => ({ id: 'TICK-1', title: 'VPN', status: 'resolved', tenant_id: TENANT, created_by: CUSTOMER, requester_email: null, merged: false, ...over });
  const tokenFor = (over = {}) => csat.signCsatToken({ ticketId: 'TICK-1', tenantId: TENANT, ...over });
  const publicScript = (ticket, { existing = [], inserted = [{ id: 'c1' }] } = {}) => [
    ['FROM tickets t WHERE t.id', ticket ? [ticket] : []],
    ['SELECT rating, comment, channel', existing],
    ['INSERT INTO ticket_csat', inserted],
  ];

  describe('public link', () => {
    it('shows the feedback request for a valid link', async () => {
      const res = await request(appWith(fakePool(publicScript(ticketRow())))).get('/csat/respond').query({ token: tokenFor() });
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ ticketId: 'TICK-1', ticketTitle: 'VPN', eligible: true, alreadyRated: false, rating: null });
    });

    it('rejects invalid, forged and expired tokens without touching the database', async () => {
      const pool = fakePool();
      const app = appWith(pool);
      expect((await request(app).get('/csat/respond').query({ token: 'garbage' })).status).toBe(400);
      expect((await request(app).get('/csat/respond')).status).toBe(400);
      expect((await request(app).post('/csat/respond').send({ token: tokenFor() + 'x', rating: 'good' })).status).toBe(400);
      const expired = csat.signCsatToken({ ticketId: 'TICK-1', tenantId: TENANT }, { now: Date.now() - 30 * 86400_000 });
      const res = await request(app).post('/csat/respond').send({ token: expired, rating: 'good' });
      expect(res.status).toBe(410);
      expect(res.body.code).toBe('LINK_EXPIRED');
      expect(pool.log).toHaveLength(0);
    });

    it('records a rating once, audits it, and answers 409 the second time', async () => {
      const pool = fakePool(publicScript(ticketRow()));
      const app = appWith(pool);
      const res = await request(app).post('/csat/respond').send({ token: tokenFor(), rating: 'good', comment: '  Fast!  ' });
      expect(res.status).toBe(201);
      const insert = pool.log.find((l) => l.q.startsWith('INSERT INTO ticket_csat'));
      expect(insert.params).toEqual([TENANT, 'TICK-1', 'good', 'Fast!']);
      expect(insert.q).toContain('ON CONFLICT (ticket_id) DO NOTHING');
      expect(activities(pool)).toEqual([{ ticket: 'TICK-1', user: null, action: 'csat_submitted', details: { rating: 'good', channel: 'email_link', hasComment: true } }]);

      const again = fakePool(publicScript(ticketRow(), { inserted: [] }));
      const r2 = await request(appWith(again)).post('/csat/respond').send({ token: tokenFor(), rating: 'bad' });
      expect(r2.status).toBe(409);
      expect(r2.body.code).toBe('ALREADY_RATED');
      expect(again.log.some((l) => l.q.startsWith('INSERT INTO ticket_activities'))).toBe(false);
    });

    it('validates the rating and the comment', async () => {
      const app = appWith(fakePool(publicScript(ticketRow())));
      expect((await request(app).post('/csat/respond').send({ token: tokenFor(), rating: 'amazing' })).status).toBe(400);
      expect((await request(app).post('/csat/respond').send({ token: tokenFor() })).status).toBe(400);
      expect((await request(app).post('/csat/respond').send({ token: tokenFor(), rating: 'good', comment: 'x'.repeat(2001) })).status).toBe(400);
    });

    it('does not accept ratings for unresolved or merged tickets, or for tickets of another tenant', async () => {
      for (const t of [ticketRow({ status: 'open' }), ticketRow({ merged: true })]) {
        const res = await request(appWith(fakePool(publicScript(t)))).post('/csat/respond').send({ token: tokenFor(), rating: 'good' });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('NOT_RESOLVED');
      }
      const pool = fakePool(publicScript(null));
      expect((await request(appWith(pool)).post('/csat/respond').send({ token: tokenFor({ tenantId: '99999999-0000-0000-0000-000000000009' }), rating: 'good' })).status).toBe(400);
      expect(pool.log[0].params).toEqual(['TICK-1', '99999999-0000-0000-0000-000000000009']);
    });
  });

  describe('in the app', () => {
    const ratingRow = { rating: 'neutral', comment: null, channel: 'app', created_at: 'a', updated_at: 'b', respondent_name: 'Cust' };

    it('the requester can rate a resolved ticket; re-rating is an update', async () => {
      const pool = fakePool([['FROM tickets t WHERE t.id', [ticketRow()]], ['INSERT INTO ticket_csat', [{ created: true }]]]);
      const res = await as(appWith(pool), 'customer').post('/tickets/TICK-1/csat').send({ rating: 'neutral', comment: 'ok' });
      expect(res.status).toBe(201);
      expect(pool.log.find((l) => l.q.startsWith('INSERT INTO ticket_csat')).params).toEqual([TENANT, 'TICK-1', 'neutral', 'ok', CUSTOMER]);
      expect(activities(pool)[0].action).toBe('csat_submitted');

      const again = fakePool([['FROM tickets t WHERE t.id', [ticketRow()]], ['INSERT INTO ticket_csat', [{ created: false }]]]);
      const r2 = await as(appWith(again), 'customer').post('/tickets/TICK-1/csat').send({ rating: 'good' });
      expect(r2.status).toBe(200);
      expect(activities(again)[0].action).toBe('csat_updated');
    });

    it('matches the requester by e-mail for tickets that arrived through a channel', async () => {
      const pool = fakePool([['FROM tickets t WHERE t.id', [ticketRow({ created_by: AGENT, requester_email: 'Cust@X.io' })]], ['INSERT INTO ticket_csat', [{ created: true }]]]);
      expect((await as(appWith(pool), 'customer').post('/tickets/TICK-1/csat').send({ rating: 'good' })).status).toBe(201);
    });

    it('other customers get 404, staff get 403, unresolved tickets 409', async () => {
      const t = [['FROM tickets t WHERE t.id', [ticketRow()]]];
      expect((await as(appWith(fakePool(t)), 'other').post('/tickets/TICK-1/csat').send({ rating: 'good' })).status).toBe(404);
      expect((await as(appWith(fakePool(t)), 'agent').post('/tickets/TICK-1/csat').send({ rating: 'good' })).status).toBe(403);
      expect((await as(appWith(fakePool([['FROM tickets t WHERE t.id', [ticketRow({ status: 'in_progress' })]]])), 'customer').post('/tickets/TICK-1/csat').send({ rating: 'good' })).status).toBe(409);
      expect((await as(appWith(fakePool([['FROM tickets t WHERE t.id', []]])), 'customer').post('/tickets/TICK-1/csat').send({ rating: 'good' })).status).toBe(404);
      expect((await as(appWith(fakePool(t)), 'customer').post('/tickets/TICK-1/csat').send({ rating: 'meh' })).status).toBe(400);
    });

    it('the rating is visible to staff and to the requester, not to other customers', async () => {
      const script = [['FROM tickets t WHERE t.id', [ticketRow()]], ['FROM ticket_csat c', [ratingRow]]];
      const staff = await as(appWith(fakePool(script)), 'agent').get('/tickets/TICK-1/csat');
      expect(staff.body.data).toMatchObject({ eligible: true, canRate: false, rating: { rating: 'neutral', respondent: 'Cust' } });
      const owner = await as(appWith(fakePool(script)), 'customer').get('/tickets/TICK-1/csat');
      expect(owner.body.data.canRate).toBe(true);
      expect((await as(appWith(fakePool(script)), 'other').get('/tickets/TICK-1/csat')).status).toBe(404);
    });
  });

  describe('summary', () => {
    it('computes CSAT % as good / all ratings, staff only', async () => {
      const pool = fakePool([
        ['GROUP BY rating', [{ rating: 'good', n: 6 }, { rating: 'neutral', n: 2 }, { rating: 'bad', n: 2 }]],
        ['c.comment IS NOT NULL', [{ ticket_id: 'TICK-1', title: 'VPN', rating: 'bad', comment: 'slow', created_at: 'x' }]],
      ]);
      const res = await as(appWith(pool), 'agent').get('/csat/summary?days=7');
      expect(res.body.data).toMatchObject({ days: 7, total: 10, good: 6, neutral: 2, bad: 2, csatPercent: 60 });
      expect(res.body.data.recent[0]).toMatchObject({ ticketId: 'TICK-1', comment: 'slow' });
      expect(pool.log[0].params).toEqual([TENANT, 7]);
      expect((await as(appWith(fakePool()), 'customer').get('/csat/summary')).status).toBe(403);
    });

    it('has no percentage without ratings and clamps the period', async () => {
      const pool = fakePool([['GROUP BY rating', []], ['c.comment IS NOT NULL', []]]);
      const res = await as(appWith(pool), 'admin').get('/csat/summary?days=99999');
      expect(res.body.data).toMatchObject({ days: 365, total: 0, csatPercent: null });
    });
  });
});
