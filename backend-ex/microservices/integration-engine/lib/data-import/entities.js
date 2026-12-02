/**
 * Importable / exportable entities.
 *
 * Each entity declares:
 *   fields    canonical columns (the UI maps the uploaded file's headers onto these; `aliases` drive auto-mapping)
 *   prepare   (raw, ctx) -> value                 validation and normalisation; throws RowError
 *   commit    (db, value, ctx) -> { action, id }  writes through the per-row savepoint client; action is one of
 *                                                 created | updated | skipped
 *   exportPage(pool, tenantId, { after, limit }) -> { rows, next }   flattened rows with the SAME column names as import
 *
 * Idempotency: every entity has a natural key (external id, e-mail, name+type ...). Importing the same file twice
 * updates (or skips) the rows it created the first time; it never duplicates them.
 */

import bcryptjs from 'bcryptjs';
import crypto from 'node:crypto';
import { RowError, text, email, bool, date, list, pick, UUID_RE } from './util.js';

const TICKET_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];
const TICKET_STATUS_SYNONYMS = {
  new: 'open', opened: 'open', reopened: 'open', unassigned: 'open', todo: 'open', to_do: 'open', backlog: 'open',
  'in progress': 'in_progress', inprogress: 'in_progress', active: 'in_progress', assigned: 'in_progress', working: 'in_progress', started: 'in_progress',
  pending: 'waiting', hold: 'waiting', on_hold: 'waiting', 'on hold': 'waiting', waiting_for_customer: 'waiting', 'waiting for customer': 'waiting', awaiting_reply: 'waiting', blocked: 'waiting',
  solved: 'resolved', done: 'resolved', fixed: 'resolved', completed: 'resolved', complete: 'resolved',
  close: 'closed', archived: 'closed',
  canceled: 'cancelled', rejected: 'cancelled', duplicate: 'cancelled', 'wont fix': 'cancelled', wontfix: 'cancelled'
};
const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const PRIORITY_SYNONYMS = {
  lowest: 'low', minor: 'low', trivial: 'low', p4: 'low', p5: 'low', '4': 'low', '5': 'low', '4 - low': 'low', '3 - low': 'low',
  normal: 'medium', moderate: 'medium', standard: 'medium', med: 'medium', p3: 'medium', '3': 'medium', '3 - moderate': 'medium', '3 - medium': 'medium',
  major: 'high', important: 'high', p2: 'high', '2': 'high', '2 - high': 'high',
  urgent: 'critical', blocker: 'critical', highest: 'critical', emergency: 'critical', severe: 'critical', p1: 'critical', p0: 'critical', '1': 'critical', '1 - critical': 'critical', sev1: 'critical'
};
const ROLE_SYNONYMS = {
  admin: 'tenant_admin', administrator: 'tenant_admin', owner: 'tenant_admin', 'tenant admin': 'tenant_admin',
  technician: 'agent', staff: 'agent', support: 'agent', 'support agent': 'agent', engineer: 'agent', analyst: 'agent',
  customer: 'viewer', user: 'viewer', requester: 'viewer', 'end user': 'viewer', end_user: 'viewer', reader: 'viewer', employee: 'viewer'
};
const CI_STATUSES = ['active', 'inactive', 'maintenance', 'decommissioned'];
const CI_STATUS_SYNONYMS = {
  live: 'active', 'in use': 'active', in_use: 'active', production: 'active', operational: 'active', running: 'active',
  stock: 'inactive', 'in stock': 'inactive', stopped: 'inactive', offline: 'inactive', disabled: 'inactive', spare: 'inactive',
  repair: 'maintenance', 'under maintenance': 'maintenance',
  retired: 'decommissioned', disposed: 'decommissioned', deprecated: 'decommissioned', eol: 'decommissioned', 'end of life': 'decommissioned'
};
const KB_STATUSES = ['draft', 'review', 'published', 'archived'];
const KB_STATUS_SYNONYMS = { live: 'published', public: 'published', active: 'published', pending: 'review', unpublished: 'draft', hidden: 'archived', inactive: 'archived' };
const ASSIGNMENT_TYPES = ['zone', 'region', 'device', 'location', 'department'];

const clean = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

// ---------------------------------------------------------------------------------------------------------------------
// Context helpers shared by entities
// ---------------------------------------------------------------------------------------------------------------------

/** Active member of the tenant by e-mail (cached for the chunk). */
async function memberByEmail(db, ctx, addr) {
  if (!addr) return null;
  const key = `member:${addr}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.email, tm.role
       FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
      WHERE tm.tenant_id = $1 AND lower(u.email) = $2 AND u.is_active = true AND tm.is_active IS NOT FALSE
      LIMIT 1`,
    [ctx.tenantId, addr]
  );
  const member = rows[0] || null;
  ctx.cache.set(key, member);
  return member;
}

const csvCell = (v) => (Array.isArray(v) ? v.join(';') : v instanceof Date ? v.toISOString() : v ?? '');

/** Keyset pagination helper: `after` is the last id of the previous page. */
const pageOf = (rows, limit, idOf) => ({ rows: rows.slice(0, limit), next: rows.length > limit ? idOf(rows[limit - 1]) : null });

// ---------------------------------------------------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------------------------------------------------

const tickets = {
  id: 'tickets',
  label: 'Tickets',
  description: 'Tickets from another help desk or a spreadsheet, with their original dates, status and people.',
  idempotency: 'Matched on External ID within the source system. Without an External ID every import creates new tickets.',
  options: [
    { key: 'external_source', label: 'Source system name', type: 'text', default: 'import', help: 'Stored with the External ID, for example "zendesk". Re-importing the same source updates the same tickets.' },
    { key: 'update_existing', label: 'Update tickets that were imported before', type: 'boolean', default: true }
  ],
  fields: [
    { key: 'external_id', label: 'External ID', description: 'The ticket number or key in the old system. Makes the import repeatable.', example: 'ZD-1042', aliases: ['id', 'ticket id', 'ticket number', 'number', 'key', 'issue key', 'reference', 'case number', 'external id'] },
    { key: 'title', label: 'Title', required: true, example: 'VPN drops every hour', aliases: ['subject', 'summary', 'title', 'name', 'short description'] },
    { key: 'description', label: 'Description', example: 'Since Monday the VPN disconnects ...', aliases: ['description', 'body', 'details', 'text', 'content', 'long description'] },
    { key: 'status', label: 'Status', description: 'open, in_progress, waiting, resolved, closed, cancelled. Common words such as New, Pending or Solved are converted.', example: 'resolved', aliases: ['status', 'state', 'ticket status'], values: TICKET_STATUSES },
    { key: 'priority', label: 'Priority', description: 'low, medium, high, critical. P1-P4 and Urgent/Normal are converted.', example: 'high', aliases: ['priority', 'severity', 'urgency', 'impact'], values: PRIORITIES },
    { key: 'category', label: 'Category', example: 'Network', aliases: ['category', 'type', 'issue type', 'group', 'queue', 'topic'] },
    { key: 'requester_email', label: 'Requester email', example: 'maria@customer.com', aliases: ['requester', 'requester email', 'reporter email', 'customer email', 'email', 'contact email', 'caller email', 'reporter'] },
    { key: 'requester_name', label: 'Requester name', example: 'Maria Lopez', aliases: ['requester name', 'reporter name', 'customer name', 'customer', 'caller', 'contact name'] },
    { key: 'assignee_email', label: 'Assignee email', description: 'Must be an agent of this organization; otherwise the ticket is imported unassigned.', example: 'tom@yourcompany.com', aliases: ['assignee', 'assignee email', 'agent', 'agent email', 'assigned to', 'owner', 'technician'] },
    { key: 'created_by_email', label: 'Created by email', description: 'Defaults to you when the person is not a member.', example: 'tom@yourcompany.com', aliases: ['created by', 'creator', 'author', 'opened by', 'created by email'] },
    { key: 'tags', label: 'Tags', description: 'Separate with commas, semicolons or |', example: 'vpn;remote', aliases: ['tags', 'labels', 'keywords'] },
    { key: 'created_at', label: 'Created at', description: 'ISO 8601 or MM/DD/YYYY.', example: '2024-03-05T09:30:00Z', aliases: ['created', 'created at', 'opened', 'date created', 'created date', 'opened at', 'submitted'] },
    { key: 'updated_at', label: 'Updated at', example: '2024-03-06T10:00:00Z', aliases: ['updated', 'updated at', 'modified', 'last updated', 'last modified'] },
    { key: 'resolved_at', label: 'Resolved at', example: '2024-03-06T10:00:00Z', aliases: ['resolved', 'resolved at', 'closed at', 'closed', 'solved at', 'date resolved'] },
    { key: 'due_date', label: 'Due date', example: '2024-03-10', aliases: ['due', 'due date', 'deadline', 'due at'] }
  ],
  prepare(raw, ctx) {
    const v = {
      external_id: text(raw.external_id, { max: 255, field: 'External ID' }),
      title: text(raw.title, { max: 255, field: 'Title', required: true }),
      description: text(raw.description, { max: 100000, field: 'Description' }),
      status: pick(raw.status, { allowed: TICKET_STATUSES, synonyms: TICKET_STATUS_SYNONYMS, field: 'Status' }),
      priority: pick(raw.priority, { allowed: PRIORITIES, synonyms: PRIORITY_SYNONYMS, field: 'Priority' }),
      category: text(raw.category, { max: 100, field: 'Category' }),
      requester_email: email(raw.requester_email, { field: 'Requester email' }),
      requester_name: text(raw.requester_name, { max: 255, field: 'Requester name' }),
      assignee_email: email(raw.assignee_email, { field: 'Assignee email' }),
      created_by_email: email(raw.created_by_email, { field: 'Created by email' }),
      tags: list(raw.tags),
      created_at: date(raw.created_at, { field: 'Created at' }),
      updated_at: date(raw.updated_at, { field: 'Updated at' }),
      resolved_at: date(raw.resolved_at, { field: 'Resolved at' }),
      due_date: date(raw.due_date, { field: 'Due date' })
    };
    if (v.created_at && v.updated_at && v.updated_at < v.created_at) v.updated_at = v.created_at;
    if (!v.external_id) ctx.warn('No External ID: re-importing this file will create this ticket again');
    return v;
  },
  async commit(db, v, ctx) {
    const source = text(ctx.options.external_source, { max: 64 }) || 'import';
    const assignee = v.assignee_email ? await memberByEmail(db, ctx, v.assignee_email) : null;
    if (v.assignee_email && !assignee) ctx.warn(`Assignee ${v.assignee_email} is not an active member; imported unassigned`);
    const creator = v.created_by_email ? await memberByEmail(db, ctx, v.created_by_email) : null;
    const createdBy = creator?.id || ctx.userId;

    if (v.external_id) {
      const found = await db.query('SELECT id FROM tickets WHERE tenant_id = $1 AND external_source = $2 AND external_id = $3', [ctx.tenantId, source, v.external_id]);
      if (found.rows[0]) {
        if (ctx.options.update_existing === false) return { action: 'skipped', id: found.rows[0].id };
        const status = v.status;
        await db.query(
          `UPDATE tickets SET
              title = $3,
              description = COALESCE($4, description),
              status = COALESCE($5::ticket_status, status),
              priority = COALESCE($6::ticket_priority, priority),
              category = COALESCE($7, category),
              assigned_to = COALESCE($8, assigned_to),
              tags = CASE WHEN cardinality($9::text[]) > 0 THEN $9::text[] ELSE tags END,
              requester_email = COALESCE($10, requester_email),
              requester_name = COALESCE($11, requester_name),
              due_date = COALESCE($12::timestamptz, due_date),
              resolved_at = COALESCE($13::timestamptz, resolved_at, CASE WHEN $5::ticket_status IN ('resolved','closed') THEN COALESCE($14::timestamptz, NOW()) END),
              updated_at = COALESCE($14::timestamptz, NOW())
            WHERE id = $1 AND tenant_id = $2`,
          [found.rows[0].id, ctx.tenantId, v.title, v.description, status, v.priority, v.category, assignee?.id || null, v.tags, v.requester_email,
           v.requester_name, v.due_date, v.resolved_at, v.updated_at]
        );
        return { action: 'updated', id: found.rows[0].id };
      }
    }

    const resolvedAt = v.resolved_at || (['resolved', 'closed'].includes(v.status) ? v.updated_at || v.created_at : null);
    for (let attempt = 0; ; attempt++) {
      const seq = await db.query(`SELECT COALESCE(MAX(SUBSTRING(id FROM 6)::int), 0) + 1 AS n FROM tickets WHERE id ~ '^TICK-[0-9]+$'`);
      const id = `TICK-${String(seq.rows[0].n).padStart(3, '0')}`;
      await db.query('SAVEPOINT ticket_id');
      try {
        await db.query(
          `INSERT INTO tickets (id, title, description, category, priority, status, created_by, assigned_to, tenant_id, tags, source,
                                requester_email, requester_name, external_source, external_id, due_date, resolved_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5::ticket_priority, $6::ticket_status, $7, $8, $9, $10::text[], 'import', $11, $12, $13, $14, $15, $16,
                   COALESCE($17::timestamptz, NOW()), COALESCE($18::timestamptz, $17::timestamptz, NOW()))`,
          [id, v.title, v.description || v.title, v.category || 'General', v.priority || 'medium', v.status || 'open', createdBy, assignee?.id || null,
           ctx.tenantId, v.tags, v.requester_email, v.requester_name, v.external_id ? source : null, v.external_id, v.due_date, resolvedAt,
           v.created_at, v.updated_at]
        );
        await db.query('RELEASE SAVEPOINT ticket_id');
        await db.query(
          'INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at) VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, NOW()))',
          [id, ctx.userId, 'created', JSON.stringify({ source: 'import', external_source: v.external_id ? source : null, external_id: v.external_id }), v.created_at]
        );
        return { action: 'created', id };
      } catch (error) {
        await db.query('ROLLBACK TO SAVEPOINT ticket_id');
        if (error.code === '23505' && attempt < 5) continue; // id taken by a concurrent writer: take the next number
        throw error;
      }
    }
  },
  async exportPage(pool, tenantId, { after, limit }) {
    const { rows } = await pool.query(
      `SELECT t.*, assignee.email AS assignee_email, creator.email AS created_by_email
         FROM tickets t
         LEFT JOIN users assignee ON assignee.id = t.assigned_to
         LEFT JOIN users creator ON creator.id = t.created_by
        WHERE t.tenant_id = $1 AND t.status <> 'deleted' AND ($2::text IS NULL OR t.id > $2)
        ORDER BY t.id LIMIT $3`,
      [tenantId, after || null, limit + 1]
    );
    const mapped = rows.map((t) => ({
      external_id: t.external_id || t.id, title: t.title, description: t.description, status: t.status, priority: t.priority, category: t.category,
      requester_email: t.requester_email, requester_name: t.requester_name, assignee_email: t.assignee_email, created_by_email: t.created_by_email,
      tags: csvCell(t.tags), created_at: csvCell(t.created_at), updated_at: csvCell(t.updated_at), resolved_at: csvCell(t.resolved_at), due_date: csvCell(t.due_date)
    }));
    return pageOf(mapped.map((m, i) => ({ ...m, _id: rows[i].id })), limit, (r) => r._id);
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// Ticket comments
// ---------------------------------------------------------------------------------------------------------------------

const ticketComments = {
  id: 'ticket_comments',
  label: 'Ticket comments',
  description: 'Conversation history for tickets. Import the tickets first; each comment points at a ticket by its External ID.',
  idempotency: 'A comment with the same ticket, text, author and date is skipped when it already exists.',
  options: [
    { key: 'external_source', label: 'Source system name of the tickets', type: 'text', default: 'import', help: 'Must match the name used when the tickets were imported.' }
  ],
  fields: [
    { key: 'ticket_external_id', label: 'Ticket External ID', required: true, description: 'External ID of the ticket, or the ticket number here (TICK-12).', example: 'ZD-1042', aliases: ['ticket id', 'ticket', 'ticket number', 'external id', 'issue key', 'ticket_id', 'case number'] },
    { key: 'body', label: 'Comment', required: true, example: 'Rebooted the router, please retry.', aliases: ['comment', 'body', 'content', 'text', 'message', 'note', 'reply'] },
    { key: 'author_email', label: 'Author email', description: 'Matched to a member; otherwise the comment is kept under your name with the author shown.', example: 'tom@yourcompany.com', aliases: ['author', 'author email', 'commenter', 'user', 'email', 'from', 'created by'] },
    { key: 'author_name', label: 'Author name', example: 'Tom Baker', aliases: ['author name', 'name', 'commenter name'] },
    { key: 'created_at', label: 'Created at', example: '2024-03-05T10:30:00Z', aliases: ['created', 'created at', 'date', 'posted', 'timestamp', 'time'] },
    { key: 'internal', label: 'Internal note', description: 'yes for notes customers must not see.', example: 'no', aliases: ['internal', 'is internal', 'private', 'is private', 'visibility', 'public'] }
  ],
  prepare(raw) {
    const ticket = text(raw.ticket_external_id, { max: 255, field: 'Ticket External ID', required: true });
    return {
      ticket_external_id: ticket,
      body: text(raw.body, { max: 100000, field: 'Comment', required: true }),
      author_email: email(raw.author_email, { field: 'Author email' }),
      author_name: text(raw.author_name, { max: 255, field: 'Author name' }),
      created_at: date(raw.created_at, { field: 'Created at' }),
      internal: bool(raw.internal, { field: 'Internal note', fallback: false })
    };
  },
  async commit(db, v, ctx) {
    const source = text(ctx.options.external_source, { max: 64 }) || 'import';
    let found = await db.query('SELECT id FROM tickets WHERE tenant_id = $1 AND external_source = $2 AND external_id = $3', [ctx.tenantId, source, v.ticket_external_id]);
    if (!found.rows[0]) found = await db.query('SELECT id FROM tickets WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, v.ticket_external_id]);
    if (!found.rows[0]) throw new RowError(`No ticket with External ID "${v.ticket_external_id}" (source "${source}"). Import the tickets first.`, 'ticket_external_id');
    const ticketId = found.rows[0].id;
    const member = v.author_email ? await memberByEmail(db, ctx, v.author_email) : null;
    const userId = member?.id || ctx.userId;
    const authorEmail = v.author_email || member?.email || null;
    const authorName = v.author_name || member?.name || null;
    const dup = await db.query(
      `SELECT 1 FROM comments WHERE ticket_id = $1 AND tenant_id = $2 AND source = 'import' AND content = $3
          AND COALESCE(lower(author_email), '') = COALESCE($4, '') AND ($5::timestamptz IS NULL OR created_at = $5::timestamptz) LIMIT 1`,
      [ticketId, ctx.tenantId, v.body, authorEmail, v.created_at]
    );
    if (dup.rows[0]) return { action: 'skipped', id: ticketId };
    const inserted = await db.query(
      `INSERT INTO comments (ticket_id, user_id, tenant_id, content, author_email, author_name, source, is_internal, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'import', $7, COALESCE($8::timestamptz, NOW()), COALESCE($8::timestamptz, NOW())) RETURNING id`,
      [ticketId, userId, ctx.tenantId, v.body, authorEmail, authorName, v.internal, v.created_at]
    );
    return { action: 'created', id: String(inserted.rows[0].id) };
  },
  async exportPage(pool, tenantId, { after, limit }) {
    const { rows } = await pool.query(
      `SELECT c.*, t.external_id AS t_external_id, t.external_source AS t_source
         FROM comments c JOIN tickets t ON t.id = c.ticket_id AND t.tenant_id = c.tenant_id
        WHERE c.tenant_id = $1 AND ($2::int IS NULL OR c.id > $2) ORDER BY c.id LIMIT $3`,
      [tenantId, after ? Number(after) : null, limit + 1]
    );
    const mapped = rows.map((c) => ({
      ticket_external_id: c.t_external_id || c.ticket_id, body: c.content, author_email: c.author_email || '', author_name: c.author_name || '',
      created_at: csvCell(c.created_at), internal: c.is_internal ? 'yes' : 'no', _id: String(c.id)
    }));
    return pageOf(mapped, limit, (r) => r._id);
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------------------------------------------------

const users = {
  id: 'users',
  label: 'Users',
  description: 'Agents, administrators and customers. New people receive an e-mail to set their own password.',
  idempotency: 'Matched on e-mail address. People already in your organization are updated; people of another organization are never touched.',
  options: [
    { key: 'send_invites', label: 'Send "set your password" e-mails to new users', type: 'boolean', default: true },
    { key: 'update_existing', label: 'Update name and role of existing members', type: 'boolean', default: true },
    { key: 'default_role', label: 'Role when the file has none', type: 'select', default: 'agent', choices: ['agent', 'viewer', 'tenant_admin'] }
  ],
  fields: [
    { key: 'email', label: 'Email', required: true, example: 'tom@yourcompany.com', aliases: ['email', 'e-mail', 'email address', 'mail', 'work email', 'username', 'user principal name', 'upn'] },
    { key: 'name', label: 'Name', required: true, description: 'Full name. First name + last name columns can be mapped below instead.', example: 'Tom Baker', aliases: ['name', 'full name', 'display name', 'user name'] },
    { key: 'first_name', label: 'First name', example: 'Tom', aliases: ['first name', 'firstname', 'given name'] },
    { key: 'last_name', label: 'Last name', example: 'Baker', aliases: ['last name', 'lastname', 'surname', 'family name'] },
    { key: 'role', label: 'Role', description: 'tenant_admin, agent or viewer. Admin, Technician and Customer are converted.', example: 'agent', aliases: ['role', 'user role', 'type', 'user type', 'access level', 'permission'], values: ['tenant_admin', 'agent', 'viewer'] },
    { key: 'active', label: 'Active', description: 'no deactivates the account in this organization.', example: 'yes', aliases: ['active', 'is active', 'enabled', 'status'] }
  ],
  prepare(raw, ctx) {
    const first = text(raw.first_name, { max: 100, field: 'First name' });
    const last = text(raw.last_name, { max: 100, field: 'Last name' });
    const name = text(raw.name, { max: 255, field: 'Name' }) || [first, last].filter(Boolean).join(' ') || null;
    if (!name) throw new RowError('Name is required (map Name, or First name and Last name)', 'name');
    const fallback = pick(ctx.options.default_role, { allowed: ['agent', 'viewer', 'tenant_admin'], fallback: 'agent', field: 'Default role' });
    if (typeof raw.role === 'string' && /^global[_\s-]?admin$/i.test(raw.role.trim())) throw new RowError('Platform administrators cannot be imported', 'role');
    return {
      email: email(raw.email, { field: 'Email', required: true }),
      name,
      role: pick(raw.role, { allowed: ['tenant_admin', 'agent', 'viewer'], synonyms: ROLE_SYNONYMS, field: 'Role', fallback }),
      active: bool(raw.active, { field: 'Active', fallback: true })
    };
  },
  async commit(db, v, ctx) {
    const existing = await db.query('SELECT id, name FROM users WHERE lower(email) = $1', [v.email]);
    if (existing.rows[0]) {
      const userId = existing.rows[0].id;
      const membership = await db.query('SELECT role FROM tenant_memberships WHERE user_id = $1 AND tenant_id = $2', [userId, ctx.tenantId]);
      if (!membership.rows[0]) throw new RowError('This e-mail already has an account in another organization', 'email');
      if (membership.rows[0].role === 'global_admin') throw new RowError('Platform administrators cannot be changed by an import', 'email');
      if (ctx.options.update_existing === false) return { action: 'skipped', id: userId };
      if (userId === ctx.userId && (v.role !== membership.rows[0].role || v.active === false)) {
        ctx.warn('Your own role and status were left unchanged');
        v = { ...v, role: membership.rows[0].role, active: true };
      }
      await db.query('UPDATE users SET name = $2, updated_at = NOW() WHERE id = $1', [userId, v.name]);
      await db.query('UPDATE tenant_memberships SET role = $3::user_role, is_active = $4, updated_at = NOW() WHERE user_id = $1 AND tenant_id = $2', [userId, ctx.tenantId, v.role, v.active]);
      return { action: 'updated', id: userId };
    }
    if (ctx.seatsRemaining !== null) {
      if (ctx.seatsRemaining <= 0) throw new RowError('The plan has no free user seats left', 'email');
      ctx.seatsRemaining -= 1;
    }
    const rounds = Math.min(14, Math.max(10, parseInt(process.env.BCRYPT_ROUNDS || '12', 10) || 12));
    // No usable password: the person sets one through the e-mailed single-use link (same as POST /users).
    const hash = await bcryptjs.hash(crypto.randomBytes(32).toString('base64url'), rounds);
    const created = await db.query('INSERT INTO users (name, email, password_hash, is_active, created_at) VALUES ($1, $2, $3, true, NOW()) RETURNING id', [v.name, v.email, hash]);
    const userId = created.rows[0].id;
    await db.query('INSERT INTO tenant_memberships (tenant_id, user_id, role, is_active, joined_at) VALUES ($1, $2, $3::user_role, $4, NOW())', [ctx.tenantId, userId, v.role, v.active]);
    if (ctx.options.send_invites !== false && v.active) ctx.afterCommit.push({ kind: 'invite', userId, name: v.name, email: v.email });
    return { action: 'created', id: userId };
  },
  async exportPage(pool, tenantId, { after, limit }) {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.name, tm.role, (u.is_active AND tm.is_active IS NOT FALSE) AS active
         FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
        WHERE tm.tenant_id = $1 AND ($2::uuid IS NULL OR u.id > $2) ORDER BY u.id LIMIT $3`,
      [tenantId, after || null, limit + 1]
    );
    return pageOf(rows.map((u) => ({ email: u.email, name: u.name, role: u.role, active: u.active ? 'yes' : 'no', _id: u.id })), limit, (r) => r._id);
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// CMDB configuration items
// ---------------------------------------------------------------------------------------------------------------------

const cmdb = {
  id: 'cmdb',
  label: 'CMDB assets',
  description: 'Servers, devices, applications and other configuration items. Extra columns are kept as attributes.',
  idempotency: 'Matched on Name + Type. Existing items are updated and their attributes merged.',
  options: [
    { key: 'update_existing', label: 'Update items that already exist', type: 'boolean', default: true },
    { key: 'extras_as_attributes', label: 'Keep unmapped columns as attributes', type: 'boolean', default: true }
  ],
  fields: [
    { key: 'name', label: 'Name', required: true, example: 'web-prod-01', aliases: ['name', 'asset name', 'hostname', 'host name', 'ci name', 'device name', 'display name', 'asset'] },
    { key: 'type', label: 'Type', required: true, example: 'server', aliases: ['type', 'ci type', 'class', 'asset type', 'category', 'ci class', 'kind'] },
    { key: 'environment', label: 'Environment', example: 'production', aliases: ['environment', 'env', 'stage', 'tier'] },
    { key: 'status', label: 'Status', description: 'active, inactive, maintenance, decommissioned. In use, Retired and similar are converted.', example: 'active', aliases: ['status', 'lifecycle', 'lifecycle status', 'state', 'operational status'], values: CI_STATUSES },
    { key: 'owner', label: 'Owner', example: 'infra-team@yourcompany.com', aliases: ['owner', 'assigned to', 'managed by', 'responsible', 'custodian'] },
    { key: 'location', label: 'Location', example: 'Frankfurt DC1', aliases: ['location', 'site', 'datacenter', 'data center', 'building'] },
    { key: 'ip_address', label: 'IP address', example: '10.0.12.5', aliases: ['ip', 'ip address', 'ipaddress', 'primary ip'] },
    { key: 'os', label: 'Operating system', example: 'Ubuntu 22.04', aliases: ['os', 'operating system', 'platform'] },
    { key: 'serial_number', label: 'Serial number', example: 'SN-48151', aliases: ['serial', 'serial number', 'serial no', 'service tag', 'asset tag'] },
    { key: 'vendor', label: 'Vendor', example: 'Dell', aliases: ['vendor', 'manufacturer', 'make', 'supplier'] },
    { key: 'model', label: 'Model', example: 'PowerEdge R740', aliases: ['model', 'product', 'hardware model'] },
    { key: 'description', label: 'Description', example: 'Primary web server', aliases: ['description', 'notes', 'comment', 'details'] },
    { key: 'discovered_at', label: 'Last seen', example: '2024-03-05T09:30:00Z', aliases: ['last seen', 'discovered', 'discovered at', 'last discovered', 'last scan'] }
  ],
  prepare(raw) {
    const extra = raw.extra && typeof raw.extra === 'object' && !Array.isArray(raw.extra) ? raw.extra : {};
    const properties = {};
    for (const key of ['owner', 'location', 'ip_address', 'os', 'serial_number', 'vendor', 'model', 'description']) {
      const value = text(raw[key], { max: 2000, field: key });
      if (value !== null) properties[key] = value;
    }
    for (const [k, val] of Object.entries(extra).slice(0, 50)) {
      const key = String(k).trim().slice(0, 100);
      const value = val === null || val === undefined ? '' : String(val).trim().slice(0, 2000);
      if (key && value !== '' && !(key in properties) && key !== '__proto__' && key !== 'constructor') properties[key] = value;
    }
    return {
      name: text(raw.name, { max: 255, field: 'Name', required: true }),
      type: text(raw.type, { max: 100, field: 'Type', required: true }).toLowerCase().replace(/[\s-]+/g, '_'),
      environment: text(raw.environment, { max: 100, field: 'Environment' }),
      status: pick(raw.status, { allowed: CI_STATUSES, synonyms: CI_STATUS_SYNONYMS, field: 'Status', fallback: 'active' }),
      discovered_at: date(raw.discovered_at, { field: 'Last seen' }),
      properties
    };
  },
  async commit(db, v, ctx) {
    const found = await db.query('SELECT id FROM configuration_items WHERE tenant_id = $1 AND lower(name) = lower($2) AND lower(type) = $3 LIMIT 1', [ctx.tenantId, v.name, v.type]);
    if (found.rows[0]) {
      if (ctx.options.update_existing === false) return { action: 'skipped', id: found.rows[0].id };
      await db.query(
        `UPDATE configuration_items SET environment = COALESCE($3, environment), status = $4::ci_status,
                properties = COALESCE(properties, '{}'::jsonb) || $5::jsonb, discovered_at = COALESCE($6::timestamptz, discovered_at), updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        [found.rows[0].id, ctx.tenantId, v.environment, v.status, JSON.stringify(v.properties), v.discovered_at]
      );
      return { action: 'updated', id: found.rows[0].id };
    }
    const inserted = await db.query(
      `INSERT INTO configuration_items (tenant_id, name, type, environment, status, properties, discovered_at)
       VALUES ($1, $2, $3, $4, $5::ci_status, $6::jsonb, COALESCE($7::timestamptz, NOW())) RETURNING id`,
      [ctx.tenantId, v.name, v.type, v.environment, v.status, JSON.stringify(v.properties), v.discovered_at]
    );
    return { action: 'created', id: inserted.rows[0].id };
  },
  async exportPage(pool, tenantId, { after, limit }) {
    const { rows } = await pool.query(
      `SELECT * FROM configuration_items WHERE tenant_id = $1 AND ($2::uuid IS NULL OR id > $2) ORDER BY id LIMIT $3`,
      [tenantId, after || null, limit + 1]
    );
    const known = new Set(['owner', 'location', 'ip_address', 'os', 'serial_number', 'vendor', 'model', 'description']);
    const mapped = rows.map((ci) => {
      const p = ci.properties || {};
      const row = {
        name: ci.name, type: ci.type, environment: ci.environment || '', status: ci.status,
        owner: p.owner || '', location: p.location || '', ip_address: p.ip_address || '', os: p.os || '', serial_number: p.serial_number || '',
        vendor: p.vendor || '', model: p.model || '', description: p.description || '', discovered_at: csvCell(ci.discovered_at), _id: ci.id
      };
      for (const [k, val] of Object.entries(p)) if (!known.has(k) && typeof val !== 'object') row[k] = val;
      return row;
    });
    return pageOf(mapped, limit, (r) => r._id);
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// Knowledge base articles
// ---------------------------------------------------------------------------------------------------------------------

const kbArticles = {
  id: 'kb_articles',
  label: 'Knowledge base articles',
  description: 'Help articles and runbooks. Categories are created when they do not exist yet.',
  idempotency: 'Matched on External ID, or on the title when there is none. Existing articles are updated.',
  options: [
    { key: 'update_existing', label: 'Update articles that already exist', type: 'boolean', default: true },
    { key: 'default_status', label: 'Status when the file has none', type: 'select', default: 'draft', choices: ['draft', 'published'] }
  ],
  fields: [
    { key: 'external_id', label: 'External ID', example: 'KB0010023', aliases: ['id', 'article id', 'external id', 'number', 'article number', 'key'] },
    { key: 'title', label: 'Title', required: true, example: 'Reset your VPN password', aliases: ['title', 'subject', 'name', 'article title', 'heading', 'short description'] },
    { key: 'content', label: 'Content', required: true, description: 'Plain text, Markdown or HTML.', example: '1. Open the portal ...', aliases: ['content', 'body', 'article', 'text', 'html', 'article body', 'solution', 'answer'] },
    { key: 'summary', label: 'Summary', example: 'How to reset the VPN password', aliases: ['summary', 'excerpt', 'abstract', 'description'] },
    { key: 'category', label: 'Category', example: 'Network', aliases: ['category', 'topic', 'section', 'folder', 'knowledge base', 'space'] },
    { key: 'status', label: 'Status', description: 'draft, review, published, archived.', example: 'published', aliases: ['status', 'state', 'workflow state', 'published'], values: KB_STATUSES },
    { key: 'tags', label: 'Tags', example: 'vpn;password', aliases: ['tags', 'labels', 'keywords'] },
    { key: 'author_email', label: 'Author email', example: 'tom@yourcompany.com', aliases: ['author', 'author email', 'created by', 'owner', 'writer'] },
    { key: 'created_at', label: 'Created at', example: '2024-03-05T09:30:00Z', aliases: ['created', 'created at', 'date created', 'created date'] },
    { key: 'published_at', label: 'Published at', example: '2024-03-06T09:30:00Z', aliases: ['published at', 'publish date', 'date published', 'published on'] }
  ],
  prepare(raw, ctx) {
    const statusRaw = typeof raw.status === 'boolean' ? (raw.status ? 'published' : 'draft') : raw.status;
    return {
      external_id: text(raw.external_id, { max: 255, field: 'External ID' }),
      title: text(raw.title, { max: 255, field: 'Title', required: true }),
      content: text(raw.content, { max: 500000, field: 'Content', required: true }),
      summary: text(raw.summary, { max: 2000, field: 'Summary' }),
      category: text(raw.category, { max: 255, field: 'Category' }),
      status: pick(statusRaw, { allowed: KB_STATUSES, synonyms: { ...KB_STATUS_SYNONYMS, true: 'published', false: 'draft', yes: 'published', no: 'draft' }, field: 'Status', fallback: ctx.options.default_status === 'published' ? 'published' : 'draft' }),
      tags: list(raw.tags),
      author_email: email(raw.author_email, { field: 'Author email' }),
      created_at: date(raw.created_at, { field: 'Created at' }),
      published_at: date(raw.published_at, { field: 'Published at' })
    };
  },
  async commit(db, v, ctx) {
    let categoryId = null;
    if (v.category) {
      const key = `kbcat:${v.category.toLowerCase()}`;
      categoryId = ctx.cache.get(key) || null;
      if (!categoryId) {
        const found = await db.query('SELECT id FROM kb_categories WHERE tenant_id = $1 AND lower(name) = lower($2) LIMIT 1', [ctx.tenantId, v.category]);
        categoryId = found.rows[0]?.id || null;
        if (!categoryId) {
          const made = await db.query('INSERT INTO kb_categories (tenant_id, name) VALUES ($1, $2) RETURNING id', [ctx.tenantId, v.category]);
          categoryId = made.rows[0].id;
        }
        ctx.cache.set(key, categoryId);
      }
    }
    const author = v.author_email ? await memberByEmail(db, ctx, v.author_email) : null;
    if (v.author_email && !author) ctx.warn(`Author ${v.author_email} is not an active member; the article is kept under your name`);
    const authorId = author?.id || ctx.userId;
    const authorName = author?.name || ctx.userName || 'Imported';
    const publishedAt = v.status === 'published' ? v.published_at || v.created_at || new Date().toISOString() : null;

    const found = v.external_id
      ? await db.query(`SELECT id FROM kb_articles WHERE tenant_id = $1 AND metadata->>'external_id' = $2 LIMIT 1`, [ctx.tenantId, v.external_id])
      : await db.query('SELECT id FROM kb_articles WHERE tenant_id = $1 AND lower(title) = lower($2) LIMIT 1', [ctx.tenantId, v.title]);
    if (found.rows[0]) {
      if (ctx.options.update_existing === false) return { action: 'skipped', id: found.rows[0].id };
      await db.query(
        `UPDATE kb_articles SET title = $3, content = $4, summary = COALESCE($5, summary), category_id = COALESCE($6, category_id),
                status = $7, tags = CASE WHEN cardinality($8::text[]) > 0 THEN $8::text[] ELSE tags END,
                published_at = COALESCE(published_at, $9::timestamptz), version = version + 1, updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        [found.rows[0].id, ctx.tenantId, v.title, v.content, v.summary, categoryId, v.status, v.tags, publishedAt]
      );
      return { action: 'updated', id: found.rows[0].id };
    }
    const inserted = await db.query(
      `INSERT INTO kb_articles (tenant_id, title, content, summary, category_id, author_id, author_name, status, tags, published_at, metadata, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10::timestamptz, $11::jsonb, COALESCE($12::timestamptz, NOW()), COALESCE($12::timestamptz, NOW()))
       RETURNING id`,
      [ctx.tenantId, v.title, v.content, v.summary, categoryId, authorId, authorName, v.status, v.tags, publishedAt,
       JSON.stringify({ imported: true, ...(v.external_id ? { external_id: v.external_id } : {}) }), v.created_at]
    );
    return { action: 'created', id: inserted.rows[0].id };
  },
  async exportPage(pool, tenantId, { after, limit }) {
    const { rows } = await pool.query(
      `SELECT a.*, c.name AS category_name, u.email AS author_email
         FROM kb_articles a LEFT JOIN kb_categories c ON c.id = a.category_id LEFT JOIN users u ON u.id = a.author_id
        WHERE a.tenant_id = $1 AND ($2::uuid IS NULL OR a.id > $2) ORDER BY a.id LIMIT $3`,
      [tenantId, after || null, limit + 1]
    );
    return pageOf(rows.map((a) => ({
      external_id: a.metadata?.external_id || a.id, title: a.title, content: a.content, summary: a.summary || '', category: a.category_name || '', status: a.status,
      tags: csvCell(a.tags), author_email: a.author_email || '', created_at: csvCell(a.created_at), published_at: csvCell(a.published_at), _id: a.id
    })), limit, (r) => r._id);
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// Agent assignments
// ---------------------------------------------------------------------------------------------------------------------

const agentAssignments = {
  id: 'agent_assignments',
  label: 'Agent assignments',
  description: 'Which agent handles which zone, region, device, location or department.',
  idempotency: 'Matched on Agent + Type + Target (an active assignment is updated, never duplicated).',
  options: [
    { key: 'update_existing', label: 'Update assignments that already exist', type: 'boolean', default: true }
  ],
  fields: [
    { key: 'agent_email', label: 'Agent email', required: true, description: 'Must be an agent of this organization.', example: 'tom@yourcompany.com', aliases: ['agent', 'agent email', 'email', 'assignee', 'technician', 'user'] },
    { key: 'assignment_type', label: 'Type', required: true, description: 'zone, region, device, location or department.', example: 'region', aliases: ['type', 'assignment type', 'target type', 'kind'], values: ASSIGNMENT_TYPES },
    { key: 'target_id', label: 'Target ID', required: true, example: 'emea', aliases: ['target', 'target id', 'id', 'code', 'value', 'zone', 'region'] },
    { key: 'target_name', label: 'Target name', example: 'Europe, Middle East and Africa', aliases: ['target name', 'name', 'label', 'description'] },
    { key: 'priority', label: 'Priority', description: 'Whole number, 1 is highest.', example: '1', aliases: ['priority', 'rank', 'order'] },
    { key: 'is_primary', label: 'Primary', description: 'yes when this agent is the first choice.', example: 'yes', aliases: ['primary', 'is primary', 'main', 'default'] },
    { key: 'valid_from', label: 'Valid from', example: '2024-01-01', aliases: ['valid from', 'start', 'start date', 'from', 'effective from'] },
    { key: 'valid_until', label: 'Valid until', example: '2024-12-31', aliases: ['valid until', 'end', 'end date', 'until', 'to', 'expires'] },
    { key: 'notes', label: 'Notes', example: 'Covers weekends', aliases: ['notes', 'comment', 'remarks'] },
    { key: 'external_reference_id', label: 'External reference', example: 'HR-5521', aliases: ['external reference', 'external id', 'reference', 'reference id'] }
  ],
  prepare(raw) {
    const priority = raw.priority === undefined || raw.priority === null || String(raw.priority).trim() === '' ? 1 : Number(raw.priority);
    if (!Number.isInteger(priority) || priority < 1 || priority > 1000) throw new RowError('Priority must be a whole number from 1 to 1000', 'priority');
    const v = {
      agent_email: email(raw.agent_email, { field: 'Agent email', required: true }),
      assignment_type: pick(raw.assignment_type, { allowed: ASSIGNMENT_TYPES, field: 'Type' }),
      target_id: text(raw.target_id, { max: 255, field: 'Target ID', required: true }),
      target_name: text(raw.target_name, { max: 255, field: 'Target name' }),
      priority,
      is_primary: bool(raw.is_primary, { field: 'Primary', fallback: false }),
      valid_from: date(raw.valid_from, { field: 'Valid from' }),
      valid_until: date(raw.valid_until, { field: 'Valid until' }),
      notes: text(raw.notes, { max: 2000, field: 'Notes' }),
      external_reference_id: text(raw.external_reference_id, { max: 255, field: 'External reference' })
    };
    if (!v.assignment_type) throw new RowError('Type is required (zone, region, device, location, department)', 'assignment_type');
    if (v.valid_from && v.valid_until && v.valid_until < v.valid_from) throw new RowError('Valid until is before Valid from', 'valid_until');
    return v;
  },
  async commit(db, v, ctx) {
    const agent = await memberByEmail(db, ctx, v.agent_email);
    if (!agent) throw new RowError(`${v.agent_email} is not an active member of this organization`, 'agent_email');
    if (!['agent', 'tenant_admin', 'global_admin', 'admin'].includes(agent.role)) throw new RowError(`${v.agent_email} is a customer, not an agent`, 'agent_email');
    const found = await db.query(
      `SELECT id FROM agent_assignments WHERE tenant_id = $1 AND agent_id = $2 AND assignment_type = $3::assignment_type AND target_id = $4 AND is_active = true LIMIT 1`,
      [ctx.tenantId, agent.id, v.assignment_type, v.target_id]
    );
    if (found.rows[0]) {
      if (ctx.options.update_existing === false) return { action: 'skipped', id: found.rows[0].id };
      await db.query(
        `UPDATE agent_assignments SET target_name = COALESCE($3, target_name), priority = $4, is_primary = $5, valid_from = COALESCE($6::timestamptz, valid_from),
                valid_until = COALESCE($7::timestamptz, valid_until), notes = COALESCE($8, notes), external_reference_id = COALESCE($9, external_reference_id),
                updated_by = $10, updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        [found.rows[0].id, ctx.tenantId, v.target_name, v.priority, v.is_primary, v.valid_from, v.valid_until, v.notes, v.external_reference_id, ctx.userId]
      );
      return { action: 'updated', id: found.rows[0].id };
    }
    const inserted = await db.query(
      `INSERT INTO agent_assignments (tenant_id, agent_id, assignment_type, target_id, target_name, priority, is_primary, valid_from, valid_until, source, notes,
                                      external_reference_id, created_by, updated_by)
       VALUES ($1, $2, $3::assignment_type, $4, $5, $6, $7, COALESCE($8::timestamptz, NOW()), $9::timestamptz, 'import', $10, $11, $12, $12) RETURNING id`,
      [ctx.tenantId, agent.id, v.assignment_type, v.target_id, v.target_name, v.priority, v.is_primary, v.valid_from, v.valid_until, v.notes, v.external_reference_id, ctx.userId]
    );
    return { action: 'created', id: inserted.rows[0].id };
  },
  async exportPage(pool, tenantId, { after, limit }) {
    const { rows } = await pool.query(
      `SELECT a.*, u.email AS agent_email FROM agent_assignments a JOIN users u ON u.id = a.agent_id
        WHERE a.tenant_id = $1 AND a.is_active = true AND ($2::uuid IS NULL OR a.id > $2) ORDER BY a.id LIMIT $3`,
      [tenantId, after || null, limit + 1]
    );
    return pageOf(rows.map((a) => ({
      agent_email: a.agent_email, assignment_type: a.assignment_type, target_id: a.target_id, target_name: a.target_name || '', priority: a.priority,
      is_primary: a.is_primary ? 'yes' : 'no', valid_from: csvCell(a.valid_from), valid_until: csvCell(a.valid_until), notes: a.notes || '',
      external_reference_id: a.external_reference_id || '', _id: a.id
    })), limit, (r) => r._id);
  }
};

export const entities = {
  tickets,
  ticket_comments: ticketComments,
  users,
  cmdb,
  kb_articles: kbArticles,
  agent_assignments: agentAssignments
};

export { UUID_RE, clean };
