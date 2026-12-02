import express from 'express';
import cors from 'cors';
import { createRequire } from 'module';
import { authenticateToken } from '../shared/auth.js';
import roles from '../../shared/roles.cjs';

// Roles (docs/guides/ROLES.md): boards are an internal tool. Staff (agent+) use boards and move tickets on them;
// creating / editing / deleting boards and columns is configuration (tenant_admin+). Customers have no access.
const { requireStaff, requireAdmin: requireAdminRole } = roles;
import { createDatabasePool } from '../shared/database.js';
import { ticketBoardSync } from '../../shared/ticket-board-sync.js';
import {
  COLUMN_STATUSES, DONE_STATUSES, DONE_WINDOW_DAYS, UUID_RE,
  columnForStatus, orderCards, insertCard, wipMessage, exceedsWip, validateColumn, normalizeWip,
  planAssignments, parseStatusFilter, MAX_ASSIGN_BATCH, describeTicketMove,
} from './lib/board-logic.js';
import { likePattern } from '../../shared/list-query.js';
import { createErrorHandler, uuidParams, text, isoDate, checkValue, LIMITS } from '../../shared/validate.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const { serviceUrl } = require('../../shared/service-registry.cjs');

const app = express();
const port = process.env.PORT || 3020;

// Initialize database pool
const pool = createDatabasePool();

// Middleware
app.use(cors());
app.use(express.json());
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'board-service');
app.use(metricsMiddleware);

const TICKETS_BOARD = 'Tickets Board';
const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const STATUS_LABELS = {
  open: 'Open', in_progress: 'In progress', waiting: 'Waiting for customer', resolved: 'Resolved', closed: 'Closed', cancelled: 'Cancelled',
};

/** An error with a message that is safe (and written) for the person using the board. */
class BoardError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (res, error, fallback) => {
  if (error instanceof BoardError) return res.status(error.status).json({ success: false, error: error.message });
  console.error(fallback, error);
  return res.status(500).json({ success: false, error: fallback });
};

// Ids in the URL: boards, columns and (standalone) cards are uuids. A malformed id is "not found", not a server error.
for (const name of ['id', 'boardId', 'columnId']) {
  app.param(name, (req, res, next, value) => {
    if (value === 'statuses' || UUID_RE.test(value)) return next();
    return res.status(404).json({ success: false, error: 'Board not found' });
  });
}

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'board-service',
    timestamp: new Date().toISOString()
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Changes a ticket the same way the ticket page does: through ticket-service with the caller's own token. That is what
 * records the ticket history, notifies the requester and assignee, starts workflow triggers, pushes the live update to
 * everyone looking at the ticket or the board and lets the SLA clock pause / resume. (The board used to write the status
 * column directly, which skipped all of that.)
 */
async function callTicketService(req, method, path, body) {
  const headers = { 'Content-Type': 'application/json', Authorization: req.headers.authorization || '' };
  if (req.headers['x-tenant-id']) headers['x-tenant-id'] = req.headers['x-tenant-id'];
  let response;
  try {
    response = await fetch(`${serviceUrl('ticket')}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    console.error('Ticket service unreachable:', error.message);
    throw new BoardError(503, "The ticket service isn't reachable right now. Nothing was changed. Try again in a moment.");
  }
  const json = await response.json().catch(() => null);
  if (response.ok) return json?.data ?? json;
  const detail = json?.error || json?.message;
  if (response.status === 403) throw new BoardError(403, "You don't have permission to change this ticket.");
  if (response.status === 404) throw new BoardError(404, 'That ticket no longer exists. The board has been refreshed.');
  if (response.status === 401) throw new BoardError(401, 'Your session has ended. Sign in again to continue.');
  if (response.status === 429) throw new BoardError(429, detail || 'Your plan limit has been reached.');
  if (response.status >= 400 && response.status < 500 && detail) throw new BoardError(response.status, detail);
  throw new BoardError(502, "The change didn't go through, so nothing was changed. Try again in a moment.");
}

async function assertAssignee(tenantId, userId) {
  if (userId === null || userId === undefined || userId === '') return null;
  if (typeof userId !== 'string' || !UUID_RE.test(userId)) throw new BoardError(400, 'Choose an assignee from the list.');
  const r = await pool.query(
    `SELECT 1 FROM tenant_memberships tm JOIN users u ON u.id = tm.user_id
      WHERE tm.tenant_id = $1 AND tm.user_id = $2 AND u.is_active = true AND tm.is_active IS NOT FALSE LIMIT 1`,
    [tenantId, userId]
  );
  if (r.rows.length === 0) throw new BoardError(400, 'That person is not an active member of this workspace.');
  return userId;
}

/** Boards fill themselves from tickets when they have filter criteria; the Tickets Board shows everything. */
const hasFilterCriteria = (board) => {
  const fc = board.settings?.filter_criteria;
  return Boolean(fc) && Object.keys(fc).some((k) => Array.isArray(fc[k]) && fc[k].length > 0);
};
const isManualBoard = (board) => board.name !== TICKETS_BOARD && !hasFilterCriteria(board);

/** WHERE conditions (on alias `t`) of the tickets a board shows. */
function ticketScope(board, tenantId) {
  const conditions = ['t.tenant_id = $1'];
  const params = [tenantId];
  const add = (sql, value) => { params.push(value); conditions.push(sql.replace('?', `$${params.length}`)); };
  if (hasFilterCriteria(board)) {
    const fc = board.settings.filter_criteria;
    if (fc.categories?.length > 0) add('t.category = ANY(?)', fc.categories);
    if (fc.priorities?.length > 0) add('t.priority::text = ANY(?)', fc.priorities);
    if (fc.tags?.length > 0) add('t.tags && ?', fc.tags);
    if (fc.assignees?.length > 0) add('t.assigned_to = ANY(?::uuid[])', fc.assignees);
  } else if (board.name !== TICKETS_BOARD) {
    add('EXISTS (SELECT 1 FROM ticket_board_assignments tba WHERE tba.ticket_id = t.id AND tba.board_id = ?)', board.id);
  }
  return { conditions, params };
}

/**
 * A board with its columns and cards, built from the live tickets (nothing to sync). Each ticket is in exactly one column
 * (see columnForStatus). Finished tickets older than DONE_WINDOW_DAYS stay out of the way unless `allDone` is set;
 * `hiddenCount` of the column says how many.
 */
async function loadBoardData(boardId, tenantId, { allDone = false } = {}) {
  const boardResult = await pool.query('SELECT * FROM boards WHERE id = $1 AND tenant_id = $2', [boardId, tenantId]);
  if (boardResult.rows.length === 0) return null;
  const board = boardResult.rows[0];

  const columns = (await pool.query(
    'SELECT id, name, position, wip_limit, color, mapped_status FROM board_columns WHERE board_id = $1 ORDER BY position',
    [boardId]
  )).rows;

  const { conditions, params } = ticketScope(board, tenantId);
  const recent = [...params, DONE_STATUSES, String(DONE_WINDOW_DAYS)];
  const doneIdx = params.length + 1;
  const windowClause = `(t.status::text <> ALL($${doneIdx}) OR COALESCE(t.resolved_at, t.updated_at) >= NOW() - ($${doneIdx + 1} || ' days')::interval)`;

  const posParams = [...(allDone ? params : recent), boardId];
  const ticketsResult = await pool.query(`
    SELECT t.id, t.title, t.description, t.status::text AS status, t.priority::text AS priority, t.category,
           t.assigned_to, t.due_date, t.created_at, t.updated_at, t.tags,
           t.sla_due_at, t.sla_paused, t.sla_breached,
           u.name AS assignee_name, u.email AS assignee_email, p.position AS saved_position
    FROM tickets t
    LEFT JOIN users u ON t.assigned_to = u.id
    LEFT JOIN board_card_positions p ON p.ticket_id = t.id AND p.board_id = $${posParams.length}
    WHERE ${conditions.join(' AND ')}${allDone ? '' : ` AND ${windowClause}`}
    ORDER BY
      CASE t.priority
        WHEN 'critical' THEN 1
        WHEN 'high' THEN 2
        WHEN 'medium' THEN 3
        WHEN 'low' THEN 4
      END,
      t.created_at DESC
  `, posParams);

  const hiddenByColumn = new Map();
  if (!allDone) {
    const hidden = await pool.query(`
      SELECT t.status::text AS status, COUNT(*)::int AS n FROM tickets t
      WHERE ${conditions.join(' AND ')} AND NOT ${windowClause} GROUP BY t.status
    `, recent);
    for (const row of hidden.rows) {
      const col = columnForStatus(columns, row.status);
      if (col) hiddenByColumn.set(col.id, (hiddenByColumn.get(col.id) || 0) + row.n);
    }
  }

  // Standalone cards (created with POST /boards/:boardId/columns/:columnId/cards, not backed by a ticket)
  const standalone = await pool.query(`
    SELECT bc.id, bc.column_id, bc.title, bc.description, bc.assignee_id, bc.priority, bc.due_date,
           bc.position, bc.created_at, bc.updated_at, u.name AS assignee_name
    FROM board_cards bc
    LEFT JOIN users u ON u.id = bc.assignee_id
    WHERE bc.board_id = $1 AND bc.ticket_id IS NULL
    ORDER BY bc.position, bc.created_at
  `, [boardId]);

  const byColumn = new Map(columns.map((c) => [c.id, []]));
  let unplacedCount = 0;
  const unplacedStatuses = new Set();
  for (const t of ticketsResult.rows) {
    const col = columnForStatus(columns, t.status);
    if (!col) {
      unplacedCount += 1;
      unplacedStatuses.add(t.status);
      continue;
    }
    byColumn.get(col.id).push({
      id: t.id,
      title: t.title,
      description: t.description,
      assignee_id: t.assigned_to,
      assignee_name: t.assignee_name,
      priority: t.priority,
      category: t.category,
      due_date: t.due_date,
      tags: t.tags || [],
      ticket_id: t.id,
      status: t.status,
      sla_due_at: t.sla_due_at,
      sla_paused: Boolean(t.sla_paused),
      sla_breached: Boolean(t.sla_breached),
      position: t.saved_position,
      created_at: t.created_at,
      updated_at: t.updated_at,
    });
  }
  for (const c of standalone.rows) {
    if (!byColumn.has(c.column_id)) continue;
    byColumn.get(c.column_id).push({
      id: c.id,
      title: c.title,
      description: c.description,
      assignee_id: c.assignee_id,
      assignee_name: c.assignee_name,
      priority: c.priority,
      category: null,
      due_date: c.due_date,
      tags: [],
      ticket_id: null,
      status: null,
      sla_due_at: null,
      sla_paused: false,
      sla_breached: false,
      position: c.position,
      created_at: c.created_at,
      updated_at: c.updated_at,
    });
  }

  return {
    board,
    columns: columns.map((col) => ({
      id: col.id,
      name: col.name,
      position: col.position,
      wipLimit: col.wip_limit,
      color: col.color || '#6B7280',
      mappedStatus: col.mapped_status,
      hiddenCount: hiddenByColumn.get(col.id) || 0,
      cards: orderCards(byColumn.get(col.id)).map((card, idx) => ({ ...card, position: idx })),
    })),
    unplacedCount,
    unplacedStatuses: [...unplacedStatuses],
    windowDays: DONE_WINDOW_DAYS,
  };
}

/** Saves the order of one column: ticket cards in board_card_positions, standalone cards in board_cards.position. */
async function saveColumnOrder(client, boardId, cards) {
  const ticketIds = [];
  const ticketPos = [];
  const cardIds = [];
  const cardPos = [];
  cards.forEach((card, index) => {
    if (card.ticket_id) { ticketIds.push(card.id); ticketPos.push(index); } else { cardIds.push(card.id); cardPos.push(index); }
  });
  if (ticketIds.length > 0) {
    await client.query(`
      INSERT INTO board_card_positions (board_id, ticket_id, position)
      SELECT $1, v.id, v.pos FROM unnest($2::text[], $3::int[]) AS v(id, pos)
      ON CONFLICT (board_id, ticket_id) DO UPDATE SET position = EXCLUDED.position
    `, [boardId, ticketIds, ticketPos]);
  }
  if (cardIds.length > 0) {
    await client.query(`
      UPDATE board_cards SET position = v.pos
      FROM unnest($1::uuid[], $2::int[]) AS v(id, pos)
      WHERE board_cards.id = v.id AND board_cards.board_id = $3
    `, [cardIds, cardPos, boardId]);
  }
}

/** The system Tickets Board exists for every workspace that opens boards (it is created with the first ticket otherwise). */
async function ensureTicketsBoard(tenantId, userId) {
  try {
    await ticketBoardSync.getOrCreateTicketsBoard(tenantId, userId);
  } catch (error) {
    console.error('Could not ensure the Tickets Board:', error.message);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading boards
// ---------------------------------------------------------------------------------------------------------------------

// Get filter options (categories, priorities, etc.) for board creation
app.get('/api/boards/filter-options', authenticateToken, requireStaff, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;

    // Get distinct categories from tickets
    const categoriesResult = await pool.query(`
      SELECT DISTINCT category FROM tickets
      WHERE tenant_id = $1 AND category IS NOT NULL AND category != ''
      ORDER BY category
    `, [tenantId]);

    // Get distinct tags
    const tagsResult = await pool.query(`
      SELECT DISTINCT unnest(tags) as tag FROM tickets
      WHERE tenant_id = $1 AND array_length(tags, 1) > 0
      ORDER BY tag
      LIMIT 50
    `, [tenantId]);

    // Get agents/assignees
    const assigneesResult = await pool.query(`
      SELECT DISTINCT u.id, u.name, u.email
      FROM users u
      INNER JOIN tenant_memberships tm ON u.id = tm.user_id
      WHERE tm.tenant_id = $1 AND tm.role IN ('agent', 'tenant_admin', 'global_admin')
        AND u.is_active = true AND tm.is_active IS NOT FALSE
      ORDER BY u.name
    `, [tenantId]);

    res.json({
      success: true,
      data: {
        categories: categoriesResult.rows.map(r => r.category),
        priorities: PRIORITIES,
        tags: tagsResult.rows.map(r => r.tag),
        assignees: assigneesResult.rows
      }
    });
  } catch (error) {
    fail(res, error, 'Failed to fetch filter options');
  }
});

// Get all boards for a tenant
app.get('/api/boards', authenticateToken, requireStaff, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    await ensureTicketsBoard(tenantId, req.user.userId);

    const result = await pool.query(`
      SELECT b.*,
             COUNT(DISTINCT c.id) as column_count
      FROM boards b
      LEFT JOIN board_columns c ON b.id = c.board_id
      WHERE b.tenant_id = $1
      GROUP BY b.id
      ORDER BY (b.name = 'Tickets Board') DESC, b.created_at ASC
    `, [tenantId]);

    // Ticket counts use the same rules as the board itself (filter criteria, manual assignments, or everything)
    const boardsWithCounts = await Promise.all(result.rows.map(async (board) => {
      const { conditions, params } = ticketScope(board, tenantId);
      const countResult = await pool.query(`SELECT COUNT(*)::int AS n FROM tickets t WHERE ${conditions.join(' AND ')}`, params);
      return {
        id: board.id,
        name: board.name,
        description: board.description,
        settings: board.settings || {},
        createdAt: board.created_at,
        updatedAt: board.updated_at,
        columnCount: parseInt(board.column_count) || 0,
        ticketCount: countResult.rows[0].n,
        isSystem: board.name === TICKETS_BOARD,
        isManual: isManualBoard(board),
      };
    }));

    res.json({
      success: true,
      data: boardsWithCounts
    });
  } catch (error) {
    fail(res, error, 'Failed to fetch boards');
  }
});

// Get board with columns and tickets (direct query - no sync needed!)
// `statuses` is a literal sub-resource registered further down: let it fall through instead of being
// captured as a board id (it used to be unreachable).
app.get('/api/boards/:id', (req, res, next) => (req.params.id === 'statuses' ? next('route') : next()), authenticateToken, requireStaff, async (req, res) => {
  try {
    const data = await loadBoardData(req.params.id, req.user.tenantId, { allDone: req.query.done === 'all' });
    if (!data) return res.status(404).json({ success: false, error: 'Board not found' });
    const { board, columns, unplacedCount, unplacedStatuses, windowDays } = data;
    res.json({
      success: true,
      data: {
        id: board.id,
        name: board.name,
        description: board.description,
        settings: board.settings,
        isSystem: board.name === TICKETS_BOARD,
        isManual: isManualBoard(board),
        columns,
        unplacedCount,
        unplacedStatuses,
        windowDays,
      }
    });
  } catch (error) {
    fail(res, error, 'Failed to fetch board');
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Boards and columns (configuration: admins)
// ---------------------------------------------------------------------------------------------------------------------

const boardNameTaken = async (tenantId, name, exceptId = null) => {
  const r = await pool.query(
    'SELECT 1 FROM boards WHERE tenant_id = $1 AND LOWER(name) = LOWER($2) AND ($3::uuid IS NULL OR id <> $3) LIMIT 1',
    [tenantId, name.trim(), exceptId]
  );
  return r.rows.length > 0;
};

const cleanFilterCriteria = (fc) => ({
  categories: fc.categories || [],
  priorities: fc.priorities || [],
  tags: fc.tags || [],
  assignees: fc.assignees || [],
  auto_sync: fc.auto_sync !== false // default true
});

// Shape checks the handlers below share: free text (descriptions) and calendar dates. Both answer 400 themselves.
const descriptionRule = text({ max: LIMITS.long, multiline: true, required: false, nullable: true, min: 0, label: 'Description' });
const dueDateRule = isoDate({ required: false, nullable: true, label: 'Due date' });
function checkDescription(res, value) { return value === undefined || checkValue(res, descriptionRule, value, 'description').ok; }
function checkDueDate(res, value) { return value === undefined || checkValue(res, dueDateRule, value, 'due_date').ok; }

// Create new board with optional filter criteria
app.post('/api/boards', authenticateToken, requireAdminRole, async (req, res) => {
  try {
    const { name, description, columns = [], filter_criteria } = req.body;
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;

    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ success: false, error: 'Give the board a name.' });
    }
    if (name.trim().length > 100) {
      return res.status(400).json({ success: false, error: 'Board names can be at most 100 characters.' });
    }
    if (!checkDescription(res, description)) return;
    if (await boardNameTaken(tenantId, name)) {
      return res.status(409).json({ success: false, error: `There is already a board called "${name.trim()}". Choose another name.` });
    }

    // Build settings object with filter criteria
    const settings = {};
    if (filter_criteria) settings.filter_criteria = cleanFilterCriteria(filter_criteria);

    // Create default columns with status mapping and colors
    const defaultColumns = Array.isArray(columns) && columns.length > 0 ? columns : [
      { name: 'To Do', position: 0, mapped_status: 'open', color: '#6B7280' },
      { name: 'In Progress', position: 1, mapped_status: 'in_progress', color: '#3B82F6' },
      { name: 'Waiting', position: 2, mapped_status: 'waiting', color: '#F59E0B' },
      { name: 'Done', position: 3, mapped_status: 'resolved', color: '#10B981' }
    ];
    for (const column of defaultColumns) {
      const problem = validateColumn(column);
      if (problem) return res.status(400).json({ success: false, error: problem });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const boardResult = await client.query(`
        INSERT INTO boards (name, description, settings, tenant_id, created_by, updated_by)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING *
      `, [name.trim(), description, JSON.stringify(settings), tenantId, userId, userId]);

      const boardId = boardResult.rows[0].id;

      // `position` is NOT NULL and unique per board: the order of the list decides it
      for (const [index, column] of defaultColumns.entries()) {
        await client.query(`
          INSERT INTO board_columns (board_id, name, position, wip_limit, mapped_status, color)
          VALUES ($1, $2, $3, $4, $5, $6)
        `, [boardId, column.name.trim(), index, normalizeWip(column.wipLimit) ?? null, column.mapped_status || 'open', column.color || '#6B7280']);
      }

      await client.query('COMMIT');

      res.status(201).json({
        success: true,
        data: boardResult.rows[0],
        message: 'Board created successfully'
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    fail(res, error, 'Failed to create board');
  }
});

// Update board name / description / filter criteria (the UI calls PUT /api/boards/:id)
app.put('/api/boards/:id', authenticateToken, requireAdminRole, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    const { name, description, filter_criteria } = req.body;

    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) {
      return res.status(400).json({ success: false, error: 'Board name cannot be empty' });
    }
    if (name !== undefined && name.trim().length > 100) {
      return res.status(400).json({ success: false, error: 'Board names can be at most 100 characters.' });
    }
    if (!checkDescription(res, description)) return;

    const existing = await pool.query(
      'SELECT id, name, settings FROM boards WHERE id = $1 AND tenant_id = $2',
      [id, tenantId]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Board not found' });
    }
    if (existing.rows[0].name === TICKETS_BOARD && name !== undefined && name.trim() !== TICKETS_BOARD) {
      return res.status(400).json({ success: false, error: 'The Tickets Board is a system board and cannot be renamed' });
    }
    if (name !== undefined && await boardNameTaken(tenantId, name, id)) {
      return res.status(409).json({ success: false, error: `There is already a board called "${name.trim()}". Choose another name.` });
    }

    let settings = existing.rows[0].settings || {};
    if (filter_criteria) settings = { ...settings, filter_criteria: cleanFilterCriteria(filter_criteria) };

    const result = await pool.query(`
      UPDATE boards
      SET name = COALESCE($1, name),
          description = COALESCE($2, description),
          settings = $3,
          updated_by = $4,
          updated_at = NOW()
      WHERE id = $5 AND tenant_id = $6
      RETURNING *
    `, [name !== undefined ? name.trim() : null, description ?? null, JSON.stringify(settings), req.user.userId, id, tenantId]);

    res.json({ success: true, data: result.rows[0], message: 'Board updated successfully' });
  } catch (error) {
    fail(res, error, 'Failed to update board');
  }
});

// Add column to board
app.post('/api/boards/:boardId/columns', authenticateToken, requireAdminRole, async (req, res) => {
  try {
    const { boardId } = req.params;
    const { name, mapped_status, color, wipLimit } = req.body;
    const tenantId = req.user.tenantId;

    const problem = validateColumn(req.body);
    if (problem) return res.status(400).json({ success: false, error: problem });

    // Verify board belongs to tenant
    const boardCheck = await pool.query('SELECT id FROM boards WHERE id = $1 AND tenant_id = $2', [boardId, tenantId]);
    if (boardCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Board not found' });
    }
    const dup = await pool.query('SELECT 1 FROM board_columns WHERE board_id = $1 AND LOWER(name) = LOWER($2)', [boardId, name.trim()]);
    if (dup.rows.length > 0) {
      return res.status(409).json({ success: false, error: `This board already has a column called "${name.trim()}".` });
    }

    // Next position
    const posResult = await pool.query('SELECT COALESCE(MAX(position), -1) + 1 as next_pos FROM board_columns WHERE board_id = $1', [boardId]);

    const result = await pool.query(`
      INSERT INTO board_columns (board_id, name, position, wip_limit, mapped_status, color)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [boardId, name.trim(), posResult.rows[0].next_pos, normalizeWip(wipLimit) ?? null, mapped_status || 'open', color || '#6B7280']);

    res.status(201).json({
      success: true,
      data: result.rows[0],
      message: 'Column added successfully'
    });
  } catch (error) {
    fail(res, error, 'Failed to add column');
  }
});

// Reorder the columns of a board: body { columnIds: [...] } lists ALL columns of the board in the new order
app.put('/api/boards/:boardId/column-order', authenticateToken, requireAdminRole, async (req, res) => {
  const client = await pool.connect();
  try {
    const { boardId } = req.params;
    const tenantId = req.user.tenantId;
    const ids = req.body?.columnIds;
    const board = await pool.query('SELECT id FROM boards WHERE id = $1 AND tenant_id = $2', [boardId, tenantId]);
    if (board.rows.length === 0) return res.status(404).json({ success: false, error: 'Board not found' });

    const current = (await pool.query('SELECT id FROM board_columns WHERE board_id = $1', [boardId])).rows.map((r) => r.id);
    if (!Array.isArray(ids) || ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((id) => current.includes(id))) {
      return res.status(400).json({ success: false, error: 'List every column of the board exactly once.' });
    }

    await client.query('BEGIN');
    // (board_id, position) is unique: park the positions out of the way first
    await client.query('UPDATE board_columns SET position = position + 1000 WHERE board_id = $1', [boardId]);
    for (const [index, id] of ids.entries()) {
      await client.query('UPDATE board_columns SET position = $1, updated_at = NOW() WHERE id = $2 AND board_id = $3', [index, id, boardId]);
    }
    await client.query('COMMIT');
    res.json({ success: true, message: 'Column order saved' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    fail(res, error, 'Failed to reorder columns');
  } finally {
    client.release();
  }
});

// Update column (name, color, mapped_status, wipLimit). An empty / 0 wipLimit removes the limit.
app.put('/api/boards/columns/:columnId', authenticateToken, requireAdminRole, async (req, res) => {
  try {
    const { columnId } = req.params;
    const { name, color, mapped_status } = req.body;
    const tenantId = req.user.tenantId;

    const problem = validateColumn(req.body, { partial: true });
    if (problem) return res.status(400).json({ success: false, error: problem });

    // Verify column belongs to a board in this tenant
    const columnCheck = await pool.query(`
      SELECT c.id, c.board_id, c.mapped_status FROM board_columns c
      JOIN boards b ON c.board_id = b.id
      WHERE c.id = $1 AND b.tenant_id = $2
    `, [columnId, tenantId]);
    if (columnCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Column not found' });
    }
    const boardId = columnCheck.rows[0].board_id;
    if (name !== undefined) {
      const dup = await pool.query('SELECT 1 FROM board_columns WHERE board_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3', [boardId, name.trim(), columnId]);
      if (dup.rows.length > 0) return res.status(409).json({ success: false, error: `This board already has a column called "${name.trim()}".` });
    }

    // Changing the status can leave tickets without a column: refuse that instead of hiding them
    if (mapped_status !== undefined && mapped_status !== columnCheck.rows[0].mapped_status) {
      const before = await loadBoardData(boardId, tenantId, { allDone: true });
      const after = before.columns.map((c) => ({ id: c.id, mapped_status: c.id === columnId ? mapped_status : c.mappedStatus }));
      const stranded = before.columns.flatMap((c) => c.cards.filter((card) => card.status && !columnForStatus(after, card.status)));
      if (stranded.length > before.unplacedCount) {
        const n = stranded.length - before.unplacedCount;
        return res.status(409).json({
          success: false,
          error: `${n} ${n === 1 ? 'ticket' : 'tickets'} would no longer have a column on this board. Map another column to the same status first.`,
        });
      }
    }

    const wip = normalizeWip(req.body.wipLimit);
    const result = await pool.query(`
      UPDATE board_columns
      SET name = COALESCE($1, name),
          color = COALESCE($2, color),
          mapped_status = COALESCE($3, mapped_status),
          wip_limit = CASE WHEN $4::boolean THEN $5::int ELSE wip_limit END,
          updated_at = NOW()
      WHERE id = $6
      RETURNING *
    `, [name !== undefined ? name.trim() : null, color ?? null, mapped_status ?? null, wip !== undefined, wip ?? null, columnId]);

    res.json({
      success: true,
      data: result.rows[0],
      message: 'Column updated successfully'
    });
  } catch (error) {
    fail(res, error, 'Failed to update column');
  }
});

// Delete column. A column that still holds cards, or that is the only one showing some tickets, is not deleted.
app.delete('/api/boards/columns/:columnId', authenticateToken, requireAdminRole, async (req, res) => {
  try {
    const { columnId } = req.params;
    const tenantId = req.user.tenantId;

    const columnCheck = await pool.query(`
      SELECT c.id, c.name, c.board_id FROM board_columns c
      JOIN boards b ON c.board_id = b.id
      WHERE c.id = $1 AND b.tenant_id = $2
    `, [columnId, tenantId]);
    if (columnCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Column not found' });
    }
    const { name, board_id: boardId } = columnCheck.rows[0];

    const data = await loadBoardData(boardId, tenantId, { allDone: true });
    if (data.columns.length <= 1) {
      return res.status(409).json({ success: false, error: 'A board needs at least one column.' });
    }
    const column = data.columns.find((c) => c.id === columnId);
    const own = column.cards.filter((card) => !card.ticket_id);
    if (own.length > 0) {
      return res.status(409).json({ success: false, error: `"${name}" still has ${own.length} ${own.length === 1 ? 'card' : 'cards'}. Move or delete them first.` });
    }
    const rest = data.columns.filter((c) => c.id !== columnId).map((c) => ({ id: c.id, mapped_status: c.mappedStatus }));
    const stranded = column.cards.filter((card) => card.status && !columnForStatus(rest, card.status));
    if (stranded.length > 0) {
      const status = STATUS_LABELS[stranded[0].status] || stranded[0].status;
      return res.status(409).json({
        success: false,
        error: `${stranded.length} ${stranded.length === 1 ? 'ticket' : 'tickets'} (${status}) would disappear from this board, because no other column shows that status. Map another column to it first.`,
      });
    }

    await pool.query('DELETE FROM board_columns WHERE id = $1', [columnId]);

    res.json({
      success: true,
      message: `Column "${name}" deleted successfully`
    });
  } catch (error) {
    fail(res, error, 'Failed to delete column');
  }
});

// Get available ticket statuses
app.get('/api/boards/statuses', authenticateToken, requireStaff, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;

    // Get all unique statuses from tickets
    const result = await pool.query(`
      SELECT DISTINCT status FROM tickets WHERE tenant_id = $1 ORDER BY status
    `, [tenantId]);

    // Default statuses with suggested colors
    const statusColors = {
      'open': { label: 'Open', color: '#6B7280', description: 'New tickets' },
      'in_progress': { label: 'In progress', color: '#3B82F6', description: 'Being worked on' },
      'waiting': { label: 'Waiting for customer', color: '#F59E0B', description: 'Waiting for the requester to answer' },
      'resolved': { label: 'Resolved', color: '#10B981', description: 'Completed successfully' },
      'closed': { label: 'Closed', color: '#059669', description: 'Closed (no action needed)' },
      'cancelled': { label: 'Cancelled', color: '#9CA3AF', description: 'Cancelled, no work needed' }
    };

    res.json({
      success: true,
      data: {
        statuses: result.rows.map(r => r.status),
        columnStatuses: COLUMN_STATUSES,
        statusDetails: statusColors
      }
    });
  } catch (error) {
    fail(res, error, 'Failed to fetch statuses');
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Tickets on boards
// ---------------------------------------------------------------------------------------------------------------------

// Assign ticket to board manually
app.post('/api/boards/:boardId/assign-ticket', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { boardId } = req.params;
    const { ticketId } = req.body;
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;

    if (!ticketId) {
      return res.status(400).json({ success: false, error: 'Choose a ticket to add.' });
    }

    const boardCheck = await pool.query('SELECT * FROM boards WHERE id = $1 AND tenant_id = $2', [boardId, tenantId]);
    if (boardCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Board not found' });
    }
    if (!isManualBoard(boardCheck.rows[0])) {
      return res.status(400).json({ success: false, error: 'This board fills itself from tickets, so there is nothing to add by hand.' });
    }

    const ticketCheck = await pool.query('SELECT id, title FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId]);
    if (ticketCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }

    // Create assignment (ignore if already exists)
    await pool.query(`
      INSERT INTO ticket_board_assignments (ticket_id, board_id, assigned_by)
      VALUES ($1, $2, $3)
      ON CONFLICT (ticket_id, board_id) DO NOTHING
    `, [ticketId, boardId, userId]);

    res.json({
      success: true,
      message: `Ticket "${ticketCheck.rows[0].title}" added to "${boardCheck.rows[0].name}"`
    });
  } catch (error) {
    fail(res, error, 'Failed to add the ticket to the board');
  }
});

/**
 * The ticket picker of a board you fill by hand: tickets of this workspace to pull onto it. Filters: q (ticket number or
 * title), status (comma separated; empty = any), assignee (a user id or "unassigned"). Each row says where it would land,
 * whether it is already here, and which other boards show it (hand-filled boards it was added to, and filter boards it
 * matches; the Tickets Board shows everything, so it is not listed).
 */
app.get('/api/boards/:boardId/ticket-picker', authenticateToken, requireStaff, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const board = (await pool.query('SELECT * FROM boards WHERE id = $1 AND tenant_id = $2', [req.params.boardId, tenantId])).rows[0];
    if (!board) return res.status(404).json({ success: false, error: 'Board not found' });
    if (!isManualBoard(board)) {
      return res.status(400).json({ success: false, error: 'This board fills itself from tickets, so there is nothing to add by hand.' });
    }

    const statuses = parseStatusFilter(req.query.status);
    if (statuses === null) return res.status(400).json({ success: false, error: `Status must be one of: ${COLUMN_STATUSES.join(', ')}.` });
    const assignee = typeof req.query.assignee === 'string' ? req.query.assignee : '';
    if (assignee && assignee !== 'unassigned' && !UUID_RE.test(assignee)) {
      return res.status(400).json({ success: false, error: 'Choose an assignee from the list.' });
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 50);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    const params = [tenantId];
    const where = ['t.tenant_id = $1'];
    const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
    if (q) { params.push(likePattern(q)); where.push(`(t.id ILIKE $${params.length} OR t.title ILIKE $${params.length})`); }
    if (statuses.length > 0) add('t.status::text = ANY(?)', statuses);
    if (assignee === 'unassigned') where.push('t.assigned_to IS NULL');
    else if (assignee) add('t.assigned_to = ?::uuid', assignee);

    const total = (await pool.query(`SELECT COUNT(*)::int AS n FROM tickets t WHERE ${where.join(' AND ')}`, params)).rows[0].n;
    const boardParam = `$${params.length + 1}`;
    const rows = (await pool.query(`
      SELECT t.id, t.title, t.status::text AS status, t.priority::text AS priority, t.category, t.assigned_to, t.due_date,
             u.name AS assignee_name,
             EXISTS (SELECT 1 FROM ticket_board_assignments a WHERE a.ticket_id = t.id AND a.board_id = ${boardParam}) AS on_board,
             COALESCE((SELECT json_agg(json_build_object('id', b.id, 'name', b.name) ORDER BY b.name)
                         FROM ticket_board_assignments a JOIN boards b ON b.id = a.board_id
                        WHERE a.ticket_id = t.id AND a.board_id <> ${boardParam} AND b.tenant_id = $1), '[]'::json) AS other_boards
      FROM tickets t
      LEFT JOIN users u ON u.id = t.assigned_to
      WHERE ${where.join(' AND ')}
      ORDER BY t.updated_at DESC, t.id
      LIMIT ${limit} OFFSET ${offset}
    `, [...params, board.id])).rows;

    // Filter boards that show a ticket on their own
    const ids = rows.map((r) => r.id);
    const derived = new Map();
    if (ids.length > 0) {
      const filterBoards = (await pool.query('SELECT id, name, settings FROM boards WHERE tenant_id = $1 AND id <> $2 AND name <> $3', [tenantId, board.id, TICKETS_BOARD])).rows
        .filter(hasFilterCriteria);
      for (const fb of filterBoards) {
        const scope = ticketScope(fb, tenantId);
        const hit = await pool.query(`SELECT t.id FROM tickets t WHERE ${scope.conditions.join(' AND ')} AND t.id = ANY($${scope.params.length + 1})`, [...scope.params, ids]);
        for (const { id } of hit.rows) derived.set(id, [...(derived.get(id) || []), { id: fb.id, name: fb.name, kind: 'filtered' }]);
      }
    }

    const columns = (await pool.query('SELECT id, name, wip_limit, mapped_status FROM board_columns WHERE board_id = $1 ORDER BY position', [board.id])).rows;
    const counts = new Map();
    if (columns.length > 0) {
      const data = await loadBoardData(board.id, tenantId, { allDone: true });
      for (const c of data.columns) counts.set(c.id, c.cards.length);
    }

    res.json({
      success: true,
      data: {
        tickets: rows.map((r) => {
          const column = columnForStatus(columns, r.status);
          return {
            id: r.id,
            title: r.title,
            status: r.status,
            priority: r.priority,
            category: r.category,
            assignee_id: r.assigned_to,
            assignee_name: r.assignee_name,
            due_date: r.due_date,
            onThisBoard: r.on_board,
            otherBoards: [...r.other_boards.map((b) => ({ ...b, kind: 'custom' })), ...(derived.get(r.id) || [])],
            landsIn: column ? { id: column.id, name: column.name, full: Boolean(column.wip_limit) && (counts.get(column.id) || 0) >= column.wip_limit } : null,
          };
        }),
        total,
        limit,
        offset,
        hasMore: offset + rows.length < total,
      },
    });
  } catch (error) {
    fail(res, error, "The tickets couldn't be loaded.");
  }
});

// Add several tickets to a board you fill by hand (the ticket picker). Tickets that cannot be added are reported, not failed.
app.post('/api/boards/:boardId/assign-tickets', authenticateToken, requireStaff, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const ids = req.body?.ticketIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,50}$/.test(id))) {
      return res.status(400).json({ success: false, error: 'Choose at least one ticket to add.' });
    }
    if (ids.length > MAX_ASSIGN_BATCH) {
      return res.status(400).json({ success: false, error: `Add at most ${MAX_ASSIGN_BATCH} tickets at a time.` });
    }
    const ticketIds = [...new Set(ids)];

    const data = await loadBoardData(req.params.boardId, tenantId, { allDone: true });
    if (!data) return res.status(404).json({ success: false, error: 'Board not found' });
    if (!isManualBoard(data.board)) {
      return res.status(400).json({ success: false, error: 'This board fills itself from tickets, so there is nothing to add by hand.' });
    }

    // Only tickets of this workspace count; anything else is reported as gone (it never reveals other workspaces)
    const found = (await pool.query(
      'SELECT id, title, status::text AS status FROM tickets WHERE tenant_id = $1 AND id = ANY($2::text[])', [tenantId, ticketIds]
    )).rows;
    const byId = new Map(found.map((t) => [t.id, t]));
    const ordered = ticketIds.filter((id) => byId.has(id)).map((id) => byId.get(id));
    const onBoard = new Set(data.columns.flatMap((c) => c.cards.map((card) => card.id)));
    const assigned = (await pool.query('SELECT ticket_id FROM ticket_board_assignments WHERE board_id = $1 AND ticket_id = ANY($2::text[])', [data.board.id, ticketIds])).rows;
    for (const row of assigned) onBoard.add(row.ticket_id);

    const { add, skipped } = planAssignments({
      tickets: ordered,
      columns: data.columns.map((c) => ({ id: c.id, name: c.name, mapped_status: c.mappedStatus, wipLimit: c.wipLimit })),
      counts: new Map(data.columns.map((c) => [c.id, c.cards.length])),
      onBoard,
    });
    for (const id of ticketIds) {
      if (!byId.has(id)) skipped.push({ id, reason: 'not_found', message: 'That ticket no longer exists.' });
    }

    if (add.length > 0) {
      await pool.query(`
        INSERT INTO ticket_board_assignments (ticket_id, board_id, assigned_by)
        SELECT v.id, $1, $2 FROM unnest($3::text[]) AS v(id)
        ON CONFLICT (ticket_id, board_id) DO NOTHING
      `, [data.board.id, req.user.userId, add.map((a) => a.id)]);
    }

    const parts = [`${add.length} ${add.length === 1 ? 'ticket' : 'tickets'} added to "${data.board.name}"`];
    if (skipped.length > 0) parts.push(`${skipped.length} not added`);
    res.json({
      success: true,
      data: { added: add.map((a) => ({ id: a.id, column: a.columnName })), skipped },
      message: `${parts.join('. ')}.`,
    });
  } catch (error) {
    fail(res, error, "The tickets couldn't be added to the board.");
  }
});

// Remove ticket from board (manual assignment only)
app.delete('/api/boards/:boardId/tickets/:ticketId', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { boardId, ticketId } = req.params;
    const tenantId = req.user.tenantId;

    const boardCheck = await pool.query('SELECT id, name FROM boards WHERE id = $1 AND tenant_id = $2', [boardId, tenantId]);
    if (boardCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Board not found' });
    }

    const result = await pool.query(`
      DELETE FROM ticket_board_assignments
      WHERE ticket_id = $1 AND board_id = $2
      RETURNING *
    `, [ticketId, boardId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'This ticket was not added to this board by hand, so it cannot be removed here.' });
    }
    await pool.query('DELETE FROM board_card_positions WHERE ticket_id = $1 AND board_id = $2', [ticketId, boardId]);

    res.json({
      success: true,
      message: `Ticket removed from "${boardCheck.rows[0].name}"`
    });
  } catch (error) {
    fail(res, error, 'Failed to remove the ticket from the board');
  }
});

/**
 * Moves a card to a column of its board and/or to a place inside the column.
 *  - ticket card: when the ticket's status is not one the target column shows, the status is changed through
 *    ticket-service (history, notifications, SLA, live update); dropping it in a column that already shows its status
 *    (e.g. a closed ticket in "Done") only changes the order.
 *  - standalone card: only its column changes.
 * The order of the target column is saved for both kinds. A full column refuses new cards.
 */
async function moveCard(req, res, { boardId, cardId, columnId, position, beforeCardId }) {
  const tenantId = req.user.tenantId;
  if (!columnId) throw new BoardError(400, 'Choose the column to move the card to.');

  const data = await loadBoardData(boardId, tenantId, { allDone: true });
  if (!data) throw new BoardError(404, 'This board no longer exists.');
  const target = data.columns.find((c) => c.id === columnId);
  if (!target) throw new BoardError(404, 'That column no longer exists. The board has been refreshed.');

  const source = data.columns.find((c) => c.cards.some((card) => card.id === cardId));
  const card = source?.cards.find((c) => c.id === cardId);
  if (!card) throw new BoardError(404, 'That card is no longer on this board. It was probably moved or removed by someone else. The board has been refreshed.');

  const alreadyThere = source.id === target.id;
  if (exceedsWip({ wipLimit: target.wipLimit, count: target.cards.length, alreadyInColumn: alreadyThere })) {
    throw new BoardError(409, wipMessage(target.name, target.cards.length, target.wipLimit));
  }

  let ticket = null;
  if (card.ticket_id) {
    const columnsForLogic = data.columns.map((c) => ({ id: c.id, mapped_status: c.mappedStatus }));
    const shownIn = columnForStatus(columnsForLogic, card.status);
    if (!shownIn || shownIn.id !== target.id) {
      ticket = await callTicketService(req, 'PUT', `/tickets/${encodeURIComponent(card.ticket_id)}`, { status: target.mappedStatus });
    }
  } else if (!alreadyThere) {
    await pool.query('UPDATE board_cards SET column_id = $1, updated_at = NOW() WHERE id = $2 AND board_id = $3', [columnId, cardId, boardId]);
  }

  // Order of the target column: the cards as shown, the moved one inserted where it was dropped
  const ids = insertCard(target.cards.map((c) => c.id), cardId, { beforeId: beforeCardId, index: position });
  const byId = new Map([...target.cards, card].map((c) => [c.id, c]));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await saveColumnOrder(client, boardId, ids.map((id) => byId.get(id)));
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Saving the column order failed:', error.message);
  } finally {
    client.release();
  }

  return {
    id: cardId,
    ticket_id: card.ticket_id,
    title: card.title,
    status: ticket?.status ?? card.status,
    column_id: columnId,
    message: card.ticket_id && ticket ? `Moved to "${target.name}"` : `Card placed in "${target.name}"`,
  };
}

// Move ticket to different column (changes the ticket's status like the ticket page does)
app.patch('/api/boards/:boardId/tickets/:ticketId/move', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { boardId, ticketId } = req.params;
    const columnId = req.body.columnId || req.body.column_id;
    const position = Number.isInteger(req.body.position) ? req.body.position : null;
    const moved = await moveCard(req, res, { boardId, cardId: ticketId, columnId, position, beforeCardId: req.body.before_card_id ?? null });
    res.json({ success: true, data: moved, message: moved.message });
  } catch (error) {
    fail(res, error, "The card couldn't be moved. Nothing was changed.");
  }
});

// Move a card (the board UI's drag and drop). cardId is a ticket id for ticket cards, a uuid for standalone cards.
app.patch('/api/boards/:boardId/cards/:cardId/move', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { boardId, cardId } = req.params;
    const columnId = req.body.columnId || req.body.column_id; // the frontend sends column_id
    const position = Number.isInteger(req.body.position) ? req.body.position : null;
    const moved = await moveCard(req, res, { boardId, cardId, columnId, position, beforeCardId: req.body.before_card_id ?? null });
    res.json({
      success: true,
      data: { ...moved },
      message: moved.message,
    });
  } catch (error) {
    fail(res, error, "The card couldn't be moved. Nothing was changed.");
  }
});

// Create a card in a column. By default a board-only card; `as_ticket: true` creates a real ticket whose status is the
// column's status (and, on a board you fill by hand, adds it to the board).
app.post('/api/boards/:boardId/columns/:columnId/cards', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { boardId, columnId } = req.params;
    const { title, description, assignee_id, priority, due_date, as_ticket, category } = req.body;
    const tenantId = req.user.tenantId;

    if (typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ success: false, error: 'Give the card a title.' });
    }
    if (title.trim().length > 255) {
      return res.status(400).json({ success: false, error: 'Card titles can be at most 255 characters.' });
    }
    if (priority !== undefined && priority !== null && !PRIORITIES.includes(priority)) {
      return res.status(400).json({ success: false, error: `Priority must be one of: ${PRIORITIES.join(', ')}.` });
    }
    if (!checkDescription(res, description) || !checkDueDate(res, due_date)) return;
    const assigneeId = await assertAssignee(tenantId, assignee_id);

    const data = await loadBoardData(boardId, tenantId, { allDone: true });
    if (!data) return res.status(404).json({ success: false, error: 'Board not found' });
    const column = data.columns.find((c) => c.id === columnId);
    if (!column) return res.status(404).json({ success: false, error: 'Column not found' });

    if (exceedsWip({ wipLimit: column.wipLimit, count: column.cards.length, alreadyInColumn: false })) {
      return res.status(409).json({ success: false, error: wipMessage(column.name, column.cards.length, column.wipLimit) });
    }

    if (as_ticket) {
      const created = await callTicketService(req, 'POST', '/tickets', {
        title: title.trim(),
        description: (description && String(description).trim()) || title.trim(),
        category: category || 'General',
        priority: priority || 'medium',
        ...(assigneeId && { assignee_id: assigneeId }),
      });
      const ticketId = created?.id;
      if (!ticketId) throw new BoardError(502, "The ticket wasn't created. Try again in a moment.");
      if (column.mappedStatus && column.mappedStatus !== 'open') {
        await callTicketService(req, 'PUT', `/tickets/${encodeURIComponent(ticketId)}`, { status: column.mappedStatus });
      }
      if (isManualBoard(data.board)) {
        await pool.query(
          'INSERT INTO ticket_board_assignments (ticket_id, board_id, assigned_by) VALUES ($1, $2, $3) ON CONFLICT (ticket_id, board_id) DO NOTHING',
          [ticketId, boardId, req.user.userId]
        );
      }
      const after = await loadBoardData(boardId, tenantId, { allDone: true });
      const onBoard = after.columns.some((c) => c.cards.some((card) => card.id === ticketId));
      return res.status(201).json({
        success: true,
        data: { id: ticketId, ticket_id: ticketId, title: title.trim(), onBoard },
        message: onBoard ? `Ticket ${ticketId} created` : `Ticket ${ticketId} created, but it does not match this board's filters, so it is not shown here`,
      });
    }

    const positionResult = await pool.query('SELECT COALESCE(MAX(position), -1) + 1 as next_position FROM board_cards WHERE column_id = $1', [columnId]);
    const cardResult = await pool.query(`
      INSERT INTO board_cards (
        board_id, column_id, title, description, assignee_id, priority, due_date, position
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [boardId, columnId, title.trim(), description || null, assigneeId, priority || 'medium', due_date || null, positionResult.rows[0].next_position]);

    res.status(201).json({
      success: true,
      data: cardResult.rows[0],
      message: 'Card created successfully'
    });
  } catch (error) {
    fail(res, error, "The card couldn't be created.");
  }
});

// Delete a board
app.delete('/api/boards/:id', authenticateToken, requireAdminRole, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    const userId = req.user.userId || req.user.id;

    // Check if board exists and belongs to tenant
    const boardCheck = await pool.query(`
      SELECT b.id, b.name, b.description,
             (SELECT COUNT(*) FROM board_columns WHERE board_id = b.id) as column_count,
             (SELECT COUNT(*) FROM board_cards WHERE board_id = b.id) as card_count
      FROM boards b
      WHERE b.id = $1 AND b.tenant_id = $2
    `, [id, tenantId]);

    if (boardCheck.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Board not found'
      });
    }

    const { name: boardName, description: boardDescription, column_count, card_count } = boardCheck.rows[0];

    // Prevent deleting Tickets Board (system board)
    if (boardName === 'Tickets Board') {
      return res.status(400).json({
        success: false,
        error: 'Cannot delete the Tickets Board - it is a system board synchronized with tickets'
      });
    }

    // Create audit log entry before deletion
    try {
      await pool.query(`
        INSERT INTO audit_logs (
          tenant_id, user_id, action, resource_type, resource_id, 
          old_values, new_values, ip_address, user_agent, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::inet, $9, NOW())
      `, [
        tenantId,
        userId,
        'DELETE',
        'board',
        id,
        JSON.stringify({ 
          name: boardName, 
          description: boardDescription,
          column_count: parseInt(column_count),
          card_count: parseInt(card_count)
        }),
        JSON.stringify({
          action: 'Board permanently deleted',
          columns_deleted: parseInt(column_count),
          cards_deleted: parseInt(card_count),
          deleted_at: new Date().toISOString()
        }),
        (req.ip || req.headers['x-forwarded-for'] || '127.0.0.1').replace('::ffff:', ''),
        req.headers['user-agent'] || 'unknown'
      ]);
      console.log(`📋 AUDIT: Board "${boardName}" deleted by user ${userId} (${column_count} columns, ${card_count} cards)`);
    } catch (auditError) {
      // Log audit error but don't fail the delete operation
      console.error('Failed to create audit log for board deletion:', auditError.message);
    }

    // Delete board (cascade will delete columns and cards)
    await pool.query('DELETE FROM boards WHERE id = $1', [id]);

    res.json({
      success: true,
      message: `Board "${boardName}" deleted successfully`,
      audit: {
        action: 'DELETE',
        entity_type: 'board',
        entity_name: boardName,
        columns_deleted: parseInt(column_count),
        cards_deleted: parseInt(card_count)
      }
    });
  } catch (error) {
    console.error('Error deleting board:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete board'
    });
  }
});

// Update a card. Ticket cards change the ticket itself (through ticket-service); standalone cards change the card.
app.put('/api/boards/cards/:cardId', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { cardId } = req.params;
    const body = req.body || {};
    const tenantId = req.user.tenantId;

    if (body.title !== undefined && (typeof body.title !== 'string' || !body.title.trim())) {
      return res.status(400).json({ success: false, error: 'The title cannot be empty.' });
    }
    if (body.priority !== undefined && !PRIORITIES.includes(body.priority)) {
      return res.status(400).json({ success: false, error: `Priority must be one of: ${PRIORITIES.join(', ')}.` });
    }
    if (!checkDescription(res, body.description) || !checkDueDate(res, body.due_date)) return;
    const assigneeGiven = Object.prototype.hasOwnProperty.call(body, 'assignee_id');
    const assigneeId = assigneeGiven ? await assertAssignee(tenantId, body.assignee_id) : undefined;

    // A card id that is not a standalone card is a ticket id
    const standalone = UUID_RE.test(cardId)
      ? (await pool.query(`
          SELECT bc.id FROM board_cards bc JOIN boards b ON bc.board_id = b.id
          WHERE bc.id = $1 AND b.tenant_id = $2 AND bc.ticket_id IS NULL
        `, [cardId, tenantId])).rows[0]
      : null;

    if (!standalone) {
      const ticket = await pool.query('SELECT id FROM tickets WHERE id = $1 AND tenant_id = $2', [cardId, tenantId]);
      if (ticket.rows.length === 0) return res.status(404).json({ success: false, error: 'Card not found' });
      const changes = {};
      if (body.title !== undefined) changes.title = body.title.trim();
      if (body.description !== undefined) changes.description = body.description;
      if (body.priority !== undefined) changes.priority = body.priority;
      if (assigneeGiven) changes.assignee_id = assigneeId;
      if (Object.prototype.hasOwnProperty.call(body, 'due_date')) changes.due_date = body.due_date || null;
      if (Object.keys(changes).length === 0) return res.status(400).json({ success: false, error: 'Nothing to change.' });
      const updated = await callTicketService(req, 'PUT', `/tickets/${encodeURIComponent(cardId)}`, changes);
      return res.json({ success: true, data: updated, message: 'Ticket updated successfully' });
    }

    const sets = [];
    const params = [];
    const set = (column, value) => { params.push(value); sets.push(`${column} = $${params.length}`); };
    if (body.title !== undefined) set('title', body.title.trim());
    if (body.description !== undefined) set('description', body.description);
    if (body.priority !== undefined) set('priority', body.priority);
    if (assigneeGiven) set('assignee_id', assigneeId);
    if (Object.prototype.hasOwnProperty.call(body, 'due_date')) set('due_date', body.due_date || null);
    if (sets.length === 0) return res.status(400).json({ success: false, error: 'Nothing to change.' });
    params.push(cardId);
    const updateResult = await pool.query(`UPDATE board_cards SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length} RETURNING *`, params);

    res.json({
      success: true,
      data: updateResult.rows[0],
      message: 'Card updated successfully'
    });
  } catch (error) {
    fail(res, error, "The card couldn't be saved.");
  }
});

// Move a card to a different board. Standalone cards are relocated; a ticket is added to the other board when that board
// is filled by hand (boards that fill themselves from tickets, like the Tickets Board, show it already).
app.patch('/api/boards/cards/:cardId/move-to-board', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { cardId } = req.params;
    const { target_board_id, target_column_id, source_board_id } = req.body;
    const tenantId = req.user.tenantId;

    if (!target_board_id || !target_column_id) {
      return res.status(400).json({ success: false, error: 'Choose a board and a column.' });
    }
    if (!UUID_RE.test(target_board_id) || !UUID_RE.test(target_column_id)) {
      return res.status(404).json({ success: false, error: 'Target board or column not found' });
    }

    const target = await loadBoardData(target_board_id, tenantId, { allDone: true });
    const targetColumn = target?.columns.find((c) => c.id === target_column_id);
    if (!targetColumn) {
      return res.status(404).json({ success: false, error: 'Target board or column not found' });
    }
    const standalone = UUID_RE.test(cardId)
      ? (await pool.query(`
          SELECT bc.* FROM board_cards bc JOIN boards b ON bc.board_id = b.id
          WHERE bc.id = $1 AND b.tenant_id = $2 AND bc.ticket_id IS NULL
        `, [cardId, tenantId])).rows[0]
      : null;

    if (standalone) {
      if (exceedsWip({ wipLimit: targetColumn.wipLimit, count: targetColumn.cards.length, alreadyInColumn: standalone.column_id === target_column_id })) {
        return res.status(409).json({ success: false, error: wipMessage(targetColumn.name, targetColumn.cards.length, targetColumn.wipLimit) });
      }
      const positionResult = await pool.query('SELECT COALESCE(MAX(position), -1) + 1 as next_position FROM board_cards WHERE column_id = $1', [target_column_id]);
      const updateResult = await pool.query(`
        UPDATE board_cards SET board_id = $1, column_id = $2, position = $3, updated_at = NOW() WHERE id = $4 RETURNING *
      `, [target_board_id, target_column_id, positionResult.rows[0].next_position, cardId]);
      return res.json({ success: true, data: updateResult.rows[0], message: `Card moved to "${target.board.name}" successfully` });
    }

    // Ticket card. Rules (describeTicketMove in lib/board-logic.js): a ticket stays on the boards that show tickets by
    // status, a hand-filled board only holds a reference to it, and the destination column decides its status.
    const ticket = await pool.query('SELECT id, title, status::text AS status FROM tickets WHERE id = $1 AND tenant_id = $2', [cardId, tenantId]);
    if (ticket.rows.length === 0) return res.status(404).json({ success: false, error: 'Card not found' });
    if (!isManualBoard(target.board)) {
      return res.status(400).json({
        success: false,
        error: `"${target.board.name}" fills itself from tickets, so this ticket shows up there on its own, in the column of its status. To change its status, move the card to a column on this board instead.`,
      });
    }
    if (source_board_id === target_board_id) {
      return res.status(400).json({ success: false, error: 'The card is already on that board. Use "Move to column" to change its column.' });
    }
    let source = null;
    if (source_board_id) {
      if (!UUID_RE.test(source_board_id)) return res.status(404).json({ success: false, error: 'Board not found' });
      const sourceRow = (await pool.query('SELECT * FROM boards WHERE id = $1 AND tenant_id = $2', [source_board_id, tenantId])).rows[0];
      if (!sourceRow) return res.status(404).json({ success: false, error: 'Board not found' });
      source = { id: sourceRow.id, name: sourceRow.name, isManual: isManualBoard(sourceRow) };
    }

    const columnsForLogic = target.columns.map((c) => ({ id: c.id, mapped_status: c.mappedStatus }));
    const shownIn = target.columns.find((c) => c.cards.some((card) => card.id === cardId));
    if (exceedsWip({ wipLimit: targetColumn.wipLimit, count: targetColumn.cards.length, alreadyInColumn: shownIn?.id === targetColumn.id })) {
      return res.status(409).json({ success: false, error: wipMessage(targetColumn.name, targetColumn.cards.length, targetColumn.wipLimit) });
    }
    const plan = describeTicketMove({
      source, target: { id: target.board.id, name: target.board.name }, columns: columnsForLogic,
      targetColumn: { id: targetColumn.id, mapped_status: targetColumn.mappedStatus }, fromStatus: ticket.rows[0].status,
    });

    // Status first: when ticket-service refuses, nothing else has changed
    let updated = null;
    if (plan.statusChange) updated = await callTicketService(req, 'PUT', `/tickets/${encodeURIComponent(cardId)}`, { status: plan.toStatus });
    await pool.query(`
      INSERT INTO ticket_board_assignments (ticket_id, board_id, assigned_by) VALUES ($1, $2, $3) ON CONFLICT (ticket_id, board_id) DO NOTHING
    `, [cardId, target_board_id, req.user.userId]);
    if (source?.isManual) {
      await pool.query('DELETE FROM ticket_board_assignments WHERE ticket_id = $1 AND board_id = $2', [cardId, source.id]);
      await pool.query('DELETE FROM board_card_positions WHERE ticket_id = $1 AND board_id = $2', [cardId, source.id]);
    }
    // It lands at the bottom of the column it was moved to
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await saveColumnOrder(client, target_board_id, [...targetColumn.cards.filter((c) => c.id !== cardId), { id: cardId, ticket_id: cardId }]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Saving the column order failed:', error.message);
    } finally {
      client.release();
    }
    res.json({
      success: true,
      data: { id: cardId, ticket_id: cardId, board_id: target_board_id, column_id: target_column_id, status: updated?.status ?? ticket.rows[0].status, notes: plan.lines },
      message: `Ticket moved to "${targetColumn.name}" on "${target.board.name}". ${plan.lines.join(' ')}`,
    });
  } catch (error) {
    fail(res, error, "The card couldn't be moved to that board.");
  }
});

// Delete a standalone card. Ticket cards are tickets: they are closed or deleted from the ticket, never from the board.
app.delete('/api/boards/cards/:cardId', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { cardId } = req.params;
    const tenantId = req.user.tenantId;

    if (!UUID_RE.test(cardId)) {
      return res.status(409).json({ success: false, error: 'This card is a ticket. Open the ticket to close or delete it.' });
    }
    const cardCheck = await pool.query(`
      SELECT bc.id, bc.title, bc.ticket_id FROM board_cards bc
      JOIN boards b ON bc.board_id = b.id
      WHERE bc.id = $1 AND b.tenant_id = $2
    `, [cardId, tenantId]);
    if (cardCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Card not found' });
    }

    await pool.query('DELETE FROM board_cards WHERE id = $1', [cardId]);

    res.json({
      success: true,
      message: `Card "${cardCheck.rows[0].title}" deleted successfully`
    });
  } catch (error) {
    fail(res, error, "The card couldn't be deleted.");
  }
});

// Ticket sync status. Boards are built from the live tickets, so "synced" means: shown on the Tickets Board. A ticket is
// only missing when no column of that board shows its status (a column was changed or removed).
async function ticketsBoardCoverage(tenantId, userId) {
  await ensureTicketsBoard(tenantId, userId);
  const board = await pool.query('SELECT id FROM boards WHERE tenant_id = $1 AND name = $2 LIMIT 1', [tenantId, TICKETS_BOARD]);
  const boardId = board.rows[0]?.id;
  const counts = await pool.query('SELECT status::text AS status, COUNT(*)::int AS n FROM tickets WHERE tenant_id = $1 GROUP BY status', [tenantId]);
  const columns = boardId
    ? (await pool.query('SELECT id, mapped_status FROM board_columns WHERE board_id = $1 ORDER BY position', [boardId])).rows
    : [];
  let total = 0;
  let shown = 0;
  const missing = [];
  for (const { status, n } of counts.rows) {
    total += n;
    if (columnForStatus(columns, status)) shown += n; else missing.push(status);
  }
  return { boardId, total, shown, missing };
}

app.get('/api/boards/sync/status', authenticateToken, requireStaff, async (req, res) => {
  try {
    const { total, shown } = await ticketsBoardCoverage(req.user.tenantId, req.user.userId);
    res.json({
      success: true,
      data: { totalTickets: total, syncedTickets: shown, unsyncedTickets: total - shown }
    });
  } catch (error) {
    fail(res, error, 'Failed to get sync status');
  }
});

// Make every ticket visible on the Tickets Board: adds a column for each status no column shows yet.
app.post('/api/boards/sync/tickets', authenticateToken, requireAdminRole, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const before = await ticketsBoardCoverage(tenantId, req.user.userId);
    let added = 0;
    for (const status of before.missing) {
      const position = await pool.query('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM board_columns WHERE board_id = $1', [before.boardId]);
      await pool.query(
        'INSERT INTO board_columns (board_id, name, position, mapped_status, color) VALUES ($1, $2, $3, $4, $5)',
        [before.boardId, STATUS_LABELS[status] || status, position.rows[0].p, status, '#6B7280']
      );
      added += 1;
    }
    const after = await ticketsBoardCoverage(tenantId, req.user.userId);
    res.json({
      success: true,
      data: { total: after.total, synced: after.shown - before.shown, errors: after.total - after.shown, boardId: after.boardId, columnsAdded: added },
      message: added > 0 ? `Added ${added} ${added === 1 ? 'column' : 'columns'} so every ticket shows on the board` : 'Every ticket is already on the board'
    });
  } catch (error) {
    fail(res, error, 'Failed to sync tickets');
  }
});

// Error handling middleware
// cardId is NOT checked here: a ticket card's id is a ticket id (TICK-123), only board-only cards have uuids
uuidParams(app, 'boardId', 'id', 'columnId'); // a malformed id is a 404, not a database error
watchPool(pool);
app.use(createErrorHandler({ service: 'board' }));

app.listen(port, () => {
  console.log(`🏢 Board Service running on port ${port}`);
});
