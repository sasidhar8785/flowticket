import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const routesOf = (source) => [...source.matchAll(/^app\.(get|post|put|patch|delete)\('([^']+)'(.*)$/gm)].map((m) => ({ method: m[1], path: m[2], line: m[0] }));

describe('board-service role checks (docs/guides/ROLES.md)', () => {
  const routes = routesOf(read('../../microservices/board-service/server.js')).filter((r) => r.path !== '/health');

  it('every route requires staff, and board / column configuration requires an admin', () => {
    expect(routes.length).toBeGreaterThan(15);
    const admin = new Set([
      'post /api/boards', 'put /api/boards/:id', 'delete /api/boards/:id',
      'post /api/boards/:boardId/columns', 'put /api/boards/columns/:columnId', 'delete /api/boards/columns/:columnId',
      'post /api/boards/sync/tickets', 'put /api/boards/:boardId/column-order',
    ]);
    for (const r of routes) {
      const expected = admin.has(`${r.method} ${r.path}`) ? 'requireAdminRole' : 'requireStaff';
      expect(r.line, `${r.method.toUpperCase()} ${r.path}`).toContain(expected);
    }
  });
});

describe('knowledge-base-service role checks', () => {
  const source = read('../../microservices/knowledge-base-service/server.js');
  const routes = routesOf(source);
  const line = (method, p) => routes.find((r) => r.method === method && r.path === p)?.line ?? '';

  it('writing articles needs staff and category management needs an admin', () => {
    expect(line('post', '/api/kb/articles')).toContain('requireStaff');
    expect(line('put', '/api/kb/articles/:id')).toContain('requireStaff');
    expect(line('delete', '/api/kb/articles/:id')).toContain('requireStaff');
    expect(line('post', '/api/kb/categories')).toContain('requireAdmin');
    expect(line('get', '/api/kb/analytics')).toContain('requireStaff');
  });

  it('customers only ever receive published articles', () => {
    expect(source).toContain("if (isCustomer(req.user)) {\n      whereConditions.push(\"a.status = 'published'\");");
    expect(source).toContain("${isCustomer(req.user) ? \" AND a.status = 'published'\" : ''}");
  });
});

describe('workflow add_comment', () => {
  it('stores internal comments as is_internal so customers cannot read them', () => {
    const source = read('../../microservices/workflow-service/workflowActions.js');
    expect(source).toContain('INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal');
    expect(source).toContain("commentType === 'internal'");
  });
});

describe('ticket-service wiring', () => {
  const source = read('../../microservices/ticket-service/server.js');
  it('mounts the role guard before the ticket routes and the comment / activity routers', () => {
    const guard = source.indexOf('createRoleGuard({');
    expect(guard).toBeGreaterThan(0);
    expect(source.indexOf("app.get('/tickets'")).toBeGreaterThan(guard);
    expect(source.indexOf('createCommentsRouter({')).toBeGreaterThan(guard);
    expect(source.indexOf('createActivitiesRouter({')).toBeGreaterThan(guard);
  });

  it('no longer defines the legacy comment routes (they would shadow nothing but could drift)', () => {
    expect(source).not.toMatch(/^app\.(get|post)\('\/tickets\/:id\/comments'/m);
  });

  it('scopes the ticket list for customers and keeps customers out of the tenant socket room', () => {
    expect(source).toContain('ticketOwnerCondition(req.user');
    expect(source).toContain('socket.leave(tenantRoom(socket.tenantId))');
  });
});
