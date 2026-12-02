/**
 * Role enforcement for ticket-service (see docs/guides/ROLES.md for the matrix).
 *
 *  - RULES is the single source of truth: which access level a route needs and whether the ticket in the URL
 *    must belong to the caller when the caller is a customer (role viewer).
 *  - createRoleGuard() is mounted once (`app.use`) before the routes. It authenticates the request for every route
 *    it knows, enforces the level (403) and, for customers, the ticket ownership (404, so existence does not leak).
 *    Routes it does not know pass through untouched, so a route added later must add its entry to RULES.
 *  - ticketOwnerCondition() is the SQL scope used by list endpoints.
 */
import roles from '../../../shared/roles.cjs';

const { isCustomer, hasLevel } = roles;
export const { normalizeRole, isStaff, isTenantAdmin } = roles;
export { isCustomer };

// [method ('*' = any), path pattern, level, name of the ":param" that holds the ticket id (customers must own it)]
export const RULES = [
  ['POST', '/tickets/suggest-agents', 'staff'],

  ['GET', '/tickets', 'any'],
  ['POST', '/tickets', 'any'],
  ['PUT', '/tickets/bulk/update', 'staff'],
  ['DELETE', '/tickets/bulk/delete', 'admin'],
  ['POST', '/tickets/bulk/comment', 'staff'],
  ['POST', '/tickets/bulk/export', 'staff'],

  ['GET', '/tickets/:id', 'any', 'id'],
  ['PUT', '/tickets/:id', 'staff'],
  ['DELETE', '/tickets/:id', 'admin'],

  ['GET', '/tickets/:id/comments', 'any', 'id'],
  ['POST', '/tickets/:id/comments', 'any', 'id'],
  ['PUT', '/tickets/:id/comments/:commentId', 'any', 'id'],
  ['DELETE', '/tickets/:id/comments/:commentId', 'any', 'id'],
  ['GET', '/tickets/:id/activities', 'any', 'id'],

  ['GET', '/tickets/:ticketId/custom-fields', 'any', 'ticketId'],
  ['POST', '/tickets/:ticketId/custom-fields', 'staff'],

  ['GET', '/tenants/categories', 'any'],

  // custom field definitions: everybody reads (the ticket form needs them), only admins change them
  ['GET', '/custom-fields/definitions', 'any'],
  ['*', '/custom-fields/definitions', 'admin'],
  ['*', '/custom-fields/definitions/*', 'admin'],
  // the options of one field (static list or a data source's cached values): ticket forms need them, the route hides staff-only / inactive fields
  ['GET', '/custom-fields/dynamic/:id/data', 'any'],
  // data sources can hold credentials: admins only
  ['*', '/custom-fields/data-sources', 'admin'],
  ['*', '/custom-fields/data-sources/*', 'admin'],
  ['*', '/custom-fields/*', 'admin'],

  // SLA: policy CRUD is configuration (admin); reading metrics / breaches is staff work; customers see no SLA data
  ['GET', '/sla/policies', 'staff'],
  ['GET', '/sla/policies/:id', 'staff'],
  ['POST', '/sla/policies', 'admin'],
  ['PUT', '/sla/policies/:id', 'admin'],
  ['DELETE', '/sla/policies/:id', 'admin'],
  ['GET', '/sla/metrics/ticket/:ticketId', 'staff'],
  ['GET', '/sla/breaches', 'staff'],
  ['PUT', '/sla/breaches/:id/acknowledge', 'staff'],
  ['GET', '/sla/dashboard', 'staff'],
  ['*', '/sla/*', 'admin'],

  // configuration items (CMDB links) are internal data
  ['*', '/api/tickets/*', 'staff'],
  ['*', '/api/configuration-items/*', 'staff'],
];

const splitPath = (p) => String(p || '').split('?')[0].split('/').filter((s) => s.length > 0);

function matchPattern(pattern, segments) {
  const pat = splitPath(pattern);
  const wildcard = pat[pat.length - 1] === '*';
  const fixed = wildcard ? pat.slice(0, -1) : pat;
  if (wildcard ? segments.length <= fixed.length : segments.length !== fixed.length) return null;
  const params = {};
  for (let i = 0; i < fixed.length; i += 1) {
    if (fixed[i].startsWith(':')) {
      try { params[fixed[i].slice(1)] = decodeURIComponent(segments[i]); } catch { return null; }
    } else if (fixed[i].toLowerCase() !== segments[i].toLowerCase()) { // Express routing is case-insensitive
      return null;
    }
  }
  return params;
}

/** First matching rule for a request: { method, pattern, level, ownParam, params } or null. */
export function matchRule(method, path, rules = RULES) {
  const segments = splitPath(path);
  const m = String(method || '').toUpperCase();
  for (const [ruleMethod, pattern, level, ownParam] of rules) {
    if (ruleMethod !== '*' && ruleMethod !== m && !(m === 'HEAD' && ruleMethod === 'GET')) continue;
    const params = matchPattern(pattern, segments);
    if (params) return { method: ruleMethod, pattern, level, ownParam: ownParam || null, params };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Customer data scope
// ---------------------------------------------------------------------------------------------------------------

let schemaFlagsPromise = null;
/** Optional columns written by other modules (inbound e-mail). Resolved once per process. */
export function getSchemaFlags(pool) {
  if (!schemaFlagsPromise) {
    schemaFlagsPromise = pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND ((table_name = 'tickets' AND column_name = 'requester_email')
            OR (table_name = 'comments' AND column_name IN ('author_name', 'author_email', 'source')))`
    ).then((r) => {
      const has = (t, c) => r.rows.some((x) => x.table_name === t && x.column_name === c);
      return {
        requesterEmail: has('tickets', 'requester_email'),
        commentAuthorName: has('comments', 'author_name'),
        commentAuthorEmail: has('comments', 'author_email'),
        commentSource: has('comments', 'source'),
      };
    }).catch((e) => {
      schemaFlagsPromise = null; // retry on the next request
      throw e;
    });
  }
  return schemaFlagsPromise;
}
export const resetSchemaFlagsForTests = () => { schemaFlagsPromise = null; };

/**
 * SQL condition "this ticket was requested by <user>": created_by, or requester_email matching the
 * (verified-token) e-mail of the user. `alias` is the tickets alias, `startIndex` the next $ placeholder.
 * Returns { sql, params }.
 */
export function ticketOwnerCondition(user, { alias = 't', startIndex = 1, requesterEmail = false } = {}) {
  const uid = user?.userId || user?.id;
  const parts = [`${alias}.created_by = $${startIndex}`];
  const params = [uid];
  const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (requesterEmail && email) {
    parts.push(`lower(${alias}.requester_email) = $${startIndex + 1}`);
    params.push(email);
  }
  return { sql: `(${parts.join(' OR ')})`, params };
}

/** In-memory twin of ticketOwnerCondition for an already loaded ticket row. */
export function ownsTicket(user, ticket) {
  if (!user || !ticket) return false;
  const uid = user.userId || user.id;
  if (uid && ticket.created_by && String(ticket.created_by) === String(uid)) return true;
  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  return Boolean(email && ticket.requester_email && String(ticket.requester_email).trim().toLowerCase() === email);
}

/** Fields customers never need to see on a ticket (internal estimates, sentiment, workflow state, SLA internals). */
const CUSTOMER_HIDDEN_TICKET_FIELDS = [
  'sentiment_score', 'workflow_state', 'estimated_hours', 'actual_hours', 'sla_due_date', 'sla_due_at', 'sla_breached',
  'assignee_email', 'external_source', 'external_id',
];
export function redactTicketForCustomer(ticket) {
  if (!ticket || typeof ticket !== 'object') return ticket;
  const out = { ...ticket };
  for (const f of CUSTOMER_HIDDEN_TICKET_FIELDS) delete out[f];
  return out;
}

/** Loads the ownership columns of a ticket inside a tenant (null when it does not exist). */
export async function loadTicketOwnership(pool, ticketId, tenantId, flags) {
  const cols = flags?.requesterEmail ? 'id, created_by, requester_email' : 'id, created_by';
  const r = await pool.query(`SELECT ${cols} FROM tickets WHERE id = $1 AND tenant_id = $2`, [String(ticketId), tenantId]);
  return r.rows[0] || null;
}

/**
 * Express middleware factory. `authenticate` is the service's authenticateToken (sets req.user / req.tenantId).
 */
export function createRoleGuard({ authenticate, pool, rules = RULES }) {
  return (req, res, next) => {
    const rule = matchRule(req.method, req.path, rules);
    if (!rule) return next();

    authenticate(req, res, async (authError) => {
      if (authError) return next(authError);
      try {
        if (!hasLevel(req.user, rule.level)) {
          return res.status(403).json({ success: false, error: 'You do not have permission to do that.' });
        }
        if (rule.ownParam && isCustomer(req.user)) {
          const flags = await getSchemaFlags(pool);
          const tenantId = req.tenantId || req.user.tenantId;
          const ticket = await loadTicketOwnership(pool, rule.params[rule.ownParam], tenantId, flags);
          if (!ticket || !ownsTicket(req.user, ticket)) {
            return res.status(404).json({ success: false, error: 'Ticket not found' });
          }
        }
        return next();
      } catch (error) {
        console.error('Role guard failed (denying the request):', error.message);
        return res.status(500).json({ success: false, error: 'Could not verify permissions' });
      }
    });
  };
}
