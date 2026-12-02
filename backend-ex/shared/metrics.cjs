/**
 * Prometheus metrics for the ticket-service and the API gateway.
 *
 * This used to be a second, separate metrics stack (its own HTTP histogram in milliseconds, a tenant id on every
 * HTTP sample and business families nothing ever fed). It is now a thin layer over the ONE stack every service uses:
 *   - shared/simple-metrics.cjs   HTTP request / error / duration metrics, default process metrics, the registry
 *   - shared/business-metrics.cjs auth, ticket, SLA, workflow, database-pool and cache families
 * so all services expose the same families with the same labels and the alert rules / dashboards work for every service.
 *
 * Kept for the existing callers and dashboards: the legacy `http_request_duration_ms` histogram and the
 * `flowticket_`-prefixed process / Node.js metrics are still emitted next to the standard `http_request_duration_seconds`
 * and `process_*` / `nodejs_*` ones. The tenant id is no longer a label (unbounded values taken from a request header).
 */

const promClient = require('prom-client');
const simple = require('./simple-metrics.cjs');
const business = require('./business-metrics.cjs');

const { register } = simple;

// Legacy names (ticket-service and gateway only)
promClient.collectDefaultMetrics({ register, prefix: 'flowticket_', timeout: 10000 });

const httpRequestDurationMs = new promClient.Histogram({
  name: 'http_request_duration_ms',
  help: 'Duration of HTTP requests in milliseconds (legacy; prefer http_request_duration_seconds)',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [10, 50, 100, 200, 500, 1000, 2000, 5000, 10000],
  registers: [register]
});

/** Express middleware: the shared HTTP metrics plus the legacy millisecond histogram. */
function metricsMiddleware(req, res, next) {
  const start = Date.now();
  res.on('finish', () => {
    httpRequestDurationMs.labels(req.method, simple.routeLabel(req), res.statusCode).observe(Date.now() - start);
  });
  return simple.metricsMiddleware(req, res, next);
}

/** Setup /metrics on an Express app (the gateway and the ticket-service define their own protected route instead). */
function setupMetricsEndpoint(app) {
  app.get('/metrics', async (req, res) => {
    try {
      res.set('Content-Type', register.contentType);
      res.end(await register.metrics());
    } catch (error) {
      res.status(500).end(error.message);
    }
  });
}

/** Records one database query (operation = the SQL statement or its first word). Kept for the old callers. */
function recordDbQuery(operation, table, duration, tenantId, error = null) {
  business.recordDbQuery(operation, duration, error);
}

/** Pool gauges are read on every scrape now; this exists only for old callers and is a no-op. */
function updateDbPoolMetrics() {}

/** Refreshes the ticket gauges once (they are normally refreshed by business.startTicketGauges). */
async function updateBusinessMetrics(pool) {
  if (!pool) return;
  try {
    await business.refreshTicketGauges(pool);
  } catch (error) {
    console.error('Failed to update business metrics:', error.message); // metrics never break the service
  }
}

module.exports = {
  metricsMiddleware,
  setupMetricsEndpoint,
  setServiceName: simple.setServiceName,
  recordDbQuery,
  updateDbPoolMetrics,
  updateBusinessMetrics,
  businessMetrics: business.businessMetrics,
  register,
  metrics: {
    ...simple.metrics,
    httpRequestDurationMs,
    ...business.metrics
  }
};
