'use strict';
/**
 * Role model shared by every service (CommonJS so both ESM and CJS services can use it).
 *
 * Stored roles (tenant_memberships.role): global_admin, tenant_admin, agent, viewer.
 * "viewer" IS the customer / requester role. Legacy aliases are normalised: admin -> tenant_admin,
 * customer -> viewer. Anything unknown (including a missing role) is treated as viewer: least privilege.
 *
 * Access levels used by the permission matrix (docs/guides/ROLES.md):
 *   any    every authenticated member incl. customers (data scoping still applies)
 *   staff  agent, tenant_admin, global_admin
 *   admin  tenant_admin, global_admin
 *   global global_admin
 */

const ROLE_ALIASES = Object.freeze({ admin: 'tenant_admin', customer: 'viewer' });
const KNOWN_ROLES = Object.freeze(['global_admin', 'tenant_admin', 'agent', 'viewer']);
const RANK = Object.freeze({ viewer: 1, agent: 2, tenant_admin: 3, global_admin: 4 });
const LEVEL_MIN_RANK = Object.freeze({ any: 1, staff: 2, admin: 3, global: 4 });

function normalizeRole(role) {
  const r = String(role == null ? '' : role).trim().toLowerCase();
  const mapped = ROLE_ALIASES[r] || r;
  return KNOWN_ROLES.includes(mapped) ? mapped : 'viewer';
}

const roleOf = (user) => normalizeRole(user && (user.role || user.user_role));

/** True when the user is a customer / requester (viewer): sees only their own tickets and public comments. */
const isCustomer = (user) => roleOf(user) === 'viewer';
const isStaff = (user) => RANK[roleOf(user)] >= RANK.agent;
const isTenantAdmin = (user) => RANK[roleOf(user)] >= RANK.tenant_admin;
const isGlobalAdmin = (user) => roleOf(user) === 'global_admin';

/** True when the user's role satisfies an access level ('any' | 'staff' | 'admin' | 'global'). */
function hasLevel(user, level) {
  const min = LEVEL_MIN_RANK[level];
  if (!min) return false; // unknown level: deny
  return RANK[roleOf(user)] >= min;
}

/** Express middleware: require an access level (after authentication). */
const requireLevel = (level) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ success: false, error: 'Authentication required' });
  if (!hasLevel(req.user, level)) return res.status(403).json({ success: false, error: 'Insufficient permissions' });
  return next();
};
const requireStaff = requireLevel('staff');
const requireAdminLevel = requireLevel('admin');

module.exports = {
  ROLE_ALIASES, KNOWN_ROLES, normalizeRole, roleOf, isCustomer, isStaff, isTenantAdmin, isGlobalAdmin,
  hasLevel, requireLevel, requireStaff, requireAdmin: requireAdminLevel,
};
