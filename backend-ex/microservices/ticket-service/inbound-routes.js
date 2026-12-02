/**
 * Internal routes used by the integration-engine's inbound channels (e-mail-to-ticket, inbound webhooks, Slack).
 *
 *   POST /internal/inbound/lookup                       sender -> tenant member? ticket -> may this sender comment?
 *   POST /internal/inbound/tickets                      create a ticket, or (with external.{source,id}) create-or-update.
 *                                                       Alert tools add `createIfMissing: false` (a "resolved" message for an alert we never
 *                                                       saw creates nothing) and `onExisting: 'reopen' | 'noop' | 'update'` (re-notifications of
 *                                                       a still-firing alert must not touch a ticket an agent is working on).
 *                                                       `existingComment` is only added when the ticket already exists (e.g. "alert fired again").
 *   POST /internal/inbound/tickets/:id/comments         add a comment, optionally reopening a resolved/waiting ticket
 *
 * Authentication: shared SERVICE_KEY only (X-Service-Key). The tenant is supplied by the caller, which derives it from the
 * channel the message arrived on - never from anything the external sender wrote. These routes are NOT exposed through the
 * gateway (it only proxies /api/*).
 *
 * Kept out of server.js on purpose: the ticket creation side effects (numbering, usage limit, notifications, board sync,
 * realtime event) intentionally mirror POST /tickets, and this file is the only place that knows about the "who really
 * asked" columns (requester_email / requester_name / source / external_*).
 */

import { authenticateService } from '../shared/auth.js';
import { notificationHelper } from '../shared/notificationHelper.js';
import { checkUsageLimit } from '../../shared/feature-gating.js';
import { ticketBoardSync } from '../../shared/ticket-board-sync.js';
import { emitToTenant } from '../../shared/socket-auth.js';
import { setTicketCustomFieldValues } from '../../shared/ticket-custom-fields.js';
import { createRequire } from 'node:module';

const { businessMetrics } = createRequire(import.meta.url)('../../shared/business-metrics.cjs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];
const SOURCES = ['email', 'webhook', 'slack', 'form', 'teams'];
const STAFF_ROLES = ['global_admin', 'tenant_admin', 'agent'];

const asString = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function registerInboundRoutes(app, { pool, io }) {
  const reply = (res, status, body) => res.status(status).json(body);
  const bad = (res, message, status = 400, code) => reply(res, status, { success: false, error: message, ...(code ? { code } : {}) });

  async function tenantExists(tenantId) {
    if (typeof tenantId !== 'string' || !UUID_RE.test(tenantId)) return false;
    const r = await pool.query('SELECT 1 FROM tenants WHERE id = $1 AND is_active IS NOT FALSE', [tenantId]);
    return r.rows.length > 0;
  }

  async function findMember(tenantId, email) {
    if (!email) return null;
    const r = await pool.query(
      `SELECT u.id, u.name, u.email, tm.role
         FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
        WHERE tm.tenant_id = $1 AND lower(u.email) = lower($2) AND u.is_active = true AND tm.is_active IS NOT FALSE
        LIMIT 1`,
      [tenantId, email]
    );
    return r.rows[0] || null;
  }

  /** The preferred user when it is an active member, otherwise the tenant's oldest active admin, otherwise any agent. */
  async function resolveCreator(tenantId, preferredId) {
    if (typeof preferredId === 'string' && UUID_RE.test(preferredId)) {
      const r = await pool.query(
        `SELECT u.id FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
          WHERE tm.tenant_id = $1 AND u.id = $2 AND u.is_active = true AND tm.is_active IS NOT FALSE`,
        [tenantId, preferredId]
      );
      if (r.rows[0]) return r.rows[0].id;
    }
    const r = await pool.query(
      `SELECT u.id FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
        WHERE tm.tenant_id = $1 AND u.is_active = true AND tm.is_active IS NOT FALSE AND tm.role IN ('tenant_admin', 'agent')
        ORDER BY (tm.role = 'tenant_admin') DESC, tm.joined_at ASC LIMIT 1`,
      [tenantId]
    );
    return r.rows[0]?.id || null;
  }

  async function nextTicketId() {
    const r = await pool.query(`SELECT COALESCE(MAX(SUBSTRING(id FROM 6)::int), 0) AS max_number FROM tickets WHERE id ~ '^TICK-[0-9]+$'`);
    return `TICK-${String(parseInt(r.rows[0].max_number, 10) + 1).padStart(3, '0')}`;
  }

  async function loadTicket(ticketId, tenantId) {
    const r = await pool.query(
      `SELECT t.*, creator.name AS created_by_name, creator.email AS created_by_email,
              assignee.name AS assignee_name, assignee.email AS assignee_email
         FROM tickets t
         LEFT JOIN users creator ON creator.id = t.created_by
         LEFT JOIN users assignee ON assignee.id = t.assigned_to
        WHERE t.id = $1 AND t.tenant_id = $2`,
      [ticketId, tenantId]
    );
    return r.rows[0] || null;
  }

  /**
   * Custom field values that arrive with an inbound message go through the same rules as the ticket form. Names that match
   * no field are ignored (documented), staff-only fields are not writable from outside (they do not exist for the sender).
   * `validateOnly` checks before anything is created or changed; a failure carries the reason in plain language.
   */
  async function saveCustomFields(tenantId, ticketId, customFields, { category, validateOnly = false } = {}) {
    if (!customFields || typeof customFields !== 'object' || Array.isArray(customFields) || Object.keys(customFields).length === 0) return { ok: true, changed: [] };
    return setTicketCustomFieldValues(pool, { tenantId, ticketId, values: customFields, category, customer: true, ignoreUnknown: true, validateOnly });
  }
  const refuseCustomFields = (res, result) =>
    reply(res, 422, { success: false, error: `Some custom field values are not valid. ${result.reason}`, code: 'INVALID_CUSTOM_FIELDS', errors: result.errors, fieldErrors: result.fieldErrors });

  const activity = (ticketId, userId, action, details) =>
    pool
      .query('INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at) VALUES ($1, $2, $3, $4, NOW())', [
        ticketId, userId, action, JSON.stringify(details)
      ])
      .catch((e) => console.error(`inbound: activity log failed: ${e.message}`));

  async function insertComment({ tenantId, ticketId, userId, content, authorEmail, authorName, source }) {
    const r = await pool.query(
      `INSERT INTO comments (ticket_id, user_id, tenant_id, content, author_email, author_name, source, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW()) RETURNING id, created_at`,
      [ticketId, userId, tenantId, content, authorEmail || null, authorName || null, source || null]
    );
    return r.rows[0];
  }

  // ---------------------------------------------------------------------------------------------------------------
  app.post('/internal/inbound/lookup', authenticateService, async (req, res) => {
    try {
      const { tenantId, ticketId } = req.body || {};
      const email = asString(req.body?.email, 320).toLowerCase();
      if (!(await tenantExists(tenantId))) return bad(res, 'Unknown tenant', 404);

      const member = await findMember(tenantId, email);
      let ticket = null;
      if (typeof ticketId === 'string' && ticketId) {
        const t = await loadTicket(ticketId.slice(0, 50), tenantId);
        if (t) {
          // Who may add a comment by e-mail? The requester, the creator, the assignee, staff of the tenant, and anyone
          // who already took part in the conversation. A subject line alone ("[#TICK-5]") is not enough.
          let canComment =
            Boolean(email) &&
            (lowerEq(t.requester_email, email) ||
              lowerEq(t.created_by_email, email) ||
              lowerEq(t.assignee_email, email) ||
              (member && STAFF_ROLES.includes(member.role)));
          if (!canComment && email) {
            const prior = await pool.query(
              `SELECT 1 FROM comments WHERE ticket_id = $1 AND tenant_id = $2 AND lower(author_email) = $3
               UNION ALL SELECT 1 FROM inbound_messages WHERE ticket_id = $1 AND tenant_id = $2 AND sender = $3 AND status = 'processed' LIMIT 1`,
              [t.id, tenantId, email]
            );
            canComment = prior.rows.length > 0;
          }
          ticket = { id: t.id, title: t.title, status: t.status, canComment };
        }
      }
      reply(res, 200, {
        success: true,
        data: { member: member ? { userId: member.id, name: member.name, email: member.email, role: member.role } : null, ticket }
      });
    } catch (error) {
      console.error('inbound lookup failed:', error);
      bad(res, 'Lookup failed', 500);
    }
  });

  // ---------------------------------------------------------------------------------------------------------------
  app.post('/internal/inbound/tickets', authenticateService, async (req, res) => {
    try {
      const body = req.body || {};
      const { tenantId } = body;
      if (!(await tenantExists(tenantId))) return bad(res, 'Unknown tenant', 404);

      const source = SOURCES.includes(body.source) ? body.source : 'webhook';
      const title = asString(body.title, 255);
      const description = typeof body.description === 'string' ? body.description.slice(0, 100_000) : '';
      const priority = body.priority === undefined ? undefined : body.priority;
      if (priority !== undefined && !PRIORITIES.includes(priority)) return bad(res, `priority must be one of: ${PRIORITIES.join(', ')}`);
      if (body.status !== undefined && !STATUSES.includes(body.status)) return bad(res, `status must be one of: ${STATUSES.join(', ')}`);
      const category = asString(body.category, 100);
      const tags = Array.isArray(body.tags) ? body.tags.filter((t) => typeof t === 'string').slice(0, 20) : undefined;
      const external = body.external && typeof body.external.id === 'string' && body.external.id
        ? { source: asString(body.external.source, 64), id: asString(body.external.id, 255) }
        : null;
      const requesterEmail = asString(body.requester?.email, 320).toLowerCase() || null;
      const requesterName = asString(body.requester?.name, 255) || null;
      const explicit = body.explicit || {};

      // ---- update path (webhook with a known external id) -------------------------------------------------------
      if (external) {
        const found = await pool.query('SELECT id FROM tickets WHERE tenant_id = $1 AND external_source = $2 AND external_id = $3', [tenantId, external.source, external.id]);
        if (found.rows[0]) return await updateExisting({ res, tenantId, ticketId: found.rows[0].id, body, title, description, priority, category, tags, explicit });
        if (body.createIfMissing === false) return reply(res, 200, { success: true, data: { action: 'ignored', ticket: null } });
      }

      // ---- create path -------------------------------------------------------------------------------------------
      if (!title) return bad(res, 'title is required to create a ticket');

      const usage = await checkUsageLimit(tenantId, 'tickets');
      if (!usage.allowed) return bad(res, 'Monthly ticket limit of the plan reached', 429, 'LIMIT_REACHED');

      const creatorId = await resolveCreator(tenantId, body.createdBy);
      if (!creatorId) return bad(res, 'The tenant has no active admin or agent to own inbound tickets', 409, 'NO_CREATOR');

      const customCheck = await saveCustomFields(tenantId, null, body.custom_fields, { category: category || 'General', validateOnly: true });
      if (!customCheck.ok) return refuseCustomFields(res, customCheck);

      let ticketId = await nextTicketId();
      let inserted;
      for (let attempt = 0; ; attempt++) {
        try {
          inserted = await pool.query(
            `INSERT INTO tickets (id, title, description, category, priority, status, created_by, tenant_id, tags,
                                  source, requester_email, requester_name, external_source, external_id, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, 'open', $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW()) RETURNING id`,
            [ticketId, title, description || title, category || 'General', priority || 'medium', creatorId, tenantId, tags || [],
             source, requesterEmail, requesterName, external?.source || null, external?.id || null]
          );
          break;
        } catch (e) {
          if (e.code === '23505' && String(e.constraint).includes('external_id')) {
            // Lost a race with a concurrent identical request: that one created the ticket.
            const again = await pool.query('SELECT id FROM tickets WHERE tenant_id = $1 AND external_source = $2 AND external_id = $3', [tenantId, external.source, external.id]);
            const existing = await loadTicket(again.rows[0].id, tenantId);
            return reply(res, 200, { success: true, data: { action: 'noop', ticket: existing } });
          }
          if (e.code === '23505' && attempt < 5) {
            ticketId = await nextTicketId();
            continue;
          }
          throw e;
        }
      }

      await saveCustomFields(tenantId, ticketId, body.custom_fields, { category: category || 'General' }).catch((e) => console.error(`inbound: custom fields failed: ${e.message}`));
      if (typeof body.comment === 'string' && body.comment.trim()) {
        await insertComment({ tenantId, ticketId, userId: creatorId, content: body.comment.trim().slice(0, 100_000), authorEmail: requesterEmail, authorName: requesterName, source });
      }
      await activity(ticketId, creatorId, 'created', { source, requester_email: requesterEmail, external_id: external?.id || null });

      const ticket = await loadTicket(ticketId, tenantId);
      try {
        await notificationHelper.notifyTicketCreated(tenantId, ticket, ticket.assigned_to);
      } catch (e) {
        console.error('inbound: creation notification failed:', e.message);
      }
      try {
        emitToTenant(io, tenantId, 'ticket_created', { ticket, tenantId, timestamp: new Date().toISOString() });
      } catch (e) {
        console.error('inbound: ticket_created event failed:', e.message);
      }
      try {
        await ticketBoardSync.onTicketCreated(ticket, tenantId, creatorId);
        await ticketBoardSync.syncTicketToFilteredBoards(ticket, tenantId, creatorId);
      } catch (e) {
        console.error('inbound: board sync failed:', e.message);
      }
      businessMetrics.recordTicketOperation('create', ticket?.priority);
      reply(res, 201, { success: true, data: { action: 'created', ticket } });
    } catch (error) {
      console.error('inbound ticket create failed:', error);
      bad(res, 'Failed to create ticket', 500);
    }
  });

  async function updateExisting({ res, tenantId, ticketId, body, title, description, priority, category, tags, explicit }) {
    const sets = [];
    const params = [];
    const set = (column, value) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (title) set('title', title);
    if (explicit.description && description) set('description', description);
    if (explicit.priority && priority) set('priority', priority);
    if (explicit.category && category) set('category', category);
    if (tags) set('tags', tags);
    const before = await loadTicket(ticketId, tenantId);
    if (body.onExisting === 'noop') return reply(res, 200, { success: true, data: { action: 'noop', ticket: before } });
    if (body.onExisting === 'reopen') {
      // A repeat notification of a still-firing alert changes nothing; only a resolved / closed ticket is reopened.
      if (!['resolved', 'closed'].includes(before.status)) return reply(res, 200, { success: true, data: { action: 'noop', ticket: before } });
      sets.length = 0;
      params.length = 0;
      body = { ...body, status: 'open', custom_fields: undefined };
    }
    const statusChanged = body.status && body.status !== before.status;
    if (statusChanged) {
      set('status', body.status);
      if (['resolved', 'closed'].includes(body.status)) sets.push('resolved_at = COALESCE(resolved_at, NOW())');
      else sets.push('resolved_at = NULL');
    }

    if (body.custom_fields) {
      const customCheck = await saveCustomFields(tenantId, ticketId, body.custom_fields, { category: before.category, validateOnly: true });
      if (!customCheck.ok) return refuseCustomFields(res, customCheck);
    }

    let changed = false;
    if (sets.length) {
      params.push(ticketId, tenantId);
      await pool.query(`UPDATE tickets SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length - 1} AND tenant_id = $${params.length}`, params);
      changed = true;
    }
    if (body.custom_fields) {
      await saveCustomFields(tenantId, ticketId, body.custom_fields, { category: before.category }).catch((e) => console.error(`inbound: custom fields failed: ${e.message}`));
      changed = true;
    }
    const updateComment = typeof body.existingComment === 'string' && body.existingComment.trim() ? body.existingComment : body.comment;
    if (typeof updateComment === 'string' && updateComment.trim()) {
      const authorId = await resolveCreator(tenantId, before.created_by);
      await insertComment({
        tenantId, ticketId, userId: authorId || before.created_by, content: updateComment.trim().slice(0, 100_000),
        authorEmail: body.requester?.email || null, authorName: body.requester?.name || null, source: SOURCES.includes(body.source) ? body.source : 'webhook'
      });
      changed = true;
    }

    const ticket = await loadTicket(ticketId, tenantId);
    if (changed) {
      await activity(ticketId, null, 'updated_via_integration', { source: body.source, fields: sets.map((s) => s.split(' = ')[0]) });
      try {
        if (statusChanged) await ticketBoardSync.onTicketStatusChanged(ticketId, body.status, tenantId);
        await ticketBoardSync.onTicketUpdated(ticket, tenantId);
      } catch (e) {
        console.error('inbound: board sync failed:', e.message);
      }
      try {
        emitToTenant(io, tenantId, 'ticket_updated', { ticketId, ticket, tenantId, changes: { ...(title && { title }), ...(statusChanged && { status: body.status }) }, timestamp: new Date().toISOString() });
      } catch (e) {
        console.error('inbound: ticket_updated event failed:', e.message);
      }
    }
    return reply(res, 200, { success: true, data: { action: changed ? 'updated' : 'noop', ticket } });
  }

  // ---------------------------------------------------------------------------------------------------------------
  app.post('/internal/inbound/tickets/:id/comments', authenticateService, async (req, res) => {
    try {
      const { tenantId } = req.body || {};
      if (!(await tenantExists(tenantId))) return bad(res, 'Unknown tenant', 404);
      const content = typeof req.body.content === 'string' ? req.body.content.trim().slice(0, 100_000) : '';
      if (!content) return bad(res, 'content is required');

      const ticket = await loadTicket(String(req.params.id).slice(0, 50), tenantId);
      if (!ticket) return bad(res, 'Ticket not found', 404);

      const author = req.body.author || {};
      const source = SOURCES.includes(req.body.source) ? req.body.source : 'email';
      let authorUserId = null;
      if (typeof author.userId === 'string' && UUID_RE.test(author.userId)) {
        const member = await resolveCreator(tenantId, author.userId);
        if (member === author.userId) authorUserId = member;
      }
      const isMember = Boolean(authorUserId);
      // External authors are recorded under the ticket's own creator; the "Email from ..." header in the content and the
      // author_email column say who really wrote it.
      if (!authorUserId) authorUserId = ticket.created_by;

      const comment = await insertComment({
        tenantId, ticketId: ticket.id, userId: authorUserId, content,
        authorEmail: asString(author.email, 320).toLowerCase() || null, authorName: asString(author.name, 255) || null, source
      });
      await activity(ticket.id, authorUserId, 'comment_added', { commentId: comment.id, source });

      let status = ticket.status;
      if (req.body.reopen && !isMember && ['resolved', 'waiting'].includes(ticket.status)) {
        await pool.query(`UPDATE tickets SET status = 'open', resolved_at = NULL, updated_at = NOW() WHERE id = $1 AND tenant_id = $2`, [ticket.id, tenantId]);
        await activity(ticket.id, authorUserId, 'status_changed', { from: ticket.status, to: 'open', reason: 'requester replied by email' });
        status = 'open';
        businessMetrics.recordStatusChange(ticket.status, 'open');
        try {
          await ticketBoardSync.onTicketStatusChanged(ticket.id, 'open', tenantId);
          emitToTenant(io, tenantId, 'ticket_updated', { ticketId: ticket.id, ticket: { ...ticket, status }, tenantId, changes: { status }, timestamp: new Date().toISOString() });
        } catch (e) {
          console.error('inbound: reopen side effects failed:', e.message);
        }
      } else if (isMember && !ticket.first_response_at && authorUserId !== ticket.created_by) {
        await pool.query('UPDATE tickets SET first_response_at = NOW(), updated_at = NOW() WHERE id = $1 AND tenant_id = $2 AND first_response_at IS NULL', [ticket.id, tenantId]);
      } else {
        await pool.query('UPDATE tickets SET updated_at = NOW() WHERE id = $1 AND tenant_id = $2', [ticket.id, tenantId]);
      }

      try {
        // Requester / assignee / earlier commenters and watchers hear about it - never the author. For an external author
        // (comment stored under the ticket creator) the e-mail address is what identifies them.
        await notificationHelper.notifyTicketCommented({
          ticket: { ...ticket, tenant_id: ticket.tenant_id || tenantId },
          comment: { id: comment.id, content, is_internal: false, author_name: asString(author.name, 255) || null },
          actor: { userId: authorUserId, email: asString(author.email, 320).toLowerCase() || null, name: asString(author.name, 255) || null }
        });
      } catch (e) {
        console.error('inbound: comment notification failed:', e.message);
      }
      try {
        emitToTenant(io, tenantId, 'comment_added', { ticketId: ticket.id, ticketTitle: ticket.title, comment: content, userId: authorUserId, userName: author.name || null });
      } catch (e) {
        console.error('inbound: comment_added event failed:', e.message);
      }
      reply(res, 201, { success: true, data: { comment: { id: comment.id }, authorUserId, ticket: { id: ticket.id, status } } });
    } catch (error) {
      console.error('inbound comment failed:', error);
      bad(res, 'Failed to add comment', 500);
    }
  });
}

function lowerEq(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}
