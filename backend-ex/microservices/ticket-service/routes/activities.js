/**
 * GET /tickets/:id/activities - paginated ticket history (newest first), filtered by role.
 * Customers (viewer) get only customer-safe events (no internal notes, assignments, workflow details); ownership of
 * the ticket is enforced by the role guard (lib/permissions.js) and re-checked here.
 */
import express from 'express';
import { successResponse, errorResponse } from '../../shared/utils.js';
import { CUSTOMER_ACTIVITY_FILTER, normalizeActivity, referencedAssigneeIds } from '../lib/activity.js';
import { getSchemaFlags, isCustomer, loadTicketOwnership, ownsTicket } from '../lib/permissions.js';

export const MAX_ACTIVITY_PAGE_SIZE = 100;

export function createActivitiesRouter({ pool, authenticateToken }) {
  const router = express.Router();

  router.get('/tickets/:id/activities', authenticateToken, async (req, res) => {
    try {
      const tenantId = req.tenantId || req.user.tenantId;
      const ticketId = req.params.id;
      const customer = isCustomer(req.user);

      const flags = await getSchemaFlags(pool);
      const ticket = await loadTicketOwnership(pool, ticketId, tenantId, flags);
      if (!ticket || (customer && !ownsTicket(req.user, ticket))) {
        return res.status(404).json(errorResponse('Ticket not found'));
      }

      const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), MAX_ACTIVITY_PAGE_SIZE);
      const offset = (page - 1) * limit;

      const result = await pool.query(
        `SELECT a.id, a.ticket_id, a.user_id, a.action, a.details, a.created_at,
                u.name AS actor_name, u.email AS actor_email, w.name AS workflow_name,
                COUNT(*) OVER() AS total_count
           FROM ticket_activities a
           JOIN tickets t ON t.id = a.ticket_id AND t.tenant_id = $2
           LEFT JOIN users u ON u.id = a.user_id
           LEFT JOIN workflows w ON w.tenant_id = t.tenant_id AND w.id::text = a.details ->> 'workflowId'
          WHERE a.ticket_id = $1 ${customer ? `AND ${CUSTOMER_ACTIVITY_FILTER}` : ''}
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT $3 OFFSET $4`,
        [ticketId, tenantId, limit, offset]
      );

      const userNames = new Map();
      const ids = referencedAssigneeIds(result.rows);
      if (ids.length > 0) {
        const names = await pool.query('SELECT id, name FROM users WHERE id = ANY($1::uuid[])', [ids]);
        for (const row of names.rows) userNames.set(row.id, row.name);
      }

      const total = result.rows.length > 0 ? parseInt(result.rows[0].total_count, 10) : 0;
      const totalPages = Math.ceil(total / limit);
      res.json(successResponse({
        activities: result.rows.map((row) => normalizeActivity(row, { customer, userNames })),
        pagination: { page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
      }));
    } catch (error) {
      console.error('Error fetching ticket activities:', error);
      res.status(500).json(errorResponse('Failed to fetch ticket history', error.message));
    }
  });

  return router;
}
