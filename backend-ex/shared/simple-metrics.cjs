/**
 * Simple Prometheus Metrics for Microservices
 * Lightweight metrics collection that can be added to any service
 * 
 * Also initializes OpenTelemetry tracing if OTEL_ENABLED=true
 */

// Initialize OpenTelemetry tracing (must be done before any other imports)
if (process.env.OTEL_ENABLED === 'true') {
  require('./otel-init.cjs');
}

const promClient = require('prom-client');

// Create a new registry for this service
const register = new promClient.Registry();

// Enable default metrics
promClient.collectDefaultMetrics({ register });

// HTTP request counter
const httpRequestsTotal = new promClient.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register]
});

// HTTP request duration histogram
const httpRequestDuration = new promClient.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10],
  registers: [register]
});

// HTTP error counter (4xx / 5xx). Dashboards and the security rules use it; it is the same family the ticket-service and
// the gateway always had, now emitted by every service.
const httpErrorsTotal = new promClient.Counter({
  name: 'http_errors_total',
  help: 'Total number of HTTP error responses (status >= 400)',
  labelNames: ['method', 'route', 'status_code', 'error_type'],
  registers: [register]
});

// Active connections gauge
const activeConnections = new promClient.Gauge({
  name: 'http_active_connections',
  help: 'Number of active HTTP connections',
  registers: [register]
});

const ID_SEGMENT = /^(?:[0-9]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;

/**
 * Value of the `route` label. A matched Express route is used as declared ("/tickets/:id"); a request that matched no
 * route (404, scanners, proxied paths) falls back to the path with ids collapsed to ":id" and at most 4 segments, so a
 * client can never create unbounded label values by requesting random URLs.
 */
function routeLabel(req) {
  const declared = req.route && req.route.path;
  if (typeof declared === 'string') return declared.slice(0, 120);
  const path = String(req.baseUrl || '') + String(req.path || '');
  if (!path) return 'unknown';
  const segments = path.split('/').filter(Boolean).slice(0, 4).map((s) => (ID_SEGMENT.test(s) ? ':id' : s.slice(0, 40)));
  return '/' + segments.join('/');
}

/**
 * Express middleware for collecting metrics
 */
function metricsMiddleware(req, res, next) {
  const start = Date.now();
  activeConnections.inc();
  
  res.on('finish', () => {
    const duration = (Date.now() - start) / 1000;
    const route = routeLabel(req);
    
    httpRequestsTotal.labels(req.method, route, res.statusCode).inc();
    httpRequestDuration.labels(req.method, route, res.statusCode).observe(duration);
    if (res.statusCode >= 400) {
      httpErrorsTotal.labels(req.method, route, res.statusCode, res.statusCode >= 500 ? 'server_error' : 'client_error').inc();
    }
    activeConnections.dec();
  });
  
  next();
}

/** Labels every sample of this process with `service` and `environment` (servers without Express call this directly). */
function setServiceName(serviceName) {
  register.setDefaultLabels({
    service: serviceName,
    environment: process.env.NODE_ENV || 'development'
  });
}

/**
 * Setup /metrics endpoint on an Express app
 * @param {Express.Application} app - Express app instance
 * @param {string} serviceName - Name of the service for labeling
 */
function setupMetrics(app, serviceName = 'unknown') {
  setServiceName(serviceName);
  
  // Add metrics endpoint
  app.get('/metrics', async (req, res) => {
    try {
      res.set('Content-Type', register.contentType);
      res.end(await register.metrics());
    } catch (error) {
      res.status(500).end(error.message);
    }
  });
  
  return metricsMiddleware;
}

module.exports = {
  setupMetrics,
  setServiceName,
  routeLabel,
  metricsMiddleware,
  register,
  httpRequestsTotal,
  httpRequestDuration,
  httpErrorsTotal,
  activeConnections,
  metrics: {
    httpRequestsTotal,
    httpRequestDuration,
    httpErrorsTotal,
    activeConnections
  }
};
