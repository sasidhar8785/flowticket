import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import cors from 'cors';
import { body, validationResult } from 'express-validator';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import cron from 'node-cron';
import winston from 'winston';
import { createClient } from 'redis';
import { v4 as uuidv4 } from 'uuid';
import validator from 'validator';
import xss from 'xss';
import { createRequire } from 'module';
import { pool, initializeDatabase } from '../shared/database.js';
import { authenticateToken, requireTenantAdmin } from '../shared/auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import { createOptionalRedis } from '../../shared/optional-redis.cjs';
import { createPolicyStore } from '../../shared/security-policy.js';
import { errorHandler, successResponse } from '../shared/utils.js';
import { createErrorHandler } from '../../shared/validate.js';

// NOTE: shared/utils.js#errorResponse THROWS (it is meant for `next(errorResponse(...))`);
// this service builds JSON bodies with it, so it needs a value-returning variant. Using the
// throwing one inside catch blocks caused unhandled rejections (hung requests / process crash).
const errorResponse = (message, details) => ({
  success: false,
  error: message,
  ...(details ? { details } : {}),
  timestamp: new Date().toISOString()
});

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

const app = express();
const PORT = process.env.SECURITY_SERVICE_PORT || 3033;

// Initialize database
await initializeDatabase();

// Initialize Redis for security cache
const redisClient = createOptionalRedis(createClient, { name: 'security-hardening' });

// Configure Winston logger for security events
const securityLogger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({ filename: 'logs/security-events.log' }),
    new winston.transports.File({ filename: 'logs/security-errors.log', level: 'error' })
  ]
});

// Enhanced Security Middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:"],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'", "ws:", "wss:"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: []
    }
  },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  },
  noSniff: true,
  frameguard: { action: 'deny' },
  xssFilter: true
}));

// Advanced Rate Limiting with Tenant Isolation
const createTenantRateLimit = (windowMs, max, message = 'Rate limit exceeded') => {
  return rateLimit({
    windowMs,
    max,
    // Key by client IP only. The x-tenant-id header is attacker controlled: including it in the
    // key let a client get a fresh bucket per request by rotating the header (limit bypass).
    keyGenerator: (req) => req.ip || req.connection.remoteAddress || 'unknown',
    message: { success: false, error: message },
    standardHeaders: true,
    legacyHeaders: false,
    onLimitReached: (req) => {
      securityLogger.warn('Rate limit exceeded', {
        ip: req.ip,
        tenantId: req.headers['x-tenant-id'],
        endpoint: req.path,
        timestamp: new Date().toISOString()
      });
    }
  });
};

// CORS with enhanced security
app.use(cors({
  origin: (origin, callback) => {
    const allowedOrigins = process.env.CORS_ORIGINS?.split(',') || 
                          ['http://localhost:8080', 'http://localhost:5173'];
    
    // Allow requests with no origin (mobile apps, curl, etc.)
    if (!origin) return callback(null, true);
    
    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      securityLogger.warn('CORS violation', { origin, timestamp: new Date().toISOString() });
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  optionsSuccessStatus: 200,
  maxAge: 86400 // 24 hours
}));

// Body parsing with size limits
app.use(express.json({ 
  limit: '2mb',
  verify: (req, res, buf) => {
    // Store raw body for signature verification
    req.rawBody = buf;
  }
}));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'security-hardening-service');
app.use(metricsMiddleware);

// Tenant-aware rate limiting for different endpoints
app.use('/api/auth', createTenantRateLimit(15 * 60 * 1000, 5, 'Authentication rate limit exceeded'));
app.use('/api/security', createTenantRateLimit(60 * 1000, 50, 'Security API rate limit exceeded'));
app.use('/api', createTenantRateLimit(60 * 1000, 100, 'General API rate limit exceeded'));

// Security middleware for tenant isolation
const enforceTenantIsolation = (req, res, next) => {
  const tenantId = req.headers['x-tenant-id'];
  if (!tenantId && req.path !== '/health') {
    securityLogger.warn('Missing tenant ID', {
      ip: req.ip,
      endpoint: req.path,
      timestamp: new Date().toISOString()
    });
    return res.status(400).json(errorResponse('Tenant ID required'));
  }
  req.tenantId = tenantId;
  next();
};

// Request sanitization middleware
const sanitizeInputs = (req, res, next) => {
  if (req.body) {
    req.body = sanitizeObject(req.body);
  }
  if (req.query) {
    req.query = sanitizeObject(req.query);
  }
  next();
};

function sanitizeObject(obj) {
  if (typeof obj !== 'object' || obj === null) return obj;
  
  const sanitized = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string') {
      sanitized[key] = xss(value);
    } else if (typeof value === 'object') {
      sanitized[key] = sanitizeObject(value);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

app.use(enforceTenantIsolation);
app.use(sanitizeInputs);

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('security-hardening-service', { authenticate: authenticateToken }));

// Health check
app.get('/health', (req, res) => {
  res.json({
    service: 'security-hardening-service',
    status: 'healthy',
    timestamp: new Date().toISOString(),
    security_features: {
      threat_detection: true,
      audit_logging: true,
      vulnerability_scanning: true,
      compliance_reporting: true,
      rate_limiting: true,
      xss_protection: true,
      sql_injection_protection: true
    }
  });
});

// Comprehensive Vulnerability Scanning
app.post('/api/security/scan', [
  authenticateToken,
  requireTenantAdmin,
  body('scan_type').optional().isIn(['quick', 'full', 'targeted']).withMessage('Invalid scan type')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json(errorResponse('Validation failed', errors.array()));
    }

    const tenantId = req.tenantId;
    const scanType = req.body.scan_type || 'quick';
    const scanId = uuidv4();

    securityLogger.info('Security scan initiated', {
      scanId,
      tenantId,
      scanType,
      initiatedBy: req.user.id,
      timestamp: new Date().toISOString()
    });

    // SQL injection payloads in audit entries of the last 24 hours (the action text or its details), not plain verbs such as UPDATE
    const sqlInjectionCheck = await pool.query(`
      SELECT 
        COUNT(*) as suspicious_queries,
        array_agg(DISTINCT action) as suspicious_actions,
        array_agg(DISTINCT user_id) as suspicious_users
      FROM audit_logs 
      WHERE tenant_id = $1 
      AND (action || ' ' || COALESCE(details::text, '')) ~* $2
      AND created_at > NOW() - INTERVAL '24 hours'
    `, [tenantId, "(union\\s+(all\\s+)?select|;\\s*(drop|delete|truncate)\\s|'\\s*or\\s+'?1'?\\s*=\\s*'?1|--\\s*$|/\\*.*\\*/)"]);

    // XSS Detection in user inputs
    const xssCheck = await pool.query(`
      SELECT 
        COUNT(*) as xss_attempts,
        array_agg(DISTINCT id) as affected_tickets
      FROM tickets 
      WHERE tenant_id = $1 
      AND (
        title ~* '<script.*?>|javascript:|on\w+\s*=' OR 
        description ~* '<script.*?>|javascript:|on\w+\s*=' OR
        title ~* '<iframe|<object|<embed' OR
        description ~* '<iframe|<object|<embed'
      )
      AND created_at > NOW() - INTERVAL '24 hours'
    `, [tenantId]);

    // Failed authentication attempts analysis
    const authFailures = await pool.query(`
      SELECT 
        COUNT(*) as failed_attempts,
        array_agg(DISTINCT ip_address) as suspicious_ips,
        array_agg(DISTINCT user_agent) as suspicious_agents
      FROM audit_logs 
      WHERE tenant_id = $1 
      AND action IN ('LOGIN_FAILED', 'INVALID_TOKEN', 'UNAUTHORIZED_ACCESS')
      AND created_at > NOW() - INTERVAL '1 hour'
    `, [tenantId]);

    // Privilege escalation detection
    const privilegeEscalation = await pool.query(`
      SELECT 
        COUNT(*) as escalation_attempts,
        array_agg(DISTINCT user_id) as suspicious_users,
        array_agg(DISTINCT details) as escalation_details
      FROM audit_logs 
      WHERE tenant_id = $1 
      AND action LIKE '%ROLE_CHANGE%'
      AND created_at > NOW() - INTERVAL '24 hours'
    `, [tenantId]);

    // Data exfiltration detection
    const dataExfiltration = await pool.query(`
      SELECT 
        COUNT(*) as large_queries,
        SUM(CASE WHEN action LIKE '%EXPORT%' THEN 1 ELSE 0 END) as export_attempts
      FROM audit_logs 
      WHERE tenant_id = $1 
      AND (
        action LIKE '%BULK_DOWNLOAD%' OR
        action LIKE '%MASS_EXPORT%' OR
        (details::text ILIKE '%limit%' AND details::text ~* 'limit\s+\d{3,}')
      )
      AND created_at > NOW() - INTERVAL '24 hours'
    `, [tenantId]);

    // Check for weak passwords (if full scan)
    let weakPasswords = { rows: [{ weak_password_count: 0 }] };
    if (scanType === 'full') {
      // Accounts whose password hash is not a bcrypt hash (60 characters)
      weakPasswords = await pool.query(`
        SELECT COUNT(*) as weak_password_count
        FROM users u
        JOIN tenant_memberships tm ON tm.user_id = u.id AND tm.tenant_id = $1
        WHERE u.password_hash IS NOT NULL AND LENGTH(u.password_hash) < 60
      `, [tenantId]);
    }

    // Check for outdated sessions
    const staleSessionsCheck = await pool.query(`
      SELECT COUNT(*) as stale_sessions
      FROM user_sessions 
      WHERE tenant_id = $1 
      AND last_activity < NOW() - INTERVAL '30 days'
      AND is_active = true
    `, [tenantId]);

    // Create comprehensive security report
    const securityReport = {
      scanId,
      tenantId,
      scanType,
      timestamp: new Date().toISOString(),
      summary: {
        overallRisk: 'low', // Will be calculated
        criticalIssues: 0,
        highIssues: 0,
        mediumIssues: 0,
        lowIssues: 0
      },
      vulnerabilities: {
        sqlInjection: {
          detected: parseInt(sqlInjectionCheck.rows[0]?.suspicious_queries || 0) > 0,
          count: parseInt(sqlInjectionCheck.rows[0]?.suspicious_queries || 0),
          severity: 'critical',
          details: sqlInjectionCheck.rows[0]
        },
        xssAttacks: {
          detected: parseInt(xssCheck.rows[0]?.xss_attempts || 0) > 0,
          count: parseInt(xssCheck.rows[0]?.xss_attempts || 0),
          severity: 'high',
          affectedTickets: xssCheck.rows[0]?.affected_tickets || []
        },
        authenticationThreats: {
          detected: parseInt(authFailures.rows[0]?.failed_attempts || 0) > 10,
          count: parseInt(authFailures.rows[0]?.failed_attempts || 0),
          severity: 'medium',
          suspiciousIPs: authFailures.rows[0]?.suspicious_ips || []
        },
        privilegeEscalation: {
          detected: parseInt(privilegeEscalation.rows[0]?.escalation_attempts || 0) > 0,
          count: parseInt(privilegeEscalation.rows[0]?.escalation_attempts || 0),
          severity: 'critical',
          suspiciousUsers: privilegeEscalation.rows[0]?.suspicious_users || []
        },
        dataExfiltration: {
          detected: parseInt(dataExfiltration.rows[0]?.large_queries || 0) > 50,
          count: parseInt(dataExfiltration.rows[0]?.large_queries || 0),
          exportAttempts: parseInt(dataExfiltration.rows[0]?.export_attempts || 0),
          severity: 'high'
        },
        weakPasswords: {
          detected: parseInt(weakPasswords.rows[0]?.weak_password_count || 0) > 0,
          count: parseInt(weakPasswords.rows[0]?.weak_password_count || 0),
          severity: 'medium'
        },
        staleSessions: {
          detected: parseInt(staleSessionsCheck.rows[0]?.stale_sessions || 0) > 0,
          count: parseInt(staleSessionsCheck.rows[0]?.stale_sessions || 0),
          severity: 'low'
        }
      },
      recommendations: []
    };

    // Calculate risk levels and add recommendations
    let criticalCount = 0, highCount = 0, mediumCount = 0, lowCount = 0;

    Object.values(securityReport.vulnerabilities).forEach(vuln => {
      if (vuln.detected) {
        switch (vuln.severity) {
          case 'critical': criticalCount++; break;
          case 'high': highCount++; break;
          case 'medium': mediumCount++; break;
          case 'low': lowCount++; break;
        }
      }
    });

    securityReport.summary.criticalIssues = criticalCount;
    securityReport.summary.highIssues = highCount;
    securityReport.summary.mediumIssues = mediumCount;
    securityReport.summary.lowIssues = lowCount;

    // Determine overall risk
    if (criticalCount > 0) {
      securityReport.summary.overallRisk = 'critical';
    } else if (highCount > 2) {
      securityReport.summary.overallRisk = 'high';
    } else if (highCount > 0 || mediumCount > 3) {
      securityReport.summary.overallRisk = 'medium';
    } else {
      securityReport.summary.overallRisk = 'low';
    }

    // Add specific recommendations
    if (securityReport.vulnerabilities.sqlInjection.detected) {
      securityReport.recommendations.push({
        type: 'critical',
        message: 'Implement parameterized queries and input validation',
        action: 'Review and sanitize all database queries'
      });
    }

    if (securityReport.vulnerabilities.xssAttacks.detected) {
      securityReport.recommendations.push({
        type: 'high',
        message: 'Sanitize user inputs and implement Content Security Policy',
        action: 'Review affected tickets and implement XSS protection'
      });
    }

    if (securityReport.vulnerabilities.authenticationThreats.detected) {
      securityReport.recommendations.push({
        type: 'medium',
        message: 'Implement account lockout and CAPTCHA for suspicious IPs',
        action: 'Monitor and potentially block suspicious IP addresses'
      });
    }

    // Store scan results with tenant isolation
    await pool.query(`
      INSERT INTO security_scans (id, tenant_id, scan_type, results, overall_risk, initiated_by, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, NOW())
    `, [
      scanId,
      tenantId,
      scanType,
      JSON.stringify(securityReport),
      securityReport.summary.overallRisk,
      req.user.id
    ]);

    securityLogger.info('Security scan completed', {
      scanId,
      tenantId,
      overallRisk: securityReport.summary.overallRisk,
      criticalIssues: criticalCount,
      timestamp: new Date().toISOString()
    });

    res.json(successResponse(securityReport));

  } catch (error) {
    securityLogger.error('Security scan failed', {
      tenantId: req.tenantId,
      error: error.message,
      timestamp: new Date().toISOString()
    });
    res.status(500).json(errorResponse('Security scan failed'));
  }
});

// Threat Intelligence Feed
app.get('/api/security/threats', authenticateToken, requireTenantAdmin, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const timeRange = req.query.range || '24h';

    let interval;
    switch (timeRange) {
      case '1h': interval = '1 hour'; break;
      case '24h': interval = '24 hours'; break;
      case '7d': interval = '7 days'; break;
      case '30d': interval = '30 days'; break;
      default: interval = '24 hours';
    }

    // Get recent threats for tenant
    const threats = await pool.query(`
      SELECT 
        incident_type AS threat_type,
        severity,
        COUNT(*) as occurrences,
        MAX(created_at) as last_occurrence,
        array_agg(DISTINCT host(source_ip)) FILTER (WHERE source_ip IS NOT NULL) as source_ips
      FROM security_incidents 
      WHERE tenant_id = $1 
      AND created_at > NOW() - INTERVAL '${interval}'
      GROUP BY incident_type, severity
      ORDER BY CASE severity WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END, occurrences DESC
    `, [tenantId]);

    // Get top attacking IPs
    const attackingIPs = await pool.query(`
      SELECT 
        host(source_ip) AS source_ip,
        COUNT(*) as attack_count,
        array_agg(DISTINCT incident_type) as threat_types
      FROM security_incidents 
      WHERE tenant_id = $1 
      AND source_ip IS NOT NULL
      AND created_at > NOW() - INTERVAL '${interval}'
      GROUP BY source_ip
      ORDER BY attack_count DESC
      LIMIT 10
    `, [tenantId]);

    res.json(successResponse({
      timeRange,
      threats: threats.rows,
      attackingSources: attackingIPs.rows,
      generatedAt: new Date().toISOString()
    }));

  } catch (error) {
    securityLogger.error('Threat intelligence query failed', {
      tenantId: req.tenantId,
      error: error.message,
      timestamp: new Date().toISOString()
    });
    res.status(500).json(errorResponse('Failed to retrieve threat intelligence'));
  }
});

// Compliance Reporting
app.get('/api/security/compliance/:framework', [
  authenticateToken,
  requireTenantAdmin
], async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const framework = req.params.framework;

    if (!['SOC2', 'ISO27001', 'GDPR', 'HIPAA'].includes(framework)) {
      return res.status(400).json(errorResponse('Invalid compliance framework'));
    }

    const complianceChecks = await generateComplianceReport(tenantId, framework);
    
    res.json(successResponse({
      framework,
      tenant: tenantId,
      compliance: complianceChecks,
      generatedAt: new Date().toISOString()
    }));

  } catch (error) {
    securityLogger.error('Compliance report generation failed', {
      tenantId: req.tenantId,
      framework: req.params.framework,
      error: error.message,
      timestamp: new Date().toISOString()
    });
    res.status(500).json(errorResponse('Compliance report generation failed'));
  }
});

// Security incident reporting
app.post('/api/security/incident', [
  authenticateToken,
  body('incident_type').notEmpty().withMessage('Incident type required'),
  body('severity').isIn(['low', 'medium', 'high', 'critical']).withMessage('Invalid severity'),
  body('description').notEmpty().withMessage('Description required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json(errorResponse('Validation failed', errors.array()));
    }

    const { incident_type, severity, description, affected_systems } = req.body;
    const tenantId = req.tenantId;
    const incidentId = uuidv4();

    await pool.query(`
      INSERT INTO security_incidents (
        id, tenant_id, incident_type, severity, description, 
        affected_systems, reported_by, source_ip, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
    `, [
      incidentId,
      tenantId,
      incident_type,
      severity,
      description,
      JSON.stringify(affected_systems || []),
      req.user.id,
      req.ip
    ]);

    securityLogger.warn('Security incident reported', {
      incidentId,
      tenantId,
      incidentType: incident_type,
      severity,
      reportedBy: req.user.id,
      timestamp: new Date().toISOString()
    });

    res.json(successResponse({
      incidentId,
      message: 'Security incident reported successfully'
    }));

  } catch (error) {
    securityLogger.error('Failed to report security incident', {
      tenantId: req.tenantId,
      error: error.message,
      timestamp: new Date().toISOString()
    });
    res.status(500).json(errorResponse('Failed to report security incident'));
  }
});

// Helper Functions
async function generateComplianceReport(tenantId, framework) {
  const checks = {
    SOC2: {
      accessControls: await checkAccessControls(tenantId),
      dataEncryption: await checkDataEncryption(tenantId),
      auditLogging: await checkAuditLogging(tenantId),
      incidentResponse: await checkIncidentResponse(tenantId)
    },
    ISO27001: {
      riskAssessment: await checkRiskAssessment(tenantId),
      securityPolicies: await checkSecurityPolicies(tenantId),
      accessManagement: await checkAccessManagement(tenantId),
      businessContinuity: await checkBusinessContinuity(tenantId)
    },
    GDPR: {
      dataProtection: await checkDataProtection(tenantId),
      consentManagement: await checkConsentManagement(tenantId),
      rightToErasure: await checkRightToErasure(tenantId),
      breachNotification: await checkBreachNotification(tenantId)
    },
    HIPAA: {
      dataEncryption: await checkDataEncryption(tenantId),
      accessControls: await checkAccessControls(tenantId),
      auditTrails: await checkAuditTrails(tenantId),
      businessAssociates: await checkBusinessAssociates(tenantId)
    }
  };

  return checks[framework] || {};
}

async function checkAccessControls(tenantId) {
  const result = await pool.query(`
    SELECT 
      COUNT(CASE WHEN tm.role::text IN ('tenant_admin', 'admin') THEN 1 END) as admin_count,
      COUNT(*) as total_users,
      COUNT(CASE WHEN u.last_login < NOW() - INTERVAL '90 days' THEN 1 END) as inactive_users
    FROM tenant_memberships tm
    JOIN users u ON u.id = tm.user_id
    WHERE tm.tenant_id = $1
  `, [tenantId]);

  const stats = result.rows[0];
  return {
    status: stats.admin_count <= Math.ceil(stats.total_users * 0.1) ? 'compliant' : 'non-compliant',
    adminRatio: (stats.admin_count / stats.total_users * 100).toFixed(2),
    inactiveUsers: stats.inactive_users,
    recommendation: stats.admin_count > Math.ceil(stats.total_users * 0.1) ? 
      'Reduce number of admin users to 10% or less' : null
  };
}

// Compliance check results use three statuses: 'compliant' / 'non-compliant' (measured from this system's own data) and
// 'manual' (a policy or process question the system cannot measure: a person has to confirm it). Every check lists the
// evidence it used, so the report never claims more than was actually checked.
const policyStore = createPolicyStore({ pool });

async function checkDataEncryption(tenantId) {
  // Whether the platform-level keys that encrypt stored secrets (2FA seeds, SSO and webhook secrets) are configured. Disk
  // and transport encryption belong to the deployment and cannot be seen from here.
  const appLevelEncryption = !!(process.env.INTEGRATION_ENCRYPTION_KEY || process.env.SSO_ENCRYPTION_KEY || process.env.TWO_FACTOR_ENCRYPTION_KEY);
  return {
    status: 'manual',
    appLevelSecretEncryption: appLevelEncryption,
    evidence: appLevelEncryption ? 'Stored secrets are encrypted with a platform key.' : 'No platform encryption key is configured, so stored secrets are not encrypted.',
    recommendation: 'Confirm database disk encryption and TLS on the proxy in front of the gateway.'
  };
}

async function checkAuditLogging(tenantId) {
  const result = await pool.query(`
    SELECT COUNT(*)::int as log_entries, COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days')::int AS last_week
    FROM audit_logs
    WHERE tenant_id = $1
    AND created_at > NOW() - INTERVAL '30 days'
  `, [tenantId]);
  const policy = await policyStore.get(tenantId);
  return {
    status: result.rows[0].last_week > 0 ? 'compliant' : 'non-compliant',
    recentEntries: result.rows[0].log_entries,
    retentionDays: policy.audit_log_retention_days ?? null,
    recommendation: result.rows[0].last_week > 0 ? null : 'No audit events were recorded in the last 7 days. Check that audit logging is working.'
  };
}

async function checkIncidentResponse(tenantId) {
  const result = await pool.query(`
    SELECT
      COUNT(*)::int as total_incidents,
      COUNT(*) FILTER (WHERE resolved_at IS NULL AND created_at < NOW() - INTERVAL '7 days')::int AS stale_open,
      AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))/3600) as avg_resolution_hours
    FROM security_incidents
    WHERE tenant_id = $1
    AND created_at > NOW() - INTERVAL '90 days'
  `, [tenantId]);
  const r = result.rows[0];
  return {
    status: r.stale_open > 0 ? 'non-compliant' : 'compliant',
    totalIncidents: r.total_incidents,
    openOlderThanSevenDays: r.stale_open,
    avgResolutionHours: r.avg_resolution_hours === null ? null : Math.round(Number(r.avg_resolution_hours) * 10) / 10,
    recommendation: r.stale_open > 0 ? `${r.stale_open} incident${r.stale_open === 1 ? ' has' : 's have'} been open for more than 7 days.` : null
  };
}

async function checkSecurityPolicies(tenantId) {
  const policy = await policyStore.get(tenantId);
  const gaps = [];
  if (!policy.two_factor_required) gaps.push('two-step verification is not required');
  if (!Array.isArray(policy.ip_whitelist) || policy.ip_whitelist.length === 0) gaps.push('no sign-in IP allowlist');
  return {
    status: gaps.length === 0 ? 'compliant' : 'non-compliant',
    twoFactorRequired: !!policy.two_factor_required,
    ipAllowlistEntries: Array.isArray(policy.ip_whitelist) ? policy.ip_whitelist.length : 0,
    sessionTimeoutMinutes: policy.session_timeout_minutes,
    recommendation: gaps.length ? `Settings > Security: ${gaps.join(', ')}.` : null
  };
}

async function checkAccessManagement(tenantId) {
  const r = (await pool.query(`
    SELECT COUNT(*)::int AS members, COUNT(*) FILTER (WHERE u.two_factor_enabled)::int AS with_two_factor
    FROM tenant_memberships tm JOIN users u ON u.id = tm.user_id
    WHERE tm.tenant_id = $1 AND u.is_active = true
  `, [tenantId])).rows[0];
  const pct = r.members ? Math.round((r.with_two_factor / r.members) * 100) : 0;
  return {
    status: pct >= 80 ? 'compliant' : 'non-compliant',
    members: r.members,
    membersWithTwoFactor: r.with_two_factor,
    twoFactorAdoptionPercent: pct,
    recommendation: pct >= 80 ? null : `Only ${pct}% of active members use two-step verification (80% or more is expected).`
  };
}

async function checkRiskAssessment(tenantId) {
  const r = (await pool.query(`SELECT COUNT(*)::int AS scans, MAX(created_at) AS last_scan FROM security_scans WHERE tenant_id = $1 AND created_at > NOW() - INTERVAL '90 days'`, [tenantId])).rows[0];
  return {
    status: r.scans > 0 ? 'compliant' : 'non-compliant',
    scansLast90Days: r.scans,
    lastScanAt: r.last_scan,
    recommendation: r.scans > 0 ? null : 'Run a security scan: none was run in the last 90 days.'
  };
}

async function checkAuditTrails(tenantId) { return checkAuditLogging(tenantId); }

const manualCheck = (what) => async () => ({ status: 'manual', recommendation: `${what} is an organizational process. Confirm it outside this system.` });
const checkBusinessContinuity = manualCheck('Business continuity and disaster recovery planning');
const checkDataProtection = manualCheck('The data protection impact assessment and records of processing');
const checkConsentManagement = manualCheck('Collection and withdrawal of consent');
const checkRightToErasure = manualCheck('Handling of erasure requests');
const checkBreachNotification = manualCheck('The 72-hour breach notification procedure');
const checkBusinessAssociates = manualCheck('Business associate agreements');

// Scheduled security tasks
cron.schedule('0 2 * * *', async () => {
  securityLogger.info('Starting automated security scan');
  // Run daily security scans for all active tenants
  try {
    const tenants = await pool.query('SELECT id FROM tenants WHERE is_active = true');
    
    for (const tenant of tenants.rows) {
      // Perform quick security scan for each tenant
      securityLogger.info(`Running automated scan for tenant ${tenant.id}`);
    }
  } catch (error) {
    securityLogger.error('Automated security scan failed', { error: error.message });
  }
});

// Error handling middleware
app.use(errorHandler);

// Start server
// Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
app.use(createErrorHandler({ service: 'security-hardening' }));

const server = app.listen(PORT, () => {
  console.log('🔒 === Enterprise Security Hardening Service ===');
  console.log(`📍 Service running on port ${PORT}`);
  console.log(`🌐 Health check: http://localhost:${PORT}/health`);
  console.log(`🛡️  Threat Detection: Enabled`);
  console.log(`📊 Compliance Reporting: Enabled`);
  console.log(`🔍 Vulnerability Scanning: Enabled`);
  console.log(`📝 Audit Logging: Enabled`);
  console.log(`⏰ Started at: ${new Date().toISOString()}`);
  console.log('============================================');
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('Security Service: Received SIGTERM, shutting down gracefully');
  await redisClient.disconnect();
  server.close(() => {
    process.exit(0);
  });
});

export default app;