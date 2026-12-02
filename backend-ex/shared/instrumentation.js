// OpenTelemetry Instrumentation for Node.js Microservices
// Add this to each microservice's main entry point

const { NodeSDK } = require('@opentelemetry/sdk-node');
const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-http');
const { PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics');
const { resourceFromAttributes } = require('@opentelemetry/resources');
const { PrometheusExporter } = require('@opentelemetry/exporter-prometheus');

// Service name should be set via environment variable
const SERVICE_NAME = process.env.SERVICE_NAME || 'unknown-service';
const SERVICE_VERSION = process.env.SERVICE_VERSION || '1.0.0';
const DEPLOYMENT_ENVIRONMENT = process.env.DEPLOYMENT_ENVIRONMENT || 'development';

// OpenTelemetry Collector endpoint (change in production)
const OTEL_COLLECTOR_URL = process.env.OTEL_COLLECTOR_URL || 
  'http://otel-collector.flowticket-monitoring.svc.cluster.local:4318';

// Configure OpenTelemetry SDK
const sdk = new NodeSDK({
  // Resource describes the service
  // (OpenTelemetry JS 2.x: resourceFromAttributes replaces the Resource class; attribute names are plain strings)
  resource: resourceFromAttributes({
    'service.name': SERVICE_NAME,
    'service.version': SERVICE_VERSION,
    'deployment.environment.name': DEPLOYMENT_ENVIRONMENT,
    'service.namespace': 'flowticket',
  }),
  
  // Trace exporter - sends traces to OpenTelemetry Collector
  traceExporter: new OTLPTraceExporter({
    url: `${OTEL_COLLECTOR_URL}/v1/traces`,
  }),
  
  // Metric readers: push to the collector, and expose a Prometheus scrape endpoint.
  // (OpenTelemetry JS 2.x: several readers go in metricReaders; PrometheusExporter starts its own HTTP server)
  metricReaders: [
    new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({
        url: `${OTEL_COLLECTOR_URL}/v1/metrics`,
      }),
      exportIntervalMillis: 15000, // Export every 15 seconds
    }),
    new PrometheusExporter({ port: 9464 }), // Prometheus metrics port
  ],
  
  // Auto-instrumentations for common libraries
  instrumentations: [
    getNodeAutoInstrumentations({
      // Customize instrumentation options
      '@opentelemetry/instrumentation-http': {
        // Ignore health check endpoints (ignoreIncomingPaths was removed in favour of a hook)
        ignoreIncomingRequestHook: (req) => ['/health', '/healthz', '/-/ready', '/-/healthy'].some((path) => (req.url || '').startsWith(path)),
      },
      '@opentelemetry/instrumentation-express': {
        enabled: true,
      },
      '@opentelemetry/instrumentation-pg': {
        enabled: true,
        enhancedDatabaseReporting: true,
      },
      '@opentelemetry/instrumentation-redis': {
        enabled: true,
      },
    }),
  ],
});

// Start the SDK (synchronous in 0.2xx: it no longer returns a promise)
try {
  sdk.start();
  console.log(`[OpenTelemetry] SDK started for service: ${SERVICE_NAME}`);
} catch (error) {
  console.error('[OpenTelemetry] Error starting SDK:', error);
}

// Graceful shutdown
process.on('SIGTERM', () => {
  sdk.shutdown()
    .then(() => console.log('[OpenTelemetry] SDK shut down successfully'))
    .catch((error) => console.error('[OpenTelemetry] Error shutting down SDK:', error))
    .finally(() => process.exit(0));
});

console.log('[Prometheus] Metrics available at http://localhost:9464/metrics');

module.exports = { sdk };
