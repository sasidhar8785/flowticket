// Helpers shared by the ticket-service feature routers (merge/links, canned responses, CSAT).
// Dependency-free apart from the shared role model, so the routers can be unit-tested with a fake pool.
import roles from '../../../shared/roles.cjs';

// Role model: shared/roles.cjs (viewer = customer, `admin` = tenant_admin alias, unknown roles = viewer).
/** Agents and admins: everybody who works tickets. Customers (viewer) are not staff. */
export const { isStaff, isTenantAdmin: isAdmin, requireStaff } = roles;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The verified tenant of the request (central auth already resolved the global-admin x-tenant-id switch). */
export const tenantOf = (req) => req.tenantId || req.user?.tenantId;
export const userIdOf = (req) => req.user?.userId || req.user?.id;

export const ok = (res, data, { status = 200, message } = {}) =>
  res.status(status).json({ success: true, data, ...(message && { message }), timestamp: new Date().toISOString() });

export const fail = (res, status, error, extra = {}) =>
  res.status(status).json({ success: false, error, ...extra, timestamp: new Date().toISOString() });

/** Wrap an async handler: unexpected errors become a logged 500 (never an unhandled rejection). */
export const handler = (label, fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (error) {
    console.error(`${label}:`, error);
    if (!res.headersSent) fail(res, 500, `${label} failed`);
  }
};

/** Append a row to the ticket audit trail (ticket_activities has no tenant column; the ticket id carries it). */
export async function recordActivity(db, ticketId, userId, action, details = {}) {
  await db.query(
    `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at) VALUES ($1, $2, $3, $4, NOW())`,
    [ticketId, userId || null, action, JSON.stringify(details)]
  );
}

export const cleanText = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
