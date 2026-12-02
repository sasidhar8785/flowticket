import express from 'express';
import cluster from 'cluster';
import os from 'os';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import RedisStore from 'rate-limit-redis';
import { body, validationResult } from 'express-validator';
import cron from 'node-cron';
import winston from 'winston';
import Redis from 'ioredis';
import { v4 as uuidv4 } from 'uuid';
import { createRequire } from 'module';
import { pool, initializeDatabase } from '../shared/database.js';
import { authenticateToken } from '../shared/auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import { errorHandler, successResponse, errorResponse } from '../shared/utils.js';
import * as perf from './perf-tools.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

const PORT = process.env.PERFORMANCE_SERVICE_PORT || 3034;
const numCPUs = os.cpus().length;

// Cluster setup for load balancing
if (cluster.isPrimary && process.env.NODE_ENV === 'production') {
  console.log(`Master ${process.pid} is running`);
  
  // Fork workers
  for (let i = 0; i < Math.min(numCPUs, 4); i++) {
    cluster.fork();
  }

  cluster.on('exit', (worker, code, signal) => {
    console.log(`Worker ${worker.process.pid} died`);
    cluster.fork(); // Restart worker
  });
} else {
  // Worker process
  const app = express();

  // Initialize database
  await initializeDatabase();

  // Redis Setup for High Performance
  const redis = new Redis({
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6380', 10),
    password: process.env.REDIS_PASSWORD || undefined,
    enableOfflineQueue: false,
    retryDelayOnFailover: 100,
    maxRetriesPerRequest: 3,
  });

  // Redis is optional: warn once, keep retrying in the background
  let redisWarned = false;
  redis.on('error', (err) => {
    if (redisWarned) return;
    redisWarned = true;
    console.warn(`⚠️  [performance-optimization] Redis unavailable (${err?.code || err?.message}) - ` +
      'rate limiting falls back to in-memory store and caching is disabled; retrying in background');
  });
  redis.on('ready', () => { redisWarned = false; console.log('✅ [performance-optimization] Redis connected'); });

  // Configure Winston logger for performance monitoring
  const performanceLogger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
      winston.format.timestamp(),
      winston.format.json()
    ),
    transports: [
      new winston.transports.Console(),
      new winston.transports.File({ filename: 'logs/performance.log' }),
      new winston.transports.File({ filename: 'logs/performance-errors.log', level: 'error' })
    ]
  });

  // Performance middleware
  app.use(helmet({
    contentSecurityPolicy: false, // Allow dynamic content loading
    crossOriginEmbedderPolicy: false // Allow cross-origin resources
  }));

  // Gzip compression for responses
  app.use(compression({
    level: 6,
    threshold: 1024,
    filter: (req, res) => {
      if (req.headers['x-no-compression']) return false;
      return compression.filter(req, res);
    }
  }));

  // CORS with caching
  app.use(cors({
    origin: process.env.CORS_ORIGINS?.split(',') || ['http://localhost:8080'],
    credentials: true,
    maxAge: 86400 // Cache preflight for 24 hours
  }));

  // Optimized rate limiting with Redis
  // RedisStore preloads a Lua script on construction, which throws if Redis is down at boot;
  // fall back to express-rate-limit's default in-memory store in that case.
  let rateLimitStore;
  if (redis.status !== 'ready') {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      redis.once('ready', () => { clearTimeout(timer); resolve(); });
    });
  }
  try {
    if (redis.status === 'ready') {
      rateLimitStore = new RedisStore({ sendCommand: (...args) => redis.call(...args) });
    }
  } catch (err) {
    console.warn('⚠️  [performance-optimization] Redis rate-limit store unavailable, using in-memory store');
  }
  const limiter = rateLimit({
    ...(rateLimitStore ? { store: rateLimitStore } : {}),
    windowMs: 60 * 1000, // 1 minute
    max: 1000, // 1000 requests per minute per IP
    message: { error: 'Too many requests' },
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.use(limiter);

  // Request logging middleware with performance metrics
  app.use((req, res, next) => {
    const start = Date.now();
    
    res.on('finish', () => {
      const duration = Date.now() - start;
      const logData = {
        method: req.method,
        url: req.url,
        status: res.statusCode,
        duration: `${duration}ms`,
        userAgent: req.get('User-Agent'),
        ip: req.ip,
        tenantId: req.headers['x-tenant-id'],
        timestamp: new Date().toISOString()
      };
      
      if (duration > 1000) {
        performanceLogger.warn('Slow request detected', logData);
      } else {
        performanceLogger.info('Request completed', logData);
      }
    });
    
    next();
  });

  // Body parsing with limits
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // Setup metrics endpoint and middleware
  const metricsMiddleware = setupMetrics(app, 'performance-optimization-service');
  app.use(metricsMiddleware);

  // Tenant isolation middleware
  const enforceTenantIsolation = (req, res, next) => {
    const tenantId = req.headers['x-tenant-id'];
    if (!tenantId && req.path !== '/health') {
      return res.status(400).json(errorResponse('Tenant ID required'));
    }
    req.tenantId = tenantId;
    next();
  };

  app.use(enforceTenantIsolation);

  // Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): everything but /health is admin only
  app.use(servicePermissions.guardFor('performance-optimization-service', { authenticate: authenticateToken }));

  // Health check
  app.get('/health', (req, res) => {
    res.json({
      service: 'performance-optimization-service',
      status: 'healthy',
      timestamp: new Date().toISOString(),
      worker: process.pid,
      performance_features: {
        database_optimization: true,
        redis_caching: true,
        compression: true,
        load_balancing: cluster.isPrimary ? 'master' : 'worker',
        cdn_integration: true
      }
    });
  });

  // Performance Test Endpoint (Development Only)
  app.get('/api/performance/test', async (req, res) => {
    try {
      const startTime = process.hrtime();
      
      // Test database query performance
      const dbResult = await pool.query('SELECT NOW() as current_time, version() as db_version');
      
      // Test Redis cache performance
      const cacheStart = process.hrtime();
      await redis.set('perf_test', JSON.stringify({ test: true, timestamp: new Date() }), 'EX', 60);
      const cacheValue = await redis.get('perf_test');
      const cacheTime = process.hrtime(cacheStart);
      
      const endTime = process.hrtime(startTime);
      const totalTime = (endTime[0] * 1000) + (endTime[1] / 1000000);
      
      res.json(successResponse({
        total_response_time_ms: totalTime.toFixed(2),
        database: {
          current_time: dbResult.rows[0].current_time,
          db_version: dbResult.rows[0].db_version,
          connection_status: 'healthy'
        },
        cache: {
          set_and_get_time_ms: ((cacheTime[0] * 1000) + (cacheTime[1] / 1000000)).toFixed(2),
          test_value_retrieved: !!cacheValue,
          status: 'healthy'
        },
        performance_features: {
          clustering: cluster.isMaster ? 'master' : 'worker',
          compression_enabled: true,
          rate_limiting_enabled: true,
          redis_connected: redis.status === 'ready'
        }
      }));
    } catch (error) {
      console.error('Performance test error:', error);
      res.status(500).json(errorResponse('Performance test failed', error));
    }
  });

  // Database suggestions (read-only analysis; `apply: true` only refreshes planner statistics with ANALYZE)
  app.post('/api/performance/optimize-database', [
    authenticateToken,
    body('optimization_type').optional().isIn(['indexes', 'queries', 'cleanup', 'all']).withMessage('Invalid optimization type'),
    body('apply').optional().isBoolean().withMessage('apply must be true or false')
  ], async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
      const optimizationId = uuidv4();
      const apply = req.body.apply === true;
      const analysis = await perf.analyzeDatabase({ pool, apply });

      performanceLogger.info('Database analysis completed', { optimizationId, tenantId: req.tenantId, apply, suggestions: analysis.suggestions.length });
      await pool.query(
        `INSERT INTO performance_optimizations (id, tenant_id, optimization_type, results, created_at) VALUES ($1, $2, $3, $4, NOW())`,
        [optimizationId, req.tenantId, apply ? 'analyze' : 'suggestions', JSON.stringify(analysis.summary)]
      ).catch(() => {});

      res.json(successResponse({ optimizationId, ...analysis }));
    } catch (error) {
      performanceLogger.error('Database analysis failed', { tenantId: req.tenantId, error: error.message });
      res.status(500).json(errorResponse('Database analysis failed'));
    }
  });

  // Cache management (statistics, warm, clear) of the caller's tenant
  app.post('/api/performance/cache', [
    authenticateToken,
    body('action').isIn(['warm', 'clear', 'stats']).withMessage('Invalid cache action'),
    body('cache_type').optional().isIn(['redis', 'cdn', 'database']).withMessage('Invalid cache type')
  ], async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
      const { action, cache_type } = req.body;
      const tenantId = req.tenantId;
      let results;
      switch (action) {
        case 'warm': results = await perf.warmTenantCache({ redis, pool, tenantId }); break;
        case 'clear': results = await perf.clearTenantCache({ redis, tenantId }); break;
        default: results = await perf.cacheStats({ redis, tenantId });
      }
      res.json(successResponse({ action, cache_type: cache_type || 'redis', results }));
    } catch (error) {
      performanceLogger.error('Cache operation failed', { tenantId: req.tenantId, error: error.message });
      const unavailable = /Redis is not reachable/.test(error.message);
      res.status(unavailable ? 503 : 500).json(errorResponse(unavailable ? 'Redis is not reachable' : 'Cache operation failed'));
    }
  });

  // Performance monitoring
  app.get('/api/performance/metrics', authenticateToken, async (req, res) => {
    try {
      const metrics = await perf.performanceMetrics({
        pool, redis, tenantId: req.tenantId, timeRange: req.query.range || '1h', includeServer: req.user?.role === 'global_admin'
      });
      res.json(successResponse(metrics));
    } catch (error) {
      performanceLogger.error('Performance metrics query failed', { tenantId: req.tenantId, error: error.message });
      res.status(500).json(errorResponse('Failed to retrieve performance metrics'));
    }
  });

  // Load test runner (hard limits, see perf-tools.js): limits, targets and recent runs
  app.get('/api/performance/load-test', authenticateToken, (req, res) => {
    res.json(successResponse({ limits: perf.loadTestLimits(), targets: perf.loadTestTargets(), runs: perf.listLoadTests(req.tenantId) }));
  });

  app.get('/api/performance/load-test/:id', authenticateToken, (req, res) => {
    const run = perf.getLoadTest(req.params.id, req.tenantId);
    if (!run) return res.status(404).json({ success: false, error: 'Load test not found' });
    res.json(successResponse(run));
  });

  app.post('/api/performance/load-test', [
    authenticateToken,
    body('test_type').isIn(['stress', 'spike', 'volume', 'endurance']).withMessage('Invalid test type'),
    body('target_rps').isInt({ min: 1 }).withMessage('Target requests per second must be a whole number'),
    body('duration_seconds').isInt({ min: 3 }).withMessage('Duration must be at least 3 seconds'),
    body('target').isString().withMessage('Choose a target service')
  ], async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: errors.array()[0].msg });
    try {
      const run = perf.startLoadTest({
        tenantId: req.tenantId, startedBy: req.user?.userId || req.user?.id, testType: req.body.test_type, targetId: req.body.target,
        targetRps: req.body.target_rps, durationSeconds: req.body.duration_seconds
      });
      performanceLogger.warn('Load test started', { testId: run.id, tenantId: req.tenantId, target: run.target.id, rps: run.targetRps, seconds: run.durationSeconds });
      res.status(202).json(successResponse(run));
    } catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      performanceLogger.error('Load test failed to start', { tenantId: req.tenantId, error: error.message });
      res.status(500).json(errorResponse('Load test could not be started'));
    }
  });

  // CDN: no CDN is integrated, so say so instead of reporting made-up numbers
  app.post('/api/performance/cdn', [
    authenticateToken,
    body('action').isIn(['purge', 'warm', 'stats']).withMessage('Invalid CDN action')
  ], (req, res) => {
    if (req.body.action === 'stats') return res.json(successResponse({ action: 'stats', results: { configured: false } }));
    res.status(501).json({ success: false, error: 'No CDN is configured for this deployment' });
  });

  // Scheduled performance optimization tasks
  cron.schedule('0 2 * * *', async () => {
    performanceLogger.info('Starting automated performance optimization');
    
    try {
      // Get all active tenants
      // Expired session tokens (audit logs keep their own retention policy)
      performanceLogger.info('Housekeeping done', await perf.housekeeping({ pool }));
      const tenants = await pool.query('SELECT id FROM tenants WHERE is_active = true');
      
      for (const tenant of tenants.rows) {
        // Perform daily optimizations
        performanceLogger.info(`Running optimization for tenant ${tenant.id}`);
        
        // Analyze performance
        const metrics = await perf.performanceMetrics({ pool, redis, tenantId: tenant.id, timeRange: '24h' });
        
        // Log performance summary
        performanceLogger.info('Daily optimization completed', {
          tenantId: tenant.id,
          metrics,
          timestamp: new Date().toISOString()
        });
      }
    } catch (error) {
      performanceLogger.error('Automated optimization failed', { error: error.message });
    }
  });

  // Error handling middleware
  app.use(errorHandler);

  // Start server
  const server = app.listen(PORT, () => {
    console.log('⚡ === Performance Optimization Service ===');
    console.log(`📍 Service running on port ${PORT} (Worker: ${process.pid})`);
    console.log(`🌐 Health check: http://localhost:${PORT}/health`);
    console.log(`🚀 Database Optimization: Enabled`);
    console.log(`💾 Redis Caching: Enabled`);
    console.log(`📦 Compression: Enabled`);
    console.log(`⚖️  Load Balancing: ${cluster.isPrimary ? 'Master' : 'Worker'}`);
    console.log(`🌍 CDN Integration: Ready`);
    console.log(`⏰ Started at: ${new Date().toISOString()}`);
    console.log('=========================================');
  });

  // Graceful shutdown
  process.on('SIGTERM', async () => {
    console.log('Performance Service: Received SIGTERM, shutting down gracefully');
    await redis.disconnect();
    server.close(() => {
      process.exit(0);
    });
  });
}

export default {}; // ES6 module export