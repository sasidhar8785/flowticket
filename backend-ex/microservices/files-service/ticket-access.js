'use strict';
/**
 * Ticket-scoped access rules for attachments (see docs/guides/ROLES.md).
 *
 *  - Staff (agent, tenant_admin, global_admin) can see / add attachments on every ticket of their tenant.
 *  - Customers (viewer) only on tickets they requested (created_by, or requester_email = their e-mail), and never the
 *    attachments of an internal note.
 *  - A ticket a customer may not access looks like a ticket that does not exist (404), so ids do not leak.
 *
 * Every function takes the pg pool/client as first argument so it can be unit-tested with a stub.
 */
const roles = require('../../shared/roles.cjs');

const isCustomer = (user) => roles.isCustomer(user);
const isAdminUser = (user) => roles.isTenantAdmin(user);

function ownsTicket(user, ticket) {
    if (!user || !ticket) return false;
    const uid = user.userId || user.id;
    if (uid && ticket.created_by && String(ticket.created_by) === String(uid)) return true;
    const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    return Boolean(email && ticket.requester_email && String(ticket.requester_email).trim().toLowerCase() === email);
}

/** { status: 'ok', ticket } | { status: 'not_found' }. to_jsonb(t) keeps this working before requester_email exists. */
async function getTicketForUser(db, ticketId, user) {
    const r = await db.query(
        `SELECT t.id, t.created_by, t.assigned_to, to_jsonb(t) ->> 'requester_email' AS requester_email
           FROM tickets t WHERE t.id = $1 AND t.tenant_id = $2`,
        [String(ticketId), user.tenantId]
    );
    const ticket = r.rows[0];
    if (!ticket) return { status: 'not_found' };
    if (isCustomer(user) && !ownsTicket(user, ticket)) return { status: 'not_found' };
    return { status: 'ok', ticket };
}

/** May this user see this ticket_attachments row (tenant already matched by the caller's query)? */
async function canViewAttachment(db, user, attachment) {
    if (attachment.tenant_id && user.tenantId && String(attachment.tenant_id) !== String(user.tenantId)) return false;
    if (!isCustomer(user)) return true;
    const found = await getTicketForUser(db, attachment.ticket_id, user);
    if (found.status !== 'ok') return false;
    if (attachment.comment_id) {
        const c = await db.query('SELECT is_internal FROM comments WHERE id = $1', [attachment.comment_id]);
        if (c.rows[0] && c.rows[0].is_internal) return false;
    }
    return true;
}

/**
 * Validates the comment an upload is linked to: it must belong to the ticket (+ tenant), be visible to the uploader
 * and written by the uploader (or an admin). Returns the comment row or null.
 */
async function getCommentForAttachment(db, { commentId, ticketId, user }) {
    const id = parseInt(commentId, 10);
    if (!Number.isInteger(id) || id < 1) return null;
    const r = await db.query(
        'SELECT id, user_id, is_internal FROM comments WHERE id = $1 AND ticket_id = $2 AND tenant_id = $3',
        [id, String(ticketId), user.tenantId]
    );
    const comment = r.rows[0];
    if (!comment) return null;
    if (isCustomer(user) && comment.is_internal) return null;
    if (String(comment.user_id) !== String(user.userId) && !isAdminUser(user)) return null;
    return comment;
}

/** History entry for the ticket timeline. Never throws. */
async function recordAttachmentActivity(db, { action, ticketId, userId, file, commentRow }) {
    try {
        await db.query(
            `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at) VALUES ($1, $2, $3, $4, NOW())`,
            [ticketId, userId, action, JSON.stringify({
                fileId: file.id,
                filename: file.name,
                size: file.size == null ? null : Number(file.size),
                mimeType: file.mimeType || null,
                commentId: commentRow ? commentRow.id : null,
                is_internal: Boolean(commentRow && commentRow.is_internal),
            })]
        );
    } catch (error) {
        console.error(`Could not record ${action} activity:`, error.message);
    }
}

module.exports = { isCustomer, isAdminUser, ownsTicket, getTicketForUser, canViewAttachment, getCommentForAttachment, recordAttachmentActivity };
