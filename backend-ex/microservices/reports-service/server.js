import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import cron from 'node-cron';
import { createRequire } from 'module';
import { createDatabasePool, testConnection } from '../shared/database.js';
import { authenticateToken } from '../shared/auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';

// Import simple metrics
const require = createRequire(import.meta.url);
const { createServiceLimiter } = require('../../shared/service-rate-limit.cjs');
import { toCsv } from '../../shared/csv.js';
import { getCoreMetrics } from '../../shared/ticket-metrics.js';
import { createErrorHandler, uuidParams, parseBody, sendDbError } from '../../shared/validate.js';
import { dashboardSchema, customReportSchema } from './input.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

console.log('📊 Starting Enterprise Reports Service (PostgreSQL)...');

const app = express();
const pool = createDatabasePool();

// Test database connection
testConnection(pool);

// Security middleware
app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:8080',
  credentials: true
}));

// Rate limiting - very high limit for dashboard queries
// Per signed-in user, not per IP: behind the gateway every user shares one address
const limiter = createServiceLimiter({ max: 10000, skipSuccessfulRequests: true, skip: (req) => /^\/api\/(dashboards?|reports\/dashboards?)(\/|$)/.test(req.path || '') });
app.use(limiter);

// Body parsing middleware
app.use(express.json());
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'reports-service');
app.use(metricsMiddleware);

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - REPORTS: ${req.method} ${req.path}`);
  if (req.headers['x-tenant-id']) {
    console.log('REPORTS: Tenant ID:', req.headers['x-tenant-id']);
  }
  next();
});

// Helper function to get tenant ID from request
const getRequestTenantId = (req) => {
  let tenantId;
  
  if (req.user && req.user.role === 'global_admin') {
    tenantId = req.headers['x-tenant-id'] || req.user.tenantId;
  } else {
    tenantId = req.user?.tenantId;
  }
  
  // Handle multiple tenant IDs - take the first one
  if (tenantId && tenantId.includes(',')) {
    const tenantIds = tenantId.split(',').map(id => id.trim());
    tenantId = tenantIds[0];
    console.log('⚠️  Multiple tenant IDs detected, using first one:', tenantId);
  }
  
  return tenantId;
};

// Date validation helper. A bad range is the caller's mistake (HTTP 400), never a 500.
class BadRequestError extends Error {}

const validateDateRange = (startDate, endDate) => {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
  const start = new Date(startDate);
  let end = new Date(endDate);
  // A bare end date means "through the end of that day".
  if (dateOnly.test(String(endDate)) && !isNaN(end.getTime())) end = new Date(end.getTime() + 24 * 60 * 60 * 1000 - 1);

  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    throw new BadRequestError('Invalid date format. Use ISO 8601 format (YYYY-MM-DD)');
  }
  if (start > end) {
    throw new BadRequestError('Start date cannot be after end date');
  }
  // Browsers send "now" as the end of the range; allow a day of clock skew / end-of-day without erroring.
  if (end.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    throw new BadRequestError('End date cannot be in the future');
  }
  const oneYear = 366 * 24 * 60 * 60 * 1000;
  if (end.getTime() - start.getTime() > oneYear) {
    throw new BadRequestError('Date range cannot exceed 1 year');
  }
  return { start, end };
};

const sendReportError = (res, error, fallbackMessage) => {
  if (error instanceof BadRequestError) return res.status(400).json({ success: false, error: error.message });
  console.error(`❌ ${fallbackMessage}:`, error);
  return res.status(500).json({ success: false, error: fallbackMessage });
};

// =============================================================================
// NOTIFICATION HELPER FOR REPORT SHARING
// =============================================================================

/**
 * Send in-app and email notifications when a report is shared with a user
 */
async function sendReportShareNotification({ reportId, reportName, sharedByName, sharedByEmail, targetUser, permissions, tenantId }) {
  try {
    const notificationServiceUrl = process.env.NOTIFICATION_SERVICE_URL || (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://notification-service:3009' : 'http://localhost:3009');
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:8080';
    
    // 1. Create in-app notification directly in database
    const inAppNotification = await pool.query(`
      INSERT INTO in_app_notifications (
        id, user_id, tenant_id, type, title, message, metadata, is_read, created_at
      ) VALUES (
        gen_random_uuid(), $1, $2, 'report_shared', $3, $4, $5, false, NOW()
      ) RETURNING id
    `, [
      targetUser.id,
      tenantId,
      `📊 Report Shared: ${reportName}`,
      `${sharedByName} shared a report "${reportName}" with you (${permissions} access)`,
      JSON.stringify({
        report_id: reportId,
        report_name: reportName,
        shared_by: sharedByName,
        shared_by_email: sharedByEmail,
        permissions,
        link: `${frontendUrl}/reports?view=${reportId}`
      })
    ]);
    
    console.log(`✅ In-app notification created for user ${targetUser.email}:`, inAppNotification.rows[0]?.id);
    
    // 2. Send email notification via notification service
    try {
      const emailResponse = await fetch(`${notificationServiceUrl}/api/email/send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId,
          'x-internal-service': 'reports-service',
          ...(process.env.SERVICE_KEY ? { 'X-Service-Key': process.env.SERVICE_KEY } : {})
        },
        body: JSON.stringify({
          to: targetUser.email,
          subject: `📊 Report Shared: ${reportName}`,
          template: 'generic',
          data: {
            title: 'A Report Has Been Shared With You',
            recipientName: targetUser.name || targetUser.email,
            message: `<p><strong>${sharedByName}</strong> has shared a report with you on FlowTicket.</p>
                      <p><strong>Report:</strong> ${reportName}</p>
                      <p><strong>Access Level:</strong> ${permissions === 'edit' ? 'Can Edit' : 'View Only'}</p>`,
            ctaText: 'View Report',
            ctaUrl: `${frontendUrl}/reports?view=${reportId}`,
            footerText: 'You received this email because someone shared a report with you.'
          }
        })
      });
      
      if (emailResponse.ok) {
        console.log(`✅ Email notification sent to ${targetUser.email}`);
      } else {
        console.warn(`⚠️ Email notification failed for ${targetUser.email}:`, await emailResponse.text());
      }
    } catch (emailError) {
      // Don't fail the share operation if email fails
      console.warn(`⚠️ Could not send email notification to ${targetUser.email}:`, emailError.message);
    }
    
    return true;
  } catch (error) {
    console.error('❌ Error sending report share notification:', error);
    return false;
  }
}

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('reports-service', { authenticate: authenticateToken }));

// Test endpoint for development
app.get('/api/reports/test', (req, res) => {
  res.json({ 
    success: true, 
    message: 'Reports service is working',
    timestamp: new Date().toISOString(),
    // (no environment details: this endpoint is unauthenticated)
  });
});

// Custom auth middleware for reports service
const reportsAuth = (req, res, next) => {
  const token = req.header('Authorization')?.replace('Bearer ', '');
  
  if (!token) {
    return res.status(401).json({ 
      success: false, 
      error: 'Access denied. No token provided.' 
    });
  }

  // Real JWT verification only (there used to be a 'mock-token' backdoor that granted global_admin)
  return authenticateToken(req, res, next);
};

// =============================================================================
// DASHBOARD REPORTS
// =============================================================================

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    success: true, 
    service: 'reports-service',
    timestamp: new Date().toISOString()
  });
});

// Dashboard summary metrics
//
// Definitions (kept identical across every report on this page):
//   - tickets in scope: this tenant, created inside the date range, status <> 'deleted' (soft-deleted tickets never count)
//   - open      = status open | in_progress | waiting          closed = resolved | closed        cancelled = cancelled
//   - resolution time = resolved_at - created_at (resolved_at is maintained by a database trigger), resolved/closed tickets only
//   - first response  = tickets.first_response_at written by sla-service (first public staff comment, else first move
//     away from open); null when sla-service has not evaluated a ticket yet
//   - SLA compliance  = sla_metrics rows (one per tracked ticket, written by sla-service) whose resolution target was not breached
const IN_SCOPE = "status::text <> 'deleted'";
const TENANT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const requireTenant = (req, res) => {
  const tenantId = getRequestTenantId(req);
  if (!tenantId) {
    res.status(400).json({ success: false, error: 'No tenant ID provided' });
    return null;
  }
  if (!TENANT_UUID_RE.test(tenantId)) {
    res.status(400).json({ success: false, error: 'Invalid tenant ID format' });
    return null;
  }
  return tenantId;
};

const round1 = (v) => (v == null ? null : Math.round(Number(v) * 10) / 10);

app.get('/api/reports/dashboard', reportsAuth, async (req, res) => {
  try {
    const tenantId = requireTenant(req, res);
    if (!tenantId) return;

    const { startDate, endDate } = req.query;
    let dateFilter = '';
    const queryParams = [tenantId];
    if (startDate && endDate) {
      const { start, end } = validateDateRange(startDate, endDate);
      dateFilter = 'AND created_at >= $2 AND created_at <= $3';
      queryParams.push(start.toISOString(), end.toISOString());
    }

    // Headline numbers come from the shared core metrics (backend-ex/shared/ticket-metrics.js), the same figures as the
    // Dashboard, Analytics, Operations center and SLA pages for the same period.
    const coreRange = startDate && endDate ? { from: queryParams[1], to: queryParams[2] } : 'all';
    const [coreResult, statusResult, priorityResult, volumeResult, recentResult] = await Promise.all([
      getCoreMetrics(pool, tenantId, coreRange),
      pool.query(`
        SELECT status::text AS status, COUNT(*)::int AS count FROM tickets
        WHERE tenant_id = $1 AND ${IN_SCOPE} ${dateFilter} GROUP BY status ORDER BY count DESC, status`, queryParams),
      pool.query(`
        SELECT priority::text AS priority, COUNT(*)::int AS count FROM tickets
        WHERE tenant_id = $1 AND ${IN_SCOPE} ${dateFilter}
        GROUP BY priority
        ORDER BY CASE priority::text WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END`, queryParams),
      // Tickets created per UTC day inside the range (last 30 days when no range is given), and resolved per day.
      pool.query(`
        WITH created AS (
          SELECT (date_trunc('day', created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS day, COUNT(*)::int AS n
          FROM tickets WHERE tenant_id = $1 AND ${IN_SCOPE} ${dateFilter || "AND created_at >= NOW() - INTERVAL '30 days'"}
          GROUP BY 1),
        resolved AS (
          SELECT (date_trunc('day', resolved_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS day, COUNT(*)::int AS n
          FROM tickets WHERE tenant_id = $1 AND ${IN_SCOPE} AND status::text IN ('resolved', 'closed') AND resolved_at IS NOT NULL
            ${dateFilter ? 'AND resolved_at >= $2 AND resolved_at <= $3' : "AND resolved_at >= NOW() - INTERVAL '30 days'"}
          GROUP BY 1)
        SELECT COALESCE(c.day, r.day) AS day, COALESCE(c.n, 0) AS tickets_created, COALESCE(r.n, 0) AS tickets_resolved
        FROM created c FULL OUTER JOIN resolved r ON r.day = c.day ORDER BY 1`, queryParams),
      pool.query(`
        SELECT id, title, status::text AS status, priority::text AS priority, category, created_at, updated_at FROM tickets
        WHERE tenant_id = $1 AND ${IN_SCOPE} ${dateFilter} ORDER BY created_at DESC LIMIT 10`, queryParams),
    ]);

    const core = coreResult;

    res.json({
      success: true,
      data: {
        period: { range: core.range, label: core.label, since: core.since, until: core.until },
        dashboard: {
          total_tickets: core.tickets.created,
          open_tickets: core.tickets.openInPeriod,
          open_now: core.tickets.openNow,
          closed_tickets: core.tickets.resolved,
          cancelled_tickets: core.tickets.cancelled,
          avg_resolution_hours: core.resolution.avgHours ?? 0,
          median_resolution_hours: core.resolution.medianHours,
          avg_first_response_hours: core.firstResponse.avgHours,
          tickets_with_first_response: core.firstResponse.count,
          resolution_rate: core.tickets.resolutionRate ?? 0,
          sla_tracked_tickets: core.sla.tracked,
          sla_compliance_rate: core.sla.resolutionCompliance,
          first_response_compliance_rate: core.sla.firstResponseCompliance,
          csat_percent: core.csat.total > 0 ? core.csat.percent : null,
          csat_responses: core.csat.total,
        },
        status_distribution: statusResult.rows,
        priority_distribution: priorityResult.rows,
        volume_by_day: volumeResult.rows.map((r) => ({
          date: r.day.toISOString().slice(0, 10), tickets_created: r.tickets_created, tickets_resolved: r.tickets_resolved,
        })),
        category_distribution: [], // Add this when categories are implemented
        recent_tickets: recentResult.rows,
      },
    });
  } catch (error) {
    sendReportError(res, error, 'Failed to generate dashboard metrics');
  }
});

// =============================================================================
// ANALYTICS REPORTS
// =============================================================================

// Client names (hour|day|week|month, also sent as `groupBy`) and legacy names (hourly|daily|...) -> date_trunc unit.
const GRANULARITY_UNITS = { hour: 'hour', hourly: 'hour', day: 'day', daily: 'day', week: 'week', weekly: 'week', month: 'month', monthly: 'month' };

// Time series analytics
app.get('/api/reports/analytics', reportsAuth, async (req, res) => {
  try {
    const tenantId = requireTenant(req, res);
    if (!tenantId) return;

    const { startDate, endDate } = req.query;
    const requested = String(req.query.groupBy || req.query.granularity || 'day').toLowerCase();
    const unit = GRANULARITY_UNITS[requested];
    if (!unit) throw new BadRequestError('groupBy must be one of hour, day, week, month');
    if (!startDate || !endDate) throw new BadRequestError('Start date and end date are required');
    const { start, end } = validateDateRange(startDate, endDate);

    // Buckets are UTC (week = ISO week starting Monday); the result is a timestamptz at the bucket start.
    const bucket = (col) => `(date_trunc('${unit}', ${col} AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
    const params = [tenantId, start, end];

    const [creationResult, resolutionResult, agentResult, slaResult] = await Promise.all([
      pool.query(`
        SELECT ${bucket('created_at')} AS period, COUNT(*)::int AS tickets_created
        FROM tickets WHERE tenant_id = $1 AND ${IN_SCOPE} AND created_at >= $2 AND created_at <= $3
        GROUP BY 1 ORDER BY 1`, params),
      // Resolutions are bucketed by when they happened (resolved_at), not by when the ticket was created or last touched.
      pool.query(`
        SELECT ${bucket('resolved_at')} AS period, COUNT(*)::int AS tickets_resolved,
               AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600) AS avg_resolution_hours
        FROM tickets WHERE tenant_id = $1 AND ${IN_SCOPE} AND status::text IN ('resolved', 'closed')
          AND resolved_at IS NOT NULL AND resolved_at >= $2 AND resolved_at <= $3
        GROUP BY 1 ORDER BY 1`, params),
      pool.query(`
        SELECT t.assigned_to, u.name AS agent_name, u.email AS agent_email,
               COUNT(*)::int AS total_assigned,
               COUNT(*) FILTER (WHERE t.status::text IN ('resolved', 'closed'))::int AS resolved_tickets,
               AVG(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at)) / 3600)
                 FILTER (WHERE t.status::text IN ('resolved', 'closed') AND t.resolved_at IS NOT NULL) AS avg_resolution_hours
        FROM tickets t LEFT JOIN users u ON u.id = t.assigned_to
        WHERE t.tenant_id = $1 AND t.status::text NOT IN ('deleted', 'cancelled') AND t.created_at >= $2 AND t.created_at <= $3
          AND t.assigned_to IS NOT NULL
        GROUP BY t.assigned_to, u.name, u.email
        ORDER BY resolved_tickets DESC, total_assigned DESC, u.name
        LIMIT 10`, params),
      // Compliance comes from sla-service's per-ticket verdict (business hours, holidays and pauses applied), not from
      // fixed hour thresholds. Tickets without a matching SLA policy are not part of the measurement.
      pool.query(`
        SELECT t.priority::text AS priority, COUNT(*)::int AS total_tickets,
               COUNT(*) FILTER (WHERE NOT COALESCE(sm.resolution_time_breached, false))::int AS within_sla
        FROM tickets t JOIN sla_metrics sm ON sm.ticket_id = t.id
        WHERE t.tenant_id = $1 AND t.status::text <> 'deleted' AND t.created_at >= $2 AND t.created_at <= $3
        GROUP BY t.priority
        ORDER BY CASE t.priority::text WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END`, params),
    ]);

    const timeSeriesMap = new Map();
    for (const row of creationResult.rows) {
      const period = row.period.toISOString();
      timeSeriesMap.set(period, { period, tickets_created: row.tickets_created, tickets_resolved: 0, avg_resolution_hours: 0 });
    }
    for (const row of resolutionResult.rows) {
      const period = row.period.toISOString();
      const existing = timeSeriesMap.get(period) || { period, tickets_created: 0, tickets_resolved: 0, avg_resolution_hours: 0 };
      timeSeriesMap.set(period, { ...existing, tickets_resolved: row.tickets_resolved, avg_resolution_hours: round1(row.avg_resolution_hours) ?? 0 });
    }
    const timeSeries = Array.from(timeSeriesMap.values()).sort((a, b) => a.period.localeCompare(b.period));

    res.json({
      success: true,
      data: {
        time_series: timeSeries,
        agent_performance: agentResult.rows.map((row) => ({
          agent_id: row.assigned_to,
          agent_email: row.agent_email || '',
          agent_name: row.agent_name || row.agent_email || 'Unknown agent',
          total_assigned: row.total_assigned,
          resolved_count: row.resolved_tickets,
          resolution_rate: row.total_assigned > 0 ? Math.round((row.resolved_tickets / row.total_assigned) * 100) : 0,
          avg_resolution_hours: round1(row.avg_resolution_hours) ?? 0,
        })),
        sla_performance: slaResult.rows.map((row) => ({
          priority: row.priority,
          total_tickets: row.total_tickets,
          within_sla: row.within_sla,
          sla_compliance_rate: row.total_tickets > 0 ? round1((row.within_sla / row.total_tickets) * 100) : 0,
        })),
      },
    });
  } catch (error) {
    sendReportError(res, error, 'Failed to generate analytics');
  }
});

// =============================================================================
// CUSTOM REPORTS
// =============================================================================

// Get report templates
app.get('/api/reports/templates', reportsAuth, async (req, res) => {
  try {
    const query = `
      SELECT 
        id,
        name,
        description,
        category,
        report_type,
        configuration,
        tags,
        preview_image_url
      FROM report_templates
      WHERE is_system_template = true
      ORDER BY category, name
    `;
    
    const result = await pool.query(query);
    
    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('❌ Templates error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch report templates'
    });
  }
});

// Get custom reports for tenant
app.get('/api/reports/custom', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    
    const query = `
      SELECT 
        cr.*,
        u.name as created_by_name
      FROM custom_reports cr
      LEFT JOIN users u ON cr.created_by = u.id
      WHERE cr.tenant_id = $1
      ORDER BY cr.created_at DESC
    `;
    
    const result = await pool.query(query, [tenantId]);
    
    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('❌ Custom reports error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch custom reports'
    });
  }
});

// Column / alias names from report definitions end up inside the SQL text (identifiers cannot be bound as
// parameters), so only plain identifiers are accepted. Throws a 400-style error otherwise.
const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const safeIdentifier = (name) => {
  if (typeof name !== 'string' || !SAFE_IDENTIFIER.test(name)) {
    const error = new Error('Invalid column or alias name in report definition');
    error.status = 400;
    throw error;
  }
  return name;
};

// Create custom report with enterprise aggregation support
app.post('/api/reports/custom', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user.userId || req.user.id;
    const input = parseBody(req, res, customReportSchema);
    if (!input) return;
    const { reportName, description, filters, columns, groupBy, sortBy, sortOrder = 'DESC', limit, aggregations } = input;
    
    // Check if this is an aggregation query
    const isAggregationQuery = aggregations && Array.isArray(aggregations) && aggregations.length > 0;
    const hasGroupBy = groupBy && groupBy.length > 0;
    
    // Build the SQL query based on the report definition
    // Map columns to their proper table prefixes to avoid ambiguity
    const columnMapping = {
      'id': 't.id',
      'title': 't.title',
      'description': 't.description',
      'status': 't.status',
      'priority': 't.priority',
      'category': 't.category',
      'created_at': 't.created_at',
      'updated_at': 't.updated_at',
      'assigned_to': 't.assigned_to',
      'created_by': 't.created_by',
      'tags': 't.tags',
      'due_date': 't.due_date',
      'sla_due_date': 't.sla_due_date',
      'sla_breached': 't.sla_breached',
      'estimated_hours': 't.estimated_hours',
      'actual_hours': 't.actual_hours',
      'resolution': 't.resolution',
      'creator_name': 'u.name as creator_name'
    };
    
    // Allowed aggregation functions
    const allowedAggFunctions = ['count', 'sum', 'avg', 'min', 'max', 'count_distinct'];
    const numericColumns = ['estimated_hours', 'actual_hours'];
    
    let baseQuery;
    
    if (isAggregationQuery) {
      // Build aggregation query
      const selectParts = [];
      
      // Add groupBy column first if specified
      if (hasGroupBy) {
        const groupByCol = columnMapping[groupBy] ? columnMapping[groupBy].split(' ')[0] : `t.${safeIdentifier(groupBy)}`;
        selectParts.push(`${groupByCol} AS ${safeIdentifier(groupBy)}`);
      }
      
      // Add aggregation expressions
      for (const agg of aggregations) {
        if (!agg.field || !agg.function) continue;
        if (!allowedAggFunctions.includes(agg.function)) continue;
        
        const alias = safeIdentifier(agg.alias || `${agg.function}_${agg.field === '*' ? 'all' : agg.field}`);
        
        if (agg.function === 'count') {
          if (agg.field === '*') {
            selectParts.push(`COUNT(*) AS ${alias}`);
          } else {
            const col = columnMapping[agg.field] ? columnMapping[agg.field].split(' ')[0] : `t.${safeIdentifier(agg.field)}`;
            selectParts.push(`COUNT(${col}) AS ${alias}`);
          }
        } else if (agg.function === 'count_distinct') {
          const col = columnMapping[agg.field] ? columnMapping[agg.field].split(' ')[0] : `t.${safeIdentifier(agg.field)}`;
          selectParts.push(`COUNT(DISTINCT ${col}) AS ${alias}`);
        } else if (['sum', 'avg'].includes(agg.function) && numericColumns.includes(agg.field)) {
          const col = columnMapping[agg.field] ? columnMapping[agg.field].split(' ')[0] : `t.${safeIdentifier(agg.field)}`;
          selectParts.push(`${agg.function.toUpperCase()}(${col}) AS ${alias}`);
        } else if (['min', 'max'].includes(agg.function)) {
          const col = columnMapping[agg.field] ? columnMapping[agg.field].split(' ')[0] : `t.${safeIdentifier(agg.field)}`;
          selectParts.push(`${agg.function.toUpperCase()}(${col}) AS ${alias}`);
        }
      }
      
      if (selectParts.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'No valid aggregations could be built'
        });
      }
      
      baseQuery = `SELECT ${selectParts.join(', ')} FROM tickets t WHERE t.tenant_id = $1`;
    } else {
      // Regular query with columns
      const selectedColumns = columns && columns.length > 0 
        ? columns.map(col => columnMapping[col] || `t.${safeIdentifier(col)}`).join(', ')
        : 't.id, t.title, t.status, t.priority, t.created_at';
      
      baseQuery = `
        SELECT ${selectedColumns}
        FROM tickets t
        LEFT JOIN users u ON t.created_by = u.id
        WHERE t.tenant_id = $1
      `;
    }
    
    const queryParams = [tenantId];
    let paramIndex = 2;
    
    // Add filters
    if (filters && filters.status && filters.status.length > 0) {
      const placeholders = filters.status.map(() => `$${paramIndex++}`).join(', ');
      baseQuery += ` AND t.status IN (${placeholders})`;
      queryParams.push(...filters.status);
    }
    
    if (filters && filters.priority && filters.priority.length > 0) {
      const placeholders = filters.priority.map(() => `$${paramIndex++}`).join(', ');
      baseQuery += ` AND t.priority IN (${placeholders})`;
      queryParams.push(...filters.priority);
    }
    
    if (filters && filters.category && filters.category.length > 0) {
      const placeholders = filters.category.map(() => `$${paramIndex++}`).join(', ');
      baseQuery += ` AND t.category IN (${placeholders})`;
      queryParams.push(...filters.category);
    }
    
    if (filters && filters.startDate) {
      baseQuery += ` AND t.created_at >= $${paramIndex++}`;
      queryParams.push(filters.startDate);
    }
    
    if (filters && filters.endDate) {
      baseQuery += ` AND t.created_at <= $${paramIndex++}`;
      queryParams.push(filters.endDate);
    }
    
    // Add GROUP BY for aggregation queries
    if (isAggregationQuery && hasGroupBy) {
      const groupByCol = columnMapping[groupBy] ? columnMapping[groupBy].split(' ')[0] : `t.${safeIdentifier(groupBy)}`;
      baseQuery += ` GROUP BY ${groupByCol}`;
    } else if (!isAggregationQuery && groupBy) {
      const groupByColumn = columnMapping[groupBy] ? columnMapping[groupBy].split(' ')[0] : `t.${safeIdentifier(groupBy)}`;
      baseQuery += ` GROUP BY ${groupByColumn}`;
    }
    
    // Add sorting
    const validSortOrder = sortOrder === 'ASC' ? 'ASC' : 'DESC';
    if (isAggregationQuery) {
      // For aggregation queries, sort by the first aggregation result or the group by column
      if (aggregations && aggregations.length > 0) {
        const firstAgg = aggregations[0];
        // Use the same alias logic as in SELECT: count_all for COUNT(*), otherwise function_field
        const sortField = safeIdentifier(firstAgg.alias || `${firstAgg.function}_${firstAgg.field === '*' ? 'all' : firstAgg.field}`);
        baseQuery += ` ORDER BY ${sortField} ${validSortOrder}`;
      } else if (groupBy) {
        baseQuery += ` ORDER BY ${safeIdentifier(groupBy)} ${validSortOrder}`;
      }
    } else if (sortBy) {
      const sortByColumn = columnMapping[sortBy] ? columnMapping[sortBy].split(' ')[0] : `t.${safeIdentifier(sortBy)}`;
      baseQuery += ` ORDER BY ${sortByColumn} ${validSortOrder}`;
    } else {
      baseQuery += ` ORDER BY t.created_at DESC`;
    }
    
    // Add limit
    if (limit) {
      baseQuery += ` LIMIT ${Math.min(Math.max(parseInt(limit, 10) || 1000, 1), 10000)}`;
    } else {
      baseQuery += ` LIMIT 1000`;
    }
    
    console.log('🔍 Custom report query:', baseQuery);
    console.log('🔍 Query params:', queryParams);
    
    // Execute the query
    const result = await pool.query(baseQuery, queryParams);
    
    // Also save the report definition for future use
    const saveReportQuery = `
      INSERT INTO custom_reports (
        tenant_id, created_by, name, description, 
        report_type, configuration, is_public
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `;
    
    const reportConfig = {
      filters,
      columns,
      groupBy,
      sortBy,
      sortOrder,
      limit,
      aggregations: isAggregationQuery ? aggregations : undefined
    };

    console.log('🔍 About to save report with params:', {
      tenantId, userId, reportName, description: description || '', 
      reportType: isAggregationQuery ? 'analytics' : 'custom', reportConfig, isPublic: false
    });
    
    const savedReport = await pool.query(saveReportQuery, [
      tenantId, userId, reportName, description || '', 
      isAggregationQuery ? 'analytics' : 'custom', JSON.stringify(reportConfig), false
    ]);
    
    res.json({
      success: true,
      data: {
        report_name: reportName,
        description: description || '',
        results: result.rows,
        total_records: result.rows.length,
        report_id: savedReport.rows[0].id,
        is_aggregation: isAggregationQuery
      },
      metadata: {
        tenant_id: tenantId,
        generated_at: new Date().toISOString(),
        query_info: {
          columns: !isAggregationQuery ? columns : undefined,
          filters,
          group_by: groupBy,
          sort_by: sortBy,
          aggregations: isAggregationQuery ? aggregations : undefined
        }
      }
    });
  } catch (error) {
    console.error('❌ Create custom report error:', error);
    if (error.status === 400) {
      return res.status(400).json({ success: false, error: error.message });
    }
    if (sendDbError(res, error)) return;
    res.status(500).json({
      success: false,
      error: 'Failed to create custom report'
    });
  }
});

// ============================================
// ENTERPRISE ANALYTICS AGGREGATION ENDPOINT
// ============================================
// Quick aggregation queries without saving
app.post('/api/reports/aggregate', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { groupBy, aggregations, filters, orderBy, limit = 100 } = req.body;
    
    if (!aggregations || !Array.isArray(aggregations) || aggregations.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'At least one aggregation is required'
      });
    }
    
    const columnMapping = {
      'id': 't.id',
      'title': 't.title',
      'status': 't.status',
      'priority': 't.priority',
      'category': 't.category',
      'created_at': 't.created_at',
      'updated_at': 't.updated_at',
      'assigned_to': 't.assigned_to',
      'created_by': 't.created_by',
      'due_date': 't.due_date',
      'sla_breached': 't.sla_breached',
      'estimated_hours': 't.estimated_hours',
      'actual_hours': 't.actual_hours'
    };
    
    const allowedAggFunctions = ['count', 'sum', 'avg', 'min', 'max', 'count_distinct'];
    const numericColumns = ['estimated_hours', 'actual_hours'];
    
    // Build SELECT clause
    const selectParts = [];
    if (groupBy !== undefined && groupBy !== null && groupBy !== '' && !(typeof groupBy === 'string' && Object.prototype.hasOwnProperty.call(columnMapping, groupBy))) {
      return res.status(400).json({ success: false, error: `Group by one of: ${Object.keys(columnMapping).join(', ')}.`, field: 'groupBy' });
    }
    const hasGroupBy = groupBy && columnMapping[groupBy];
    
    if (hasGroupBy) {
      selectParts.push(`${columnMapping[groupBy]} AS ${groupBy}`);
    }
    
    for (const agg of aggregations) {
      if (!agg.field || !agg.function) continue;
      if (!allowedAggFunctions.includes(agg.function)) continue;
      
      const alias = safeIdentifier(agg.alias || `${agg.function}_${agg.field === '*' ? 'all' : agg.field}`);
      
      if (agg.function === 'count') {
        if (agg.field === '*') {
          selectParts.push(`COUNT(*) AS ${alias}`);
        } else if (columnMapping[agg.field]) {
          selectParts.push(`COUNT(${columnMapping[agg.field]}) AS ${alias}`);
        }
      } else if (agg.function === 'count_distinct') {
        if (columnMapping[agg.field]) {
          selectParts.push(`COUNT(DISTINCT ${columnMapping[agg.field]}) AS ${alias}`);
        }
      } else if (['sum', 'avg'].includes(agg.function) && numericColumns.includes(agg.field)) {
        selectParts.push(`${agg.function.toUpperCase()}(${columnMapping[agg.field]}) AS ${alias}`);
      } else if (['min', 'max'].includes(agg.function) && columnMapping[agg.field]) {
        selectParts.push(`${agg.function.toUpperCase()}(${columnMapping[agg.field]}) AS ${alias}`);
      }
    }
    
    if (selectParts.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No valid aggregations could be built'
      });
    }
    
    let query = `SELECT ${selectParts.join(', ')} FROM tickets t WHERE t.tenant_id = $1`;
    const queryParams = [tenantId];
    let paramIndex = 2;
    
    // Add filters
    if (filters !== undefined && filters !== null && (typeof filters !== 'object' || Array.isArray(filters))) {
      return res.status(400).json({ success: false, error: 'Filters must be an object.', field: 'filters' });
    }
    if (filters) {
      if (filters.status && Array.isArray(filters.status) && filters.status.length > 0) {
        const placeholders = filters.status.map(() => `$${paramIndex++}`).join(',');
        query += ` AND t.status IN (${placeholders})`;
        queryParams.push(...filters.status);
      }
      
      if (filters.priority && Array.isArray(filters.priority) && filters.priority.length > 0) {
        const placeholders = filters.priority.map(() => `$${paramIndex++}`).join(',');
        query += ` AND t.priority IN (${placeholders})`;
        queryParams.push(...filters.priority);
      }
      
      if (filters.startDate && filters.endDate) {
        query += ` AND t.created_at BETWEEN $${paramIndex} AND $${paramIndex + 1}`;
        queryParams.push(filters.startDate, filters.endDate);
        paramIndex += 2;
      }
    }
    
    // Add GROUP BY
    if (hasGroupBy) {
      query += ` GROUP BY ${columnMapping[groupBy]}`;
    }
    
    // Add ORDER BY: only one of the columns/aliases this query selects, optionally followed by ASC or DESC (never raw SQL)
    if (orderBy !== undefined && orderBy !== null && orderBy !== '') {
      const parsedOrder = typeof orderBy === 'string' ? /^([A-Za-z_][A-Za-z0-9_]{0,62})(?:\s+(ASC|DESC))?$/i.exec(orderBy.trim()) : null;
      const selectedNames = selectParts.map((part) => (/ AS ([A-Za-z0-9_]+)$/.exec(part) || [])[1]).filter(Boolean);
      if (!parsedOrder || !selectedNames.includes(parsedOrder[1])) {
        return res.status(400).json({ success: false, error: `Sort by one of: ${selectedNames.join(', ')}.`, field: 'orderBy' });
      }
      query += ` ORDER BY ${parsedOrder[1]} ${parsedOrder[2] ? parsedOrder[2].toUpperCase() : 'ASC'}`;
    } else if (selectParts.length > 1) {
      // Order by first aggregation descending
      query += ` ORDER BY 2 DESC`;
    }
    
    // Add LIMIT
    query += ` LIMIT ${Math.min(Math.max(parseInt(limit, 10) || 100, 1), 1000)}`;
    
    console.log('🔍 Aggregation query:', query);
    console.log('🔍 Query params:', queryParams);
    
    const result = await pool.query(query, queryParams);
    
    res.json({
      success: true,
      data: {
        results: result.rows,
        total_groups: result.rows.length
      },
      metadata: {
        tenant_id: tenantId,
        generated_at: new Date().toISOString(),
        query_info: {
          group_by: groupBy,
          aggregations,
          filters
        }
      }
    });
    
  } catch (error) {
    console.error('❌ Aggregation error:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message || 'Failed to execute aggregation' 
    });
  }
});

// Export report data
app.get('/api/reports/export/:reportId', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { reportId } = req.params;
    const { format = 'json' } = req.query;
    
    // Get report configuration
    const reportQuery = `
      SELECT * FROM custom_reports 
      WHERE id = $1 AND tenant_id = $2
    `;
    
    const reportResult = await pool.query(reportQuery, [reportId, tenantId]);
    
    if (reportResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Report not found'
      });
    }
    
    const report = reportResult.rows[0];
    
    // Execute the report based on its configuration
    // This is a simplified example - you would implement actual report execution
    const executionQuery = `
      SELECT * FROM tickets 
      WHERE tenant_id = $1 
      ORDER BY created_at DESC
      LIMIT 1000
    `;
    
    const executionResult = await pool.query(executionQuery, [tenantId]);
    
    if (format === 'csv') {
      const safeName = String(report.name || 'report').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'report';
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}.csv"`);

      // Quoted cells, ISO dates, formula-injection guard (shared/csv.js)
      const columns = Object.keys(executionResult.rows[0] || {});
      res.send(toCsv(columns, executionResult.rows.map(row =>
        columns.map(c => (row[c] !== null && typeof row[c] === 'object' && !(row[c] instanceof Date)) ? JSON.stringify(row[c]) : row[c])
      )));
    } else {
      res.json({
        success: true,
        data: {
          report: report,
          results: executionResult.rows,
          exportedAt: new Date().toISOString()
        }
      });
    }
  } catch (error) {
    console.error('❌ Export error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to export report'
    });
  }
});

// =============================================================================
// SAVED REPORTS
// =============================================================================

// Get saved reports with search and filters
app.get('/api/reports/saved', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { search, type, sortBy = 'updated_at', sortOrder = 'DESC', limit = 50, offset = 0 } = req.query;
    
    if (!tenantId) {
      return res.status(400).json({ 
        success: false, 
        error: 'No tenant ID provided' 
      });
    }
    
    // Validate UUID format
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(tenantId)) {
      console.error('❌ Invalid UUID format for tenant ID:', tenantId);
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid tenant ID format' 
      });
    }
    
    // Build dynamic query with search
    let queryParams = [tenantId];
    let paramIndex = 2;
    let whereClause = 'WHERE tenant_id = $1';
    
    // Search by name or description
    if (search) {
      whereClause += ` AND (name ILIKE $${paramIndex} OR description ILIKE $${paramIndex})`;
      queryParams.push(`%${search}%`);
      paramIndex++;
    }
    
    // Filter by report type
    if (type) {
      whereClause += ` AND report_type = $${paramIndex}`;
      queryParams.push(type);
      paramIndex++;
    }
    
    // Validate sort column
    const allowedSortColumns = ['name', 'created_at', 'updated_at', 'report_type'];
    const safeSortBy = allowedSortColumns.includes(sortBy) ? sortBy : 'updated_at';
    const safeSortOrder = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    
    const savedReportsQuery = `
      SELECT 
        id,
        name,
        description,
        configuration,
        report_type,
        is_public,
        created_by,
        created_at,
        updated_at
      FROM custom_reports
      ${whereClause}
      ORDER BY ${safeSortBy} ${safeSortOrder}
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;
    queryParams.push(parseInt(limit), parseInt(offset));
    
    // Also get total count for pagination
    const countQuery = `SELECT COUNT(*) as total FROM custom_reports ${whereClause}`;
    const countParams = queryParams.slice(0, paramIndex - 1);
    
    const [result, countResult] = await Promise.all([
      pool.query(savedReportsQuery, queryParams),
      pool.query(countQuery, countParams)
    ]);
    
    res.json({
      success: true,
      data: {
        reports: result.rows || [],
        total: parseInt(countResult.rows[0]?.total || 0),
        limit: parseInt(limit),
        offset: parseInt(offset)
      }
    });
    
  } catch (error) {
    console.error('❌ Saved reports error:', error);
    res.json({
      success: true,
      data: {
        reports: [],
        total: 0
      }
    });
  }
});

// Get single saved report by ID
app.get('/api/reports/saved/:reportId', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { reportId } = req.params;
    
    const query = `
      SELECT 
        cr.id,
        cr.name,
        cr.description,
        cr.configuration,
        cr.report_type,
        cr.is_public,
        cr.created_by,
        cr.created_at,
        cr.updated_at,
        u.name as creator_name,
        u.email as creator_email
      FROM custom_reports cr
      LEFT JOIN users u ON cr.created_by = u.id
      WHERE cr.id = $1 AND cr.tenant_id = $2
    `;
    
    const result = await pool.query(query, [reportId, tenantId]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Report not found'
      });
    }
    
    res.json({
      success: true,
      data: result.rows[0]
    });
    
  } catch (error) {
    console.error('❌ Get report error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch report'
    });
  }
});

// Update saved report
app.put('/api/reports/saved/:reportId', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { reportId } = req.params;
    const { name, description, configuration, is_public } = req.body;
    
    // Verify ownership
    const ownerCheck = await pool.query(
      'SELECT id, created_by FROM custom_reports WHERE id = $1 AND tenant_id = $2',
      [reportId, tenantId]
    );
    
    if (ownerCheck.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Report not found'
      });
    }
    
    // Build update query dynamically
    const updates = [];
    const params = [];
    let paramIndex = 1;
    
    if (name !== undefined) {
      updates.push(`name = $${paramIndex++}`);
      params.push(name);
    }
    if (description !== undefined) {
      updates.push(`description = $${paramIndex++}`);
      params.push(description);
    }
    if (configuration !== undefined) {
      updates.push(`configuration = $${paramIndex++}`);
      params.push(JSON.stringify(configuration));
    }
    if (is_public !== undefined) {
      updates.push(`is_public = $${paramIndex++}`);
      params.push(is_public);
    }
    
    updates.push('updated_at = NOW()');
    
    if (updates.length === 1) {
      return res.status(400).json({
        success: false,
        error: 'No fields to update'
      });
    }
    
    params.push(reportId, tenantId);
    
    const updateQuery = `
      UPDATE custom_reports 
      SET ${updates.join(', ')}
      WHERE id = $${paramIndex} AND tenant_id = $${paramIndex + 1}
      RETURNING *
    `;
    
    const result = await pool.query(updateQuery, params);
    
    res.json({
      success: true,
      data: result.rows[0],
      message: 'Report updated successfully'
    });
    
  } catch (error) {
    console.error('❌ Update report error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update report'
    });
  }
});

// Delete saved report
app.delete('/api/reports/saved/:reportId', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { reportId } = req.params;
    
    // Verify ownership before delete
    const deleteQuery = `
      DELETE FROM custom_reports 
      WHERE id = $1 AND tenant_id = $2
      RETURNING id, name
    `;
    
    const result = await pool.query(deleteQuery, [reportId, tenantId]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Report not found or access denied'
      });
    }
    
    res.json({
      success: true,
      message: `Report "${result.rows[0].name}" deleted successfully`,
      data: { id: result.rows[0].id }
    });
    
  } catch (error) {
    console.error('❌ Delete report error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete report'
    });
  }
});

// Duplicate saved report
app.post('/api/reports/saved/:reportId/duplicate', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.id || req.user?.userId;
    const { reportId } = req.params;
    const { newName } = req.body;
    
    // Get original report
    const originalQuery = `
      SELECT name, description, configuration, report_type
      FROM custom_reports 
      WHERE id = $1 AND tenant_id = $2
    `;
    
    const original = await pool.query(originalQuery, [reportId, tenantId]);
    
    if (original.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Report not found'
      });
    }
    
    const report = original.rows[0];
    const duplicateName = newName || `${report.name} (Copy)`;
    
    // Create duplicate
    const insertQuery = `
      INSERT INTO custom_reports (tenant_id, created_by, name, description, configuration, report_type, is_public)
      VALUES ($1, $2, $3, $4, $5, $6, false)
      RETURNING *
    `;
    
    const result = await pool.query(insertQuery, [
      tenantId, userId, duplicateName, report.description, 
      report.configuration, report.report_type
    ]);
    
    res.json({
      success: true,
      data: result.rows[0],
      message: 'Report duplicated successfully'
    });
    
  } catch (error) {
    console.error('❌ Duplicate report error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to duplicate report'
    });
  }
});

// =============================================================================
// ENTERPRISE REPORT SHARING SYSTEM
// =============================================================================

// Helper: Generate secure access token
const generateAccessToken = () => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = '';
  for (let i = 0; i < 32; i++) {
    token += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return token;
};

// Share report with specific users or generate public link
app.post('/api/reports/saved/:reportId/share', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.id || req.user?.userId;
    const { reportId } = req.params;
    const { share_type, user_ids, permissions = 'view', expires_in_days } = req.body;
    
    // Verify report ownership
    const reportCheck = await pool.query(
      'SELECT id, name, created_by FROM custom_reports WHERE id = $1 AND tenant_id = $2',
      [reportId, tenantId]
    );
    
    if (reportCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Report not found' });
    }
    
    const report = reportCheck.rows[0];
    const shares = [];
    const accessToken = generateAccessToken();
    const expiresAt = expires_in_days ? new Date(Date.now() + expires_in_days * 24 * 60 * 60 * 1000) : null;
    
    if (share_type === 'link') {
      // Create public link share
      const insertQuery = `
        INSERT INTO report_shares (report_id, tenant_id, shared_by, share_type, permissions, access_token, expires_at)
        VALUES ($1, $2, $3, 'link', $4, $5, $6)
        RETURNING id, access_token, permissions, expires_at, created_at
      `;
      const result = await pool.query(insertQuery, [reportId, tenantId, userId, permissions, accessToken, expiresAt]);
      
      // Update report to public
      await pool.query('UPDATE custom_reports SET is_public = true WHERE id = $1', [reportId]);
      
      const shareUrl = `${process.env.FRONTEND_URL || 'http://localhost:8080'}/shared-report/${accessToken}`;
      
      shares.push({
        ...result.rows[0],
        share_url: shareUrl
      });
      
    } else if (share_type === 'user' && user_ids && user_ids.length > 0) {
      // Share with specific users
      const sharedByUser = req.user;
      const notificationPromises = [];
      
      for (const targetUserId of user_ids) {
        // Check if user exists and is in same tenant
        const userCheck = await pool.query(
          `SELECT u.id, u.name, u.email FROM users u 
           JOIN tenant_memberships tm ON u.id = tm.user_id 
           WHERE u.id = $1 AND tm.tenant_id = $2`,
          [targetUserId, tenantId]
        );
        
        if (userCheck.rows.length === 0) {
          continue; // Skip invalid users
        }
        
        const targetUser = userCheck.rows[0];
        
        // Check if already shared
        const existingShare = await pool.query(
          'SELECT id FROM report_shares WHERE report_id = $1 AND shared_with = $2',
          [reportId, targetUserId]
        );
        
        if (existingShare.rows.length > 0) {
          // Update existing share
          await pool.query(
            'UPDATE report_shares SET permissions = $1, expires_at = $2 WHERE report_id = $3 AND shared_with = $4',
            [permissions, expiresAt, reportId, targetUserId]
          );
        } else {
          // Create new share
          const insertQuery = `
            INSERT INTO report_shares (report_id, tenant_id, shared_by, shared_with, share_type, permissions, expires_at)
            VALUES ($1, $2, $3, $4, 'user', $5, $6)
            RETURNING id, shared_with, permissions, expires_at, created_at
          `;
          const result = await pool.query(insertQuery, [reportId, tenantId, userId, targetUserId, permissions, expiresAt]);
          
          shares.push({
            ...result.rows[0],
            user: targetUser
          });
          
          // Queue notification for this user (in-app + email)
          notificationPromises.push(
            sendReportShareNotification({
              reportId,
              reportName: report.name,
              sharedByName: sharedByUser.name || sharedByUser.email || 'A team member',
              sharedByEmail: sharedByUser.email,
              targetUser,
              permissions,
              tenantId
            })
          );
        }
      }
      
      // Send all notifications (don't block the response)
      Promise.all(notificationPromises).catch(err => {
        console.error('❌ Error sending share notifications:', err);
      });
      
      // Update report to public if sharing with users
      await pool.query('UPDATE custom_reports SET is_public = true WHERE id = $1', [reportId]);
    }
    
    res.json({
      success: true,
      data: {
        report_id: reportId,
        report_name: report.name,
        shares,
        is_public: true
      },
      message: share_type === 'link' 
        ? 'Shareable link generated successfully' 
        : `Report shared with ${shares.length} user(s)`
    });
    
  } catch (error) {
    console.error('❌ Share report error:', error);
    res.status(500).json({ success: false, error: 'Failed to share report' });
  }
});

// Get all shares for a report
app.get('/api/reports/saved/:reportId/shares', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { reportId } = req.params;
    
    // Verify report ownership
    const reportCheck = await pool.query(
      'SELECT id, name, is_public FROM custom_reports WHERE id = $1 AND tenant_id = $2',
      [reportId, tenantId]
    );
    
    if (reportCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Report not found' });
    }
    
    // Get all shares
    const sharesQuery = `
      SELECT 
        rs.id, rs.share_type, rs.permissions, rs.expires_at, rs.access_token, rs.created_at,
        u.id as user_id, u.name as user_name, u.email as user_email,
        sb.name as shared_by_name
      FROM report_shares rs
      LEFT JOIN users u ON rs.shared_with = u.id
      LEFT JOIN users sb ON rs.shared_by = sb.id
      WHERE rs.report_id = $1 AND rs.tenant_id = $2
      ORDER BY rs.created_at DESC
    `;
    
    const sharesResult = await pool.query(sharesQuery, [reportId, tenantId]);
    
    const shares = sharesResult.rows.map(share => ({
      id: share.id,
      share_type: share.share_type,
      permissions: share.permissions,
      expires_at: share.expires_at,
      created_at: share.created_at,
      share_url: share.access_token ? `${process.env.FRONTEND_URL || 'http://localhost:8080'}/shared-report/${share.access_token}` : null,
      user: share.user_id ? {
        id: share.user_id,
        name: share.user_name,
        email: share.user_email
      } : null,
      shared_by: share.shared_by_name
    }));
    
    res.json({
      success: true,
      data: {
        report: reportCheck.rows[0],
        shares,
        total: shares.length
      }
    });
    
  } catch (error) {
    console.error('❌ Get shares error:', error);
    res.status(500).json({ success: false, error: 'Failed to get shares' });
  }
});

// Remove a share
app.delete('/api/reports/saved/:reportId/shares/:shareId', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { reportId, shareId } = req.params;
    
    const deleteQuery = `
      DELETE FROM report_shares 
      WHERE id = $1 AND report_id = $2 AND tenant_id = $3
      RETURNING id
    `;
    
    const result = await pool.query(deleteQuery, [shareId, reportId, tenantId]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Share not found' });
    }
    
    // Check if there are any remaining shares
    const remainingShares = await pool.query(
      'SELECT id FROM report_shares WHERE report_id = $1',
      [reportId]
    );
    
    // If no shares left, mark report as private
    if (remainingShares.rows.length === 0) {
      await pool.query('UPDATE custom_reports SET is_public = false WHERE id = $1', [reportId]);
    }
    
    res.json({
      success: true,
      message: 'Share removed successfully'
    });
    
  } catch (error) {
    console.error('❌ Remove share error:', error);
    res.status(500).json({ success: false, error: 'Failed to remove share' });
  }
});

// Unshare report completely (remove all shares)
app.post('/api/reports/saved/:reportId/unshare', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { reportId } = req.params;
    
    // Delete all shares
    await pool.query(
      'DELETE FROM report_shares WHERE report_id = $1 AND tenant_id = $2',
      [reportId, tenantId]
    );
    
    // Mark report as private
    await pool.query(
      'UPDATE custom_reports SET is_public = false WHERE id = $1 AND tenant_id = $2',
      [reportId, tenantId]
    );
    
    res.json({
      success: true,
      message: 'Report is now private. All shares have been removed.'
    });
    
  } catch (error) {
    console.error('❌ Unshare error:', error);
    res.status(500).json({ success: false, error: 'Failed to unshare report' });
  }
});

// Get shareable users (users in the same tenant)
app.get('/api/reports/shareable-users', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.id || req.user?.userId;
    
    const usersQuery = `
      SELECT DISTINCT u.id, u.name, u.email, tm.role
      FROM users u
      JOIN tenant_memberships tm ON u.id = tm.user_id
      WHERE tm.tenant_id = $1 AND u.id != $2
      ORDER BY u.name
      LIMIT 100
    `;
    
    const result = await pool.query(usersQuery, [tenantId, userId]);
    
    res.json({
      success: true,
      data: result.rows
    });
    
  } catch (error) {
    console.error('❌ Get shareable users error:', error);
    res.status(500).json({ success: false, error: 'Failed to get users' });
  }
});

// PUBLIC: Access shared report via token (no auth required)
app.get('/api/reports/shared/:accessToken', async (req, res) => {
  try {
    const { accessToken } = req.params;
    
    // Find share by token
    const shareQuery = `
      SELECT 
        rs.id as share_id, rs.report_id, rs.permissions, rs.expires_at,
        cr.name, cr.description, cr.configuration, cr.report_type
      FROM report_shares rs
      JOIN custom_reports cr ON rs.report_id = cr.id
      WHERE rs.access_token = $1 AND rs.share_type = 'link'
    `;
    
    const shareResult = await pool.query(shareQuery, [accessToken]);
    
    if (shareResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Shared report not found or link has expired' });
    }
    
    const share = shareResult.rows[0];
    
    // Check expiration
    if (share.expires_at && new Date(share.expires_at) < new Date()) {
      return res.status(410).json({ success: false, error: 'This share link has expired' });
    }
    
    // Parse configuration
    const config = typeof share.configuration === 'string' 
      ? JSON.parse(share.configuration) 
      : share.configuration;
    
    res.json({
      success: true,
      data: {
        report_id: share.report_id,
        name: share.name,
        description: share.description,
        configuration: config,
        report_type: share.report_type,
        permissions: share.permissions,
        expires_at: share.expires_at
      }
    });
    
  } catch (error) {
    console.error('❌ Access shared report error:', error);
    res.status(500).json({ success: false, error: 'Failed to access shared report' });
  }
});

// PUBLIC: Execute shared report via token (no auth required)
app.post('/api/reports/shared/:accessToken/execute', async (req, res) => {
  try {
    const { accessToken } = req.params;
    
    // Find share and get tenant for execution
    const shareQuery = `
      SELECT 
        rs.id as share_id, rs.report_id, rs.tenant_id, rs.permissions, rs.expires_at,
        cr.name, cr.description, cr.configuration, cr.report_type
      FROM report_shares rs
      JOIN custom_reports cr ON rs.report_id = cr.id
      WHERE rs.access_token = $1 AND rs.share_type = 'link'
    `;
    
    const shareResult = await pool.query(shareQuery, [accessToken]);
    
    if (shareResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Shared report not found' });
    }
    
    const share = shareResult.rows[0];
    
    // Check expiration
    if (share.expires_at && new Date(share.expires_at) < new Date()) {
      return res.status(410).json({ success: false, error: 'This share link has expired' });
    }
    
    // Parse configuration
    const config = typeof share.configuration === 'string' 
      ? JSON.parse(share.configuration) 
      : share.configuration;
    
    const { columns = [], filters = {}, groupBy, sortBy, sortOrder = 'DESC', limit = 1000, aggregations } = config;
    
    const columnMapping = {
      'id': 't.id', 'title': 't.title', 'status': 't.status', 'priority': 't.priority',
      'category': 't.category', 'created_at': 't.created_at', 'updated_at': 't.updated_at',
      'assigned_to': 't.assigned_to', 'created_by': 't.created_by', 'due_date': 't.due_date',
      'sla_breached': 't.sla_breached', 'estimated_hours': 't.estimated_hours', 'actual_hours': 't.actual_hours'
    };
    
    let query = '';
    const queryParams = [share.tenant_id];
    let paramIndex = 2;
    
    if (aggregations && aggregations.length > 0) {
      const selectParts = [];
      if (groupBy && columnMapping[groupBy]) {
        selectParts.push(`${columnMapping[groupBy]} AS ${groupBy}`);
      }
      for (const agg of aggregations) {
        if (!agg.field || !agg.function) continue;
        if (agg.function === 'count') {
          selectParts.push(agg.field === '*' ? `COUNT(*) AS ticket_count` : `COUNT(${columnMapping[agg.field] || agg.field}) AS count_${agg.field}`);
        } else if (['sum', 'avg', 'min', 'max'].includes(agg.function) && columnMapping[agg.field]) {
          selectParts.push(`${agg.function.toUpperCase()}(${columnMapping[agg.field]}) AS ${agg.function}_${agg.field}`);
        }
      }
      if (selectParts.length === 0) selectParts.push('COUNT(*) AS ticket_count');
      query = `SELECT ${selectParts.join(', ')} FROM tickets t WHERE t.tenant_id = $1`;
    } else {
      const validColumns = columns.filter(col => columnMapping[col]);
      if (validColumns.length === 0) validColumns.push('id', 'title', 'status', 'priority', 'created_at');
      query = `SELECT ${validColumns.map(col => `${columnMapping[col]} AS ${col}`).join(', ')} FROM tickets t WHERE t.tenant_id = $1`;
    }
    
    // Add filters
    if (filters.status && Array.isArray(filters.status) && filters.status.length > 0) {
      query += ` AND t.status IN (${filters.status.map(() => `$${paramIndex++}`).join(',')})`;
      queryParams.push(...filters.status);
    }
    if (filters.priority && Array.isArray(filters.priority) && filters.priority.length > 0) {
      query += ` AND t.priority IN (${filters.priority.map(() => `$${paramIndex++}`).join(',')})`;
      queryParams.push(...filters.priority);
    }
    if (filters.startDate && filters.endDate) {
      query += ` AND t.created_at >= $${paramIndex++} AND t.created_at <= $${paramIndex++}`;
      queryParams.push(filters.startDate, filters.endDate);
    }
    
    if (aggregations && aggregations.length > 0 && groupBy && columnMapping[groupBy]) {
      query += ` GROUP BY ${columnMapping[groupBy]}`;
      // Use the first aggregation's alias for ordering
      const firstAgg = aggregations[0];
      let orderByColumn = 'ticket_count'; // default
      if (firstAgg) {
        if (firstAgg.field === '*' && firstAgg.function === 'count') {
          orderByColumn = 'ticket_count';
        } else {
          orderByColumn = `${firstAgg.function}_${firstAgg.field === '*' ? 'all' : firstAgg.field}`;
        }
      }
      query += ` ORDER BY ${orderByColumn} DESC`;
    } else if (sortBy && columnMapping[sortBy]) {
      query += ` ORDER BY ${columnMapping[sortBy]} ${sortOrder === 'ASC' ? 'ASC' : 'DESC'}`;
    } else {
      query += ` ORDER BY t.created_at DESC`;
    }
    
    query += ` LIMIT ${Math.min(Math.max(parseInt(limit, 10) || 1000, 1), 10000)}`;
    
    const result = await pool.query(query, queryParams);
    
    res.json({
      success: true,
      data: {
        report_name: share.name,
        description: share.description,
        results: result.rows,
        total_records: result.rows.length,
        is_aggregation: !!(aggregations && aggregations.length > 0),
        executed_at: new Date().toISOString()
      }
    });
    
  } catch (error) {
    console.error('❌ Execute shared report error:', error);
    res.status(500).json({ success: false, error: 'Failed to execute shared report' });
  }
});

// Execute saved report (re-run with fresh data)
app.post('/api/reports/saved/:reportId/execute', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { reportId } = req.params;
    
    console.log('🔍 Execute report request:', { reportId, tenantId });
    
    // Get report configuration
    const reportQuery = `
      SELECT id, name, description, configuration, report_type
      FROM custom_reports 
      WHERE id = $1 AND tenant_id = $2
    `;
    
    const reportResult = await pool.query(reportQuery, [reportId, tenantId]);
    
    console.log('🔍 Report query result:', reportResult.rows.length, 'rows');
    
    if (reportResult.rows.length === 0) {
      console.log('❌ Report not found for tenant:', tenantId, 'reportId:', reportId);
      return res.status(404).json({
        success: false,
        error: 'Report not found'
      });
    }
    
    const report = reportResult.rows[0];
    const config = typeof report.configuration === 'string' 
      ? JSON.parse(report.configuration) 
      : report.configuration;
    
    // Build and execute the report query based on configuration
    const { columns = [], filters = {}, groupBy, sortBy, sortOrder = 'DESC', limit = 1000, aggregations } = config;
    
    const columnMapping = {
      'id': 't.id', 'title': 't.title', 'status': 't.status', 'priority': 't.priority',
      'category': 't.category', 'created_at': 't.created_at', 'updated_at': 't.updated_at',
      'assigned_to': 't.assigned_to', 'created_by': 't.created_by', 'due_date': 't.due_date',
      'sla_breached': 't.sla_breached', 'estimated_hours': 't.estimated_hours', 'actual_hours': 't.actual_hours'
    };
    
    let query = '';
    const queryParams = [tenantId];
    let paramIndex = 2;
    
    // Check if this is an aggregation report
    if (aggregations && aggregations.length > 0) {
      const selectParts = [];
      
      if (groupBy && columnMapping[groupBy]) {
        selectParts.push(`${columnMapping[groupBy]} AS ${groupBy}`);
      }
      
      for (const agg of aggregations) {
        if (!agg.field || !agg.function) continue;
        const alias = `${agg.function}_${agg.field === '*' ? 'all' : agg.field}`;
        
        if (agg.function === 'count') {
          selectParts.push(agg.field === '*' ? `COUNT(*) AS ticket_count` : `COUNT(${columnMapping[agg.field]}) AS ${alias}`);
        } else if (['sum', 'avg', 'min', 'max'].includes(agg.function) && columnMapping[agg.field]) {
          selectParts.push(`${agg.function.toUpperCase()}(${columnMapping[agg.field]}) AS ${alias}`);
        }
      }
      
      if (selectParts.length === 0) {
        selectParts.push('COUNT(*) AS ticket_count');
      }
      
      query = `SELECT ${selectParts.join(', ')} FROM tickets t WHERE t.tenant_id = $1`;
    } else {
      // Regular report with columns
      const validColumns = columns.filter(col => columnMapping[col]);
      if (validColumns.length === 0) {
        validColumns.push('id', 'title', 'status', 'priority', 'created_at');
      }
      
      const selectCols = validColumns.map(col => `${columnMapping[col]} AS ${col}`).join(', ');
      query = `SELECT ${selectCols} FROM tickets t WHERE t.tenant_id = $1`;
    }
    
    // Add filters
    if (filters.status && Array.isArray(filters.status) && filters.status.length > 0) {
      const placeholders = filters.status.map(() => `$${paramIndex++}`).join(',');
      query += ` AND t.status IN (${placeholders})`;
      queryParams.push(...filters.status);
    }
    
    if (filters.priority && Array.isArray(filters.priority) && filters.priority.length > 0) {
      const placeholders = filters.priority.map(() => `$${paramIndex++}`).join(',');
      query += ` AND t.priority IN (${placeholders})`;
      queryParams.push(...filters.priority);
    }
    
    if (filters.startDate && filters.endDate) {
      query += ` AND t.created_at >= $${paramIndex++} AND t.created_at <= $${paramIndex++}`;
      queryParams.push(filters.startDate, filters.endDate);
    }
    
    // Add GROUP BY for aggregations
    if (aggregations && aggregations.length > 0 && groupBy && columnMapping[groupBy]) {
      query += ` GROUP BY ${columnMapping[groupBy]}`;
    }
    
    // Add ORDER BY
    if (aggregations && aggregations.length > 0) {
      // Use the first aggregation's alias for ordering
      const firstAgg = aggregations[0];
      let orderByColumn = 'ticket_count'; // default
      if (firstAgg) {
        if (firstAgg.field === '*' && firstAgg.function === 'count') {
          orderByColumn = 'ticket_count';
        } else {
          orderByColumn = `${firstAgg.function}_${firstAgg.field === '*' ? 'all' : firstAgg.field}`;
        }
      }
      query += ` ORDER BY ${orderByColumn} DESC`;
    } else if (sortBy && columnMapping[sortBy]) {
      query += ` ORDER BY ${columnMapping[sortBy]} ${sortOrder === 'ASC' ? 'ASC' : 'DESC'}`;
    } else {
      query += ` ORDER BY t.created_at DESC`;
    }
    
    query += ` LIMIT ${Math.min(Math.max(parseInt(limit, 10) || 1000, 1), 10000)}`;
    
    console.log('🔍 Execute report query:', query);
    console.log('🔍 Query params:', queryParams);
    
    const result = await pool.query(query, queryParams);
    
    // Update last_run_at
    await pool.query(
      'UPDATE custom_reports SET updated_at = NOW() WHERE id = $1',
      [reportId]
    );
    
    res.json({
      success: true,
      data: {
        report_id: report.id,
        report_name: report.name,
        description: report.description,
        results: result.rows,
        total_records: result.rows.length,
        is_aggregation: !!(aggregations && aggregations.length > 0),
        configuration: config,
        executed_at: new Date().toISOString()
      }
    });
    
  } catch (error) {
    console.error('❌ Execute report error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to execute report'
    });
  }
});

// =============================================================================
// ENTERPRISE DASHBOARD BUILDER (Grafana/Elastic-style)
// =============================================================================

// Get all dashboards
app.get('/api/dashboards', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.user_id || req.user?.id || req.user?.userId;
    
    const query = `
      SELECT 
        d.*,
        u.name as created_by_name,
        COALESCE(fav.id IS NOT NULL, false) as is_favorite
      FROM dashboards d
      LEFT JOIN users u ON d.created_by = u.id
      LEFT JOIN dashboard_favorites fav ON d.id = fav.dashboard_id AND fav.user_id = $2
      WHERE d.tenant_id = $1
         OR d.is_public = true
         OR d.id IN (SELECT dashboard_id FROM dashboard_shares WHERE shared_with = $2)
      ORDER BY d.updated_at DESC
    `;
    
    const result = await pool.query(query, [tenantId, userId]);
    
    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('❌ Get dashboards error:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch dashboards' });
  }
});

// Get single dashboard by ID
app.get('/api/dashboards/:id', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { id } = req.params;
    const userId = req.user?.user_id || req.user?.id || req.user?.userId;
    
    const query = `
      SELECT 
        d.*,
        u.name as created_by_name,
        COALESCE(fav.id IS NOT NULL, false) as is_favorite
      FROM dashboards d
      LEFT JOIN users u ON d.created_by = u.id
      LEFT JOIN dashboard_favorites fav ON d.id = fav.dashboard_id AND fav.user_id = $3
      WHERE d.id = $1 AND (
        d.tenant_id = $2
        OR d.is_public = true
        OR d.id IN (SELECT dashboard_id FROM dashboard_shares WHERE shared_with = $3)
      )
    `;
    
    const result = await pool.query(query, [id, tenantId, userId]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Dashboard not found' });
    }
    
    // Increment view count
    await pool.query('UPDATE dashboards SET view_count = view_count + 1 WHERE id = $1', [id]);
    
    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('❌ Get dashboard error:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch dashboard' });
  }
});

// Create dashboard
app.post('/api/dashboards', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.user_id || req.user?.id || req.user?.userId;
    const input = parseBody(req, res, dashboardSchema(false));
    if (!input) return;
    const { name, description, panels, global_filters, time_range, auto_refresh, refresh_interval, layout, tags } = input;
    
    const query = `
      INSERT INTO dashboards (
        tenant_id, created_by, name, description, panels, global_filters, 
        time_range, auto_refresh, refresh_interval, layout, tags
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `;
    
    const result = await pool.query(query, [
      tenantId, userId, name.trim(), description || null,
      JSON.stringify(panels || []), JSON.stringify(global_filters || {}),
      time_range || '7d', auto_refresh || false, refresh_interval || 30,
      layout || 'grid', tags || []
    ]);
    
    console.log(`✅ Dashboard created: ${result.rows[0].id} by user ${userId}`);
    
    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('❌ Create dashboard error:', error);
    res.status(500).json({ success: false, error: 'Failed to create dashboard' });
  }
});

// Update dashboard
app.put('/api/dashboards/:id', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.user_id || req.user?.id || req.user?.userId;
    const { id } = req.params;
    const input = parseBody(req, res, dashboardSchema(true));
    if (!input) return;
    const { name, description, panels, global_filters, time_range, auto_refresh, refresh_interval, layout, tags, is_public } = input;
    
    // Check ownership or edit permission
    const checkQuery = `
      SELECT d.created_by, ds.permissions 
      FROM dashboards d
      LEFT JOIN dashboard_shares ds ON d.id = ds.dashboard_id AND ds.shared_with = $3
      WHERE d.id = $1 AND d.tenant_id = $2
    `;
    const checkResult = await pool.query(checkQuery, [id, tenantId, userId]);
    
    if (checkResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Dashboard not found' });
    }
    
    const isOwner = checkResult.rows[0].created_by === userId;
    const hasEditPermission = checkResult.rows[0].permissions === 'edit' || checkResult.rows[0].permissions === 'admin';
    
    if (!isOwner && !hasEditPermission) {
      return res.status(403).json({ success: false, error: 'Not authorized to edit this dashboard' });
    }
    
    const query = `
      UPDATE dashboards SET
        name = COALESCE($3, name),
        description = COALESCE($4, description),
        panels = COALESCE($5, panels),
        global_filters = COALESCE($6, global_filters),
        time_range = COALESCE($7, time_range),
        auto_refresh = COALESCE($8, auto_refresh),
        refresh_interval = COALESCE($9, refresh_interval),
        layout = COALESCE($10, layout),
        tags = COALESCE($11, tags),
        is_public = COALESCE($12, is_public),
        updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2
      RETURNING *
    `;
    
    const result = await pool.query(query, [
      id, tenantId, name || null, description, 
      panels ? JSON.stringify(panels) : null, 
      global_filters ? JSON.stringify(global_filters) : null,
      time_range, auto_refresh, refresh_interval, layout, tags, is_public
    ]);
    
    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('❌ Update dashboard error:', error);
    res.status(500).json({ success: false, error: 'Failed to update dashboard' });
  }
});

// Delete dashboard
app.delete('/api/dashboards/:id', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.user_id || req.user?.id || req.user?.userId;
    const { id } = req.params;
    
    // Only owner can delete
    const result = await pool.query(
      'DELETE FROM dashboards WHERE id = $1 AND tenant_id = $2 AND created_by = $3 RETURNING id',
      [id, tenantId, userId]
    );
    
    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, error: 'Dashboard not found or not authorized' });
    }
    
    res.json({ success: true, message: 'Dashboard deleted' });
  } catch (error) {
    console.error('❌ Delete dashboard error:', error);
    res.status(500).json({ success: false, error: 'Failed to delete dashboard' });
  }
});

// Toggle favorite
app.post('/api/dashboards/:id/favorite', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.user_id || req.user?.id || req.user?.userId;
    const { id } = req.params;
    
    // Check if already favorited
    const checkResult = await pool.query(
      'SELECT id FROM dashboard_favorites WHERE dashboard_id = $1 AND user_id = $2',
      [id, userId]
    );
    
    if (checkResult.rows.length > 0) {
      // Remove favorite
      await pool.query('DELETE FROM dashboard_favorites WHERE dashboard_id = $1 AND user_id = $2', [id, userId]);
      await pool.query('UPDATE dashboards SET favorite_count = favorite_count - 1 WHERE id = $1', [id]);
      res.json({ success: true, is_favorite: false });
    } else {
      // Add favorite
      await pool.query(
        'INSERT INTO dashboard_favorites (dashboard_id, user_id, tenant_id) VALUES ($1, $2, $3)',
        [id, userId, tenantId]
      );
      await pool.query('UPDATE dashboards SET favorite_count = favorite_count + 1 WHERE id = $1', [id]);
      res.json({ success: true, is_favorite: true });
    }
  } catch (error) {
    console.error('❌ Toggle favorite error:', error);
    res.status(500).json({ success: false, error: 'Failed to toggle favorite' });
  }
});

// Clone/duplicate dashboard
app.post('/api/dashboards/:id/clone', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.user_id || req.user?.id || req.user?.userId;
    const { id } = req.params;
    const { name } = req.body;
    
    // Get original dashboard
    const original = await pool.query('SELECT * FROM dashboards WHERE id = $1', [id]);
    
    if (original.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Dashboard not found' });
    }
    
    const source = original.rows[0];
    
    const query = `
      INSERT INTO dashboards (
        tenant_id, created_by, name, description, panels, global_filters, 
        time_range, auto_refresh, refresh_interval, layout, tags
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `;
    
    const result = await pool.query(query, [
      tenantId, userId, name || `${source.name} (Copy)`, source.description,
      source.panels, source.global_filters, source.time_range,
      source.auto_refresh, source.refresh_interval, source.layout, source.tags
    ]);
    
    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('❌ Clone dashboard error:', error);
    res.status(500).json({ success: false, error: 'Failed to clone dashboard' });
  }
});

// Get dashboard templates
app.get('/api/dashboards/templates/list', reportsAuth, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM dashboard_templates ORDER BY usage_count DESC, name ASC'
    );
    
    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('❌ Get templates error:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch templates' });
  }
});

// Create dashboard from template
app.post('/api/dashboards/from-template/:templateId', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const userId = req.user?.user_id || req.user?.id || req.user?.userId;
    const { templateId } = req.params;
    const { name } = req.body;
    
    // Get template
    const template = await pool.query('SELECT * FROM dashboard_templates WHERE id = $1', [templateId]);
    
    if (template.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Template not found' });
    }
    
    const t = template.rows[0];
    
    // Create dashboard from template
    const query = `
      INSERT INTO dashboards (
        tenant_id, created_by, name, description, panels, global_filters, time_range
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `;
    
    const result = await pool.query(query, [
      tenantId, userId, name || t.name, t.description,
      t.panels, t.global_filters, t.time_range
    ]);
    
    // Increment usage count
    await pool.query('UPDATE dashboard_templates SET usage_count = usage_count + 1 WHERE id = $1', [templateId]);
    
    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('❌ Create from template error:', error);
    res.status(500).json({ success: false, error: 'Failed to create from template' });
  }
});

// Dashboard query endpoint - Execute queries for dashboard panels
app.post('/api/reports/dashboard-query', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { metric, groupBy, aggregation, filters = {}, timeRange = '7d' } = req.body;
    // `aggregation` is interpolated into SQL below: allow-list it ('count' or an aggregate of resolution hours).
    if (aggregation !== undefined && !['count', 'avg', 'sum', 'min', 'max'].includes(aggregation)) {
      return res.status(400).json({ success: false, error: 'Invalid aggregation' });
    }
    
    // Calculate date range
    const now = new Date();
    let startDate;
    
    switch (timeRange) {
      case '15m': startDate = new Date(now.getTime() - 15 * 60 * 1000); break;
      case '1h': startDate = new Date(now.getTime() - 60 * 60 * 1000); break;
      case '24h': startDate = new Date(now.getTime() - 24 * 60 * 60 * 1000); break;
      case '7d': startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000); break;
      case '30d': startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000); break;
      case '90d': startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000); break;
      case '1y': startDate = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000); break;
      default: startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    }
    
    let query = '';
    let queryParams = [tenantId, startDate.toISOString()];
    let paramIndex = 3;
    
    // Build query based on metric type
    if (metric === 'tickets') {
      const groupByColumn = {
        status: 't.status',
        priority: 't.priority',
        category: 't.category',
        assigned_to: 'u.name',
        created_date: "DATE_TRUNC('day', t.created_at)",
        resolved_date: "DATE_TRUNC('day', t.resolved_at)",
        hour: "EXTRACT(HOUR FROM t.created_at)",
        day_of_week: "EXTRACT(DOW FROM t.created_at)",
        month: "DATE_TRUNC('month', t.created_at)"
      };
      
      if (groupBy && groupByColumn[groupBy]) {
        query = `
          SELECT 
            ${groupByColumn[groupBy]} as name,
            ${aggregation === 'count' || !aggregation ? 'COUNT(*)' : `${aggregation.toUpperCase()}(CASE WHEN t.status IN ('resolved', 'closed') AND t.resolved_at >= t.created_at THEN EXTRACT(EPOCH FROM (t.resolved_at - t.created_at))/3600 END)`} as value
          FROM tickets t
          LEFT JOIN users u ON t.assigned_to = u.id
          WHERE t.tenant_id = $1 AND t.created_at >= $2 AND t.status::text <> 'deleted'
        `;
        
        // Add filters
        if (filters.status && Array.isArray(filters.status) && filters.status.length > 0) {
          query += ` AND t.status IN (${filters.status.map(() => `$${paramIndex++}`).join(',')})`;
          queryParams.push(...filters.status);
        }
        
        if (filters.priority && Array.isArray(filters.priority) && filters.priority.length > 0) {
          query += ` AND t.priority IN (${filters.priority.map(() => `$${paramIndex++}`).join(',')})`;
          queryParams.push(...filters.priority);
        }
        
        query += ` GROUP BY ${groupByColumn[groupBy]} ORDER BY value DESC LIMIT 50`;
      } else {
        // Stat query - just count
        query = `SELECT COUNT(*) as value FROM tickets t WHERE t.tenant_id = $1 AND t.created_at >= $2 AND t.status::text <> 'deleted'`;
        
        if (filters.status && Array.isArray(filters.status) && filters.status.length > 0) {
          query += ` AND t.status IN (${filters.status.map(() => `$${paramIndex++}`).join(',')})`;
          queryParams.push(...filters.status);
        }
      }
    } else if (metric === 'sla') {
      // SLA verdicts come from sla_metrics (written by sla-service), the same source as every other SLA figure
      query = `
        SELECT 
          ${groupBy ? `DATE_TRUNC('day', t.created_at) as name,` : ''}
          COUNT(*) as total,
          SUM(CASE WHEN sm.resolution_time_breached = true THEN 1 ELSE 0 END) as breached,
          SUM(CASE WHEN sm.resolution_time_breached = false OR sm.resolution_time_breached IS NULL THEN 1 ELSE 0 END) as met,
          AVG(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at))/3600) FILTER (WHERE t.status IN ('resolved', 'closed') AND t.resolved_at >= t.created_at) as avg_hours
        FROM tickets t JOIN sla_metrics sm ON sm.ticket_id = t.id
        WHERE t.tenant_id = $1 AND t.created_at >= $2 AND t.status::text <> 'deleted'
        ${groupBy ? `GROUP BY DATE_TRUNC('day', t.created_at) ORDER BY name` : ''}
      `;
    } else {
      query = `SELECT COUNT(*) as value FROM tickets WHERE tenant_id = $1 AND created_at >= $2 AND status::text <> 'deleted'`;
    }
    
    console.log('📊 Dashboard query:', query);
    console.log('📊 Query params:', queryParams);
    
    const result = await pool.query(query, queryParams);
    
    // Format response based on query type
    let data;
    if (groupBy) {
      data = result.rows.map(row => ({
        ...row,
        name: row.name?.toString() || 'Unknown',
        value: Number(row.value) || 0, // not parseInt: averages (hours) must keep their decimals
      }));
    } else {
      const row = result.rows[0] || {};
      data = {
        ...row,
        value: Number(row.value) || Number(row.total) || 0,
      };
    }
    
    res.json({
      success: true,
      data
    });
  } catch (error) {
    console.error('❌ Dashboard query error:', error);
    res.status(500).json({ success: false, error: 'Failed to execute dashboard query' });
  }
});

// =============================================================================
// SCHEDULED REPORTS
// =============================================================================

// Get scheduled reports
app.get('/api/reports/scheduled', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    
    const query = `
      SELECT 
        rs.*,
        cr.name as report_name,
        u.name as user_name
      FROM report_subscriptions rs
      LEFT JOIN custom_reports cr ON rs.report_id = cr.id
      LEFT JOIN users u ON rs.user_id = u.id
      WHERE rs.tenant_id = $1
      ORDER BY rs.created_at DESC
    `;
    
    const result = await pool.query(query, [tenantId]);
    
    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('❌ Scheduled reports error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch scheduled reports'
    });
  }
});

// Error handling middleware
uuidParams(app, 'reportId', 'id', 'templateId', 'shareId'); // a malformed id is a 404, not a database error
watchPool(pool);
app.use(createErrorHandler({ service: 'reports' }));

// Start server
const PORT = process.env.REPORTS_SERVICE_PORT || 3007;
app.listen(PORT, () => {
  console.log(`✅ Enterprise Reports Service running on port ${PORT}`);
  console.log(`📊 Service ready at http://localhost:${PORT}`);
});

// =============================================================================
// ADVANCED DASHBOARD QUERY ENDPOINT (Grafana-style)
// =============================================================================

// Execute visual query builder queries for dashboard panels
app.post('/api/dashboards/query', reportsAuth, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { queries, timeRange = { from: 'now-24h', to: 'now' }, variables = {} } = req.body;

    if (!queries || !Array.isArray(queries) || queries.length === 0) {
      return res.status(400).json({ success: false, error: 'At least one query is required' });
    }

    // Parse time range - supports both relative (now-24h) and custom (custom:ISO_DATE) formats
    const parseTimeRange = (timeStr) => {
      if (!timeStr) return new Date();
      if (timeStr === 'now') return new Date();
      
      // Handle custom absolute date/time (format: "custom:2024-01-15T00:00:00.000Z")
      if (timeStr.startsWith('custom:')) {
        const isoDate = timeStr.replace('custom:', '');
        const parsed = new Date(isoDate);
        return isNaN(parsed.getTime()) ? new Date() : parsed;
      }
      
      // Handle relative time (now-24h, now-7d, etc.)
      const match = timeStr.match(/now-(\d+)([mhdwy])/);
      if (!match) return new Date();
      
      const [, value, unit] = match;
      const now = new Date();
      const ms = {
        'm': 60 * 1000,
        'h': 60 * 60 * 1000,
        'd': 24 * 60 * 60 * 1000,
        'w': 7 * 24 * 60 * 60 * 1000,
        'y': 365 * 24 * 60 * 60 * 1000,
      };
      return new Date(now.getTime() - parseInt(value) * (ms[unit] || ms['d']));
    };

    const startDate = parseTimeRange(timeRange.from);
    const endDate = parseTimeRange(timeRange.to);

    // Data source table mappings
    const dataSourceTables = {
      tickets: { table: 'tickets', alias: 't', tenantCol: 'tenant_id', timeCol: 'created_at' },
      // users are global rows; their tenant is in tenant_memberships (users has no tenant_id column)
      users: {
        table: '(SELECT u.*, tm.tenant_id AS tenant_id FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id)',
        alias: 'u', tenantCol: 'tenant_id', timeCol: 'created_at'
      },
      sla: { table: 'sla_policies', alias: 's', tenantCol: 'tenant_id', timeCol: 'created_at' },
      cmdb: { table: 'configuration_items', alias: 'c', tenantCol: 'tenant_id', timeCol: 'created_at' },
      workflow: { table: 'workflow_executions', alias: 'we', tenantCol: 'tenant_id', timeCol: 'executed_at' },
    };

    // Process each query
    const results = [];
    
    for (const query of queries) {
      const dsConfig = dataSourceTables[query.dataSource];
      if (!dsConfig) {
        results.push({ queryId: query.id, data: [], error: `Data source "${query.dataSource}" is not available or not yet implemented` });
        continue;
      }

      const { table, alias, tenantCol, timeCol } = dsConfig;

      // Field names, aliases and the sort direction come from the request body and are interpolated into
      // the SQL text below (identifiers cannot be bound as parameters), so only plain identifiers are allowed.
      const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
      const identifiers = [
        ...(query.groupBy || []).map(gb => gb.field),
        ...(query.metrics || []).flatMap(m => [m.field === '*' ? 'id' : m.field, ...(m.alias ? [m.alias] : [])]),
        ...(query.filters || []).filter(f => f.enabled).map(f => f.field),
        ...(query.orderBy?.field ? [query.orderBy.field] : [])
      ];
      const badIdentifier = identifiers.find(name => typeof name !== 'string' || !IDENT.test(name));
      const badDirection = query.orderBy?.direction && !['ASC', 'DESC'].includes(String(query.orderBy.direction).toUpperCase());
      if (badIdentifier !== undefined || badDirection) {
        results.push({ queryId: query.id, data: [], error: 'Invalid field, alias or sort direction in query definition' });
        continue;
      }
      
      // Build SELECT clause from metrics
      const selectParts = [];
      const groupByParts = [];
      
      // Add group by columns first
      if (query.groupBy && query.groupBy.length > 0) {
        for (const gb of query.groupBy) {
          let colExpr = `${alias}.${gb.field}`;
          
          // Handle date intervals
          if (gb.interval) {
            switch (gb.interval) {
              case 'hour':
                colExpr = `DATE_TRUNC('hour', ${alias}.${gb.field})`;
                break;
              case 'day':
                colExpr = `DATE_TRUNC('day', ${alias}.${gb.field})`;
                break;
              case 'week':
                colExpr = `DATE_TRUNC('week', ${alias}.${gb.field})`;
                break;
              case 'month':
                colExpr = `DATE_TRUNC('month', ${alias}.${gb.field})`;
                break;
            }
          }
          
          selectParts.push(`${colExpr} as name`);
          groupByParts.push(colExpr);
        }
      }
      
      // Add metrics
      if (query.metrics && query.metrics.length > 0) {
        for (const metric of query.metrics) {
          let metricExpr = '';
          const field = metric.field === '*' ? '*' : `${alias}.${metric.field}`;
          
          switch (metric.aggregation) {
            case 'count':
              metricExpr = `COUNT(${field})`;
              break;
            case 'sum':
              metricExpr = `SUM(${field})`;
              break;
            case 'avg':
              metricExpr = `AVG(${field})`;
              break;
            case 'min':
              metricExpr = `MIN(${field})`;
              break;
            case 'max':
              metricExpr = `MAX(${field})`;
              break;
            case 'unique':
              metricExpr = `COUNT(DISTINCT ${field})`;
              break;
            default:
              metricExpr = `COUNT(${field})`;
          }
          
          const alias_name = metric.alias || 'value';
          selectParts.push(`${metricExpr} as ${alias_name}`);
        }
      } else {
        // Default: count all
        selectParts.push('COUNT(*) as value');
      }
      
      // Build WHERE clause
      const whereParts = [`${alias}.${tenantCol} = $1`, `${alias}.${timeCol} >= $2`, `${alias}.${timeCol} <= $3`];
      if (query.dataSource === 'tickets') whereParts.push(`${alias}.status::text <> 'deleted'`); // soft-deleted tickets never count
      const queryParams = [tenantId, startDate.toISOString(), endDate.toISOString()];
      let paramIndex = 4;
      
      // Add filters
      if (query.filters && query.filters.length > 0) {
        for (const filter of query.filters) {
          if (!filter.enabled) continue;
          
          const col = `${alias}.${filter.field}`;
          let filterExpr = '';
          
          // Interpolate variables in filter value
          let filterValue = filter.value;
          if (typeof filterValue === 'string' && filterValue.startsWith('$')) {
            const varName = filterValue.slice(1);
            filterValue = variables[varName] || filterValue;
          }
          
          switch (filter.operator) {
            case 'eq':
              filterExpr = `${col} = $${paramIndex}`;
              queryParams.push(filterValue);
              paramIndex++;
              break;
            case 'neq':
              filterExpr = `${col} != $${paramIndex}`;
              queryParams.push(filterValue);
              paramIndex++;
              break;
            case 'gt':
              filterExpr = `${col} > $${paramIndex}`;
              queryParams.push(filterValue);
              paramIndex++;
              break;
            case 'gte':
              filterExpr = `${col} >= $${paramIndex}`;
              queryParams.push(filterValue);
              paramIndex++;
              break;
            case 'lt':
              filterExpr = `${col} < $${paramIndex}`;
              queryParams.push(filterValue);
              paramIndex++;
              break;
            case 'lte':
              filterExpr = `${col} <= $${paramIndex}`;
              queryParams.push(filterValue);
              paramIndex++;
              break;
            case 'contains':
              filterExpr = `${col} ILIKE $${paramIndex}`;
              queryParams.push(`%${filterValue}%`);
              paramIndex++;
              break;
            case 'in':
              const inValues = Array.isArray(filterValue) ? filterValue : String(filterValue).split(',');
              const placeholders = inValues.map((_, i) => `$${paramIndex + i}`);
              filterExpr = `${col} IN (${placeholders.join(', ')})`;
              queryParams.push(...inValues);
              paramIndex += inValues.length;
              break;
            case 'regex':
              filterExpr = `${col} ~ $${paramIndex}`;
              queryParams.push(filterValue);
              paramIndex++;
              break;
          }
          
          if (filterExpr) {
            whereParts.push(filterExpr);
          }
        }
      }
      
      // Build final SQL
      let sql = `SELECT ${selectParts.join(', ')} FROM ${table} ${alias}`;
      sql += ` WHERE ${whereParts.join(' AND ')}`;
      
      if (groupByParts.length > 0) {
        sql += ` GROUP BY ${groupByParts.join(', ')}`;
      }
      
      // Order by - use column position (1) instead of alias to avoid ambiguity
      if (query.orderBy?.field) {
        // If ordering by a grouped field, use position
        const orderDir = String(query.orderBy.direction || 'DESC').toUpperCase();
        if (groupByParts.length > 0) {
          sql += ` ORDER BY 1 ${orderDir}`;
        } else {
          sql += ` ORDER BY ${alias}.${query.orderBy.field} ${orderDir}`;
        }
      } else if (groupByParts.length > 0) {
        // Default: order by first column (the grouped field) ascending
        sql += ' ORDER BY 1 ASC';
      } else {
        // No grouping: order by value descending
        sql += ' ORDER BY value DESC';
      }
      
      // Limit - enforce maximum to prevent DB overload
      const maxLimit = 1000;
      const requestedLimit = query.limit ? parseInt(query.limit) : 100;
      const effectiveLimit = Math.min(Math.max(Number.isFinite(requestedLimit) ? requestedLimit : 100, 1), maxLimit);
      sql += ` LIMIT ${effectiveLimit}`;
      
      console.log('📊 Dashboard Query:', sql, queryParams);
      
      try {
        const result = await pool.query(sql, queryParams);
        results.push(...result.rows);
      } catch (queryError) {
        console.error('❌ Query execution error:', queryError.message);
        results.push({ queryId: query.id, data: [], error: 'Query execution failed' });
      }
    }

    res.json({
      success: true,
      data: results,
      meta: {
        timeRange: { from: startDate.toISOString(), to: endDate.toISOString() },
        queryCount: queries.length,
      }
    });
  } catch (error) {
    console.error('❌ Dashboard query error:', error);
    res.status(500).json({ success: false, error: 'Failed to execute dashboard query' });
  }
});

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('\n⏹️ Shutting down Reports Service...');
  await pool.end();
  process.exit(0);
});

export default app;
