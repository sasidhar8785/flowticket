import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createServer } from 'http';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { createRequire } from 'module';
import { pool, initializeDatabase } from '../shared/database.js';
import { createCentralAuthMiddleware } from '../../shared/central-auth.js';
import { errorHandler, successResponse, errorResponse } from '../shared/utils.js';
import { toCsv } from '../../shared/csv.js';

// Send a JSON error response: sendError(res, 'Ticket not found', 404)
const sendError = (res, message, status = 500, details) =>
  res.status(status).json(errorResponse(message, details));

// Values accepted by the ticket_status / ticket_priority database enums
const VALID_TICKET_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];
const VALID_TICKET_PRIORITIES = ['low', 'medium', 'high', 'critical'];
const VALID_CUSTOMER_TIERS = ['enterprise', 'premium', 'standard', 'basic', 'trial'];

// An assignee must be an active member of the ticket's own tenant (otherwise the ticket would leak another
// tenant's user name / e-mail through the assignee join). Returns true for null/'' (= unassign).
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function isTenantAssignee(tenantId, userId) {
  if (userId === null || userId === '') return true;
  if (typeof userId !== 'string' || !UUID_PATTERN.test(userId)) return false;
  const r = await pool.query(
    `SELECT 1 FROM tenant_memberships tm JOIN users u ON u.id = tm.user_id
      WHERE tm.tenant_id = $1 AND tm.user_id = $2 AND u.is_active = true AND tm.is_active IS NOT FALSE LIMIT 1`,
    [tenantId, userId]
  );
  return r.rows.length > 0;
}
import { notificationHelper } from '../shared/notificationHelper.js';
import { requireUsageLimit, checkUsageLimit } from '../../shared/feature-gating.js';
import { parseBody, badRequest, checkValue, text, LIMITS } from '../../shared/validate.js';
import { createTicketSchema, updateTicketSchema, ticketIdList } from './lib/input.js';
import { ticketBoardSync } from '../../shared/ticket-board-sync.js';
import { installSocketAuth, emitToTenant, tenantRoom } from '../../shared/socket-auth.js';
import { isTokenRevoked } from '../shared/token-revocation.js';
import { registerInboundRoutes } from './inbound-routes.js';
import { registerCustomFieldRoutes } from './custom-fields-routes.js';
import { loadFieldRows, validateNewTicketValues, validateTicketValueUpdate, writeTicketValues, readTicketValues, readCustomFieldMap, errorSummary, displayValue, fieldsForTicket, customFieldActivityDetailsFor } from './lib/custom-field-values.js';
import { registerDataSourceRoutes, refreshDataSourceCache } from './data-sources-routes.js';
import { registerDataSourceTypeRoutes, createTypedSource, updateTypedSource, publicSourceRow, SOURCE_TYPES } from './data-source-types.js';
import { DataSourceError } from './data-source-fetch.js';
import { createRoleGuard, isCustomer, redactTicketForCustomer, getSchemaFlags, ticketOwnerCondition } from './lib/permissions.js';
import { parseTicketListQuery, buildTicketFilter, orderByFor, sortNeedsAssigneeJoin, statsSql, statsFromRow, ticketsToCsv, MAX_IDS, MAX_CSV_ROWS } from './lib/ticket-list.js';
import { createCommentsRouter } from './routes/comments.js';
import { createActivitiesRouter } from './routes/activities.js';
import { recordActivity, recordTicketChanges } from './lib/activity.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

// Import CommonJS metrics module
const require = createRequire(import.meta.url);
const { createServiceLimiter } = require('../../shared/service-rate-limit.cjs');
const { metricsMiddleware, register, setServiceName } = require('../../shared/metrics.cjs');
const { businessMetrics, init: initMetrics, startTicketGauges } = require('../../shared/business-metrics.cjs');
const jwtConfig = require('../../shared/jwt-config.cjs');

const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: ["http://localhost:3006", "http://localhost:3008", "http://localhost:3009"], // Allow workflow, tenant, and notification services
    methods: ["GET", "POST"],
    credentials: true
  },
  transports: ['polling', 'websocket']
});

// Socket.IO authentication (handshake): an access token (browser / user clients) or SERVICE_KEY (workflow-service,
// notification-service). Sockets join `tenant:<id>` from the VERIFIED token (service sockets join the `service` room
// that sees every tenant), and events are emitted per tenant with emitToTenant() - never with io.emit().
installSocketAuth(io, {
  jwt,
  jwtConfig,
  isRevoked: (decoded) => isTokenRevoked(decoded.jti, decoded.sid, { uid: decoded.userId, iat: decoded.iat }),
});

// Add connection logging (no tokens / keys are ever logged)
io.on('connection', (socket) => {
  // Customers (viewer) must not receive tenant-wide ticket / comment events: they carry other requesters' data.
  if (socket.data.principal?.type === 'user' && isCustomer({ role: socket.data.principal.role })) {
    socket.leave(tenantRoom(socket.tenantId));
  }
  const who = socket.data.principal?.type === 'service' ? 'service' : `tenant ${socket.tenantId}`;
  console.log(`🔌 Socket.IO client connected: ${socket.id} (${who})`);
  
  socket.on('disconnect', (reason) => {
    console.log(`🔌 Socket.IO client disconnected: ${socket.id}, reason: ${reason}`);
  });
  
  socket.on('error', (error) => {
    console.log(`🔌 Socket.IO error for client ${socket.id}:`, error);
  });
});

const PORT = process.env.TICKET_SERVICE_PORT || 3002;

console.log('🎫 Starting FlowTicket Ticket Service...');

// Initialize database connection
await initializeDatabase();

// Central authentication middleware
const authenticateToken = createCentralAuthMiddleware('ticket-service');

// Security middleware
app.use(helmet());
app.use(cors({
  origin: (process.env.CORS_ORIGINS || 'http://localhost:8082,http://localhost:8080,http://localhost:5173,http://localhost:3000').split(','),
  credentials: true
}));

// Rate limiting
// Per signed-in user, not per IP: behind the gateway every user shares one address
const limiter = createServiceLimiter({ max: 3000 });
app.use(limiter);

// Body parsing
// rawBody: the signed webhook of a data source (POST /hooks/data-sources/:id) is verified against the exact bytes
app.use(express.json({ limit: '2mb', verify: (req, res, buf) => { if (req.url.startsWith('/hooks/')) req.rawBody = buf; } }));
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500
app.use(metricsMiddleware);

// Metrics: ticket counters start at 0, the tickets_by_status / tickets_active / csat_* gauges are refreshed every 30s
// from two cheap aggregate queries (shared/business-metrics.cjs).
setServiceName('ticket-service');
initMetrics.tickets();
startTicketGauges(pool);

// Metrics endpoint
app.get('/metrics', async (req, res) => {
  try {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (error) {
    console.error('METRICS: Error generating metrics:', error);
    res.status(500).json({ error: 'Failed to generate metrics' });
  }
});
app.use(express.urlencoded({ extended: true }));

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.path}`);
  next();
});

// Helper function to get tenant ID for the request
// Global admins can specify which tenant to query via x-tenant-id header
const getRequestTenantId = (req) => {
  if (req.user.role === 'global_admin' && req.headers['x-tenant-id']) {
    return req.headers['x-tenant-id'];
  }
  return req.user.tenantId;
};

// =====================================================
// AGENT ASSIGNMENT HELPER - Links tickets to agents via zone/region
// =====================================================

/**
 * Find agents assigned to a specific zone/region/device
 * This enables intelligent ticket routing based on custom field values
 * 
 * @param {string} tenantId - The tenant ID
 * @param {object} customFields - Object with custom field values (e.g., { zone: 'Zone North', region: 'APAC' })
 * @returns {Promise<Array>} - List of agents assigned to matching targets
 */
async function findAgentsByZoneRegion(tenantId, customFields) {
  try {
    if (!customFields || Object.keys(customFields).length === 0) {
      return [];
    }

    // Map custom field names to assignment types
    const fieldToAssignmentType = {
      'zone': 'zone',
      'support zone': 'zone',
      'support_zone': 'zone',
      'region': 'region',
      'service region': 'region',
      'service_region': 'region',
      'location': 'location',
      'office location': 'location',
      'office_location': 'location',
      'department': 'department',
      'support department': 'department',
      'support_department': 'department',
      'device': 'device'
    };

    const targetConditions = [];
    const params = [tenantId];
    let paramIndex = 2;

    for (const [fieldName, fieldValue] of Object.entries(customFields)) {
      if (!fieldValue) continue;
      
      const normalizedFieldName = fieldName.toLowerCase().replace(/\s+/g, '_');
      const assignmentType = fieldToAssignmentType[normalizedFieldName] || fieldToAssignmentType[fieldName.toLowerCase()];
      
      if (assignmentType) {
        // Create target_id from value (same logic as agent-assignment-service)
        const targetId = String(fieldValue).toLowerCase().replace(/\s+/g, '-');
        // Also try exact match for target_name
        targetConditions.push(`(aa.assignment_type::text = $${paramIndex} AND (aa.target_id = $${paramIndex + 1} OR LOWER(aa.target_name) = LOWER($${paramIndex + 2})))`);
        params.push(assignmentType, targetId, String(fieldValue));
        paramIndex += 3;
      }
    }

    if (targetConditions.length === 0) {
      return [];
    }

    // Query for agents with matching assignments
    const query = `
      SELECT DISTINCT 
        aa.agent_id,
        u.name as agent_name,
        u.email as agent_email,
        aa.assignment_type::text as target_type,
        aa.target_name,
        aa.priority,
        aa.is_primary
      FROM agent_assignments aa
      JOIN users u ON aa.agent_id = u.id
      WHERE aa.tenant_id = $1
        AND aa.is_active = true
        AND (aa.valid_until IS NULL OR aa.valid_until > NOW())
        AND (${targetConditions.join(' OR ')})
      ORDER BY aa.is_primary DESC, aa.priority ASC, u.name ASC
    `;

    const result = await pool.query(query, params);
    console.log(`🎯 Found ${result.rows.length} agents for zone/region assignment`, { customFields });
    return result.rows;
  } catch (error) {
    console.error('Error finding agents by zone/region:', error);
    return [];
  }
}

/**
 * Auto-assign ticket to best matching agent based on zone/region
 * Returns the agent_id if a suitable agent is found, null otherwise
 */
async function autoAssignByZoneRegion(tenantId, customFields) {
  const agents = await findAgentsByZoneRegion(tenantId, customFields);
  if (agents.length === 0) return null;
  
  // Return the primary agent (first in sorted list)
  const primaryAgent = agents.find(a => a.is_primary) || agents[0];
  console.log(`🎯 Auto-assigning to agent: ${primaryAgent.agent_name} (${primaryAgent.agent_id})`);
  return primaryAgent.agent_id;
}

// Health check
app.get('/health', (req, res) => {
  res.json({
    service: 'ticket-service',
    status: 'healthy',
    timestamp: new Date().toISOString(),
    port: PORT
  });
});

// ========================================
// ROLE ENFORCEMENT (docs/guides/ROLES.md): one guard in front of every route listed in lib/permissions.js RULES,
// then the comment / activity routers (internal notes, role-filtered history).
// ========================================
app.use(createRoleGuard({ authenticate: authenticateToken, pool }));
app.use(createCommentsRouter({
  pool,
  authenticateToken,
  emitComment: ({ tenantId, ...payload }) => emitToTenant(io, tenantId, 'comment_added', { tenantId, ...payload }), // tenantId stays in the payload: workflow-service triggers need it
}));
app.use(createActivitiesRouter({ pool, authenticateToken }));

// ========================================
// AGENT SUGGESTION ENDPOINT
// ========================================

/**
 * Get suggested agents based on zone/region custom fields
 * This is used by the ticket creation form to show relevant agents
 */
app.post('/tickets/suggest-agents', authenticateToken, async (req, res) => {
  try {
    const { custom_fields } = req.body;
    const tenantId = getRequestTenantId(req);
    
    if (!custom_fields || Object.keys(custom_fields).length === 0) {
      return res.json(successResponse([], 'No custom fields provided'));
    }
    
    const agents = await findAgentsByZoneRegion(tenantId, custom_fields);
    
    // Map to frontend-friendly format
    const suggestions = agents.map(agent => ({
      id: agent.agent_id,
      name: agent.agent_name,
      email: agent.agent_email,
      target_type: agent.target_type,
      target_name: agent.target_name,
      is_primary: agent.is_primary,
      priority: agent.priority,
      recommended: agent.is_primary
    }));
    
    res.json(successResponse(suggestions, `Found ${suggestions.length} agents for the specified zone/region`));
  } catch (error) {
    console.error('Error suggesting agents:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to suggest agents',
      details: error.message
    });
  }
});

// ========================================
// TICKET MANAGEMENT ENDPOINTS
// ========================================

// Get all tickets with filters, sort and pagination (parameters and their validation: lib/ticket-list.js)
app.get('/tickets', authenticateToken, async (req, res) => {
  try {
    const customer = isCustomer(req.user);
    const parsed = parseTicketListQuery(req.query, { customer });
    if (parsed.error) return sendError(res, parsed.error, parsed.status);

    // Get the appropriate tenant ID for this request
    const tenantId = getRequestTenantId(req);
    const flags = await getSchemaFlags(pool);
    const { where, params } = buildTicketFilter(parsed, {
      tenantId,
      userId: req.user.userId || req.user.id,
      customer,
      requesterColumns: flags.requesterEmail,
      // Customers (viewer) only ever see tickets they requested (list, counts, stats and ids all come from this filter)
      owner: (startIndex) => ticketOwnerCondition(req.user, { alias: 't', startIndex, requesterEmail: flags.requesterEmail }),
    });
    const orderBy = orderByFor(parsed);
    const joins = `LEFT JOIN users creator ON t.created_by = creator.id LEFT JOIN users assignee ON t.assigned_to = assignee.id`;

    // The whole filtered list as a download
    if (parsed.csv) {
      const rows = (await pool.query(
        `SELECT t.id, t.title, t.description, t.status, t.priority, t.category, t.created_at, t.updated_at,
                assignee.email AS assigned_to_email, creator.email AS created_by_email
           FROM tickets t ${joins} WHERE ${where} ${orderBy} LIMIT ${MAX_CSV_ROWS + 1}`, params)).rows;
      const truncated = rows.length > MAX_CSV_ROWS;
      const csv = await ticketsToCsv(pool, tenantId, truncated ? rows.slice(0, MAX_CSV_ROWS) : rows);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="tickets_${new Date().toISOString().split('T')[0]}.csv"`);
      res.setHeader('X-Export-Truncated', truncated ? 'true' : 'false');
      return res.send(csv);
    }

    const [pageResult, statsResult, idsResult] = await Promise.all([
      pool.query(
        `SELECT t.*, creator.name as created_by_name, creator.email as created_by_email,
                assignee.name as assignee_name, assignee.email as assignee_email
           FROM tickets t ${joins} WHERE ${where} ${orderBy} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, parsed.limit, parsed.offset]),
      parsed.include.has('stats') ? pool.query(statsSql(where), params) : null,
      parsed.include.has('ids')
        ? pool.query(`SELECT t.id FROM tickets t ${sortNeedsAssigneeJoin(parsed) ? joins : ''} WHERE ${where} ${orderBy} LIMIT ${MAX_IDS + 1}`, params)
        : null,
    ]);
    const rows = pageResult.rows;

    // A short page tells the total without a second query (small tenants, last page)
    let totalCount;
    if (statsResult) totalCount = statsResult.rows[0].total;
    else if (rows.length > 0 && rows.length < parsed.limit) totalCount = parsed.offset + rows.length;
    else if (rows.length === 0 && parsed.offset === 0) totalCount = 0;
    else totalCount = (await pool.query(`SELECT count(*)::int AS n FROM tickets t WHERE ${where}`, params)).rows[0].n;
    const totalPages = Math.ceil(totalCount / parsed.limit);

    const responseData = {
      tickets: rows.map(({ search_vector, ...ticket }) => {
        if (!customer) return ticket;
        // the legacy custom_fields column can hold staff-only values: customers get theirs from the custom field endpoints
        const { custom_fields, ...visible } = ticket;
        return redactTicketForCustomer(visible);
      }),
      pagination: {
        page: parsed.page,
        limit: parsed.limit,
        total: totalCount,
        totalPages,
        hasNext: parsed.page < totalPages,
        hasPrev: parsed.page > 1
      }
    };
    if (statsResult) responseData.stats = statsFromRow(statsResult.rows[0], { customer });
    if (parsed.include.has('categories')) {
      // the categories in use among everything the caller can see (not narrowed by the other filters: it feeds the filter menu)
      const base = buildTicketFilter(parseTicketListQuery({}, { customer }), {
        tenantId, userId: req.user.userId || req.user.id, customer, requesterColumns: flags.requesterEmail,
        owner: (startIndex) => ticketOwnerCondition(req.user, { alias: 't', startIndex, requesterEmail: flags.requesterEmail }),
      });
      const cats = await pool.query(`SELECT DISTINCT t.category FROM tickets t WHERE ${base.where} AND t.category IS NOT NULL AND t.category <> '' ORDER BY 1 LIMIT 200`, base.params);
      responseData.categories = cats.rows.map((r) => r.category);
    }
    if (idsResult) {
      responseData.ids = idsResult.rows.slice(0, MAX_IDS).map((r) => r.id);
      responseData.idsTruncated = idsResult.rows.length > MAX_IDS;
    }

    res.json(successResponse(responseData));

  } catch (error) {
    console.error('Error fetching tickets:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tickets',
      details: error.message
    });
  }
});

// Get single ticket by ID
app.get('/tickets/:id', authenticateToken, async (req, res) => {
  try {
    const ticketId = req.params.id;
    
    const ticketQuery = `
      SELECT 
        t.*,
        creator.name as created_by_name,
        creator.email as created_by_email,
        assignee.name as assignee_name,
        assignee.email as assignee_email
      FROM tickets t
      LEFT JOIN users creator ON t.created_by = creator.id
      LEFT JOIN users assignee ON t.assigned_to = assignee.id
      WHERE t.id = $1 AND t.tenant_id = $2
    `;
    
    const result = await pool.query(ticketQuery, [ticketId, getRequestTenantId(req)]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Ticket not found',
        timestamp: new Date().toISOString()
      });
    }
    
    res.json(successResponse(isCustomer(req.user) ? redactTicketForCustomer(result.rows[0]) : result.rows[0]));
    
  } catch (error) {
    console.error('Error fetching ticket:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch ticket',
      details: error.message
    });
  }
});

// Create new ticket (with usage limit check)
app.post('/tickets', authenticateToken, requireUsageLimit('tickets'), async (req, res) => {
  try {
    // Only these fields are read from the body (shape and length checked in lib/input.js); custom_fields has its own validator below.
    const input = parseBody(req, res, createTicketSchema);
    if (!input) return;
    const { title, description, category, priority = 'medium', assignee_id, auto_assign = true } = input;
    const custom_fields = req.body.custom_fields;

    // Idempotent creation for integrations: `external_id` in the body or an `Idempotency-Key` header. Repeating a call with the
    // same id (a retry after a timeout) returns the ticket the first call made instead of creating a duplicate. The id is scoped
    // to the caller, so one customer's key can never read another's ticket this way.
    const rawExternalId = req.body.external_id ?? req.headers['idempotency-key'];
    const externalId = (typeof rawExternalId === 'string' || typeof rawExternalId === 'number') && String(rawExternalId).trim() ? String(rawExternalId).trim().slice(0, 255) : null;
    const externalSource = externalId ? `api:${req.user.userId}` : null;
    if (externalId) {
      const prior = await pool.query('SELECT id FROM tickets WHERE tenant_id = $1 AND external_source = $2 AND external_id = $3', [getRequestTenantId(req), externalSource, externalId]);
      if (prior.rows[0]) {
        const replay = await pool.query('SELECT * FROM tickets WHERE id = $1 AND tenant_id = $2', [prior.rows[0].id, getRequestTenantId(req)]);
        return res.status(200).json({ ...successResponse(isCustomer(req.user) ? redactTicketForCustomer(replay.rows[0]) : replay.rows[0], 'A ticket with this external_id already exists'), idempotent_replay: true });
      }
    }

    if (!VALID_TICKET_PRIORITIES.includes(priority)) {
      return sendError(res, `priority must be one of: ${VALID_TICKET_PRIORITIES.join(', ')}`, 400);
    }
    if (assignee_id && !(await isTenantAssignee(getRequestTenantId(req), assignee_id))) {
      return sendError(res, 'assignee_id must be an active member of this tenant', 400);
    }
    
    // Ticket ids are the primary key across ALL tenants, so they must be globally unique.
    // (Counting the tenant's tickets produced duplicates across tenants and after deletions.)
    const tenantId = getRequestTenantId(req);

    // Custom field values are checked BEFORE the ticket exists, so a bad value never leaves a half-made ticket behind.
    const customFieldRows = await loadFieldRows(pool, tenantId);
    const customFieldCheck = validateNewTicketValues(customFieldRows, custom_fields, { category, customer: isCustomer(req.user) });
    if (Object.keys(customFieldCheck.errors).length > 0) {
      return res.status(400).json({
        success: false,
        error: 'Some custom field values are not valid',
        errors: customFieldCheck.errors,
        fieldErrors: errorSummary(customFieldRows, customFieldCheck.errors),
      });
    }

    const nextTicketId = async () => {
      const maxResult = await pool.query(
        `SELECT COALESCE(MAX(SUBSTRING(id FROM 6)::int), 0) AS max_number
         FROM tickets WHERE id ~ '^TICK-[0-9]+$'`
      );
      return `TICK-${String(parseInt(maxResult.rows[0].max_number, 10) + 1).padStart(3, '0')}`;
    };
    let ticketId = await nextTicketId();
    
    // Determine assignee: explicit > auto-assign by zone/region > null
    let finalAssigneeId = (!isCustomer(req.user) && assignee_id) || null;
    let autoAssignedAgent = null;
    
    if (!finalAssigneeId && auto_assign && Object.keys(customFieldCheck.names).length > 0) {
      // Try to auto-assign based on zone/region custom fields
      finalAssigneeId = await autoAssignByZoneRegion(tenantId, customFieldCheck.names);
      if (finalAssigneeId) {
        autoAssignedAgent = finalAssigneeId;
        console.log(`🎯 Ticket ${ticketId} auto-assigned to agent ${finalAssigneeId} based on zone/region`);
      }
    }
    
    const insertQuery = `
      INSERT INTO tickets (
        id, title, description, category, priority, status,
        created_by, assigned_to, tenant_id, source, external_source, external_id, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
      RETURNING *
    `;

    let result;
    for (let attempt = 0; ; attempt++) {
      try {
        result = await pool.query(insertQuery, [
          ticketId,
          title,
          description,
          category,
          priority,
          'open',
          req.user.userId,
          finalAssigneeId,  // Use finalAssigneeId which may be auto-assigned
          tenantId,
          req.user.authType === 'api_key' ? 'api' : null,
          externalSource,
          externalId
        ]);
        break;
      } catch (insertError) {
        if (insertError.code === '23505' && externalId && String(insertError.constraint).includes('external_id')) {
          // Lost a race with an identical concurrent call: that one made the ticket.
          const raced = await pool.query('SELECT * FROM tickets WHERE tenant_id = $1 AND external_source = $2 AND external_id = $3', [tenantId, externalSource, externalId]);
          return res.status(200).json({ ...successResponse(isCustomer(req.user) ? redactTicketForCustomer(raced.rows[0]) : raced.rows[0], 'A ticket with this external_id already exists'), idempotent_replay: true });
        }
        // 23505 = unique_violation: another request took the same number, pick the next one
        if (insertError.code === '23505' && attempt < 5) {
          ticketId = await nextTicketId();
          continue;
        }
        throw insertError;
      }
    }
    
    // Save the (already validated) custom field values; defaults of fields left empty are included.
    if (customFieldCheck.values.size > 0) {
      try {
        const byId = new Map(customFieldRows.map((r) => [r.id, r]));
        await writeTicketValues(pool, tenantId, ticketId, [...customFieldCheck.values].map(([id, stored]) => ({ row: byId.get(id), stored })));
      } catch (customFieldError) {
        console.error('Error saving custom fields:', customFieldError);
        await pool.query('DELETE FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId]).catch(() => {});
        return res.status(500).json({ success: false, error: 'Failed to save the custom field values, so the ticket was not created. Try again.' });
      }
    }
    
    // Get the created ticket with user details
    const ticketQuery = `
      SELECT 
        t.*,
        creator.name as created_by_name,
        creator.email as created_by_email,
        assignee.name as assignee_name,
        assignee.email as assignee_email
      FROM tickets t
      LEFT JOIN users creator ON t.created_by = creator.id
      LEFT JOIN users assignee ON t.assigned_to = assignee.id
      WHERE t.id = $1
    `;
    
    const ticketResult = await pool.query(ticketQuery, [result.rows[0].id]);
    const createdTicket = ticketResult.rows[0];
    await recordActivity(pool, {
      ticketId: createdTicket.id,
      userId: req.user.userId,
      action: 'ticket_created',
      details: { priority: createdTicket.priority, category: createdTicket.category, assigned_to: createdTicket.assigned_to },
    });
    
    // Add auto-assignment info to response
    if (autoAssignedAgent) {
      createdTicket.auto_assigned = true;
      createdTicket.auto_assigned_reason = 'Zone/Region based assignment';
    }
    
    // Send notification for ticket creation
    try {
      await notificationHelper.notifyTicketCreated(tenantId, createdTicket, finalAssigneeId, req.user);
    } catch (notificationError) {
      console.error('Failed to send ticket creation notification:', notificationError);
      // Don't fail the request if notification fails
    }

    // Emit event to workflow service for trigger processing
    try {
      emitToTenant(io, tenantId, 'ticket_created', {
        // custom field values ride along so workflow conditions on custom_field.<name> can read them
        ticket: { ...createdTicket, custom_fields: await readCustomFieldMap(pool, tenantId, createdTicket.id) },
        tenantId: tenantId,
        timestamp: new Date().toISOString()
      });
      console.log(`🚀 Emitted ticket_created event for ticket ${createdTicket.id}`);
    } catch (eventError) {
      console.error('Failed to emit ticket_created event:', eventError);
      // Don't fail the request if event emission fails
    }

    // Sync with Kanban board - create card for ticket
    try {
      await ticketBoardSync.onTicketCreated(createdTicket, tenantId, req.user.userId);
      
      // Also sync to any filtered boards that match this ticket's criteria
      await ticketBoardSync.syncTicketToFilteredBoards(createdTicket, tenantId, req.user.userId);
    } catch (syncError) {
      console.error('Failed to sync ticket with board:', syncError);
      // Don't fail the request if board sync fails
    }
    
    businessMetrics.recordTicketOperation('create', createdTicket.priority);
    res.status(201).json(successResponse(isCustomer(req.user) ? redactTicketForCustomer(createdTicket) : createdTicket, 'Ticket created successfully'));
    
  } catch (error) {
    console.error('Error creating ticket:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create ticket',
      details: error.message
    });
  }
});

// Update ticket
app.put('/tickets/:id', authenticateToken, async (req, res) => {
  try {
    const ticketId = req.params.id;
    const input = parseBody(req, res, updateTicketSchema);
    if (!input) return;
    const { title, description, category, priority, status, assignee_id, customer_tier, due_date } = input;

    if (status !== undefined && !VALID_TICKET_STATUSES.includes(status)) {
      return sendError(res, `status must be one of: ${VALID_TICKET_STATUSES.join(', ')}`, 400);
    }
    if (priority !== undefined && !VALID_TICKET_PRIORITIES.includes(priority)) {
      return sendError(res, `priority must be one of: ${VALID_TICKET_PRIORITIES.join(', ')}`, 400);
    }
    if (customer_tier !== undefined) {
      if (isCustomer(req.user)) return sendError(res, 'Only staff can change the customer tier', 403);
      if (!VALID_CUSTOMER_TIERS.includes(customer_tier)) {
        return sendError(res, `customer_tier must be one of: ${VALID_CUSTOMER_TIERS.join(', ')}`, 400);
      }
    }
    if (assignee_id !== undefined && !(await isTenantAssignee(getRequestTenantId(req), assignee_id))) {
      return sendError(res, 'assignee_id must be an active member of this tenant', 400);
    }

    // Build dynamic update query
    const updateFields = [];
    const queryParams = [];
    let paramIndex = 1;
    
    if (title !== undefined) {
      updateFields.push(`title = $${paramIndex}`);
      queryParams.push(title);
      paramIndex++;
    }
    
    if (description !== undefined) {
      updateFields.push(`description = $${paramIndex}`);
      queryParams.push(description);
      paramIndex++;
    }
    
    if (category !== undefined) {
      updateFields.push(`category = $${paramIndex}`);
      queryParams.push(category);
      paramIndex++;
    }
    
    if (priority !== undefined) {
      updateFields.push(`priority = $${paramIndex}`);
      queryParams.push(priority);
      paramIndex++;
    }
    
    if (status !== undefined) {
      updateFields.push(`status = $${paramIndex}`);
      queryParams.push(status);
      paramIndex++;
    }
    
    if (assignee_id !== undefined) {
      updateFields.push(`assigned_to = $${paramIndex}`);
      queryParams.push(assignee_id);
      paramIndex++;
    }

    if (customer_tier !== undefined) {
      updateFields.push(`customer_tier = $${paramIndex}`);
      queryParams.push(customer_tier);
      paramIndex++;
    }

    if (due_date !== undefined) {
      updateFields.push(`due_date = $${paramIndex}`);
      queryParams.push(due_date);
      paramIndex++;
    }

    if (updateFields.length === 0) {
      return sendError(res, 'No fields to update', 400);
    }
    
    updateFields.push(`updated_at = NOW()`);
    
    queryParams.push(ticketId, getRequestTenantId(req));
    
    const updateQuery = `
      UPDATE tickets 
      SET ${updateFields.join(', ')}
      WHERE id = $${paramIndex} AND tenant_id = $${paramIndex + 1}
      RETURNING *
    `;
    
    const beforeUpdate = (await pool.query(
      'SELECT title, description, status, priority, category, assigned_to, customer_tier, due_date FROM tickets WHERE id = $1 AND tenant_id = $2',
      [ticketId, getRequestTenantId(req)]
    )).rows[0];

    const result = await pool.query(updateQuery, queryParams);
    
    if (result.rows.length === 0) {
      return sendError(res, 'Ticket not found', 404);
    }
    
    await recordTicketChanges(pool, { ticketId, userId: req.user.userId, before: beforeUpdate, after: result.rows[0] });

    // Get updated ticket with user details
    const ticketQuery = `
      SELECT 
        t.*,
        creator.name as created_by_name,
        creator.email as created_by_email,
        assignee.name as assignee_name,
        assignee.email as assignee_email
      FROM tickets t
      LEFT JOIN users creator ON t.created_by = creator.id
      LEFT JOIN users assignee ON t.assigned_to = assignee.id
      WHERE t.id = $1
    `;
    
    const ticketResult = await pool.query(ticketQuery, [ticketId]);
    const updatedTicket = ticketResult.rows[0];
    businessMetrics.recordTicketOperation('update', updatedTicket?.priority);
    if (status !== undefined && beforeUpdate?.status !== status) businessMetrics.recordStatusChange(beforeUpdate?.status, status);
    
    // Send notification for ticket update
    try {
      const updateFields = {};
      if (title !== undefined) updateFields.title = title;
      if (description !== undefined) updateFields.description = description;
      if (category !== undefined) updateFields.category = category;
      if (priority !== undefined) updateFields.priority = priority;
      if (status !== undefined) updateFields.status = status;
      if (assignee_id !== undefined) updateFields.assignee = assignee_id;
      
      await notificationHelper.notifyTicketUpdated(
        getRequestTenantId(req), 
        updatedTicket, 
        updatedTicket.assigned_to, 
        updateFields,
        req.user
      );
      
      // Status changes: requester + assignee (never the person who made the change)
      if (status !== undefined && beforeUpdate?.status !== status) {
        await notificationHelper.notifyTicketStatusChanged(
          getRequestTenantId(req),
          updatedTicket,
          updatedTicket.created_by,
          beforeUpdate?.status, // old status
          status, // new status
          req.user
        );
      }

      // Reassignment: tell the new assignee
      if (assignee_id !== undefined && updatedTicket.assigned_to && updatedTicket.assigned_to !== beforeUpdate?.assigned_to) {
        await notificationHelper.notifyTicketAssigned({ ticket: updatedTicket, actor: req.user, tenantId: getRequestTenantId(req) });
      }
    } catch (notificationError) {
      console.error('Failed to send ticket update notification:', notificationError);
      // Don't fail the request if notification fails
    }

    // Sync with Kanban board
    try {
      const tenantId = getRequestTenantId(req);
      // If status changed, move the card
      if (status !== undefined) {
        await ticketBoardSync.onTicketStatusChanged(ticketId, status, tenantId);
      }
      // Update card details (title, description, assignee, priority)
      await ticketBoardSync.onTicketUpdated(updatedTicket, tenantId);
    } catch (syncError) {
      console.error('Failed to sync ticket update with board:', syncError);
      // Don't fail the request if board sync fails
    }

    // Tell the workflow service (ticket_updated triggers). Only the fields this request changed are in `changes`.
    try {
      const changes = {};
      if (title !== undefined) changes.title = title;
      if (description !== undefined) changes.description = description;
      if (category !== undefined) changes.category = category;
      if (priority !== undefined) changes.priority = priority;
      if (status !== undefined) changes.status = status;
      if (assignee_id !== undefined) changes.assigned_to = assignee_id;
      if (customer_tier !== undefined) changes.customer_tier = customer_tier;
      if (due_date !== undefined) changes.due_date = due_date;
      emitToTenant(io, getRequestTenantId(req), 'ticket_updated', {
        ticketId,
        ticket: { ...updatedTicket, custom_fields: await readCustomFieldMap(pool, getRequestTenantId(req), ticketId) },
        tenantId: getRequestTenantId(req),
        changes,
        // values before this request: the workflow triggers "assignee changed" and "customer tier changed" report from -> to
        previous: beforeUpdate ? { assigned_to: beforeUpdate.assigned_to ?? null, customer_tier: beforeUpdate.customer_tier ?? null, status: beforeUpdate.status ?? null, priority: beforeUpdate.priority ?? null } : undefined,
        actorUserId: req.user?.userId || null,
        timestamp: new Date().toISOString()
      });
    } catch (eventError) {
      console.error('Failed to emit ticket_updated event:', eventError);
    }
    
    res.json(successResponse(updatedTicket, 'Ticket updated successfully'));
    
  } catch (error) {
    console.error('Error updating ticket:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update ticket',
      details: error.message
    });
  }
});

// Delete ticket
app.delete('/tickets/:id', authenticateToken, async (req, res) => {
  try {
    const ticketId = req.params.id;
    const tenantId = getRequestTenantId(req);
    
    const deleteQuery = `
      DELETE FROM tickets 
      WHERE id = $1 AND tenant_id = $2
      RETURNING id, title
    `;
    
    const result = await pool.query(deleteQuery, [ticketId, tenantId]);
    
    if (result.rows.length === 0) {
      return sendError(res, 'Ticket not found', 404);
    }

    businessMetrics.recordTicketOperation('delete');

    // Sync with Kanban board - delete the card
    try {
      await ticketBoardSync.onTicketDeleted(ticketId, tenantId);
    } catch (syncError) {
      console.error('Failed to sync ticket deletion with board:', syncError);
    }
    
    res.json(successResponse(null, `Ticket "${result.rows[0].title}" deleted successfully`));
    
  } catch (error) {
    console.error('Error deleting ticket:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete ticket',
      details: error.message
    });
  }
});

// Comments (list / add / edit / delete, internal notes): routes/comments.js, mounted above.

// ========================================
// BULK OPERATIONS ENDPOINTS
// ========================================

// ticketIds of a bulk call: a non-empty list of plain ticket ids, at most 500 (a longer list would exceed the SQL parameter limit)
function bulkTicketIds(req, res) {
  const checked = checkValue(res, ticketIdList(), req.body && req.body.ticketIds, 'ticketIds');
  return checked.ok ? checked.value : null;
}

// Bulk update tickets
app.put('/tickets/bulk/update', authenticateToken, async (req, res) => {
  try {
    const { updates } = req.body;
    const tenantId = getRequestTenantId(req);
    const userId = req.user.userId;

    const ticketIds = bulkTicketIds(req, res);
    if (!ticketIds) return;

    if (!updates || Object.keys(updates).length === 0) {
      return res.status(400).json(errorResponse('updates object is required'));
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Build dynamic update query
      const allowedFields = ['status', 'priority', 'assigned_to', 'category', 'tags', 'customer_tier'];
      const setClause = [];
      const values = [tenantId];
      let paramIndex = 2;

      // The frontend sends `assignee_id`, the column is `assigned_to`
      const normalizedUpdates = { ...updates };
      if (normalizedUpdates.assignee_id !== undefined && normalizedUpdates.assigned_to === undefined) {
        normalizedUpdates.assigned_to = normalizedUpdates.assignee_id;
      }

      if (typeof updates !== 'object' || Array.isArray(updates)) {
        await client.query('ROLLBACK');
        return badRequest(res, 'updates must be an object.', 'updates');
      }
      if (normalizedUpdates.category !== undefined) {
        const categoryCheck = checkValue(res, text({ max: LIMITS.short, label: 'Category' }), normalizedUpdates.category, 'category');
        if (!categoryCheck.ok) { await client.query('ROLLBACK'); return; }
        normalizedUpdates.category = categoryCheck.value;
      }
      if (normalizedUpdates.status !== undefined && !VALID_TICKET_STATUSES.includes(normalizedUpdates.status)) {
        await client.query('ROLLBACK');
        return sendError(res, `status must be one of: ${VALID_TICKET_STATUSES.join(', ')}`, 400);
      }
      if (normalizedUpdates.priority !== undefined && !VALID_TICKET_PRIORITIES.includes(normalizedUpdates.priority)) {
        await client.query('ROLLBACK');
        return sendError(res, `priority must be one of: ${VALID_TICKET_PRIORITIES.join(', ')}`, 400);
      }

      if (normalizedUpdates.assigned_to !== undefined && !(await isTenantAssignee(tenantId, normalizedUpdates.assigned_to))) {
        await client.query('ROLLBACK');
        return sendError(res, 'assigned_to must be an active member of this tenant', 400);
      }
      if (normalizedUpdates.customer_tier !== undefined) {
        if (isCustomer(req.user)) {
          await client.query('ROLLBACK');
          return sendError(res, 'Only staff can change the customer tier', 403);
        }
        if (!VALID_CUSTOMER_TIERS.includes(normalizedUpdates.customer_tier)) {
          await client.query('ROLLBACK');
          return sendError(res, `customer_tier must be one of: ${VALID_CUSTOMER_TIERS.join(', ')}`, 400);
        }
      }

      // values before the update (workflow triggers report from -> to); best effort
      let previousById = new Map();
      if (normalizedUpdates.assigned_to !== undefined || normalizedUpdates.customer_tier !== undefined) {
        try {
          const prev = await client.query('SELECT id, assigned_to, customer_tier FROM tickets WHERE tenant_id = $1 AND id = ANY($2)', [tenantId, ticketIds]);
          previousById = new Map(prev.rows.map((r) => [r.id, { assigned_to: r.assigned_to ?? null, customer_tier: r.customer_tier ?? null }]));
        } catch { /* the triggers then fire without the previous value */ }
      }

      for (const [key, value] of Object.entries(normalizedUpdates)) {
        if (allowedFields.includes(key)) {
          setClause.push(`${key} = $${paramIndex}`);
          values.push(value);
          paramIndex++;
        }
      }

      // add_tags: ADD to each ticket's tags (the `tags` field above replaces them)
      if (normalizedUpdates.add_tags !== undefined) {
        const raw = normalizedUpdates.add_tags;
        const tags = Array.isArray(raw) ? [...new Set(raw.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean))] : null;
        if (!tags || tags.length === 0 || tags.length > 20 || tags.some((t) => t.length > 50)) {
          await client.query('ROLLBACK');
          return badRequest(res, 'add_tags must be a list of 1 to 20 tags of at most 50 characters.', 'add_tags');
        }
        if (normalizedUpdates.tags !== undefined) {
          await client.query('ROLLBACK');
          return badRequest(res, 'Send either tags (replace) or add_tags (add), not both.', 'add_tags');
        }
        setClause.push(`tags = (SELECT COALESCE(array_agg(DISTINCT t ORDER BY t), '{}'::text[]) FROM unnest(COALESCE(tags, '{}'::text[]) || $${paramIndex}::text[]) AS t)`);
        values.push(tags);
        paramIndex++;
      }

      if (setClause.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json(errorResponse('No valid fields to update'));
      }

      // Add updated_at
      setClause.push(`updated_at = NOW()`);

      // Add ticket IDs for WHERE clause
      const placeholders = ticketIds.map((_, index) => `$${paramIndex + index}`).join(',');
      values.push(...ticketIds);

      const updateQuery = `
        UPDATE tickets 
        SET ${setClause.join(', ')}
        WHERE tenant_id = $1 AND id IN (${placeholders})
        RETURNING id, title, status, priority
      `;

      const result = await client.query(updateQuery, values);

      // Log activity for each updated ticket
      for (const ticket of result.rows) {
        await client.query(
          `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at)
           VALUES ($1, $2, $3, $4, NOW())`,
          [ticket.id, userId, 'bulk_update', JSON.stringify(updates)]
        );
      }

      await client.query('COMMIT');

      for (const ticket of result.rows) {
        businessMetrics.recordTicketOperation('bulk_update', ticket.priority);
        if (normalizedUpdates.status !== undefined) businessMetrics.recordStatusChange('unknown', normalizedUpdates.status); // the old status is not read here
      }

      // Emit WebSocket events. Each event carries the ticket snapshot + `changes` (like the single update does),
      // so workflow-service ticket_updated triggers also fire for bulk updates.
      {
        let snapshots = new Map();
        try {
          const full = await pool.query('SELECT * FROM tickets WHERE tenant_id = $1 AND id = ANY($2)', [tenantId, result.rows.map((t) => t.id)]);
          snapshots = new Map(full.rows.map((t) => [t.id, t]));
        } catch (snapshotError) {
          console.error('Could not load tickets for bulk update events:', snapshotError.message);
        }
        const changes = {};
        for (const key of allowedFields) if (normalizedUpdates[key] !== undefined) changes[key] = normalizedUpdates[key];
        result.rows.forEach(ticket => {
          emitToTenant(io, tenantId, 'ticket_updated', {
            ticketId: ticket.id,
            updates: updates,
            updatedBy: userId,
            ...(snapshots.has(ticket.id) ? { ticket: snapshots.get(ticket.id), tenantId, changes, previous: previousById.get(ticket.id), actorUserId: userId, timestamp: new Date().toISOString() } : {})
          });
        });
      }

      res.json(successResponse({
        updatedCount: result.rowCount,
        updatedTickets: result.rows
      }, `Successfully updated ${result.rowCount} tickets`));

    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

  } catch (error) {
    console.error('Error in bulk update:', error);
    res.status(500).json(errorResponse('Failed to bulk update tickets', error.message));
  }
});

// Bulk delete tickets
app.delete('/tickets/bulk/delete', authenticateToken, async (req, res) => {
  try {

    const tenantId = getRequestTenantId(req);
    const userId = req.user.userId;

    const ticketIds = bulkTicketIds(req, res);
    if (!ticketIds) return;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Hard delete, consistent with the single-ticket delete endpoint (the tickets table has no
      // soft-delete column; comments, activities and custom field values cascade).
      const placeholders = ticketIds.map((_, index) => `$${index + 2}`).join(',');
      const deleteQuery = `
        DELETE FROM tickets
        WHERE tenant_id = $1 AND id IN (${placeholders})
        RETURNING id, title
      `;
      const result = await client.query(deleteQuery, [tenantId, ...ticketIds]);

      await client.query('COMMIT');
      for (let i = 0; i < result.rowCount; i++) businessMetrics.recordTicketOperation('bulk_delete');

      // Remove the matching Kanban cards (non-blocking)
      for (const ticket of result.rows) {
        Promise.resolve(ticketBoardSync.onTicketDeleted(ticket.id, tenantId)).catch(syncError =>
          console.error('Failed to sync bulk ticket deletion with board:', syncError));
      }

      // Emit WebSocket events
      {
        result.rows.forEach(ticket => {
          emitToTenant(io, tenantId, 'ticket_deleted', {
            ticketId: ticket.id,
            deletedBy: userId
          });
        });
      }

      res.json(successResponse({
        deletedCount: result.rowCount,
        deletedTickets: result.rows
      }, `Successfully deleted ${result.rowCount} tickets`));

    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

  } catch (error) {
    console.error('Error in bulk delete:', error);
    res.status(500).json(errorResponse('Failed to bulk delete tickets', error.message));
  }
});

// Bulk add comments
app.post('/tickets/bulk/comment', authenticateToken, async (req, res) => {
  try {
    const { comment } = req.body;
    const tenantId = getRequestTenantId(req);
    const userId = req.user.userId;

    const ticketIds = bulkTicketIds(req, res);
    if (!ticketIds) return;

    const commentCheck = checkValue(res, text({ max: LIMITS.long, multiline: true, label: 'Comment' }), comment, 'comment');
    if (!commentCheck.ok) return;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Verify tickets exist and belong to tenant
      const placeholders = ticketIds.map((_, index) => `$${index + 2}`).join(',');
      const verifyQuery = `
        SELECT id, title FROM tickets 
        WHERE tenant_id = $1 AND id IN (${placeholders})
      `;
      const existingTickets = await client.query(verifyQuery, [tenantId, ...ticketIds]);

      if (existingTickets.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json(errorResponse('No valid tickets found'));
      }

      // Add comments to all tickets
      const commentInserts = existingTickets.rows.map(ticket => 
        client.query(
          `INSERT INTO comments (ticket_id, user_id, tenant_id, content, created_at, updated_at)
           VALUES ($1, $2, $3, $4, NOW(), NOW())
           RETURNING id`,
          [ticket.id, userId, tenantId, comment.trim()]
        )
      );

      const commentResults = await Promise.all(commentInserts);

      // Log activity for each ticket
      for (const ticket of existingTickets.rows) {
        await client.query(
          `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at)
           VALUES ($1, $2, $3, $4, NOW())`,
          [ticket.id, userId, 'bulk_comment', JSON.stringify({ comment: comment.trim() })]
        );
      }

      await client.query('COMMIT');

      // Emit WebSocket events
      {
        existingTickets.rows.forEach(ticket => {
          emitToTenant(io, tenantId, 'comment_added', {
            tenantId,
            ticketId: ticket.id,
            comment: comment.trim(),
            isInternal: false,
            addedBy: userId
          });
        });
      }

      res.json(successResponse({
        commentedCount: existingTickets.rowCount,
        commentedTickets: existingTickets.rows,
        comment: comment.trim()
      }, `Successfully added comment to ${existingTickets.rowCount} tickets`));

    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

  } catch (error) {
    console.error('Error in bulk comment:', error);
    res.status(500).json(errorResponse('Failed to bulk add comments', error.message));
  }
});

// Bulk export tickets to CSV
app.post('/tickets/bulk/export', authenticateToken, async (req, res) => {
  try {

    const tenantId = getRequestTenantId(req);

    const ticketIds = bulkTicketIds(req, res);
    if (!ticketIds) return;

    // Get tickets data
    const placeholders = ticketIds.map((_, index) => `$${index + 2}`).join(',');
    const query = `
      SELECT 
        t.id,
        t.title,
        t.description,
        t.status,
        t.priority,
        t.category,
        t.assigned_to,
        t.created_by,
        t.created_at,
        t.updated_at,
        u1.email as assigned_to_email,
        u2.email as created_by_email
      FROM tickets t
      LEFT JOIN users u1 ON t.assigned_to = u1.id
      LEFT JOIN users u2 ON t.created_by = u2.id
      WHERE t.tenant_id = $1 AND t.id IN (${placeholders})
      ORDER BY t.created_at DESC
    `;

    const result = await pool.query(query, [tenantId, ...ticketIds]);

    if (result.rowCount === 0) {
      return res.status(404).json(errorResponse('No tickets found'));
    }

    // One extra column per active custom field, filled from the values of each ticket
    const csvContent = await ticketsToCsv(pool, tenantId, result.rows);

    // Set headers for CSV download
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="tickets_export_${new Date().toISOString().split('T')[0]}.csv"`);
    res.setHeader('Content-Length', Buffer.byteLength(csvContent));

    res.send(csvContent);

  } catch (error) {
    console.error('Error in bulk export:', error);
    res.status(500).json(errorResponse('Failed to export tickets', error.message));
  }
});

// ========================================
// CUSTOM FIELDS MANAGEMENT ENDPOINTS
// ========================================

// The definitions API (GET/POST/PUT/DELETE /custom-fields/definitions) lives in custom-fields-routes.js next to the
// richer /custom-fields/dynamic API, so both share one validation path.

// Get custom field values for a ticket (customers: their own ticket, without staff-only fields)
const dataSourceFailures = new Map();
app.get('/tickets/:ticketId/custom-fields', authenticateToken, async (req, res) => {
  try {
    const { ticketId } = req.params;
    const tenantId = getRequestTenantId(req);

    // Verify ticket belongs to tenant
    const ticketCheck = await pool.query('SELECT id FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId]);
    if (ticketCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }

    // Values come with the label people see (data source dropdowns store a value and show a label) and with the values that are
    // no longer in the list; a data source nobody has cached yet is fetched once, and one that fails is not retried for a minute.
    const refresh = async (field) => {
      const failedAt = dataSourceFailures.get(field.data_source_id);
      if (failedAt && Date.now() - failedAt < 60_000) return null;
      try {
        const ds = (await pool.query('SELECT * FROM custom_field_data_sources WHERE id = $1 AND tenant_id = $2', [field.data_source_id, tenantId])).rows[0];
        return ds ? (await refreshDataSourceCache(pool, tenantId, ds)).options : null;
      } catch {
        dataSourceFailures.set(field.data_source_id, Date.now());
        return null;
      }
    };
    res.json(successResponse(await readTicketValues(pool, tenantId, ticketId, { customer: isCustomer(req.user), labels: true, refresh })));
  } catch (error) {
    console.error('Error fetching custom field values:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch custom field values' });
  }
});

// Save custom field values for a ticket. Body: { fieldValues: [{ fieldId, value }] }. Only the listed fields change;
// an empty value clears the field. Every value is checked against its field definition (400 with `errors` by field id).
app.post('/tickets/:ticketId/custom-fields', authenticateToken, async (req, res) => {
  try {
    const { ticketId } = req.params;
    const tenantId = getRequestTenantId(req);

    const ticket = (await pool.query('SELECT id, category FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId])).rows[0];
    if (!ticket) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    if (!Array.isArray(req.body?.fieldValues)) {
      return res.status(400).json({ success: false, error: 'fieldValues must be an array' });
    }

    const rows = await loadFieldRows(pool, tenantId);
    const { errors, changes } = validateTicketValueUpdate(rows, req.body.fieldValues, { category: ticket.category });
    if (Object.keys(errors).length > 0) {
      return res.status(400).json({
        success: false,
        error: 'Some custom field values are not valid',
        errors,
        fieldErrors: errorSummary(rows, errors),
      });
    }

    const client = await pool.connect();
    let changed;
    try {
      await client.query('BEGIN');
      changed = await writeTicketValues(client, tenantId, ticketId, changes);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const historyDetails = await customFieldActivityDetailsFor(pool, tenantId, changed);
    for (const [i] of changed.entries()) {
      await recordActivity(pool, {
        ticketId,
        userId: req.user.userId,
        action: 'custom_field_changed',
        details: historyDetails[i],
      }).catch((e) => console.error('Could not record the custom field change:', e.message));
    }

    if (changed.length > 0) {
      try {
        const full = (await pool.query('SELECT * FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId])).rows[0];
        const map = await readCustomFieldMap(pool, tenantId, ticketId);
        emitToTenant(io, tenantId, 'ticket_updated', {
          ticketId,
          ticket: { ...full, custom_fields: map },
          tenantId,
          changes: { custom_fields: Object.fromEntries(changed.map((c) => [c.row.name, displayValue(c.row.field_type, c.to) || null])) },
          actorUserId: req.user?.userId || null,
          timestamp: new Date().toISOString(),
        });
      } catch (eventError) {
        console.error('Failed to emit ticket_updated event:', eventError);
      }
    }

    res.json(successResponse({ changed: changed.length }, 'Custom field values saved successfully'));
  } catch (error) {
    console.error('Error saving custom field values:', error);
    res.status(500).json({ success: false, error: 'Failed to save custom field values' });
  }
});

// Get tenant categories
app.get('/tenants/categories', authenticateToken, async (req, res) => {
  try {
    const query = `
      SELECT ticket_categories as categories
      FROM tenant_settings 
      WHERE tenant_id = $1
    `;
    
    const result = await pool.query(query, [getRequestTenantId(req)]);
    
    const categories = result.rows.length > 0 
      ? result.rows[0].categories 
      : ['General', 'Technical', 'Billing', 'Feature Request'];
    
    res.json(successResponse({ categories }));
    
  } catch (error) {
    console.error('Error fetching tenant categories:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tenant categories',
      details: error.message
    });
  }
});

// ========================================
// SLA MANAGEMENT ENDPOINTS
// ========================================

// Get all SLA policies for tenant
app.get('/sla/policies', authenticateToken, async (req, res) => {
  try {
    const query = `
      SELECT 
        id,
        name,
        description,
        priority,
        category,
        first_response_time,
        response_time,
        resolution_time,
        business_hours_only,
        business_hours_start,
        business_hours_end,
        business_days,
        timezone,
        escalation_enabled,
        escalation_time,
        escalation_assignee_id,
        is_active,
        created_at,
        updated_at
      FROM sla_policies 
      WHERE tenant_id = $1 
      ORDER BY priority DESC, name ASC
    `;
    
    const result = await pool.query(query, [getRequestTenantId(req)]);
    
    res.json(successResponse({ 
      policies: result.rows,
      total: result.rows.length 
    }));
    
  } catch (error) {
    console.error('Error fetching SLA policies:', error);
    res.status(500).json(errorResponse('Failed to fetch SLA policies', error.message));
  }
});

// Get specific SLA policy
app.get('/sla/policies/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    
    const query = `
      SELECT * FROM sla_policies 
      WHERE id = $1 AND tenant_id = $2
    `;
    
    const result = await pool.query(query, [id, getRequestTenantId(req)]);
    
    if (result.rows.length === 0) {
      return res.status(404).json(errorResponse('SLA policy not found'));
    }
    
    res.json(successResponse({ policy: result.rows[0] }));
    
  } catch (error) {
    console.error('Error fetching SLA policy:', error);
    res.status(500).json(errorResponse('Failed to fetch SLA policy', error.message));
  }
});

// Create new SLA policy
app.post('/sla/policies', authenticateToken, async (req, res) => {
  try {
    const {
      name,
      description,
      priority,
      category,
      first_response_time,
      response_time,
      resolution_time,
      business_hours_only = false,
      business_hours_start = '09:00:00',
      business_hours_end = '17:00:00',
      business_days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
      timezone = 'UTC',
      escalation_enabled = false,
      escalation_time = null,
      escalation_assignee_id = null
    } = req.body;

    if (!name || !first_response_time || !response_time || !resolution_time) {
      return res.status(400).json(errorResponse('Missing required fields'));
    }

    const query = `
      INSERT INTO sla_policies (
        tenant_id, name, description, priority, category,
        first_response_time, response_time, resolution_time,
        business_hours_only, business_hours_start, business_hours_end,
        business_days, timezone, escalation_enabled, escalation_time,
        escalation_assignee_id, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      RETURNING *
    `;

    const values = [
      getRequestTenantId(req), name, description, priority, category,
      first_response_time, response_time, resolution_time,
      business_hours_only, business_hours_start, business_hours_end,
      business_days, timezone, escalation_enabled, escalation_time,
      escalation_assignee_id, req.user.id
    ];

    const result = await pool.query(query, values);
    
    res.status(201).json(successResponse({ 
      policy: result.rows[0] 
    }, 'SLA policy created successfully'));

  } catch (error) {
    console.error('Error creating SLA policy:', error);
    res.status(500).json(errorResponse('Failed to create SLA policy', error.message));
  }
});

// Update SLA policy
app.put('/sla/policies/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      name,
      description,
      priority,
      category,
      first_response_time,
      response_time,
      resolution_time,
      business_hours_only,
      business_hours_start,
      business_hours_end,
      business_days,
      timezone,
      escalation_enabled,
      escalation_time,
      escalation_assignee_id,
      is_active
    } = req.body;

    const query = `
      UPDATE sla_policies 
      SET 
        name = COALESCE($3, name),
        description = COALESCE($4, description),
        priority = COALESCE($5, priority),
        category = COALESCE($6, category),
        first_response_time = COALESCE($7, first_response_time),
        response_time = COALESCE($8, response_time),
        resolution_time = COALESCE($9, resolution_time),
        business_hours_only = COALESCE($10, business_hours_only),
        business_hours_start = COALESCE($11, business_hours_start),
        business_hours_end = COALESCE($12, business_hours_end),
        business_days = COALESCE($13, business_days),
        timezone = COALESCE($14, timezone),
        escalation_enabled = COALESCE($15, escalation_enabled),
        escalation_time = COALESCE($16, escalation_time),
        escalation_assignee_id = COALESCE($17, escalation_assignee_id),
        is_active = COALESCE($18, is_active),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND tenant_id = $2
      RETURNING *
    `;

    const values = [
      id, getRequestTenantId(req), name, description, priority, category,
      first_response_time, response_time, resolution_time,
      business_hours_only, business_hours_start, business_hours_end,
      business_days, timezone, escalation_enabled, escalation_time,
      escalation_assignee_id, is_active
    ];

    const result = await pool.query(query, values);

    if (result.rows.length === 0) {
      return res.status(404).json(errorResponse('SLA policy not found'));
    }

    res.json(successResponse({ 
      policy: result.rows[0] 
    }, 'SLA policy updated successfully'));

  } catch (error) {
    console.error('Error updating SLA policy:', error);
    res.status(500).json(errorResponse('Failed to update SLA policy', error.message));
  }
});

// Delete SLA policy
app.delete('/sla/policies/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    
    const query = `
      DELETE FROM sla_policies 
      WHERE id = $1 AND tenant_id = $2
      RETURNING id
    `;
    
    const result = await pool.query(query, [id, getRequestTenantId(req)]);
    
    if (result.rows.length === 0) {
      return res.status(404).json(errorResponse('SLA policy not found'));
    }
    
    res.json(successResponse(null, 'SLA policy deleted successfully'));
    
  } catch (error) {
    console.error('Error deleting SLA policy:', error);
    res.status(500).json(errorResponse('Failed to delete SLA policy', error.message));
  }
});

// Get SLA metrics for a ticket
app.get('/sla/metrics/ticket/:ticketId', authenticateToken, async (req, res) => {
  try {
    const { ticketId } = req.params;
    
    const query = `
      SELECT 
        sm.*,
        sp.name as policy_name,
        sp.first_response_time as policy_first_response,
        sp.response_time as policy_response_time,
        sp.resolution_time as policy_resolution_time
      FROM sla_metrics sm
      JOIN sla_policies sp ON sm.sla_policy_id = sp.id
      WHERE sm.ticket_id = $1 AND sm.tenant_id = $2
      ORDER BY sm.created_at DESC
    `;
    
    const result = await pool.query(query, [ticketId, getRequestTenantId(req)]);
    
    res.json(successResponse({ 
      metrics: result.rows,
      total: result.rows.length 
    }));
    
  } catch (error) {
    console.error('Error fetching SLA metrics:', error);
    res.status(500).json(errorResponse('Failed to fetch SLA metrics', error.message));
  }
});

// Get SLA breach alerts
app.get('/sla/breaches', authenticateToken, async (req, res) => {
  try {
    const { 
      page = 1, 
      limit = 20, 
      severity,
      acknowledged,
      breach_type 
    } = req.query;
    
    const offset = (page - 1) * limit;
    let whereConditions = ['sba.tenant_id = $1'];
    let queryParams = [getRequestTenantId(req)];
    let paramIndex = 2;
    
    if (severity) {
      whereConditions.push(`sba.severity = $${paramIndex}`);
      queryParams.push(severity);
      paramIndex++;
    }
    
    if (acknowledged !== undefined) {
      whereConditions.push(`sba.acknowledged = $${paramIndex}`);
      queryParams.push(acknowledged === 'true');
      paramIndex++;
    }
    
    if (breach_type) {
      whereConditions.push(`sba.breach_type = $${paramIndex}`);
      queryParams.push(breach_type);
      paramIndex++;
    }
    
    const whereClause = whereConditions.join(' AND ');
    
    const query = `
      SELECT 
        sba.*,
        t.title as ticket_title,
        t.status as ticket_status,
        sm.status as metric_status,
        sp.name as policy_name,
        COUNT(*) OVER() as total_count
      FROM sla_breach_alerts sba
      JOIN tickets t ON sba.ticket_id = t.id
      JOIN sla_metrics sm ON sba.sla_metric_id = sm.id
      JOIN sla_policies sp ON sm.sla_policy_id = sp.id
      WHERE ${whereClause}
      ORDER BY sba.breach_time DESC
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;
    
    queryParams.push(limit, offset);
    
    const result = await pool.query(query, queryParams);
    
    const totalCount = result.rows.length > 0 ? parseInt(result.rows[0].total_count) : 0;
    const totalPages = Math.ceil(totalCount / limit);
    
    res.json(successResponse({
      breaches: result.rows.map(row => {
        const { total_count, ...breach } = row;
        return breach;
      }),
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: totalCount,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1
      }
    }));
    
  } catch (error) {
    console.error('Error fetching SLA breaches:', error);
    res.status(500).json(errorResponse('Failed to fetch SLA breaches', error.message));
  }
});

// Acknowledge SLA breach
app.put('/sla/breaches/:id/acknowledge', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    
    const query = `
      UPDATE sla_breach_alerts 
      SET 
        acknowledged = true,
        acknowledged_by = $2,
        acknowledged_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND tenant_id = $3
      RETURNING *
    `;
    
    const result = await pool.query(query, [id, req.user.id, getRequestTenantId(req)]);
    
    if (result.rows.length === 0) {
      return res.status(404).json(errorResponse('SLA breach alert not found'));
    }
    
    res.json(successResponse({ 
      breach: result.rows[0] 
    }, 'SLA breach acknowledged successfully'));
    
  } catch (error) {
    console.error('Error acknowledging SLA breach:', error);
    res.status(500).json(errorResponse('Failed to acknowledge SLA breach', error.message));
  }
});

// Get SLA dashboard metrics
app.get('/sla/dashboard', authenticateToken, async (req, res) => {
  try {
    const { timeframe = '30d' } = req.query;
    
    // Calculate date range
    let dateFilter = '';
    const now = new Date();
    let startDate = null;
    
    if (timeframe === '7d') {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (timeframe === '30d') {
      startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    } else if (timeframe === '90d') {
      startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    }
    
    if (startDate) {
      dateFilter = `AND sm.created_at >= '${startDate.toISOString()}'`;
    }
    
    // Get overall SLA performance
    const performanceQuery = `
      SELECT 
        COUNT(*) as total_tickets,
        COUNT(CASE WHEN first_response_breached = false THEN 1 END) as first_response_met,
        COUNT(CASE WHEN response_time_breached = false THEN 1 END) as response_time_met,
        COUNT(CASE WHEN resolution_time_breached = false THEN 1 END) as resolution_time_met,
        AVG(first_response_time) as avg_first_response_time,
        AVG(total_response_time) as avg_response_time,
        AVG(resolution_time) as avg_resolution_time
      FROM sla_metrics sm
      WHERE sm.tenant_id = $1 ${dateFilter}
    `;
    
    // Get breach statistics
    const breachQuery = `
      SELECT 
        breach_type,
        severity,
        COUNT(*) as breach_count
      FROM sla_breach_alerts sba
      WHERE sba.tenant_id = $1 ${dateFilter.replace('sm.', 'sba.')}
      GROUP BY breach_type, severity
      ORDER BY breach_count DESC
    `;
    
    // Get policy performance
    const policyQuery = `
      SELECT 
        sp.name as policy_name,
        sp.id as policy_id,
        COUNT(sm.id) as tickets_count,
        COUNT(CASE WHEN sm.first_response_breached = false THEN 1 END) as first_response_met,
        COUNT(CASE WHEN sm.resolution_time_breached = false THEN 1 END) as resolution_met
      FROM sla_policies sp
      LEFT JOIN sla_metrics sm ON sp.id = sm.sla_policy_id AND sm.tenant_id = $1 ${dateFilter}
      WHERE sp.tenant_id = $1 AND sp.is_active = true
      GROUP BY sp.id, sp.name
      ORDER BY tickets_count DESC
    `;
    
    const [performance, breaches, policies] = await Promise.all([
      pool.query(performanceQuery, [getRequestTenantId(req)]),
      pool.query(breachQuery, [getRequestTenantId(req)]),
      pool.query(policyQuery, [getRequestTenantId(req)])
    ]);
    
    const performanceData = performance.rows[0] || {
      total_tickets: 0,
      first_response_met: 0,
      response_time_met: 0,
      resolution_time_met: 0,
      avg_first_response_time: 0,
      avg_response_time: 0,
      avg_resolution_time: 0
    };
    
    res.json(successResponse({
      performance: {
        totalTickets: parseInt(performanceData.total_tickets),
        firstResponseRate: performanceData.total_tickets > 0 
          ? Math.round((performanceData.first_response_met / performanceData.total_tickets) * 100) 
          : 0,
        responseTimeRate: performanceData.total_tickets > 0 
          ? Math.round((performanceData.response_time_met / performanceData.total_tickets) * 100) 
          : 0,
        resolutionRate: performanceData.total_tickets > 0 
          ? Math.round((performanceData.resolution_time_met / performanceData.total_tickets) * 100) 
          : 0,
        avgFirstResponseTime: Math.round(parseFloat(performanceData.avg_first_response_time) || 0),
        avgResponseTime: Math.round(parseFloat(performanceData.avg_response_time) || 0),
        avgResolutionTime: Math.round(parseFloat(performanceData.avg_resolution_time) || 0)
      },
      breaches: breaches.rows,
      policyPerformance: policies.rows
    }));
    
  } catch (error) {
    console.error('Error fetching SLA dashboard:', error);
    res.status(500).json(errorResponse('Failed to fetch SLA dashboard', error.message));
  }
});

// SECURE DATA SOURCES ENDPOINTS

// The custom_field_data_sources table is defined by database/migrations/000_base_schema.sql (+031). This
// service is the only runtime owner of its rows (the /custom-fields/data-sources routes below). The
// CREATE TABLE IF NOT EXISTS here only exists so the service also works on a database that was set up
// without the migrations; it MUST stay identical to the migration's column set (source_type/url/auth_config
// shape - the {type, configuration} shape of the old configuration-service scripts is obsolete).
const createDataSourceTable = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS custom_field_data_sources (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        source_type VARCHAR(50) DEFAULT 'api',
        url TEXT NOT NULL,
        method VARCHAR(10) DEFAULT 'GET',
        auth_config JSONB NOT NULL,
        enhanced_auth_config JSONB DEFAULT '{}',
        headers JSONB,
        query_params JSONB,
        request_body JSONB,
        db_config JSONB DEFAULT '{}',
        file_config JSONB DEFAULT '{}',
        ssl_config JSONB DEFAULT '{}',
        data_path VARCHAR(255),
        options_field VARCHAR(100),
        value_field VARCHAR(100),
        label_field VARCHAR(100),
        cache_duration_ms INTEGER DEFAULT 300000,
        cache_mode VARCHAR(20) DEFAULT 'realtime',
        cache_ttl_hours INTEGER DEFAULT 24,
        validate_response BOOLEAN DEFAULT true,
        expected_response_format VARCHAR(20) DEFAULT 'json',
        last_sync_at TIMESTAMPTZ,
        sync_status VARCHAR(20) DEFAULT 'idle',
        cached_record_count INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      
      ALTER TABLE custom_field_data_sources ADD COLUMN IF NOT EXISTS webhook_config JSONB DEFAULT '{}';
      CREATE INDEX IF NOT EXISTS idx_data_sources_tenant ON custom_field_data_sources(tenant_id);
    `);
    console.log('📊 Data sources table ready');
  } catch (error) {
    console.error('Error creating data sources table:', error);
  }
};

// Initialize data sources table
createDataSourceTable();

// Update custom_field_definitions table to include data source fields
const updateCustomFieldsTable = async () => {
  try {
    // Add data source fields to custom_field_definitions table
    await pool.query(`
      ALTER TABLE custom_field_definitions 
      ADD COLUMN IF NOT EXISTS data_source_id UUID REFERENCES custom_field_data_sources(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS data_source_type VARCHAR(20) DEFAULT 'none',
      ADD COLUMN IF NOT EXISTS dynamic_options BOOLEAN DEFAULT false;
      
      CREATE INDEX IF NOT EXISTS idx_custom_fields_data_source ON custom_field_definitions(data_source_id);
    `);
    console.log('📝 Custom fields table updated with data source support');
  } catch (error) {
    console.error('Error updating custom fields table:', error);
  }
};

// Update custom fields table
updateCustomFieldsTable();

// GET /custom-fields/data-sources - Get all data sources for tenant
app.get('/custom-fields/data-sources', authenticateToken, async (req, res) => {
  try {
    const query = `
      SELECT 
        id,
        name,
        description,
        source_type,
        url,
        method,
        auth_config,
        headers,
        query_params,
        request_body,
        data_path,
        options_field,
        value_field,
        label_field,
        cache_duration_ms,
        validate_response,
        expected_response_format,
        created_at,
        updated_at,
        last_sync_at,
        sync_status,
        cached_record_count,
        db_config,
        file_config,
        webhook_config
      FROM custom_field_data_sources
      WHERE tenant_id = $1
      ORDER BY name
    `;

    const result = await pool.query(query, [getRequestTenantId(req)]);

    // database / file / webhook rows never leave with their sealed secrets (publicSourceRow)
    res.json(successResponse(result.rows.map(publicSourceRow)));
  } catch (error) {
    console.error('Error fetching data sources:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch data sources',
      details: error.message
    });
  }
});

// POST /custom-fields/data-sources - Create new data source
app.post('/custom-fields/data-sources', authenticateToken, async (req, res) => {
  try {
    const {
      name,
      description,
      source_type = 'api',
      url,
      method = 'GET',
      auth_config,
      headers,
      query_params,
      request_body,
      data_path,
      options_field,
      value_field,
      label_field,
      cache_duration_ms = 300000,
      validate_response = true,
      expected_response_format = 'json'
    } = req.body;

    // Database, file and webhook sources have their own validation and storage (data-source-types.js)
    if (source_type !== 'api') {
      if (!SOURCE_TYPES.includes(source_type)) {
        return res.status(400).json({ success: false, error: `Invalid source_type. Must be one of: ${SOURCE_TYPES.join(', ')}` });
      }
      try {
        const created = await createTypedSource(pool, getRequestTenantId(req), req.body);
        return res.status(201).json(successResponse(
          { ...publicSourceRow(created.row), ...(created.webhookSecret ? { webhook_secret: created.webhookSecret } : {}) },
          'Data source created successfully'
        ));
      } catch (error) {
        if (error instanceof DataSourceError) return res.status(error.status || 400).json({ success: false, error: error.message });
        throw error;
      }
    }

    // Validate required fields
    if (!name || !url || !auth_config) {
      return res.status(400).json({
        success: false,
        error: 'Name, URL, and auth_config are required'
      });
    }

    // Validate source_type
    // (api only from here: the other types returned above)

    // Validate URL format
    try {
      new URL(url);
    } catch {
      return res.status(400).json({
        success: false,
        error: 'Invalid URL format'
      });
    }

    const insertQuery = `
      INSERT INTO custom_field_data_sources (
        tenant_id, name, description, source_type, url, method, auth_config,
        headers, query_params, request_body, data_path,
        options_field, value_field, label_field, cache_duration_ms,
        validate_response, expected_response_format
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      RETURNING *
    `;

    const result = await pool.query(insertQuery, [
      getRequestTenantId(req),
      name,
      description,
      source_type,
      url,
      method,
      auth_config,
      headers,
      query_params,
      request_body,
      data_path,
      options_field,
      value_field,
      label_field,
      cache_duration_ms,
      validate_response,
      expected_response_format
    ]);

    res.status(201).json(successResponse(result.rows[0], 'Data source created successfully'));
  } catch (error) {
    console.error('Error creating data source:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create data source',
      details: error.message
    });
  }
});

// A data source id is a UUID; anything else is a plain 404 (it used to reach the database and fail with a 500)
const requireDataSourceId = (req, res, next) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id) ? next() : res.status(404).json({ success: false, error: 'Data source not found' });

// PUT /custom-fields/data-sources/:id - Update data source
app.put('/custom-fields/data-sources/:id', authenticateToken, requireDataSourceId, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      name,
      description,
      url,
      method,
      auth_config,
      headers,
      query_params,
      request_body,
      data_path,
      options_field,
      value_field,
      label_field,
      cache_duration_ms,
      validate_response,
      expected_response_format
    } = req.body;

    // Verify data source belongs to tenant
    const existingDataSource = await pool.query(
      'SELECT * FROM custom_field_data_sources WHERE id = $1 AND tenant_id = $2',
      [id, getRequestTenantId(req)]
    );

    if (existingDataSource.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Data source not found'
      });
    }

    if (existingDataSource.rows[0].source_type !== 'api') {
      try {
        const updated = await updateTypedSource(pool, getRequestTenantId(req), existingDataSource.rows[0], req.body || {});
        return res.json(successResponse(publicSourceRow(updated), 'Data source updated successfully'));
      } catch (error) {
        if (error instanceof DataSourceError) return res.status(error.status || 400).json({ success: false, error: error.message });
        throw error;
      }
    }

    const updateQuery = `
      UPDATE custom_field_data_sources 
      SET 
        name = COALESCE($1, name),
        description = COALESCE($2, description),
        url = COALESCE($3, url),
        method = COALESCE($4, method),
        auth_config = COALESCE($5, auth_config),
        headers = COALESCE($6, headers),
        query_params = COALESCE($7, query_params),
        request_body = COALESCE($8, request_body),
        data_path = COALESCE($9, data_path),
        options_field = COALESCE($10, options_field),
        value_field = COALESCE($11, value_field),
        label_field = COALESCE($12, label_field),
        cache_duration_ms = COALESCE($13, cache_duration_ms),
        validate_response = COALESCE($14, validate_response),
        expected_response_format = COALESCE($15, expected_response_format),
        updated_at = now()
      WHERE id = $16 AND tenant_id = $17
      RETURNING *
    `;

    const result = await pool.query(updateQuery, [
      name,
      description,
      url,
      method,
      auth_config,
      headers,
      query_params,
      request_body,
      data_path,
      options_field,
      value_field,
      label_field,
      cache_duration_ms,
      validate_response,
      expected_response_format,
      id,
      getRequestTenantId(req)
    ]);

    res.json(successResponse(result.rows[0], 'Data source updated successfully'));
  } catch (error) {
    console.error('Error updating data source:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update data source',
      details: error.message
    });
  }
});

// DELETE /custom-fields/data-sources/:id - Delete data source
app.delete('/custom-fields/data-sources/:id', authenticateToken, requireDataSourceId, async (req, res) => {
  try {
    const { id } = req.params;

    // Verify data source belongs to tenant
    const existingDataSource = await pool.query(
      'SELECT id FROM custom_field_data_sources WHERE id = $1 AND tenant_id = $2',
      [id, getRequestTenantId(req)]
    );

    if (existingDataSource.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Data source not found'
      });
    }

    await pool.query(
      'DELETE FROM custom_field_data_sources WHERE id = $1 AND tenant_id = $2',
      [id, getRequestTenantId(req)]
    );

    res.json(successResponse(null, 'Data source deleted successfully'));
  } catch (error) {
    console.error('Error deleting data source:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete data source',
      details: error.message
    });
  }
});

// POST /custom-fields/data-sources/test, /:id/test and /:id/sync live in data-sources-routes.js: every outbound
// request of a data source goes through the SSRF guard there.

// =====================================================================
// CMDB INTEGRATION ENDPOINTS
// =====================================================================

// Get configuration items linked to a ticket
app.get('/api/tickets/:ticketId/configuration-items', authenticateToken, async (req, res) => {
  try {
    const { ticketId } = req.params;
    const tenant_id = getRequestTenantId(req); // req.user only carries camelCase fields

    // Verify ticket belongs to user's tenant
    const ticketCheck = await pool.query(
      'SELECT id FROM tickets WHERE id = $1 AND tenant_id = $2',
      [ticketId, tenant_id]
    );

    if (ticketCheck.rows.length === 0) {
      return sendError(res, 'Ticket not found', 404);
    }

    // Get linked configuration items
    const query = `
      SELECT ci.*, tcl.linked_at, tcl.link_type
      FROM ticket_ci_links tcl
      JOIN configuration_items ci ON tcl.configuration_item_id = ci.id
      WHERE tcl.ticket_id = $1 AND ci.tenant_id = $2
      ORDER BY tcl.linked_at DESC
    `;

    const result = await pool.query(query, [ticketId, tenant_id]);
    res.json(successResponse(result.rows));

  } catch (error) {
    console.error('Error fetching ticket configuration items:', error);
    sendError(res, 'Failed to fetch configuration items');
  }
});

// Link configuration item to ticket
app.post('/api/tickets/:ticketId/configuration-items', authenticateToken, async (req, res) => {
  try {
    const { ticketId } = req.params;
    const { configuration_item_id, link_type = 'affected' } = req.body;
    const tenant_id = getRequestTenantId(req); // req.user only carries camelCase fields
    const user_id = req.user.userId;

    if (!configuration_item_id) {
      return sendError(res, 'Configuration item ID is required', 400);
    }

    // Verify ticket belongs to user's tenant
    const ticketCheck = await pool.query(
      'SELECT id FROM tickets WHERE id = $1 AND tenant_id = $2',
      [ticketId, tenant_id]
    );

    if (ticketCheck.rows.length === 0) {
      return sendError(res, 'Ticket not found', 404);
    }

    // Verify configuration item exists and belongs to tenant
    const ciCheck = await pool.query(
      'SELECT id, name FROM configuration_items WHERE id = $1 AND tenant_id = $2',
      [configuration_item_id, tenant_id]
    );

    if (ciCheck.rows.length === 0) {
      return sendError(res, 'Configuration item not found', 404);
    }

    // Check if link already exists
    const existingLink = await pool.query(
      'SELECT id FROM ticket_ci_links WHERE ticket_id = $1 AND configuration_item_id = $2',
      [ticketId, configuration_item_id]
    );

    if (existingLink.rows.length > 0) {
      return sendError(res, 'Configuration item already linked to this ticket', 409);
    }

    // Create the link
    const linkQuery = `
      INSERT INTO ticket_ci_links (ticket_id, configuration_item_id, link_type, linked_by)
      VALUES ($1, $2, $3, $4)
      RETURNING *
    `;

    const linkResult = await pool.query(linkQuery, [ticketId, configuration_item_id, link_type, user_id]);

    // Log the activity
    await pool.query(
      `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at)
       VALUES ($1, $2, 'ci_linked', $3, NOW())`,
      [
        ticketId, 
        user_id, 
        JSON.stringify({ description: `Linked configuration item: ${ciCheck.rows[0].name}`, configuration_item_id })
      ]
    );

    // Emit socket event for real-time updates
    emitToTenant(io, tenant_id, 'ticket_updated', {
      ticketId,
      tenant_id,
      action: 'ci_linked',
      configuration_item: ciCheck.rows[0]
    });

    res.status(201).json(successResponse(linkResult.rows[0], 'Configuration item linked successfully'));

  } catch (error) {
    console.error('Error linking configuration item:', error);
    sendError(res, 'Failed to link configuration item');
  }
});

// Unlink configuration item from ticket
app.delete('/api/tickets/:ticketId/configuration-items/:ciId', authenticateToken, async (req, res) => {
  try {
    const { ticketId, ciId } = req.params;
    const tenant_id = getRequestTenantId(req); // req.user only carries camelCase fields
    const user_id = req.user.userId;

    // Verify ticket belongs to user's tenant
    const ticketCheck = await pool.query(
      'SELECT id FROM tickets WHERE id = $1 AND tenant_id = $2',
      [ticketId, tenant_id]
    );

    if (ticketCheck.rows.length === 0) {
      return sendError(res, 'Ticket not found', 404);
    }

    // Get CI name for logging
    const ciInfo = await pool.query(
      'SELECT name FROM configuration_items WHERE id = $1 AND tenant_id = $2',
      [ciId, tenant_id]
    );

    // Remove the link
    const deleteResult = await pool.query(
      `DELETE FROM ticket_ci_links 
       WHERE ticket_id = $1 AND configuration_item_id = $2
       AND EXISTS (
         SELECT 1 FROM configuration_items ci 
         WHERE ci.id = $2 AND ci.tenant_id = $3
       )
       RETURNING *`,
      [ticketId, ciId, tenant_id]
    );

    if (deleteResult.rows.length === 0) {
      return sendError(res, 'Configuration item link not found', 404);
    }

    // Log the activity
    if (ciInfo.rows.length > 0) {
      await pool.query(
        `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at)
         VALUES ($1, $2, 'ci_unlinked', $3, NOW())`,
        [
          ticketId, 
          user_id, 
          JSON.stringify({ description: `Unlinked configuration item: ${ciInfo.rows[0].name}` })
        ]
      );
    }

    // Emit socket event for real-time updates
    emitToTenant(io, tenant_id, 'ticket_updated', {
      ticketId,
      tenant_id,
      action: 'ci_unlinked',
      configuration_item_id: ciId
    });

    res.json(successResponse(null, 'Configuration item unlinked successfully'));

  } catch (error) {
    console.error('Error unlinking configuration item:', error);
    sendError(res, 'Failed to unlink configuration item');
  }
});

// Get tickets affecting a specific configuration item
app.get('/api/configuration-items/:ciId/tickets', authenticateToken, async (req, res) => {
  try {
    const { ciId } = req.params;
    const tenant_id = getRequestTenantId(req); // req.user only carries camelCase fields
    const { status, limit = 50, offset = 0 } = req.query;

    // Verify CI belongs to user's tenant
    const ciCheck = await pool.query(
      'SELECT id, name FROM configuration_items WHERE id = $1 AND tenant_id = $2',
      [ciId, tenant_id]
    );

    if (ciCheck.rows.length === 0) {
      return sendError(res, 'Configuration item not found', 404);
    }

    let query = `
      SELECT t.*, tcl.link_type, tcl.linked_at,
             u.username as assigned_to_name
      FROM ticket_ci_links tcl
      JOIN tickets t ON tcl.ticket_id = t.id
      LEFT JOIN users u ON t.assigned_to = u.id
      WHERE tcl.configuration_item_id = $1 AND t.tenant_id = $2
    `;

    const queryParams = [ciId, tenant_id];
    let paramCount = 2;

    if (status) {
      paramCount++;
      query += ` AND t.status = $${paramCount}`;
      queryParams.push(status);
    }

    query += ` ORDER BY tcl.linked_at DESC LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}`;
    queryParams.push(limit, offset);

    const result = await pool.query(query, queryParams);
    res.json(successResponse(result.rows));

  } catch (error) {
    console.error('Error fetching CI tickets:', error);
    sendError(res, 'Failed to fetch tickets');
  }
});

// Feature routers (merge + links, canned responses, CSAT): see ./routes/index.js
(await import('./routes/index.js')).installTicketFeatures(app, { pool, authenticateToken, notificationHelper, emit: (tenantId, event, payload) => emitToTenant(io, tenantId, event, payload), onStatusChanged: (id, status, tenantId) => ticketBoardSync.onTicketStatusChanged(id, status, tenantId) });

// Internal inbound-channel routes (e-mail-to-ticket, webhooks, Slack) and custom field templates / import-export / analytics
registerInboundRoutes(app, { pool, io });
registerCustomFieldRoutes(app, { pool, authenticateToken, getRequestTenantId });
registerDataSourceRoutes(app, { pool, authenticateToken, getRequestTenantId });
registerDataSourceTypeRoutes(app, { pool, authenticateToken, getRequestTenantId });

// Error handling middleware
watchPool(pool);
app.use(errorHandler);

// Start server
server.listen(PORT, () => {
  console.log(`\n🎫 === FlowTicket Ticket Service ===`);
  console.log(`📍 Service running on port ${PORT}`);
  console.log(`🌐 Health check: http://localhost:${PORT}/health`);
  console.log(`🎫 Tickets API: http://localhost:${PORT}/tickets`);
  console.log(`🔌 Socket.IO enabled for workflow events`);
  console.log(`⏰ Started at: ${new Date().toISOString()}`);
  console.log('=========================================\n');
});

export default app;
export { io };
