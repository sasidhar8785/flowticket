/**
 * Centralized Logging Service
 * Uses Winston for structured logging with multiple transports
 */

const winston = require('winston');
const path = require('path');
const fs = require('fs');

// Ensure logs directory exists
const logsDir = path.join(__dirname, '../logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

// Custom format for console output with colors
const consoleFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.colorize(),
  winston.format.printf(({ timestamp, level, message, service, tenantId, userId, ...meta }) => {
    let log = `${timestamp} [${level}] [${service || 'system'}]`;
    
    if (tenantId) log += ` [tenant:${tenantId}]`;
    if (userId) log += ` [user:${userId}]`;
    
    log += `: ${message}`;
    
    // Add metadata if present
    const metaKeys = Object.keys(meta);
    if (metaKeys.length > 0 && metaKeys[0] !== 'timestamp') {
      log += ` ${JSON.stringify(meta)}`;
    }
    
    return log;
  })
);

// JSON format for file output
const fileFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  winston.format.json()
);

// Create the logger instance
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  defaultMeta: { 
    service: process.env.SERVICE_NAME || 'unknown',
    environment: process.env.NODE_ENV || 'development'
  },
  transports: [
    // Console output (for development and docker logs)
    new winston.transports.Console({
      format: consoleFormat
    }),
    
    // Error logs - separate file
    new winston.transports.File({ 
      filename: path.join(logsDir, 'error.log'),
      level: 'error',
      format: fileFormat,
      maxsize: 10485760, // 10MB
      maxFiles: 5,
      tailable: true
    }),
    
    // Combined logs - all levels
    new winston.transports.File({ 
      filename: path.join(logsDir, 'combined.log'),
      format: fileFormat,
      maxsize: 10485760, // 10MB
      maxFiles: 10,
      tailable: true
    }),
    
    // Warning logs - separate file
    new winston.transports.File({ 
      filename: path.join(logsDir, 'warn.log'),
      level: 'warn',
      format: fileFormat,
      maxsize: 5242880, // 5MB
      maxFiles: 3,
      tailable: true
    })
  ],
  // Don't exit on handled exceptions
  exitOnError: false
});

// Handle uncaught exceptions
logger.exceptions.handle(
  new winston.transports.File({ 
    filename: path.join(logsDir, 'exceptions.log'),
    format: fileFormat
  })
);

// Handle unhandled promise rejections
logger.rejections.handle(
  new winston.transports.File({ 
    filename: path.join(logsDir, 'rejections.log'),
    format: fileFormat
  })
);

/**
 * Create a child logger with additional context
 * @param {Object} context - Additional context (e.g., tenantId, userId)
 * @returns {winston.Logger}
 */
logger.withContext = function(context) {
  return logger.child(context);
};

/**
 * Log HTTP request details
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Number} duration - Request duration in ms
 */
logger.logRequest = function(req, res, duration) {
  const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
  
  logger.log(level, 'HTTP Request', {
    method: req.method,
    url: req.originalUrl || req.url,
    statusCode: res.statusCode,
    duration: `${duration}ms`,
    ip: req.ip || req.connection.remoteAddress,
    userAgent: req.get('user-agent'),
    tenantId: req.user?.tenantId || req.headers['x-tenant-id'],
    userId: req.user?.userId || req.user?.id
  });
};

/**
 * Log database query details
 * @param {String} operation - Query operation (SELECT, INSERT, etc)
 * @param {String} table - Table name
 * @param {Number} duration - Query duration in ms
 * @param {Object} metadata - Additional metadata
 */
logger.logQuery = function(operation, table, duration, metadata = {}) {
  const level = duration > 1000 ? 'warn' : 'debug';
  
  logger.log(level, 'Database Query', {
    operation,
    table,
    duration: `${duration}ms`,
    ...metadata
  });
};

/**
 * Log SLA breach or warning
 * @param {String} type - 'breach' or 'warning'
 * @param {Object} ticket - Ticket details
 * @param {Object} policy - SLA policy details
 */
logger.logSLA = function(type, ticket, policy) {
  const level = type === 'breach' ? 'error' : 'warn';
  
  logger.log(level, `SLA ${type}`, {
    ticketId: ticket.id,
    ticketPriority: ticket.priority,
    policyName: policy.name,
    breachType: policy.breachType,
    tenantId: ticket.tenant_id
  });
};

/**
 * Log authentication events
 * @param {String} event - Event type (login, logout, failed_login, etc)
 * @param {Object} user - User details
 * @param {Object} metadata - Additional metadata
 */
logger.logAuth = function(event, user, metadata = {}) {
  const level = event.includes('failed') ? 'warn' : 'info';
  
  logger.log(level, `Auth: ${event}`, {
    userId: user?.id || user?.userId,
    email: user?.email,
    tenantId: user?.tenantId,
    ...metadata
  });
};

// Add stream for Morgan (HTTP logging middleware)
logger.stream = {
  write: (message) => logger.info(message.trim())
};

// Export convenience methods
module.exports = logger;
