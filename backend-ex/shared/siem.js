/**
 * Security Information and Event Management (SIEM)
 * Security logging, audit trails, and threat detection
 */

const logger = require('./logger');
const { businessMetrics } = require('./metrics');

// Security event types
const SECURITY_EVENTS = {
  // Authentication events
  LOGIN_SUCCESS: 'auth.login.success',
  LOGIN_FAILURE: 'auth.login.failure',
  LOGOUT: 'auth.logout',
  SESSION_EXPIRED: 'auth.session.expired',
  TOKEN_REFRESH: 'auth.token.refresh',
  TOKEN_REVOKED: 'auth.token.revoked',
  MFA_ENABLED: 'auth.mfa.enabled',
  MFA_DISABLED: 'auth.mfa.disabled',
  PASSWORD_CHANGE: 'auth.password.change',
  PASSWORD_RESET: 'auth.password.reset',
  
  // Authorization events
  ACCESS_GRANTED: 'authz.access.granted',
  ACCESS_DENIED: 'authz.access.denied',
  PERMISSION_CHANGED: 'authz.permission.changed',
  ROLE_ASSIGNED: 'authz.role.assigned',
  ROLE_REMOVED: 'authz.role.removed',
  
  // Data access events
  DATA_READ: 'data.read',
  DATA_CREATED: 'data.created',
  DATA_UPDATED: 'data.updated',
  DATA_DELETED: 'data.deleted',
  DATA_EXPORTED: 'data.exported',
  BULK_OPERATION: 'data.bulk_operation',
  
  // Security threats
  BRUTE_FORCE_DETECTED: 'threat.brute_force',
  SQL_INJECTION_ATTEMPT: 'threat.sql_injection',
  XSS_ATTEMPT: 'threat.xss',
  SUSPICIOUS_ACTIVITY: 'threat.suspicious',
  RATE_LIMIT_EXCEEDED: 'threat.rate_limit',
  INVALID_TOKEN: 'threat.invalid_token',
  
  // Admin actions
  USER_CREATED: 'admin.user.created',
  USER_DELETED: 'admin.user.deleted',
  USER_SUSPENDED: 'admin.user.suspended',
  CONFIG_CHANGED: 'admin.config.changed',
  SYSTEM_MAINTENANCE: 'admin.system.maintenance',
  
  // Compliance events
  GDPR_DATA_REQUEST: 'compliance.gdpr.data_request',
  GDPR_DATA_DELETION: 'compliance.gdpr.data_deletion',
  AUDIT_LOG_ACCESSED: 'compliance.audit.accessed',
  POLICY_VIOLATION: 'compliance.policy_violation'
};

// Severity levels
const SEVERITY = {
  INFO: 'info',
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  CRITICAL: 'critical'
};

/**
 * Log security event with full context
 */
function logSecurityEvent(eventType, details = {}, req = null) {
  const event = {
    type: eventType,
    timestamp: new Date().toISOString(),
    severity: determineSeverity(eventType),
    ...details
  };

  // Add request context if available
  if (req) {
    event.request = {
      ip: req.ip || req.connection.remoteAddress,
      userAgent: req.get('user-agent'),
      url: req.originalUrl || req.url,
      method: req.method,
      headers: sanitizeHeaders(req.headers)
    };

    event.user = {
      userId: req.user?.userId || req.user?.id,
      email: req.user?.email,
      role: req.user?.role,
      tenantId: req.user?.tenantId || req.headers['x-tenant-id']
    };
  }

  // Log at appropriate level
  const logLevel = event.severity === SEVERITY.CRITICAL || event.severity === SEVERITY.HIGH ? 'error' : 
                   event.severity === SEVERITY.MEDIUM ? 'warn' : 'info';

  logger[logLevel]('Security Event', event);

  // Store in security log file separately
  writeToSecurityLog(event);

  // Send to SIEM if critical
  if (event.severity === SEVERITY.CRITICAL || event.severity === SEVERITY.HIGH) {
    sendToSIEM(event);
  }

  return event;
}

/**
 * Determine severity based on event type
 */
function determineSeverity(eventType) {
  const criticalEvents = [
    SECURITY_EVENTS.SQL_INJECTION_ATTEMPT,
    SECURITY_EVENTS.XSS_ATTEMPT,
    SECURITY_EVENTS.BRUTE_FORCE_DETECTED,
    SECURITY_EVENTS.USER_DELETED,
    SECURITY_EVENTS.POLICY_VIOLATION
  ];

  const highEvents = [
    SECURITY_EVENTS.ACCESS_DENIED,
    SECURITY_EVENTS.INVALID_TOKEN,
    SECURITY_EVENTS.SUSPICIOUS_ACTIVITY,
    SECURITY_EVENTS.USER_SUSPENDED,
    SECURITY_EVENTS.PERMISSION_CHANGED
  ];

  const mediumEvents = [
    SECURITY_EVENTS.LOGIN_FAILURE,
    SECURITY_EVENTS.RATE_LIMIT_EXCEEDED,
    SECURITY_EVENTS.PASSWORD_CHANGE,
    SECURITY_EVENTS.ROLE_ASSIGNED
  ];

  if (criticalEvents.includes(eventType)) return SEVERITY.CRITICAL;
  if (highEvents.includes(eventType)) return SEVERITY.HIGH;
  if (mediumEvents.includes(eventType)) return SEVERITY.MEDIUM;
  return SEVERITY.INFO;
}

/**
 * Sanitize sensitive headers
 */
function sanitizeHeaders(headers) {
  const sanitized = { ...headers };
  const sensitiveHeaders = ['authorization', 'cookie', 'x-api-key', 'x-auth-token'];
  
  sensitiveHeaders.forEach(header => {
    if (sanitized[header]) {
      sanitized[header] = '[REDACTED]';
    }
  });

  return sanitized;
}

/**
 * Write to dedicated security log file
 */
function writeToSecurityLog(event) {
  const securityLogger = logger.child({ component: 'security' });
  securityLogger.info('SECURITY_EVENT', event);
}

/**
 * Send critical events to external SIEM
 */
function sendToSIEM(event) {
  // TODO: Integrate with external SIEM (Splunk, ELK, etc.)
  // For now, log locally
  logger.error('CRITICAL_SECURITY_EVENT', {
    alert: true,
    siemEvent: event
  });
}

/**
 * Audit trail for data operations
 */
function auditDataOperation(operation, resource, data, userId, tenantId, changes = null) {
  const auditEvent = {
    operation,
    resource,
    userId,
    tenantId,
    timestamp: new Date().toISOString(),
    resourceId: data.id || data._id,
    changes: changes || null
  };

  logger.info('Audit Trail', auditEvent);

  return auditEvent;
}

/**
 * Track authentication attempts for brute force detection
 */
const authAttempts = new Map(); // In production, use Redis

function trackAuthAttempt(email, success, ip) {
  const key = `${email}:${ip}`;
  const now = Date.now();
  const windowMs = 15 * 60 * 1000; // 15 minutes

  if (!authAttempts.has(key)) {
    authAttempts.set(key, []);
  }

  const attempts = authAttempts.get(key);
  
  // Remove old attempts outside window
  const recentAttempts = attempts.filter(a => now - a.timestamp < windowMs);
  
  // Add new attempt
  recentAttempts.push({ timestamp: now, success });
  authAttempts.set(key, recentAttempts);

  // Check for brute force
  const failedAttempts = recentAttempts.filter(a => !a.success).length;
  
  if (failedAttempts >= 5) {
    logSecurityEvent(SECURITY_EVENTS.BRUTE_FORCE_DETECTED, {
      email,
      ip,
      failedAttempts,
      timeWindow: '15m'
    });

    businessMetrics.recordAuthAttempt('brute_force_detected', 'password', 'security');
    
    return { blocked: true, reason: 'Too many failed attempts' };
  }

  return { blocked: false };
}

/**
 * Detect SQL injection attempts
 */
function detectSQLInjection(input) {
  const sqlPatterns = [
    /(\bUNION\b.*\bSELECT\b)/i,
    /(\bSELECT\b.*\bFROM\b.*\bWHERE\b)/i,
    /(;.*DROP\b.*TABLE\b)/i,
    /(;.*DELETE\b.*FROM\b)/i,
    /('|"|`|;|--|\/\*|\*\/)/g
  ];

  for (const pattern of sqlPatterns) {
    if (pattern.test(input)) {
      logSecurityEvent(SECURITY_EVENTS.SQL_INJECTION_ATTEMPT, {
        input: input.substring(0, 100), // Log first 100 chars
        pattern: pattern.toString()
      });
      return true;
    }
  }

  return false;
}

/**
 * Detect XSS attempts
 */
function detectXSS(input) {
  const xssPatterns = [
    /<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi,
    /javascript:/gi,
    /on\w+\s*=/gi, // Event handlers like onclick=
    /<iframe/gi,
    /<embed/gi,
    /<object/gi
  ];

  for (const pattern of xssPatterns) {
    if (pattern.test(input)) {
      logSecurityEvent(SECURITY_EVENTS.XSS_ATTEMPT, {
        input: input.substring(0, 100),
        pattern: pattern.toString()
      });
      return true;
    }
  }

  return false;
}

/**
 * Security middleware for Express
 */
function securityMiddleware(req, res, next) {
  // Log all requests for security audit
  logSecurityEvent(SECURITY_EVENTS.DATA_READ, {
    endpoint: req.path,
    method: req.method
  }, req);

  // Check for suspicious patterns in query/body
  const checkInput = (obj) => {
    if (!obj) return false;
    
    for (const [key, value] of Object.entries(obj)) {
      if (typeof value === 'string') {
        if (detectSQLInjection(value) || detectXSS(value)) {
          return true;
        }
      } else if (typeof value === 'object') {
        if (checkInput(value)) return true;
      }
    }
    return false;
  };

  if (checkInput(req.query) || checkInput(req.body)) {
    res.status(400).json({
      success: false,
      error: 'Suspicious input detected'
    });
    return;
  }

  next();
}

/**
 * Track data access patterns
 */
function trackDataAccess(userId, tenantId, resource, action, metadata = {}) {
  const accessEvent = {
    userId,
    tenantId,
    resource,
    action,
    timestamp: new Date().toISOString(),
    ...metadata
  };

  logger.info('Data Access', accessEvent);

  // Detect unusual access patterns
  detectUnusualAccess(accessEvent);
}

/**
 * Detect unusual access patterns
 */
function detectUnusualAccess(accessEvent) {
  // TODO: Implement ML-based anomaly detection
  // For now, simple rules:
  
  // 1. Access to many resources in short time
  // 2. Access from unusual location
  // 3. Access outside business hours
  // 4. Access to sensitive data by unauthorized role
  
  const hour = new Date().getHours();
  if (hour < 6 || hour > 22) {
    logSecurityEvent(SECURITY_EVENTS.SUSPICIOUS_ACTIVITY, {
      reason: 'Access outside business hours',
      ...accessEvent
    });
  }
}

/**
 * Generate security report
 */
async function generateSecurityReport(tenantId, startDate, endDate) {
  // TODO: Query security logs and generate report
  const report = {
    tenantId,
    period: { startDate, endDate },
    summary: {
      totalEvents: 0,
      criticalEvents: 0,
      highEvents: 0,
      failedLogins: 0,
      suspiciousActivities: 0,
      dataAccesses: 0
    },
    topThreats: [],
    topUsers: [],
    recommendations: []
  };

  return report;
}

module.exports = {
  SECURITY_EVENTS,
  SEVERITY,
  logSecurityEvent,
  auditDataOperation,
  trackAuthAttempt,
  detectSQLInjection,
  detectXSS,
  securityMiddleware,
  trackDataAccess,
  generateSecurityReport
};
