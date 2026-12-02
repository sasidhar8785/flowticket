// SLA Service - policies, holidays, per-ticket SLA tracking (business hours, pauses), breach recording and escalation.
//
// How the clock works (details in sla-engine.cjs / sla-calendar.cjs):
//   - starts at ticket creation, runs inside the policy calendar (business hours / days / tenant holidays / timezone),
//   - pauses while the ticket is `waiting` and after it is resolved/closed,
//   - first response = first public staff comment (else the first move away from `open`).
// A reconcile job (every 5 minutes, plus an event-driven refresh when ticket-service reports a change) writes the
// result to tickets.sla_* / first_response_at and records breaches (one row per ticket/policy/type).
const express = require('express');
const { dbInputErrorsMiddleware, watchPool } = require('../../shared/db-input-errors.js');
const cors = require('cors');
const { Pool } = require('pg');
const cron = require('node-cron');
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const { businessMetrics, init: initMetrics, noteSlaWarning, markSlaWarningsSeeded, slaWarningsSeeded, startSlaComplianceGauge } = require('../../shared/business-metrics.cjs');
initMetrics.sla(); // sla_breaches_total / sla_warnings_total start at 0 (rate() and absent() work before the first breach)
const { isValidTimezone, workingMinutesBetween, DAY_NAMES } = require('./sla-calendar.cjs');
const { evaluateTicketSla, calendarForPolicy, pickPolicy, DONE_STATUSES } = require('./sla-engine.cjs');

const app = express();
const port = process.env.PORT || 3016;

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5434,
    user: process.env.DB_USER || 'flowticket',
    password: process.env.DB_PASSWORD, // no built-in default; set DB_PASSWORD
    database: process.env.DB_NAME || 'flowticket',
  });
require('../../shared/business-metrics.cjs').instrumentPool(pool); // pool size and query timing for Prometheus

app.use(cors());
app.use(express.json({ limit: '256kb' }));
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500
app.use(setupMetrics(app, 'sla-service'));

// Shared auth (ES module) loaded lazily from this CommonJS service.
let sharedAuthPromise;
const loadAuth = () => (sharedAuthPromise = sharedAuthPromise || import('../shared/auth.js'));
const authenticateToken = async (req, res, next) => {
  try {
    return (await loadAuth()).authenticateToken(req, res, next);
  } catch (error) {
    console.error('Auth middleware failure:', error);
    return res.status(500).json({ success: false, error: 'Authentication unavailable' });
  }
};
const requireAdmin = async (req, res, next) => {
  try {
    return (await loadAuth()).requireTenantAdmin(req, res, next);
  } catch (error) {
    return res.status(500).json({ success: false, error: 'Authentication unavailable' });
  }
};

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): staff read SLA data, admins change policies
// and holidays, customers see none of it. Routes without an entry fall back to admin.
app.use(require('../../shared/service-permissions.cjs').guardFor('sla-service', { authenticate: authenticateToken }));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRIORITIES = ['critical', 'high', 'medium', 'low', 'all'];
const HHMM = /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

// ---------------------------------------------------------------------------------------------------------------
// Policy validation
// ---------------------------------------------------------------------------------------------------------------
const { parseBody, text, oneOf, uuid, int, bool, list, timeOfDay, timezone: timezoneRule, createErrorHandler, LIMITS } = require('../../shared/validate.js');

// Shape and length of a policy body (minutes: 1 minute .. 1 year). Only these fields are read; unknown fields are dropped.
const policySchema = (partial) => ({
  name: text({ max: LIMITS.name, required: !partial, label: 'Policy name' }),
  description: text({ max: LIMITS.summary, multiline: true, required: false, nullable: true, min: 0 }),
  priority: oneOf(PRIORITIES, { required: false }),
  category: text({ max: LIMITS.short, required: false, min: 0 }),
  first_response_time: int({ min: 1, max: 525600, required: false, label: 'First response time' }),
  response_time: int({ min: 1, max: 525600, required: false, label: 'Response time' }),
  resolution_time: int({ min: 1, max: 525600, required: false, label: 'Resolution time' }),
  business_hours_only: bool({ required: false }),
  business_hours_start: timeOfDay({ required: false }),
  business_hours_end: timeOfDay({ required: false }),
  business_days: list(oneOf(DAY_NAMES, { lower: true }), { required: false, min: 1, max: 7 }),
  timezone: timezoneRule({ required: false }),
  escalation_enabled: bool({ required: false }),
  escalation_time: int({ min: 1, max: 525600, required: false, nullable: true, label: 'Escalation time' }),
  escalation_assignee_id: uuid({ required: false, nullable: true, label: 'Escalation assignee' }),
  is_active: bool({ required: false }),
});

async function assigneeBelongsToTenant(userId, tenantId) {
  const r = await pool.query('SELECT 1 FROM tenant_memberships WHERE user_id = $1 AND tenant_id = $2 AND is_active IS NOT FALSE', [userId, tenantId]);
  return r.rowCount > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------------------------------------------
const POLICY_COLUMNS = `id, name, description, priority, category, first_response_time, response_time, resolution_time,
  business_hours_only, business_hours_start, business_hours_end, business_days, timezone, escalation_enabled,
  escalation_time, escalation_assignee_id, is_active, created_at, updated_at`;

app.get('/api/sla/policies', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(`SELECT ${POLICY_COLUMNS} FROM sla_policies WHERE tenant_id = $1 ORDER BY created_at DESC`, [req.user.tenantId]);
    res.json({ success: true, data: result.rows });
  } catch (error) {
    console.error('Error fetching SLA policies:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch SLA policies' });
  }
});

app.get('/api/sla/policies/:id', authenticateToken, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ success: false, error: 'SLA policy not found' });
    const result = await pool.query(`SELECT ${POLICY_COLUMNS} FROM sla_policies WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenantId]);
    if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'SLA policy not found' });
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error('Error fetching SLA policy:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch SLA policy' });
  }
});

app.post('/api/sla/policies', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const input = parseBody(req, res, policySchema(false));
    if (!input) return;
    const {
      name, description = null, priority = 'medium', category = 'general',
      first_response_time = 60, response_time = 240, resolution_time = 1440,
      business_hours_only = false, business_hours_start = '09:00:00', business_hours_end = '17:00:00',
      business_days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'], timezone = 'UTC',
      escalation_enabled = false, escalation_time = 720, escalation_assignee_id = null, is_active = true,
    } = input;
    if (escalation_assignee_id && !(UUID_RE.test(escalation_assignee_id) && await assigneeBelongsToTenant(escalation_assignee_id, tenantId))) {
      return res.status(400).json({ success: false, error: 'escalation_assignee_id must be a member of this tenant' });
    }

    const result = await pool.query(
      `INSERT INTO sla_policies (
        tenant_id, name, description, priority, category, first_response_time, response_time, resolution_time,
        business_hours_only, business_hours_start, business_hours_end, business_days, timezone,
        escalation_enabled, escalation_time, escalation_assignee_id, is_active, created_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
      RETURNING ${POLICY_COLUMNS}`,
      [tenantId, name, description, priority, category, first_response_time, response_time, resolution_time,
        business_hours_only, business_hours_start, business_hours_end, business_days, timezone,
        escalation_enabled, escalation_time, escalation_assignee_id || null, is_active, req.user.userId]
    );
    scheduleFullRefresh();
    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error('Error creating SLA policy:', error);
    res.status(500).json({ success: false, error: 'Failed to create SLA policy' });
  }
});

const updateSlaPolicy = async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    if (!UUID_RE.test(id)) return res.status(404).json({ success: false, error: 'SLA policy not found' });
    const input = parseBody(req, res, policySchema(true));
    if (!input) return;
    if (input.escalation_assignee_id && !(await assigneeBelongsToTenant(input.escalation_assignee_id, tenantId))) {
      return res.status(400).json({ success: false, error: 'escalation_assignee_id must be a member of this tenant' });
    }

    const allowed = ['name', 'description', 'priority', 'category', 'first_response_time', 'response_time', 'resolution_time',
      'business_hours_only', 'business_hours_start', 'business_hours_end', 'business_days', 'timezone', 'escalation_enabled',
      'escalation_time', 'escalation_assignee_id', 'is_active'];
    const updates = [];
    const values = [];
    for (const field of allowed) {
      if (input[field] === undefined) continue;
      values.push(input[field]);
      updates.push(`${field} = $${values.length}`);
    }
    if (updates.length === 0) return res.status(400).json({ success: false, error: 'No valid fields to update' });
    values.push(id, tenantId);
    const result = await pool.query(
      `UPDATE sla_policies SET ${updates.join(', ')}, updated_at = NOW() WHERE id = $${values.length - 1} AND tenant_id = $${values.length} RETURNING ${POLICY_COLUMNS}`,
      values
    );
    if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'SLA policy not found' });
    scheduleFullRefresh();
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error('Error updating SLA policy:', error);
    res.status(500).json({ success: false, error: 'Failed to update SLA policy' });
  }
};
app.put('/api/sla/policies/:id', authenticateToken, requireAdmin, updateSlaPolicy);
app.patch('/api/sla/policies/:id', authenticateToken, requireAdmin, updateSlaPolicy);

app.delete('/api/sla/policies/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ success: false, error: 'SLA policy not found' });
    const result = await pool.query('DELETE FROM sla_policies WHERE id = $1 AND tenant_id = $2 RETURNING id', [req.params.id, req.user.tenantId]);
    if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'SLA policy not found' });
    scheduleFullRefresh();
    res.json({ success: true, message: 'SLA policy deleted successfully' });
  } catch (error) {
    console.error('Error deleting SLA policy:', error);
    res.status(500).json({ success: false, error: 'Failed to delete SLA policy' });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Holidays (per tenant; business-hours policies treat these local dates as non-working days)
// ---------------------------------------------------------------------------------------------------------------
app.get('/api/sla/holidays', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, to_char(holiday_date, 'YYYY-MM-DD') AS holiday_date, name FROM sla_holidays WHERE tenant_id = $1 ORDER BY holiday_date`,
      [req.user.tenantId]
    );
    res.json({ success: true, data: result.rows });
  } catch (error) {
    console.error('Error fetching holidays:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch holidays' });
  }
});

app.post('/api/sla/holidays', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { holiday_date, name } = req.body || {};
    if (typeof holiday_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(holiday_date) || Number.isNaN(Date.parse(`${holiday_date}T00:00:00Z`))) {
      return res.status(400).json({ success: false, error: 'holiday_date must be YYYY-MM-DD' });
    }
    if (typeof name !== 'string' || !name.trim() || name.length > 200) {
      return res.status(400).json({ success: false, error: 'name is required' });
    }
    const result = await pool.query(
      `INSERT INTO sla_holidays (tenant_id, holiday_date, name, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, holiday_date) DO UPDATE SET name = EXCLUDED.name
       RETURNING id, to_char(holiday_date, 'YYYY-MM-DD') AS holiday_date, name`,
      [req.user.tenantId, holiday_date, name.trim(), req.user.userId]
    );
    scheduleFullRefresh();
    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error('Error creating holiday:', error);
    res.status(500).json({ success: false, error: 'Failed to save holiday' });
  }
});

app.delete('/api/sla/holidays/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ success: false, error: 'Holiday not found' });
    const result = await pool.query('DELETE FROM sla_holidays WHERE id = $1 AND tenant_id = $2 RETURNING id', [req.params.id, req.user.tenantId]);
    if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Holiday not found' });
    scheduleFullRefresh();
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting holiday:', error);
    res.status(500).json({ success: false, error: 'Failed to delete holiday' });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Breaches + dashboard
// ---------------------------------------------------------------------------------------------------------------
// Query: type (first_response|resolution|escalation), priority (low|medium|high|critical), state (open|resolved), q (ticket id or title),
// sort (breach_time|ticket_id|type), dir, page, limit (1-100, default 100). Bad values answer 400. `data` stays an array; `pagination.total` is the full count.
const BREACH_LIST_OPTIONS = {
  sorts: { breach_time: 'sb.breach_time', ticket_id: 'sb.ticket_id', type: 'sb.breach_type' },
  defaultSort: 'breach_time',
  defaultLimit: 100,
  maxLimit: 100,
  enums: { type: ['first_response', 'resolution', 'escalation'], priority: ['low', 'medium', 'high', 'critical'], state: ['open', 'resolved'] },
};
app.get('/api/sla/breaches', authenticateToken, async (req, res) => {
  try {
    const { parseListQuery, likePattern } = require('../../shared/list-query.js');
    const parsed = parseListQuery(req.query, BREACH_LIST_OPTIONS);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const { limit, offset, page, q, orderBy, filters } = parsed;
    const params = [req.user.tenantId];
    const where = ['sp.tenant_id = $1'];
    if (filters.type) where.push(`sb.breach_type = $${params.push(filters.type[0])}`);
    if (filters.priority) where.push(`t.priority = $${params.push(filters.priority[0])}`);
    if (filters.state) where.push(filters.state[0] === 'resolved' ? 'sb.resolved_at IS NOT NULL' : 'sb.resolved_at IS NULL');
    if (q) {
      const n = `$${params.push(likePattern(q))}`;
      where.push(`(sb.ticket_id ILIKE ${n} OR t.title ILIKE ${n})`);
    }
    const from = `FROM sla_breaches sb
         JOIN sla_policies sp ON sb.sla_policy_id = sp.id
         LEFT JOIN tickets t ON sb.ticket_id = t.id
        WHERE ${where.join(' AND ')}`;
    const [result, count] = await Promise.all([
      pool.query(
        `SELECT sb.id, sb.ticket_id, sb.breach_type, sb.breach_time, sb.resolved_at, sb.escalation_level, sb.created_at,
                sp.name AS policy_name, t.title AS ticket_title, t.priority AS ticket_priority
           ${from}
          ORDER BY ${orderBy}, sb.id
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      ),
      pool.query(`SELECT COUNT(*)::int AS total ${from}`, params),
    ]);
    const total = count.rows[0]?.total ?? result.rows.length;
    // The api client unwraps `data`, so a caller that needs the count asks for it: ?include=total -> data: { breaches, total }
    const pagination = { page, limit, total, totalPages: Math.ceil(total / limit) };
    if (req.query.include === 'total') return res.json({ success: true, data: { breaches: result.rows, total }, pagination });
    res.json({ success: true, data: result.rows, pagination });
  } catch (error) {
    console.error('Error fetching SLA breaches:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch SLA breaches' });
  }
});

const TIMEFRAME_DAYS = { '7d': 7, '30d': 30, '90d': 90 };

app.get('/api/sla/dashboard', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const days = TIMEFRAME_DAYS[String(req.query.timeframe || '30d')] || 30;
    const since = new Date(Date.now() - days * 86_400_000);

    // SLA numbers come from the shared core metrics (backend-ex/shared/ticket-metrics.js): tickets created in the
    // timeframe that the SLA engine tracks (one sla_metrics row each). Same figures as Analytics, Reports, the
    // Dashboard and the Operations center.
    const { getCoreMetrics } = await import('../../shared/ticket-metrics.js');
    const core = await getCoreMetrics(pool, tenantId, `${days}d`);
    const p = core.sla;

    // Missed targets in the timeframe, per tracked ticket (first response and resolution), by priority.
    const breaches = await pool.query(
      `SELECT x.breach_type, x.severity, COUNT(*)::int AS breach_count FROM (
         SELECT 'first_response' AS breach_type, COALESCE(t.priority::text, 'unknown') AS severity
           FROM tickets t JOIN sla_metrics sm ON sm.ticket_id = t.id
          WHERE t.tenant_id = $1 AND t.created_at >= $2 AND t.status::text <> 'deleted' AND sm.first_response_breached
         UNION ALL
         SELECT 'resolution', COALESCE(t.priority::text, 'unknown')
           FROM tickets t JOIN sla_metrics sm ON sm.ticket_id = t.id
          WHERE t.tenant_id = $1 AND t.created_at >= $2 AND t.status::text <> 'deleted' AND sm.resolution_time_breached
       ) x GROUP BY x.breach_type, x.severity ORDER BY breach_count DESC`,
      [tenantId, since]
    );

    const byPolicy = await pool.query(
      `SELECT sp.id AS policy_id, sp.name AS policy_name,
              COUNT(t.id)::int AS tickets_count,
              COUNT(t.id) FILTER (WHERE NOT COALESCE(sm.first_response_breached, false))::int AS first_response_met,
              COUNT(t.id) FILTER (WHERE NOT COALESCE(sm.resolution_time_breached, false))::int AS resolution_met
         FROM sla_policies sp
         JOIN sla_metrics sm ON sm.sla_policy_id = sp.id
         JOIN tickets t ON t.id = sm.ticket_id AND t.created_at >= $2 AND t.status::text <> 'deleted'
        WHERE sp.tenant_id = $1
        GROUP BY sp.id, sp.name
        ORDER BY tickets_count DESC`,
      [tenantId, since]
    );

    res.json({
      success: true,
      data: {
        timeframe_days: days,
        timeframe_label: core.label,
        performance: {
          totalTickets: p.tracked,
          firstResponseRate: p.firstResponseCompliance ?? 100,
          resolutionRate: p.resolutionCompliance ?? 100,
          avgFirstResponseTime: core.firstResponse.avgHours == null ? null : Math.round(core.firstResponse.avgHours * 600) / 10, // minutes, wall clock
          avgResolutionTime: core.resolution.avgHours == null ? null : Math.round(core.resolution.avgHours * 600) / 10, // minutes, wall clock
          resolutionBreached: p.resolutionBreached,
          firstResponseBreached: p.firstResponseBreached,
          ticketsMissedTarget: p.ticketsMissedTarget,
        },
        breaches: breaches.rows,
        policyPerformance: byPolicy.rows,
        last_updated: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error('Error fetching SLA dashboard:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch SLA dashboard' });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Per-ticket SLA state (used by the ticket page); evaluated live so it is always current.
// ---------------------------------------------------------------------------------------------------------------
app.get('/api/sla/tickets/:ticketId', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { rows } = await pool.query(
      `SELECT id, tenant_id, status::text AS status, priority::text AS priority, category, created_by, requester_email,
              created_at, updated_at, resolved_at FROM tickets WHERE id = $1 AND tenant_id = $2`,
      [req.params.ticketId, tenantId]
    );
    if (rows.length === 0) return res.status(404).json({ success: false, error: 'Ticket not found' });
    const ctx = await loadTenantContext(tenantId);
    const ticket = rows[0];
    const policy = ticket.status === 'cancelled' ? null : pickPolicy(ctx.policies, ticket);
    if (!policy) return res.json({ success: true, data: { tracked: false } });

    const [history, comment] = await Promise.all([loadHistory([ticket.id]), loadFirstStaffComments([ticket.id])]);
    const calendar = calendarForPolicy(policy, { holidays: ctx.holidays, tenantTimezone: ctx.timezone });
    const now = Date.now();
    const r = evaluateTicketSla({
      ticket, policy, calendar, history: history.get(ticket.id) || [], firstStaffCommentAt: comment.get(ticket.id) || null, now,
    });
    const remaining = (dueMs, doneAtMs) => {
      if (dueMs == null) return null;
      const ref = doneAtMs != null ? doneAtMs : now;
      return ref <= dueMs ? Math.round(workingMinutesBetween(calendar, ref, dueMs)) : 0;
    };
    const iso = (v) => (v == null ? null : new Date(v).toISOString());
    const resolvedMs = ticket.resolved_at ? new Date(ticket.resolved_at).getTime() : null;
    res.json({
      success: true,
      data: {
        tracked: true,
        policy: { id: policy.id, name: policy.name },
        calendar: policy.business_hours_only ? 'business_hours' : 'calendar_hours',
        timezone: calendar.timezone,
        paused: r.paused,
        first_response: {
          due_at: iso(r.firstResponseDueAt),
          responded_at: iso(r.firstResponseAt),
          responded_via: r.firstResponseSource,
          breached: r.firstResponseBreached,
          remaining_minutes: r.firstResponseAt != null ? null : remaining(r.firstResponseDueAt),
        },
        resolution: {
          due_at: iso(r.resolutionDueAt),
          resolved_at: iso(ticket.resolved_at),
          breached: r.resolutionBreached,
          remaining_minutes: DONE_STATUSES.has(ticket.status) ? null : remaining(r.resolutionDueAt),
          overdue_minutes: r.resolutionDueAt != null && r.resolutionBreached && !DONE_STATUSES.has(ticket.status) ? Math.round((now - r.resolutionDueAt) / 60000) : null,
        },
        escalated: r.escalate,
      },
    });
  } catch (error) {
    console.error('Error evaluating ticket SLA:', error);
    res.status(500).json({ success: false, error: 'Failed to evaluate ticket SLA' });
  }
});

app.get('/health', (req, res) => {
  res.json({ status: 'healthy', service: 'sla-service', timestamp: new Date().toISOString() });
});

app.use((req, res) => {
  res.status(404).json({ success: false, error: `SLA endpoint not found: ${req.method} ${req.path}` });
});

watchPool(pool);
app.use(createErrorHandler({ service: 'sla' }));

// ---------------------------------------------------------------------------------------------------------------
// Reconciliation: evaluate tickets, persist SLA state, record breaches, escalate.
// ---------------------------------------------------------------------------------------------------------------
const STAFF_ROLES = ['agent', 'tenant_admin', 'global_admin'];

async function loadTenantContext(tenantId, cache) {
  if (cache && cache.has(tenantId)) return cache.get(tenantId);
  const [policies, holidays, tz] = await Promise.all([
    pool.query('SELECT * FROM sla_policies WHERE tenant_id = $1 AND is_active = true', [tenantId]),
    pool.query(`SELECT to_char(holiday_date, 'YYYY-MM-DD') AS d FROM sla_holidays WHERE tenant_id = $1`, [tenantId]),
    pool.query(
      `SELECT COALESCE(NULLIF(ts.settings->>'timezone', ''), NULLIF(t.settings->>'timezone', '')) AS tz
         FROM tenants t LEFT JOIN tenant_settings ts ON ts.tenant_id = t.id WHERE t.id = $1 LIMIT 1`,
      [tenantId]
    ).catch(() => ({ rows: [] })),
  ]);
  const ctx = {
    policies: policies.rows,
    holidays: holidays.rows.map((r) => r.d),
    timezone: tz.rows[0]?.tz && isValidTimezone(tz.rows[0].tz) ? tz.rows[0].tz : null,
  };
  if (cache) cache.set(tenantId, ctx);
  return ctx;
}

async function loadHistory(ticketIds) {
  const map = new Map();
  if (ticketIds.length === 0) return map;
  const { rows } = await pool.query(
    'SELECT ticket_id, from_status, to_status, changed_at FROM ticket_status_history WHERE ticket_id = ANY($1) ORDER BY changed_at, id',
    [ticketIds]
  );
  for (const r of rows) {
    if (!map.has(r.ticket_id)) map.set(r.ticket_id, []);
    map.get(r.ticket_id).push(r);
  }
  return map;
}

/** First PUBLIC comment written by a staff member (not by the requester), per ticket. Internal notes never count
 *  as a first response (comments.is_internal / ticket_comments.is_internal). */
async function loadFirstStaffComments(ticketIds) {
  const map = new Map();
  if (ticketIds.length === 0) return map;
  const staff = `EXISTS (SELECT 1 FROM tenant_memberships m
                          WHERE m.user_id = x.user_id AND m.is_active IS NOT FALSE
                            AND m.role::text = ANY($2)
                            AND (m.tenant_id = t.tenant_id OR m.role::text = 'global_admin'))
                 AND NOT (x.user_id = t.created_by AND t.requester_email IS NULL)`;
  const { rows } = await pool.query(
    `SELECT ticket_id, MIN(created_at) AS at FROM (
        SELECT x.ticket_id, x.created_at FROM comments x JOIN tickets t ON t.id = x.ticket_id
         WHERE x.ticket_id = ANY($1) AND x.user_id IS NOT NULL AND x.is_internal = false AND ${staff}
        UNION ALL
        SELECT x.ticket_id, x.created_at FROM ticket_comments x JOIN tickets t ON t.id = x.ticket_id
         WHERE x.ticket_id = ANY($1) AND x.user_id IS NOT NULL AND x.is_internal = false AND ${staff}
     ) c GROUP BY ticket_id`,
    [ticketIds, STAFF_ROLES]
  );
  for (const r of rows) map.set(r.ticket_id, r.at);
  return map;
}

let notifier;
async function getNotifier() {
  if (!notifier) notifier = (await import('../shared/notificationHelper.js')).notificationHelper;
  return notifier;
}

const NOTIFY_WINDOW_MS = 24 * 3600 * 1000; // never notify about breaches older than this (first run on old data)

/**
 * Tell workflow-service about a new breach / escalation so "SLA breach" and "Escalation due" workflows start.
 * Best effort (short timeout, never throws): the breach is already recorded and users are notified either way.
 */
async function notifyWorkflowService({ ticket, policy, type, breachMs, now }) {
  const key = process.env.SERVICE_KEY;
  if (!key || key.length < 32) return false;
  const isEscalation = type === 'escalation';
  const minutesOverdue = Math.max(0, Math.round((now - breachMs) / 60000));
  const body = {
    type: isEscalation ? 'escalation_due' : 'sla_breach',
    tenantId: ticket.tenant_id,
    ticketId: ticket.id,
    eventKey: `sla:${type}:${ticket.id}:${policy.id}`,
    event: isEscalation
      ? { policyId: policy.id, policyName: policy.name, dueAt: new Date(breachMs).toISOString(), escalationLevel: 1, minutesOverdue }
      : { breachType: type, policyId: policy.id, policyName: policy.name, breachedAt: new Date(breachMs).toISOString(), minutesOverdue },
  };
  try {
    const { serviceUrl } = require('../../shared/service-registry.cjs');
    const res = await fetch(`${serviceUrl('workflow')}/internal/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Service-Key': key, 'X-Tenant-Id': String(ticket.tenant_id) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.warn(`SLA: workflow-service answered HTTP ${res.status} for ${body.type} on ${ticket.id}`);
    return res.ok;
  } catch (e) {
    console.warn(`SLA: could not tell workflow-service about ${body.type} on ${ticket.id}: ${e.message}`);
    return false;
  }
}

async function recordBreach({ ticket, policy, type, breachMs, now }) {
  const ins = await pool.query(
    `INSERT INTO sla_breaches (ticket_id, sla_policy_id, breach_type, breach_time, escalation_level)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (ticket_id, sla_policy_id, breach_type) DO NOTHING
     RETURNING id`,
    [ticket.id, policy.id, type, new Date(breachMs), type === 'escalation' ? 1 : 0]
  );
  if (ins.rowCount > 0) businessMetrics.recordSLABreach(ticket.priority, type); // each ticket / policy / type once
  if (ins.rowCount === 0 || now - breachMs > NOTIFY_WINDOW_MS) return;

  await notifyWorkflowService({ ticket, policy, type, breachMs, now });

  const helper = await getNotifier();
  const label = { first_response: 'first response', resolution: 'resolution', escalation: 'escalation' }[type];
  const recipients = new Set();
  if (type !== 'escalation' && ticket.assigned_to) recipients.add(ticket.assigned_to);
  if (policy.escalation_enabled && policy.escalation_assignee_id) recipients.add(policy.escalation_assignee_id);
  try {
    if (type === 'escalation') {
      const note = {
        title: `SLA escalation: ${ticket.id}`,
        message: `Ticket "${ticket.title}" has reached the escalation threshold of policy "${policy.name}" and is still unresolved.`,
        notificationType: 'sla_breach', priority: 1, actionUrl: `/tickets/${ticket.id}`, actionText: 'Open ticket',
        sourceEntityType: 'ticket', sourceEntityId: ticket.id, channels: ['in_app', 'email'],
      };
      if (policy.escalation_assignee_id) await helper.sendNotification(ticket.tenant_id, policy.escalation_assignee_id, note);
      else await helper.notifyManagers(ticket.tenant_id, note);
    } else {
      for (const userId of recipients) {
        await helper.sendNotification(ticket.tenant_id, userId, {
          title: `SLA breach (${label}): ${ticket.id}`,
          message: `The ${label} target of policy "${policy.name}" was missed for ticket "${ticket.title}".`,
          notificationType: 'sla_breach', priority: 1, actionUrl: `/tickets/${ticket.id}`, actionText: 'Open ticket',
          sourceEntityType: 'ticket', sourceEntityId: ticket.id, channels: ['in_app', 'email'],
        });
      }
    }
    await pool.query('UPDATE sla_breaches SET notified_at = NOW() WHERE ticket_id = $1 AND sla_policy_id = $2 AND breach_type = $3', [ticket.id, policy.id, type]);
  } catch (e) {
    console.error('SLA notification failed:', e.message);
  }
}

async function persistTicket(ticket, policy, r) {
  const ts = (v) => (v == null ? null : new Date(v));
  const breached = r.firstResponseBreached || r.resolutionBreached;
  const dueAt = ts(r.resolutionDueAt);
  // IS DISTINCT FROM keeps this a no-op (no row write, no trigger) when nothing changed.
  await pool.query(
    `UPDATE tickets SET
        first_response_at = $2, sla_policy_id = $3, sla_due_at = $4, sla_due_date = $4,
        sla_first_response_due_at = $5, sla_paused = $6, sla_breached = $7, sla_calendar = $8
      WHERE id = $1 AND (
        first_response_at IS DISTINCT FROM $2 OR sla_policy_id IS DISTINCT FROM $3 OR sla_due_at IS DISTINCT FROM $4
        OR sla_first_response_due_at IS DISTINCT FROM $5 OR sla_paused IS DISTINCT FROM $6
        OR sla_breached IS DISTINCT FROM $7 OR sla_calendar IS DISTINCT FROM $8)`,
    [ticket.id, ts(r.firstResponseAt), policy ? policy.id : null, dueAt, ts(r.firstResponseDueAt), r.paused, policy ? breached : false,
      policy ? (policy.business_hours_only ? 'business_hours' : 'calendar_hours') : null]
  );
  if (policy) await persistMetrics(ticket, policy, r);
}

/**
 * sla_metrics = one row per tracked ticket with its SLA outcome. It is the table every SLA number in the product is read
 * from (backend-ex/shared/ticket-metrics.js: SLA compliance), so the engine keeps it current on every evaluation.
 * Times are wall-clock minutes. Skipped when nothing changed.
 */
async function persistMetrics(ticket, policy, r) {
  const ts = (v) => (v == null ? null : new Date(v));
  const createdMs = new Date(ticket.created_at).getTime();
  const resolvedMs = ticket.resolved_at ? new Date(ticket.resolved_at).getTime() : null;
  const minutes = (ms) => (ms == null ? null : Math.max(0, Math.round((ms - createdMs) / 60000)));
  const frMin = minutes(r.firstResponseAt);
  const resMin = resolvedMs != null ? minutes(resolvedMs) : null;
  const done = DONE_STATUSES.has(ticket.status);
  const status = done ? 'completed' : 'active';
  const values = [
    ticket.id, policy.id, ticket.tenant_id, new Date(createdMs), ts(r.firstResponseAt), ts(resolvedMs), frMin, resMin,
    Boolean(r.firstResponseBreached), Boolean(r.resolutionBreached), ts(r.firstResponseBreachAt), ts(r.resolutionBreachAt), status,
  ];
  const upd = await pool.query(
    `UPDATE sla_metrics SET sla_policy_id = $2, tenant_id = $3, ticket_created_at = $4, first_response_at = $5, resolved_at = $6,
            first_response_time = $7, total_response_time = $7, resolution_time = $8, first_response_breached = $9,
            resolution_time_breached = $10, first_response_breach_at = $11, resolution_time_breach_at = $12, status = $13, updated_at = NOW()
      WHERE ticket_id = $1 AND (
            sla_policy_id IS DISTINCT FROM $2 OR first_response_at IS DISTINCT FROM $5 OR resolved_at IS DISTINCT FROM $6
         OR first_response_breached IS DISTINCT FROM $9 OR resolution_time_breached IS DISTINCT FROM $10
         OR first_response_breach_at IS DISTINCT FROM $11 OR resolution_time_breach_at IS DISTINCT FROM $12 OR status IS DISTINCT FROM $13)`,
    values
  );
  if (upd.rowCount > 0) return;
  await pool.query(
    `INSERT INTO sla_metrics (ticket_id, sla_policy_id, tenant_id, ticket_created_at, first_response_at, resolved_at, first_response_time,
            total_response_time, resolution_time, first_response_breached, resolution_time_breached, first_response_breach_at,
            resolution_time_breach_at, status, created_at)
     SELECT $1::varchar, $2::uuid, $3::uuid, $4::timestamptz, $5::timestamptz, $6::timestamptz, $7::int, $7::int, $8::int, $9::boolean, $10::boolean,
            $11::timestamptz, $12::timestamptz, $13::varchar, $4::timestamptz
      WHERE NOT EXISTS (SELECT 1 FROM sla_metrics WHERE ticket_id = $1::varchar)`,
    values
  );
}

/**
 * Evaluate a batch of tickets. `where` selects them; keyset-paged so a large backlog never loads at once.
 * Returns counters for logging.
 */
async function reconcile({ ticketIds = null, sinceDays = 3 } = {}) {
  const now = Date.now();
  const cache = new Map();
  const stats = { tickets: 0, breaches: 0 };
  const seedWarnings = !slaWarningsSeeded(); // the first pass after a start only remembers tickets already past 80%
  let lastId = '';
  for (;;) {
    const params = [lastId];
    let filter;
    if (ticketIds) { params.push(ticketIds); filter = 't.id = ANY($2)'; }
    else {
      params.push(new Date(now - sinceDays * 86_400_000));
      filter = `(t.status::text IN ('open', 'in_progress', 'waiting') OR (t.status::text IN ('resolved', 'closed', 'cancelled') AND t.created_at > $2))`;
    }
    const { rows } = await pool.query(
      `SELECT t.id, t.tenant_id, t.title, t.status::text AS status, t.priority::text AS priority, t.category, t.assigned_to,
              t.created_by, t.requester_email, t.created_at, t.updated_at, t.resolved_at
         FROM tickets t WHERE t.id > $1 AND ${filter} AND t.status::text <> 'deleted' ORDER BY t.id LIMIT 500`,
      params
    );
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;
    const ids = rows.map((t) => t.id);
    const [history, comments] = await Promise.all([loadHistory(ids), loadFirstStaffComments(ids)]);

    for (const ticket of rows) {
      try {
        const ctx = await loadTenantContext(ticket.tenant_id, cache);
        const policy = ticket.status === 'cancelled' ? null : pickPolicy(ctx.policies, ticket);
        const calendar = policy ? calendarForPolicy(policy, { holidays: ctx.holidays, tenantTimezone: ctx.timezone }) : null;
        const r = evaluateTicketSla({ ticket, policy, calendar, history: history.get(ticket.id) || [], firstStaffCommentAt: comments.get(ticket.id) || null, now });
        await persistTicket(ticket, policy, r);
        stats.tickets += 1;
        if (!policy) continue;
        if (r.firstResponseBreached) { await recordBreach({ ticket, policy, type: 'first_response', breachMs: r.firstResponseBreachAt, now }); stats.breaches += 1; }
        if (r.resolutionBreached) { await recordBreach({ ticket, policy, type: 'resolution', breachMs: r.resolutionBreachAt, now }); stats.breaches += 1; }
        if (r.escalate) await recordBreach({ ticket, policy, type: 'escalation', breachMs: r.escalationDueAt, now });
        noteApproachingBreach(ticket, r, now, seedWarnings);
      } catch (e) {
        console.error(`SLA evaluation failed for ticket ${ticket.id}:`, e.message);
      }
    }
    if (rows.length < 500) break;
  }
  if (!ticketIds) markSlaWarningsSeeded();
  return stats;
}

/** sla_warnings_total: a running ticket that used 80% of its first-response / resolution time without breaching yet. */
function noteApproachingBreach(ticket, r, now, seed) {
  if (r.paused || !['open', 'in_progress', 'waiting'].includes(ticket.status)) return;
  const created = new Date(ticket.created_at).getTime();
  const check = (type, dueAt, breached) => {
    if (breached || dueAt == null || !Number.isFinite(created) || now >= dueAt) return;
    if (now >= created + 0.8 * (dueAt - created)) noteSlaWarning(ticket.id, ticket.priority, type, { seed });
  };
  if (r.firstResponseAt == null) check('first_response', r.firstResponseDueAt, r.firstResponseBreached);
  check('resolution', r.resolutionDueAt, r.resolutionBreached);
}

let running = false;
async function checkSLABreaches({ sinceDays } = {}) {
  if (running) return;
  running = true;
  try {
    const stats = await reconcile({ sinceDays: sinceDays || 3 });
    console.log(`SLA check complete: ${stats.tickets} tickets evaluated, ${stats.breaches} breach(es) seen`);
  } catch (error) {
    console.error('SLA check failed:', error.message);
  } finally {
    running = false;
  }
}

let fullRefreshTimer;
function scheduleFullRefresh() { // policies / holidays changed: re-evaluate everything shortly
  clearTimeout(fullRefreshTimer);
  fullRefreshTimer = setTimeout(() => checkSLABreaches({ sinceDays: 30 }), 2000);
}

// Event-driven refresh of single tickets (debounced) so the due time reacts at once to status changes / comments.
const pendingTickets = new Set();
let ticketTimer;
function queueTicket(id) {
  if (!id) return;
  pendingTickets.add(String(id));
  clearTimeout(ticketTimer);
  ticketTimer = setTimeout(async () => {
    const ids = [...pendingTickets];
    pendingTickets.clear();
    try { await reconcile({ ticketIds: ids }); } catch (e) { console.error('SLA event refresh failed:', e.message); }
  }, 1500);
}

async function connectTicketEvents() {
  let Client;
  try { ({ io: Client } = await import('socket.io-client')); } catch { console.warn('socket.io-client not installed: SLA state refreshes every 5 minutes only'); return; }
  const { serviceSocketAuth } = await import('../../shared/socket-auth.js');
  const url = process.env.TICKET_SERVICE_URL || (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://ticket-service:3002' : 'http://localhost:3002');
  const socket = Client(url, { auth: serviceSocketAuth(), transports: ['polling', 'websocket'], reconnection: true, reconnectionDelay: 5000 });
  socket.on('connect', () => console.log('SLA service listening for ticket events'));
  socket.on('connect_error', (e) => console.warn('SLA event connection failed:', e.message));
  socket.on('ticket_created', (e) => queueTicket(e?.ticket?.id));
  socket.on('ticket_updated', (e) => queueTicket(e?.ticketId || e?.ticket?.id));
  socket.on('comment_added', (e) => queueTicket(e?.ticketId));
}


if (require.main === module) {
  cron.schedule('*/5 * * * *', () => checkSLABreaches());
  app.listen(port, () => {
    console.log(`SLA Service running on port ${port}`);
    console.log('   - SLA evaluation: every 5 minutes and on ticket events');
    startSlaComplianceGauge(pool); // sla_compliance_ratio / sla_tracked_tickets, refreshed every 60s
    // Backfill: evaluate recent history once at boot so reports have SLA state for existing tickets.
    setTimeout(() => checkSLABreaches({ sinceDays: parseInt(process.env.SLA_BACKFILL_DAYS || '90', 10) }), 10000);
    connectTicketEvents().catch((e) => console.warn('SLA event listener not started:', e.message));
  });
}

module.exports = { app, reconcile, policySchema, notifyWorkflowService };
