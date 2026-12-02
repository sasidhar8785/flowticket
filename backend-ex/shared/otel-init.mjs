/**
 * OpenTelemetry Tracing Bootstrap (ES Module)
 * 
 * USAGE: Import this file at the VERY TOP of your service (before any other imports)
 * 
 * Example in server.js:
 *   import './shared/otel-init.mjs';  // MUST be first line
 *   import express from 'express';
 *   // ... rest of your code
 * 
 * OR use via NODE_OPTIONS in PM2:
 *   env: { NODE_OPTIONS: '--import ./shared/otel-init.mjs' }
 */

import { NodeSDK } from '@opentelemetry/sdk-node';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';

// Get service name from environment or derive from process
const SERVICE_NAME = process.env.SERVICE_NAME || 
  process.env.name || // PM2 sets this
  'unknown-service';

// Off unless OTEL_ENABLED=true (same rule as otel-init.cjs and .env.example)
const OTEL_ENABLED = process.env.OTEL_ENABLED === 'true';
const OTLP_ENDPOINT = process.env.OTLP_ENDPOINT || 'http://localhost:4318/v1/traces';

if (OTEL_ENABLED && SERVICE_NAME !== 'unknown-service') {
  console.log(`📡 Initializing OpenTelemetry for: ${SERVICE_NAME}`);
  
  try {
    const sdk = new NodeSDK({
      resource: resourceFromAttributes({
        'service.name': SERVICE_NAME,
        'service.version': '1.0.0',
        'deployment.environment.name': process.env.NODE_ENV || 'development',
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
}

export {};
