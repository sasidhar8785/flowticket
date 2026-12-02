// Canned responses (macros-lite).
//   GET    /canned-responses                   shared responses of the tenant + the caller's personal ones (agents/admins)
//   GET    /canned-responses/placeholders      supported {{placeholders}}
//   POST   /canned-responses                   create (personal: any agent; shared: tenant admin)
//   PUT    /canned-responses/:id               update (personal: owner; shared: tenant admin)
//   DELETE /canned-responses/:id
//   POST   /canned-responses/:id/render        body { ticketId } -> { text } with placeholders filled in
import express from 'express';
import { requireStaff, isAdmin, tenantOf, userIdOf, ok, fail, handler, cleanText, UUID_RE } from './common.js';
import { CANNED_PLACEHOLDERS, renderCannedBody, buildRenderContext, unknownPlaceholders } from './canned-render.js';

export const CANNED_TITLE_MAX = 200;
export const CANNED_BODY_MAX = 10000;

const toDto = (row, req) => ({
  id: row.id,
  title: row.title,
  body: row.body,
  scope: row.scope,
  ownerId: row.owner_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  // Shared responses are managed by tenant admins, personal ones by their owner.
  canManage: row.scope === 'shared' ? isAdmin(req.user) : row.owner_id === userIdOf(req),
});

export function createCannedRouter({ pool, authenticateToken }) {
  const router = express.Router();
  const guard = [authenticateToken, requireStaff];

  router.get('/placeholders', ...guard, (req, res) => ok(res, CANNED_PLACEHOLDERS));

  router.get('/', ...guard, handler('List canned responses', async (req, res) => {
    const params = [tenantOf(req), userIdOf(req)];
    let where = `tenant_id = $1 AND (scope = 'shared' OR owner_id = $2)`;
    const q = cleanText(req.query.q, 100);
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      where += ` AND (title ILIKE $${params.length} OR body ILIKE $${params.length})`;
    }
    if (req.query.scope === 'shared' || req.query.scope === 'personal') {
      params.push(req.query.scope);
      where += ` AND scope = $${params.length}`;
    }
    const rows = await pool.query(
      `SELECT id, title, body, scope, owner_id, created_at, updated_at FROM canned_responses
        WHERE ${where} ORDER BY scope DESC, lower(title) ASC LIMIT 500`,
      params
    );
    ok(res, rows.rows.map((r) => toDto(r, req)));
  }));

  function validate(body, { partial = false } = {}) {
    const title = body?.title !== undefined || !partial ? cleanText(body?.title, CANNED_TITLE_MAX + 1) : undefined;
    const text = body?.body !== undefined || !partial ? (typeof body?.body === 'string' ? body.body.trim() : '') : undefined;
    if (title !== undefined && (title.length === 0 || title.length > CANNED_TITLE_MAX)) return { error: `title is required (max ${CANNED_TITLE_MAX} characters)` };
    if (text !== undefined && (text.length === 0 || text.length > CANNED_BODY_MAX)) return { error: `body is required (max ${CANNED_BODY_MAX} characters)` };
    return { title, body: text };
  }

  router.post('/', ...guard, handler('Create canned response', async (req, res) => {
    const scope = req.body?.scope === 'shared' ? 'shared' : req.body?.scope === 'personal' || req.body?.scope === undefined ? 'personal' : null;
    if (!scope) return fail(res, 400, "scope must be 'shared' or 'personal'");
    if (scope === 'shared' && !isAdmin(req.user)) return fail(res, 403, 'Only administrators can create shared responses');
    const v = validate(req.body);
    if (v.error) return fail(res, 400, v.error);

    const userId = userIdOf(req);
    const inserted = await pool.query(
      `INSERT INTO canned_responses (tenant_id, title, body, scope, owner_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, title, body, scope, owner_id, created_at, updated_at`,
      [tenantOf(req), v.title, v.body, scope, scope === 'personal' ? userId : null, userId]
    );
    ok(res, { ...toDto(inserted.rows[0], req), unknownPlaceholders: unknownPlaceholders(v.body) }, { status: 201, message: 'Response created' });
  }));

  async function loadManageable(req, res) {
    if (!UUID_RE.test(req.params.id)) { fail(res, 404, 'Response not found'); return null; }
    const found = await pool.query(
      `SELECT id, title, body, scope, owner_id, created_at, updated_at FROM canned_responses
        WHERE id = $1 AND tenant_id = $2 AND (scope = 'shared' OR owner_id = $3)`,
      [req.params.id, tenantOf(req), userIdOf(req)]
    );
    if (found.rows.length === 0) { fail(res, 404, 'Response not found'); return null; }
    const row = found.rows[0];
    if (!toDto(row, req).canManage) { fail(res, 403, 'Only administrators can change shared responses'); return null; }
    return row;
  }

  router.put('/:id', ...guard, handler('Update canned response', async (req, res) => {
    const row = await loadManageable(req, res);
    if (!row) return;
    const v = validate(req.body, { partial: true });
    if (v.error) return fail(res, 400, v.error);
    const updated = await pool.query(
      `UPDATE canned_responses SET title = COALESCE($3, title), body = COALESCE($4, body), updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2
        RETURNING id, title, body, scope, owner_id, created_at, updated_at`,
      [row.id, tenantOf(req), v.title ?? null, v.body ?? null]
    );
    ok(res, { ...toDto(updated.rows[0], req), unknownPlaceholders: unknownPlaceholders(updated.rows[0].body) }, { message: 'Response updated' });
  }));

  router.delete('/:id', ...guard, handler('Delete canned response', async (req, res) => {
    const row = await loadManageable(req, res);
    if (!row) return;
    await pool.query('DELETE FROM canned_responses WHERE id = $1 AND tenant_id = $2', [row.id, tenantOf(req)]);
    ok(res, { id: row.id }, { message: 'Response deleted' });
  }));

  router.post('/:id/render', ...guard, handler('Render canned response', async (req, res) => {
    if (!UUID_RE.test(req.params.id)) return fail(res, 404, 'Response not found');
    const ticketId = cleanText(req.body?.ticketId, 50);
    if (!ticketId) return fail(res, 400, 'ticketId is required');
    const tenantId = tenantOf(req);
    const userId = userIdOf(req);

    const response = await pool.query(
      `SELECT body FROM canned_responses WHERE id = $1 AND tenant_id = $2 AND (scope = 'shared' OR owner_id = $3)`,
      [req.params.id, tenantId, userId]
    );
    if (response.rows.length === 0) return fail(res, 404, 'Response not found');

    const ticket = await pool.query(
      `SELECT t.id, t.title, t.status::text AS status, t.priority::text AS priority, t.requester_name, t.requester_email,
              creator.name AS creator_name, creator.email AS creator_email, assignee.name AS assignee_name,
              (SELECT name FROM tenants WHERE id = t.tenant_id) AS tenant_name
         FROM tickets t
         LEFT JOIN users creator ON creator.id = t.created_by
         LEFT JOIN users assignee ON assignee.id = t.assigned_to
        WHERE t.id = $1 AND t.tenant_id = $2`,
      [ticketId, tenantId]
    );
    if (ticket.rows.length === 0) return fail(res, 404, 'Ticket not found');
    const agent = await pool.query('SELECT name, email FROM users WHERE id = $1', [userId]);

    const context = buildRenderContext({ ticket: ticket.rows[0], agent: agent.rows[0] || { email: req.user?.email }, tenantName: ticket.rows[0].tenant_name });
    ok(res, { text: renderCannedBody(response.rows[0].body, context) });
  }));

  return router;
}
