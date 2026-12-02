/**
 * Distributed Tracing Service
 * OpenTelemetry + Jaeger integration for service maps and impact analysis
 */

const { NodeSDK } = require('@opentelemetry/sdk-node');
const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
const { resourceFromAttributes } = require('@opentelemetry/resources');
const { BatchSpanProcessor, SimpleSpanProcessor } = require('@opentelemetry/sdk-trace-base');
const { trace, context, SpanKind, SpanStatusCode } = require('@opentelemetry/api');

// Configuration
const JAEGER_ENDPOINT = process.env.JAEGER_ENDPOINT || 'http://localhost:14268/api/traces';
const OTLP_ENDPOINT = process.env.OTLP_ENDPOINT || 'http://localhost:4318/v1/traces';
const SERVICE_NAME = process.env.SERVICE_NAME || 'unknown-service';
const ENVIRONMENT = process.env.NODE_ENV || 'development';

let sdk = null;
let tracer = null;

/**
 * Initialize OpenTelemetry SDK with Jaeger exporter
 */
function initTracing(serviceName = SERVICE_NAME) {
  if (sdk) {
    console.log(`Tracing already initialized for ${serviceName}`);
    return tracer;
  }

  try {
    // Create OTLP exporter for Jaeger
    const traceExporter = new OTLPTraceExporter({
      url: OTLP_ENDPOINT,
      headers: {},
    });

    // Create resource with service info
    // (OpenTelemetry JS 2.x: resources are built with resourceFromAttributes; attribute names are plain strings)
    const resource = resourceFromAttributes({
      'service.name': serviceName,
      'service.version': '1.0.0',
      'deployment.environment.name': ENVIRONMENT,
      'service.namespace': 'flowticket',
      'service.instance.id': `${serviceName}-${process.pid}`,
    });

    // Initialize SDK
    sdk = new NodeSDK({
      resource,
      traceExporter,
      spanProcessors: [new BatchSpanProcessor(traceExporter, {
        maxQueueSize: 1000,
        maxExportBatchSize: 100,
        scheduledDelayMillis: 500,
      })],
      instrumentations: [
        getNodeAutoInstrumentations({
          '@opentelemetry/instrumentation-http': {
            enabled: true,
            // ignoreIncomingPaths was removed in favour of a hook
            ignoreIncomingRequestHook: (req) => ['/health', '/metrics', '/ready'].some((path) => (req.url || '').startsWith(path)),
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
          '@opentelemetry/instrumentation-fs': {
            enabled: false, // Too noisy
          },
        }),
      ],
    });

    sdk.start();
    tracer = trace.getTracer(serviceName);
    
    console.log(`✅ Tracing initialized for ${serviceName} -> ${OTLP_ENDPOINT}`);
    
    // Graceful shutdown
    process.on('SIGTERM', () => {
      sdk.shutdown()
        .then(() => console.log('Tracing terminated'))
        .catch((error) => console.log('Error terminating tracing', error))
        .finally(() => process.exit(0));
    });

    return tracer;
  } catch (error) {
    console.error('Failed to initialize tracing:', error.message);
    return null;
  }
}

/**
 * Create a custom span for tracking operations
 */
function createSpan(name, attributes = {}, kind = SpanKind.INTERNAL) {
  if (!tracer) {
    return {
      end: () => {},
      setStatus: () => {},
      setAttribute: () => {},
      recordException: () => {},
    };
  }
  
  return tracer.startSpan(name, {
    kind,
    attributes: {
      'service.name': SERVICE_NAME,
      ...attributes,
    },
  });
}

/**
 * Wrap an async function with tracing
 */
async function withSpan(name, fn, attributes = {}) {
  const span = createSpan(name, attributes);
  
  try {
    const result = await context.with(trace.setSpan(context.active(), span), fn);
    span.setStatus({ code: SpanStatusCode.OK });
    return result;
  } catch (error) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
    span.recordException(error);
    throw error;
  } finally {
    span.end();
  }
}

/**
 * Express middleware for tracing HTTP requests
 */
function tracingMiddleware(req, res, next) {
  if (!tracer) {
    return next();
  }

  const span = tracer.startSpan(`${req.method} ${req.path}`, {
    kind: SpanKind.SERVER,
    attributes: {
      'http.method': req.method,
      'http.url': req.originalUrl,
      'http.route': req.route?.path || req.path,
      'http.user_agent': req.headers['user-agent'],
      'http.client_ip': req.ip || req.connection?.remoteAddress,
      'tenant.id': req.headers['x-tenant-id'] || 'unknown',
      'service.name': SERVICE_NAME,
    },
  });

  // Store span in request for child spans
  req.span = span;
  req.tracer = tracer;

  // Track response
  const originalEnd = res.end;
  res.end = function(...args) {
    span.setAttribute('http.status_code', res.statusCode);
    
    if (res.statusCode >= 400) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${res.statusCode}` });
    } else {
      span.setStatus({ code: SpanStatusCode.OK });
    }
    
    span.end();
    return originalEnd.apply(this, args);
  };

  next();
}

/**
 * Create a span for database operations
 */
function traceDbQuery(operation, table, fn) {
  return withSpan(`db.${operation}`, fn, {
    'db.system': 'postgresql',
    'db.operation': operation,
    'db.sql.table': table,
  });
}

/**
 * Create a span for Redis operations
 */
function traceRedisOp(operation, key, fn) {
  return withSpan(`redis.${operation}`, fn, {
    'db.system': 'redis',
    'db.operation': operation,
    'db.redis.key': key,
  });
}

/**
 * Create a span for service-to-service calls
 */
function traceServiceCall(targetService, operation, fn) {
  return withSpan(`call.${targetService}.${operation}`, fn, {
    'peer.service': targetService,
    'rpc.system': 'http',
    'rpc.method': operation,
  });
}

/**
 * Add trace context headers for outgoing requests
 */
function getTraceHeaders() {
  const activeSpan = trace.getActiveSpan();
  if (!activeSpan) return {};
  
  const spanContext = activeSpan.spanContext();
  return {
    'traceparent': `00-${spanContext.traceId}-${spanContext.spanId}-01`,
    'tracestate': '',
  };
}

module.exports = {
  initTracing,
  createSpan,
  withSpan,
  tracingMiddleware,
  traceDbQuery,
  traceRedisOp,
  traceServiceCall,
  getTraceHeaders,
  getTracer: () => tracer,
  SpanKind,
  SpanStatusCode,
};
