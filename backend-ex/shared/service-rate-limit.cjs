/**
 * General request limiter for backend services.
 *
 * Services sit behind the API gateway, so every request reaches them from the gateway's address.
 * A per-IP limiter therefore puts every user of an install into ONE bucket: a handful of people
 * browsing the knowledge base could lock everyone out ("Too many requests from this IP").
 * This limiter buckets per signed-in user (tenant + user id from a token whose signature and
 * expiry verify) and falls back to the client address only for anonymous or unverifiable requests.
 *
 * Limits are per user per window; tune with SERVICE_RATE_LIMIT / SERVICE_RATE_WINDOW_MS.
 */
'use strict';

const jwt = require('jsonwebtoken');
const erl = require('express-rate-limit');
const jwtConfig = require('./jwt-config.cjs');

const rateLimit = erl.rateLimit || erl.default || erl;

function rateLimitUserKey(req) {
  const header = req.headers && req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    try {
      const decoded = jwtConfig.verifyJwt(jwt, header.slice(7).trim(), jwtConfig.getJwtSecret());
      const id = decoded.userId || decoded.id || decoded.sub;
      if (id) return `u:${decoded.tenantId || decoded.tenant_id || '-'}:${id}`;
    } catch (_e) {
      /* fall through to the address */
    }
  }
  return `ip:${req.ip}`;
}

function createServiceLimiter({ max = 3000, windowMs = 15 * 60 * 1000, skip, skipSuccessfulRequests = false } = {}) {
  const envMax = Number(process.env.SERVICE_RATE_LIMIT);
  const envWindow = Number(process.env.SERVICE_RATE_WINDOW_MS);
  return rateLimit({
    windowMs: envWindow > 0 ? envWindow : windowMs,
    max: envMax > 0 ? envMax : max,
    keyGenerator: rateLimitUserKey,
    skip: (req) => req.path === '/health' || (typeof skip === 'function' && skip(req)),
    skipSuccessfulRequests,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    message: { success: false, error: 'Too many requests. Please wait a moment and try again.' },
  });
}

module.exports = { createServiceLimiter, rateLimitUserKey };
