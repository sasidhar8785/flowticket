import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const roles = require('../../shared/roles.cjs');

const mockRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
};

describe('role model', () => {
  it('normalises legacy aliases and treats unknown roles as customers', () => {
    expect(roles.normalizeRole('admin')).toBe('tenant_admin');
    expect(roles.normalizeRole('customer')).toBe('viewer');
    expect(roles.normalizeRole('AGENT')).toBe('agent');
    expect(roles.normalizeRole('global_admin')).toBe('global_admin');
    for (const unknown of ['editor', 'root', '', null, undefined, 42]) expect(roles.normalizeRole(unknown)).toBe('viewer');
  });

  it('classifies customers, staff and admins', () => {
    expect(roles.isCustomer({ role: 'viewer' })).toBe(true);
    expect(roles.isCustomer({ role: 'customer' })).toBe(true);
    expect(roles.isCustomer({})).toBe(true);
    expect(roles.isCustomer({ role: 'agent' })).toBe(false);
    expect(roles.isStaff({ role: 'agent' })).toBe(true);
    expect(roles.isStaff({ role: 'viewer' })).toBe(false);
    expect(roles.isTenantAdmin({ role: 'admin' })).toBe(true);
    expect(roles.isTenantAdmin({ role: 'agent' })).toBe(false);
    expect(roles.isGlobalAdmin({ role: 'tenant_admin' })).toBe(false);
    expect(roles.isGlobalAdmin({ role: 'global_admin' })).toBe(true);
  });

  it('maps access levels to roles', () => {
    const table = {
      any: ['viewer', 'agent', 'tenant_admin', 'global_admin'],
      staff: ['agent', 'tenant_admin', 'global_admin'],
      admin: ['tenant_admin', 'global_admin'],
      global: ['global_admin'],
    };
    for (const [level, allowed] of Object.entries(table)) {
      for (const role of ['viewer', 'agent', 'tenant_admin', 'global_admin']) {
        expect(roles.hasLevel({ role }, level), `${role} -> ${level}`).toBe(allowed.includes(role));
      }
    }
    expect(roles.hasLevel({ role: 'global_admin' }, 'nonsense')).toBe(false);
  });

  it('requireLevel answers 401 without a user and 403 for a lower role', () => {
    const run = (mw, user) => {
      const res = mockRes(); let nexted = false;
      mw({ user }, res, () => { nexted = true; });
      return { res, nexted };
    };
    expect(run(roles.requireStaff, undefined).res.statusCode).toBe(401);
    expect(run(roles.requireStaff, { role: 'viewer' }).res.statusCode).toBe(403);
    expect(run(roles.requireStaff, { role: 'agent' }).nexted).toBe(true);
    expect(run(roles.requireAdmin, { role: 'agent' }).res.statusCode).toBe(403);
    expect(run(roles.requireAdmin, { role: 'admin' }).nexted).toBe(true);
  });
});
