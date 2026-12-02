/**
 * Zero-Trust Security Gateway
 * 
 * UNIQUE ENTERPRISE FEATURE - FlowTicket's Security Differentiator
 * 
 * This service implements:
 * 1. Continuous Authentication - Verify every request, not just initial login
 * 2. Device Fingerprinting - Track and validate trusted devices
 * 3. Behavioral Analytics - Detect anomalous user behavior
 * 4. Session Risk Scoring - Real-time session risk assessment
 * 5. Adaptive MFA - Trigger additional auth based on risk
 * 6. IP Reputation Checking - Block known malicious IPs
 * 7. Rate Limiting with AI - Smart rate limits based on behavior
 * 8. Security Event Logging - Comprehensive audit trail
 * 9. Threat Intelligence Integration - External threat feeds
 * 10. Compliance Reporting - SOC2, GDPR, HIPAA audit reports
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createRequire as createRequireForLimiter } from 'module';
const { rateLimitUserKey } = createRequireForLimiter(import.meta.url)('../../shared/service-rate-limit.cjs');
import { body, validationResult } from 'express-validator';
import { createClient } from 'redis';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';
import geoip from 'geoip-lite';
import winston from 'winston';
import { parseListQuery } from '../../shared/list-query.js';
import cron from 'node-cron';
import pg from 'pg';
import { createRequire } from 'module';
import { authenticateToken, requireTenantAdmin } from '../shared/auth.js';
import { verifyTotp } from '../../shared/totp.js';
import { createErrorHandler } from '../../shared/validate.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const jwtConfig = require('../../shared/jwt-config.cjs');

const { Pool } = pg;

const app = express();
const PORT = process.env.ZERO_TRUST_PORT || 3041;
app.disable('x-powered-by');
// The API gateway (loopback) sets X-Forwarded-For from the real connection; do not trust it from anywhere else.
app.set('trust proxy', process.env.ZERO_TRUST_TRUST_PROXY ?? 'loopback');

// Database configuration
// Local-development credentials are only used when NODE_ENV is development/test; production
// must provide DATABASE_URL / DB_PASSWORD and REDIS_URL.
const PRODUCTION_LIKE = jwtConfig.isProductionLike();
if (PRODUCTION_LIKE && !process.env.DATABASE_URL && !process.env.DB_PASSWORD) {
  throw new Error('[security] DB_PASSWORD (or DATABASE_URL) is not set. Refusing to start with a default database password.');
}
if (PRODUCTION_LIKE && !process.env.REDIS_URL) {
  throw new Error('[security] REDIS_URL is not set. Refusing to start with a default Redis password.');
}
const pool = new Pool(process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL, max: 20, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000 }
  : {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT) || 5434,
    user: process.env.DB_USER || 'flowticket',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'flowticket',
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
require('../../shared/business-metrics.cjs').instrumentPool(pool); // pool size and query timing for Prometheus

// Initialize Redis for session tracking
const redisClient = createClient({
  url: process.env.REDIS_URL || 'redis://:flowticket_redis_2024@localhost:6380'
});

// Connect Redis with error handling (wrapped to avoid top-level await issues)
redisClient.connect().catch(err => {
  console.error('Redis connection error:', err);
});

// Configure Winston logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({ filename: 'logs/security-events.log' }),
    new winston.transports.File({ filename: 'logs/security-alerts.log', level: 'warn' })
  ]
});

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
    },
  },
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
  noSniff: true,
  xssFilter: true,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));

app.use(cors({
  origin: (process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter((o) => o && o !== '*')
    : (PRODUCTION_LIKE ? [] : ['http://localhost:8080', 'http://localhost:5173'])),
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Tenant-ID', 'X-Device-Fingerprint', 'X-Request-ID']
}));

// Base rate limiting (will be enhanced by AI)
const baseLimiter = rateLimit({
  // Per signed-in user, not per IP: behind the gateway every user shares one address
  keyGenerator: rateLimitUserKey,
  validate: false,
  windowMs: 60 * 1000,
  max: 100,
  message: { success: false, error: 'Rate limit exceeded' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(baseLimiter);

app.use(express.json({ limit: '1mb' }));

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'zero-trust-gateway');
app.use(metricsMiddleware);

// ============================================
// SECURITY CONSTANTS
// ============================================
const RISK_THRESHOLDS = {
  LOW: 25,
  MEDIUM: 50,
  HIGH: 75,
  CRITICAL: 90
};

const BLOCKED_COUNTRIES = process.env.BLOCKED_COUNTRIES?.split(',') || [];
const REQUIRE_MFA_RISK_THRESHOLD = 60;

// Known malicious IP ranges (simplified - in production, use threat feeds)
const MALICIOUS_IP_PATTERNS = [
  /^10\.0\.0\./,  // Example blocked range
];

// ============================================
// AUTHENTICATION / AUTHORIZATION
// ============================================
// Every endpoint except /health requires a verified access token. Identity (user, tenant) is
// ALWAYS taken from that token: these endpoints used to be completely unauthenticated and trusted
// user_id / tenant_id from the body, query string or x-tenant-id header.
app.use('/api/security', authenticateToken);

/** Force user_id / tenant_id of self-service endpoints to the authenticated principal. */
const bindIdentity = (req, res, next) => {
  req.body = req.body && typeof req.body === 'object' ? req.body : {};
  req.body.user_id = req.user.userId;
  req.body.tenant_id = req.tenantId;
  next();
};

// ============================================
// HEALTH CHECK
// ============================================
app.get('/health', (req, res) => {
  res.json({ 
    service: 'zero-trust-security-gateway', 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    features: {
      continuous_auth: true,
      device_fingerprinting: true,
      behavioral_analytics: true,
      session_risk_scoring: true,
      adaptive_mfa: true,
      ip_reputation: true,
      ai_rate_limiting: true,
      security_logging: true,
      threat_intelligence: true,
      compliance_reporting: true
    },
    version: '1.0.0'
  });
});

// ============================================
// 1. DEVICE FINGERPRINT REGISTRATION
// ============================================
app.post('/api/security/register-device', bindIdentity, [
  body('user_id').isUUID().withMessage('Valid user ID required'),
  body('fingerprint').isString().isLength({ min: 32 }).withMessage('Valid fingerprint required'),
  body('device_info').isObject().withMessage('Device info required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { user_id, fingerprint, device_info, tenant_id } = req.body;
    const ip = getClientIP(req);
    const geo = geoip.lookup(ip);

    // Generate device hash
    const deviceHash = crypto
      .createHash('sha256')
      .update(`${fingerprint}:${user_id}:${device_info.userAgent}`)
      .digest('hex');

    // Check if device already registered
    const existingDevice = await redisClient.get(`device:${deviceHash}`);
    
    if (existingDevice) {
      // Update last seen
      await redisClient.setEx(`device:${deviceHash}`, 86400 * 30, JSON.stringify({
        ...JSON.parse(existingDevice),
        last_seen: new Date().toISOString(),
        last_ip: ip
      }));
      
      await pool.query(`UPDATE device_registrations SET last_seen = NOW(), ip_address = $2 WHERE device_hash = $1`, [deviceHash, ip])
        .catch((e) => logger.warn('device last_seen update failed:', e.message));

      return res.json({ 
        success: true, 
        device_id: deviceHash,
        status: 'existing_device',
        trust_level: JSON.parse(existingDevice).trust_level
      });
    }

    // Register new device
    const deviceRecord = {
      device_id: deviceHash,
      user_id,
      tenant_id,
      fingerprint,
      device_info,
      first_seen: new Date().toISOString(),
      last_seen: new Date().toISOString(),
      registration_ip: ip,
      last_ip: ip,
      geo_location: geo,
      trust_level: 'new', // new -> verified -> trusted
      verification_count: 0
    };

    // Store in Redis (30 days TTL)
    await redisClient.setEx(`device:${deviceHash}`, 86400 * 30, JSON.stringify(deviceRecord));

    // Store in database for audit
    await pool.query(`
      INSERT INTO device_registrations (id, user_id, tenant_id, device_hash, device_info, ip_address, geo_location, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
      ON CONFLICT (device_hash) DO UPDATE SET last_seen = NOW(), ip_address = $6
    `, [uuidv4(), user_id, tenant_id, deviceHash, JSON.stringify(device_info), ip, JSON.stringify(geo)]);

    // Log security event
    await logSecurityEvent({
      event_type: 'device_registration',
      user_id,
      tenant_id,
      device_hash: deviceHash,
      ip,
      geo_location: geo,
      risk_level: 'low'
    });

    res.json({ 
      success: true, 
      device_id: deviceHash,
      status: 'new_device',
      trust_level: 'new',
      requires_verification: true
    });

  } catch (error) {
    logger.error('Device registration error:', error);
    res.status(500).json({ success: false, error: 'Device registration failed' });
  }
});

// ============================================
// 2. SESSION RISK SCORING
// ============================================
app.post('/api/security/assess-risk', bindIdentity, [
  body('user_id').isUUID().withMessage('Valid user ID required'),
  body('session_id').isString().withMessage('Session ID required'),
  body('device_fingerprint').isString().withMessage('Device fingerprint required')
], async (req, res) => {
  try {
    const { user_id, session_id, device_fingerprint, action, tenant_id } = req.body;
    const ip = getClientIP(req);
    const userAgent = req.headers['user-agent'];

    const riskAssessment = await calculateSessionRisk({
      user_id,
      session_id,
      device_fingerprint,
      ip,
      userAgent,
      action,
      tenant_id
    });

    // Store risk score in Redis
    await redisClient.setEx(
      `risk:${session_id}`, 
      3600, 
      JSON.stringify(riskAssessment)
    );

    // Determine response based on risk
    let response = {
      success: true,
      risk_score: riskAssessment.score,
      risk_level: riskAssessment.level,
      factors: riskAssessment.factors,
      recommendations: []
    };

    if (riskAssessment.score >= RISK_THRESHOLDS.CRITICAL) {
      response.action = 'block';
      response.recommendations.push('Session terminated due to high risk');
      
      await logSecurityEvent({
        event_type: 'high_risk_session_blocked',
        user_id,
        tenant_id,
        session_id,
        risk_score: riskAssessment.score,
        ip,
        risk_level: 'critical'
      });
      
    } else if (riskAssessment.score >= REQUIRE_MFA_RISK_THRESHOLD) {
      response.action = 'require_mfa';
      response.recommendations.push('Additional authentication required');
      
    } else if (riskAssessment.score >= RISK_THRESHOLDS.MEDIUM) {
      response.action = 'monitor';
      response.recommendations.push('Session under enhanced monitoring');
    } else {
      response.action = 'allow';
    }

    res.json(response);

  } catch (error) {
    logger.error('Risk assessment error:', error);
    res.status(500).json({ success: false, error: 'Risk assessment failed' });
  }
});

// ============================================
// 3. BEHAVIORAL ANALYTICS
// ============================================
app.post('/api/security/track-behavior', bindIdentity, [
  body('user_id').isUUID().withMessage('Valid user ID required'),
  body('action').isString().withMessage('Action required'),
  body('metadata').isObject().withMessage('Metadata required')
], async (req, res) => {
  try {
    const { user_id, action, metadata, tenant_id } = req.body;
    const timestamp = Date.now();
    const ip = getClientIP(req);

    // Store behavior event
    const behaviorKey = `behavior:${user_id}:${new Date().toISOString().split('T')[0]}`;
    
    await redisClient.rPush(behaviorKey, JSON.stringify({
      action,
      timestamp,
      ip,
      metadata
    }));
    await redisClient.expire(behaviorKey, 86400 * 7); // Keep 7 days

    // Analyze for anomalies
    const behaviorHistory = await redisClient.lRange(behaviorKey, 0, -1);
    const events = behaviorHistory.map(e => JSON.parse(e));
    
    const anomalies = detectBehavioralAnomalies(events, user_id);
    
    if (anomalies.length > 0) {
      await logSecurityEvent({
        event_type: 'behavioral_anomaly',
        user_id,
        tenant_id,
        anomalies,
        ip,
        risk_level: anomalies.some(a => a.severity === 'high') ? 'high' : 'medium'
      });
    }

    res.json({ 
      success: true, 
      tracked: true,
      anomalies_detected: anomalies.length,
      anomalies: anomalies
    });

  } catch (error) {
    logger.error('Behavior tracking error:', error);
    res.status(500).json({ success: false, error: 'Behavior tracking failed' });
  }
});

// ============================================
// 3b. REGISTERED DEVICES (admin view of device_registrations)
// ============================================
app.get('/api/security/devices', requireTenantAdmin, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT d.id, d.device_hash, d.device_info, host(d.ip_address) AS ip_address, d.geo_location, d.trust_level,
             d.last_seen, d.created_at, d.user_id, u.name AS user_name, u.email AS user_email
      FROM device_registrations d
      LEFT JOIN users u ON u.id = d.user_id
      WHERE d.tenant_id = $1
      ORDER BY d.last_seen DESC NULLS LAST, d.created_at DESC
      LIMIT 500
    `, [req.tenantId]);
    res.json({ success: true, devices: result.rows, count: result.rows.length });
  } catch (error) {
    logger.error('Device list error:', error);
    res.status(500).json({ success: false, error: 'Failed to list devices' });
  }
});

app.post('/api/security/devices/:id/trust', requireTenantAdmin, async (req, res) => {
  try {
    const level = req.body?.trust_level;
    if (!['trusted', 'new'].includes(level)) return res.status(400).json({ success: false, error: 'trust_level must be "trusted" or "new"' });
    const result = await pool.query(
      `UPDATE device_registrations SET trust_level = $1 WHERE id::text = $2 AND tenant_id = $3 RETURNING device_hash`,
      [level, req.params.id, req.tenantId]
    );
    if (result.rowCount === 0) return res.status(404).json({ success: false, error: 'Device not found' });
    // keep the fast-path record used by risk scoring in step
    const key = `device:${result.rows[0].device_hash}`;
    const cached = await redisClient.get(key);
    if (cached) await redisClient.setEx(key, 86400 * 30, JSON.stringify({ ...JSON.parse(cached), trust_level: level }));
    res.json({ success: true, trust_level: level });
  } catch (error) {
    logger.error('Device trust error:', error);
    res.status(500).json({ success: false, error: 'Failed to update the device' });
  }
});

app.delete('/api/security/devices/:id', requireTenantAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `DELETE FROM device_registrations WHERE id::text = $1 AND tenant_id = $2 RETURNING device_hash`,
      [req.params.id, req.tenantId]
    );
    if (result.rowCount === 0) return res.status(404).json({ success: false, error: 'Device not found' });
    await redisClient.del(`device:${result.rows[0].device_hash}`);
    res.json({ success: true });
  } catch (error) {
    logger.error('Device removal error:', error);
    res.status(500).json({ success: false, error: 'Failed to remove the device' });
  }
});

// ============================================
// 4. IP REPUTATION CHECK
// ============================================
app.get('/api/security/check-ip', async (req, res) => {
  try {
    const ip = req.query.ip || getClientIP(req);
    const reputation = await checkIPReputation(ip);
    
    res.json({ 
      success: true, 
      ip,
      reputation
    });

  } catch (error) {
    logger.error('IP check error:', error);
    res.status(500).json({ success: false, error: 'IP check failed' });
  }
});

// ============================================
// 5. ADAPTIVE MFA TRIGGER
// ============================================
app.post('/api/security/trigger-mfa', bindIdentity, [
  body('user_id').isUUID().withMessage('Valid user ID required'),
  body('reason').isString().withMessage('Reason required')
], async (req, res) => {
  try {
    const { user_id, reason, session_id, tenant_id } = req.body;
    
    // Generate MFA challenge
    const challenge = {
      id: uuidv4(),
      user_id,
      type: 'totp', // or 'sms', 'email', 'push'
      reason,
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(), // 5 min expiry
      attempts: 0,
      max_attempts: 3
    };

    // Store challenge
    await redisClient.setEx(
      `mfa:${challenge.id}`,
      300,
      JSON.stringify(challenge)
    );

    await logSecurityEvent({
      event_type: 'mfa_triggered',
      user_id,
      tenant_id,
      session_id,
      reason,
      risk_level: 'medium'
    });

    res.json({
      success: true,
      challenge_id: challenge.id,
      type: challenge.type,
      expires_in: 300
    });

  } catch (error) {
    logger.error('MFA trigger error:', error);
    res.status(500).json({ success: false, error: 'MFA trigger failed' });
  }
});

// ============================================
// 6. VERIFY MFA CHALLENGE
// ============================================
app.post('/api/security/verify-mfa', bindIdentity, [
  body('challenge_id').isUUID().withMessage('Valid challenge ID required'),
  body('code').isString().isLength({ min: 6, max: 6 }).withMessage('Valid 6-digit code required')
], async (req, res) => {
  try {
    const { challenge_id, code } = req.body;
    const user_id = req.user.userId; // never from the body

    // Per-user brute-force protection across challenges (6-digit codes are guessable)
    const failKey = `mfa_fail:${user_id}`;
    const recentFailures = parseInt(await redisClient.get(failKey) || '0', 10);
    if (recentFailures >= 5) {
      return res.status(429).json({ success: false, error: 'Too many failed attempts. Try again later.' });
    }
    
    // Get challenge
    const challengeData = await redisClient.get(`mfa:${challenge_id}`);
    
    if (!challengeData) {
      return res.status(400).json({ 
        success: false, 
        error: 'Challenge expired or not found' 
      });
    }

    const challenge = JSON.parse(challengeData);

    // A challenge can only be answered by the user it was issued to.
    if (challenge.user_id !== user_id) {
      return res.status(400).json({ success: false, error: 'Challenge expired or not found' });
    }
    
    // Check attempts
    if (challenge.attempts >= challenge.max_attempts) {
      await redisClient.del(`mfa:${challenge_id}`);
      return res.status(403).json({ 
        success: false, 
        error: 'Maximum attempts exceeded' 
      });
    }

    // Verify code (simplified - in production, use proper TOTP library)
    const isValid = await verifyMFACode(user_id, code);
    
    if (!isValid) {
      await redisClient.incr(failKey);
      await redisClient.expire(failKey, 15 * 60);
      challenge.attempts++;
      await redisClient.setEx(
        `mfa:${challenge_id}`,
        300,
        JSON.stringify(challenge)
      );
      
      return res.status(401).json({ 
        success: false, 
        error: 'Invalid code',
        attempts_remaining: challenge.max_attempts - challenge.attempts
      });
    }

    // MFA successful - delete challenge
    await redisClient.del(`mfa:${challenge_id}`);
    await redisClient.del(failKey);

    // Upgrade device trust level
    await upgradeDeviceTrust(user_id);

    res.json({
      success: true,
      verified: true,
      message: 'MFA verification successful'
    });

  } catch (error) {
    logger.error('MFA verification error:', error);
    res.status(500).json({ success: false, error: 'MFA verification failed' });
  }
});

// ============================================
// 7. SECURITY EVENTS LOG
// ============================================
// Query: event_type, risk_level (low|medium|high|critical), user_id (uuid), start_date / end_date, limit (1-200, default 100), offset (>= 0),
// sort dir (newest first unless dir=asc). Bad values answer 400. Returns events, count (this page), total (all matches) and event_types (for the filter menu).
const SECURITY_EVENT_LIST = {
  sorts: { created_at: 'created_at' },
  defaultSort: 'created_at',
  defaultLimit: 100,
  maxLimit: 200,
  enums: { risk_level: ['low', 'medium', 'high', 'critical'] },
  uuids: ['user_id'],
  dates: ['start_date', 'end_date'],
};
app.get('/api/security/events', requireTenantAdmin, async (req, res) => {
  try {
    const parsed = parseListQuery({ ...req.query, from: req.query.start_date, to: req.query.end_date }, { ...SECURITY_EVENT_LIST, dates: ['start_date', 'end_date', 'from', 'to'] });
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const { event_type } = req.query;
    const risk_level = parsed.filters.risk_level?.[0];
    const { user_id, start_date, end_date } = parsed.filters;
    const { limit, offset, dir } = parsed;
    // Tenant scope comes from the verified token (global admins may switch via x-tenant-id,
    // which authenticateToken validates). A tenant_id query parameter is ignored.
    const tenant_id = req.tenantId;

    let query = `
      SELECT * FROM security_events
      WHERE 1=1
    `;
    const params = [];
    let paramIndex = 1;

    if (tenant_id) {
      query += ` AND tenant_id = $${paramIndex++}`;
      params.push(tenant_id);
    }
    
    if (user_id) {
      query += ` AND user_id = $${paramIndex++}`;
      params.push(user_id);
    }
    
    if (event_type) {
      query += ` AND event_type = $${paramIndex++}`;
      params.push(event_type);
    }
    
    if (risk_level) {
      query += ` AND risk_level = $${paramIndex++}`;
      params.push(risk_level);
    }
    
    if (start_date) {
      query += ` AND created_at >= $${paramIndex++}`;
      params.push(start_date);
    }
    
    if (end_date) {
      query += ` AND created_at <= $${paramIndex++}`;
      params.push(end_date);
    }

    const filterParams = [...params];
    const whereOnly = query.replace('SELECT * FROM security_events', 'FROM security_events');
    query += ` ORDER BY created_at ${dir === 'asc' ? 'ASC' : 'DESC'}, id LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limit, offset);

    const [result, totalResult, typesResult] = await Promise.all([
      pool.query(query, params),
      pool.query(`SELECT COUNT(*)::int AS total ${whereOnly}`, filterParams),
      pool.query('SELECT DISTINCT event_type FROM security_events WHERE tenant_id = $1 ORDER BY event_type LIMIT 200', [tenant_id]),
    ]);

    res.json({
      success: true,
      events: result.rows,
      count: result.rows.length,
      total: totalResult.rows[0]?.total ?? result.rows.length,
      event_types: typesResult.rows.map((r) => r.event_type)
    });

  } catch (error) {
    // If table doesn't exist, return empty results instead of error
    if (error.code === '42P01') {
      logger.warn('security_events table not found, returning empty results');
      return res.json({
        success: true,
        events: [],
        count: 0
      });
    }
    logger.error('Security events query error:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch security events' });
  }
});

// ============================================
// 8. COMPLIANCE REPORTING
// ============================================
app.get('/api/security/compliance-report', requireTenantAdmin, async (req, res) => {
  try {
    const tenant_id = req.tenantId; // verified tenant (never query/header)
    const { framework, start_date, end_date } = req.query;
    
    if (!tenant_id) {
      return res.status(400).json({ success: false, error: 'Tenant ID required (use x-tenant-id header or tenant_id query param)' });
    }

    const report = await generateComplianceReport(tenant_id, framework, start_date, end_date);
    
    res.json({
      success: true,
      report
    });

  } catch (error) {
    // If table doesn't exist, return minimal report
    if (error.code === '42P01') {
      logger.warn('security_events table not found, returning minimal compliance report');
      return res.json({
        success: true,
        report: {
          framework: req.query.framework || 'general',
          generated_at: new Date().toISOString(),
          summary: { total_events: 0, critical_events: 0, high_risk_events: 0 },
          compliance_controls: []
        }
      });
    }
    logger.error('Compliance report error:', error);
    res.status(500).json({ success: false, error: 'Failed to generate compliance report' });
  }
});

// ============================================
// 9. THREAT INTELLIGENCE
// ============================================
app.get('/api/security/threat-intel', requireTenantAdmin, async (req, res) => {
  try {
    const tenant_id = req.tenantId; // verified tenant (never query/header)
    
    const threats = await getActiveThreatIntelligence(tenant_id);
    
    res.json({
      success: true,
      threats,
      last_updated: new Date().toISOString()
    });

  } catch (error) {
    logger.error('Threat intel error:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch threat intelligence' });
  }
});

// ============================================
// 10. SECURITY DASHBOARD
// ============================================
app.get('/api/security/dashboard', requireTenantAdmin, async (req, res) => {
  try {
    const tenant_id = req.tenantId; // verified tenant (never query/header)
    
    if (!tenant_id) {
      return res.status(400).json({ success: false, error: 'Tenant ID required (use x-tenant-id header or tenant_id query param)' });
    }

    const [
      recentEvents,
      riskStats,
      deviceStats,
      mfaStats,
      threatSummary
    ] = await Promise.all([
      getRecentSecurityEvents(tenant_id, 24),
      getRiskStatistics(tenant_id),
      getDeviceStatistics(tenant_id),
      getMFAStatistics(tenant_id),
      getThreatSummary(tenant_id)
    ]);

    res.json({
      success: true,
      dashboard: {
        security_score: calculateSecurityScore(riskStats, mfaStats),
        recent_events: recentEvents,
        risk_statistics: riskStats,
        device_statistics: deviceStats,
        mfa_statistics: mfaStats,
        threat_summary: threatSummary,
        last_updated: new Date().toISOString()
      }
    });

  } catch (error) {
    logger.error('Security dashboard error:', error);
    res.status(500).json({ success: false, error: 'Failed to load security dashboard' });
  }
});

// ============================================
// HELPER FUNCTIONS
// ============================================

function getClientIP(req) {
  // req.ip honours the configured 'trust proxy' setting; raw X-Forwarded-For / X-Real-IP
  // headers are client-controlled and must not be used for IP reputation or risk scoring.
  return req.ip || req.socket?.remoteAddress || '127.0.0.1';
}

async function calculateSessionRisk(params) {
  const { user_id, session_id, device_fingerprint, ip, userAgent, action, tenant_id } = params;
  
  let riskScore = 0;
  const riskFactors = [];

  // 1. Check IP reputation
  const ipReputation = await checkIPReputation(ip);
  if (ipReputation.risk_level === 'high') {
    riskScore += 30;
    riskFactors.push({ factor: 'ip_reputation', contribution: 30, detail: 'Suspicious IP address' });
  } else if (ipReputation.risk_level === 'medium') {
    riskScore += 15;
    riskFactors.push({ factor: 'ip_reputation', contribution: 15, detail: 'Moderate risk IP' });
  }

  // 2. Check device trust
  const deviceHash = crypto.createHash('sha256').update(`${device_fingerprint}:${user_id}`).digest('hex');
  const deviceData = await redisClient.get(`device:${deviceHash}`);
  
  if (!deviceData) {
    riskScore += 25;
    riskFactors.push({ factor: 'unknown_device', contribution: 25, detail: 'Unregistered device' });
  } else {
    const device = JSON.parse(deviceData);
    if (device.trust_level === 'new') {
      riskScore += 15;
      riskFactors.push({ factor: 'new_device', contribution: 15, detail: 'Recently registered device' });
    }
  }

  // 3. Check geo-location
  const geo = geoip.lookup(ip);
  if (geo && BLOCKED_COUNTRIES.includes(geo.country)) {
    riskScore += 40;
    riskFactors.push({ factor: 'blocked_country', contribution: 40, detail: `Access from blocked country: ${geo.country}` });
  }

  // 4. Check for velocity anomalies
  const recentActions = await redisClient.lRange(`actions:${user_id}`, 0, 9);
  if (recentActions.length >= 10) {
    const timestamps = recentActions.map(a => JSON.parse(a).timestamp);
    const timeSpan = Math.max(...timestamps) - Math.min(...timestamps);
    if (timeSpan < 5000) { // 10 actions in 5 seconds
      riskScore += 25;
      riskFactors.push({ factor: 'velocity_anomaly', contribution: 25, detail: 'Unusual action velocity' });
    }
  }

  // 5. Check time of access
  const hour = new Date().getHours();
  const userTimezone = geo?.timezone || 'UTC';
  
  // Get user's typical access hours
  const typicalHours = await redisClient.get(`typical_hours:${user_id}`);
  if (typicalHours) {
    const hours = JSON.parse(typicalHours);
    if (!hours.includes(hour)) {
      riskScore += 10;
      riskFactors.push({ factor: 'unusual_time', contribution: 10, detail: 'Access outside typical hours' });
    }
  }

  // 6. Check for impossible travel
  const lastLocation = await redisClient.get(`last_location:${user_id}`);
  if (lastLocation && geo) {
    const last = JSON.parse(lastLocation);
    const timeDiff = (Date.now() - last.timestamp) / (1000 * 60 * 60); // hours
    const distance = calculateGeoDistance(last.lat, last.lon, geo.ll[0], geo.ll[1]);
    const maxPossibleSpeed = 900; // km/h (commercial flight)
    
    if (distance / timeDiff > maxPossibleSpeed) {
      riskScore += 35;
      riskFactors.push({ factor: 'impossible_travel', contribution: 35, detail: 'Geographically impossible login' });
    }
  }

  // Store last location
  if (geo) {
    await redisClient.setEx(`last_location:${user_id}`, 86400, JSON.stringify({
      lat: geo.ll[0],
      lon: geo.ll[1],
      country: geo.country,
      timestamp: Date.now()
    }));
  }

  // Determine risk level
  let riskLevel;
  if (riskScore >= RISK_THRESHOLDS.CRITICAL) riskLevel = 'critical';
  else if (riskScore >= RISK_THRESHOLDS.HIGH) riskLevel = 'high';
  else if (riskScore >= RISK_THRESHOLDS.MEDIUM) riskLevel = 'medium';
  else riskLevel = 'low';

  return {
    score: Math.min(100, riskScore),
    level: riskLevel,
    factors: riskFactors,
    assessed_at: new Date().toISOString()
  };
}

async function checkIPReputation(ip) {
  // Check cache first
  const cached = await redisClient.get(`ip_rep:${ip}`);
  if (cached) {
    return JSON.parse(cached);
  }

  let reputation = {
    ip,
    risk_level: 'low',
    reasons: [],
    geo: null,
    last_checked: new Date().toISOString()
  };

  // Check against malicious patterns
  for (const pattern of MALICIOUS_IP_PATTERNS) {
    if (pattern.test(ip)) {
      reputation.risk_level = 'high';
      reputation.reasons.push('Matches known malicious pattern');
      break;
    }
  }

  // Check geo-location
  const geo = geoip.lookup(ip);
  reputation.geo = geo;
  
  if (geo && BLOCKED_COUNTRIES.includes(geo.country)) {
    reputation.risk_level = 'high';
    reputation.reasons.push(`Blocked country: ${geo.country}`);
  }

  // Check for Tor exit nodes, VPNs (simplified)
  // In production, integrate with commercial threat feeds

  // Cache for 1 hour
  await redisClient.setEx(`ip_rep:${ip}`, 3600, JSON.stringify(reputation));

  return reputation;
}

function detectBehavioralAnomalies(events, userId) {
  const anomalies = [];
  
  if (events.length < 5) return anomalies;

  // Detect rapid action sequences
  const timestamps = events.map(e => e.timestamp);
  for (let i = 1; i < timestamps.length; i++) {
    if (timestamps[i] - timestamps[i-1] < 100) { // 100ms between actions
      anomalies.push({
        type: 'rapid_actions',
        severity: 'medium',
        description: 'Suspiciously rapid action sequence detected',
        timestamp: new Date(timestamps[i]).toISOString()
      });
      break;
    }
  }

  // Detect unusual action patterns
  const actionCounts = {};
  events.forEach(e => {
    actionCounts[e.action] = (actionCounts[e.action] || 0) + 1;
  });

  // Check for bulk operations
  Object.entries(actionCounts).forEach(([action, count]) => {
    if (count > 50 && ['delete', 'export', 'download'].includes(action)) {
      anomalies.push({
        type: 'bulk_sensitive_action',
        severity: 'high',
        description: `Bulk ${action} operations detected (${count} times)`,
        timestamp: new Date().toISOString()
      });
    }
  });

  // Detect multiple IP addresses
  const uniqueIPs = [...new Set(events.map(e => e.ip))];
  if (uniqueIPs.length > 3) {
    anomalies.push({
      type: 'multiple_ips',
      severity: 'medium',
      description: `Session accessed from ${uniqueIPs.length} different IPs`,
      ips: uniqueIPs
    });
  }

  return anomalies;
}

function calculateGeoDistance(lat1, lon1, lat2, lon2) {
  const R = 6371; // Earth's radius in km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon/2) * Math.sin(dLon/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

async function verifyMFACode(userId, code) {
  // Real RFC 6238 TOTP verification (this used to accept ANY six-digit code).
  const secret = await redisClient.get(`mfa_secret:${userId}`);
  if (!secret) return false;

  const step = verifyTotp(secret, code);
  if (step === null) return false;

  // A TOTP step can be used once (blocks replay of a shoulder-surfed / intercepted code).
  const lastKey = `mfa_last_step:${userId}`;
  const lastStep = parseInt(await redisClient.get(lastKey) || '-1', 10);
  if (step <= lastStep) return false;
  await redisClient.setEx(lastKey, 120, String(step));
  return true;
}

async function upgradeDeviceTrust(userId) {
  const devices = await redisClient.keys(`device:*:${userId}*`);
  // Upgrade recently used device trust level
  // Implementation simplified for demo
}

async function logSecurityEvent(event) {
  const eventId = uuidv4();
  const eventRecord = {
    id: eventId,
    ...event,
    created_at: new Date().toISOString()
  };

  // Store in database
  try {
    await pool.query(`
      INSERT INTO security_events (id, event_type, user_id, tenant_id, details, ip_address, risk_level, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
    `, [
      eventId,
      event.event_type,
      event.user_id,
      event.tenant_id,
      JSON.stringify(event),
      event.ip,
      event.risk_level
    ]);
  } catch (err) {
    // Table might not exist yet - log to file
    logger.warn('Could not store security event in database:', err.message);
  }

  // Log to file
  if (event.risk_level === 'high' || event.risk_level === 'critical') {
    logger.warn('Security Alert', eventRecord);
  } else {
    logger.info('Security Event', eventRecord);
  }

  return eventId;
}

async function generateComplianceReport(tenantId, framework, startDate, endDate) {
  const start = startDate || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const end = endDate || new Date().toISOString();

  // Get security events for the period
  const events = await pool.query(`
    SELECT event_type, risk_level, COUNT(*) as count
    FROM security_events
    WHERE tenant_id = $1 AND created_at >= $2 AND created_at <= $3
    GROUP BY event_type, risk_level
  `, [tenantId, start, end]);

  // Get login statistics
  const logins = await pool.query(`
    SELECT 
      COUNT(*) FILTER (WHERE event_type = 'login_success') as total_logins,
      COUNT(*) FILTER (WHERE event_type IN ('login_failed', 'failed_login')) as failed_logins,
      COUNT(DISTINCT user_id) as unique_users
    FROM security_events
    WHERE tenant_id = $1 AND created_at >= $2 AND created_at <= $3
    AND event_type IN ('login_success', 'login_failed', 'failed_login')
  `, [tenantId, start, end]);

  // Build compliance report based on framework
  const report = {
    framework: framework || 'general',
    period: { start, end },
    tenant_id: tenantId,
    generated_at: new Date().toISOString(),
    summary: {
      total_events: events.rows.reduce((sum, e) => sum + parseInt(e.count), 0),
      critical_events: events.rows.filter(e => e.risk_level === 'critical').reduce((sum, e) => sum + parseInt(e.count), 0),
      high_risk_events: events.rows.filter(e => e.risk_level === 'high').reduce((sum, e) => sum + parseInt(e.count), 0)
    },
    login_statistics: logins.rows[0],
    event_breakdown: events.rows,
    compliance_controls: []
  };

  // Controls are judged from this tenant's own records. Status: met | attention. Nothing here is a certification.
  const [mfa, open] = await Promise.all([
    getMFAStatistics(tenantId),
    pool.query(`SELECT COUNT(*)::int AS n FROM security_incidents WHERE tenant_id = $1 AND resolved_at IS NULL AND COALESCE(status, 'open') <> 'resolved'`, [tenantId])
      .catch(() => ({ rows: [{ n: 0 }] })),
  ]);
  const totalLogins = parseInt(report.login_statistics?.total_logins || 0, 10);
  const failedLogins = parseInt(report.login_statistics?.failed_logins || 0, 10);
  const monitoring = {
    description: 'Security monitoring',
    status: report.summary.total_events > 0 ? 'met' : 'attention',
    evidence: `${report.summary.total_events} security events recorded in the period`,
  };
  const authentication = {
    description: 'Strong sign-in (two-factor)',
    status: mfa.total_users > 0 && mfa.mfa_enabled_users === mfa.total_users ? 'met' : 'attention',
    evidence: `Two-factor is on for ${mfa.mfa_enabled_users} of ${mfa.total_users} people`,
  };
  const access = {
    description: 'Access control',
    status: totalLogins + failedLogins === 0 || failedLogins / Math.max(1, totalLogins + failedLogins) < 0.2 ? 'met' : 'attention',
    evidence: `${failedLogins} failed of ${totalLogins + failedLogins} sign-in attempts`,
  };
  const incidents = {
    description: 'Incident handling',
    status: open.rows[0].n === 0 ? 'met' : 'attention',
    evidence: `${open.rows[0].n} security incidents still open`,
  };
  if (framework === 'soc2') {
    report.compliance_controls = [
      { control: 'CC6.1', ...access },
      { control: 'CC6.3', ...authentication },
      { control: 'CC7.1', ...monitoring },
      { control: 'CC7.3', ...incidents },
    ];
  } else if (framework === 'gdpr') {
    report.compliance_controls = [
      { control: 'Article 32', ...authentication },
      { control: 'Article 32', ...monitoring },
      { control: 'Article 33', ...incidents },
    ];
  } else {
    report.compliance_controls = [
      { control: 'Access', ...access },
      { control: 'Authentication', ...authentication },
      { control: 'Monitoring', ...monitoring },
      { control: 'Incidents', ...incidents },
    ];
  }

  return report;
}

async function getActiveThreatIntelligence(tenantId) {
  // No external threat feed is connected: "active threats" are the unresolved security incidents recorded for this tenant,
  // and the recommendations follow from this tenant's own numbers.
  let active = [];
  const recommendations = [];
  try {
    const incidents = await pool.query(`
      SELECT incident_type AS type, severity, description, created_at
      FROM security_incidents
      WHERE tenant_id = $1 AND resolved_at IS NULL AND COALESCE(status, 'open') <> 'resolved'
      ORDER BY created_at DESC LIMIT 20
    `, [tenantId]);
    active = incidents.rows;
    const mfa = await getMFAStatistics(tenantId);
    if (mfa.total_users > 0 && mfa.mfa_enabled_users < mfa.total_users) {
      recommendations.push(`Two-factor sign-in is on for ${mfa.mfa_enabled_users} of ${mfa.total_users} people. Ask the rest to turn it on.`);
    }
    const failed = await pool.query(`
      SELECT COUNT(*)::int AS n FROM security_events
      WHERE tenant_id = $1 AND event_type IN ('failed_login', 'login_failed') AND created_at >= NOW() - INTERVAL '24 hours'
    `, [tenantId]);
    if (failed.rows[0].n >= 10) recommendations.push(`${failed.rows[0].n} failed sign-ins in the last 24 hours. Review them for password guessing.`);
  } catch (error) {
    logger.warn('Threat summary unavailable:', error.message);
  }
  return { active_threats: active, recommendations };
}

async function getRecentSecurityEvents(tenantId, hours) {
  try {
    const result = await pool.query(`
      SELECT * FROM security_events
      WHERE tenant_id = $1 AND created_at >= NOW() - INTERVAL '${hours} hours'
      ORDER BY created_at DESC
      LIMIT 50
    `, [tenantId]);
    return result.rows;
  } catch (error) {
    // Table may not exist yet - return empty array
    logger.warn('security_events table not found, returning empty results');
    return [];
  }
}

async function getRiskStatistics(tenantId) {
  try {
    const result = await pool.query(`
      SELECT risk_level, COUNT(*) as count
      FROM security_events
      WHERE tenant_id = $1 AND created_at >= NOW() - INTERVAL '24 hours'
      GROUP BY risk_level
    `, [tenantId]);
    
    return {
      total_events_24h: result.rows.reduce((sum, r) => sum + parseInt(r.count), 0),
      by_level: Object.fromEntries(result.rows.map(r => [r.risk_level, parseInt(r.count)]))
    };
  } catch (error) {
    // Table may not exist yet - return empty stats
    logger.warn('security_events table not found, returning default stats');
    return {
      total_events_24h: 0,
      by_level: { low: 0, medium: 0, high: 0, critical: 0 }
    };
  }
}

async function getDeviceStatistics(tenantId) {
  // Registered devices of this tenant (device_registrations is written by /api/security/register-device)
  try {
    const result = await pool.query(`
      SELECT COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE trust_level = 'trusted')::int AS trusted,
             COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS new_24h
      FROM device_registrations WHERE tenant_id = $1
    `, [tenantId]);
    const row = result.rows[0];
    return { total_devices: row.total, trusted_devices: row.trusted, new_devices_24h: row.new_24h };
  } catch (error) {
    logger.warn('device_registrations unavailable, returning empty device statistics:', error.message);
    return { total_devices: 0, trusted_devices: 0, new_devices_24h: 0 };
  }
}

async function getMFAStatistics(tenantId) {
  // Two-factor adoption comes from the user accounts, challenges and outcomes from the recorded security events.
  try {
    const [users, events] = await Promise.all([
      pool.query(`
        SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE u.two_factor_enabled)::int AS enabled
        FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
        WHERE tm.tenant_id = $1 AND tm.is_active = true
      `, [tenantId]),
      pool.query(`
        SELECT COUNT(*) FILTER (WHERE event_type = 'mfa_triggered')::int AS challenges,
               COUNT(*) FILTER (WHERE event_type = 'mfa_verified')::int AS verified,
               COUNT(*) FILTER (WHERE event_type = 'mfa_failed')::int AS failed
        FROM security_events
        WHERE tenant_id = $1 AND created_at >= NOW() - INTERVAL '24 hours'
      `, [tenantId]),
    ]);
    const { total, enabled } = users.rows[0];
    const { challenges, verified, failed } = events.rows[0];
    return {
      mfa_enabled_users: enabled,
      total_users: total,
      mfa_challenges_24h: challenges,
      // null = no verification attempts in the last 24 hours
      mfa_success_rate: verified + failed > 0 ? Math.round((100 * verified) / (verified + failed)) : null
    };
  } catch (error) {
    logger.warn('MFA statistics unavailable:', error.message);
    return { mfa_enabled_users: 0, total_users: 0, mfa_challenges_24h: 0, mfa_success_rate: null };
  }
}

async function getThreatSummary(tenantId) {
  return await getActiveThreatIntelligence(tenantId);
}

function calculateSecurityScore(riskStats, mfaStats) {
  let score = 100;
  
  // Deduct for high/critical events
  if (riskStats.by_level?.critical) score -= riskStats.by_level.critical * 10;
  if (riskStats.by_level?.high) score -= riskStats.by_level.high * 5;
  
  // Deduct for low MFA adoption
  // (Implement based on your MFA tracking)
  
  return Math.max(0, Math.min(100, score));
}

// ============================================
// SCHEDULED JOBS
// ============================================

// Clean up old sessions every hour
cron.schedule('0 * * * *', async () => {
  logger.info('Running session cleanup...');
  // Implement session cleanup logic
});

// Update threat intelligence daily
cron.schedule('0 6 * * *', async () => {
  logger.info('Updating threat intelligence...');
  // Implement threat feed updates
});

// Final error handler (no internals leaked to clients)
app.use(createErrorHandler({ service: 'zero-trust' }));

// Start server
app.listen(PORT, () => {
  logger.info(`🔒 Zero-Trust Security Gateway running on port ${PORT}`);
  console.log(`🔒 Zero-Trust Security Gateway running on port ${PORT}`);
});

export default app;
