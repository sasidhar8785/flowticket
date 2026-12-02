import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import validator from 'validator';
import xss from 'xss';
import { createRequire } from 'module';
import { createServer } from 'http';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { createDatabasePool, testConnection } from '../shared/database.js';
import { installSocketAuth } from '../../shared/socket-auth.js';
import { isTokenRevoked } from '../shared/token-revocation.js';
import { dbInputErrorsMiddleware } from '../../shared/db-input-errors.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const jwtConfig = require('../../shared/jwt-config.cjs');

console.log('⚙️ Initializing Enterprise Security Layer...');

const app = express();
// The gateway is the only expected peer: trust its X-Forwarded-For so per-IP throttling sees the real client
// (otherwise every user shares the gateway's address and express-rate-limit logs a ValidationError).
const trustProxy = process.env.WORKFLOW_TRUST_PROXY ?? 'loopback';
app.set('trust proxy', /^\d+$/.test(trustProxy) ? parseInt(trustProxy, 10) : trustProxy);

const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.NODE_ENV === 'production' 
      ? process.env.ALLOWED_ORIGINS?.split(',') || ['https://yourdomain.com']
      : ['http://localhost:8080', 'http://localhost:8081', 'http://localhost:3000'],
    credentials: true
  }
});

// Socket.IO handshake auth (access token, or SERVICE_KEY for backend services). Sockets are joined to the
// `tenant:<id>` room of their VERIFIED token; they cannot pick a room.
installSocketAuth(io, {
  jwt,
  jwtConfig,
  isRevoked: (decoded) => isTokenRevoked(decoded.jti, decoded.sid, { uid: decoded.userId, iat: decoded.iat }),
});

const pool = createDatabasePool();

// Test database connection
testConnection(pool);

// ========================================
// ENTERPRISE SECURITY MIDDLEWARE
// ========================================

// Security headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", "ws:", "wss:"]
    }
  },
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// Rate limiting - Enterprise grade
const createRateLimit = (windowMs, max, message, extra = {}) => rateLimit({
  windowMs,
  max,
  message: {
    success: false,
    error: message
  },
  standardHeaders: true,
  legacyHeaders: false,
  ...extra
});

/**
 * Bucket per signed-in user (tenant + user id from a token whose signature and expiry verify) so one busy
 * editor does not use up the allowance of a whole office behind the same address. Unauthenticated or
 * unverifiable requests share the per-IP bucket.
 */
function userKey(req) {
  const header = req.headers?.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    try {
      const decoded = jwtConfig.verifyJwt(jwt, header.slice(7).trim(), jwtConfig.getJwtSecret());
      const id = decoded.userId || decoded.id;
      if (id) return `u:${decoded.tenantId || decoded.tenant_id || '-'}:${id}`;
    } catch { /* fall through to the address */ }
  }
  return `ip:${req.ip}`;
}

/** Saving a workflow (create or edit) is what people do most; it is never throttled by the strict limiter. */
const isWorkflowSave = (req) => {
  const path = String(req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, '');
  return (req.method === 'POST' && /\/workflows$/.test(path)) || (req.method === 'PUT' && /\/workflows\/[^/]+$/.test(path));
};

// Different rate limits for different endpoints
const generalLimiter = createRateLimit(
  15 * 60 * 1000, // 15 minutes
  Number(process.env.WORKFLOW_RATE_GENERAL) || 600, // per signed-in user
  'Too many requests, please try again in a few minutes',
  { keyGenerator: userKey, validate: { keyGeneratorIpFallback: false } }
);

const strictLimiter = createRateLimit(
  15 * 60 * 1000, // 15 minutes
  Number(process.env.WORKFLOW_RATE_STRICT) || 300, // test runs, cancels, decisions per signed-in user; saves are exempt
  'Too many workflow operations, please try again in a few minutes',
  { keyGenerator: userKey, skip: isWorkflowSave, validate: { keyGeneratorIpFallback: false } }
);

const authLimiter = createRateLimit(
  15 * 60 * 1000, // 15 minutes
  5, // limit each IP to 5 auth requests per windowMs
  'Too many authentication attempts, please try again later'
);

// CORS with strict configuration
app.use(cors({
  origin: function (origin, callback) {
    const allowedOrigins = process.env.NODE_ENV === 'production'
      ? process.env.ALLOWED_ORIGINS?.split(',') || ['https://yourdomain.com']
      : ['http://localhost:8080', 'http://localhost:8081', 'http://localhost:3000'];
    
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Tenant-ID'],
  maxAge: 86400 // 24 hours
}));

// Body parsing with size limits
app.use(express.json({ 
  limit: '2mb',
  verify: (req, res, buf, encoding) => {
    // The signed inbound webhook (/hooks/:id) is verified against the exact bytes that were sent
    if (req.url && req.url.startsWith('/hooks/')) req.rawBody = buf.toString('utf8');
    // Additional verification can be added here
    if (buf && buf.length > 2 * 1024 * 1024) {
      throw new Error('Payload too large');
    }
  }
}));

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'workflow-service');
app.use(metricsMiddleware);
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500


// Input validation and sanitization middleware
const validateAndSanitizeInput = (req, res, next) => {
  try {
    // Sanitize string inputs to prevent XSS
    const sanitizeObject = (obj) => {
      if (typeof obj === 'string') {
        return xss(obj, {
          whiteList: {}, // No HTML allowed
          stripIgnoreTag: true,
          stripIgnoreTagBody: ['script']
        });
      } else if (Array.isArray(obj)) {
        return obj.map(sanitizeObject);
      } else if (obj && typeof obj === 'object') {
        const sanitized = {};
        for (const [key, value] of Object.entries(obj)) {
          sanitized[key] = sanitizeObject(value);
        }
        return sanitized;
      }
      return obj;
    };

    if (req.body) {
      req.body = sanitizeObject(req.body);
    }

    // Validate UUIDs in path parameters
    if (req.params.id && !validator.isUUID(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid ID format'
      });
    }

    next();
  } catch (error) {
    console.error('❌ Input validation error:', error);
    res.status(400).json({
      success: false,
      error: 'Invalid input detected'
    });
  }
};

// Enhanced input validation for workflow data
const validateWorkflowInput = (req, res, next) => {
  const { name, description, definition, tags } = req.body;

  try {
    // Validate name
    if (name && (!validator.isLength(name, { min: 1, max: 255 }) || !validator.matches(name, /^[\p{L}\p{N}\s\-_().,:'&/+#!?]+$/u))) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow name. Must be 1-255 characters and contain only letters, numbers, spaces and these characters: - _ ( ) . , : \' & / + # ! ?'
      });
    }

    // Validate description
    if (description && !validator.isLength(description, { max: 2000 })) {
      return res.status(400).json({
        success: false,
        error: 'Description must be less than 2000 characters'
      });
    }

    // Validate definition structure
    if (definition) {
      if (typeof definition !== 'object' || !definition.nodes || !Array.isArray(definition.nodes)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid workflow definition structure'
        });
      }

      // Limit number of nodes for performance
      if (definition.nodes.length > 100) {
        return res.status(400).json({
          success: false,
          error: 'Workflow cannot have more than 100 nodes'
        });
      }

      // Validate each node
      for (const node of definition.nodes) {
        if (!node.id || !node.type || typeof node.position !== 'object') {
          return res.status(400).json({
            success: false,
            error: 'Invalid node structure in workflow definition'
          });
        }
      }
    }

    // Validate tags
    if (tags && (!Array.isArray(tags) || tags.length > 10)) {
      return res.status(400).json({
        success: false,
        error: 'Tags must be an array with maximum 10 items'
      });
    }

    next();
  } catch (error) {
    console.error('❌ Workflow validation error:', error);
    res.status(400).json({
      success: false,
      error: 'Invalid workflow data'
    });
  }
};

// Request logging with security context
app.use((req, res, next) => {
  const timestamp = new Date().toISOString();
  const userAgent = req.get('User-Agent') || 'Unknown';
  const ip = req.ip || req.connection.remoteAddress;
  
  console.log(`${timestamp} - WORKFLOW: ${req.method} ${req.path} - IP: ${ip} - UA: ${userAgent.substring(0, 100)}`);
  
  // Log security-relevant headers
  if (req.headers.authorization) {
    console.log(`${timestamp} - AUTH: Token provided`);
  }
  
  next();
});

// Error handling middleware
const errorHandler = (err, req, res, next) => {
  const timestamp = new Date().toISOString();
  console.error(`${timestamp} - ERROR:`, err);

  // Security: Don't leak internal error details in production
  const isDevelopment = process.env.NODE_ENV !== 'production';
  
  if (err.name === 'ValidationError') {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: isDevelopment ? err.message : undefined
    });
  }

  if (err.code === '23505') { // PostgreSQL unique violation
    return res.status(409).json({
      success: false,
      error: 'Resource already exists'
    });
  }

  if (err.code === '23503') { // PostgreSQL foreign key violation
    return res.status(400).json({
      success: false,
      error: 'Invalid reference'
    });
  }

  // Generic error response
  res.status(500).json({
    success: false,
    error: 'Internal server error',
    requestId: req.id || 'unknown',
    details: isDevelopment ? err.message : undefined
  });
};

// Helper function to validate UUID with enhanced checking
const isValidUUID = (str) => {
  return validator.isUUID(str, 4); // Specifically UUID v4
};

// Enhanced database query helper with prepared statements
const safeQuery = async (query, params = []) => {
  try {
    // Log query in development (without sensitive data)
    if (process.env.NODE_ENV !== 'production') {
      console.log('🔍 DB Query:', query.replace(/\$\d+/g, '?'));
    }
    
    const result = await pool.query(query, params);
    return result;
  } catch (error) {
    console.error('❌ Database query error:', error.message);
    throw error;
  }
};

export {
  app,
  server,
  io,
  pool,
  generalLimiter,
  strictLimiter,
  authLimiter,
  validateAndSanitizeInput,
  validateWorkflowInput,
  errorHandler,
  isValidUUID,
  safeQuery
};
