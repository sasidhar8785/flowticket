/**
 * Elastic APM RUM (Real User Monitoring) for FlowTicket Frontend
 * 
 * This enables the Elastic Service Map to show:
 * - Browser → API Gateway connections
 * - Page-level performance metrics
 * - User journey tracing across services
 * - Frontend errors correlated with backend traces
 */

import { init as initApm, ApmBase } from '@elastic/apm-rum';

let apm: ApmBase | null = null;

// Check if APM should be enabled
// Only enable in production or when explicitly set to 'true'
// In development, APM server is often not running, causing 400 errors
const APM_ENABLED = import.meta.env.VITE_APM_ENABLED === 'true';

const APM_SERVER_URL = import.meta.env.VITE_APM_SERVER_URL || 'http://localhost:8200';

/**
 * Initialize Elastic APM RUM
 * Call this once at app startup (in main.tsx)
 */
export function initElasticAPM(): ApmBase | null {
  if (!APM_ENABLED) {
    return null;
  }

  if (apm) {
    return apm;
  }

  try {
    apm = initApm({
      // Service identification - shows in Kibana Service Map
      serviceName: 'flowticket-frontend',
      serviceVersion: '1.0.0',
      environment: import.meta.env.MODE || 'development',

      // APM Server URL
      serverUrl: APM_SERVER_URL,

      // Distributed tracing - connects frontend to backend traces
      distributedTracingOrigins: [
        'http://localhost:3080',      // API Gateway
        'http://localhost:8080',      // Vite dev server proxy
        /localhost:\d+/,              // Any localhost port
        /.*\.flowticket\.com/         // Production domains
      ],

      // Transaction settings
      transactionSampleRate: 1.0,     // 100% sampling for dev, reduce in prod

      // Page load tracking
      pageLoadSampled: true,

      // Propagate trace context in headers (enables service map connections)
      propagateTracestate: true,

      // Log level
      logLevel: import.meta.env.MODE === 'production' ? 'warn' : 'debug'
    });


    return apm;
  } catch (error) {
    console.error('❌ Failed to initialize Elastic APM RUM:', error);
    return null;
  }
}

/**
 * Get the APM instance
 */
export function getApm(): ApmBase | null {
  return apm;
}

/**
 * Set the current user context
 * Call this after user login
 */
export function setUserContext(user: {
  id: string;
  email?: string;
  username?: string;
  tenantId?: string;
}) {
  if (!apm) return;
  
  apm.setUserContext({
    id: user.id,
    email: user.email,
    username: user.username
  });

  // Add tenant as custom context
  if (user.tenantId) {
    apm.addLabels({ tenant_id: user.tenantId });
  }
}

/**
 * Clear user context on logout
 */
export function clearUserContext() {
  if (!apm) return;
  apm.setUserContext({});
}

/**
 * Start a custom transaction for tracking specific user flows
 * 
 * @example
 * const transaction = startTransaction('Create Ticket', 'user-interaction');
 * // ... do work ...
 * transaction?.end();
 */
export function startTransaction(name: string, type: string = 'custom') {
  if (!apm) return null;
  return apm.startTransaction(name, type);
}

/**
 * Add a custom span to the current transaction
 * 
 * @example
 * const span = startSpan('Validate Form', 'app');
 * // ... validation logic ...
 * span?.end();
 */
export function startSpan(name: string, type: string = 'custom') {
  if (!apm) return null;
  const transaction = apm.getCurrentTransaction();
  if (!transaction) return null;
  return transaction.startSpan(name, type);
}

/**
 * Capture an error
 */
export function captureError(error: Error | string) {
  if (!apm) return;
  apm.captureError(error);
}

/**
 * Add labels to the current transaction
 */
export function addLabels(labels: Record<string, string | number | boolean>) {
  if (!apm) return;
  apm.addLabels(labels);
}

/**
 * Set the current page name (for SPA navigation)
 * Call this in your router on page change
 */
export function setPage(pageName: string) {
  if (!apm) return;
  
  // Start a new page-load transaction
  const transaction = apm.startTransaction(pageName, 'page-load');
  
  // Add page context
  apm.addLabels({ page: pageName });
  
  return transaction;
}

// React hook for page tracking
export function usePageTracking(pageName: string) {
  if (typeof window !== 'undefined' && apm) {
    // Set page name on mount
    setPage(pageName);
  }
}

export default apm;
