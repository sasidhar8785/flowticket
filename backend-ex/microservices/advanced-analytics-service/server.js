import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createRequire as createRequireForLimiter } from 'module';
const { rateLimitUserKey } = createRequireForLimiter(import.meta.url)('../../shared/service-rate-limit.cjs');
import { body, validationResult } from 'express-validator';
import { Server } from 'socket.io';
import { createServer } from 'http';
import Chart from 'chart.js/auto';
import 'chartjs-adapter-date-fns';
import { SimpleLinearRegression, PolynomialRegression } from 'ml-regression';
import { Matrix } from 'ml-matrix';
import * as ss from 'simple-statistics';
import cron from 'node-cron';
import { createClient } from 'redis';
import { v4 as uuidv4 } from 'uuid';
import winston from 'winston';
import _ from 'lodash';
import { createRequire } from 'module';
import { pool, initializeDatabase } from '../shared/database.js';
import { createOptionalRedis } from '../../shared/optional-redis.cjs';
import { errorHandler, successResponse, errorResponse } from '../shared/utils.js';
import { toCsv } from '../../shared/csv.js';
import { getCoreMetrics } from '../../shared/ticket-metrics.js';
import { authenticateToken } from '../shared/auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import jwt from 'jsonwebtoken';
import { installSocketAuth, tenantRoom } from '../../shared/socket-auth.js';
import rolesModule from '../../shared/roles.cjs';
import { createErrorHandler } from '../../shared/validate.js';
const { isCustomer } = rolesModule;

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

const app = express();
const PORT = process.env.ADVANCED_ANALYTICS_PORT || 3032;

// Initialize database connection
await initializeDatabase();

// Initialize Redis for real-time data caching
const redisClient = createOptionalRedis(createClient, { name: 'advanced-analytics' });

// Configure Winston logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({ filename: 'logs/advanced-analytics.log' })
  ]
});

// Create HTTP server for Socket.IO
const server = createServer(app);

// Initialize Socket.IO with CORS
const io = new Server(server, {
  // Behind a same-origin reverse proxy (all-in-one image) the socket lives under its own path, see docker/web/nginx.conf.
  path: process.env.ANALYTICS_SOCKET_PATH || '/socket.io',
  cors: {
    origin: process.env.CORS_ORIGINS?.split(',') || ['http://localhost:8080', 'http://localhost:5173'],
    credentials: true
  }
});

// Socket.IO handshake auth: tenant rooms are joined from the VERIFIED token, never from a client supplied id.
const jwtConfig = require('../../shared/jwt-config.cjs');
installSocketAuth(io, { jwt, jwtConfig, allowService: false });

// Security middleware
app.use(helmet());
app.use(cors({
  origin: process.env.CORS_ORIGINS?.split(',') || ['http://localhost:8080', 'http://localhost:5173'],
  credentials: true
}));

// Rate limiting
const limiter = rateLimit({
  // Per signed-in user, not per IP: behind the gateway every user shares one address
  keyGenerator: rateLimitUserKey,
  validate: false,
  windowMs: 60 * 1000, // 1 minute
  max: 100, // 100 requests per minute
  message: { success: false, error: 'Too many analytics requests' }
});
app.use(limiter);

// Body parsing
app.use(express.json({ limit: '2mb' }));

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'advanced-analytics-service');
app.use(metricsMiddleware);

// Tenant isolation middleware
const enforceTenantIsolation = (req, res, next) => {
  const tenantId = req.headers['x-tenant-id'] || req.user?.tenantId;
  
  if (!tenantId) {
    return res.status(400).json(errorResponse('Tenant ID required for analytics operations'));
  }
  
  req.tenantId = tenantId;
  next();
};

// Real-time analytics data storage
const analyticsCache = new Map();

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('advanced-analytics-service', { authenticate: authenticateToken }));

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    service: 'advanced-analytics-service', 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    features: {
      real_time_analytics: true,
      predictive_analysis: true,
      chart_generation: true,
      websocket_updates: true,
      tenant_isolation: true
    }
  });
});

// Dashboard Analytics Overview
app.get('/analytics/dashboard', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const timeRange = req.query.range || '7d';
    
    // Check cache first
    const cacheKey = `dashboard:${tenantId}:${timeRange}`;
    const cached = await redisClient.get(cacheKey);
    
    if (cached) {
      return res.json(successResponse(JSON.parse(cached)));
    }

    // Get comprehensive dashboard metrics
    const dashboardData = await generateDashboardMetrics(tenantId, timeRange);
    
    // Cache for one minute
    await redisClient.setEx(cacheKey, 60, JSON.stringify(dashboardData));
    
    // Emit real-time update
    io.to(tenantRoom(tenantId)).emit('dashboard-update', dashboardData);
    
    res.json(successResponse(dashboardData));

  } catch (error) {
    logger.error('Dashboard analytics error:', error);
    res.status(500).json(errorResponse('Failed to load dashboard analytics'));
  }
});

// Chart Data Generation
app.post('/analytics/chart', [
  authenticateToken,
  enforceTenantIsolation,
  body('chart_type').isIn(['line', 'bar', 'pie', 'doughnut', 'area', 'scatter']).withMessage('Valid chart type required'),
  body('metrics').isArray().withMessage('Metrics array required'),
  body('time_range').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json(errorResponse('Validation failed', errors.array()));
    }

    const { chart_type, metrics, time_range, filters } = req.body;
    const tenantId = req.tenantId;

    const chartData = await generateChartData(tenantId, chart_type, metrics, time_range, filters);
    
    res.json(successResponse({
      chart_type,
      data: chartData,
      generated_at: new Date().toISOString(),
      tenant_id: tenantId
    }));

  } catch (error) {
    logger.error('Chart generation error:', error);
    respondError(res, error, 'Failed to generate chart data');
  }
});

// Predictive Analytics
app.post('/analytics/predict', [
  authenticateToken,
  enforceTenantIsolation,
  body('metric').isString().withMessage('Metric name required'),
  body('prediction_type').isIn(['linear', 'polynomial', 'trend']).withMessage('Valid prediction type required'),
  body('forecast_days').isInt({ min: 1, max: 365 }).withMessage('Forecast days between 1-365')
], async (req, res) => {
  try {
    const { metric, prediction_type, forecast_days, historical_days } = req.body;
    const tenantId = req.tenantId;

    const prediction = await generatePredictiveAnalysis(
      tenantId, 
      metric, 
      prediction_type, 
      forecast_days, 
      historical_days || 30
    );
    
    res.json(successResponse({
      metric,
      prediction_type,
      forecast_days,
      prediction,
      confidence_interval: prediction.confidence,
      generated_at: new Date().toISOString()
    }));

  } catch (error) {
    logger.error('Predictive analytics error:', error);
    respondError(res, error, 'Failed to generate prediction');
  }
});

// Real-time Metrics Stream
app.get('/analytics/stream', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const metrics = req.query.metrics?.split(',') || ['tickets', 'users', 'performance'];
    
    // Set up Server-Sent Events
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });

    // Send initial data
    const initialData = await getRealTimeMetrics(tenantId, metrics);
    res.write(`data: ${JSON.stringify({ type: 'initial', data: initialData })}\n\n`);

    // Set up real-time updates
    const intervalId = setInterval(async () => {
      try {
        const liveData = await getRealTimeMetrics(tenantId, metrics);
        res.write(`data: ${JSON.stringify({ type: 'update', data: liveData, timestamp: Date.now() })}\n\n`);
      } catch (error) {
        logger.error('Real-time stream error:', error);
      }
    }, 5000); // Update every 5 seconds

    // Clean up on client disconnect
    req.on('close', () => {
      clearInterval(intervalId);
      logger.info(`Real-time stream closed for tenant ${tenantId}`);
    });

  } catch (error) {
    logger.error('Stream setup error:', error);
    res.status(500).json(errorResponse('Failed to establish real-time stream'));
  }
});

// Advanced Reporting
app.post('/analytics/report', [
  authenticateToken,
  enforceTenantIsolation,
  body('report_type').isIn(['performance', 'sla', 'user_activity', 'financial', 'custom']).withMessage('Valid report type required'),
  body('time_range').isObject().withMessage('Time range object required')
], async (req, res) => {
  try {
    const { report_type, time_range, filters, export_format } = req.body;
    const tenantId = req.tenantId;

    const reportData = await generateAdvancedReport(tenantId, report_type, time_range, filters);
    
    if (export_format === 'csv') {
      // Generate CSV export
      const csv = await generateCSVReport(reportData);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${report_type}_${Date.now()}.csv"`);
      res.send(csv);
    } else {
      res.json(successResponse({
        report_type,
        data: reportData,
        summary: reportData.summary,
        generated_at: new Date().toISOString(),
        total_records: reportData.records?.length || 0
      }));
    }

  } catch (error) {
    logger.error('Advanced reporting error:', error);
    respondError(res, error, 'Failed to generate report');
  }
});

// Anomaly Detection
app.get('/analytics/anomalies', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const metric = req.query.metric || 'tickets';
    const sensitivity = parseFloat(req.query.sensitivity || '0.05');

    const anomalies = await detectAnomalies(tenantId, metric, sensitivity);
    
    res.json(successResponse({
      metric,
      anomalies,
      detection_method: 'statistical_outliers',
      sensitivity,
      detected_at: new Date().toISOString()
    }));

  } catch (error) {
    logger.error('Anomaly detection error:', error);
    respondError(res, error, 'Failed to detect anomalies');
  }
});

// Custom Dashboard Configuration
app.post('/analytics/dashboard/config', [
  authenticateToken,
  enforceTenantIsolation,
  body('widgets').isArray().withMessage('Widgets array required'),
  body('layout').isObject().withMessage('Layout configuration required')
], async (req, res) => {
  try {
    const { widgets, layout, name } = req.body;
    const tenantId = req.tenantId;
    const userId = req.user.id;

    const configId = await saveDashboardConfig(tenantId, userId, { widgets, layout, name });
    
    res.json(successResponse({
      config_id: configId,
      message: 'Dashboard configuration saved successfully'
    }));

  } catch (error) {
    logger.error('Dashboard config error:', error);
    respondError(res, error, 'Failed to save dashboard configuration');
  }
});

// Helper Functions

// ---- dashboard metric helpers (all tenant-scoped; "since" is derived from the requested range) ----
const RANGE_HOURS = { '1h': 1, '24h': 24, '1d': 24, '7d': 168, '30d': 720, '90d': 2160, '1y': 8760 };
function getTimeFilter(range) {
  const hours = RANGE_HOURS[String(range || '7d').toLowerCase()] || RANGE_HOURS['7d'];
  return { range: String(range || '7d'), hours, since: new Date(Date.now() - hours * 3600 * 1000) };
}

async function getTicketMetrics(tenantId, tf) {
  const r = await pool.query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'open')::int AS open,
           COUNT(*) FILTER (WHERE status = 'in_progress')::int AS in_progress,
           COUNT(*) FILTER (WHERE status = 'waiting')::int AS waiting,
           COUNT(*) FILTER (WHERE status IN ('resolved', 'closed'))::int AS resolved,
           COUNT(*) FILTER (WHERE priority = 'critical')::int AS critical,
           COUNT(*) FILTER (WHERE priority = 'high')::int AS high
      FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= $2`, [tenantId, tf.since]);
  return r.rows[0];
}

async function getUserMetrics(tenantId, tf) {
  const r = await pool.query(`
    SELECT COUNT(*)::int AS total_users,
           COUNT(*) FILTER (WHERE u.last_login >= $2)::int AS active_users
      FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
     WHERE tm.tenant_id = $1`, [tenantId, tf.since]);
  return r.rows[0];
}

// Resolution time, first response and SLA compliance come from the shared core metrics (backend-ex/shared/ticket-metrics.js),
// the same numbers as the Dashboard, Analytics, Reports, Operations center and SLA pages for this period.
async function getPerformanceMetrics(tenantId, tf) {
  const core = await getCoreMetrics(pool, tenantId, tf.range);
  return {
    avg_resolution_hours: core.resolution.avgHours ?? 0,
    median_resolution_hours: core.resolution.medianHours ?? 0,
    avg_response_time: core.firstResponse.avgHours ?? 0,
    resolution_rate: core.tickets.created === 0 ? 0 : Math.round((core.tickets.resolved / core.tickets.created) * 10000) / 10000,
    period_label: core.label,
  };
}

async function getSLAMetrics(tenantId, tf) {
  const core = await getCoreMetrics(pool, tenantId, tf.range);
  return {
    total: core.sla.tracked,
    breached: core.sla.resolutionBreached,
    compliance_rate: core.sla.resolutionCompliance ?? 100,
  };
}

async function getTrendData(tenantId, tf) {
  const bucket = tf.hours <= 48 ? 'hour' : 'day';
  const r = await pool.query(`
    SELECT date_trunc('${bucket}', created_at) AS period,
           COUNT(*)::int AS created,
           COUNT(*) FILTER (WHERE status IN ('resolved', 'closed'))::int AS resolved
      FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= $2
     GROUP BY 1 ORDER BY 1`, [tenantId, tf.since]);
  return r.rows;
}

// ---- series / chart / anomaly / report helpers ----
class HttpError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}
const respondError = (res, error, fallback) =>
  (error?.statusCode
    ? res.status(error.statusCode).json(errorResponse(error.message))
    : res.status(500).json(errorResponse(fallback)));

// metric name -> aggregate over the tickets created on that day (tenant-scoped, parameters only for values)
const METRIC_AGGREGATES = {
  tickets: 'COUNT(*)',
  tickets_resolved: "COUNT(*) FILTER (WHERE status IN ('resolved', 'closed'))",
  tickets_open: "COUNT(*) FILTER (WHERE status IN ('open', 'in_progress', 'waiting'))",
  tickets_critical: "COUNT(*) FILTER (WHERE priority = 'critical')",
  sla_breaches: 'COUNT(*) FILTER (WHERE sla_breached)'
};

async function getDailySeries(tenantId, metric, since) {
  const aggregate = METRIC_AGGREGATES[metric];
  if (!aggregate) throw new HttpError(`Unknown metric "${metric}". Supported: ${Object.keys(METRIC_AGGREGATES).join(', ')}`, 400);
  const r = await pool.query(
    `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS date, ${aggregate}::int AS value
       FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= $2
      GROUP BY 1 ORDER BY 1`, [tenantId, since]);
  return r.rows;
}

async function getHistoricalData(tenantId, metric, days) {
  return getDailySeries(tenantId, metric, new Date(Date.now() - Number(days || 30) * 86400000));
}

async function getMetricsData(tenantId, metrics, timeRange) {
  const tf = getTimeFilter(timeRange);
  const series = {};
  const labels = new Set();
  for (const metric of metrics) {
    const rows = await getDailySeries(tenantId, metric, tf.since);
    series[metric] = new Map(rows.map((x) => [x.date, x.value]));
    rows.forEach((x) => labels.add(x.date));
  }
  const sorted = [...labels].sort();
  return { labels: sorted, series: Object.fromEntries(Object.entries(series).map(([m, map]) => [m, sorted.map((d) => map.get(d) || 0)])) };
}

const chartDatasets = (data, metrics, extra = {}) => ({
  labels: data.labels,
  datasets: metrics.map((m) => ({ label: m, data: data.series[m], ...extra }))
});
const generateLineChartData = (data, metrics) => chartDatasets(data, metrics, { fill: false });
const generateBarChartData = (data, metrics) => chartDatasets(data, metrics);
const generateAreaChartData = (data, metrics) => chartDatasets(data, metrics, { fill: true });
const generatePieChartData = (data, metrics) => ({
  labels: metrics,
  datasets: [{ data: metrics.map((m) => data.series[m].reduce((a, b) => a + b, 0)) }]
});
const generateScatterChartData = (data, metrics) => ({
  datasets: metrics.map((m) => ({ label: m, data: data.labels.map((d, i) => ({ x: d, y: data.series[m][i] })) }))
});

// two-sided z threshold for a significance level (0.05 -> 1.96, 0.01 -> 2.58 ...)
const zForSensitivity = (alpha) => (alpha <= 0.01 ? 2.58 : alpha <= 0.05 ? 1.96 : alpha <= 0.1 ? 1.645 : 1.28);

async function detectAnomalies(tenantId, metric, sensitivity) {
  const rows = await getHistoricalData(tenantId, metric, 60);
  if (rows.length < 7) return [];
  const values = rows.map((r) => r.value);
  const mean = ss.mean(values);
  const sd = ss.standardDeviation(values);
  if (!sd) return [];
  const z = zForSensitivity(sensitivity);
  return rows
    .map((r) => ({ date: r.date, value: r.value, z_score: Number(((r.value - mean) / sd).toFixed(2)) }))
    .filter((r) => Math.abs(r.z_score) >= z)
    .map((r) => ({ ...r, direction: r.z_score > 0 ? 'spike' : 'drop', expected: Number(mean.toFixed(2)) }));
}

async function generateAdvancedReport(tenantId, reportType, timeRange, filters) {
  const since = timeRange?.start ? new Date(timeRange.start) : new Date(Date.now() - 30 * 86400000);
  const until = timeRange?.end ? new Date(timeRange.end) : new Date();
  if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime())) throw new HttpError('time_range.start / time_range.end must be valid dates', 400);
  void filters;
  if (reportType === 'performance') {
    const r = await pool.query(
      `SELECT u.name AS agent, u.email,
              COUNT(*)::int AS assigned,
              COUNT(*) FILTER (WHERE t.status IN ('resolved', 'closed'))::int AS resolved,
              COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at)) / 3600) FILTER (WHERE t.status IN ('resolved', 'closed') AND t.resolved_at >= t.created_at)::numeric, 2), 0)::float AS avg_resolution_hours
         FROM tickets t JOIN users u ON u.id = t.assigned_to
        WHERE t.tenant_id = $1 AND t.created_at BETWEEN $2 AND $3
        GROUP BY u.id ORDER BY resolved DESC`, [tenantId, since, until]);
    return { summary: { agents: r.rows.length, assigned: r.rows.reduce((a, x) => a + x.assigned, 0), resolved: r.rows.reduce((a, x) => a + x.resolved, 0) }, records: r.rows };
  }
  if (reportType === 'sla') {
    const r = await pool.query(
      `SELECT COALESCE(t.priority::text, 'unknown') AS priority, COUNT(*)::int AS tickets,
              COUNT(*) FILTER (WHERE sm.resolution_time_breached)::int AS breached
         FROM tickets t JOIN sla_metrics sm ON sm.ticket_id = t.id
        WHERE t.tenant_id = $1 AND t.status::text <> 'deleted' AND t.created_at BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`, [tenantId, since, until]);
    return { summary: { tickets: r.rows.reduce((a, x) => a + x.tickets, 0), breached: r.rows.reduce((a, x) => a + x.breached, 0) }, records: r.rows };
  }
  if (reportType === 'user_activity') {
    const r = await pool.query(
      `SELECT u.name, u.email, tm.role, u.last_login
         FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id WHERE tm.tenant_id = $1 ORDER BY u.last_login DESC NULLS LAST`, [tenantId]);
    return { summary: { users: r.rows.length }, records: r.rows };
  }
  throw new HttpError(`Report type "${reportType}" is not implemented (supported: performance, sla, user_activity)`, 501);
}

async function generateCSVReport(reportData) {
  const records = reportData.records || [];
  if (records.length === 0) return '';
  const columns = Object.keys(records[0]);
  return toCsv(columns, records.map((r) => columns.map((c) => r[c])));
}

async function saveDashboardConfig() {
  throw new HttpError('Saving dashboard layouts is not implemented here; use the dashboard builder API (POST /api/dashboards).', 501);
}

async function generateDashboardMetrics(tenantId, timeRange) {
  const timeFilter = getTimeFilter(timeRange);
  
  // Get all key metrics in parallel
  const [
    ticketMetrics,
    userMetrics,
    performanceMetrics,
    slaMetrics,
    trendData
  ] = await Promise.all([
    getTicketMetrics(tenantId, timeFilter),
    getUserMetrics(tenantId, timeFilter),
    getPerformanceMetrics(tenantId, timeFilter),
    getSLAMetrics(tenantId, timeFilter),
    getTrendData(tenantId, timeFilter)
  ]);

  return {
    tickets: ticketMetrics,
    users: userMetrics,
    performance: performanceMetrics,
    sla: slaMetrics,
    trends: trendData,
    summary: {
      total_tickets: ticketMetrics.total,
      resolution_rate: performanceMetrics.resolution_rate,
      avg_response_time: performanceMetrics.avg_response_time,
      sla_compliance: slaMetrics.compliance_rate
    }
  };
}

async function generateChartData(tenantId, chartType, metrics, timeRange, filters) {
  const data = await getMetricsData(tenantId, metrics, timeRange, filters);
  
  switch (chartType) {
    case 'line':
      return generateLineChartData(data, metrics);
    case 'bar':
      return generateBarChartData(data, metrics);
    case 'pie':
      return generatePieChartData(data, metrics);
    case 'area':
      return generateAreaChartData(data, metrics);
    case 'scatter':
      return generateScatterChartData(data, metrics);
    default:
      return generateLineChartData(data, metrics);
  }
}

async function generatePredictiveAnalysis(tenantId, metric, predictionType, forecastDays, historicalDays) {
  // Get historical data
  const historicalData = await getHistoricalData(tenantId, metric, historicalDays);
  
  if (historicalData.length < 7) {
    throw new HttpError('Insufficient historical data for prediction (need at least 7 days with tickets)', 422);
  }

  // Prepare data for ML
  const x = historicalData.map((_, index) => index);
  const y = historicalData.map(item => item.value);

  let regression;
  
  switch (predictionType) {
    case 'linear':
      regression = new SimpleLinearRegression(x, y);
      break;
    case 'polynomial':
      regression = new PolynomialRegression(x, y, 2);
      break;
    case 'trend':
      // Use simple moving average for trend analysis
      return generateTrendPrediction(y, forecastDays);
    default:
      regression = new SimpleLinearRegression(x, y);
  }

  // Generate predictions
  const predictions = [];
  const startIndex = historicalData.length;
  
  for (let i = 0; i < forecastDays; i++) {
    const predicted = regression.predict(startIndex + i);
    predictions.push({
      date: new Date(Date.now() + (i + 1) * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      predicted_value: Math.max(0, Math.round(predicted))
    });
  }

  // Calculate confidence interval
  const residuals = y.map((actual, index) => actual - regression.predict(index));
  const rmse = Math.sqrt(ss.mean(residuals.map(r => r * r)));
  const confidence = Math.max(0.5, Math.min(0.95, 1 - (rmse / ss.mean(y))));

  return {
    predictions,
    confidence,
    model_type: predictionType,
    rmse,
    historical_accuracy: confidence
  };
}

function generateTrendPrediction(data, forecastDays) {
  const windowSize = Math.min(7, Math.floor(data.length / 3));
  const recentTrend = data.slice(-windowSize);
  const avgTrend = ss.mean(recentTrend);
  const trendSlope = (recentTrend[recentTrend.length - 1] - recentTrend[0]) / windowSize;

  const predictions = [];
  for (let i = 0; i < forecastDays; i++) {
    const predicted = avgTrend + (trendSlope * (i + 1));
    predictions.push({
      date: new Date(Date.now() + (i + 1) * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      predicted_value: Math.max(0, Math.round(predicted))
    });
  }

  return {
    predictions,
    confidence: 0.7,
    model_type: 'trend',
    trend_direction: trendSlope > 0 ? 'increasing' : trendSlope < 0 ? 'decreasing' : 'stable'
  };
}

async function getRealTimeMetrics(tenantId, metrics) {
  const data = {};
  
  for (const metric of metrics) {
    switch (metric) {
      case 'tickets':
        data.tickets = await getRealTimeTicketMetrics(tenantId);
        break;
      case 'users':
        data.users = await getRealTimeUserMetrics(tenantId);
        break;
      case 'performance':
        data.performance = await getRealTimePerformanceMetrics(tenantId);
        break;
    }
  }
  
  return data;
}

async function getRealTimeTicketMetrics(tenantId) {
  const result = await pool.query(`
    SELECT 
      COUNT(*) as total,
      COUNT(CASE WHEN status = 'open' THEN 1 END) as open,
      COUNT(CASE WHEN status = 'in_progress' THEN 1 END) as in_progress,
      COUNT(CASE WHEN status = 'waiting' THEN 1 END) as waiting,
      COUNT(CASE WHEN status IN ('resolved', 'closed') THEN 1 END) as resolved,
      COUNT(CASE WHEN created_at >= NOW() - INTERVAL '1 hour' THEN 1 END) as last_hour
    FROM tickets 
    WHERE tenant_id = $1 AND status::text <> 'deleted'
  `, [tenantId]);

  return result.rows[0];
}

async function getRealTimeUserMetrics(tenantId) {
  const result = await pool.query(`
    SELECT 
      COUNT(*) as total_users,
      COUNT(CASE WHEN u.last_login >= NOW() - INTERVAL '1 hour' THEN 1 END) as active_last_hour,
      COUNT(CASE WHEN u.last_login >= NOW() - INTERVAL '24 hours' THEN 1 END) as active_today
    FROM users u
    JOIN tenant_memberships tm ON tm.user_id = u.id
    WHERE tm.tenant_id = $1
  `, [tenantId]);

  return result.rows[0];
}

async function getRealTimePerformanceMetrics(tenantId) {
  const result = await pool.query(`
    SELECT 
      AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))/3600) FILTER (WHERE status IN ('resolved', 'closed') AND resolved_at >= created_at)::NUMERIC(10,2) as avg_resolution_hours,
      COUNT(CASE WHEN status IN ('resolved', 'closed') THEN 1 END)::FLOAT / NULLIF(COUNT(*), 0)::FLOAT as resolution_rate
    FROM tickets 
    WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= NOW() - INTERVAL '24 hours'
  `, [tenantId]);

  return result.rows[0];
}

// Socket.IO Connection Handling
io.on('connection', (socket) => {
  logger.info('Client connected to analytics WebSocket');
  
  // The tenant room is joined during the authenticated handshake; 'join-tenant' is a no-op kept for older clients.
  socket.on('join-tenant', () => {});
  
  let metricsTimer = null;
  socket.on('disconnect', () => { if (metricsTimer) clearInterval(metricsTimer); });

  socket.on('subscribe-metrics', async (data) => {
    // Live ticket / user counts are staff data: customers (and unknown roles) get nothing.
    if (isCustomer({ role: socket.userRole })) return;
    // Metrics are always those of the tenant of the verified token; a client supplied tenantId is ignored.
    const tenantId = socket.tenantId;
    const allowed = ['tickets', 'users', 'performance'];
    const requested = Array.isArray(data?.metrics) ? data.metrics.filter((m) => allowed.includes(m)) : [];
    const metrics = requested.length > 0 ? requested : allowed;
    if (metricsTimer) clearInterval(metricsTimer);
    const push = async () => {
      try {
        socket.emit('metrics-update', await getRealTimeMetrics(tenantId, metrics));
      } catch (error) {
        logger.error('WebSocket metrics error:', error);
      }
    };
    await push();
    metricsTimer = setInterval(push, 10000); // Every 10 seconds
  });
});

// Scheduled analytics processing
cron.schedule('*/5 * * * *', async () => {
  logger.info('Running scheduled analytics processing...');
  // Process and cache analytics data every 5 minutes
  await processScheduledAnalytics();
});

async function processScheduledAnalytics() {
  try {
    // Get all active tenants
    const tenants = await pool.query('SELECT id FROM tenants WHERE is_active = true');
    
    for (const tenant of tenants.rows) {
      // Pre-calculate and cache common analytics
      const dashboardData = await generateDashboardMetrics(tenant.id, '24h');
      await redisClient.setEx(`dashboard:${tenant.id}:24h`, 60, JSON.stringify(dashboardData));
      
      // Emit real-time updates
      io.to(tenantRoom(tenant.id)).emit('analytics-refresh', dashboardData);
    }
  } catch (error) {
    logger.error('Scheduled analytics processing error:', error);
  }
}

// Additional helper functions would be implemented here...
// (getTicketMetrics, getUserMetrics, etc.)

// Error handling middleware
app.use(errorHandler);

// Start server
// Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
app.use(createErrorHandler({ service: 'advanced-analytics' }));

server.listen(PORT, () => {
  console.log('📊 === FlowTicket Advanced Analytics Service ===');
  console.log(`📍 Service running on port ${PORT}`);
  console.log(`🌐 Health check: http://localhost:${PORT}/health`);
  console.log(`📈 Dashboard: http://localhost:${PORT}/analytics/dashboard`);
  console.log(`⚡ WebSocket: ws://localhost:${PORT}`);
  console.log(`🔄 Real-time updates: Enabled`);
  console.log(`🧮 Predictive analytics: Enabled`);
  console.log(`⏰ Started at: ${new Date().toISOString()}`);
  console.log('=============================================');
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('Advanced Analytics Service: Received SIGTERM, shutting down gracefully');
  await redisClient.disconnect();
  server.close(() => {
    process.exit(0);
  });
});

export default app;