/**
 * P1 Security: CSRF Protection Middleware
 * 
 * Provides Cross-Site Request Forgery protection using the double-submit cookie pattern.
 * This is suitable for API-only backends with JWT authentication.
 * 
 * For SPAs using JWT in headers (not cookies), CSRF is less of a concern,
 * but this adds an extra layer of security for session-based authentication.
 * 
 * Usage:
 *   import { csrfProtection, generateCsrfToken } from './shared/csrf-protection.js';
 *   
 *   // Generate token for client
 *   app.get('/api/csrf-token', generateCsrfToken);
 *   
 *   // Apply protection to state-changing routes
 *   app.post('/api/sensitive', csrfProtection, handler);
 */

import crypto from 'crypto';

// Configuration
const CSRF_HEADER_NAME = 'x-csrf-token';
const CSRF_COOKIE_NAME = 'csrf_token';
const TOKEN_LENGTH = 32;
const TOKEN_EXPIRY = 60 * 60 * 1000; // 1 hour in ms

// Store for validating tokens (in production, use Redis)
const tokenStore = new Map();

// Clean up expired tokens periodically
setInterval(() => {
  const now = Date.now();
  for (const [token, data] of tokenStore) {
    if (data.expiry < now) {
      tokenStore.delete(token);
    }
  }
}, 5 * 60 * 1000); // Clean every 5 minutes

/**
 * Generate a secure CSRF token
 */
function createToken() {
  return crypto.randomBytes(TOKEN_LENGTH).toString('hex');
}

/**
 * Validate a CSRF token
 */
function validateToken(token, sessionId = 'default') {
  if (!token || typeof token !== 'string') {
    return false;
  }

  const storedData = tokenStore.get(token);
  if (!storedData) {
    return false;
  }

  // Check expiry
  if (storedData.expiry < Date.now()) {
    tokenStore.delete(token);
    return false;
  }

  // Optionally validate session binding
  if (storedData.sessionId && storedData.sessionId !== sessionId) {
    return false;
  }

  return true;
}

/**
 * Generate and send CSRF token to client
 * Usage: app.get('/api/csrf-token', generateCsrfToken)
 */
export function generateCsrfToken(req, res) {
  const token = createToken();
  const sessionId = req.user?.id || req.sessionID || 'anonymous';
  
  // Store token with expiry and session binding
  tokenStore.set(token, {
    expiry: Date.now() + TOKEN_EXPIRY,
    sessionId,
    createdAt: new Date().toISOString()
  });

  // Set as both cookie and return in response
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: false, // Must be readable by JavaScript
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: TOKEN_EXPIRY
  });

  res.json({
    success: true,
    csrfToken: token,
    expiresIn: TOKEN_EXPIRY / 1000 // in seconds
  });
}

/**
 * CSRF Protection Middleware
 * 
 * Validates the CSRF token for state-changing requests (POST, PUT, DELETE, PATCH).
 * Skips validation for:
 * - GET and HEAD requests (safe methods)
 * - Requests with valid API key authentication
 * - Pre-flight OPTIONS requests
 */
export function csrfProtection(req, res, next) {
  // Skip for safe methods
  const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
  if (safeMethods.includes(req.method)) {
    return next();
  }

  // Skip if using API key authentication (service-to-service)
  if (req.headers['x-api-key']) {
    return next();
  }

  // Skip for public endpoints that don't need CSRF
  const publicEndpoints = [
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/refresh-token',
    '/api/auth/forgot-password'
  ];
  
  if (publicEndpoints.some(endpoint => req.path.startsWith(endpoint))) {
    return next();
  }

  // Get token from header (preferred) or body
  const headerToken = req.headers[CSRF_HEADER_NAME];
  const bodyToken = req.body?._csrf;
  const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];

  const token = headerToken || bodyToken;

  if (!token) {
    console.log(`🚫 CSRF: Missing token for ${req.method} ${req.path}`);
    return res.status(403).json({
      success: false,
      message: 'CSRF token missing. Include X-CSRF-Token header.',
      code: 'CSRF_TOKEN_MISSING'
    });
  }

  // Get session ID for validation
  const sessionId = req.user?.id || req.sessionID || 'anonymous';

  if (!validateToken(token, sessionId)) {
    console.log(`🚫 CSRF: Invalid token for ${req.method} ${req.path}`);
    return res.status(403).json({
      success: false,
      message: 'Invalid or expired CSRF token. Please refresh and try again.',
      code: 'CSRF_TOKEN_INVALID'
    });
  }

  // Valid token - continue
  next();
}

/**
 * CSRF middleware that automatically generates tokens
 * Sets the token in response headers for SPA consumption
 */
export function csrfAutoGenerate(req, res, next) {
  // Generate new token for the response
  const newToken = createToken();
  const sessionId = req.user?.id || req.sessionID || 'anonymous';

  tokenStore.set(newToken, {
    expiry: Date.now() + TOKEN_EXPIRY,
    sessionId,
    createdAt: new Date().toISOString()
  });

  // Set in response header for client to use
  res.setHeader('X-CSRF-Token', newToken);

  next();
}

/**
 * Origin validation middleware
 * Additional protection against CSRF by validating request origin
 */
export function validateOrigin(allowedOrigins = []) {
  const defaultOrigins = [
    'http://localhost:8080',
    'http://localhost:8081',
    'http://localhost:8082',
    'http://localhost:3000',
    'http://localhost:5173'
  ];

  const origins = [...new Set([...defaultOrigins, ...allowedOrigins])];

  return (req, res, next) => {
    // Skip for safe methods
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      return next();
    }

    const origin = req.headers.origin;
    const referer = req.headers.referer;

    // In development, be more lenient
    if (process.env.NODE_ENV === 'development') {
      return next();
    }

    // Check origin header
    if (origin && !origins.includes(origin)) {
      console.log(`🚫 Origin validation failed: ${origin}`);
      return res.status(403).json({
        success: false,
        message: 'Invalid origin',
        code: 'INVALID_ORIGIN'
      });
    }

    // Check referer as fallback
    if (!origin && referer) {
      const refererOrigin = new URL(referer).origin;
      if (!origins.includes(refererOrigin)) {
        console.log(`🚫 Referer validation failed: ${refererOrigin}`);
        return res.status(403).json({
          success: false,
          message: 'Invalid referer',
          code: 'INVALID_REFERER'
        });
      }
    }

    next();
  };
}

/**
 * Get CSRF status for monitoring
 */
export function getCsrfStatus() {
  return {
    activeTokens: tokenStore.size,
    config: {
      tokenLength: TOKEN_LENGTH,
      expiryMs: TOKEN_EXPIRY,
      headerName: CSRF_HEADER_NAME,
      cookieName: CSRF_COOKIE_NAME
    }
  };
}

export default {
  csrfProtection,
  generateCsrfToken,
  csrfAutoGenerate,
  validateOrigin,
  getCsrfStatus
};
