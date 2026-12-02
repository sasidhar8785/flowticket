/**
 * Elastic APM Initialization for FlowTicket Enterprise
 * 
 * FEATURES:
 * - Distributed Tracing (replaces Jaeger/OpenTelemetry)
 * - Service Maps (automatic dependency visualization)
 * - Error Tracking & Grouping
 * - Custom Transactions & Spans
 * - Database Query Tracking
 * - HTTP Request/Response Capture
 * 
 * USAGE: This file must be required at the VERY TOP of your service
 * Example: node -r ./shared/elastic-apm-init.cjs server.js
 * 
 * Or via PM2 node_args:
 *   node_args: '-r ./shared/elastic-apm-init.cjs'
 */

// Check if APM should be enabled BEFORE requiring the module
const APM_ENABLED = process.env.APM_ENABLED === 'true' || 
  process.env.ELASTIC_APM_ENABLED === 'true';

// Only require elastic-apm-node if APM is enabled
// The module instruments Node.js on require, so we skip it entirely when disabled
let apm = null;
if (APM_ENABLED) {
  apm = require('elastic-apm-node');
} else {
  // Create a no-op APM object
  apm = {
    start: () => {},
    startTransaction: () => ({ end: () => {}, setLabel: () => {} }),
    startSpan: () => ({ end: () => {}, setLabel: () => {} }),
    captureError: () => {},
    setLabel: () => {},
    setUserContext: () => {},
    setCustomContext: () => {},
    currentTransaction: null,
    isStarted: () => false
  };
}

// Get service name from environment (PM2 sets 'name')
const SERVICE_NAME = process.env.SERVICE_NAME || 
  process.env.name || 
  'flowticket-unknown';

const APM_SERVER_URL = process.env.ELASTIC_APM_SERVER_URL || 
  process.env.APM_SERVER_URL || 
  'http://localhost:8200';

// No default token: set ELASTIC_APM_SECRET_TOKEN only if your APM server requires one.
const APM_SECRET_TOKEN = process.env.ELASTIC_APM_SECRET_TOKEN || 
  process.env.APM_SECRET_TOKEN || 
  undefined;

if (APM_ENABLED && SERVICE_NAME !== 'flowticket-unknown') {
  console.log(`📡 Initializing Elastic APM for: ${SERVICE_NAME}`);
  
  try {
    apm.start({
      // Service identification
      serviceName: SERVICE_NAME,
      serviceVersion: process.env.SERVICE_VERSION || '1.0.0',
      environment: process.env.NODE_ENV || 'development',
      
      // Server configuration
      serverUrl: APM_SERVER_URL,
      secretToken: APM_SECRET_TOKEN,
      
      // Performance settings
      active: true,
      captureBody: 'all',  // Capture request/response bodies
      captureHeaders: true,
      captureErrorLogStackTraces: 'always',
      
      // Transaction sampling (1.0 = 100% of transactions)
      transactionSampleRate: parseFloat(process.env.APM_SAMPLE_RATE || '1.0'),
      
      // Span configuration
      spanFramesMinDuration: '5ms',
      stackTraceLimit: 50,
      
      // Database tracking
      captureSpanStackTraces: true,
      
      // Error tracking
      errorOnAbortedRequests: true,
      
      // Distributed tracing
      distributedTracingOrigins: [
        'http://localhost:*',
        'http://127.0.0.1:*',
        'https://*.flowticket.com'
      ],
      
      // Cloud metadata (auto-detect AWS, Azure, GCP)
      cloudProvider: 'auto',
      
      // Custom labels for filtering in Kibana
      globalLabels: {
        tenant: 'flowticket',
        component: 'backend',
        team: 'platform'
      },
      
      // Logging
      logLevel: process.env.APM_LOG_LEVEL || 'info',
      
      // Ignore certain transactions (health checks, metrics)
      ignoreUrls: [
        '/health',
        '/metrics',
        '/favicon.ico',
        '/_healthz',
        '/ready'
      ],
      
      // Disable specific instrumentations if needed
      disableInstrumentations: [],
      
      // Central configuration (fetch config from APM Server)
      centralConfig: true
    });

    console.log(`✅ Elastic APM started for: ${SERVICE_NAME}`);
    console.log(`   Server: ${APM_SERVER_URL}`);

    // Add custom context for all transactions
    apm.setCustomContext({
      service_started: new Date().toISOString(),
      node_version: process.version
    });

  } catch (error) {
    console.error('❌ Failed to initialize Elastic APM:', error.message);
  }
} else {
  if (!APM_ENABLED) {
    // Silent when disabled
  } else {
    console.warn('⚠️  Elastic APM: SERVICE_NAME not set, skipping initialization');
  }
}

// Export APM instance for custom instrumentation
module.exports = apm;

// ============================================================================
// CUSTOM INSTRUMENTATION HELPERS
// ============================================================================

// Track if we're already inside an APM call to prevent recursion
let insideApmCall = false;

/**
 * Create a custom transaction
 * @example
 * const { startTransaction } = require('./elastic-apm-init.cjs');
 * const trans = startTransaction('process-batch', 'scheduled');
 * // ... do work ...
 * trans.end();
 */
module.exports.startTransaction = (name, type = 'custom') => {
  if (!APM_ENABLED || insideApmCall) return { end: () => {}, setLabel: () => {} };
  try {
    insideApmCall = true;
    return apm.startTransaction(name, type);
  } catch (e) {
    return { end: () => {}, setLabel: () => {} };
  } finally {
    insideApmCall = false;
  }
};

/**
 * Create a custom span within current transaction
 * @example
 * const { startSpan } = require('./elastic-apm-init.cjs');
 * const span = startSpan('db-query', 'db', 'postgresql');
 * // ... do work ...
 * span.end();
 */
module.exports.startSpan = (name, type = 'custom', subtype = null) => {
  if (!APM_ENABLED || insideApmCall) return { end: () => {}, setLabel: () => {} };
  try {
    insideApmCall = true;
    return apm.startSpan(name, type, subtype);
  } catch (e) {
    return { end: () => {}, setLabel: () => {} };
  } finally {
    insideApmCall = false;
  }
};

/**
 * Capture an error
 * @example
 * const { captureError } = require('./elastic-apm-init.cjs');
 * captureError(new Error('Something went wrong'));
 */
module.exports.captureError = (error, options = {}) => {
  if (!APM_ENABLED || insideApmCall) return;
  try {
    insideApmCall = true;
    apm.captureError(error, options);
  } catch (e) {
    // Silently ignore - APM errors shouldn't crash the app
  } finally {
    insideApmCall = false;
  }
};

/**
 * Add custom labels to current transaction
 * @example
 * const { setLabel } = require('./elastic-apm-init.cjs');
 * setLabel('user_id', '12345');
 * setLabel('tenant_id', 'tenant-abc');
 */
module.exports.setLabel = (key, value) => {
  if (!APM_ENABLED || insideApmCall) return;
  try {
    insideApmCall = true;
    apm.setLabel(key, value);
  } catch (e) {
    // Silently ignore
  } finally {
    insideApmCall = false;
  }
};

/**
 * Set user context for current transaction
 * @example
 * const { setUserContext } = require('./elastic-apm-init.cjs');
 * setUserContext({ id: 'user-123', email: 'user@example.com' });
 */
module.exports.setUserContext = (user) => {
  if (!APM_ENABLED || insideApmCall) return;
  try {
    insideApmCall = true;
    apm.setUserContext(user);
  } catch (e) {
    // Silently ignore
  } finally {
    insideApmCall = false;
  }
};

/**
 * Add custom context data
 * @example
 * const { setCustomContext } = require('./elastic-apm-init.cjs');
 * setCustomContext({ order_id: 'order-456', cart_items: 3 });
 */
module.exports.setCustomContext = (context) => {
  if (!APM_ENABLED || insideApmCall) return;
  try {
    insideApmCall = true;
    apm.setCustomContext(context);
  } catch (e) {
    // Silently ignore
  } finally {
    insideApmCall = false;
  }
};

