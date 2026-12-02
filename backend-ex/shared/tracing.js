/**
 * Distributed Tracing Service using OpenTelemetry
 * Enables request tracing across microservices
 */

const { NodeTracerProvider } = require('@opentelemetry/sdk-trace-node');
const { resourceFromAttributes, defaultResource } = require('@opentelemetry/resources');
const { JaegerExporter } = require('@opentelemetry/exporter-jaeger');
const { BatchSpanProcessor } = require('@opentelemetry/sdk-trace-base');
const { registerInstrumentations } = require('@opentelemetry/instrumentation');
const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');
const { PgInstrumentation } = require('@opentelemetry/instrumentation-pg');
const { RedisInstrumentation } = require('@opentelemetry/instrumentation-redis-4');
const api = require('@opentelemetry/api');

let tracer;
let isInitialized = false;

/**
 * Initialize OpenTelemetry tracing
 * @param {string} serviceName - Name of the microservice
 * @param {Object} options - Configuration options
 */
function setupTracing(serviceName, options = {}) {
  if (isInitialized) {
    console.warn('Tracing already initialized');
    return tracer;
  }

  const {
    jaegerHost = process.env.JAEGER_HOST || 'localhost',
    jaegerPort = process.env.JAEGER_PORT || 14268,
    environment = process.env.NODE_ENV || 'development',
    enableConsoleExport = false
  } = options;

  // Create resource with service information
  // (OpenTelemetry JS 2.x: resourceFromAttributes / defaultResource replace the Resource class; names are plain strings)
  const resource = defaultResource().merge(
    resourceFromAttributes({
      'service.name': serviceName,
      'service.version': process.env.npm_package_version || '1.0.0',
      'deployment.environment.name': environment
    })
  );

  // Configure Jaeger exporter
  const jaegerExporter = new JaegerExporter({
    endpoint: `http://${jaegerHost}:${jaegerPort}/api/traces`,
    // Optional: Add authentication
    // headers: {
    //   'Authorization': `Bearer ${process.env.JAEGER_API_KEY}`
    // }
  });

  // Span processors are passed to the provider (addSpanProcessor was removed in 2.x)
  const spanProcessors = [new BatchSpanProcessor(jaegerExporter)];

  // If console export is enabled (useful for debugging)
  if (enableConsoleExport) {
    const { ConsoleSpanExporter, SimpleSpanProcessor } = require('@opentelemetry/sdk-trace-base');
    spanProcessors.push(new SimpleSpanProcessor(new ConsoleSpanExporter()));
  }

  // Create tracer provider
  const provider = new NodeTracerProvider({ resource, spanProcessors });

  // Register the provider
  provider.register();

  // Register instrumentations for automatic tracing
  registerInstrumentations({
    instrumentations: [
      // HTTP instrumentation
      new HttpInstrumentation({
        requestHook: (span, request) => {
          span.setAttribute('http.request.headers.user_agent', request.headers?.['user-agent'] || 'unknown');
          span.setAttribute('http.request.headers.tenant_id', request.headers?.['x-tenant-id'] || 'unknown');
        }
      }),
      // Express instrumentation
      new ExpressInstrumentation({
        requestHook: (span, request) => {
          span.setAttribute('tenant.id', request.headers?.['x-tenant-id'] || 'unknown');
          span.setAttribute('user.id', request.user?.userId || 'unknown');
        }
      }),
      // PostgreSQL instrumentation
      new PgInstrumentation({
        enhancedDatabaseReporting: true
      }),
      // Redis instrumentation
      new RedisInstrumentation()
    ]
  });

  // Get tracer
  tracer = api.trace.getTracer(serviceName, process.env.npm_package_version || '1.0.0');
  isInitialized = true;

  console.log(`✅ Tracing initialized for ${serviceName} (Jaeger: ${jaegerHost}:${jaegerPort})`);
  
  return tracer;
}

/**
 * Get the tracer instance
 */
function getTracer() {
  if (!tracer) {
    console.warn('Tracer not initialized. Call setupTracing() first.');
  }
  return tracer;
}

/**
 * Create a custom span for manual instrumentation
 * @param {string} name - Span name
 * @param {Object} attributes - Span attributes
 * @param {Function} fn - Function to execute within the span
 */
async function withSpan(name, attributes = {}, fn) {
  const tracer = getTracer();
  if (!tracer) {
    // If tracing not initialized, just execute the function
    return await fn();
  }

  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: api.SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.setStatus({
        code: api.SpanStatusCode.ERROR,
        message: error.message
      });
      span.recordException(error);
      throw error;
    } finally {
      span.end();
    }
  });
}

/**
 * Add custom attributes to the current span
 * @param {Object} attributes - Attributes to add
 */
function addSpanAttributes(attributes) {
  const span = api.trace.getActiveSpan();
  if (span) {
    Object.entries(attributes).forEach(([key, value]) => {
      span.setAttribute(key, value);
    });
  }
}

/**
 * Add event to current span
 * @param {string} name - Event name
 * @param {Object} attributes - Event attributes
 */
function addSpanEvent(name, attributes = {}) {
  const span = api.trace.getActiveSpan();
  if (span) {
    span.addEvent(name, attributes);
  }
}

/**
 * Record exception in current span
 * @param {Error} error - Error object
 */
function recordSpanException(error) {
  const span = api.trace.getActiveSpan();
  if (span) {
    span.recordException(error);
    span.setStatus({
      code: api.SpanStatusCode.ERROR,
      message: error.message
    });
  }
}

/**
 * Express middleware to add tracing context to request
 */
function tracingMiddleware(req, res, next) {
  const tracer = getTracer();
  if (!tracer) {
    return next();
  }

  // Add tenant and user info to span
  const span = api.trace.getActiveSpan();
  if (span) {
    span.setAttribute('http.tenant_id', req.user?.tenantId || req.headers['x-tenant-id'] || 'unknown');
    span.setAttribute('http.user_id', req.user?.userId || req.user?.id || 'unknown');
    span.setAttribute('http.route', req.route?.path || req.path || 'unknown');
  }

  next();
}

/**
 * Helper to trace database queries
 */
async function traceDbQuery(queryName, queryFn, attributes = {}) {
  return withSpan(`db.query.${queryName}`, {
    'db.system': 'postgresql',
    ...attributes
  }, queryFn);
}

/**
 * Helper to trace external API calls
 */
async function traceExternalCall(serviceName, callFn, attributes = {}) {
  return withSpan(`external.${serviceName}`, {
    'external.service': serviceName,
    ...attributes
  }, callFn);
}

/**
 * Helper to trace business operations
 */
async function traceBusinessOperation(operationName, operationFn, attributes = {}) {
  return withSpan(`business.${operationName}`, {
    'operation.type': 'business_logic',
    ...attributes
  }, operationFn);
}

module.exports = {
  setupTracing,
  getTracer,
  withSpan,
  addSpanAttributes,
  addSpanEvent,
  recordSpanException,
  tracingMiddleware,
  traceDbQuery,
  traceExternalCall,
  traceBusinessOperation,
  api // Export for advanced usage
};
