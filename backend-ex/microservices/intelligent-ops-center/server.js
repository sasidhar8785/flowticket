/**
 * Intelligent Operations Center (IOC) Service
 * 
 * UNIQUE ENTERPRISE FEATURE - FlowTicket's Competitive Differentiator
 * 
 * This service provides:
 * 1. AI-Powered Anomaly Detection - Detects unusual patterns in ticket volume, response times, sentiment
 * 2. Predictive Capacity Planning - Forecasts staffing needs based on historical patterns
 * 3. Real-time Operations Health Score - Single metric showing overall system health
 * 4. Automated Incident Correlation - Groups related tickets automatically
 * 5. Impact Analysis Engine - Calculates business impact of incidents
 * 6. Intelligent Escalation Recommendations - Suggests optimal escalation paths
 * 7. Cross-Tenant Benchmarking (SaaS) - Anonymous performance comparisons
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createRequire as createRequireForLimiter } from 'module';
const { rateLimitUserKey } = createRequireForLimiter(import.meta.url)('../../shared/service-rate-limit.cjs');
import { body, validationResult } from 'express-validator';
import { Server } from 'socket.io';
import { createServer } from 'http';
import { createClient } from 'redis';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'node:crypto';
import cron from 'node-cron';
import winston from 'winston';
import _ from 'lodash';
import * as ss from 'simple-statistics';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { installSocketAuth, tenantRoom } from '../../shared/socket-auth.js';
import { createRequire } from 'module';
import { requireFeature, FEATURES } from '../../shared/feature-gating.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import { setupImpactAnalysisRoutes } from './impact-analysis.js';
import { getCoreMetrics } from '../../shared/ticket-metrics.js';
import { createErrorHandler } from '../../shared/validate.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

const { Pool } = pg;

const app = express();
const PORT = process.env.IOC_PORT || 3040;

// Database configuration with tenant isolation
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT) || 5434,
  user: process.env.DB_USER || 'flowticket',
  password: process.env.DB_PASSWORD || 'flowticket123',
  database: process.env.DB_NAME || 'flowticket',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});
require('../../shared/business-metrics.cjs').instrumentPool(pool); // pool size and query timing for Prometheus

// Initialize Redis for real-time data
const redisClient = createClient({
  url: process.env.REDIS_URL || 'redis://:flowticket_redis_2024@localhost:6380'
});

// Connect Redis with error handling (wrapped to avoid top-level await issues)
redisClient.connect().catch(err => {
  console.error('Redis connection error:', err);
});

// Configure Winston logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({ filename: 'logs/intelligent-ops-center.log' })
  ]
});

// Create HTTP server for Socket.IO
const server = createServer(app);

// Initialize Socket.IO with CORS
const io = new Server(server, {
  cors: {
    origin: process.env.CORS_ORIGINS?.split(',') || ['http://localhost:8080', 'http://localhost:5173'],
    credentials: true
  }
});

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
  windowMs: 60 * 1000,
  max: 100,
  message: { success: false, error: 'Too many requests to IOC' }
});
app.use(limiter);

app.use(express.json({ limit: '2mb' }));

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'intelligent-ops-center');
app.use(metricsMiddleware);

// JWT authentication middleware
// Fails fast in production when JWT_SECRET is missing / a known default / too weak.
const jwtConfig = require('../../shared/jwt-config.cjs');
const JWT_SECRET = jwtConfig.getJwtSecret();

// Socket.IO handshake auth: the tenant room is joined from the VERIFIED token, never from a client supplied id.
installSocketAuth(io, { jwt, jwtConfig, allowService: false });

const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ success: false, error: 'Access token required' });
  }

  // No development "mock-token" bypass: every environment authenticates real, signed tokens.
  try {
    const decoded = jwtConfig.verifyJwt(jwt, token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(403).json({ success: false, error: 'Invalid token' });
  }
};

// Tenant isolation middleware
// The tenant ALWAYS comes from the verified token. Only a global_admin may pick another tenant
// through x-tenant-id (the header used to override the token tenant for everybody).
const enforceTenantIsolation = (req, res, next) => {
  let tenantId = req.user?.tenantId;
  const header = req.headers['x-tenant-id'];
  if (req.user?.role === 'global_admin' && typeof header === 'string' && header.trim()) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(header.trim())) {
      return res.status(400).json({ success: false, error: 'Invalid x-tenant-id header' });
    }
    tenantId = header.trim();
  } else if (typeof header === 'string' && header.trim() && header.trim() !== tenantId) {
    require('../../shared/business-metrics.cjs').businessMetrics.recordTenantIsolationViolation();
    return res.status(403).json({ success: false, error: 'Access denied. Cannot access data from other tenants.' });
  }

  if (!tenantId) {
    return res.status(400).json({ success: false, error: 'Tenant ID required' });
  }

  req.tenantId = tenantId;
  next();
};

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('intelligent-ops-center', { authenticate: authenticateToken }));

// ============================================
// HEALTH CHECK
// ============================================
app.get('/health', (req, res) => {
  res.json({ 
    service: 'intelligent-ops-center', 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    features: {
      anomaly_detection: true,
      predictive_capacity: true,
      health_score: true,
      incident_correlation: true,
      impact_analysis: true,
      intelligent_escalation: true,
      cross_tenant_benchmarking: true
    },
    version: '1.0.0'
  });
});

// ============================================
// 1. OPERATIONS HEALTH SCORE
// ============================================
app.get('/api/ioc/health-score', authenticateToken, enforceTenantIsolation, requireFeature(FEATURES.INTELLIGENT_OPS_CENTER), async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const timeframe = req.query.timeframe || '24h';
    
    // Check cache
    const cacheKey = `health-score:${tenantId}:${timeframe}`;
    const cached = await redisClient.get(cacheKey);
    if (cached) {
      return res.json({ success: true, data: JSON.parse(cached) });
    }

    const healthScore = await calculateHealthScore(tenantId, timeframe);
    
    // Cache for 5 minutes
    await redisClient.setEx(cacheKey, 300, JSON.stringify(healthScore));
    
    // Emit real-time update
    io.to(tenantRoom(tenantId)).emit('health-score-update', healthScore);
    
    res.json({ success: true, data: healthScore });
  } catch (error) {
    logger.error('Health score error:', error);
    res.status(500).json({ success: false, error: 'Failed to calculate health score' });
  }
});

// ============================================
// 2. ANOMALY DETECTION
// ============================================
app.get('/api/ioc/anomalies', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { type, severity, timeframe } = req.query;
    
    const anomalies = await detectAnomalies(tenantId, {
      type: type || 'all',
      severity: severity || 'all',
      timeframe: timeframe || '24h'
    });
    
    // mark the ones somebody already acknowledged
    let acked = new Map();
    try {
      const ids = anomalies.map((a) => a.id);
      if (ids.length > 0) {
        const rows = await pool.query(
          `SELECT anomaly_id, acknowledged_at FROM ioc_anomaly_acknowledgements WHERE tenant_id = $1 AND anomaly_id = ANY($2)`,
          [tenantId, ids]
        );
        acked = new Map(rows.rows.map((r) => [r.anomaly_id, r.acknowledged_at]));
      }
    } catch (ackError) {
      logger.warn('Could not read anomaly acknowledgements:', ackError.message);
    }

    res.json({ success: true, data: anomalies.map((a) => ({ ...a, acknowledged: acked.has(a.id), acknowledged_at: acked.get(a.id) ?? null })) });
  } catch (error) {
    logger.error('Anomaly detection error:', error);
    res.status(500).json({ success: false, error: 'Failed to detect anomalies' });
  }
});

app.post('/api/ioc/anomalies/:id/acknowledge', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const id = String(req.params.id || '');
    if (!/^[0-9a-f]{32}$/.test(id)) return res.status(400).json({ success: false, error: 'Invalid anomaly id' });
    await pool.query(
      `INSERT INTO ioc_anomaly_acknowledgements (tenant_id, anomaly_id, acknowledged_by)
       VALUES ($1, $2, $3) ON CONFLICT (tenant_id, anomaly_id) DO NOTHING`,
      [req.tenantId, id, req.user?.userId ?? req.user?.id ?? null]
    );
    res.json({ success: true, data: { id, acknowledged: true } });
  } catch (error) {
    logger.error('Anomaly acknowledge error:', error);
    res.status(500).json({ success: false, error: 'Failed to acknowledge the anomaly' });
  }
});

// ============================================
// 3. PREDICTIVE CAPACITY PLANNING
// ============================================
app.get('/api/ioc/capacity-forecast', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const forecastDays = parseInt(req.query.days) || 7;
    
    const forecast = await generateCapacityForecast(tenantId, forecastDays);
    
    res.json({ success: true, data: forecast });
  } catch (error) {
    logger.error('Capacity forecast error:', error);
    res.status(500).json({ success: false, error: 'Failed to generate capacity forecast' });
  }
});

// ============================================
// 4. INCIDENT CORRELATION
// ============================================
app.post('/api/ioc/correlate-incidents', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { ticket_ids, auto_detect } = req.body;
    if (!auto_detect && (!Array.isArray(ticket_ids) || ticket_ids.length === 0 || ticket_ids.length > 200 || ticket_ids.some((t) => typeof t !== 'string' || t.length > 50))) {
      return res.status(400).json({ success: false, error: 'Send ticket_ids (a list of up to 200 ticket ids) or set auto_detect to true.', field: 'ticket_ids' });
    }
    
    let correlations;
    if (auto_detect) {
      correlations = await autoCorrelateIncidents(tenantId);
    } else {
      correlations = await correlateSpecificIncidents(tenantId, ticket_ids);
    }
    
    res.json({ success: true, data: correlations });
  } catch (error) {
    logger.error('Incident correlation error:', error);
    res.status(500).json({ success: false, error: 'Failed to correlate incidents' });
  }
});

// ============================================
// 5. IMPACT ANALYSIS
// ============================================
app.post('/api/ioc/impact-analysis', authenticateToken, enforceTenantIsolation, [
  body('incident_id').isString().trim().notEmpty().withMessage('Valid incident ID required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const tenantId = req.tenantId;
    const { incident_id, include_cmdb } = req.body;
    
    const impact = await analyzeImpact(tenantId, incident_id, include_cmdb);
    
    res.json({ success: true, data: impact });
  } catch (error) {
    logger.error('Impact analysis error:', error);
    res.status(500).json({ success: false, error: 'Failed to analyze impact' });
  }
});

// ============================================
// 6. INTELLIGENT ESCALATION RECOMMENDATIONS
// ============================================
app.post('/api/ioc/escalation-recommendation', authenticateToken, enforceTenantIsolation, [
  body('ticket_id').isString().trim().notEmpty().withMessage('Valid ticket ID required')
], async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { ticket_id } = req.body;
    if (typeof ticket_id !== 'string' || !ticket_id.trim() || ticket_id.length > 50) {
      return res.status(400).json({ success: false, error: 'Valid ticket ID required', field: 'ticket_id' });
    }
    
    const recommendation = await generateEscalationRecommendation(tenantId, ticket_id);
    
    res.json({ success: true, data: recommendation });
  } catch (error) {
    logger.error('Escalation recommendation error:', error);
    res.status(500).json({ success: false, error: 'Failed to generate escalation recommendation' });
  }
});

// ============================================
// 7. CROSS-TENANT BENCHMARKING (SaaS Feature)
// ============================================
app.get('/api/ioc/benchmark', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { category, timeframe } = req.query;
    
    // Anonymous benchmarking - no tenant data exposed
    const benchmark = await generateAnonymousBenchmark(tenantId, category, timeframe);
    
    res.json({ success: true, data: benchmark });
  } catch (error) {
    logger.error('Benchmarking error:', error);
    res.status(500).json({ success: false, error: 'Failed to generate benchmark' });
  }
});

// ============================================
// 8. REAL-TIME OPERATIONS DASHBOARD
// ============================================
app.get('/api/ioc/dashboard', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    
    // Comprehensive dashboard data
    const [healthScore, anomalies, activeIncidents, capacityStatus] = await Promise.all([
      calculateHealthScore(tenantId, '24h'),
      detectAnomalies(tenantId, { type: 'all', severity: 'high', timeframe: '24h' }),
      getActiveIncidents(tenantId),
      getCurrentCapacityStatus(tenantId)
    ]);
    
    const dashboard = {
      health_score: healthScore,
      active_anomalies: anomalies.length,
      anomaly_summary: anomalies.slice(0, 5),
      active_incidents: activeIncidents.count,
      critical_incidents: activeIncidents.critical,
      capacity_status: capacityStatus,
      last_updated: new Date().toISOString()
    };
    
    res.json({ success: true, data: dashboard });
  } catch (error) {
    logger.error('Dashboard error:', error);
    res.status(500).json({ success: false, error: 'Failed to load dashboard' });
  }
});

// ============================================
// 9. PERFORMANCE METRICS ENDPOINT
// ============================================
app.get('/api/ioc/metrics/performance', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const timeframe = req.query.timeframe || '24h';
    
    // Calculate performance metrics
    const metrics = await calculatePerformanceMetrics(tenantId, timeframe);
    
    res.json({ success: true, data: metrics });
  } catch (error) {
    logger.error('Performance metrics error:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch performance metrics' });
  }
});

// ============================================
// ROUTE ALIASES (for frontend compatibility)
// ============================================
// Alias: /api/ioc/capacity/forecast -> /api/ioc/capacity-forecast
app.get('/api/ioc/capacity/forecast', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const forecastDays = parseInt(req.query.periods) || parseInt(req.query.days) || 7;
    
    const forecast = await generateCapacityForecast(tenantId, forecastDays);
    
    res.json({ success: true, data: forecast });
  } catch (error) {
    logger.error('Capacity forecast error:', error);
    res.status(500).json({ success: false, error: 'Failed to generate capacity forecast' });
  }
});

// Alias: /api/ioc/capacity/staffing
app.get('/api/ioc/capacity/staffing', authenticateToken, enforceTenantIsolation, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const [status, forecast] = await Promise.all([
      getCurrentCapacityStatus(tenantId),
      generateCapacityForecast(tenantId, 7).catch(() => null)
    ]);

    const recommendations = [];
    if (status.status === 'overloaded') {
      recommendations.push({ action: 'rebalance_now', count: 0, priority: 'high',
        reason: `${status.open_tickets} open tickets across ${status.active_agents} working agents (${status.tickets_per_agent} each). Reassign or add help today.` });
    } else if (status.status === 'busy') {
      recommendations.push({ action: 'watch_workload', count: 0, priority: 'medium',
        reason: `${status.tickets_per_agent} open tickets per working agent is above the comfortable level of 10.` });
    }
    const plan = forecast?.capacity_planning;
    if (plan && plan.staffing_gap > 0) {
      recommendations.push({ action: 'add_agents', count: plan.staffing_gap, priority: plan.staffing_gap > 2 ? 'high' : 'medium',
        reason: `The forecast peak needs about ${plan.recommended_agents} agents and you have ${plan.current_agents}.` });
    } else if (plan && plan.staffing_gap < -2) {
      recommendations.push({ action: 'capacity_available', count: Math.abs(plan.staffing_gap), priority: 'low',
        reason: `You have about ${Math.abs(plan.staffing_gap)} more agents than the forecast volume needs.` });
    }

    res.json({
      success: true,
      data: {
        currentUtilization: status.utilization_percent,
        openTickets: status.open_tickets,
        activeAgents: status.active_agents,
        ticketsPerAgent: status.tickets_per_agent,
        status: status.status,
        recommendations
      }
    });
  } catch (error) {
    logger.error('Staffing recommendations error:', error);
    res.status(500).json({ success: false, error: 'Failed to get staffing recommendations' });
  }
});

// ============================================
// HELPER FUNCTIONS
// ============================================

async function calculateHealthScore(tenantId, timeframe) {
  const hours = parseTimeframe(timeframe);
  const startTime = new Date(Date.now() - hours * 60 * 60 * 1000);

  // SLA compliance and resolution time come from the shared core metrics (backend-ex/shared/ticket-metrics.js), the same
  // numbers as the Dashboard, Analytics, Reports and SLA pages for this period.
  const core = await getCoreMetrics(pool, tenantId, timeframe);
  const metrics = await Promise.all([
    Promise.resolve(null),
    Promise.resolve(null),

    // Volume score - measure backlog health
    pool.query(`
      SELECT 
        COUNT(*) FILTER (WHERE status IN ('open', 'in_progress', 'waiting')) as open_tickets,
        COUNT(*) FILTER (WHERE priority = 'critical' AND status IN ('open', 'in_progress', 'waiting')) as critical_open,
        COUNT(*) as total_recent
      FROM tickets 
      WHERE tenant_id = $1 AND created_at >= $2 AND status::text <> 'deleted'
    `, [tenantId, startTime]),
    
    // Agent utilization: people currently carrying open work
    pool.query(`
      SELECT 
        COUNT(DISTINCT assigned_to) as active_agents,
        COUNT(*) as assigned_tickets
      FROM tickets 
      WHERE tenant_id = $1 AND status IN ('open', 'in_progress', 'waiting') AND assigned_to IS NOT NULL
    `, [tenantId])
  ]);

  // Calculate component scores (0-100)
  const slaRate = core.sla.resolutionCompliance ?? 100;
  
  const avgResolution = (core.resolution.avgHours || 0) * 60; // minutes
  const resolutionScore = Math.max(0, 100 - (avgResolution / 1440) * 20); // Penalty for slow resolution (based on 24h target)
  
  // Volume health score
  const openTickets = metrics[2].rows[0].open_tickets || 0;
  const criticalOpen = metrics[2].rows[0].critical_open || 0;
  const volumeScore = Math.max(0, 100 - (openTickets / 50) * 10 - (criticalOpen * 5)); // Penalty for high volume and critical issues
  
  // Agent workload balance
  const activeAgents = metrics[3].rows[0].active_agents || 1;
  const assignedTickets = metrics[3].rows[0].assigned_tickets || 0;
  const avgLoadPerAgent = activeAgents > 0 ? assignedTickets / activeAgents : 0;
  const workloadScore = Math.max(0, Math.min(100, 100 - (avgLoadPerAgent - 5) * 5)); // Ideal load is 5 tickets per agent
  
  // Weighted health score
  const healthScore = Math.round(
    slaRate * 0.30 +
    resolutionScore * 0.25 +
    volumeScore * 0.25 +
    workloadScore * 0.20
  );

  const trend = await getHealthScoreTrend(tenantId, timeframe);
  const sentiment = await calculateSentimentScore(tenantId, startTime);

  return {
    overall: healthScore,
    components: {
      ticketVolume: Math.round(volumeScore),
      responseTime: Math.round(workloadScore),
      resolution: Math.round(resolutionScore),
      sentiment: sentiment.score, // null when there is no customer feedback in the period
      sentimentSource: sentiment.source,
      sentimentSamples: sentiment.samples,
      slaCompliance: Math.round(slaRate)
    },
    trend: trend,
    lastUpdated: new Date().toISOString()
  };
}

/**
 * Customer sentiment 0-100 from real feedback: CSAT answers in the period (good = 100, neutral = 50, bad = 0), else the
 * sentiment score stored on tickets (-1..1). No feedback at all = null, never a made-up number.
 */
async function calculateSentimentScore(tenantId, startTime) {
  try {
    const csat = await pool.query(`
      SELECT COUNT(*)::int AS n,
             AVG(CASE rating WHEN 'good' THEN 100 WHEN 'neutral' THEN 50 WHEN 'bad' THEN 0 END)::float AS score
      FROM ticket_csat WHERE tenant_id = $1 AND created_at >= $2
    `, [tenantId, startTime]);
    if (csat.rows[0].n > 0) return { score: Math.round(csat.rows[0].score), source: 'csat', samples: csat.rows[0].n };
    const scored = await pool.query(`
      SELECT COUNT(*)::int AS n, AVG(sentiment_score)::float AS avg
      FROM tickets WHERE tenant_id = $1 AND created_at >= $2 AND sentiment_score IS NOT NULL
    `, [tenantId, startTime]);
    if (scored.rows[0].n > 0) return { score: Math.round(((scored.rows[0].avg + 1) / 2) * 100), source: 'ticket_sentiment', samples: scored.rows[0].n };
  } catch (error) {
    logger.warn('Sentiment score unavailable:', error.message);
  }
  return { score: null, source: null, samples: 0 };
}

async function getHealthScoreTrend(tenantId, timeframe) {
  // Compare current period with previous period
  const hours = parseTimeframe(timeframe);
  const previousStart = new Date(Date.now() - hours * 2 * 60 * 60 * 1000);
  const previousEnd = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const prevMetrics = await pool.query(`
    SELECT 
      COUNT(*) FILTER (WHERE sla_breached = false OR sla_breached IS NULL) as met,
      COUNT(*) as total
    FROM tickets 
    WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3 AND status IN ('resolved', 'closed')
  `, [tenantId, previousStart, previousEnd]);
  
  const prevRate = prevMetrics.rows[0].total > 0 
    ? (prevMetrics.rows[0].met / prevMetrics.rows[0].total) * 100 
    : 100;
  
  // Get current rate
  const currentStart = new Date(Date.now() - hours * 60 * 60 * 1000);
  const currentMetrics = await pool.query(`
    SELECT 
      COUNT(*) FILTER (WHERE sla_breached = false OR sla_breached IS NULL) as met,
      COUNT(*) as total
    FROM tickets 
    WHERE tenant_id = $1 AND created_at >= $2 AND status IN ('resolved', 'closed')
  `, [tenantId, currentStart]);
  
  const currentRate = currentMetrics.rows[0].total > 0 
    ? (currentMetrics.rows[0].met / currentMetrics.rows[0].total) * 100 
    : 100;
  
  const change = currentRate - prevRate;
  // Return just the direction string for frontend compatibility
  return change > 5 ? 'improving' : change < -5 ? 'declining' : 'stable';
}

// Stable id per anomaly (type + the hour / day it belongs to), so an acknowledgement still applies when it is detected again
const anomalyId = (type, key) => crypto.createHash('sha1').update(`${type}:${key}`).digest('hex').slice(0, 32);

async function detectAnomalies(tenantId, options) {
  const anomalies = [];
  const hours = parseTimeframe(options.timeframe);
  const startTime = new Date(Date.now() - hours * 60 * 60 * 1000);

  // Ticket volume anomaly detection
  const volumeData = await pool.query(`
    SELECT 
      date_trunc('hour', created_at) as hour,
      COUNT(*) as count
    FROM tickets 
    WHERE tenant_id = $1 AND created_at >= $2
    GROUP BY date_trunc('hour', created_at)
    ORDER BY hour
  `, [tenantId, startTime]);

  if (volumeData.rows.length > 3) {
    const counts = volumeData.rows.map(r => parseInt(r.count));
    const mean = ss.mean(counts);
    const stdDev = ss.standardDeviation(counts);
    
    // Detect outliers (Z-score > 2)
    volumeData.rows.forEach((row, i) => {
      const zScore = (counts[i] - mean) / stdDev;
      if (Math.abs(zScore) > 2) {
        anomalies.push({
          id: anomalyId('volume_spike', new Date(row.hour).toISOString()),
          type: 'volume_spike',
          severity: Math.abs(zScore) > 3 ? 'critical' : 'high',
          description: `Ticket volume ${zScore > 0 ? 'spike' : 'drop'} detected`,
          details: {
            timestamp: row.hour,
            expected: Math.round(mean),
            actual: counts[i],
            z_score: Math.round(zScore * 100) / 100
          },
          detected_at: new Date().toISOString()
        });
      }
    });
  }

  // Response time anomaly: minutes from creation to the first reply (first_response_at, written by the SLA engine)
  const responseData = await pool.query(`
    SELECT 
      EXTRACT(EPOCH FROM (first_response_at - created_at))/60 as response_minutes
    FROM tickets 
    WHERE tenant_id = $1 AND created_at >= $2 AND status::text <> 'deleted'
      AND first_response_at IS NOT NULL AND first_response_at >= created_at
    ORDER BY created_at
  `, [tenantId, startTime]);

  if (responseData.rows.length > 5) {
    const times = responseData.rows.map(r => parseFloat(r.response_minutes));
    const mean = ss.mean(times);
    const stdDev = ss.standardDeviation(times);
    
    const recentAvg = ss.mean(times.slice(-5));
    const zScore = (recentAvg - mean) / stdDev;
    
    if (zScore > 2) {
      anomalies.push({
        id: anomalyId('response_delay', new Date().toISOString().slice(0, 13)),
        type: 'response_delay',
        severity: zScore > 3 ? 'critical' : 'high',
        description: 'Response time degradation detected',
        details: {
          expected_minutes: Math.round(mean),
          actual_minutes: Math.round(recentAvg),
          z_score: Math.round(zScore * 100) / 100
        },
        detected_at: new Date().toISOString()
      });
    }
  }

  // Sentiment anomaly detection - Skip if column doesn't exist
  // Note: sentiment_score column is optional and may not exist in all deployments
  try {
    const sentimentData = await pool.query(`
      SELECT sentiment_score
      FROM tickets 
      WHERE tenant_id = $1 AND created_at >= $2 AND sentiment_score IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 50
    `, [tenantId, startTime]);

    if (sentimentData.rows.length > 10) {
      const scores = sentimentData.rows.map(r => parseFloat(r.sentiment_score));
      const recentAvg = ss.mean(scores.slice(0, 10));
      
      if (recentAvg < -0.5) {
        anomalies.push({
          id: anomalyId('sentiment_drop', new Date().toISOString().slice(0, 10)),
          type: 'sentiment_drop',
          severity: recentAvg < -0.7 ? 'critical' : 'high',
          description: 'Negative customer sentiment spike detected',
          details: {
            average_sentiment: Math.round(recentAvg * 100) / 100,
            sample_size: 10
          },
          detected_at: new Date().toISOString()
        });
      }
    }
  } catch (sentimentError) {
    // Sentiment analysis column may not exist - skip this check
    logger.debug('Sentiment analysis skipped: column may not exist', { error: sentimentError.message });
  }

  // Filter by severity if specified
  if (options.severity !== 'all') {
    return anomalies.filter(a => a.severity === options.severity);
  }

  return anomalies;
}

async function generateCapacityForecast(tenantId, forecastDays) {
  // Get historical ticket data for forecasting
  const historicalData = await pool.query(`
    SELECT 
      date_trunc('day', created_at) as day,
      COUNT(*) as ticket_count,
      COUNT(DISTINCT assigned_to) as unique_agents
    FROM tickets 
    WHERE tenant_id = $1 AND created_at >= NOW() - INTERVAL '90 days'
    GROUP BY date_trunc('day', created_at)
    ORDER BY day
  `, [tenantId]);

  if (historicalData.rows.length < 14) {
    return {
      status: 'insufficient_data',
      message: 'Need at least 14 days of data for forecasting',
      recommendation: 'Continue using system to build historical data'
    };
  }

  const dailyCounts = historicalData.rows.map(r => parseInt(r.ticket_count));
  
  // Simple moving average forecast
  const windowSize = 7;
  const recentAvg = ss.mean(dailyCounts.slice(-windowSize));
  
  // Trend detection
  const firstHalf = ss.mean(dailyCounts.slice(0, Math.floor(dailyCounts.length / 2)));
  const secondHalf = ss.mean(dailyCounts.slice(Math.floor(dailyCounts.length / 2)));
  const trend = (secondHalf - firstHalf) / firstHalf;
  
  // Generate forecast
  const forecast = [];
  for (let i = 1; i <= forecastDays; i++) {
    const date = new Date(Date.now() + i * 24 * 60 * 60 * 1000);
    const predicted = Math.round(recentAvg * (1 + trend * (i / 30)));
    
    forecast.push({
      date: date.toISOString().split('T')[0],
      predicted_tickets: predicted,
      confidence_interval: {
        lower: Math.round(predicted * 0.8),
        upper: Math.round(predicted * 1.2)
      }
    });
  }

  // Calculate required agents (assuming 10 tickets per agent per day)
  const ticketsPerAgent = 10;
  const peakPredicted = Math.max(...forecast.map(f => f.predicted_tickets));
  const recommendedAgents = Math.ceil(peakPredicted / ticketsPerAgent);

  // Get current agent count
  const agentCount = await pool.query(`
    SELECT COUNT(*) as count
    FROM users u
    JOIN tenant_memberships tm ON u.id = tm.user_id
    WHERE tm.tenant_id = $1 AND tm.role::text IN ('agent', 'tenant_admin', 'global_admin')
  `, [tenantId]);

  const currentAgents = parseInt(agentCount.rows[0].count);
  const staffingGap = recommendedAgents - currentAgents;

  return {
    forecast,
    summary: {
      average_daily_volume: Math.round(recentAvg),
      trend_direction: trend > 0.05 ? 'increasing' : trend < -0.05 ? 'decreasing' : 'stable',
      trend_percent: Math.round(trend * 100),
      peak_forecast: peakPredicted
    },
    capacity_planning: {
      current_agents: currentAgents,
      recommended_agents: recommendedAgents,
      staffing_gap: staffingGap,
      recommendation: staffingGap > 0 
        ? `Consider hiring ${staffingGap} additional agents` 
        : staffingGap < -2 
          ? `Team may be over-staffed by ${Math.abs(staffingGap)} agents`
          : 'Current staffing is appropriate'
    },
    confidence: 0.75
  };
}

async function autoCorrelateIncidents(tenantId) {
  // Find tickets with similar keywords, categories, or affected systems
  const recentTickets = await pool.query(`
    SELECT id, title, description, category, priority, created_at, 
           affected_service, error_code
    FROM tickets 
    WHERE tenant_id = $1 
    AND status IN ('open', 'in_progress')
    AND created_at >= NOW() - INTERVAL '24 hours'
    ORDER BY created_at DESC
  `, [tenantId]);

  const correlations = [];
  const processed = new Set();

  for (const ticket of recentTickets.rows) {
    if (processed.has(ticket.id)) continue;

    const related = recentTickets.rows.filter(t => {
      if (t.id === ticket.id || processed.has(t.id)) return false;
      
      // Same category and priority = likely related
      if (t.category === ticket.category && t.priority === ticket.priority) return true;
      
      // Same affected service
      if (t.affected_service && t.affected_service === ticket.affected_service) return true;
      
      // Same error code
      if (t.error_code && t.error_code === ticket.error_code) return true;
      
      // Similar title keywords
      const titleWords1 = ticket.title.toLowerCase().split(' ');
      const titleWords2 = t.title.toLowerCase().split(' ');
      const commonWords = titleWords1.filter(w => titleWords2.includes(w) && w.length > 3);
      if (commonWords.length >= 2) return true;
      
      return false;
    });

    if (related.length > 0) {
      const group = [ticket, ...related];
      group.forEach(t => processed.add(t.id));
      
      correlations.push({
        correlation_id: uuidv4(),
        master_incident: ticket.id,
        related_incidents: related.map(r => r.id),
        correlation_reason: detectCorrelationReason(ticket, related),
        ticket_count: group.length,
        earliest: new Date(Math.min(...group.map(t => new Date(t.created_at)))).toISOString(),
        category: ticket.category,
        priority: ticket.priority,
        recommendation: `Consider creating a parent incident to track these ${group.length} related tickets`
      });
    }
  }

  return {
    correlation_groups: correlations,
    total_correlated: correlations.reduce((sum, c) => sum + c.ticket_count, 0),
    uncorrelated_tickets: recentTickets.rows.length - processed.size
  };
}

function detectCorrelationReason(master, related) {
  const reasons = [];
  
  if (related.some(r => r.category === master.category)) {
    reasons.push('same_category');
  }
  if (related.some(r => r.affected_service === master.affected_service)) {
    reasons.push('same_service');
  }
  if (related.some(r => r.error_code === master.error_code)) {
    reasons.push('same_error_code');
  }
  if (reasons.length === 0) {
    reasons.push('similar_keywords');
  }
  
  return reasons;
}

async function correlateSpecificIncidents(tenantId, ticketIds) {
  // Verify all tickets belong to tenant
  const tickets = await pool.query(`
    SELECT id, title, description, category, priority, affected_service
    FROM tickets 
    WHERE tenant_id = $1 AND id = ANY($2)
  `, [tenantId, ticketIds]);

  if (tickets.rows.length !== ticketIds.length) {
    throw new Error('Some tickets not found or access denied');
  }

  return {
    correlation_id: uuidv4(),
    tickets: tickets.rows,
    manually_correlated: true,
    recommendation: 'Create a parent incident to track these related tickets'
  };
}

async function analyzeImpact(tenantId, incidentId, includeCmdb) {
  // Get incident details
  const incident = await pool.query(`
    SELECT * FROM tickets WHERE id = $1 AND tenant_id = $2
  `, [incidentId, tenantId]);

  if (incident.rows.length === 0) {
    throw new Error('Incident not found');
  }

  const ticket = incident.rows[0];

  // Calculate business impact score
  let impactScore = 0;
  let impactFactors = [];

  // Priority impact
  const priorityWeights = { critical: 40, high: 30, medium: 20, low: 10 };
  impactScore += priorityWeights[ticket.priority] || 20;
  impactFactors.push({ factor: 'priority', value: ticket.priority, contribution: priorityWeights[ticket.priority] || 20 });

  // Category impact
  const criticalCategories = ['outage', 'security', 'data_loss'];
  if (criticalCategories.includes(ticket.category)) {
    impactScore += 30;
    impactFactors.push({ factor: 'critical_category', value: ticket.category, contribution: 30 });
  }

  // Duration impact (longer = more impact)
  const durationHours = (Date.now() - new Date(ticket.created_at)) / (1000 * 60 * 60);
  if (durationHours > 24) {
    impactScore += 20;
    impactFactors.push({ factor: 'duration', value: `${Math.round(durationHours)}h`, contribution: 20 });
  } else if (durationHours > 4) {
    impactScore += 10;
    impactFactors.push({ factor: 'duration', value: `${Math.round(durationHours)}h`, contribution: 10 });
  }

  // CMDB impact (if enabled)
  let affectedAssets = [];
  if (includeCmdb && ticket.affected_service) {
    // Assets of the CMDB whose name matches the service named on the ticket
    const cmdbAssets = await pool.query(`
      SELECT id, name, category AS type, criticality
      FROM cmdb_assets
      WHERE tenant_id = $1 AND name ILIKE $2
      LIMIT 50
    `, [tenantId, `%${String(ticket.affected_service).replace(/[%_\\]/g, '')}%`]);

    affectedAssets = cmdbAssets.rows;
    
    // Critical asset multiplier
    const criticalAssets = affectedAssets.filter(a => a.criticality === 'critical');
    if (criticalAssets.length > 0) {
      impactScore = Math.min(100, impactScore * 1.5);
      impactFactors.push({ factor: 'critical_assets', value: criticalAssets.length, contribution: 'multiplier' });
    }
  }

  return {
    incident_id: incidentId,
    impact_score: Math.min(100, Math.round(impactScore)),
    impact_level: impactScore >= 70 ? 'critical' : impactScore >= 50 ? 'high' : impactScore >= 30 ? 'medium' : 'low',
    impact_factors: impactFactors,
    affected_assets: affectedAssets,
    estimated_affected_users: calculateAffectedUsers(ticket, affectedAssets),
    business_cost_estimate: estimateBusinessCost(impactScore, durationHours),
    recommendations: generateImpactRecommendations(impactScore, ticket, affectedAssets)
  };
}

function calculateAffectedUsers(ticket, assets) {
  // Estimate based on asset criticality
  let baseUsers = 10;
  assets.forEach(asset => {
    if (asset.criticality === 'critical') baseUsers *= 10;
    else if (asset.criticality === 'high') baseUsers *= 5;
    else baseUsers *= 2;
  });
  return Math.min(10000, baseUsers);
}

function estimateBusinessCost(impactScore, durationHours) {
  // Simple cost model: $100/hour * impact * duration
  const hourlyRate = 100;
  const cost = hourlyRate * (impactScore / 100) * durationHours;
  return {
    estimated_cost: Math.round(cost),
    currency: 'USD',
    calculation_method: 'impact_duration_model'
  };
}

function generateImpactRecommendations(impactScore, ticket, assets) {
  const recommendations = [];
  
  if (impactScore >= 70) {
    recommendations.push({
      priority: 'immediate',
      action: 'Escalate to senior engineering and notify stakeholders'
    });
    recommendations.push({
      priority: 'immediate',
      action: 'Consider activating incident response team'
    });
  }
  
  if (impactScore >= 50) {
    recommendations.push({
      priority: 'high',
      action: 'Increase monitoring on affected systems'
    });
    recommendations.push({
      priority: 'high',
      action: 'Prepare customer communication'
    });
  }
  
  if (assets.some(a => a.criticality === 'critical')) {
    recommendations.push({
      priority: 'high',
      action: 'Review disaster recovery procedures for affected assets'
    });
  }
  
  return recommendations;
}

async function generateEscalationRecommendation(tenantId, ticketId) {
  const ticket = await pool.query(`
    SELECT t.*, u.name as assignee_name, u.email as assignee_email
    FROM tickets t
    LEFT JOIN users u ON t.assigned_to = u.id
    WHERE t.id = $1 AND t.tenant_id = $2
  `, [ticketId, tenantId]);

  if (ticket.rows.length === 0) {
    throw new Error('Ticket not found');
  }

  const t = ticket.rows[0];
  const durationHours = (Date.now() - new Date(t.created_at)) / (1000 * 60 * 60);
  
  // Get escalation history
  const escalationHistory = await pool.query(`
    SELECT * FROM ticket_escalations
    WHERE ticket_id = $1
    ORDER BY escalated_at DESC
  `, [ticketId]);

  // Determine if escalation is recommended
  let shouldEscalate = false;
  let escalationReasons = [];
  let recommendedLevel = 1;
  let recommendedAssignee = null;

  // Check SLA status
  if (t.sla_due_at && new Date(t.sla_due_at) < new Date()) {
    shouldEscalate = true;
    escalationReasons.push('SLA breached');
    recommendedLevel = 2;
  } else if (t.sla_due_at) {
    const timeToSLA = (new Date(t.sla_due_at) - Date.now()) / (1000 * 60 * 60);
    if (timeToSLA < 2) {
      shouldEscalate = true;
      escalationReasons.push('SLA at risk (< 2 hours remaining)');
    }
  }

  // Check priority vs duration
  const priorityThresholds = { critical: 1, high: 4, medium: 8, low: 24 };
  const threshold = priorityThresholds[t.priority] || 8;
  if (durationHours > threshold) {
    shouldEscalate = true;
    escalationReasons.push(`Duration (${Math.round(durationHours)}h) exceeds threshold for ${t.priority} priority`);
    recommendedLevel = Math.min(3, recommendedLevel + 1);
  }

  // Check customer sentiment
  if (t.sentiment_score && t.sentiment_score < -0.5) {
    shouldEscalate = true;
    escalationReasons.push('Negative customer sentiment detected');
  }

  // Get recommended assignee based on escalation level
  if (shouldEscalate) {
    const managers = await pool.query(`
      SELECT u.id, u.name, u.email
      FROM users u
      JOIN tenant_memberships tm ON u.id = tm.user_id
      WHERE tm.tenant_id = $1 AND tm.role::text IN ('tenant_admin', 'global_admin')
      ORDER BY u.created_at
      LIMIT 1
    `, [tenantId]);

    if (managers.rows.length > 0) {
      recommendedAssignee = managers.rows[0];
    }
  }

  return {
    ticket_id: ticketId,
    current_status: t.status,
    current_assignee: t.assignee_name,
    duration_hours: Math.round(durationHours),
    escalation_recommended: shouldEscalate,
    escalation_level: recommendedLevel,
    escalation_reasons: escalationReasons,
    recommended_assignee: recommendedAssignee,
    previous_escalations: escalationHistory.rows.length,
    confidence: shouldEscalate ? 0.85 : 0.7
  };
}

async function generateAnonymousBenchmark(tenantId, category, timeframe) {
  const hours = parseTimeframe(timeframe || '30d');
  const startTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  const MIN_PEERS = 3;

  // Per-tenant figures of the period: volume, hours to resolve (resolved tickets only) and SLA compliance
  const perTenant = await pool.query(`
    SELECT t.tenant_id,
           COUNT(*)::int AS total,
           AVG(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at)) / 3600) FILTER (WHERE t.status IN ('resolved', 'closed') AND t.resolved_at >= t.created_at)::float AS avg_res,
           100.0 * COUNT(sm.ticket_id) FILTER (WHERE NOT COALESCE(sm.resolution_time_breached, false)) / NULLIF(COUNT(sm.ticket_id), 0) AS sla_rate
    FROM tickets t
    LEFT JOIN sla_metrics sm ON sm.ticket_id = t.id
    WHERE t.created_at >= $1 AND t.status::text <> 'deleted'
    GROUP BY t.tenant_id
    HAVING COUNT(*) >= 10
  `, [startTime]);

  const mine = perTenant.rows.find((r) => r.tenant_id === tenantId);
  if (mine) {
    // Your own figures use the shared core metrics so they equal what the other pages show for this period.
    const own = await getCoreMetrics(pool, tenantId, timeframe);
    mine.total = own.tickets.created;
    mine.avg_res = own.resolution.avgHours;
    mine.sla_rate = own.sla.resolutionCompliance;
  }
  const peers = perTenant.rows.filter((r) => r.tenant_id !== tenantId);
  const round = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);

  if (!mine) {
    return { status: 'insufficient_data', message: 'Your organization needs at least 10 tickets in this period to be compared.', peers: peers.length };
  }
  if (peers.length < MIN_PEERS) {
    return {
      status: 'insufficient_peers',
      message: `A benchmark needs at least ${MIN_PEERS} other organizations with 10 or more tickets in the period, so nobody can be identified. There are ${peers.length} right now.`,
      peers: peers.length,
      your_metrics: { total_tickets: mine.total, avg_resolution_hours: round(mine.avg_res), sla_compliance_rate: round(mine.sla_rate) }
    };
  }

  const avg = (key) => {
    const values = peers.map((r) => r[key]).filter((v) => v !== null && v !== undefined).map(Number);
    return values.length ? ss.mean(values) : null;
  };
  // share of the other organizations you do better than (100 = best)
  const better = (key, lowerIsBetter) => {
    const others = peers.map((r) => r[key]).filter((v) => v !== null && v !== undefined).map(Number);
    if (!others.length || mine[key] === null || mine[key] === undefined) return null;
    const wins = others.filter((v) => (lowerIsBetter ? Number(mine[key]) < v : Number(mine[key]) > v)).length;
    return Math.round((wins / others.length) * 100);
  };
  const peerRes = avg('avg_res');
  const peerSla = avg('sla_rate');
  const peerTotal = avg('total');

  return {
    status: 'ok',
    peers: peers.length,
    your_metrics: { total_tickets: mine.total, avg_resolution_hours: round(mine.avg_res), sla_compliance_rate: round(mine.sla_rate) },
    peer_average: { total_tickets: round(peerTotal), avg_resolution_hours: round(peerRes), sla_compliance_rate: round(peerSla) },
    comparison: {
      tickets_vs_avg: mine.total > peerTotal ? 'above_average' : 'below_average',
      resolution_vs_avg: peerRes === null || mine.avg_res === null ? null : mine.avg_res < peerRes ? 'better' : 'needs_improvement',
      sla_vs_avg: peerSla === null ? null : mine.sla_rate > peerSla ? 'above_average' : 'below_average'
    },
    better_than_percent: { resolution_time: better('avg_res', true), sla_compliance: better('sla_rate', false) },
    privacy_note: 'Comparisons use anonymous averages over other organizations. No individual organization is disclosed.'
  };
}

// An "incident" here is an open ticket of high or critical priority (not every open ticket).
async function getActiveIncidents(tenantId) {
  const result = await pool.query(`
    SELECT 
      COUNT(*) as total,
      COUNT(*) FILTER (WHERE priority = 'critical') as critical
    FROM tickets 
    WHERE tenant_id = $1 AND status IN ('open', 'in_progress', 'waiting') AND priority IN ('critical', 'high')
  `, [tenantId]);

  return {
    count: parseInt(result.rows[0].total),
    critical: parseInt(result.rows[0].critical)
  };
}

async function getCurrentCapacityStatus(tenantId) {
  const [openTickets, activeAgents] = await Promise.all([
    pool.query(`
      SELECT COUNT(*) as count
      FROM tickets 
      WHERE tenant_id = $1 AND status IN ('open', 'in_progress', 'waiting')
    `, [tenantId]),
    pool.query(`
      SELECT COUNT(DISTINCT assigned_to) as count
      FROM tickets 
      WHERE tenant_id = $1 AND status IN ('open', 'in_progress', 'waiting') AND assigned_to IS NOT NULL
    `, [tenantId])
  ]);

  const open = parseInt(openTickets.rows[0].count);
  const agents = parseInt(activeAgents.rows[0].count) || 1;
  const ticketsPerAgent = open / agents;

  return {
    open_tickets: open,
    active_agents: agents,
    tickets_per_agent: Math.round(ticketsPerAgent * 10) / 10,
    // 100% = the point where the status turns "overloaded" (15 open tickets per working agent)
    utilization_percent: Math.round((ticketsPerAgent / 15) * 100),
    status: ticketsPerAgent > 15 ? 'overloaded' : ticketsPerAgent > 10 ? 'busy' : 'healthy'
  };
}

function parseTimeframe(timeframe) {
  const match = timeframe.match(/^(\d+)([hdwm])$/);
  if (!match) return 24; // default 24 hours
  
  const value = parseInt(match[1]);
  const unit = match[2];
  
  switch (unit) {
    case 'h': return value;
    case 'd': return value * 24;
    case 'w': return value * 24 * 7;
    case 'm': return value * 24 * 30;
    default: return 24;
  }
}

async function calculatePerformanceMetrics(tenantId, timeframe) {
  const hours = parseTimeframe(timeframe);
  const startTime = new Date(Date.now() - hours * 60 * 60 * 1000);

  // Ticket counts, resolution time and first response come from the shared core metrics, so they match the Dashboard,
  // Analytics, Reports and SLA pages for the same period.
  const [core, agentStats, currentState, closedOnly] = await Promise.all([
    getCoreMetrics(pool, tenantId, timeframe),

    // Total agents in the tenant (all time, not just the timeframe)
    pool.query(`
      SELECT COUNT(*) as total_agents
      FROM tenant_memberships
      WHERE tenant_id = $1 AND role IN ('agent', 'tenant_admin', 'global_admin')
    `, [tenantId]),

    // Current backlog (all open, in progress and waiting tickets, not just from the timeframe)
    pool.query(`
      SELECT 
        COUNT(*) FILTER (WHERE status IN ('open', 'in_progress', 'waiting')) as current_open,
        COUNT(*) FILTER (WHERE status = 'resolved') as total_resolved,
        COUNT(*) FILTER (WHERE status = 'closed') as total_closed
      FROM tickets 
      WHERE tenant_id = $1
    `, [tenantId]),

    pool.query(`SELECT COUNT(*) FILTER (WHERE status = 'closed')::int AS n FROM tickets WHERE tenant_id = $1 AND created_at >= $2`, [tenantId, startTime]),
  ]);

  const totalTickets = core.tickets.created;
  const resolvedTickets = core.tickets.resolved; // resolved + closed
  const closedTickets = closedOnly.rows[0].n;

  const avgResponseMinutes = (core.firstResponse.avgHours || 0) * 60;
  const medianResponseMinutes = (core.firstResponse.medianHours || 0) * 60;

  const avgResolutionHours = core.resolution.avgHours || 0;
  const medianResolutionHours = core.resolution.medianHours || 0;

  const totalAgents = parseInt(agentStats.rows[0].total_agents) || 0;
  
  const currentOpenTickets = parseInt(currentState.rows[0].current_open) || 0;
  const totalResolvedEver = parseInt(currentState.rows[0].total_resolved) || 0;
  const totalClosedEver = parseInt(currentState.rows[0].total_closed) || 0;

  // Calculate resolution rate (from timeframe data)
  const resolutionRate = core.tickets.resolutionRate ?? 0;

  // Calculate throughput (tickets per hour in timeframe)
  const throughput = totalTickets / hours;

  return {
    timeframe: {
      duration: timeframe,
      label: core.label,
      start: startTime.toISOString(),
      end: new Date().toISOString()
    },
    ticket_metrics: {
      total_created: totalTickets,
      total_resolved: resolvedTickets,
      total_closed: closedTickets,
      resolution_rate: Math.round(resolutionRate * 10) / 10,
      throughput: Math.round(throughput * 10) / 10
    },
    response_time: {
      average_minutes: Math.round(avgResponseMinutes * 10) / 10,
      median_minutes: Math.round(medianResponseMinutes * 10) / 10,
      status: avgResponseMinutes < 30 ? 'excellent' : avgResponseMinutes < 60 ? 'good' : avgResponseMinutes < 120 ? 'fair' : 'poor'
    },
    resolution_time: {
      average_hours: Math.round(avgResolutionHours * 10) / 10,
      median_hours: Math.round(medianResolutionHours * 10) / 10,
      status: avgResolutionHours < 4 ? 'excellent' : avgResolutionHours < 24 ? 'good' : avgResolutionHours < 48 ? 'fair' : 'poor'
    },
    agent_performance: {
      active_agents: totalAgents,
      current_open_tickets: currentOpenTickets,
      avg_tickets_per_agent: totalAgents > 0 ? Math.round((currentOpenTickets / totalAgents) * 10) / 10 : 0,
      workload_status: totalAgents > 0 && (currentOpenTickets / totalAgents) > 15 ? 'overloaded' : totalAgents > 0 && (currentOpenTickets / totalAgents) > 10 ? 'busy' : totalAgents > 0 && (currentOpenTickets / totalAgents) > 5 ? 'healthy' : 'light'
    },
    current_state: {
      open_tickets: currentOpenTickets,
      resolved_total: totalResolvedEver,
      closed_total: totalClosedEver
    },
    last_updated: new Date().toISOString()
  };
}

// ============================================
// WEBSOCKET CONNECTIONS
// ============================================
io.on('connection', (socket) => {
  logger.info('Client connected to IOC');
  
  // The tenant room is joined during the authenticated handshake (installSocketAuth). 'subscribe' is kept for older
  // clients and can no longer select a tenant.
  socket.on('subscribe', () => {});
  
  socket.on('disconnect', () => {
    logger.info('Client disconnected from IOC');
  });
});

// ============================================
// SCHEDULED JOBS
// ============================================

// Run anomaly detection every 15 minutes
cron.schedule('*/15 * * * *', async () => {
  try {
    const tenants = await pool.query('SELECT DISTINCT id FROM tenants WHERE is_active = true');
    
    for (const tenant of tenants.rows) {
      const anomalies = await detectAnomalies(tenant.id, { type: 'all', severity: 'all', timeframe: '1h' });
      
      if (anomalies.length > 0) {
        io.to(tenantRoom(tenant.id)).emit('anomaly-alert', {
          count: anomalies.length,
          anomalies: anomalies
        });
      }
    }
  } catch (error) {
    logger.error('Scheduled anomaly detection failed:', error);
  }
});

// Update health scores every 5 minutes
cron.schedule('*/5 * * * *', async () => {
  try {
    const tenants = await pool.query('SELECT DISTINCT id FROM tenants WHERE is_active = true');
    
    for (const tenant of tenants.rows) {
      const healthScore = await calculateHealthScore(tenant.id, '24h');
      
      // Update cache
      await redisClient.setEx(`health-score:${tenant.id}:24h`, 300, JSON.stringify(healthScore));
      
      // Emit real-time update
      io.to(tenantRoom(tenant.id)).emit('health-score-update', healthScore);
    }
  } catch (error) {
    logger.error('Scheduled health score update failed:', error);
  }
});

// Setup Impact Analysis Routes for Service Map & Dependency Analysis
setupImpactAnalysisRoutes(app);

// Who acknowledged which anomaly (anomaly ids are stable, see anomalyId())
pool.query(`
  CREATE TABLE IF NOT EXISTS ioc_anomaly_acknowledgements (
    tenant_id uuid NOT NULL,
    anomaly_id text NOT NULL,
    acknowledged_by uuid,
    acknowledged_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, anomaly_id)
  )
`).catch((error) => logger.error('Could not create ioc_anomaly_acknowledgements:', error.message));

// Start server
// Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
app.use(createErrorHandler({ service: 'intelligent-ops-center' }));

server.listen(PORT, () => {
  logger.info(`🧠 Intelligent Operations Center running on port ${PORT}`);
  console.log(`🧠 Intelligent Operations Center running on port ${PORT}`);
});

export default app;
