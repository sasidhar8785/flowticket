import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerInterestRoutes, parseInterest } from '../../microservices/tenant-service/interest-routes.js';

const good = { name: 'Ada Lovelace', email: 'Ada@Example.com', consent: true };

function makeApp({ role = 'global_admin', rows = [], rowCount = 1, queryImpl } = {}) {
  const pool = { query: vi.fn(queryImpl || (async (sql) => (/^\s*DELETE/i.test(sql) ? { rowCount, rows: [] } : { rows, rowCount: rows.length }))) };
  const app = express();
  app.use(express.json());
  registerInterestRoutes(app, {
    pool,
    authenticateToken: (req, _res, next) => { req.user = { role }; next(); },
    isGlobalAdmin: (user) => user?.role === 'global_admin',
  });
  return { app, pool };
}

describe('parseInterest', () => {
  it('requires a name, a valid e-mail and consent', () => {
    expect(parseInterest({ ...good, name: ' ' }).error).toMatch(/name/i);
    expect(parseInterest({ ...good, email: 'nope' }).error).toMatch(/e-mail/i);
    expect(parseInterest({ ...good, consent: false }).error).toMatch(/contact/i);
    expect(parseInterest(null).error).toBeTruthy();
  });

  it('lowercases the e-mail, trims, caps lengths and drops values outside the allowed choices', () => {
    const { value } = parseInterest({ ...good, company: ' Acme ', teamSize: 'huge', deployment: 'self-host', message: 'x'.repeat(5000) });
    expect(value.email).toBe('ada@example.com');
    expect(value.company).toBe('Acme');
    expect(value.teamSize).toBeNull();
    expect(value.deployment).toBe('self-host');
    expect(value.message).toHaveLength(2000);
  });
});

describe('POST /interest', () => {
  it('saves a valid sign-up with parameters (no string building) and answers 201', async () => {
    const { app, pool } = makeApp();
    const res = await request(app).post('/interest').send({ ...good, company: 'Analytical Engines' });
    expect(res.status).toBe(201);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toMatch(/ON CONFLICT \(LOWER\(email\)\)/);
    expect(params[0]).toBe('ada@example.com');
    expect(params[2]).toBe('Analytical Engines');
  });

  it('rejects bad input with 400 and never touches the database', async () => {
    const { app, pool } = makeApp();
    const res = await request(app).post('/interest').send({ name: 'Ada', email: 'bad', consent: true });
    expect(res.status).toBe(400);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('silently ignores bots that fill the hidden field', async () => {
    const { app, pool } = makeApp();
    const res = await request(app).post('/interest').send({ ...good, website: 'http://spam.example' });
    expect(res.status).toBe(201);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('answers 500 with a friendly message when the database fails', async () => {
    const { app } = makeApp({ queryImpl: async () => { throw new Error('boom'); } });
    const res = await request(app).post('/interest').send(good);
    expect(res.status).toBe(500);
    expect(res.body.error).not.toMatch(/boom/);
  });
});

describe('platform admin list and delete', () => {
  const rows = [
    { id: '1', email: 'a@x.com', name: 'A', deployment: 'self-host', teamSize: '2-10', createdAt: new Date().toISOString() },
    { id: '2', email: 'b@x.com', name: 'B', deployment: null, teamSize: null, createdAt: '2020-01-01T00:00:00Z' },
  ];

  it('lists sign-ups with counts for a platform administrator', async () => {
    const { app } = makeApp({ rows });
    const res = await request(app).get('/tenant/admin/interest');
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(2);
    expect(res.body.data.lastSevenDays).toBe(1);
    expect(res.body.data.byDeployment).toEqual({ 'self-host': 1, 'not-said': 1 });
  });

  it('refuses everyone below platform administrator', async () => {
    const { app, pool } = makeApp({ role: 'tenant_admin', rows });
    expect((await request(app).get('/tenant/admin/interest')).status).toBe(403);
    expect((await request(app).delete('/tenant/admin/interest/6f1e3c3e-8a43-4f8c-9e57-2b1a7a8d7c11')).status).toBe(403);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('deletes one person, validating the id and answering 404 when unknown', async () => {
    const id = '6f1e3c3e-8a43-4f8c-9e57-2b1a7a8d7c11';
    expect((await request(makeApp().app).delete(`/tenant/admin/interest/${id}`)).status).toBe(200);
    expect((await request(makeApp({ rowCount: 0 }).app).delete(`/tenant/admin/interest/${id}`)).status).toBe(404);
    expect((await request(makeApp().app).delete('/tenant/admin/interest/not-a-uuid')).status).toBe(400);
  });
});
