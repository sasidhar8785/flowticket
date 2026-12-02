/**
 * OpenTelemetry Tracing Bootstrap
 * 
 * USAGE: Import this file at the VERY TOP of your service (before any other imports)
 * 
 * Example in server.js:
 *   require('../../shared/otel-init.cjs');  // MUST be first line
 *   const express = require('express');
 *   // ... rest of your code
 * 
 * Or via PM2 node_args:
 *   node_args: '--require ./shared/otel-init.cjs'
 */

const { NodeSDK } = require('@opentelemetry/sdk-node');
const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
const { resourceFromAttributes } = require('@opentelemetry/resources');

// Semantic conventions - use string literals for compatibility
const ATTR_SERVICE_NAME = 'service.name';
const ATTR_SERVICE_VERSION = 'service.version';
const ATTR_DEPLOYMENT_ENVIRONMENT = 'deployment.environment.name';

// Get service name from environment or derive from process
const SERVICE_NAME = process.env.SERVICE_NAME || 
  process.env.name || // PM2 sets this
  (process.argv[1] ? require('path').basename(require('path').dirname(process.argv[1])) : 'unknown-service');

const OTEL_ENABLED = process.env.OTEL_ENABLED === 'true';
const OTLP_ENDPOINT = process.env.OTLP_ENDPOINT || 'http://localhost:4318/v1/traces';

if (OTEL_ENABLED) {
  console.log(`📡 Initializing OpenTelemetry for: ${SERVICE_NAME}`);
  
  try {
    const sdk = new NodeSDK({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: SERVICE_NAME,
        [ATTR_SERVICE_VERSION]: '1.0.0',
        [ATTR_DEPLOYMENT_ENVIRONMENT]: process.env.NODE_ENV || 'development',
        'service.namespace': 'flowticket',
      }),
      traceExporter: new OTLPTraceExporter({
        url: OTLP_ENDPOINT,
      }),
      instrumentations: [
        getNodeAutoInstrumentations({
          // Disable some noisy instrumentations
          '@opentelemetry/instrumentation-fs': { enabled: false },
          '@opentelemetry/instrumentation-dns': { enabled: false },
          // Enable key instrumentations
          '@opentelemetry/instrumentation-http': { enabled: true },
          '@opentelemetry/instrumentation-express': { enabled: true },
          '@opentelemetry/instrumentation-pg': { enabled: true },
          '@opentelemetry/instrumentation-redis': { enabled: true },
        }),
      ],
    });

    sdk.start();
    console.log(`✅ OpenTelemetry started for: ${SERVICE_NAME}`);

    // Graceful shutdown
    process.on('SIGTERM', () => {
      sdk.shutdown()
        .then(() => console.log('OpenTelemetry shut down'))
        .catch(console.error)
        .finally(() => process.exit(0));
    });
  } catch (error) {
    console.error('❌ Failed to initialize OpenTelemetry:', error.message);
  }
} else {
  // Silent when disabled
}
