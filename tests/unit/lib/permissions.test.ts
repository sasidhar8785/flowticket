import { describe, it, expect } from 'vitest';
import {
  normalizeRole, isCustomer, isStaff, isTenantAdmin, isGlobalAdmin, hasLevel, can, canChangeComment, canAccessPath,
  levelForPath, homePathFor, roleLabel,
} from '@/lib/permissions';
import { TICKET_STATUSES, TICKET_STATUS_LABELS, ticketStatusLabel, isTicketStatus, OPEN_TICKET_STATUSES } from '@/lib/ticket-meta';

describe('role model', () => {
  it('normalises aliases and treats unknown roles as customers', () => {
    expect(normalizeRole('admin')).toBe('tenant_admin');
    expect(normalizeRole('customer')).toBe('viewer');
    expect(normalizeRole('editor')).toBe('viewer');
    expect(normalizeRole(undefined)).toBe('viewer');
    expect(normalizeRole({ role: 'agent' })).toBe('agent');
    expect(roleLabel('customer')).toBe('Customer');
    expect(roleLabel('tenant_admin')).toBe('Admin');
  });

  it('classifies roles', () => {
    expect(isCustomer('viewer')).toBe(true);
    expect(isCustomer(null)).toBe(true);
    expect(isCustomer('agent')).toBe(false);
    expect(isStaff('agent')).toBe(true);
    expect(isStaff('customer')).toBe(false);
    expect(isTenantAdmin('admin')).toBe(true);
    expect(isTenantAdmin('agent')).toBe(false);
    expect(isGlobalAdmin('global_admin')).toBe(true);
    expect(hasLevel('agent', 'admin')).toBe(false);
    expect(hasLevel('global_admin', 'admin')).toBe(true);
  });
});

describe('abilities (mirror of docs/guides/ROLES.md)', () => {
  const matrix: Record<string, Record<string, boolean>> = {
    'ticket.create': { viewer: true, agent: true, tenant_admin: true },
    'ticket.edit': { viewer: false, agent: true, tenant_admin: true },
    'ticket.changeStatus': { viewer: false, agent: true, tenant_admin: true },
    'ticket.assign': { viewer: false, agent: true, tenant_admin: true },
    'ticket.delete': { viewer: false, agent: false, tenant_admin: true },
    'ticket.bulkUpdate': { viewer: false, agent: true, tenant_admin: true },
    'ticket.bulkDelete': { viewer: false, agent: false, tenant_admin: true },
    'ticket.export': { viewer: false, agent: true, tenant_admin: true },
    'comment.reply': { viewer: true, agent: true, tenant_admin: true },
    'comment.internal': { viewer: false, agent: true, tenant_admin: true },
    'attachment.add': { viewer: true, agent: true, tenant_admin: true },
    'config.sla': { viewer: false, agent: false, tenant_admin: true },
    'config.customFields': { viewer: false, agent: false, tenant_admin: true },
    'board.use': { viewer: false, agent: true, tenant_admin: true },
    'board.configure': { viewer: false, agent: false, tenant_admin: true },
    'kb.read': { viewer: true, agent: true, tenant_admin: true },
    'kb.write': { viewer: false, agent: true, tenant_admin: true },
  };
  for (const [ability, expected] of Object.entries(matrix)) {
    it(ability, () => {
      for (const [role, allowed] of Object.entries(expected)) {
        expect(can(role, ability as never), `${role} ${ability}`).toBe(allowed);
      }
    });
  }

  it('comments can be changed by the author and by admins only', () => {
    expect(canChangeComment({ id: 'u1', role: 'viewer' }, { user_id: 'u1' })).toBe(true);
    expect(canChangeComment({ id: 'u2', role: 'agent' }, { user_id: 'u1' })).toBe(false);
    expect(canChangeComment({ id: 'u2', role: 'admin' }, { user_id: 'u1' })).toBe(true);
    expect(canChangeComment(null, { user_id: 'u1' })).toBe(false);
    expect(canChangeComment({ id: 'u1', role: 'agent' }, {})).toBe(false);
  });
});

describe('route access', () => {
  it('gives customers only tickets, new ticket, knowledge base and profile', () => {
    for (const path of ['/tickets', '/tickets/new', '/tickets/TICK-1', '/knowledge-base', '/profile', '/settings/notifications', '/search']) {
      expect(canAccessPath('viewer', path), path).toBe(true);
    }
    for (const path of ['/dashboard', '/kanban', '/reports', '/users', '/settings', '/sla', '/workflows', '/cmdb', '/tickets/TICK-1/edit', '/knowledge-base/editor', '/knowledge-base/editor/5', '/audit-logs', '/admin']) {
      expect(canAccessPath('customer', path), path).toBe(false);
    }
  });

  it('lets customers read an article through the read-only preview', () => {
    expect(canAccessPath('viewer', '/knowledge-base/editor/5', '?preview=1')).toBe(true);
    expect(canAccessPath('viewer', '/knowledge-base/editor/5', '?preview=0')).toBe(false);
    expect(canAccessPath('viewer', '/knowledge-base/editor', '?preview=1')).toBe(false);
  });

  it('keeps agents out of configuration', () => {
    for (const path of ['/dashboard', '/kanban', '/tickets/TICK-1/edit', '/knowledge-base/editor', '/reports']) expect(canAccessPath('agent', path), path).toBe(true);
    for (const path of ['/users', '/settings', '/settings/custom-fields', '/sla', '/workflows', '/audit-logs', '/admin', '/tenant-management']) expect(canAccessPath('agent', path), path).toBe(false);
  });

  it('admins reach configuration; only global admins reach platform pages', () => {
    for (const path of ['/users', '/settings', '/sla', '/workflows', '/audit-logs', '/admin/notifications']) expect(canAccessPath('admin', path), path).toBe(true);
    expect(canAccessPath('tenant_admin', '/admin')).toBe(false);
    expect(canAccessPath('global_admin', '/admin')).toBe(true);
    expect(canAccessPath('global_admin', '/tenant-management')).toBe(true);
  });

  it('uses the longest matching prefix and tolerates trailing slashes', () => {
    expect(levelForPath('/tickets/')).toBe('any');
    expect(levelForPath('/admin/notifications')).toBe('admin');
    expect(levelForPath('/admin')).toBe('global');
    expect(levelForPath('/dashboards/abc')).toBe('staff');
    expect(levelForPath('/something-unknown')).toBe('any');
  });

  it('sends people home by role', () => {
    expect(homePathFor('viewer')).toBe('/tickets');
    expect(homePathFor('agent')).toBe('/dashboard');
    expect(canAccessPath('viewer', homePathFor('viewer'))).toBe(true);
    expect(canAccessPath('agent', homePathFor('agent'))).toBe(true);
  });
});

describe('ticket statuses', () => {
  it('cover every status the server accepts, with clear labels', () => {
    expect([...TICKET_STATUSES]).toEqual(['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled']);
    expect(TICKET_STATUS_LABELS.in_progress).toBe('In progress');
    expect(TICKET_STATUS_LABELS.waiting).toBe('Waiting for customer');
    expect(ticketStatusLabel('waiting')).toBe('Waiting for customer');
    expect(ticketStatusLabel('on_hold')).toBe('On hold');
    expect(ticketStatusLabel(undefined)).toBe('Unknown');
    expect(isTicketStatus('waiting')).toBe(true);
    expect(isTicketStatus('on_hold')).toBe(false);
    expect(OPEN_TICKET_STATUSES).toEqual(['open', 'in_progress', 'waiting']);
  });
});
