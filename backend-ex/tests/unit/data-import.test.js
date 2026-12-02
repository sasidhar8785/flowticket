import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = JWT_SECRET;
process.env.BCRYPT_ROUNDS = '10';

const TENANT = '10000000-0000-0000-0000-000000000001';
const token = (role = 'tenant_admin') => jwt.sign({ userId: 'user-1', tenantId: TENANT, role, email: 'a@b.co' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });

/** Records every statement; answers just enough SQL for the cmdb and users importers. */
function fakePool({ existingCi = false } = {}) {
  const log = [];
  const handler = async (sql, params = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    log.push({ q, params });
    if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/.test(q)) return { rows: [] };
    if (q.startsWith('SELECT name FROM users WHERE id')) return { rows: [{ name: 'Admin' }] };
    if (q.startsWith('SELECT name FROM tenants')) return { rows: [{ name: 'Acme' }] };
    if (q.startsWith('SELECT id FROM configuration_items')) return { rows: existingCi ? [{ id: 'ci-0' }] : [] };
    if (q.startsWith('UPDATE configuration_items')) return { rows: [] };
    if (q.startsWith('INSERT INTO configuration_items')) return { rows: [{ id: 'ci-1' }] };
    if (q.startsWith('SELECT id, name FROM users WHERE lower(email)')) return { rows: [] };
    if (q.startsWith('INSERT INTO users')) return { rows: [{ id: `u-${params[1]}` }] };
    if (q.startsWith('INSERT INTO tenant_memberships')) return { rows: [] };
    if (q.startsWith('INSERT INTO audit_logs')) return { rows: [] };
    throw new Error(`unexpected SQL: ${q}`);
  };
  const client = { query: vi.fn(handler), release: vi.fn() };
  return { query: vi.fn(handler), connect: vi.fn(async () => client), client, log };
}

let createApp;
beforeAll(async () => {
  ({ createApp } = await import('../../microservices/integration-engine/app.js'));
});

describe('data import API', () => {
  let pool;
  let deliver;
  let app;
  beforeEach(() => {
    pool = fakePool();
    deliver = vi.fn().mockResolvedValue({ status: 'sent' });
    app = createApp({
      pool,
      env: { INTEGRATION_ENCRYPTION_KEY: 'c'.repeat(64), SERVICE_KEY: 's'.repeat(40) },
      metrics: false,
      dataImport: { mailer: {}, deliverSetPassword: deliver, checkUsageLimit: async () => ({ allowed: true, limit: -1 }) }
    });
  });
  const post = (entity, body, role) => request(app).post(`/api/v2/data-import/${entity}`).set('Authorization', `Bearer ${token(role)}`).send(body);

  it('requires an administrator (agents and service keys are refused)', async () => {
    await request(app).get('/api/v2/data-import/entities').expect(401);
    await request(app).get('/api/v2/data-import/entities').set('Authorization', `Bearer ${token('agent')}`).expect(403);
    await request(app).get('/api/v2/data-import/entities').set('x-service-key', 's'.repeat(40)).set('x-tenant-id', TENANT).expect(403);
  });

  it('describes every entity with fields, aliases and options', async () => {
    const res = await request(app).get('/api/v2/data-import/entities').set('Authorization', `Bearer ${token()}`).expect(200);
    expect(res.body.data.map((e) => e.id)).toEqual(['tickets', 'ticket_comments', 'users', 'cmdb', 'kb_articles', 'agent_assignments']);
    const tickets = res.body.data.find((e) => e.id === 'tickets');
    expect(tickets.fields.find((f) => f.key === 'title').required).toBe(true);
    expect(tickets.fields.find((f) => f.key === 'priority').values).toContain('critical');
  });

  it('rejects unknown entities, empty and oversized chunks', async () => {
    await post('nope', { records: [{}] }).expect(404);
    await post('cmdb', { records: [] }).expect(400);
    await post('cmdb', { records: Array.from({ length: 501 }, () => ({ name: 'x', type: 'y' })) }).expect(400);
  });

  it('dry run executes the statements but rolls the transaction back', async () => {
    const res = await post('cmdb', { dryRun: true, records: [{ name: 'web-1', type: 'Server', status: 'In use', extra: { rack: 'R1' } }] }).expect(200);
    expect(res.body.summary).toMatchObject({ total: 1, created: 1, errors: 0 });
    const qs = pool.client.query.mock.calls.map((c) => c[0].replace(/\s+/g, ' ').trim());
    expect(qs).toContain('ROLLBACK');
    expect(qs).not.toContain('COMMIT');
    const insert = pool.log.find((l) => l.q.startsWith('INSERT INTO configuration_items'));
    expect(insert.params[2]).toBe('server'); // type normalised
    expect(insert.params[4]).toBe('active'); // "In use" converted
    expect(JSON.parse(insert.params[5])).toEqual({ rack: 'R1' }); // unmapped column kept as attribute
  });

  it('importing for real commits, scopes by the token tenant and reports row errors with their row number', async () => {
    const res = await post('cmdb', { dryRun: false, startRow: 11, records: [{ name: 'a', type: 't' }, { name: '', type: 't' }, { name: 'c', type: 't', status: 'weird' }] }).expect(200);
    expect(res.body.results.map((r) => [r.row, r.status])).toEqual([[11, 'created'], [12, 'error'], [13, 'error']]);
    expect(res.body.results[1].errors[0].message).toMatch(/Name is required/);
    expect(res.body.results[2].errors[0].message).toMatch(/Status "weird"/);
    const qs = pool.client.query.mock.calls.map((c) => c[0].replace(/\s+/g, ' ').trim());
    expect(qs).toContain('COMMIT');
    const insert = pool.log.find((l) => l.q.startsWith('INSERT INTO configuration_items'));
    expect(insert.params[0]).toBe(TENANT);
    expect(pool.log.some((l) => l.q.startsWith('INSERT INTO audit_logs'))).toBe(true);
  });

  it('nothing is saved unless dryRun is explicitly false', async () => {
    await post('cmdb', { records: [{ name: 'a', type: 't' }] }).expect(200);
    const qs = pool.client.query.mock.calls.map((c) => c[0].replace(/\s+/g, ' ').trim());
    expect(qs).toContain('ROLLBACK');
  });

  it('updates an existing configuration item instead of duplicating it', async () => {
    pool = fakePool({ existingCi: true });
    app = createApp({ pool, env: { INTEGRATION_ENCRYPTION_KEY: 'c'.repeat(64) }, metrics: false, dataImport: { mailer: {}, deliverSetPassword: deliver } });
    const res = await post('cmdb', { dryRun: false, records: [{ name: 'a', type: 't' }] }).expect(200);
    expect(res.body.summary.updated).toBe(1);
    expect(pool.log.some((l) => l.q.startsWith('INSERT INTO configuration_items'))).toBe(false);
  });

  it('sends set-password invitations only after a real commit', async () => {
    await post('users', { dryRun: true, records: [{ email: 'New.Person@Example.com', name: 'New Person', role: 'Technician' }] }).expect(200);
    expect(deliver).not.toHaveBeenCalled();
    const res = await post('users', { dryRun: false, options: { send_invites: true }, records: [{ email: 'New.Person@Example.com', name: 'New Person', role: 'Technician' }, { email: 'bad', name: 'x' }] }).expect(200);
    expect(res.body.summary).toMatchObject({ created: 1, errors: 1 });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0][0].user.email).toBe('new.person@example.com');
    expect(res.body.results[0].invite).toBe('sent');
    const membership = pool.log.find((l) => l.q.startsWith('INSERT INTO tenant_memberships'));
    expect(membership.params[2]).toBe('agent'); // "Technician" -> agent
  });

  it('refuses to import platform administrators', async () => {
    const res = await post('users', { dryRun: true, records: [{ email: 'root@example.com', name: 'Root', role: 'global_admin' }] }).expect(200);
    expect(res.body.results[0].errors[0].message).toMatch(/Platform administrators/);
  });
});

describe('entity normalisation', () => {
  let entities;
  let util;
  beforeAll(async () => {
    ({ entities } = await import('../../microservices/integration-engine/lib/data-import/entities.js'));
    util = await import('../../microservices/integration-engine/lib/data-import/util.js');
  });
  const ctx = { options: {}, warn: () => {} };

  it('converts the vocabulary of other help desks', () => {
    const t = entities.tickets.prepare({ title: 'x', status: 'Pending', priority: 'P1', tags: 'a; b|c', created_at: '31/12/2024', requester_email: 'Jane <JANE@X.com>' }, ctx);
    expect(t).toMatchObject({ status: 'waiting', priority: 'critical', tags: ['a', 'b', 'c'], requester_email: 'jane@x.com' });
    expect(t.created_at).toBe('2024-12-31T00:00:00.000Z');
    expect(() => entities.tickets.prepare({ title: 'x', priority: 'huge' }, ctx)).toThrow(/Priority/);
  });

  it('parses dates strictly', () => {
    expect(util.date('2024-03-05')).toBe('2024-03-05T00:00:00.000Z');
    expect(util.date('03/05/2024 14:20')).toBe('2024-03-05T14:20:00.000Z');
    expect(() => util.date('13/13/2024')).toThrow();
    expect(() => util.date('yesterday')).toThrow();
    expect(util.date('')).toBeNull();
  });

  it('composes a user name from first and last name and validates agent assignments', () => {
    expect(entities.users.prepare({ email: 'a@b.co', first_name: 'Ann', last_name: 'Lee' }, ctx).name).toBe('Ann Lee');
    expect(() => entities.agent_assignments.prepare({ agent_email: 'a@b.co', assignment_type: 'galaxy', target_id: '1' }, ctx)).toThrow(/Type/);
    expect(() => entities.agent_assignments.prepare({ agent_email: 'a@b.co', assignment_type: 'zone', target_id: '1', valid_from: '2024-02-01', valid_until: '2024-01-01' }, ctx)).toThrow(/before/);
  });

  it('never lets an attribute named __proto__ through', () => {
    const v = entities.cmdb.prepare({ name: 'a', type: 'b', extra: { __proto__x: '1', constructor: 'x', ok: 'y' } }, ctx);
    expect(Object.keys(v.properties)).toEqual(['__proto__x', 'ok']);
  });
});
