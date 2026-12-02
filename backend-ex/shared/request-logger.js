/**
 * Request Logging Middleware
 * Logs all HTTP requests with structured data
 */

const logger = require('./logger');

/**
 * Express middleware to log all HTTP requests
 */
function requestLogger(req, res, next) {
  const start = Date.now();
  
  // Log incoming request
  logger.info('Incoming request', {
    method: req.method,
    url: req.originalUrl || req.url,
    ip: req.ip || req.connection.remoteAddress,
    userAgent: req.get('user-agent'),
    tenantId: req.user?.tenantId || req.headers['x-tenant-id'],
    userId: req.user?.userId || req.user?.id
  });
  
  // Listen for response finish
  res.on('finish', () => {
    const duration = Date.now() - start;
    
    // Log completed request
    logger.logRequest(req, res, duration);
    
    // Log slow requests
    if (duration > 1000) {
      logger.warn('Slow request detected', {
        method: req.method,
        url: req.originalUrl || req.url,
        duration: `${duration}ms`,
        statusCode: res.statusCode,
        tenantId: req.user?.tenantId || req.headers['x-tenant-id']
      });
    }
  });
  
  // Listen for response error
  res.on('error', (error) => {
    logger.error('Response error', {
      method: req.method,
      url: req.originalUrl || req.url,
      error: error.message,
      stack: error.stack,
      tenantId: req.user?.tenantId || req.headers['x-tenant-id']
    });
  });
  
  next();
}

/**
 * Error handling middleware
 * Should be added after all routes
 */
function errorLogger(err, req, res, next) {
  const statusCode = err.statusCode || err.status || 500;
  
  // Log error
  logger.error('Request error', {
    method: req.method,
    url: req.originalUrl || req.url,
    statusCode,
    error: err.message,
    stack: err.stack,
    tenantId: req.user?.tenantId || req.headers['x-tenant-id'],
    userId: req.user?.userId || req.user?.id
  });
  
  // Pass to next error handler
  next(err);
}

module.exports = {
  requestLogger,
  errorLogger
};
