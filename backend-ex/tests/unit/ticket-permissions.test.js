import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import {
  RULES, matchRule, createRoleGuard, ticketOwnerCondition, ownsTicket, redactTicketForCustomer, resetSchemaFlagsForTests,
} from '../../microservices/ticket-service/lib/permissions.js';

const TENANT = '10000000-0000-0000-0000-000000000001';
const ME = 'user-me';
const OTHER = 'user-other';

// ---- tiny app: the guard in front of a catch-all that answers 200 -------------------------------------------------
function buildApp({ tickets = {} } = {}) {
  const pool = {
    query: vi.fn(async (sql, params) => {
      if (/information_schema/.test(sql)) return { rows: [{ table_name: 'tickets', column_name: 'requester_email' }] };
      if (/FROM tickets WHERE id = \$1 AND tenant_id = \$2/.test(sql)) {
        const t = tickets[params[0]];
        return { rows: t && t.tenant_id === params[1] ? [t] : [] };
      }
      throw new Error(`unexpected SQL ${sql}`);
    }),
  };
  const authenticate = (req, res, next) => {
    const raw = req.header('x-test-user');
    if (!raw) return res.status(401).json({ success: false, error: 'no token' });
    const user = JSON.parse(raw);
    req.user = { id: user.userId, tenantId: TENANT, ...user };
    req.tenantId = TENANT;
    return next();
  };
  const app = express();
  app.use(createRoleGuard({ authenticate, pool }));
  app.all('*', (req, res) => res.json({ reached: true }));
  return { app, pool };
}
const as = (role, extra = {}) => JSON.stringify({ userId: ME, role, email: 'me@example.test', ...extra });

describe('route matrix (RULES)', () => {
  const level = (method, p) => matchRule(method, p)?.level ?? null;

  it('matches the documented levels', () => {
    const expected = [
      ['GET', '/tickets', 'any'], ['POST', '/tickets', 'any'],
      ['GET', '/tickets/TICK-1', 'any'], ['PUT', '/tickets/TICK-1', 'staff'], ['DELETE', '/tickets/TICK-1', 'admin'],
      ['PUT', '/tickets/bulk/update', 'staff'], ['DELETE', '/tickets/bulk/delete', 'admin'],
      ['POST', '/tickets/bulk/comment', 'staff'], ['POST', '/tickets/bulk/export', 'staff'],
      ['GET', '/tickets/TICK-1/comments', 'any'], ['POST', '/tickets/TICK-1/comments', 'any'],
      ['PUT', '/tickets/TICK-1/comments/4', 'any'], ['DELETE', '/tickets/TICK-1/comments/4', 'any'],
      ['GET', '/tickets/TICK-1/activities', 'any'],
      ['GET', '/tickets/TICK-1/custom-fields', 'any'], ['POST', '/tickets/TICK-1/custom-fields', 'staff'],
      ['POST', '/tickets/suggest-agents', 'staff'],
      ['GET', '/custom-fields/definitions', 'any'], ['POST', '/custom-fields/definitions', 'admin'],
      ['PUT', '/custom-fields/definitions/abc', 'admin'], ['DELETE', '/custom-fields/definitions/abc', 'admin'],
      ['GET', '/custom-fields/data-sources', 'admin'], ['POST', '/custom-fields/data-sources/x/test', 'admin'],
      ['GET', '/sla/policies', 'staff'], ['POST', '/sla/policies', 'admin'], ['PUT', '/sla/policies/1', 'admin'],
      ['DELETE', '/sla/policies/1', 'admin'], ['GET', '/sla/dashboard', 'staff'], ['PUT', '/sla/breaches/1/acknowledge', 'staff'],
      ['GET', '/api/tickets/TICK-1/configuration-items', 'staff'], ['DELETE', '/api/tickets/TICK-1/configuration-items/9', 'staff'],
    ];
    for (const [method, p, want] of expected) expect(level(method, p), `${method} ${p}`).toBe(want);
  });

  it('unknown routes under configuration prefixes default to the strict level', () => {
    expect(level('POST', '/sla/something-new')).toBe('admin');
    expect(level('PATCH', '/custom-fields/something-new')).toBe('admin');
    expect(level('GET', '/api/tickets/TICK-1/whatever')).toBe('staff');
  });

  it('is not fooled by case, trailing slashes or query strings', () => {
    expect(level('DELETE', '/Tickets/TICK-1/')).toBe('admin');
    expect(level('POST', '/TICKETS/bulk/DELETE')).toBe(null); // wrong verb for that path is a different rule
    expect(level('DELETE', '/tickets/bulk/delete?x=1')).toBe('admin');
    expect(level('HEAD', '/tickets')).toBe('any');
  });

  it('leaves unrelated routes alone (other modules guard themselves)', () => {
    expect(matchRule('GET', '/health')).toBeNull();
    expect(matchRule('POST', '/inbound/email/abc')).toBeNull();
  });

  it('every ticket / SLA / custom-field route declared in server.js has a rule', () => {
    const source = fs.readFileSync(fileURLToPath(new URL('../../microservices/ticket-service/server.js', import.meta.url)), 'utf8');
    const declared = [...source.matchAll(/^app\.(get|post|put|patch|delete)\('([^']+)'/gm)].map((m) => [m[1].toUpperCase(), m[2]]);
    const guardedPrefixes = ['/tickets', '/sla', '/custom-fields', '/api/tickets', '/api/configuration-items', '/tenants/categories'];
    const missing = declared
      .filter(([, p]) => guardedPrefixes.some((prefix) => p === prefix || p.startsWith(`${prefix}/`)))
      .filter(([method, p]) => !matchRule(method, p.replace(/:[A-Za-z]+/g, 'x')))
      .map(([method, p]) => `${method} ${p}`);
    expect(missing, 'add these routes to RULES in ticket-service/lib/permissions.js').toEqual([]);
  });

  it('every rule uses a known level', () => {
    for (const [, , lvl] of RULES) expect(['any', 'staff', 'admin', 'global']).toContain(lvl);
  });
});

describe('role guard', () => {
  beforeEach(() => resetSchemaFlagsForTests());
  const tickets = {
    'TICK-MINE': { id: 'TICK-MINE', tenant_id: TENANT, created_by: ME },
    'TICK-THEIRS': { id: 'TICK-THEIRS', tenant_id: TENANT, created_by: OTHER },
    'TICK-EMAIL': { id: 'TICK-EMAIL', tenant_id: TENANT, created_by: OTHER, requester_email: 'ME@example.test' },
    'TICK-FOREIGN': { id: 'TICK-FOREIGN', tenant_id: 'other-tenant', created_by: ME },
  };

  it('answers 401 for known routes without a token and ignores unknown routes', async () => {
    const { app } = buildApp({ tickets });
    expect((await request(app).get('/tickets')).status).toBe(401);
    expect((await request(app).get('/not-a-guarded-route')).status).toBe(200);
  });

  it.each([
    ['viewer', 'PUT', '/tickets/TICK-MINE', 403],
    ['viewer', 'DELETE', '/tickets/TICK-MINE', 403],
    ['viewer', 'PUT', '/tickets/bulk/update', 403],
    ['viewer', 'DELETE', '/tickets/bulk/delete', 403],
    ['viewer', 'POST', '/tickets/bulk/comment', 403],
    ['viewer', 'POST', '/tickets/bulk/export', 403],
    ['viewer', 'POST', '/sla/policies', 403],
    ['viewer', 'GET', '/sla/policies', 403],
    ['viewer', 'POST', '/custom-fields/definitions', 403],
    ['viewer', 'GET', '/custom-fields/data-sources', 403],
    ['viewer', 'POST', '/tickets/suggest-agents', 403],
    ['viewer', 'POST', '/tickets/TICK-MINE/custom-fields', 403],
    ['customer', 'DELETE', '/tickets/TICK-MINE', 403],
    ['agent', 'DELETE', '/tickets/TICK-MINE', 403],
    ['agent', 'DELETE', '/tickets/bulk/delete', 403],
    ['agent', 'POST', '/sla/policies', 403],
    ['agent', 'PUT', '/sla/policies/1', 403],
    ['agent', 'DELETE', '/sla/policies/1', 403],
    ['agent', 'POST', '/custom-fields/definitions', 403],
    ['agent', 'DELETE', '/custom-fields/definitions/1', 403],
    ['agent', 'GET', '/custom-fields/data-sources', 403],
    ['agent', 'PUT', '/tickets/TICK-MINE', 200],
    ['agent', 'PUT', '/tickets/bulk/update', 200],
    ['agent', 'GET', '/sla/policies', 200],
    ['agent', 'GET', '/tickets/TICK-THEIRS', 200],
    ['admin', 'DELETE', '/tickets/TICK-THEIRS', 200],
    ['tenant_admin', 'DELETE', '/tickets/bulk/delete', 200],
    ['tenant_admin', 'POST', '/sla/policies', 200],
    ['global_admin', 'POST', '/custom-fields/definitions', 200],
    ['viewer', 'GET', '/custom-fields/definitions', 200],
    ['viewer', 'POST', '/tickets', 200],
  ])('%s %s %s -> %i', async (role, method, url, status) => {
    const { app } = buildApp({ tickets });
    const res = await request(app)[method.toLowerCase()](url).set('x-test-user', as(role));
    expect(res.status).toBe(status);
  });

  it.each([
    ['GET', '/tickets/TICK-MINE', 200],
    ['GET', '/tickets/TICK-MINE/comments', 200],
    ['POST', '/tickets/TICK-MINE/comments', 200],
    ['GET', '/tickets/TICK-MINE/activities', 200],
    ['GET', '/tickets/TICK-MINE/custom-fields', 200],
    ['GET', '/tickets/TICK-EMAIL', 200], // requested by e-mail
    ['GET', '/tickets/TICK-THEIRS', 404],
    ['GET', '/tickets/TICK-THEIRS/comments', 404],
    ['POST', '/tickets/TICK-THEIRS/comments', 404],
    ['PUT', '/tickets/TICK-THEIRS/comments/1', 404],
    ['DELETE', '/tickets/TICK-THEIRS/comments/1', 404],
    ['GET', '/tickets/TICK-THEIRS/activities', 404],
    ['GET', '/tickets/TICK-THEIRS/custom-fields', 404],
    ['GET', '/tickets/TICK-FOREIGN', 404], // other tenant
    ['GET', '/tickets/DOES-NOT-EXIST', 404],
  ])('customer %s %s -> %i (ownership)', async (method, url, status) => {
    const { app } = buildApp({ tickets });
    const res = await request(app)[method.toLowerCase()](url).set('x-test-user', as('viewer'));
    expect(res.status).toBe(status);
  });

  it('staff are not subject to the ownership check', async () => {
    const { app, pool } = buildApp({ tickets });
    const res = await request(app).get('/tickets/TICK-THEIRS/comments').set('x-test-user', as('agent'));
    expect(res.status).toBe(200);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('fails closed when the ownership lookup throws', async () => {
    const { app, pool } = buildApp({ tickets });
    pool.query.mockRejectedValue(new Error('db down'));
    const res = await request(app).get('/tickets/TICK-MINE').set('x-test-user', as('viewer'));
    expect(res.status).toBe(500);
    expect(res.body.reached).toBeUndefined();
  });
});

describe('customer data scope helpers', () => {
  it('builds the SQL condition with and without requester_email', () => {
    const user = { userId: ME, email: ' Me@Example.TEST ' };
    expect(ticketOwnerCondition(user, { alias: 't', startIndex: 3 })).toEqual({ sql: '(t.created_by = $3)', params: [ME] });
    expect(ticketOwnerCondition(user, { alias: 'x', startIndex: 2, requesterEmail: true })).toEqual({
      sql: '(x.created_by = $2 OR lower(x.requester_email) = $3)',
      params: [ME, 'me@example.test'],
    });
  });

  it('ownsTicket matches created_by or the requester e-mail only', () => {
    const user = { userId: ME, email: 'me@example.test' };
    expect(ownsTicket(user, { created_by: ME })).toBe(true);
    expect(ownsTicket(user, { created_by: OTHER, requester_email: 'ME@example.test' })).toBe(true);
    expect(ownsTicket(user, { created_by: OTHER, requester_email: 'someone@else.test' })).toBe(false);
    expect(ownsTicket({ userId: ME }, { created_by: OTHER, requester_email: 'me@example.test' })).toBe(false);
    expect(ownsTicket(user, null)).toBe(false);
  });

  it('redacts internal fields for customers without mutating the row', () => {
    const row = { id: 'T', title: 'x', sentiment_score: 0.2, workflow_state: {}, assignee_email: 'a@b.c', sla_breached: true, assignee_name: 'Ann' };
    const out = redactTicketForCustomer(row);
    expect(out).toEqual({ id: 'T', title: 'x', assignee_name: 'Ann' });
    expect(row.sentiment_score).toBe(0.2);
  });
});
