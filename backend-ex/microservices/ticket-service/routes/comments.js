/**
 * Ticket comments: list, add (public reply or internal note), edit and delete.
 *
 *  - Internal notes (comments.is_internal) are staff-only: customers (viewer) never receive them, cannot create
 *    them and cannot edit/delete them. Ticket ownership for customers is enforced by the role guard and re-checked.
 *  - Only the author or a tenant admin can edit/delete a comment. Editing changes the text only (edited_at is set).
 *  - A comment that still has attachments cannot be deleted (remove the attachments first): otherwise the files of
 *    an internal note would silently turn into public ticket attachments.
 *  - After a comment is created notifyTicketCommented({ ticket, comment, actor }) is called when it exists.
 */
import express from 'express';
import * as notificationModule from '../../shared/notificationHelper.js';
import { successResponse, errorResponse } from '../../shared/utils.js';
import { excerpt, recordActivity } from '../lib/activity.js';
import { getSchemaFlags, isCustomer, isStaff, isTenantAdmin, loadTicketOwnership, ownsTicket } from '../lib/permissions.js';

export const MAX_COMMENT_LENGTH = 20000;

/** Reads the internal flag from any of the spellings clients use. */
export function readInternalFlag(body) {
  const raw = body?.is_internal ?? body?.isInternal ?? body?.internal;
  return raw === true || raw === 'true' || raw === 1;
}

/** Finds notifyTicketCommented whether it is a named export, a helper method or a default-export method. */
export function resolveCommentNotifier(mod = notificationModule) {
  const candidates = [mod?.notifyTicketCommented, mod?.notificationHelper?.notifyTicketCommented, mod?.default?.notifyTicketCommented];
  const owner = [mod, mod?.notificationHelper, mod?.default];
  for (let i = 0; i < candidates.length; i += 1) {
    if (typeof candidates[i] === 'function') return (arg) => candidates[i].call(owner[i], arg);
  }
  return null;
}

export function createCommentsRouter({ pool, authenticateToken, emitComment = () => {}, notifier = resolveCommentNotifier }) {
  const router = express.Router();

  const authorExpr = (flags) => (flags.commentAuthorName ? "COALESCE(NULLIF(c.author_name, ''), u.name)" : 'u.name');
  const emailExpr = (flags) => (flags.commentAuthorEmail ? "COALESCE(NULLIF(c.author_email, ''), u.email)" : 'u.email');

  async function loadComments(ticketId, tenantId, { customer, flags, commentId = null }) {
    const params = [ticketId, tenantId];
    let extra = '';
    if (customer) extra += ' AND c.is_internal = false';
    if (commentId !== null) { params.push(commentId); extra += ` AND c.id = $${params.length}`; }
    const rows = (await pool.query(
      `SELECT c.id, c.ticket_id, c.user_id, c.content, c.is_internal, c.created_at, c.updated_at, c.edited_at,
              ${authorExpr(flags)} AS author, ${emailExpr(flags)} AS author_email, ${flags.commentSource ? 'c.source' : 'NULL::text'} AS source,
              tm.role::text AS author_role
         FROM comments c
         LEFT JOIN users u ON u.id = c.user_id
         LEFT JOIN tenant_memberships tm ON tm.user_id = c.user_id AND tm.tenant_id = c.tenant_id
        WHERE c.ticket_id = $1 AND c.tenant_id = $2${extra}
        ORDER BY c.created_at ASC, c.id ASC`,
      params
    )).rows;
    if (rows.length === 0) return rows;

    const files = (await pool.query(
      `SELECT id, comment_id, original_name, mime_type, file_size
         FROM ticket_attachments
        WHERE ticket_id = $1 AND tenant_id = $2 AND comment_id = ANY($3::int[])
        ORDER BY uploaded_at ASC`,
      [ticketId, tenantId, rows.map((r) => r.id)]
    )).rows;
    const byComment = new Map();
    for (const f of files) {
      if (!byComment.has(f.comment_id)) byComment.set(f.comment_id, []);
      byComment.get(f.comment_id).push({ id: f.id, name: f.original_name, mimeType: f.mime_type, size: Number(f.file_size) });
    }
    return rows.map((r) => ({
      ...r,
      author_role: customer ? undefined : r.author_role,
      attachments: byComment.get(r.id) || [],
    }));
  }

  /** Loads the ticket and applies the customer ownership rule. Sends the 404 itself and returns null. */
  async function loadAccessibleTicket(req, res) {
    const tenantId = req.tenantId || req.user.tenantId;
    const flags = await getSchemaFlags(pool);
    const ticket = await loadTicketOwnership(pool, req.params.id, tenantId, flags);
    if (!ticket || (isCustomer(req.user) && !ownsTicket(req.user, ticket))) {
      res.status(404).json(errorResponse('Ticket not found'));
      return null;
    }
    return { tenantId, flags };
  }

  router.get('/tickets/:id/comments', authenticateToken, async (req, res) => {
    try {
      const ctx = await loadAccessibleTicket(req, res);
      if (!ctx) return;
      const comments = await loadComments(req.params.id, ctx.tenantId, { customer: isCustomer(req.user), flags: ctx.flags });
      res.json(successResponse(comments));
    } catch (error) {
      console.error('Error fetching comments:', error);
      res.status(500).json(errorResponse('Failed to fetch comments', error.message));
    }
  });

  router.post('/tickets/:id/comments', authenticateToken, async (req, res) => {
    try {
      const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
      if (!content) return res.status(400).json(errorResponse('Content is required and must be a non-empty string'));
      if (content.length > MAX_COMMENT_LENGTH) {
        return res.status(400).json(errorResponse(`Comments can be at most ${MAX_COMMENT_LENGTH} characters long`));
      }
      const isInternal = readInternalFlag(req.body);
      if (isInternal && !isStaff(req.user)) {
        return res.status(403).json(errorResponse('Only support staff can add internal notes'));
      }

      const ctx = await loadAccessibleTicket(req, res);
      if (!ctx) return;
      const { tenantId } = ctx;
      const ticketId = req.params.id;
      const userId = req.user.userId || req.user.id;

      const inserted = await pool.query(
        `INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
         RETURNING id, ticket_id, user_id, content, is_internal, created_at, updated_at, edited_at`,
        [ticketId, userId, tenantId, content, isInternal]
      );
      const comment = {
        ...inserted.rows[0],
        author: req.user.name || null,
        author_email: req.user.email || null,
        attachments: [],
      };
      const profile = await pool.query('SELECT name, email FROM users WHERE id = $1', [userId]);
      if (profile.rows[0]) { comment.author = profile.rows[0].name; comment.author_email = profile.rows[0].email; }

      const ticketRow = (await pool.query(
        'SELECT id, title, status, priority, assigned_to, created_by, tenant_id FROM tickets WHERE id = $1 AND tenant_id = $2',
        [ticketId, tenantId]
      )).rows[0];

      // Internal notes keep an excerpt too: the timeline filters on is_internal for customers.
      await recordActivity(pool, {
        ticketId, userId, action: 'comment_added',
        details: { commentId: comment.id, is_internal: isInternal, excerpt: excerpt(content) },
      });

      // A comment is activity: it moves the ticket up in "recently updated". The first PUBLIC reply by staff is the
      // SLA "first response" (internal notes do not count).
      await pool.query('UPDATE tickets SET updated_at = NOW() WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId])
        .catch((e) => console.error('Could not touch the ticket:', e.message));
      if (!isInternal && isStaff(req.user)) {
        await pool.query('UPDATE tickets SET first_response_at = COALESCE(first_response_at, NOW()) WHERE id = $1 AND tenant_id = $2',
          [ticketId, tenantId]).catch(() => { /* column may not exist on old databases */ });
      }

      try {
        emitComment({
          tenantId, ticketId, commentId: comment.id, ticketTitle: ticketRow?.title, comment: content, isInternal, userId, userName: comment.author,
        });
      } catch (emitError) {
        console.error('Failed to emit comment event:', emitError);
      }

      const notify = typeof notifier === 'function' ? notifier() : notifier;
      if (typeof notify === 'function') {
        const actor = { id: userId, userId, name: comment.author, email: comment.author_email, role: req.user.role };
        Promise.resolve()
          .then(() => notify({ ticket: ticketRow, comment: { ...comment, author_name: comment.author }, actor }))
          .catch((notifyError) => console.error('notifyTicketCommented failed:', notifyError.message));
      }

      res.status(201).json(successResponse(comment, isInternal ? 'Internal note added' : 'Reply added'));
    } catch (error) {
      console.error('Error adding comment:', error);
      res.status(500).json(errorResponse('Failed to add comment', error.message));
    }
  });

  /** Shared checks of PUT / DELETE: finds the comment and decides whether the caller may change it. */
  async function loadChangeableComment(req, res) {
    const ctx = await loadAccessibleTicket(req, res);
    if (!ctx) return null;
    const commentId = parseInt(req.params.commentId, 10);
    if (!Number.isInteger(commentId) || commentId < 1) {
      res.status(404).json(errorResponse('Comment not found'));
      return null;
    }
    const found = await pool.query(
      'SELECT id, user_id, content, is_internal FROM comments WHERE id = $1 AND ticket_id = $2 AND tenant_id = $3',
      [commentId, req.params.id, ctx.tenantId]
    );
    const comment = found.rows[0];
    // customers cannot even tell that an internal note exists
    if (!comment || (isCustomer(req.user) && comment.is_internal)) {
      res.status(404).json(errorResponse('Comment not found'));
      return null;
    }
    const userId = req.user.userId || req.user.id;
    if (String(comment.user_id) !== String(userId) && !isTenantAdmin(req.user)) {
      res.status(403).json(errorResponse('You can only change your own comments'));
      return null;
    }
    return { ...ctx, comment };
  }

  router.put('/tickets/:id/comments/:commentId', authenticateToken, async (req, res) => {
    try {
      const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
      if (!content) return res.status(400).json(errorResponse('Content is required and must be a non-empty string'));
      if (content.length > MAX_COMMENT_LENGTH) {
        return res.status(400).json(errorResponse(`Comments can be at most ${MAX_COMMENT_LENGTH} characters long`));
      }
      const ctx = await loadChangeableComment(req, res);
      if (!ctx) return;

      await pool.query(
        'UPDATE comments SET content = $1, edited_at = NOW(), updated_at = NOW() WHERE id = $2 AND tenant_id = $3',
        [content, ctx.comment.id, ctx.tenantId]
      );
      await pool.query(
        `UPDATE ticket_activities
            SET details = (details - 'content') || jsonb_build_object('excerpt', $1::text)
          WHERE ticket_id = $2 AND action = 'comment_added' AND details ->> 'commentId' = $3`,
        [excerpt(content), req.params.id, String(ctx.comment.id)]
      ).catch((e) => console.error('Could not refresh the activity excerpt:', e.message));

      const comments = await loadComments(req.params.id, ctx.tenantId, {
        customer: isCustomer(req.user), flags: ctx.flags, commentId: ctx.comment.id,
      });
      res.json(successResponse(comments[0], 'Comment updated'));
    } catch (error) {
      console.error('Error updating comment:', error);
      res.status(500).json(errorResponse('Failed to update comment', error.message));
    }
  });

  router.delete('/tickets/:id/comments/:commentId', authenticateToken, async (req, res) => {
    try {
      const ctx = await loadChangeableComment(req, res);
      if (!ctx) return;

      const files = await pool.query(
        'SELECT COUNT(*)::int AS n FROM ticket_attachments WHERE comment_id = $1 AND tenant_id = $2',
        [ctx.comment.id, ctx.tenantId]
      );
      if (files.rows[0].n > 0) {
        return res.status(409).json(errorResponse('Remove this comment\'s attachments before deleting it'));
      }

      await pool.query('DELETE FROM comments WHERE id = $1 AND tenant_id = $2', [ctx.comment.id, ctx.tenantId]);
      await pool.query(
        "DELETE FROM ticket_activities WHERE ticket_id = $1 AND action = 'comment_added' AND details ->> 'commentId' = $2",
        [req.params.id, String(ctx.comment.id)]
      ).catch((e) => console.error('Could not remove the comment activity:', e.message));
      await recordActivity(pool, {
        ticketId: req.params.id, userId: req.user.userId || req.user.id, action: 'comment_deleted',
        details: { commentId: ctx.comment.id, is_internal: ctx.comment.is_internal },
      });

      res.json(successResponse(null, 'Comment deleted'));
    } catch (error) {
      console.error('Error deleting comment:', error);
      res.status(500).json(errorResponse('Failed to delete comment', error.message));
    }
  });

  return router;
}
