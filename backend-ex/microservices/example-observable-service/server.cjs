/**
 * Example Microservice with Full Observability
 * Demonstrates usage of all observability features:
 * - Structured Logging (Winston)
 * - Metrics Collection (Prometheus)
 * - Distributed Tracing (OpenTelemetry)
 * - Error Tracking (Sentry)
 * - Enhanced Health Checks
 */

const express = require('express');
const cors = require('cors');

// Import observability utilities
const logger = require('../../shared/logger');
const { metricsMiddleware, setupMetricsEndpoint, recordDbQuery, businessMetrics } = require('../../shared/metrics');
const { setupTracing, tracingMiddleware, withSpan, traceDbQuery } = require('../../shared/tracing');
const { setupErrorTracking, setupErrorHandler, captureException } = require('../../shared/error-tracking');
const { requestLogger, errorLogger } = require('../../shared/request-logger');
const { createHealthCheckHandler, createReadinessHandler, createLivenessHandler } = require('../../shared/health-check');

// Database connection (example)
const { Pool } = require('pg');
const { authenticateToken } = require('../shared/authMiddleware.cjs');
const { guardFor } = require('../../shared/service-permissions.cjs');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://flowticket:flowticket123@localhost:5434/flowticket'
});

// Service configuration
const SERVICE_NAME = 'example-observable-service';
const PORT = process.env.PORT || 3099;

// Initialize Express app
const app = express();

// ==================== PHASE 3: Initialize Tracing FIRST ====================
// Must be initialized before any other middleware
setupTracing(SERVICE_NAME, {
  jaegerHost: process.env.JAEGER_HOST || 'localhost',
  jaegerPort: process.env.JAEGER_PORT || 14268,
  enableConsoleExport: false
});

// ==================== PHASE 3: Initialize Error Tracking ====================
// Must be initialized before routes
setupErrorTracking(app, {
  dsn: process.env.SENTRY_DSN,
  environment: process.env.NODE_ENV || 'development',
  serviceName: SERVICE_NAME,
  tracesSampleRate: 0.1,
  enabled: process.env.SENTRY_ENABLED === 'true'
});

// ==================== Middleware Stack ====================
app.use(cors());
app.use(express.json());

// PHASE 1: Request logging
app.use(requestLogger);

// PHASE 2: Metrics collection
app.use(metricsMiddleware);

// PHASE 3: Tracing context
app.use(tracingMiddleware);

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md). The tenant of the ticket routes below
// comes from the verified token, never from a header.
app.use(guardFor('example-observable-service', { authenticate: authenticateToken }));

// ==================== Health Endpoints ====================
// PHASE 1: Enhanced health checks
app.get('/health', createHealthCheckHandler({
  pool,
  customChecks: {
    exampleCheck: async () => {
      return { status: 'healthy', message: 'Custom check passed' };
    }
  }
}));

app.get('/ready', createReadinessHandler({ pool }));
app.get('/live', createLivenessHandler());

// PHASE 2: Metrics endpoint
setupMetricsEndpoint(app);

// ==================== Example Routes ====================

// Simple GET endpoint
app.get('/api/example', async (req, res) => {
  try {
    // PHASE 1: Structured logging
    logger.info('Example endpoint called', {
      tenantId: req.user.tenantId,
      userId: req.user?.userId
    });

    res.json({
      success: true,
      message: 'Hello from observable service!',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Error in example endpoint', { error: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

// Database query example with tracing
app.get('/api/tickets', async (req, res) => {
  const tenantId = req.user.tenantId;
  
  try {
    // PHASE 1: Log the request
    logger.info('Fetching tickets', { tenantId });

    // PHASE 3: Trace the database query
    const tickets = await traceDbQuery('fetch_tickets', async (span) => {
      const queryStart = Date.now();
      
      const result = await pool.query(
        'SELECT id, title, status, priority FROM tickets WHERE tenant_id = $1 LIMIT 10',
        [tenantId]
      );
      
      const queryDuration = Date.now() - queryStart;
      
      // PHASE 2: Record database metrics
      recordDbQuery('SELECT', 'tickets', queryDuration, tenantId);
      
      // Add custom span attributes
      if (span) {
        span.setAttribute('query.rows_returned', result.rows.length);
        span.setAttribute('query.tenant_id', tenantId);
      }
      
      return result.rows;
    }, {
      'db.table': 'tickets',
      'db.tenant_id': tenantId
    });

    // PHASE 2: Record business metric
    businessMetrics.recordTicketOperation('fetch', 'all', 'all', tenantId);

    logger.info('Tickets fetched successfully', { 
      count: tickets.length,
      tenantId 
    });

    res.json({
      success: true,
      data: tickets,
      count: tickets.length
    });
  } catch (error) {
    // PHASE 1: Log the error
    logger.error('Error fetching tickets', { 
      error: error.message,
      tenantId 
    });

    // PHASE 3: Capture exception in Sentry
    captureException(error, {
      tags: { operation: 'fetch_tickets', tenant_id: tenantId },
      extra: { query_params: req.query }
    });

    res.status(500).json({ 
      success: false, 
      error: 'Failed to fetch tickets' 
    });
  }
});

// Create ticket example with full observability
app.post('/api/tickets', async (req, res) => {
  const tenantId = req.user.tenantId;
  const { title, description, priority, category } = req.body;
  
  try {
    // PHASE 3: Create a business operation span
    const ticket = await withSpan('business.create_ticket', {
      'business.operation': 'create_ticket',
      'business.tenant_id': tenantId,
      'business.priority': priority
    }, async (span) => {
      // PHASE 1: Log ticket creation
      logger.info('Creating ticket', { 
        title, 
        priority, 
        category,
        tenantId 
      });

      // Database insert
      const queryStart = Date.now();
      const result = await pool.query(
        `INSERT INTO tickets (title, description, priority, category, tenant_id, status, created_at) 
         VALUES ($1, $2, $3, $4, $5, 'open', NOW()) RETURNING *`,
        [title, description, priority, category, tenantId]
      );
      const queryDuration = Date.now() - queryStart;

      // PHASE 2: Record metrics
      recordDbQuery('INSERT', 'tickets', queryDuration, tenantId);
      businessMetrics.recordTicketOperation('create', priority, category, tenantId);

      const newTicket = result.rows[0];

      // Add span attributes
      if (span) {
        span.setAttribute('ticket.id', newTicket.id);
        span.setAttribute('ticket.priority', priority);
      }

      logger.info('Ticket created successfully', { 
        ticketId: newTicket.id,
        tenantId 
      });

      return newTicket;
    });

    res.status(201).json({
      success: true,
      data: ticket
    });
  } catch (error) {
    logger.error('Error creating ticket', { 
      error: error.message,
      tenantId 
    });

    captureException(error, {
      tags: { operation: 'create_ticket', tenant_id: tenantId },
      extra: { request_body: req.body }
    });

    res.status(500).json({ 
      success: false, 
      error: 'Failed to create ticket' 
    });
  }
});

// Simulate error for testing error tracking
app.get('/api/test-error', (req, res) => {
  logger.warn('Test error endpoint called');
  
  try {
    throw new Error('This is a test error for Sentry');
  } catch (error) {
    captureException(error, {
      tags: { test: true },
      extra: { endpoint: '/api/test-error' }
    });
    
    res.status(500).json({ 
      success: false, 
      error: 'Test error captured' 
    });
  }
});

// Simulate slow request for testing performance monitoring
app.get('/api/slow', async (req, res) => {
  const delay = parseInt(req.query.delay) || 3000;
  
  logger.info('Slow endpoint called', { delay });
  
  await withSpan('business.slow_operation', {
    'operation.delay': delay
  }, async () => {
    await new Promise(resolve => setTimeout(resolve, delay));
  });
  
  res.json({ 
    success: true, 
    message: `Delayed for ${delay}ms` 
  });
});

// ==================== Error Handling ====================
// PHASE 1: Error logging middleware
app.use(errorLogger);

// PHASE 3: Sentry error handler (must be before other error handlers)
setupErrorHandler(app);

// Final error handler
app.use((err, req, res, next) => {
  logger.error('Unhandled error', {
    error: err.message,
    stack: err.stack,
    url: req.url,
    method: req.method
  });

  res.status(err.status || 500).json({
    success: false,
    error: err.message || 'Internal server error'
  });
});

// ==================== Server Startup ====================
app.listen(PORT, () => {
  logger.info(`✅ ${SERVICE_NAME} started`, {
    port: PORT,
    environment: process.env.NODE_ENV || 'development',
    features: {
      logging: true,
      metrics: true,
      tracing: true,
      errorTracking: process.env.SENTRY_ENABLED === 'true'
    }
  });

  console.log(`
╔═══════════════════════════════════════════════════════════════╗
║  🚀 ${SERVICE_NAME.toUpperCase()}                                   
║  📊 Full Observability Enabled                                ║
║                                                               ║
║  📍 Service: http://localhost:${PORT}                             ║
║  ❤️  Health:  http://localhost:${PORT}/health                     ║
║  📈 Metrics: http://localhost:${PORT}/metrics                     ║
║                                                               ║
║  🔍 Monitoring Stack:                                          ║
║  - Prometheus: http://localhost:9090                          ║
║  - Grafana:    http://localhost:3000                          ║
║  - Jaeger:     http://localhost:16686                         ║
║  - Loki:       http://localhost:3100                          ║
╚═══════════════════════════════════════════════════════════════╝
  `);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down gracefully');
  
  // Close database connections
  await pool.end();
  
  logger.info('Service shutdown complete');
  process.exit(0);
});

module.exports = app;
