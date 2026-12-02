/**
 * Role model of the UI. It mirrors backend-ex/shared/roles.cjs and docs/guides/ROLES.md: the server enforces
 * every rule, the UI only hides what a user cannot do so nothing is offered that is bound to fail.
 *
 * Roles: global_admin, tenant_admin (alias admin), agent, viewer (alias customer = the requester).
 * Anything unknown is treated as a customer (least privilege).
 */
export type Role = 'global_admin' | 'tenant_admin' | 'agent' | 'viewer';
export type AccessLevel = 'any' | 'staff' | 'admin' | 'global';

const ALIASES: Record<string, Role> = { admin: 'tenant_admin', customer: 'viewer' };
const KNOWN: Role[] = ['global_admin', 'tenant_admin', 'agent', 'viewer'];
const RANK: Record<Role, number> = { viewer: 1, agent: 2, tenant_admin: 3, global_admin: 4 };
const LEVEL_RANK: Record<AccessLevel, number> = { any: 1, staff: 2, admin: 3, global: 4 };

type RoleLike = string | null | undefined | { role?: string | null };

export function normalizeRole(role: RoleLike): Role {
  const raw = typeof role === 'object' && role !== null ? role.role : role;
  const r = String(raw ?? '').trim().toLowerCase();
  const mapped = (ALIASES[r] ?? r) as Role;
  return KNOWN.includes(mapped) ? mapped : 'viewer';
}

export const isCustomer = (role: RoleLike): boolean => normalizeRole(role) === 'viewer';
export const isStaff = (role: RoleLike): boolean => RANK[normalizeRole(role)] >= RANK.agent;
export const isTenantAdmin = (role: RoleLike): boolean => RANK[normalizeRole(role)] >= RANK.tenant_admin;
export const isGlobalAdmin = (role: RoleLike): boolean => normalizeRole(role) === 'global_admin';

export const hasLevel = (role: RoleLike, level: AccessLevel): boolean =>
  RANK[normalizeRole(role)] >= LEVEL_RANK[level];

/** Sentence-case label of a role for the UI. */
export function roleLabel(role: RoleLike): string {
  switch (normalizeRole(role)) {
    case 'global_admin': return 'Global admin';
    case 'tenant_admin': return 'Admin';
    case 'agent': return 'Agent';
    default: return 'Customer';
  }
}

/** Things a user can be allowed to do. The level is the minimum role; some also depend on ownership. */
const ABILITY_LEVEL = {
  'ticket.create': 'any',
  'ticket.edit': 'staff',
  'ticket.changeStatus': 'staff',
  'ticket.assign': 'staff',
  'ticket.delete': 'admin',
  'ticket.bulkUpdate': 'staff',
  'ticket.bulkDelete': 'admin',
  'ticket.export': 'staff',
  'ticket.viewInternalFields': 'staff',
  'comment.reply': 'any',
  'comment.internal': 'staff',
  'attachment.add': 'any',
  'config.sla': 'admin',
  'config.customFields': 'admin',
  'board.use': 'staff',
  'board.configure': 'admin',
  'kb.read': 'any',
  'kb.write': 'staff',
  'analytics.view': 'staff',
  'users.manage': 'admin',
} as const satisfies Record<string, AccessLevel>;

export type Ability = keyof typeof ABILITY_LEVEL;

export const can = (role: RoleLike, ability: Ability): boolean => hasLevel(role, ABILITY_LEVEL[ability]);

/** A comment can be edited / deleted by its author and by tenant admins (the server checks the same rule). */
export function canChangeComment(
  user: { id?: string; role?: string | null } | null | undefined,
  comment: { user_id?: string | null; userId?: string | null },
): boolean {
  if (!user) return false;
  if (isTenantAdmin(user)) return true;
  const author = comment.user_id ?? comment.userId;
  return Boolean(author && user.id && String(author) === String(user.id));
}

/** Routes by minimum level, used by the route guard and the navigation. Longest prefix wins. */
export const ROUTE_LEVELS: Array<[string, AccessLevel]> = [
  ['/tickets', 'any'],
  ['/tickets/new', 'any'],
  ['/knowledge-base', 'any'],
  ['/knowledge-base/editor', 'staff'],
  ['/profile', 'any'],
  ['/help', 'any'],
  ['/settings/notifications', 'any'],
  ['/search', 'any'],
  ['/dashboard', 'staff'],
  ['/dashboards', 'staff'],
  ['/dashboard-builder', 'staff'],
  ['/kanban', 'staff'],
  ['/reports', 'staff'],
  ['/analytics-pro', 'staff'],
  ['/calendar', 'staff'],
  ['/cmdb', 'admin'],
  ['/workflows', 'admin'],
  ['/users', 'admin'],
  ['/settings', 'admin'],
  ['/sla', 'admin'],
  ['/agent-assignments', 'admin'],
  ['/ops-center', 'admin'],
  ['/security-center', 'admin'],
  ['/audit-logs', 'admin'],
  ['/admin/notifications', 'admin'],
  ['/admin/performance', 'admin'],
  ['/admin/security-hardening', 'admin'],
  ['/impact-analysis', 'staff'],
  ['/admin/configuration', 'admin'],
  ['/admin', 'global'],
  ['/tenant-management', 'global'],
];

/** Minimum level for a path ('any' for paths that are not listed). `/tickets/:id/edit` is staff only. */
export function levelForPath(pathname: string, search = ''): AccessLevel {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (/^\/tickets\/[^/]+\/edit$/.test(path)) return 'staff';
  // reading a published article goes through the editor page in read-only preview mode
  if (/^\/knowledge-base\/editor\/[^/]+$/.test(path) && new URLSearchParams(search).get('preview') === '1') return 'any';
  let best: AccessLevel = 'any';
  let bestLength = -1;
  for (const [prefix, level] of ROUTE_LEVELS) {
    if ((path === prefix || path.startsWith(`${prefix}/`)) && prefix.length > bestLength) {
      best = level;
      bestLength = prefix.length;
    }
  }
  // `/tickets/new` etc. must not inherit anything stricter than their own entry
  return best;
}

export const canAccessPath = (role: RoleLike, pathname: string, search = ''): boolean =>
  hasLevel(role, levelForPath(pathname, search));

/** Where a signed-in user lands: customers on their tickets, everybody else on the dashboard. */
export const homePathFor = (role: RoleLike): string => (isCustomer(role) ? '/tickets' : '/dashboard');
