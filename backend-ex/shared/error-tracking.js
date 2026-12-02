/**
 * Error Tracking Service using Sentry
 * Captures and reports errors to Sentry
 */

const Sentry = require('@sentry/node');
const logger = require('./logger');

let isInitialized = false;

/**
 * Initialize Sentry error tracking
 * @param {Object} app - Express app instance
 * @param {Object} options - Configuration options
 */
function setupErrorTracking(app, options = {}) {
  const {
    dsn = process.env.SENTRY_DSN,
    environment = process.env.NODE_ENV || 'development',
    serviceName = process.env.SERVICE_NAME || 'unknown',
    tracesSampleRate = parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE || '0.1'),
    enabled = process.env.SENTRY_ENABLED === 'true' || false
  } = options;

  // Skip if not enabled or no DSN
  if (!enabled || !dsn) {
    logger.info('Sentry error tracking disabled', { 
      enabled, 
      hasDSN: !!dsn 
    });
    return;
  }

  try {
    Sentry.init({
      dsn,
      environment,
      serverName: serviceName,
      tracesSampleRate,
      
      // Capture performance traces
      integrations: [
        // Enable HTTP tracing
        new Sentry.Integrations.Http({ tracing: true }),
        // Enable Express tracing
        new Sentry.Integrations.Express({ app }),
        // Enable console capturing
        new Sentry.Integrations.Console(),
        // Enable context lines in stack traces
        new Sentry.Integrations.ContextLines()
      ],
      
      // Before sending error, add additional context
      beforeSend(event, hint) {
        // Add custom tags
        event.tags = {
          ...event.tags,
          service: serviceName,
          node_env: environment
        };
        
        return event;
      },
      
      // Filter out certain errors
      ignoreErrors: [
        'Non-Error promise rejection captured',
        'ResizeObserver loop limit exceeded'
      ]
    });

    // Request handler must be the first middleware
    app.use(Sentry.Handlers.requestHandler());
    
    // TracingHandler creates a trace for every incoming request
    app.use(Sentry.Handlers.tracingHandler());

    isInitialized = true;
    logger.info('✅ Sentry error tracking initialized', { 
      environment, 
      serviceName,
      tracesSampleRate 
    });
  } catch (error) {
    logger.error('Failed to initialize Sentry', { 
      error: error.message 
    });
  }
}

/**
 * Error handler middleware - must be added after all routes
 * @param {Object} app - Express app instance
 */
function setupErrorHandler(app) {
  if (!isInitialized) {
    return;
  }

  // The error handler must be before any other error middleware
  app.use(Sentry.Handlers.errorHandler({
    shouldHandleError(error) {
      // Capture 4xx and 5xx errors
      return error.status >= 400;
    }
  }));
}

/**
 * Manually capture an exception
 * @param {Error} error - Error to capture
 * @param {Object} context - Additional context
 */
function captureException(error, context = {}) {
  if (!isInitialized) {
    logger.error('Sentry not initialized, logging error', { 
      error: error.message, 
      context 
    });
    return;
  }

  Sentry.captureException(error, {
    tags: context.tags || {},
    extra: context.extra || {},
    user: context.user ? {
      id: context.user.userId || context.user.id,
      email: context.user.email,
      tenant_id: context.user.tenantId
    } : undefined,
    level: context.level || 'error'
  });
}

/**
 * Manually capture a message
 * @param {string} message - Message to capture
 * @param {string} level - Severity level (info, warning, error)
 * @param {Object} context - Additional context
 */
function captureMessage(message, level = 'info', context = {}) {
  if (!isInitialized) {
    logger[level]('Sentry not initialized, logging message', { 
      message, 
      context 
    });
    return;
  }

  Sentry.captureMessage(message, {
    level,
    tags: context.tags || {},
    extra: context.extra || {},
    user: context.user ? {
      id: context.user.userId || context.user.id,
      email: context.user.email,
      tenant_id: context.user.tenantId
    } : undefined
  });
}

/**
 * Set user context for error tracking
 * @param {Object} user - User object
 */
function setUser(user) {
  if (!isInitialized || !user) return;

  Sentry.setUser({
    id: user.userId || user.id,
    email: user.email,
    tenant_id: user.tenantId,
    role: user.role
  });
}

/**
 * Clear user context
 */
function clearUser() {
  if (!isInitialized) return;
  Sentry.setUser(null);
}

/**
 * Add breadcrumb for debugging
 * @param {Object} breadcrumb - Breadcrumb data
 */
function addBreadcrumb(breadcrumb) {
  if (!isInitialized) return;

  Sentry.addBreadcrumb({
    message: breadcrumb.message,
    category: breadcrumb.category || 'custom',
    level: breadcrumb.level || 'info',
    data: breadcrumb.data || {}
  });
}

/**
 * Create a transaction for performance monitoring
 * @param {string} name - Transaction name
 * @param {string} op - Operation type
 * @param {Function} fn - Function to execute
 */
async function withTransaction(name, op, fn) {
  if (!isInitialized) {
    return await fn();
  }

  const transaction = Sentry.startTransaction({
    name,
    op
  });

  try {
    const result = await fn(transaction);
    transaction.setStatus('ok');
    return result;
  } catch (error) {
    transaction.setStatus('internal_error');
    captureException(error);
    throw error;
  } finally {
    transaction.finish();
  }
}

module.exports = {
  setupErrorTracking,
  setupErrorHandler,
  captureException,
  captureMessage,
  setUser,
  clearUser,
  addBreadcrumb,
  withTransaction,
  Sentry // Export for advanced usage
};
