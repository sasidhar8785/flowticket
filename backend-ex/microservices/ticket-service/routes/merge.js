// Ticket merge + ticket links (related / duplicate / parent-child). Agents and admins only, tenant-scoped,
// every change audited into ticket_activities.
//
//   POST   /tickets/:id/merge            body { targetTicketId }   merge :id (source) into the target
//   GET    /tickets/:id/links            links of a ticket, relative to it
//   POST   /tickets/:id/links            body { targetTicketId, relation }
//   DELETE /tickets/:id/links/:linkId
import express from 'express';
import { createRequire } from 'node:module';
import { requireStaff, tenantOf, userIdOf, ok, fail, handler, recordActivity, UUID_RE } from './common.js';
const { businessMetrics } = createRequire(import.meta.url)('../../../shared/business-metrics.cjs');

/** Relations as seen from the ticket being edited, describing the OTHER ticket. */
export const LINK_RELATIONS = Object.freeze(['related', 'duplicate_of', 'has_duplicate', 'parent', 'child']);

/** Map (this ticket, other ticket, relation) to a stored directional row. */
export function normalizeLink(thisId, otherId, relation) {
  switch (relation) {
    case 'related': return { source: thisId, target: otherId, type: 'related' };
    case 'duplicate_of': return { source: thisId, target: otherId, type: 'duplicate' };       // this is a duplicate of other
    case 'has_duplicate': return { source: otherId, target: thisId, type: 'duplicate' };      // other is a duplicate of this
    case 'parent': return { source: otherId, target: thisId, type: 'parent' };                // other is the parent of this
    case 'child': return { source: thisId, target: otherId, type: 'parent' };                 // other is a child of this
    default: return null;
  }
}

/** Describe a stored row from the point of view of `thisId`. */
export function relationFor(row, thisId) {
  const isSource = row.source_ticket_id === thisId;
  switch (row.link_type) {
    case 'related': return 'related';
    case 'duplicate': return isSource ? 'duplicate_of' : 'has_duplicate';
    case 'parent': return isSource ? 'child' : 'parent';
    case 'merged': return isSource ? 'merged_into' : 'merged_from';
    default: return 'related';
  }
}

const idOf = (value) => (typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 50 ? value.trim() : null);

/**
 * @param {object} deps
 * @param {{query: Function, connect: Function}} deps.pool
 * @param {Function} deps.authenticateToken  express middleware
 * @param {{sendNotification?: Function}} [deps.notificationHelper]
 * @param {Function} [deps.emit]  (tenantId, event, payload) => void
 * @param {Function} [deps.onStatusChanged]  (ticketId, status, tenantId) => Promise  (board sync)
 */
export function createMergeRouter({ pool, authenticateToken, notificationHelper, emit, onStatusChanged }) {
  const router = express.Router();
  const guard = [authenticateToken, requireStaff];

  // ---------------------------------------------------------------- merge
  router.post('/:id/merge', ...guard, handler('Merge ticket', async (req, res) => {
    const sourceId = idOf(req.params.id);
    const targetId = idOf(req.body?.targetTicketId);
    const tenantId = tenantOf(req);
    const actorId = userIdOf(req);
    if (!sourceId || !targetId) return fail(res, 400, 'targetTicketId is required');
    if (sourceId === targetId) return fail(res, 400, 'A ticket cannot be merged into itself');

    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');

      // Lock both rows in a stable order so two concurrent merges cannot deadlock.
      const locked = await client.query(
        `SELECT id, title, status::text AS status, created_by, requester_email
           FROM tickets WHERE id = ANY($1::varchar[]) AND tenant_id = $2 ORDER BY id FOR UPDATE`,
        [[sourceId, targetId], tenantId]
      );
      const source = locked.rows.find((r) => r.id === sourceId);
      const target = locked.rows.find((r) => r.id === targetId);
      if (!source || !target) {
        await client.query('ROLLBACK');
        return fail(res, 404, 'Ticket not found');
      }
      if (source.status === 'deleted' || target.status === 'deleted') {
        await client.query('ROLLBACK');
        return fail(res, 409, 'A deleted ticket cannot be merged');
      }

      const merged = await client.query(
        `SELECT source_ticket_id, target_ticket_id FROM ticket_links
          WHERE tenant_id = $1 AND link_type = 'merged' AND source_ticket_id = ANY($2::varchar[])`,
        [tenantId, [sourceId, targetId]]
      );
      if (merged.rows.some((r) => r.source_ticket_id === sourceId)) {
        await client.query('ROLLBACK');
        return fail(res, 409, `${sourceId} was already merged into ${merged.rows.find((r) => r.source_ticket_id === sourceId).target_ticket_id}`);
      }
      if (merged.rows.some((r) => r.source_ticket_id === targetId)) {
        await client.query('ROLLBACK');
        return fail(res, 409, `${targetId} was itself merged into ${merged.rows.find((r) => r.source_ticket_id === targetId).target_ticket_id}; merge into that ticket instead`);
      }

      const movedComments = await client.query(
        `UPDATE comments SET ticket_id = $1, merged_from_ticket_id = COALESCE(merged_from_ticket_id, $2)
          WHERE ticket_id = $2 AND tenant_id = $3`,
        [targetId, sourceId, tenantId]
      );
      const movedAttachments = await client.query(
        `UPDATE ticket_attachments SET ticket_id = $1 WHERE ticket_id = $2 AND tenant_id = $3`,
        [targetId, sourceId, tenantId]
      );

      // Any earlier link between the two tickets is replaced by the merge link (one link per pair).
      await client.query(
        `DELETE FROM ticket_links WHERE tenant_id = $1
            AND ((source_ticket_id = $2 AND target_ticket_id = $3) OR (source_ticket_id = $3 AND target_ticket_id = $2))`,
        [tenantId, sourceId, targetId]
      );
      await client.query(
        `INSERT INTO ticket_links (tenant_id, source_ticket_id, target_ticket_id, link_type, created_by)
         VALUES ($1, $2, $3, 'merged', $4)`,
        [tenantId, sourceId, targetId, actorId]
      );

      await client.query(`UPDATE tickets SET status = 'closed', updated_at = NOW() WHERE id = $1 AND tenant_id = $2`, [sourceId, tenantId]);

      // Visible system note on the source (its requester sees where the conversation went).
      await client.query(
        `INSERT INTO comments (ticket_id, user_id, tenant_id, content, source, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'system', NOW(), NOW())`,
        [sourceId, actorId, tenantId, `This ticket was merged into ${targetId} (${target.title}). Please follow ${targetId} for further updates.`]
      );

      const details = {
        sourceTicketId: sourceId,
        targetTicketId: targetId,
        commentsMoved: movedComments.rowCount,
        attachmentsMoved: movedAttachments.rowCount,
      };
      await recordActivity(client, sourceId, actorId, 'ticket_merged', { ...details, role: 'source' });
      await recordActivity(client, targetId, actorId, 'ticket_merged', { ...details, role: 'target' });

      await client.query('COMMIT');
      result = { source, target, details };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    // Side effects after the commit; none of them may fail the merge.
    const { source, target, details } = result;
    if (source.status !== 'closed') businessMetrics.recordStatusChange(source.status, 'closed'); // merged source is closed inside the transaction
    const when = new Date().toISOString();
    try { emit?.(tenantId, 'ticket_updated', { ticketId: sourceId, tenantId, changes: { status: 'closed', mergedInto: targetId }, updatedBy: actorId, timestamp: when }); } catch (e) { console.error('merge emit failed:', e.message); }
    try { emit?.(tenantId, 'ticket_updated', { ticketId: targetId, tenantId, changes: { mergedFrom: sourceId }, updatedBy: actorId, timestamp: when }); } catch (e) { console.error('merge emit failed:', e.message); }
    try { await onStatusChanged?.(sourceId, 'closed', tenantId); } catch (e) { console.error('merge board sync failed:', e.message); }
    if (notificationHelper?.sendNotification && source.created_by && source.created_by !== actorId) {
      try {
        await notificationHelper.sendNotification(tenantId, source.created_by, {
          title: `Ticket ${sourceId} was merged into ${targetId}`,
          message: `"${source.title}" duplicates an existing request and was merged into ${targetId}. Follow ${targetId} for further updates.`,
          notificationType: 'ticket_updated',
          priority: 3,
          actionUrl: `/tickets/${targetId}`,
          actionText: 'View ticket',
          sourceEntityType: 'ticket',
          sourceEntityId: targetId,
          channels: ['in_app', 'email'],
        });
      } catch (e) { console.error('merge notification failed:', e.message); }
    }

    ok(res, details, { message: `Merged ${sourceId} into ${targetId}` });
  }));

  // ---------------------------------------------------------------- links
  router.get('/:id/links', ...guard, handler('Load ticket links', async (req, res) => {
    const ticketId = idOf(req.params.id);
    const tenantId = tenantOf(req);
    const own = await pool.query('SELECT 1 FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId]);
    if (own.rows.length === 0) return fail(res, 404, 'Ticket not found');

    const rows = await pool.query(
      `SELECT l.id, l.link_type, l.source_ticket_id, l.target_ticket_id, l.created_at,
              o.id AS other_id, o.title AS other_title, o.status::text AS other_status, o.priority::text AS other_priority
         FROM ticket_links l
         JOIN tickets o ON o.id = CASE WHEN l.source_ticket_id = $1 THEN l.target_ticket_id ELSE l.source_ticket_id END
        WHERE l.tenant_id = $2 AND (l.source_ticket_id = $1 OR l.target_ticket_id = $1)
        ORDER BY l.created_at DESC`,
      [ticketId, tenantId]
    );
    ok(res, rows.rows.map((r) => ({
      id: r.id,
      relation: relationFor(r, ticketId),
      removable: r.link_type !== 'merged',
      createdAt: r.created_at,
      ticket: { id: r.other_id, title: r.other_title, status: r.other_status, priority: r.other_priority },
    })));
  }));

  router.post('/:id/links', ...guard, handler('Add ticket link', async (req, res) => {
    const ticketId = idOf(req.params.id);
    const otherId = idOf(req.body?.targetTicketId);
    const relation = req.body?.relation;
    const tenantId = tenantOf(req);
    const actorId = userIdOf(req);
    if (!otherId) return fail(res, 400, 'targetTicketId is required');
    if (!LINK_RELATIONS.includes(relation)) return fail(res, 400, `relation must be one of: ${LINK_RELATIONS.join(', ')}`);
    if (ticketId === otherId) return fail(res, 400, 'A ticket cannot be linked to itself');

    const found = await pool.query('SELECT id FROM tickets WHERE id = ANY($1::varchar[]) AND tenant_id = $2', [[ticketId, otherId], tenantId]);
    if (found.rows.length !== 2) return fail(res, 404, 'Ticket not found');

    const { source, target, type } = normalizeLink(ticketId, otherId, relation);

    if (type === 'parent') {
      // `source` is the parent. A ticket has at most one parent and the hierarchy must stay acyclic.
      const hasParent = await pool.query(
        `SELECT source_ticket_id FROM ticket_links WHERE tenant_id = $1 AND link_type = 'parent' AND target_ticket_id = $2`,
        [tenantId, target]
      );
      if (hasParent.rows.length > 0) return fail(res, 409, `${target} already has a parent (${hasParent.rows[0].source_ticket_id})`);
      const cycle = await pool.query(
        `WITH RECURSIVE ancestors(id) AS (
            SELECT source_ticket_id FROM ticket_links WHERE tenant_id = $1 AND link_type = 'parent' AND target_ticket_id = $2
            UNION
            SELECT l.source_ticket_id FROM ticket_links l JOIN ancestors a ON l.target_ticket_id = a.id
             WHERE l.tenant_id = $1 AND l.link_type = 'parent'
         ) SELECT 1 FROM ancestors WHERE id = $3`,
        [tenantId, source, target]
      );
      if (cycle.rows.length > 0) return fail(res, 409, 'That link would make a ticket its own ancestor');
    }

    let inserted;
    try {
      inserted = await pool.query(
        `INSERT INTO ticket_links (tenant_id, source_ticket_id, target_ticket_id, link_type, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
        [tenantId, source, target, type, actorId]
      );
    } catch (error) {
      if (error.code === '23505') return fail(res, 409, 'These tickets are already linked');
      throw error;
    }

    const linkId = inserted.rows[0].id;
    await recordActivity(pool, ticketId, actorId, 'link_added', { linkId, relation, otherTicketId: otherId });
    await recordActivity(pool, otherId, actorId, 'link_added', { linkId, otherTicketId: ticketId, relation: relationFor({ link_type: type, source_ticket_id: source }, otherId) });
    ok(res, { id: linkId, relation, ticketId: otherId }, { status: 201, message: 'Link added' });
  }));

  router.delete('/:id/links/:linkId', ...guard, handler('Remove ticket link', async (req, res) => {
    const ticketId = idOf(req.params.id);
    const tenantId = tenantOf(req);
    const actorId = userIdOf(req);
    if (!UUID_RE.test(req.params.linkId)) return fail(res, 404, 'Link not found');

    const found = await pool.query(
      `SELECT id, link_type, source_ticket_id, target_ticket_id FROM ticket_links
        WHERE id = $1 AND tenant_id = $2 AND (source_ticket_id = $3 OR target_ticket_id = $3)`,
      [req.params.linkId, tenantId, ticketId]
    );
    if (found.rows.length === 0) return fail(res, 404, 'Link not found');
    const link = found.rows[0];
    if (link.link_type === 'merged') return fail(res, 400, 'A merge cannot be undone by removing its link');

    await pool.query('DELETE FROM ticket_links WHERE id = $1 AND tenant_id = $2', [link.id, tenantId]);
    const otherId = link.source_ticket_id === ticketId ? link.target_ticket_id : link.source_ticket_id;
    await recordActivity(pool, ticketId, actorId, 'link_removed', { linkId: link.id, relation: relationFor(link, ticketId), otherTicketId: otherId });
    await recordActivity(pool, otherId, actorId, 'link_removed', { linkId: link.id, relation: relationFor(link, otherId), otherTicketId: ticketId });
    ok(res, { id: link.id }, { message: 'Link removed' });
  }));

  return router;
}
