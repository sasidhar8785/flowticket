import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createCommentsRouter, readInternalFlag, resolveCommentNotifier, MAX_COMMENT_LENGTH } from '../../microservices/ticket-service/routes/comments.js';
import { createActivitiesRouter } from '../../microservices/ticket-service/routes/activities.js';
import {
  diffTicketChanges, normalizeActivity, referencedAssigneeIds, excerpt, CUSTOMER_ACTIVITY_FILTER, CUSTOMER_VISIBLE_ACTIONS,
} from '../../microservices/ticket-service/lib/activity.js';
import { resetSchemaFlagsForTests } from '../../microservices/ticket-service/lib/permissions.js';

const TENANT = '10000000-0000-0000-0000-000000000001';
const ME = 'u-customer';
const AGENT = 'u-agent';
const ADMIN = 'u-admin';

/** In-memory stand-in for the tables the comment / activity routes touch. */
function fakeDb() {
  const db = {
    tickets: [
      { id: 'T-1', tenant_id: TENANT, title: 'Mine', created_by: ME },
      { id: 'T-2', tenant_id: TENANT, title: 'Theirs', created_by: 'someone-else' },
    ],
    comments: [],
    attachments: [],
    activities: [],
    users: { [ME]: { name: 'Cora Customer', email: 'cora@example.test' }, [AGENT]: { name: 'Ann Agent', email: 'ann@example.test' }, [ADMIN]: { name: 'Al Admin', email: 'al@example.test' } },
    nextId: 1,
    log: [],
  };
  db.query = vi.fn(async (sql, p = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    db.log.push(q);
    if (/information_schema/.test(q)) return { rows: [{ table_name: 'comments', column_name: 'author_name' }, { table_name: 'comments', column_name: 'author_email' }] };
    let m;
    if ((m = /^SELECT id, created_by FROM tickets WHERE id = \$1 AND tenant_id = \$2/.exec(q))) {
      return { rows: db.tickets.filter((t) => t.id === p[0] && t.tenant_id === p[1]).map(({ id, created_by }) => ({ id, created_by })) };
    }
    if (/^SELECT id, title, status, priority, assigned_to, created_by, tenant_id FROM tickets/.test(q)) {
      return { rows: db.tickets.filter((t) => t.id === p[0] && t.tenant_id === p[1]) };
    }
    if (/^SELECT name, email FROM users WHERE id/.test(q)) return { rows: db.users[p[0]] ? [db.users[p[0]]] : [] };
    if (/^INSERT INTO comments/.test(q)) {
      const row = { id: db.nextId++, ticket_id: p[0], user_id: p[1], tenant_id: p[2], content: p[3], is_internal: p[4], created_at: new Date(), updated_at: new Date(), edited_at: null };
      db.comments.push(row);
      const { tenant_id, ...rest } = row;
      return { rows: [rest] };
    }
    if (/^INSERT INTO ticket_activities/.test(q)) {
      db.activities.push({ ticket_id: p[0], user_id: p[1], action: p[2], details: JSON.parse(p[3]) });
      return { rows: [] };
    }
    if (/^UPDATE tickets SET/.test(q)) return { rows: [], rowCount: 1 };
    if (/^SELECT c\.id, c\.ticket_id.*FROM comments c/.test(q)) {
      let rows = db.comments.filter((c) => c.ticket_id === p[0] && c.tenant_id === p[1]);
      if (/c\.is_internal = false/.test(q)) rows = rows.filter((c) => !c.is_internal);
      if (/c\.id = \$3/.test(q)) rows = rows.filter((c) => c.id === p[2]);
      return { rows: rows.map((c) => ({ ...c, author: db.users[c.user_id]?.name, author_email: db.users[c.user_id]?.email, author_role: 'agent' })) };
    }
    if (/FROM ticket_attachments\s+WHERE ticket_id = \$1 AND tenant_id = \$2 AND comment_id = ANY/.test(q)) {
      return { rows: db.attachments.filter((a) => p[2].includes(a.comment_id)) };
    }
    if (/^SELECT id, user_id, content, is_internal FROM comments/.test(q)) {
      return { rows: db.comments.filter((c) => c.id === p[0] && c.ticket_id === p[1] && c.tenant_id === p[2]) };
    }
    if (/^UPDATE comments SET content/.test(q)) {
      const c = db.comments.find((x) => x.id === p[1]);
      c.content = p[0]; c.edited_at = new Date();
      return { rows: [], rowCount: 1 };
    }
    if (/^UPDATE ticket_activities/.test(q)) return { rows: [], rowCount: 1 };
    if (/^SELECT COUNT\(\*\)::int AS n FROM ticket_attachments/.test(q)) return { rows: [{ n: db.attachments.filter((a) => a.comment_id === p[0]).length }] };
    if (/^DELETE FROM comments/.test(q)) { db.comments = db.comments.filter((c) => c.id !== p[0]); return { rows: [], rowCount: 1 }; }
    if (/^DELETE FROM ticket_activities/.test(q)) return { rows: [], rowCount: 1 };
    throw new Error(`unexpected SQL: ${q}`);
  });
  return db;
}

// The real notifier would call notification-service over HTTP: tests always inject their own (default: none).
function buildApp(db, { notifier = () => null } = {}) {
  const authenticateToken = (req, res, next) => {
    const raw = req.header('x-test-user');
    if (!raw) return res.status(401).json({ success: false });
    const u = JSON.parse(raw);
    req.user = { id: u.userId, tenantId: TENANT, ...u };
    req.tenantId = TENANT;
    return next();
  };
  const emitted = [];
  const app = express();
  app.use(express.json());
  app.use(createCommentsRouter({ pool: db, authenticateToken, emitComment: (e) => emitted.push(e), notifier }));
  app.use(createActivitiesRouter({ pool: db, authenticateToken }));
  return { app, emitted };
}
const as = (userId, role) => JSON.stringify({ userId, role, email: `${userId}@example.test` });
const customer = as(ME, 'viewer');
const agent = as(AGENT, 'agent');
const admin = as(ADMIN, 'tenant_admin');

beforeEach(() => resetSchemaFlagsForTests());

describe('POST /tickets/:id/comments', () => {
  it('lets a customer reply publicly but never create an internal note', async () => {
    const db = fakeDb();
    const { app } = buildApp(db);
    const ok = await request(app).post('/tickets/T-1/comments').set('x-test-user', customer).send({ content: ' Hello ' });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ content: 'Hello', is_internal: false, author: 'Cora Customer' });

    for (const body of [{ content: 'x', is_internal: true }, { content: 'x', isInternal: true }, { content: 'x', internal: 'true' }]) {
      const res = await request(app).post('/tickets/T-1/comments').set('x-test-user', customer).send(body);
      expect(res.status).toBe(403);
    }
    expect(db.comments).toHaveLength(1);
  });

  it('stores internal notes flagged and writes an activity with the flag', async () => {
    const db = fakeDb();
    const { app, emitted } = buildApp(db);
    const res = await request(app).post('/tickets/T-1/comments').set('x-test-user', agent).send({ content: 'Call the vendor', is_internal: true });
    expect(res.status).toBe(201);
    expect(res.body.data.is_internal).toBe(true);
    expect(db.comments[0].is_internal).toBe(true);
    expect(db.activities[0]).toMatchObject({ ticket_id: 'T-1', action: 'comment_added', details: { is_internal: true, commentId: db.comments[0].id } });
    expect(emitted[0]).toMatchObject({ ticketId: 'T-1', isInternal: true, tenantId: TENANT });
  });

  it('validates the content', async () => {
    const { app } = buildApp(fakeDb());
    expect((await request(app).post('/tickets/T-1/comments').set('x-test-user', agent).send({ content: '   ' })).status).toBe(400);
    expect((await request(app).post('/tickets/T-1/comments').set('x-test-user', agent).send({})).status).toBe(400);
    expect((await request(app).post('/tickets/T-1/comments').set('x-test-user', agent).send({ content: 'x'.repeat(MAX_COMMENT_LENGTH + 1) })).status).toBe(400);
  });

  it('hides tickets a customer does not own', async () => {
    const { app } = buildApp(fakeDb());
    expect((await request(app).post('/tickets/T-2/comments').set('x-test-user', customer).send({ content: 'x' })).status).toBe(404);
    expect((await request(app).post('/tickets/NOPE/comments').set('x-test-user', agent).send({ content: 'x' })).status).toBe(404);
  });

  it('calls notifyTicketCommented({ ticket, comment, actor }) and survives a failing notifier', async () => {
    const db = fakeDb();
    const notify = vi.fn(async () => {});
    const { app } = buildApp(db, { notifier: () => notify });
    await request(app).post('/tickets/T-1/comments').set('x-test-user', agent).send({ content: 'Reply' }).expect(201);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const arg = notify.mock.calls[0][0];
    expect(arg.ticket).toMatchObject({ id: 'T-1', created_by: ME });
    expect(arg.comment).toMatchObject({ content: 'Reply', is_internal: false });
    expect(arg.actor).toMatchObject({ id: AGENT, name: 'Ann Agent', role: 'agent' });

    const boom = vi.fn(async () => { throw new Error('mail down'); });
    const second = buildApp(fakeDb(), { notifier: () => boom });
    await request(second.app).post('/tickets/T-1/comments').set('x-test-user', agent).send({ content: 'Reply' }).expect(201);
  });

  it('works while the notifier does not exist yet', async () => {
    const { app } = buildApp(fakeDb(), { notifier: () => null });
    await request(app).post('/tickets/T-1/comments').set('x-test-user', agent).send({ content: 'Reply' }).expect(201);
  });
});

describe('notifier lookup', () => {
  it('finds a named export, a helper method or a default-export method, and ignores non-functions', () => {
    const fn = vi.fn();
    expect(resolveCommentNotifier({ notifyTicketCommented: fn })).toBeTypeOf('function');
    expect(resolveCommentNotifier({ notificationHelper: { notifyTicketCommented: fn } })).toBeTypeOf('function');
    expect(resolveCommentNotifier({ default: { notifyTicketCommented: fn } })).toBeTypeOf('function');
    expect(resolveCommentNotifier({ notifyTicketCommented: 'nope' })).toBeNull();
    expect(resolveCommentNotifier({})).toBeNull();
    const helper = { calls: 0, notifyTicketCommented() { this.calls += 1; } };
    resolveCommentNotifier({ notificationHelper: helper })({ a: 1 });
    expect(helper.calls).toBe(1); // keeps `this`
  });

  it('reads every spelling of the internal flag', () => {
    expect(readInternalFlag({ is_internal: true })).toBe(true);
    expect(readInternalFlag({ isInternal: 'true' })).toBe(true);
    expect(readInternalFlag({ internal: 1 })).toBe(true);
    expect(readInternalFlag({ internal: false })).toBe(false);
    expect(readInternalFlag({})).toBe(false);
    expect(readInternalFlag(undefined)).toBe(false);
  });
});

describe('GET /tickets/:id/comments', () => {
  it('filters internal notes for customers and shows everything to staff', async () => {
    const db = fakeDb();
    const { app } = buildApp(db);
    await request(app).post('/tickets/T-1/comments').set('x-test-user', customer).send({ content: 'public one' });
    await request(app).post('/tickets/T-1/comments').set('x-test-user', agent).send({ content: 'secret', is_internal: true });
    db.attachments.push({ id: 'f1', comment_id: db.comments[1].id, original_name: 'log.txt', mime_type: 'text/plain', file_size: '5' });

    const mine = await request(app).get('/tickets/T-1/comments').set('x-test-user', customer);
    expect(mine.body.data.map((c) => c.content)).toEqual(['public one']);
    expect(JSON.stringify(mine.body)).not.toContain('secret');

    const staff = await request(app).get('/tickets/T-1/comments').set('x-test-user', agent);
    expect(staff.body.data).toHaveLength(2);
    expect(staff.body.data[1]).toMatchObject({ is_internal: true, attachments: [{ id: 'f1', name: 'log.txt', size: 5 }] });
  });

  it('returns 404 for a customer on somebody elses ticket', async () => {
    const { app } = buildApp(fakeDb());
    expect((await request(app).get('/tickets/T-2/comments').set('x-test-user', customer)).status).toBe(404);
  });
});

describe('PUT / DELETE /tickets/:id/comments/:commentId', () => {
  async function seed() {
    const db = fakeDb();
    const built = buildApp(db);
    await request(built.app).post('/tickets/T-1/comments').set('x-test-user', customer).send({ content: 'customer text' });
    await request(built.app).post('/tickets/T-1/comments').set('x-test-user', agent).send({ content: 'agent note', is_internal: true });
    return { db, ...built, customerComment: db.comments[0].id, note: db.comments[1].id };
  }

  it('lets the author edit and stamps edited_at', async () => {
    const { app, customerComment } = await seed();
    const res = await request(app).put(`/tickets/T-1/comments/${customerComment}`).set('x-test-user', customer).send({ content: 'fixed typo' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ content: 'fixed typo' });
    expect(res.body.data.edited_at).toBeTruthy();
  });

  it('lets a tenant admin edit and delete anybody\'s comment but not another agent', async () => {
    const { app, db, customerComment, note } = await seed();
    expect((await request(app).put(`/tickets/T-1/comments/${customerComment}`).set('x-test-user', admin).send({ content: 'moderated' })).status).toBe(200);
    expect((await request(app).put(`/tickets/T-1/comments/${customerComment}`).set('x-test-user', agent).send({ content: 'nope' })).status).toBe(403);
    expect((await request(app).delete(`/tickets/T-1/comments/${customerComment}`).set('x-test-user', agent)).status).toBe(403);
    expect((await request(app).delete(`/tickets/T-1/comments/${note}`).set('x-test-user', admin)).status).toBe(200);
    expect(db.comments.map((c) => c.id)).toEqual([customerComment]);
    expect(db.activities.some((a) => a.action === 'comment_deleted')).toBe(true);
  });

  it('hides internal notes from customers even when they guess the id', async () => {
    const { app, note } = await seed();
    expect((await request(app).put(`/tickets/T-1/comments/${note}`).set('x-test-user', customer).send({ content: 'x' })).status).toBe(404);
    expect((await request(app).delete(`/tickets/T-1/comments/${note}`).set('x-test-user', customer)).status).toBe(404);
  });

  it('refuses to delete a comment that still has attachments', async () => {
    const { app, db, customerComment } = await seed();
    db.attachments.push({ id: 'f1', comment_id: customerComment });
    const res = await request(app).delete(`/tickets/T-1/comments/${customerComment}`).set('x-test-user', customer);
    expect(res.status).toBe(409);
    expect(db.comments).toHaveLength(2);
  });

  it('404s for bad or foreign comment ids and 400s for empty text', async () => {
    const { app, customerComment } = await seed();
    expect((await request(app).put('/tickets/T-1/comments/abc').set('x-test-user', agent).send({ content: 'x' })).status).toBe(404);
    expect((await request(app).put('/tickets/T-1/comments/9999').set('x-test-user', agent).send({ content: 'x' })).status).toBe(404);
    expect((await request(app).put(`/tickets/T-1/comments/${customerComment}`).set('x-test-user', customer).send({ content: ' ' })).status).toBe(400);
  });
});

// -------------------------------------------------------------------------------------------------------------------
describe('ticket history helpers', () => {
  it('diffs only what changed', () => {
    const before = { title: 'A', description: 'd', status: 'open', priority: 'low', category: 'General', assigned_to: null };
    const after = { ...before, status: 'in_progress', assigned_to: 'u1', description: 'd2' };
    expect(diffTicketChanges(before, after)).toEqual([
      ['status_changed', { field: 'status', from: 'open', to: 'in_progress' }],
      ['assignee_changed', { field: 'assigned_to', from: null, to: 'u1' }],
      ['description_changed', { field: 'description' }],
    ]);
    expect(diffTicketChanges(before, { ...before })).toEqual([]);
    expect(diffTicketChanges(null, after)).toEqual([]);
  });

  it('normalises rows written by ticket-service, workflow-service and files-service', () => {
    const names = new Map([['u2', 'Bob']]);
    const mine = normalizeActivity({ id: 1, user_id: 'u1', action: 'status_changed', details: { field: 'status', from: 'open', to: 'resolved' }, created_at: 'now', actor_name: 'Ann', actor_email: 'a@x.y' });
    expect(mine).toMatchObject({ type: 'status_changed', from: 'open', to: 'resolved', source: 'user', actor: { name: 'Ann', email: 'a@x.y' }, workflow: null });

    const wf = normalizeActivity({
      id: 2, user_id: 'u1', action: 'assigned', created_at: 'now', workflow_name: 'Auto triage',
      details: { source: 'workflow', workflowId: 'w1', from: { assigned_to: null }, to: { assigned_to: 'u2' } },
    }, { userNames: names });
    expect(wf).toMatchObject({ type: 'assignee_changed', source: 'workflow', workflow: { id: 'w1', name: 'Auto triage' }, from: null, to: { id: 'u2', name: 'Bob' } });

    const wfStatus = normalizeActivity({ id: 3, action: 'status_changed', created_at: 'now', details: { source: 'workflow', from: { status: 'open' }, to: { status: 'waiting' } } });
    expect(wfStatus).toMatchObject({ from: 'open', to: 'waiting' });

    const file = normalizeActivity({ id: 4, action: 'attachment_added', created_at: 'now', details: { fileId: 'f', filename: 'a.png', size: 10, mimeType: 'image/png' } });
    expect(file.attachment).toEqual({ id: 'f', name: 'a.png', size: 10, mimeType: 'image/png' });

    const bulk = normalizeActivity({ id: 5, action: 'bulk_update', created_at: 'now', details: { status: 'closed' } });
    expect(bulk).toMatchObject({ type: 'ticket_updated', changes: { status: 'closed' } });

    const legacy = normalizeActivity({ id: 6, action: 'comment_added', created_at: 'now', details: { commentId: 3, content: 'x'.repeat(500) } });
    expect(legacy.comment.excerpt.length).toBeLessThanOrEqual(240);
    expect(legacy.comment.isInternal).toBe(false);
    expect(normalizeActivity({ id: 7, action: 'comment_added', created_at: 'now', details: { commentType: 'internal' } }).comment.isInternal).toBe(true);
  });

  it('shows customers neither e-mail addresses nor workflow internals', () => {
    const row = { id: 1, user_id: 'u1', action: 'status_changed', created_at: 'now', actor_name: 'Ann', actor_email: 'ann@secret.test', workflow_name: 'Secret flow', details: { source: 'workflow', workflowId: 'w1', from: { status: 'open' }, to: { status: 'closed' } } };
    const out = normalizeActivity(row, { customer: true });
    expect(out.source).toBe('system');
    expect(out.workflow).toBeNull();
    expect(out.actor).toBeNull();
    const human = normalizeActivity({ ...row, details: { field: 'status', from: 'open', to: 'closed' } }, { customer: true });
    expect(human.actor).toEqual({ id: 'u1', name: 'Ann', email: null });
  });

  it('collects assignee ids and trims excerpts', () => {
    expect(referencedAssigneeIds([
      { action: 'assigned', details: { from: { assigned_to: 'a' }, to: { assigned_to: 'b' } } },
      { action: 'assignee_changed', details: { from: null, to: 'a' } },
      { action: 'status_changed', details: { from: 'x', to: 'y' } },
    ]).sort()).toEqual(['a', 'b']);
    expect(excerpt('  a   b \n c ')).toBe('a b c');
    expect(excerpt('x'.repeat(300))).toHaveLength(240);
  });

  it('the customer SQL filter whitelists actions and treats missing flags as public', () => {
    for (const action of CUSTOMER_VISIBLE_ACTIONS) expect(CUSTOMER_ACTIVITY_FILTER).toContain(`'${action}'`);
    expect(CUSTOMER_ACTIVITY_FILTER).not.toMatch(/assignee_changed|assigned'|bulk_update|custom_field_changed/);
    // NULL-safe: rows without the key must not be dropped by three-valued logic
    expect(CUSTOMER_ACTIVITY_FILTER).toContain("COALESCE(a.details ->> 'is_internal', '') = 'true'");
    expect(CUSTOMER_ACTIVITY_FILTER).toContain("COALESCE(a.details ->> 'commentType', '') = 'internal'");
  });
});

describe('GET /tickets/:id/activities', () => {
  function activityApp(rows = []) {
    const db = {
      query: vi.fn(async (sql, p = []) => {
        const q = sql.replace(/\s+/g, ' ');
        if (/information_schema/.test(q)) return { rows: [] };
        if (/^SELECT id, created_by FROM tickets/.test(q.trim())) {
          const own = { 'T-1': ME, 'T-2': 'other' }[p[0]];
          return { rows: own ? [{ id: p[0], created_by: own }] : [] };
        }
        if (/FROM ticket_activities a/.test(q)) return { rows: rows.map((r) => ({ ...r, total_count: String(rows.length) })) };
        if (/FROM users WHERE id = ANY/.test(q)) return { rows: [{ id: 'u2', name: 'Bob' }] };
        throw new Error(`unexpected SQL ${q}`);
      }),
    };
    const authenticateToken = (req, res, next) => {
      const u = JSON.parse(req.header('x-test-user'));
      req.user = { id: u.userId, tenantId: TENANT, ...u }; req.tenantId = TENANT; next();
    };
    const app = express();
    app.use(createActivitiesRouter({ pool: db, authenticateToken }));
    return { app, db };
  }
  const activityRow = { id: 'a1', user_id: 'u1', action: 'assigned', created_at: new Date().toISOString(), actor_name: 'Ann', details: { source: 'workflow', from: { assigned_to: null }, to: { assigned_to: 'u2' } } };

  it('returns role-filtered, paginated, normalised events', async () => {
    const { app, db } = activityApp([activityRow]);
    const res = await request(app).get('/tickets/T-1/activities?page=2&limit=500').set('x-test-user', agent);
    expect(res.status).toBe(200);
    expect(res.body.data.activities[0]).toMatchObject({ type: 'assignee_changed', to: { id: 'u2', name: 'Bob' } });
    const [sql, params] = db.query.mock.calls.find(([s]) => /FROM ticket_activities a/.test(s));
    expect(sql).not.toContain('is_internal'); // staff: unfiltered
    expect(params).toEqual(['T-1', TENANT, 100, 100]); // limit capped at 100, page 2
    expect(res.body.data.pagination).toMatchObject({ page: 2, limit: 100 });
  });

  it('applies the customer filter for customers and 404s on other tickets', async () => {
    const { app, db } = activityApp([]);
    const mine = await request(app).get('/tickets/T-1/activities').set('x-test-user', customer);
    expect(mine.status).toBe(200);
    const sql = db.query.mock.calls.find(([s]) => /FROM ticket_activities a/.test(s))[0];
    expect(sql).toContain('is_internal');
    expect(sql).toContain("'comment_added'");
    expect((await request(app).get('/tickets/T-2/activities').set('x-test-user', customer)).status).toBe(404);
    expect((await request(app).get('/tickets/NOPE/activities').set('x-test-user', agent)).status).toBe(404);
  });
});
