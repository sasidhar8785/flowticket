import express from 'express';
import { createRequire } from 'module';
import { createDatabasePool, testConnection } from '../shared/database.js';
import { authenticateToken } from '../shared/auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import { analyticsCacheService } from '../shared/analytics-cache.js';
import { analyticsCalculatorService } from '../shared/analytics-calculator.js';
import { getCoreMetrics } from '../../shared/ticket-metrics.js';
import { requireFeature, requireAnyFeature, FEATURES } from '../../shared/feature-gating.js';
import { createWorkflowMetricsRoutes } from './workflow-metrics.js';
import { createErrorHandler } from '../../shared/validate.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

console.log('📊 Starting Analytics Service with Enterprise Caching...');

const app = express();
const pool = createDatabasePool();

// Test database connection
testConnection(pool);

// Initialize cache service
analyticsCacheService.startBackgroundJobs();

// Middleware
app.use(express.json());
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'analytics-service');
app.use(metricsMiddleware);

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ANALYTICS: ${req.method} ${req.path}`);
  console.log('ANALYTICS: Headers:', {
    'x-tenant-id': req.headers['x-tenant-id'],
    'authorization': req.headers.authorization ? 'Bearer ***' : 'none'
  });
  next();
});

// Helper function to get the tenant ID for the request (for global admins)
const getRequestTenantId = (req) => {
  // If user is global admin, use x-tenant-id header if provided, otherwise use user's tenant
  if (req.user && req.user.role === 'global_admin') {
    const headerTenantId = req.headers['x-tenant-id'];
    if (headerTenantId) {
      console.log('ANALYTICS: Global admin accessing tenant via header:', headerTenantId);
      return headerTenantId;
    }
    console.log('ANALYTICS: Global admin using default tenant:', req.user.tenantId);
    return req.user.tenantId;
  }
  
  // For regular users, always use their assigned tenant
  console.log('ANALYTICS: Regular user using assigned tenant:', req.user.tenantId);
  return req.user.tenantId;
};

// Helper function to format time periods
const getDateRange = (period) => {
  const now = new Date();
  const ranges = {
    '7d': new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
    '30d': new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
    '90d': new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000),
    '1y': new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000)
  };
  return ranges[period] || ranges['30d'];
};

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('analytics-service', { authenticate: authenticateToken }));

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    service: 'Analytics Service',
    timestamp: new Date().toISOString()
  });
});

// P2 FIX: Add /api/analytics/dashboard endpoint for compatibility with tests
// Feature gated: requires either basic_reporting (included in all plans) or advanced_analytics
app.get('/api/analytics/dashboard', authenticateToken, requireAnyFeature([FEATURES.BASIC_REPORTING, FEATURES.ADVANCED_ANALYTICS]), async (req, res) => {
  try {
    // P1 FIX: Add RBAC - only global_admin and tenant_admin can access analytics
    const userRole = req.user?.role;
    if (!['global_admin', 'tenant_admin'].includes(userRole)) {
      console.log(`🚫 Analytics access denied for role: ${userRole}`);
      return res.status(403).json({
        success: false,
        error: 'Access denied. Analytics requires admin privileges.',
        requiredRoles: ['global_admin', 'tenant_admin'],
        userRole: userRole
      });
    }

    const tenantId = getRequestTenantId(req);
    console.log(`📊 Fetching analytics dashboard for tenant: ${tenantId}`);

    // Get ticket counts by status
    const statusQuery = `
      SELECT 
        status,
        COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 
      GROUP BY status
    `;

    // Get priority distribution
    const priorityQuery = `
      SELECT 
        priority,
        COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 
      GROUP BY priority
    `;

    // Get recent activity (last 30 days)
    const activityQuery = `
      SELECT 
        DATE(created_at) as date,
        COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 
        AND created_at >= NOW() - INTERVAL '30 days'
      GROUP BY DATE(created_at)
      ORDER BY date DESC
    `;

    const [statusResult, priorityResult, activityResult] = await Promise.all([
      pool.query(statusQuery, [tenantId]),
      pool.query(priorityQuery, [tenantId]),
      pool.query(activityQuery, [tenantId])
    ]);

    res.json({
      success: true,
      data: {
        byStatus: statusResult.rows,
        byPriority: priorityResult.rows,
        recentActivity: activityResult.rows
      }
    });
  } catch (error) {
    console.error('Error fetching analytics dashboard:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch analytics dashboard'
    });
  }
});

// GET /api/analytics/metrics/core?range=30d - the single source of truth for the core ticket metrics (definitions in
// backend-ex/shared/ticket-metrics.js). Every screen that shows ticket counts, resolution time, first response, SLA
// compliance or CSAT reads these numbers, directly or through this endpoint.
app.get('/api/analytics/metrics/core', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const range = req.query.range || req.query.period || req.query.timeframe || '30d';
    const data = await getCoreMetrics(pool, tenantId, range);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error fetching core metrics:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch core metrics' });
  }
});

// GET /dashboard/stats?range=30d - Dashboard cards. Counts and times come from the core metrics module so the numbers
// match Analytics, Reports, the Operations center and SLA management for the same period (default: last 30 days).
app.get('/dashboard/stats', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req); // Use enhanced tenant ID logic
    const range = req.query.range || req.query.period || '30d';
    console.log(`📊 Fetching dashboard stats for tenant: ${tenantId}`);

    const [core, statusStats, priorityStats, recentTickets, assignmentStats, topAssignees] = await Promise.all([
      getCoreMetrics(pool, tenantId, range),
      pool.query(`SELECT status::text AS status, COUNT(*)::int AS count FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' GROUP BY status`, [tenantId]),
      pool.query(`SELECT priority::text AS priority, COUNT(*)::int AS count FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' GROUP BY priority`, [tenantId]),
      pool.query(`SELECT COUNT(*)::int AS count FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= NOW() - INTERVAL '7 days'`, [tenantId]),
      pool.query(`SELECT CASE WHEN assigned_to IS NULL THEN 'unassigned' ELSE 'assigned' END AS assignment_status, COUNT(*)::int AS count
                    FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' GROUP BY 1`, [tenantId]),
      pool.query(`SELECT u.name, u.email, COUNT(t.id) AS ticket_count
                    FROM tickets t JOIN users u ON t.assigned_to = u.id
                   WHERE t.tenant_id = $1 AND t.status::text <> 'deleted'
                   GROUP BY u.id, u.name, u.email ORDER BY ticket_count DESC LIMIT 5`, [tenantId]),
    ]);

    const statusCounts = { open: 0, in_progress: 0, waiting: 0, resolved: 0, closed: 0, cancelled: 0 };
    statusStats.rows.forEach((row) => { statusCounts[row.status] = row.count; });
    const priorityCounts = { low: 0, medium: 0, high: 0, critical: 0 };
    priorityStats.rows.forEach((row) => { priorityCounts[row.priority] = row.count; });
    const assignmentCounts = { assigned: 0, unassigned: 0 };
    assignmentStats.rows.forEach((row) => { assignmentCounts[row.assignment_status] = row.count; });
    const recentTicketCount = recentTickets.rows[0]?.count || 0;

    const dashboardData = {
      range: core.range,
      label: core.label,
      core,
      summary: {
        totalTickets: core.tickets.totalAllTime,
        openTickets: core.tickets.openNow,
        inProgressTickets: statusCounts.in_progress,
        waitingTickets: statusCounts.waiting,
        closedTickets: core.tickets.resolved, // resolved + closed, tickets created in the period
        resolvedTicketsCount: core.tickets.resolved,
        createdInPeriod: core.tickets.created,
        recentTickets: recentTicketCount,
        assignedTickets: assignmentCounts.assigned,
        unassignedTickets: assignmentCounts.unassigned,
        averageResolutionHours: core.resolution.avgHours,
        medianResolutionHours: core.resolution.medianHours,
      },
      statusDistribution: statusCounts,
      priorityDistribution: priorityCounts,
      assignmentDistribution: assignmentCounts,
      topAssignees: topAssignees.rows,
      trends: {
        recentTickets: recentTicketCount,
        resolutionRate: core.tickets.resolutionRate == null ? 0 : Math.round(core.tickets.resolutionRate),
      },
    };

    res.json({ success: true, data: dashboardData });
  } catch (error) {
    console.error('Error fetching dashboard stats:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch dashboard statistics' });
  }
});

// GET /dashboard/tickets-by-priority - Get tickets distribution by priority
app.get('/dashboard/tickets-by-priority', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req); // Use enhanced tenant ID logic
    console.log(`📊 Fetching tickets by priority for tenant: ${tenantId}`);

    const query = `
      SELECT 
        priority as name,
        COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 AND status::text <> 'deleted' 
      GROUP BY priority
      ORDER BY 
        CASE priority
          WHEN 'critical' THEN 1
          WHEN 'high' THEN 2  
          WHEN 'medium' THEN 3
          WHEN 'low' THEN 4
          ELSE 5
        END
    `;

    const result = await pool.query(query, [tenantId]);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching tickets by priority:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tickets by priority'
    });
  }
});

// GET /dashboard/tickets-by-category - Get tickets distribution by category
app.get('/dashboard/tickets-by-category', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req); // Use enhanced tenant ID logic
    console.log(`📊 Fetching tickets by category for tenant: ${tenantId}`);

    const query = `
      SELECT 
        COALESCE(category, 'Uncategorized') as name,
        COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 AND status::text <> 'deleted' 
      GROUP BY category
      ORDER BY count DESC
    `;

    const result = await pool.query(query, [tenantId]);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching tickets by category:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tickets by category'
    });
  }
});

// GET /dashboard/ticket-activity - Get ticket activity timeline
app.get('/dashboard/ticket-activity', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req); // Use enhanced tenant ID logic
    const days = parseInt(req.query.days) || 7;
    console.log(`📊 Fetching ticket activity for tenant: ${tenantId}, days: ${days}`);

    const query = `
      SELECT 
        DATE(created_at) as date,
        COUNT(*) as tickets_created
      FROM tickets 
      WHERE tenant_id = $1 AND status::text <> 'deleted' 
        AND created_at >= NOW() - INTERVAL '${days} days'
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `;

    const result = await pool.query(query, [tenantId]);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching ticket activity:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch ticket activity'
    });
  }
});

// GET /dashboard/recent-tickets - Get recent tickets
app.get('/dashboard/recent-tickets', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req); // Use enhanced tenant ID logic
    const limit = parseInt(req.query.limit) || 5;
    console.log(`📊 Fetching recent tickets for tenant: ${tenantId}, limit: ${limit}`);

    const query = `
      SELECT 
        t.id,
        t.title,
        t.status,
        t.priority,
        t.category,
        t.created_at,
        creator.name as created_by_name,
        assignee.name as assignee_name
      FROM tickets t
      LEFT JOIN users creator ON t.created_by = creator.id
      LEFT JOIN users assignee ON t.assigned_to = assignee.id
      WHERE t.tenant_id = $1 AND t.status::text <> 'deleted'
      ORDER BY t.created_at DESC
      LIMIT $2
    `;

    const result = await pool.query(query, [tenantId, limit]);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching recent tickets:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch recent tickets'
    });
  }
});

// GET /dashboard/tickets-by-status - Get tickets distribution by status
app.get('/dashboard/tickets-by-status', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req); // Use enhanced tenant ID logic
    console.log(`📊 Fetching tickets by status for tenant: ${tenantId}`);

    const query = `
      SELECT 
        status as name,
        COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 AND status::text <> 'deleted' 
      GROUP BY status
      ORDER BY count DESC
    `;

    const result = await pool.query(query, [tenantId]);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching tickets by status:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tickets by status'
    });
  }
});

// GET /dashboard/charts - Get chart data for dashboard
app.get('/dashboard/charts', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req); // Use enhanced tenant ID logic
    const { period = '30' } = req.query; // days
    
    console.log(`📈 Fetching chart data for tenant: ${tenantId}, period: ${period} days`);

    // Tickets created over time
    const ticketTrendsQuery = `
      SELECT 
        DATE(created_at) as date,
        COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 AND status::text <> 'deleted' 
        AND created_at >= NOW() - INTERVAL '${period} days'
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `;

    // Tickets resolved over time
    const resolutionTrendsQuery = `
      SELECT 
        DATE(resolved_at) as date,
        COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 AND status::text <> 'deleted' 
        AND status IN ('resolved', 'closed')
        AND resolved_at >= NOW() - INTERVAL '${period} days'
      GROUP BY DATE(resolved_at)
      ORDER BY date ASC
    `;

    // Ticket category distribution
    const categoryStatsQuery = `
      SELECT 
        COALESCE(category, 'General') as category,
        COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 AND status::text <> 'deleted' 
      GROUP BY category
      ORDER BY count DESC
    `;

    const [ticketTrends, resolutionTrends, categoryStats] = await Promise.all([
      pool.query(ticketTrendsQuery, [tenantId]),
      pool.query(resolutionTrendsQuery, [tenantId]),
      pool.query(categoryStatsQuery, [tenantId])
    ]);

    const chartData = {
      ticketTrends: ticketTrends.rows.map(row => ({
        date: row.date,
        tickets: parseInt(row.count)
      })),
      resolutionTrends: resolutionTrends.rows.map(row => ({
        date: row.date,
        resolved: parseInt(row.count)
      })),
      categoryDistribution: categoryStats.rows.map(row => ({
        category: row.category,
        count: parseInt(row.count)
      }))
    };

    console.log(`✅ Chart data generated for tenant ${tenantId}`);

    res.json({
      success: true,
      data: chartData
    });

  } catch (error) {
    console.error('Error fetching chart data:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch chart data'
    });
  }
});

// ========================
// ENTERPRISE ANALYTICS PRO ENDPOINTS
// ========================

// GET /pro/dashboard - Enterprise Dashboard KPIs with Caching
app.get('/pro/dashboard', authenticateToken, async (req, res) => {
  const startTime = Date.now();
  
  try {
    const tenantId = getRequestTenantId(req);
    const period = req.query.period || '30d';
    
    console.log(`📊 Fetching Pro dashboard metrics for tenant ${tenantId}, period: ${period}`);
    
    // Try to get from cache first
    let dashboardData = await analyticsCacheService.getCachedData(tenantId, 'dashboard_kpis', period);
    
    // If not in cache, calculate and store
    if (!dashboardData) {
      console.log(`🔄 Cache MISS - Calculating dashboard metrics for tenant ${tenantId}`);
      dashboardData = await analyticsCalculatorService.calculateDashboardMetrics(tenantId, period);
      
      if (dashboardData) {
        // Store in cache for future requests
        await analyticsCacheService.setCachedData(tenantId, 'dashboard_kpis', period, dashboardData);
      }
    } else {
      console.log(`⚡ Cache HIT - Serving cached dashboard metrics for tenant ${tenantId}`);
    }

    const responseTime = Date.now() - startTime;
    console.log(`✅ Dashboard metrics served in ${responseTime}ms`);

    res.json({
      success: true,
      data: dashboardData,
      meta: {
        cached: !!dashboardData,
        responseTime: responseTime,
        tenantId: tenantId
      }
    });
  } catch (error) {
    const responseTime = Date.now() - startTime;
    console.error('❌ Pro dashboard error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch Pro dashboard metrics',
      responseTime: responseTime
    });
  }
});

// GET /pro/trends - Enterprise Trend Analysis with Caching
app.get('/pro/trends', authenticateToken, async (req, res) => {
  const startTime = Date.now();
  
  try {
    const tenantId = getRequestTenantId(req);
    const period = req.query.period || '30d';
    
    console.log(`📈 Fetching Pro trend data for tenant ${tenantId}, period: ${period}`);
    
    // Try to get from cache first
    let trendsData = await analyticsCacheService.getCachedData(tenantId, 'trends', period);
    
    // If not in cache, calculate and store
    if (!trendsData) {
      console.log(`🔄 Cache MISS - Calculating trends data for tenant ${tenantId}`);
      trendsData = await analyticsCalculatorService.calculateTrendData(tenantId, period);
      
      if (trendsData) {
        // Store in cache for future requests
        await analyticsCacheService.setCachedData(tenantId, 'trends', period, trendsData);
      }
    } else {
      console.log(`⚡ Cache HIT - Serving cached trends data for tenant ${tenantId}`);
    }

    const responseTime = Date.now() - startTime;
    console.log(`✅ Trends data served in ${responseTime}ms`);

    res.json({
      success: true,
      data: trendsData,
      meta: {
        cached: !!trendsData,
        responseTime: responseTime,
        tenantId: tenantId
      }
    });
  } catch (error) {
    const responseTime = Date.now() - startTime;
    console.error('❌ Pro trends error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch Pro trend data',
      responseTime: responseTime
    });
  }
});

// Helper function for cached endpoint responses
const serveCachedAnalytics = async (req, res, metricType, calculatorMethod) => {
  const startTime = Date.now();
  
  try {
    const tenantId = getRequestTenantId(req);
    const period = req.query.period || '30d';
    
    console.log(`📊 Fetching ${metricType} for tenant ${tenantId}, period: ${period}`);
    
    // Try to get from cache first
    let data = await analyticsCacheService.getCachedData(tenantId, metricType, period);
    
    // If not in cache, calculate and store
    if (!data) {
      console.log(`🔄 Cache MISS - Calculating ${metricType} for tenant ${tenantId}`);
      data = await calculatorMethod(tenantId, period);
      
      if (data) {
        // Store in cache for future requests
        await analyticsCacheService.setCachedData(tenantId, metricType, period, data);
      }
    } else {
      console.log(`⚡ Cache HIT - Serving cached ${metricType} for tenant ${tenantId}`);
    }

    const responseTime = Date.now() - startTime;
    console.log(`✅ ${metricType} served in ${responseTime}ms`);

    res.json({
      success: true,
      data: data,
      meta: {
        cached: !!data,
        responseTime: responseTime,
        tenantId: tenantId
      }
    });
  } catch (error) {
    const responseTime = Date.now() - startTime;
    console.error(`❌ ${metricType} error:`, error);
    res.status(500).json({
      success: false,
      error: `Failed to fetch ${metricType}`,
      responseTime: responseTime
    });
  }
};

// GET /pro/tickets - Enterprise Ticket Analytics with Caching
app.get('/pro/tickets', authenticateToken, async (req, res) => {
  await serveCachedAnalytics(req, res, 'tickets', 
    (tenantId, period) => analyticsCalculatorService.calculateTicketAnalytics(tenantId, period)
  );
});

// GET /pro/sla - Enterprise SLA Metrics with Caching
app.get('/pro/sla', authenticateToken, async (req, res) => {
  await serveCachedAnalytics(req, res, 'sla', 
    (tenantId, period) => analyticsCalculatorService.calculateSLAMetrics(tenantId, period)
  );
});

// GET /pro/productivity - Enterprise User Productivity with Caching
app.get('/pro/productivity', authenticateToken, async (req, res) => {
  await serveCachedAnalytics(req, res, 'productivity', 
    (tenantId, period) => analyticsCalculatorService.calculateUserProductivity(tenantId, period)
  );
});

// ========================
// CACHE MANAGEMENT ENDPOINTS
// ========================

// POST /cache/refresh - Manually refresh cache
app.post('/cache/refresh', authenticateToken, async (req, res) => {
  try {
    const { tenantId, metricType, period } = req.body;
    const userTenantId = tenantId || getRequestTenantId(req);
    
    console.log(`🔄 Manual cache refresh requested for tenant ${userTenantId}`);
    
    const result = await analyticsCacheService.refreshCache(userTenantId, metricType);
    
    res.json({
      success: true,
      data: result,
      message: `Cache refreshed for tenant ${userTenantId}`
    });
  } catch (error) {
    console.error('❌ Cache refresh error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to refresh cache'
    });
  }
});

// DELETE /cache/invalidate - Invalidate cache
app.delete('/cache/invalidate', authenticateToken, async (req, res) => {
  try {
    const { tenantId, metricTypes } = req.body;
    const userTenantId = tenantId || getRequestTenantId(req);
    
    console.log(`🗑️ Cache invalidation requested for tenant ${userTenantId}`);
    
    const result = await analyticsCacheService.invalidateCache(userTenantId, metricTypes);
    
    res.json({
      success: true,
      data: { invalidated: result },
      message: `Cache invalidated for tenant ${userTenantId}`
    });
  } catch (error) {
    console.error('❌ Cache invalidation error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to invalidate cache'
    });
  }
});

// GET /cache/status - Get cache performance statistics
app.get('/cache/status', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    
    // Get cache performance stats
    const perfQuery = `
      SELECT 
        metric_type,
        COUNT(*) as total_requests,
        COUNT(CASE WHEN cache_hit = true THEN 1 END) as cache_hits,
        COUNT(CASE WHEN cache_hit = false THEN 1 END) as cache_misses,
        AVG(response_time_ms) as avg_response_time,
        MAX(created_at) as last_request
      FROM analytics_cache_performance 
      WHERE tenant_id = $1 AND created_at >= NOW() - INTERVAL '24 hours'
      GROUP BY metric_type
    `;
    
    // Get cache entries
    const cacheQuery = `
      SELECT 
        metric_type,
        time_period,
        computed_at,
        expires_at,
        version
      FROM analytics_cache 
      WHERE tenant_id = $1
      ORDER BY computed_at DESC
    `;
    
    const [perfResult, cacheResult] = await Promise.all([
      pool.query(perfQuery, [tenantId]),
      pool.query(cacheQuery, [tenantId])
    ]);
    
    const performance = perfResult.rows.map(row => ({
      metricType: row.metric_type,
      totalRequests: parseInt(row.total_requests),
      cacheHits: parseInt(row.cache_hits),
      cacheMisses: parseInt(row.cache_misses),
      hitRate: row.total_requests > 0 ? Math.round((row.cache_hits / row.total_requests) * 100) : 0,
      avgResponseTime: Math.round(parseFloat(row.avg_response_time) || 0),
      lastRequest: row.last_request
    }));
    
    const cacheEntries = cacheResult.rows.map(row => ({
      metricType: row.metric_type,
      timePeriod: row.time_period,
      computedAt: row.computed_at,
      expiresAt: row.expires_at,
      version: row.version,
      isExpired: new Date(row.expires_at) < new Date()
    }));
    
    res.json({
      success: true,
      data: {
        tenantId,
        performance,
        cacheEntries,
        summary: {
          totalCacheEntries: cacheEntries.length,
          expiredEntries: cacheEntries.filter(entry => entry.isExpired).length,
          overallHitRate: performance.length > 0 ? 
            Math.round(performance.reduce((sum, p) => sum + p.hitRate, 0) / performance.length) : 0
        }
      }
    });
  } catch (error) {
    console.error('❌ Cache status error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get cache status'
    });
  }
});

// ========================
// END CACHE MANAGEMENT ENDPOINTS
// ========================

// ========================
// END ENTERPRISE ANALYTICS PRO ENDPOINTS
// ========================

// GET /analytics/reports - Get detailed analytics reports
app.get('/analytics/reports', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req); // Use enhanced tenant ID logic
    const { type = 'overview', startDate, endDate } = req.query;
    
    console.log(`📋 Generating ${type} report for tenant: ${tenantId}`);

    let dateFilter = '';
    let params = [tenantId];
    
    if (startDate && endDate) {
      dateFilter = 'AND created_at BETWEEN $2 AND $3';
      params.push(startDate, endDate);
    }

    let reportData = {};

    if (type === 'overview' || type === 'all') {
      // Performance metrics
      const performanceQuery = `
        SELECT 
          COUNT(*) as total_tickets,
          COUNT(CASE WHEN status IN ('resolved', 'closed') THEN 1 END) as resolved_tickets,
          COUNT(CASE WHEN assigned_to IS NOT NULL THEN 1 END) as assigned_tickets,
          AVG(CASE WHEN status IN ('resolved', 'closed') AND resolved_at >= created_at
              THEN EXTRACT(EPOCH FROM (resolved_at - created_at))/3600 
              END) as avg_resolution_hours
        FROM tickets 
        WHERE tenant_id = $1 AND status::text <> 'deleted' ${dateFilter}
      `;

      const performanceResult = await pool.query(performanceQuery, params);
      reportData.performance = performanceResult.rows[0];
    }

    if (type === 'team' || type === 'all') {
      // Team performance
      const teamQuery = `
        SELECT 
          u.name,
          u.email,
          COUNT(t.id) as assigned_tickets,
          COUNT(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 END) as resolved_tickets,
          AVG(CASE WHEN t.status IN ('resolved', 'closed') AND t.resolved_at >= t.created_at
              THEN EXTRACT(EPOCH FROM (t.resolved_at - t.created_at))/3600 
              END) as avg_resolution_hours
        FROM users u
        LEFT JOIN tickets t ON u.id = t.assigned_to AND t.tenant_id = $1 ${dateFilter.replace('created_at', 't.created_at')}
        WHERE EXISTS (
          SELECT 1 FROM tenant_memberships tm WHERE tm.user_id = u.id AND tm.tenant_id = $1
        )
        GROUP BY u.id, u.name, u.email
        ORDER BY resolved_tickets DESC
      `;

      const teamResult = await pool.query(teamQuery, params);
      reportData.team = teamResult.rows;
    }

    console.log(`✅ ${type} report generated for tenant ${tenantId}`);

    res.json({
      success: true,
      data: reportData
    });

  } catch (error) {
    console.error('Error generating analytics report:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to generate analytics report'
    });
  }
});

// Workflow metrics (POST /internal/metrics for workflow-service, GET /api/analytics/workflow-metrics for staff)
app.use(createWorkflowMetricsRoutes({ pool, authenticate: authenticateToken }));

// Error handling
watchPool(pool);
app.use(createErrorHandler({ service: 'analytics' }));

const PORT = process.env.ANALYTICS_SERVICE_PORT || 3003;
app.listen(PORT, () => {
  console.log(`📊 Analytics Service running on port ${PORT}`);
});

export default app;
