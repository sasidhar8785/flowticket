import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import validator from 'validator';
import { sanitizeValue } from './shared/input-sanitizer.js';
import { rejectUnsafeInput, createErrorHandler, scrubErrorBody, normalizePagingSearch, statusText } from './shared/validate.js';
import jwt from 'jsonwebtoken';
import http from 'node:http';
import { createRequire } from 'module';
import { requireApiRateLimit } from './shared/api-rate-limiting.js';
import { createSkipRateLimitByRole } from './shared/rate-limit-skip.js';
import { createOpsAccessMiddleware } from './shared/ops-access.js';
import { createIpAllowlistMiddleware, createPolicyPool, createPolicyStore } from './shared/ip-allowlist-middleware.js';
import { createApiKeyMiddleware } from './shared/api-key-auth.js';
import { createKeyRateLimiter } from './shared/key-rate-limit.js';
import { createClient as createRedisClient } from 'redis';
import { createOAuthTokenMiddleware } from './shared/mcp-oauth-gateway.js';
import { createPlatformSettings, createSettingsPool, createDebugLogger, isPlanEnforcementEnabled } from './shared/platform-settings.js';
import { createMaintenanceMiddleware } from './shared/maintenance.js';
import { collectSystemHealth } from './shared/system-health.js';

// Import CommonJS metrics module using createRequire
const require = createRequire(import.meta.url);
const { metricsMiddleware, register, setServiceName } = require('./shared/metrics.cjs');
setServiceName('api-gateway');
const jwtConfig = require('./shared/jwt-config.cjs');
const { createOptionalRedis } = require('./shared/optional-redis.cjs');
const { resolveLimits: resolveUploadLimits } = require('./shared/upload-policy.cjs');

// Upstream base URLs. Local dev: http://localhost:<port>. Docker/K8s: set SERVICE_DISCOVERY=dns (service names)
// or <KEY>_SERVICE_URL per service. Ports/entries live in shared/service-registry.cjs.
const { serviceUrl, servicePort, SERVICES } = require('./shared/service-registry.cjs');
const svc = {
  auth: serviceUrl('auth'),
  ticket: serviceUrl('ticket'),
  analytics: serviceUrl('analytics'),
  user: serviceUrl('user'),
  tenant: serviceUrl('tenant'),
  workflow: serviceUrl('workflow'),
  reports: serviceUrl('reports'),
  kb: serviceUrl('kb'),
  notification: serviceUrl('notification'),
  files: serviceUrl('files'),
  configuration: serviceUrl('configuration'),
  cmdb: serviceUrl('cmdb'),
  cloudMonitoring: serviceUrl('cloud-monitoring'),
  apiSecurity: serviceUrl('api-security'),
  docs: serviceUrl('docs'),
  sla: serviceUrl('sla'),
  aiAssistant: serviceUrl('ai-assistant'),
  integration: serviceUrl('integration'),
  search: serviceUrl('search'),
  board: serviceUrl('board'),
  websocket: serviceUrl('websocket'),
  sso: serviceUrl('sso'),
  aiEnhanced: serviceUrl('ai-enhanced'),
  advancedAnalytics: serviceUrl('advanced-analytics'),
  securityHardening: serviceUrl('security-hardening'),
  performance: serviceUrl('performance'),
  ioc: serviceUrl('ioc'),
  zeroTrust: serviceUrl('zero-trust'),
  agentAssignment: serviceUrl('agent-assignment'),
  mcp: serviceUrl('mcp'),
};

// Refuse to start in production with a missing / default / weak JWT_SECRET.
const JWT_SECRET = jwtConfig.getJwtSecret();

const app = express();
const PORT = process.env.API_GATEWAY_PORT || 3080;

app.disable('x-powered-by');
// Behind a load balancer set GATEWAY_TRUST_PROXY (hop count or CIDR list) so req.ip is the
// real client. Default: do not trust X-Forwarded-For from the internet.
{
  const tp = process.env.GATEWAY_TRUST_PROXY;
  if (tp) app.set('trust proxy', /^\d+$/.test(tp) ? parseInt(tp, 10) : tp);
}

// ===== P0 SECURITY: Helmet.js for HTTP headers =====
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'", "ws://localhost:*", "wss://localhost:*"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false, // Required for some integrations
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  }
}));

// ===== P0 SECURITY: Rate Limiting =====
// Admin roles are exempt only when the role comes from a VERIFIED token (see shared/rate-limit-skip.js).
// /metrics and /api/circuit-breakers: Prometheus bearer METRICS_TOKEN or a verified global_admin JWT.
const requireOpsAccess = createOpsAccessMiddleware({ jwt, jwtConfig, secret: JWT_SECRET });
const skipRateLimitByRole = createSkipRateLimitByRole({ jwt, jwtConfig, secret: JWT_SECRET });

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: parseInt(process.env.GATEWAY_RATE_LIMIT_MAX || '10000', 10), // per 15 minutes
  message: { success: false, message: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipRateLimitByRole, // Skip for admins and dashboard routes
  skipSuccessfulRequests: true, // Don't count successful requests
  skipFailedRequests: false,
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  // failed login/refresh attempts per IP; development / test allow 10x more so test suites (npm run smoke) can be re-run
  max: parseInt(process.env.GATEWAY_AUTH_MAX_FAILURES || (['development', 'test'].includes((process.env.NODE_ENV || '').toLowerCase()) ? '200' : '20'), 10),
  message: { success: false, message: 'Too many login attempts, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  // Only failures count: legitimate users behind one NAT/proxy must not lock each other out.
  // (The auth-service additionally throttles failures per account.)
  skipSuccessfulRequests: true,
});

app.use(generalLimiter);

// ===== OAuth 2.1 for the MCP server: discovery documents and the public OAuth endpoints =====
// Served by mcp-service (the authorization server) and streamed through untouched: a connector (claude.ai, ChatGPT, Claude
// Code ...) has no FlowTicket session, no x-tenant-id and sends form-encoded bodies, so these paths must come BEFORE the
// CORS allow-list, the JSON parser, input sanitising and tenant checks. Only the exact paths below are forwarded. Discovery,
// registration, token and revocation answer cross-origin requests from any origin (browser based MCP clients need that; no
// cookies are involved, credentials are never accepted by these endpoints); /oauth/authorize is a browser navigation.
// Per-IP limits apply here, where req.ip is the real client (GATEWAY_TRUST_PROXY); mcp-service adds per-client limits.
const OAUTH_PUBLIC_ROUTES = new Map([
  ['GET /.well-known/oauth-protected-resource', { cors: true }],
  ['GET /.well-known/oauth-protected-resource/mcp', { cors: true }],
  ['GET /.well-known/oauth-authorization-server', { cors: true }],
  ['POST /oauth/register', { cors: true, limiter: 'register' }],
  ['GET /oauth/authorize', { cors: false, limiter: 'oauth' }],
  ['POST /oauth/token', { cors: true, limiter: 'oauth' }],
  ['POST /oauth/revoke', { cors: true, limiter: 'oauth' }],
]);
const oauthLimit = (windowMs, max, message) => rateLimit({
  windowMs, max, standardHeaders: true, legacyHeaders: false,
  message: { error: 'temporarily_unavailable', error_description: message },
});
// development / test allow 10x more registrations so the smoke tests can be re-run (same convention as the auth limiter above)
const OAUTH_DEV_SCALE = ['development', 'test'].includes((process.env.NODE_ENV || '').toLowerCase()) ? 10 : 1;
const OAUTH_LIMITERS = {
  register: oauthLimit(60 * 60 * 1000, parseInt(process.env.MCP_OAUTH_GATEWAY_REGISTER_MAX_PER_HOUR || String(60 * OAUTH_DEV_SCALE), 10), 'Too many registrations from this address. Try again later.'),
  oauth: oauthLimit(15 * 60 * 1000, parseInt(process.env.MCP_OAUTH_GATEWAY_MAX_PER_15MIN || '1500', 10), 'Too many requests from this address. Try again later.'),
};
const OAUTH_MAX_BYTES = 64 * 1024;
const OAUTH_FORWARD_HEADERS = ['content-type', 'accept', 'user-agent', 'content-length'];
const setOauthCors = (res) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'WWW-Authenticate', 'Cross-Origin-Resource-Policy': 'cross-origin', Vary: 'Origin' });
};
app.use((req, res, next) => {
  const path = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
  const key = `${req.method === 'HEAD' ? 'GET' : req.method} ${path.toLowerCase()}`;
  if (req.method === 'OPTIONS') {
    const route = [...OAUTH_PUBLIC_ROUTES.entries()].find(([k, v]) => v.cors && k.split(' ')[1] === path.toLowerCase());
    if (!route) return next();
    setOauthCors(res);
    res.set({ 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version', 'Access-Control-Max-Age': '600' });
    return res.status(204).end();
  }
  const route = OAUTH_PUBLIC_ROUTES.get(key);
  if (!route) return next();
  const forward = () => {
    const declared = parseInt(req.headers['content-length'] || '0', 10);
    if (declared > OAUTH_MAX_BYTES) return res.status(413).json({ error: 'invalid_request', error_description: 'The request is too large.' });
    if (route.cors) setOauthCors(res);
    const target = new URL(`${svc.mcp}${path}`);
    const headers = {};
    for (const name of OAUTH_FORWARD_HEADERS) if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    headers['x-forwarded-for'] = req.ip || req.socket?.remoteAddress || '';
    const proxyReq = http.request({ hostname: target.hostname, port: target.port, path: target.pathname + (req.url.includes('?') ? `?${req.url.split('?')[1]}` : ''), method: req.method, headers }, (proxyRes) => {
      res.status(proxyRes.statusCode || 502);
      for (const [name, value] of Object.entries(proxyRes.headers)) {
        if (!['connection', 'keep-alive', 'transfer-encoding', 'access-control-allow-origin'].includes(name) && !(route.cors && name === 'cross-origin-resource-policy')) res.set(name, value);
      }
      proxyRes.pipe(res);
    });
    proxyReq.setTimeout(15000, () => proxyReq.destroy(new Error('timeout')));
    proxyReq.on('error', () => {
      if (!res.headersSent) res.status(503).json({ error: 'temporarily_unavailable', error_description: 'The authorization server is unavailable.' });
    });
    let received = 0;
    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > OAUTH_MAX_BYTES) {
        proxyReq.destroy();
        if (!res.headersSent) res.status(413).json({ error: 'invalid_request', error_description: 'The request is too large.' });
        req.destroy();
      }
    });
    req.pipe(proxyReq);
  };
  return route.limiter ? OAUTH_LIMITERS[route.limiter](req, res, forward) : forward();
});

// Middleware
// Allowed browser origins (comma separated). Override in production with CORS_ORIGINS.
// Explicit allow-list, never "*" (credentials are enabled). The localhost defaults only apply
// in development/test; production without CORS_ORIGINS disables cross-origin browser access.
const DEV_CORS_ORIGINS = ['http://localhost:8082', 'http://localhost:8081', 'http://localhost:8080', 'http://localhost:5173', 'http://localhost:3000'];
export const corsAllowedOrigins = (env = process.env) => {
  if (env.CORS_ORIGINS) {
    return env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter((o) => o && o !== '*');
  }
  return jwtConfig.isProductionLike(env) ? [] : DEV_CORS_ORIGINS;
};
const ALLOWED_ORIGINS = corsAllowedOrigins();
if (ALLOWED_ORIGINS.length === 0) {
  console.warn('GATEWAY: CORS_ORIGINS is not set - cross-origin browser requests are disabled.');
}

// ===== Public "Submit a request" forms: GET config / POST submission / OPTIONS preflight =====
// Mounted BEFORE the CORS allow-list on purpose: which websites may use a form is a per-tenant setting (Settings > Integrations >
// Connect your systems), so the integration engine decides the Access-Control-* headers from the form's own list. The gateway only
// tells it whether the browser page belongs to the app itself (CORS_ORIGINS, or the same host the request came to) via a header it
// always overwrites. No JWT and no x-tenant-id: the unguessable URL token selects the tenant. Bodies are size-capped and streamed
// through untouched; the engine rate-limits per IP, per visitor and per form.
const FORM_MAX_BYTES = 40 * 1024;
// A form with attachments switched on posts multipart/form-data. The gateway only enforces the server-wide ceiling here (the global
// upload policy plus a little for the text fields); the integration engine applies the form's own, smaller limits and refuses
// attachments outright when the form does not take them.
const FORM_UPLOAD_MAX_BYTES = resolveUploadLimits(process.env).maxRequestBytes + 256 * 1024;
const FORM_PATH_RE = /^\/[A-Za-z0-9_-]{20,64}$/;
const FORM_METHODS = new Set(['GET', 'POST', 'OPTIONS']);
const hostOfOrigin = (origin) => {
  try { return new URL(origin).host.toLowerCase(); } catch { return null; }
};
app.use('/api/inbound/forms', (req, res) => {
  if (!FORM_METHODS.has(req.method)) return res.status(405).set('Allow', 'GET, POST, OPTIONS').json({ success: false, error: 'Method not allowed' });
  if (!FORM_PATH_RE.test(req.path)) return res.status(404).json({ success: false, error: 'Unknown inbound endpoint' });
  const declared = parseInt(req.headers['content-length'] || '0', 10);
  const multipart = req.method === 'POST' && /^multipart\/form-data\b/i.test(String(req.headers['content-type'] || ''));
  const maxBytes = multipart ? FORM_UPLOAD_MAX_BYTES : FORM_MAX_BYTES;
  if (declared > maxBytes) return res.status(413).json({ success: false, error: multipart ? 'The files are too large.' : 'Payload too large' });
  const target = new URL(`${svc.integration}/api/inbound/forms${req.path}`);
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const ownHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  const firstParty = Boolean(origin) && (ALLOWED_ORIGINS.includes(origin) || (ownHost !== '' && hostOfOrigin(origin) === ownHost));
  const headers = { 'x-forwarded-for': req.ip || req.socket?.remoteAddress || '', 'x-ft-first-party-origin': firstParty ? '1' : '0' };
  for (const name of ['content-type', 'content-length', 'accept', 'origin']) if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
  const proxyReq = http.request({ hostname: target.hostname, port: target.port, path: target.pathname, method: req.method, headers }, (proxyRes) => {
    res.status(proxyRes.statusCode || 502);
    for (const [name, value] of Object.entries(proxyRes.headers)) {
      if (!['connection', 'keep-alive', 'transfer-encoding'].includes(name)) res.set(name, value);
    }
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    proxyRes.pipe(res);
  });
  proxyReq.setTimeout(30000, () => proxyReq.destroy(new Error('timeout')));
  proxyReq.on('error', () => {
    if (!res.headersSent) res.status(503).json({ success: false, error: 'The form is temporarily unavailable. Please try again in a minute.' });
  });
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > maxBytes) {
      proxyReq.destroy();
      if (!res.headersSent) res.status(413).json({ success: false, error: 'Payload too large' });
      req.destroy();
    }
  });
  req.pipe(proxyReq);
});

app.use(cors({
  origin: (origin, callback) => {
    // Non-browser clients send no Origin header; browsers must be on the allow-list.
    callback(null, !origin || ALLOWED_ORIGINS.includes(origin));
  },
  credentials: true,
  // Allow distributed tracing headers for Elastic APM Service Map
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-API-Key',
    'Accept',
    'Mcp-Session-Id',
    'Mcp-Protocol-Version',
    'x-tenant-id',
    'x-request-id',
    // W3C Trace Context headers
    'traceparent',
    'tracestate',
    // Elastic APM specific
    'elastic-apm-traceparent',
    // Zipkin/B3 headers
    'x-b3-traceid',
    'x-b3-spanid',
    'x-b3-sampled'
  ],
  exposedHeaders: [
    'traceparent',
    'tracestate',
    'Mcp-Session-Id'
  ]
}));
// ===== Inbound channels: e-mail-to-ticket, inbound webhooks, Slack slash command =====
// Public receivers (no JWT, no x-tenant-id): the unguessable URL token identifies the tenant and the integration engine
// verifies provider signatures / HMACs. They MUST be mounted before express.json, sanitizeInput, validateRequest and the
// tenant-header check below: HMAC verification needs the byte-exact body, mail providers post multipart/form-data and
// none of them can send our headers. The body is streamed through untouched (size-capped).
const INBOUND_MAX_BYTES = 45 * 1024 * 1024;
app.post('/api/inbound/*', (req, res) => {
  const declared = parseInt(req.headers['content-length'] || '0', 10);
  if (declared > INBOUND_MAX_BYTES) {
    return res.status(413).json({ success: false, message: 'Payload too large' });
  }
  const target = new URL(`${svc.integration}${req.originalUrl}`);
  const headers = { ...req.headers };
  delete headers.host;
  delete headers['x-real-ip'];
  delete headers['x-tenant-id'];
  headers['x-forwarded-for'] = req.ip || req.socket?.remoteAddress || '';
  const proxyReq = http.request({ hostname: target.hostname, port: target.port, path: target.pathname + target.search, method: 'POST', headers }, (proxyRes) => {
    res.status(proxyRes.statusCode || 502);
    for (const [key, value] of Object.entries(proxyRes.headers)) res.set(key, value);
    proxyRes.pipe(res);
  });
  proxyReq.setTimeout(30000, () => proxyReq.destroy(new Error('timeout')));
  proxyReq.on('error', () => {
    if (!res.headersSent) res.status(503).json({ success: false, message: 'Inbound service unavailable' });
  });
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > INBOUND_MAX_BYTES) {
      proxyReq.destroy();
      if (!res.headersSent) res.status(413).json({ success: false, message: 'Payload too large' });
      req.destroy();
    }
  });
  req.pipe(proxyReq);
});

// ===== Workflow "Webhook" trigger: public, signed (X-Webhook-Timestamp / X-Webhook-Signature) =====
// Like the inbound channels above: no JWT, no x-tenant-id, mounted before express.json because the HMAC covers the exact
// bytes. Only the headers the workflow service needs are forwarded (never Authorization / x-tenant-id), the body is
// size-capped, and the workflow service verifies the per-workflow secret, the replay window and the rate limit.
const WORKFLOW_HOOK_MAX_BYTES = 256 * 1024;
const WORKFLOW_HOOK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
app.post('/api/workflow-hooks/:workflowId', (req, res) => {
  if (!WORKFLOW_HOOK_ID_RE.test(req.params.workflowId)) {
    return res.status(401).json({ success: false, code: 'INVALID_SIGNATURE', error: 'Invalid webhook signature' });
  }
  const declared = parseInt(req.headers['content-length'] || '0', 10);
  if (declared > WORKFLOW_HOOK_MAX_BYTES) {
    return res.status(413).json({ success: false, code: 'PAYLOAD_TOO_LARGE', error: 'Payload too large' });
  }
  const target = new URL(`${svc.workflow}/hooks/${req.params.workflowId}`);
  const headers = {
    'content-type': req.headers['content-type'] || 'application/json',
    'x-forwarded-for': req.ip || req.socket?.remoteAddress || ''
  };
  if (req.headers['content-length'] !== undefined) headers['content-length'] = req.headers['content-length'];
  for (const name of ['x-webhook-signature', 'x-webhook-timestamp']) {
    if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
  }
  const proxyReq = http.request({ hostname: target.hostname, port: target.port, path: target.pathname, method: 'POST', headers }, (proxyRes) => {
    res.status(proxyRes.statusCode || 502);
    for (const name of ['content-type', 'retry-after']) if (proxyRes.headers[name]) res.set(name, proxyRes.headers[name]);
    proxyRes.pipe(res);
  });
  proxyReq.setTimeout(30000, () => proxyReq.destroy(new Error('timeout')));
  proxyReq.on('error', () => {
    if (!res.headersSent) res.status(503).json({ success: false, error: 'Workflow service unavailable' });
  });
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > WORKFLOW_HOOK_MAX_BYTES) {
      proxyReq.destroy();
      if (!res.headersSent) res.status(413).json({ success: false, code: 'PAYLOAD_TOO_LARGE', error: 'Payload too large' });
      req.destroy();
    }
  });
  req.pipe(proxyReq);
});

// ===== Custom field "Webhook" data source: public, signed push (X-Webhook-Timestamp / X-Webhook-Signature) =====
// POST /api/custom-field-hooks/:id -> ticket service POST /hooks/data-sources/:id. Same rules as the workflow webhook above:
// no JWT, mounted before express.json (the HMAC covers the exact bytes), only the signature headers are forwarded, size
// capped; the ticket service verifies the per-source secret, the replay window and the rate limit.
const DATA_SOURCE_HOOK_MAX_BYTES = 2 * 1024 * 1024;
app.post('/api/custom-field-hooks/:sourceId', (req, res) => {
  if (!WORKFLOW_HOOK_ID_RE.test(req.params.sourceId)) {
    return res.status(401).json({ success: false, code: 'INVALID_SIGNATURE', error: 'Invalid webhook signature' });
  }
  const declared = parseInt(req.headers['content-length'] || '0', 10);
  if (declared > DATA_SOURCE_HOOK_MAX_BYTES) {
    return res.status(413).json({ success: false, code: 'PAYLOAD_TOO_LARGE', error: 'Payload too large' });
  }
  const target = new URL(`${svc.ticket}/hooks/data-sources/${req.params.sourceId}`);
  const headers = {
    'content-type': req.headers['content-type'] || 'application/json',
    'x-forwarded-for': req.ip || req.socket?.remoteAddress || ''
  };
  if (req.headers['content-length'] !== undefined) headers['content-length'] = req.headers['content-length'];
  for (const name of ['x-webhook-signature', 'x-webhook-timestamp']) {
    if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
  }
  const proxyReq = http.request({ hostname: target.hostname, port: target.port, path: target.pathname, method: 'POST', headers }, (proxyRes) => {
    res.status(proxyRes.statusCode || 502);
    for (const name of ['content-type', 'retry-after']) if (proxyRes.headers[name]) res.set(name, proxyRes.headers[name]);
    proxyRes.pipe(res);
  });
  proxyReq.setTimeout(30000, () => proxyReq.destroy(new Error('timeout')));
  proxyReq.on('error', () => {
    if (!res.headersSent) res.status(503).json({ success: false, error: 'Ticket service unavailable' });
  });
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > DATA_SOURCE_HOOK_MAX_BYTES) {
      proxyReq.destroy();
      if (!res.headersSent) res.status(413).json({ success: false, code: 'PAYLOAD_TOO_LARGE', error: 'Payload too large' });
      req.destroy();
    }
  });
  req.pipe(proxyReq);
});

// The MCP endpoint (/mcp) is streamed to the MCP server untouched (see "MCP server" below); everything else is parsed here.
// JSON bodies: 1 MB everywhere (a tenant logo data URI is the largest legitimate payload, ~600 KB); a data import carries a
// whole export of tickets and users, so only that route may send up to 10 MB. Anything larger gets 413 with a plain message.
const jsonBody = express.json({ limit: '1mb' });
const jsonBodyLarge = express.json({ limit: '10mb' });
app.use((req, res, next) => {
  if (req.path === '/mcp') return next();
  return (req.path.startsWith('/api/data-import') ? jsonBodyLarge : jsonBody)(req, res, next);
});
// Null bytes, __proto__ keys and nesting bombs are refused for every service in one place (see shared/validate.js).
app.use(rejectUnsafeInput);
app.use(metricsMiddleware);

// ===== P0 SECURITY: Input Sanitization Middleware =====
const sanitizeInput = (req, res, next) => {
  // Sanitize query params
  if (req.query) {
    req.query = sanitizeValue(req.query);
  }
  // Paging parameters are bounded for every list endpoint here, in the query string that is forwarded to the service
  // (limit <= 500, 1000 for data import; anything that is not a positive whole number is dropped).
  const qIndex = req.url.indexOf('?');
  if (qIndex !== -1) {
    const normalized = normalizePagingSearch(req.url.slice(qIndex + 1), { maxLimit: req.path.startsWith('/api/data-import') ? 1000 : 500 });
    req.url = req.url.slice(0, qIndex) + (normalized ? `?${normalized}` : '');
  }
  
  // Sanitize body
  if (req.body) {
    req.body = sanitizeValue(req.body);
  }
  
  // Sanitize params
  if (req.params) {
    req.params = sanitizeValue(req.params);
  }

  next();
};

app.use(sanitizeInput);

// ===== P0 SECURITY: Request Validation =====
const validateRequest = (req, res, next) => {
  // Validate Content-Type for POST/PUT/PATCH
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
    const contentType = req.headers['content-type'];
    if (contentType && !contentType.includes('application/json') && !contentType.includes('multipart/form-data')) {
      return res.status(415).json({
        success: false,
        message: 'Unsupported Media Type. Use application/json or multipart/form-data.'
      });
    }
  }
  next();
};

app.use(validateRequest);

// P0 Security Fix: Tenant ID validation middleware
//
// NOTE: this middleware is mounted with app.use('/api', ...), so req.path does NOT include
// the '/api' prefix (e.g. POST /api/auth/login arrives here as '/auth/login').
// Public endpoints below therefore must be listed WITHOUT the '/api' prefix; otherwise
// login/signup would be rejected with MISSING_TENANT_ID before a tenant is known.
const PUBLIC_API_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/signup',
  '/auth/refresh',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/invite/info', // invitation accept page: the invitee has no session yet
  '/auth/invite/accept',
  '/auth/2fa/login', // second step of sign-in: the caller only holds an mfa_token, not an access token
  '/csat/respond', // one-click CSAT feedback from the "ticket resolved" e-mail: the signed token is the credential
  '/platform/status', // maintenance banner / screen: must answer before anyone is signed in
  '/plans', // public plan catalog behind /pricing and the sign-up plan picker
  '/interest', // landing page "I'm interested" form (POST only is public in the tenant-service rules)
  '/ws/info'
]);

const validateTenantId = (req, res, next) => {
  // CORS preflight requests never carry custom headers
  if (req.method === 'OPTIONS') {
    return next();
  }

  // Public shared report access (no auth required)
  if (req.path.startsWith('/reports/shared/')) {
    return next();
  }

  if (PUBLIC_API_PATHS.has(req.path)) {
    return next();
  }

  // Resolve tenant from the x-tenant-id header, falling back to the tenant claim of the
  // bearer token. The downstream services verify the token signature and re-check the
  // tenant, so this fallback is only a convenience for clients that omit the header.
  if (!req.headers['x-tenant-id']) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const payload = JSON.parse(Buffer.from(authHeader.split(' ')[1].split('.')[1], 'base64url').toString());
        if (payload && typeof payload.tenantId === 'string' && payload.tenantId) {
          req.headers['x-tenant-id'] = payload.tenantId;
        }
      } catch (e) {
        // Malformed token: fall through to the missing-header response below
      }
    }
  }

  // Check for x-tenant-id header
  const tenantId = req.headers['x-tenant-id'];
  if (!tenantId) {
    console.log(`🚫 GATEWAY: Missing x-tenant-id header for ${req.method} ${req.path}`);
    return res.status(400).json({
      success: false,
      message: 'Missing x-tenant-id header. Multi-tenant access requires tenant identification.',
      code: 'MISSING_TENANT_ID'
    });
  }

  // Validate tenant ID format (basic validation)
  if (typeof tenantId !== 'string' || tenantId.trim().length === 0) {
    console.log(`🚫 GATEWAY: Invalid x-tenant-id format: ${tenantId}`);
    return res.status(400).json({
      success: false,
      message: 'Invalid x-tenant-id format. Tenant ID must be a non-empty string.',
      code: 'INVALID_TENANT_ID'
    });
  }

  // Shape check only (authorisation against the verified token happens downstream).
  const tenantParts = tenantId.split(',').map((t) => t.trim());
  if (tenantParts.length > 5 || !tenantParts.every((t) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t))) {
    return res.status(400).json({
      success: false,
      message: 'Invalid x-tenant-id format. Tenant ID must be a UUID.',
      code: 'INVALID_TENANT_ID'
    });
  }

  next();
};

// API keys (X-API-Key / Authorization: Bearer ft_...): resolved here into a short-lived tenant-scoped token so every
// middleware below and every service sees an ordinary authenticated principal. Must run before tenant validation.
const apiKeyPool = createPolicyPool();
// Per-key rate limit: counters are shared between gateway workers through Redis when it is reachable (REDIS_URL / REDIS_HOST,
// or the local development default), otherwise each worker counts for itself. Redis being down never blocks a request.
const keyRateLimitRedis = process.env.API_KEY_RATE_LIMIT_REDIS === 'false' || (jwtConfig.isProductionLike() && !process.env.REDIS_URL && !process.env.REDIS_HOST)
  ? null
  : createOptionalRedis(createRedisClient, { url: process.env.REDIS_URL, name: 'gateway api-key rate limit' });
const apiKeyRateLimiter = createKeyRateLimiter({ redis: keyRateLimitRedis });
app.use('/api', createApiKeyMiddleware({ pool: apiKeyPool, jwt, secret: JWT_SECRET, rateLimiter: apiKeyRateLimiter }));

// Platform switches (Admin > Settings): maintenance mode is enforced here, debug mode turns on request logging.
const platformSettings = createPlatformSettings({ pool: createSettingsPool() });
const debugLog = createDebugLogger(platformSettings, 'gateway');
app.use('/api', (req, res, next) => {
  if (debugLog.enabled()) {
    const started = Date.now();
    res.on('finish', () => debugLog(`${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - started} ms)`));
  }
  next();
});
app.use('/api', createMaintenanceMiddleware({ jwt, jwtConfig, secret: JWT_SECRET, settings: platformSettings }));

// Apply tenant validation to all API routes
app.use('/api', validateTenantId);

// Tenant security policy: IP allowlist for every authenticated request (global admins exempt; policy cached <= 60 s).
// req.ip honours GATEWAY_TRUST_PROXY above.
const ipAllowlist = createIpAllowlistMiddleware({
  jwt,
  jwtConfig,
  secret: JWT_SECRET,
  policyStore: createPolicyStore({ pool: createPolicyPool() }),
  skipPaths: ['/auth/logout'],
});
app.use('/api', ipAllowlist);

// Apply plan-aware API rate limiting (checks monthly quota)
app.use('/api', requireApiRateLimit);

// ===== MCP server (https://<host>/mcp): AI assistants (Claude, Cursor, VS Code, ChatGPT ...) =====
// Same front door as /api: an API key (Authorization: Bearer ft_... or X-API-Key) becomes a short-lived signed token
// for the key's member and scopes (surface 'mcp'), then maintenance mode, the tenant IP allow-list and the monthly
// API quota apply exactly as for /api. A normal user token works too. The body is NOT parsed or sanitised here
// (JSON-RPC must arrive byte for byte); the MCP server sanitises tool arguments itself and calls the services with the
// caller's token, so every role check of the services still applies. Only mcp-service listens behind this route.
const MCP_MAX_BYTES = 1024 * 1024;
const MCP_FORWARD_HEADERS = ['authorization', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id', 'user-agent'];
app.use('/mcp', createOAuthTokenMiddleware({ pool: apiKeyPool, jwt, secret: JWT_SECRET }));
app.use('/mcp', createApiKeyMiddleware({ pool: apiKeyPool, jwt, secret: JWT_SECRET, surface: 'mcp', rateLimiter: apiKeyRateLimiter }));
app.use('/mcp', createMaintenanceMiddleware({ jwt, jwtConfig, secret: JWT_SECRET, settings: platformSettings }));
app.use('/mcp', ipAllowlist);
app.use('/mcp', requireApiRateLimit);
app.all('/mcp', (req, res) => {
  const declared = parseInt(req.headers['content-length'] || '0', 10);
  if (declared > MCP_MAX_BYTES) {
    return res.status(413).json({ jsonrpc: '2.0', error: { code: -32600, message: 'Request too large' }, id: null });
  }
  const target = new URL(`${svc.mcp}/mcp`);
  const headers = {};
  for (const name of MCP_FORWARD_HEADERS) if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  if (req.headers['content-length'] !== undefined) headers['content-length'] = req.headers['content-length'];
  headers['x-forwarded-for'] = req.ip || req.socket?.remoteAddress || '';
  const proxyReq = http.request({ hostname: target.hostname, port: target.port, path: target.pathname, method: req.method, headers }, (proxyRes) => {
    res.status(proxyRes.statusCode || 502);
    for (const [key, value] of Object.entries(proxyRes.headers)) {
      if (!['connection', 'keep-alive', 'transfer-encoding'].includes(key)) res.set(key, value);
    }
    proxyRes.pipe(res);
  });
  proxyReq.setTimeout(120000, () => proxyReq.destroy(new Error('timeout')));
  proxyReq.on('error', () => {
    if (!res.headersSent) res.status(503).json({ jsonrpc: '2.0', error: { code: -32000, message: 'The MCP server is unavailable' }, id: null });
  });
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > MCP_MAX_BYTES) {
      proxyReq.destroy();
      if (!res.headersSent) res.status(413).json({ jsonrpc: '2.0', error: { code: -32600, message: 'Request too large' }, id: null });
      req.destroy();
    }
  });
  req.pipe(proxyReq);
});

// ===== P0 SECURITY: Circuit Breaker Pattern =====
class CircuitBreaker {
  constructor(name, options = {}) {
    this.name = name;
    this.state = 'CLOSED'; // CLOSED, OPEN, HALF_OPEN
    this.failureCount = 0;
    this.successCount = 0;
    this.lastFailureTime = null;
    this.failureThreshold = options.failureThreshold || 5;
    this.successThreshold = options.successThreshold || 3;
    this.timeout = options.timeout || 30000; // 30 seconds
  }

  canRequest() {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      // Check if timeout has passed
      if (Date.now() - this.lastFailureTime >= this.timeout) {
        this.state = 'HALF_OPEN';
        console.log(`🔄 Circuit ${this.name}: HALF_OPEN (testing recovery)`);
        return true;
      }
      return false;
    }
    return true; // HALF_OPEN allows requests
  }

  recordSuccess() {
    if (this.state === 'HALF_OPEN') {
      this.successCount++;
      if (this.successCount >= this.successThreshold) {
        this.state = 'CLOSED';
        this.failureCount = 0;
        this.successCount = 0;
        console.log(`✅ Circuit ${this.name}: CLOSED (recovered)`);
      }
    } else {
      this.failureCount = 0;
    }
  }

  recordFailure() {
    this.failureCount++;
    this.lastFailureTime = Date.now();
    this.successCount = 0;
    
    if (this.failureCount >= this.failureThreshold) {
      this.state = 'OPEN';
      console.log(`🔴 Circuit ${this.name}: OPEN (service unavailable)`);
    }
  }

  getStatus() {
    return {
      name: this.name,
      state: this.state,
      failureCount: this.failureCount,
      successCount: this.successCount
    };
  }
}

// Circuit breakers for each service
const circuitBreakers = {
  'auth-service': new CircuitBreaker('auth-service'),
  'ticket-service': new CircuitBreaker('ticket-service'),
  'user-service': new CircuitBreaker('user-service'),
  'tenant-service': new CircuitBreaker('tenant-service'),
  'analytics-service': new CircuitBreaker('analytics-service'),
  'workflow-service': new CircuitBreaker('workflow-service'),
  'cmdb-service': new CircuitBreaker('cmdb-service'),
  'notification-service': new CircuitBreaker('notification-service'),
  'search-service': new CircuitBreaker('search-service'),
  'knowledge-base-service': new CircuitBreaker('knowledge-base-service'),
  'sla-service': new CircuitBreaker('sla-service'),
  'default': new CircuitBreaker('default')
};

// Get circuit breaker for a service port
function getCircuitBreaker(port) {
  const serviceMap = {
    3001: 'auth-service',
    3002: 'ticket-service',
    3004: 'user-service',
    3005: 'tenant-service',
    3003: 'analytics-service',
    3006: 'workflow-service',
    3012: 'cmdb-service',
    3009: 'notification-service',
    3019: 'search-service',
    3008: 'knowledge-base-service',
    3016: 'sla-service'
  };
  return circuitBreakers[serviceMap[port]] || circuitBreakers['default'];
}

// Circuit breaker status endpoint
app.get('/api/circuit-breakers', requireOpsAccess, (req, res) => {
  const status = {};
  for (const [name, breaker] of Object.entries(circuitBreakers)) {
    status[name] = breaker.getStatus();
  }
  res.json({ success: true, circuitBreakers: status });
});

// Metrics endpoint
app.get('/metrics', requireOpsAccess, async (req, res) => {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

// Health check
app.get('/health', (req, res) => {
  res.json({ service: 'api-gateway-direct', status: 'healthy', timestamp: new Date().toISOString() });
});

// Public platform state for the UI: maintenance banner / screen and whether plan limits are enforced on this install.
app.get('/api/platform/status', async (req, res) => {
  const maintenance = await platformSettings.get('maintenance_mode');
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    data: {
      maintenance: { enabled: Boolean(maintenance?.enabled), message: maintenance?.message || null },
      planEnforcement: isPlanEnforcementEnabled(),
    },
  });
});

// Health of the gateway and every registered service (global administrators; Admin > Operations > System health).
app.get('/api/system/health', requireOpsAccess, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: await collectSystemHealth({ services: SERVICES, resolveUrl: (key) => serviceUrl(key) }) });
});

// Simple proxy function using native http with circuit breaker
async function simpleProxy(targetUrl, req, res) {
  const url = new URL(targetUrl);
  const circuitBreaker = getCircuitBreaker(parseInt(url.port));
  
  // Check circuit breaker state
  if (!circuitBreaker.canRequest()) {
    console.log(`🔴 Circuit breaker OPEN for ${url.port} - rejecting request`);
    return res.status(503).json({
      success: false,
      message: 'Service temporarily unavailable. Please try again later.',
      code: 'CIRCUIT_BREAKER_OPEN'
    });
  }

  try {
    console.log(`🔄 Proxying ${req.method} ${req.originalUrl} to ${targetUrl}`);
    
    // Extract distributed tracing headers (for Elastic APM Service Map)
    const traceHeaders = {};
    const tracingHeaderNames = [
      'traceparent',      // W3C Trace Context
      'tracestate',       // W3C Trace Context
      'elastic-apm-traceparent',  // Elastic specific
      'x-b3-traceid',     // Zipkin/B3
      'x-b3-spanid',      // Zipkin/B3
      'x-b3-sampled'      // Zipkin/B3
    ];
    
    tracingHeaderNames.forEach(headerName => {
      if (req.headers[headerName]) {
        traceHeaders[headerName] = req.headers[headerName];
      }
    });
    
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + (url.search || ''),
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        ...req.headers,
        ...traceHeaders  // Ensure trace headers are forwarded
      }
    };

    // Remove host header to avoid conflicts
    delete options.headers.host;

    // Never forward a client-supplied X-Forwarded-For: downstream services (login throttling,
    // risk scoring) rely on it, so the gateway sets it from the connection it actually saw.
    delete options.headers['x-forwarded-for'];
    delete options.headers['x-real-ip'];
    options.headers['x-forwarded-for'] = req.ip || req.socket?.remoteAddress || '';

    // Handle request data and set Content-Length if needed.
    // JSON bodies were already parsed (and sanitized) by express.json(), so they are re-serialized.
    // Anything else (multipart file uploads, raw bodies) was NOT consumed and is streamed through.
    let postData = '';
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const streamBody = hasBody && !req.is('application/json') &&
      (req.headers['content-length'] !== undefined || req.headers['transfer-encoding'] !== undefined);
    if (hasBody && !streamBody && req.body && Object.keys(req.body).length > 0) {
      postData = JSON.stringify(req.body);
      options.headers['Content-Length'] = Buffer.byteLength(postData);
      options.headers['Content-Type'] = 'application/json';
    } else if (hasBody && !streamBody) {
      // Empty JSON body: do not forward a stale Content-Length from the original request
      delete options.headers['content-length'];
      delete options.headers['transfer-encoding'];
      options.headers['Content-Length'] = 0;
    }

    const protocol = url.protocol === 'https:' ? await import('https') : await import('http');
    
    const proxyReq = protocol.default.request(options, (proxyRes) => {
      // Record success for circuit breaker
      circuitBreaker.recordSuccess();
      
      // Error responses (small JSON) are read in full and cleaned: a service that answers with SQL or stack text in `details`
      // (or with a database complaint about the caller's own input) never leaks it to the browser; the original is logged here.
      // An HTML error page (Express' default "Cannot PUT /x" or a stack trace) is replaced by the same plain JSON the app uses.
      if (proxyRes.statusCode >= 400 && /html/i.test(String(proxyRes.headers['content-type'] || ''))) {
        proxyRes.resume();
        proxyRes.on('end', () => {
          if (res.headersSent) return;
          if (proxyRes.statusCode >= 500) console.error(`Service answered ${proxyRes.statusCode} with an HTML page on ${req.method} ${req.originalUrl.split('?')[0]}`);
          res.status(proxyRes.statusCode).json({ success: false, error: statusText(proxyRes.statusCode) });
        });
        return;
      }
      if (proxyRes.statusCode >= 400 && /json/i.test(String(proxyRes.headers['content-type'] || ''))) {
        const chunks = [];
        let size = 0;
        proxyRes.on('data', (chunk) => { size += chunk.length; if (size <= 1024 * 1024) chunks.push(chunk); });
        proxyRes.on('end', () => {
          let out = Buffer.concat(chunks);
          let status = proxyRes.statusCode;
          try {
            const scrubbed = scrubErrorBody(status, JSON.parse(out.toString('utf8')));
            if (scrubbed.changed) {
              console.error(`Service error ${status} on ${req.method} ${req.originalUrl.split('?')[0]}: ${JSON.stringify(scrubbed.original.body).slice(0, 500)}`);
              status = scrubbed.status;
              out = Buffer.from(JSON.stringify(scrubbed.body));
            }
          } catch { /* not JSON after all: forward as is */ }
          res.status(status);
          Object.keys(proxyRes.headers).forEach((key) => { if (!['content-length', 'transfer-encoding'].includes(key)) res.set(key, proxyRes.headers[key]); });
          res.set('content-length', String(out.length));
          res.end(out);
        });
        proxyRes.on('error', () => { if (!res.headersSent) res.status(502).json({ success: false, error: 'The service is not reachable right now. Try again in a moment.' }); });
        return;
      }

      res.status(proxyRes.statusCode);
      
      // Forward response headers
      Object.keys(proxyRes.headers).forEach(key => {
        res.set(key, proxyRes.headers[key]);
      });

      proxyRes.pipe(res);
    });

    proxyReq.on('error', (err) => {
      console.error('❌ Proxy error:', err.message);
      // Record failure for circuit breaker
      circuitBreaker.recordFailure();
      if (!res.headersSent) {
        res.status(503).json({ 
          success: false,
          error: 'Service unavailable',
          message: 'The requested service is temporarily unavailable.'
        });
      }
    });

    proxyReq.setTimeout(30000, () => {
      console.error('⏰ Proxy timeout');
      proxyReq.destroy();
      // Record failure for circuit breaker
      circuitBreaker.recordFailure();
      if (!res.headersSent) {
        res.status(504).json({ 
          success: false,
          error: 'Gateway timeout',
          message: 'The service took too long to respond.'
        });
      }
    });

    // Write request body data if present
    if (streamBody) {
      req.pipe(proxyReq);
      return;
    }
    if (postData) {
      proxyReq.write(postData);
    }

    proxyReq.end();

  } catch (error) {
    console.error('❌ Proxy setup error:', error.message);
    // Record failure for circuit breaker
    circuitBreaker.recordFailure();
    if (!res.headersSent) {
      res.status(503).json({ 
        success: false,
        error: 'Service unavailable',
        message: 'Failed to connect to the requested service.'
      });
    }
  }
}


// Append the original query string (if any) to a proxied path
const withQuery = (req, path) => `${path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;

// Auth routes - Apply stricter rate limiting for auth endpoints
app.all('/api/auth/*', authLimiter, (req, res) => {
  const targetPath = req.path.replace('/api/auth', '');
  const targetUrl = `${svc.auth}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// CSAT (public signed-link feedback + summary) and canned responses are served by the ticket service
app.all('/api/csat*', (req, res) => {
  simpleProxy(`${svc.ticket}${withQuery(req, req.path.replace('/api/csat', '/csat'))}`, req, res);
});
app.all('/api/canned-responses*', (req, res) => {
  simpleProxy(`${svc.ticket}${withQuery(req, req.path.replace('/api/canned-responses', '/canned-responses'))}`, req, res);
});

// Search routes (handled by search service)
app.all('/api/search*', (req, res) => {
  const targetUrl = `${svc.search}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Ticket attachments by ticket id (files-service): POST uploads (multipart, tickets:write for API keys), GET lists / downloads
// (tickets:read). This is the only file route an API key can reach; it streams the multipart body through untouched.
app.all('/api/tickets/:ticketId/attachments*', (req, res) => {
  if (!['GET', 'POST'].includes(req.method)) return res.status(405).set('Allow', 'GET, POST').json({ success: false, message: 'Method not allowed' });
  simpleProxy(`${svc.files}${withQuery(req, req.path.replace('/api/tickets', '/tickets'))}`, req, res);
});

// Ticket <-> Configuration Item links (ticket-service defines these WITH the /api prefix)
app.all('/api/tickets/:ticketId/configuration-items*', (req, res) => {
  simpleProxy(`${svc.ticket}${withQuery(req, req.path)}`, req, res);
});
app.all('/api/configuration-items/:ciId/tickets', (req, res) => {
  simpleProxy(`${svc.ticket}${withQuery(req, req.path)}`, req, res);
});

// Tickets routes  
app.all('/api/tickets*', (req, res) => {
  // Integrations expect REST semantics: PATCH /api/tickets/:id (partial update) is the ticket service's PUT, which already
  // only changes the fields it is sent. Only a single ticket is mapped (not comments, bulk routes ...).
  if (req.method === 'PATCH' && /^\/api\/tickets\/[^/]+$/.test(req.path)) req.method = 'PUT';
  const targetPath = req.path.replace('/api/tickets', '/tickets');
  const targetUrl = `${svc.ticket}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// CMDB routes - handle different endpoint patterns
// v2 API routes (map /api/cmdb/v2/* to /api/v2/*)
app.all('/api/cmdb/v2*', (req, res) => {
  const targetPath = req.path.replace('/api/cmdb/v2', '/api/v2');
  const targetUrl = `${svc.cmdb}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Other CMDB routes (keep full path for /api/cmdb/*)
app.all('/api/cmdb*', (req, res) => {
  const targetPath = req.path; // Keep the full path including /api/cmdb
  const targetUrl = `${svc.cmdb}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Business services (CMDB service defines them without the /cmdb prefix)
app.all('/api/business-services*', (req, res) => {
  simpleProxy(`${svc.cmdb}${withQuery(req, req.path)}`, req, res);
});

// CMDB asset types (CMDB service)
app.all('/api/asset-types*', (req, res) => {
  const targetUrl = `${svc.cmdb}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Configuration Items routes (CMDB service)
app.all('/api/configuration-items*', (req, res) => {
  const targetUrl = `${svc.cmdb}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Relationships routes (CMDB service)
app.all('/api/relationships*', (req, res) => {
  const targetUrl = `${svc.cmdb}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Tenants management (handled by tenant service) - note: plural "tenants" to singular "tenant"
app.all('/api/tenants*', (req, res) => {
  const targetPath = req.path.replace('/api/tenants', '/tenant');
  const targetUrl = `${svc.tenant}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Custom field data sources are served by the ticket service (GET/POST/PUT/DELETE /custom-fields/data-sources,
// POST /custom-fields/data-sources/:id/test) through the generic /api/custom-fields rule below.
//
// The ticket service also serves dynamic fields, templates, analytics, JSON import/export and validate-name
// (/custom-fields/dynamic*, /templates*, /analytics, /import/json, /export/json, /validate-name), so they need no
// dedicated gateway rule either.

// Custom Fields Workflows routes (handled by workflow service) - MUST come before generic custom-fields
app.all('/api/custom-fields-workflows*', (req, res) => {
  const targetUrl = `${svc.workflow}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Custom Fields routes (handled by ticket service)
app.all('/api/custom-fields*', (req, res) => {
  const targetPath = req.path.replace('/api/custom-fields', '/custom-fields');
  const targetUrl = `${svc.ticket}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Authentication routes (redirect to auth service, not SSO service for standard auth)
app.all('/api/auth*', (req, res) => {
  const targetUrl = `${svc.auth}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// SSO routes (new enterprise SSO service)
app.all('/auth*', (req, res) => {
  const targetUrl = `${svc.sso}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Tenant SSO settings (OpenID Connect) for administrators: /api/sso/oidc/* -> sso-service /sso/oidc/*
// (under /api so the tenant check and the IP allowlist apply)
app.all('/api/sso*', (req, res) => {
  const targetPath = req.path.replace('/api/sso', '/sso');
  const targetUrl = `${svc.sso}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/sso*', (req, res) => {
  const targetUrl = `${svc.sso}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Current-user profile alias (user-service serves GET/PUT /users/me)
app.all('/api/profile', (req, res) => {
  simpleProxy(`${svc.user}${withQuery(req, '/users/me')}`, req, res);
});

// Tenant audit log alias (tenant-service serves /tenant/audit-logs)
app.all('/api/audit-logs*', (req, res) => {
  const targetPath = req.path.replace('/api/audit-logs', '/tenant/audit-logs');
  simpleProxy(`${svc.tenant}${withQuery(req, targetPath)}`, req, res);
});

// Users routes
app.all('/api/users*', (req, res) => {
  const targetPath = req.path.replace('/api/users', '/users');
  const targetUrl = `${svc.user}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Tenant routes
app.all('/api/tenant*', (req, res) => {
  const targetPath = req.path.replace('/api/tenant', '/tenant');
  const targetUrl = `${svc.tenant}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Subscription plans routes (enterprise tenant management)
app.all('/api/plans*', (req, res) => {
  const targetPath = req.path.replace('/api/plans', '/plans');
  const targetUrl = `${svc.tenant}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Landing-page interest sign-ups (public POST; the list for platform admins is under /api/tenant/admin/interest)
app.post('/api/interest', (req, res) => {
  const targetUrl = `${svc.tenant}/interest`;
  simpleProxy(targetUrl, req, res);
});

// Dashboard Builder routes (Enterprise Dashboard Builder) - MUST be before /api/dashboard*
app.all('/api/dashboards*', (req, res) => {
  const targetUrl = `${svc.reports}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Analytics/Dashboard routes (single dashboard metrics)
app.all('/api/dashboard*', (req, res) => {
  const targetPath = req.path.replace('/api/dashboard', '/dashboard');
  const targetUrl = `${svc.analytics}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Analytics Pro routes (Enterprise Analytics)
app.all('/api/analytics-pro*', (req, res) => {
  const targetPath = req.path.replace('/api/analytics-pro', '/pro');
  const targetUrl = `${svc.analytics}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Advanced Analytics service (port 3032 serves /analytics/*)
// Canonical prefix: /api/analytics/advanced/*  ->  /analytics/*
app.all('/api/analytics/advanced*', (req, res) => {
  const targetPath = req.path.replace('/api/analytics/advanced', '/analytics');
  simpleProxy(`${svc.advancedAnalytics}${withQuery(req, targetPath)}`, req, res);
});

// Legacy bare paths used by AdvancedAnalyticsDashboard: chart/predict/report/anomalies/stream only exist on
// the advanced analytics service. /api/analytics/dashboard exists on both: the basic analytics service
// (3003) returns {byStatus, byPriority, recentActivity}; the advanced service returns the
// {summary, tickets, trends, ...} shape and is selected when the caller passes ?range=.
app.all(['/api/analytics/chart', '/api/analytics/predict', '/api/analytics/report',
         '/api/analytics/anomalies', '/api/analytics/stream', '/api/analytics/dashboard/config'], (req, res) => {
  simpleProxy(`${svc.advancedAnalytics}${withQuery(req, req.path.replace('/api/analytics', '/analytics'))}`, req, res);
});
app.all('/api/analytics/dashboard', (req, res) => {
  const useAdvanced = req.query.range !== undefined;
  const upstream = useAdvanced ? svc.advancedAnalytics : svc.analytics;
  const targetPath = useAdvanced ? '/analytics/dashboard' : '/api/analytics/dashboard';
  simpleProxy(`${upstream}${withQuery(req, targetPath)}`, req, res);
});

// Notification analytics (notification-service mounts its analytics controller at /api/analytics/*)
app.all(['/api/analytics/overview', '/api/analytics/delivery-stats', '/api/analytics/rule-performance',
         '/api/analytics/template-usage', '/api/analytics/real-time', '/api/analytics/export'], (req, res) => {
  simpleProxy(`${svc.notification}${withQuery(req, req.path)}`, req, res);
});

// Detailed analytics reports (analytics-service serves /analytics/reports without the /api prefix)
app.all('/api/analytics/reports*', (req, res) => {
  const targetPath = req.path.replace('/api/analytics/reports', '/analytics/reports');
  simpleProxy(`${svc.analytics}${withQuery(req, targetPath)}`, req, res);
});

// General Analytics routes (P1 FIX: Keep correct path)
app.all('/api/analytics*', (req, res) => {
  const targetUrl = `${svc.analytics}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Reports routes (Enterprise Reports Service)
app.all('/api/reports*', (req, res) => {
  const targetUrl = `${svc.reports}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Workflow routes
app.all('/api/workflows*', (req, res) => {
  const targetPath = req.path.replace('/api/workflows', '/workflows');
  const targetUrl = `${svc.workflow}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Workflow execution routes
app.all('/api/executions*', (req, res) => {
  const targetPath = req.path.replace('/api/executions', '/executions');
  const targetUrl = `${svc.workflow}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Workflow trigger routes
app.all('/api/triggers*', (req, res) => {
  const targetPath = req.path.replace('/api/triggers', '/triggers');
  const targetUrl = `${svc.workflow}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Workflow template routes
app.all('/api/workflow-templates*', (req, res) => {
  const targetPath = req.path.replace('/api/workflow-templates', '/workflow-templates');
  const targetUrl = `${svc.workflow}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Inbound channel management (integration-engine): /api/inbound-channels/* -> /api/v2/inbound-channels/*
// (the public receivers under /api/inbound/* are handled at the top of this file, before body parsing)
app.all('/api/inbound-channels*', (req, res) => {
  const targetPath = req.path.replace('/api/inbound-channels', '/api/v2/inbound-channels');
  simpleProxy(`${svc.integration}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`, req, res);
});

// Third-party integrations (integration-engine): /api/integrations/* -> /api/v2/integrations/*
app.all('/api/integrations*', (req, res) => {
  const targetPath = req.path.replace('/api/integrations', '/api/v2/integrations');
  const targetUrl = `${svc.integration}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Data import / export for migrating teams (integration-engine): /api/data-import/* -> /api/v2/data-import/*
app.all('/api/data-import*', (req, res) => {
  const targetPath = req.path.replace('/api/data-import', '/api/v2/data-import');
  const targetUrl = `${svc.integration}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Notification routes
app.all('/api/notifications*', (req, res) => {
  const targetUrl = `${svc.notification}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Configuration Management routes (Enterprise Configuration Service)
app.all('/api/configurations*', (req, res) => {
  const targetUrl = `${svc.configuration}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Configuration routes (P1 FIX: Add missing /api/config/* routes)
app.all('/api/config*', (req, res) => {
  const targetUrl = `${svc.configuration}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// API keys + outbound webhooks (api-security service)
app.all('/api/api-keys*', (req, res) => {
  const targetUrl = `${svc.apiSecurity}${req.path.replace('/api/api-keys', '/api/v2/api-keys')}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});
// MCP OAuth: consent page and connection management of the MCP server's authorization server (mcp-service), with the person's
// own session. (/api/oauth/applications below is a different feature: OAuth applications of Settings > API access.)
app.all('/api/mcp-oauth*', (req, res) => {
  simpleProxy(`${svc.mcp}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`, req, res);
});
// OAuth applications (Settings > API access): /api/oauth/applications* -> /api/v2/oauth/applications*
app.all('/api/oauth/applications*', (req, res) => {
  const targetUrl = `${svc.apiSecurity}${req.path.replace('/api/oauth/applications', '/api/v2/oauth/applications')}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});
app.all('/api/webhooks*', (req, res) => {
  const targetUrl = `${svc.apiSecurity}${req.path.replace('/api/webhooks', '/api/v2/webhooks')}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// In-app documentation (docs-engine): library, document and search
app.all('/api/docs*', (req, res) => {
  const targetUrl = `${svc.docs}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Files routes - route to files service
app.all('/api/files*', (req, res) => {
  const targetPath = req.path.replace('/api/files', '');
  const targetUrl = `${svc.files}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Admin notification routes
app.all('/api/admin/notifications*', (req, res) => {
  const targetUrl = `${svc.notification}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// User notification routes
app.all('/api/user/notifications*', (req, res) => {
  const targetUrl = `${svc.notification}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Notification templates routes
app.all('/api/templates*', (req, res) => {
  const targetUrl = `${svc.notification}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Delivery channel status and email provider checks / test sends (Settings > Notification settings, admin only;
// the notification service enforces the role).
app.all(['/api/notification-channels*', '/api/email*'], (req, res) => {
  const targetUrl = `${svc.notification}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Notification rules routes
app.all('/api/rules*', (req, res) => {
  const targetUrl = `${svc.notification}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Knowledge Base routes
app.all('/api/kb*', (req, res) => {
  const targetUrl = `${svc.kb}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// SLA Management routes
app.all('/api/sla*', (req, res) => {
  const targetUrl = `${svc.sla}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Board/Kanban routes
app.all('/api/boards*', (req, res) => {
  const targetUrl = `${svc.board}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Performance optimization (admin tools: cache, database suggestions, load test)
app.all('/api/performance*', (req, res) => {
  simpleProxy(`${svc.performance}${withQuery(req, req.path)}`, req, res);
});

// Service impact analysis (intelligent-ops-center): /api/impact-analysis/* keeps its prefix
app.all('/api/impact-analysis*', (req, res) => {
  simpleProxy(`${svc.ioc}${withQuery(req, req.path)}`, req, res);
});

// Intelligent Operations Center routes (Enterprise Feature)
app.all('/api/ioc*', (req, res) => {
  // IOC service expects /api/ioc prefix
  const targetUrl = `${svc.ioc}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/ops*', (req, res) => {
  // Map /api/ops to /api/ioc for alias
  const targetPath = req.path.replace('/api/ops', '/api/ioc');
  const targetUrl = `${svc.ioc}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// AI features. ai-enhanced-service (3031) serves /ai/* (config, suggest-reply, summarize-ticket, categorize-ticket, ...);
// the rule-based in-app assistant (3017) serves /api/v2/ai/* and is exposed as /api/assistant/*.
app.all('/api/ai*', (req, res) => {
  const targetPath = req.path.replace('/api/ai', '/ai');
  simpleProxy(`${svc.aiEnhanced}${withQuery(req, targetPath)}`, req, res);
});
app.all('/api/assistant*', (req, res) => {
  const targetPath = req.path.replace('/api/assistant', '/api/v2/ai');
  simpleProxy(`${svc.aiAssistant}${withQuery(req, targetPath)}`, req, res);
});

// Security hardening service (3033): vulnerability scan, incident log, threat summary and framework compliance.
// These paths share the /api/security prefix with the zero-trust gateway below, so they must be listed first.
app.all(['/api/security/scan', '/api/security/threats', '/api/security/incident'], (req, res) => {
  simpleProxy(`${svc.securityHardening}${withQuery(req, req.path)}`, req, res);
});
app.all('/api/security/compliance/*', (req, res) => {
  simpleProxy(`${svc.securityHardening}${withQuery(req, req.path)}`, req, res);
});

// Zero-Trust Security Gateway routes (Enterprise Feature)
app.all('/api/security*', (req, res) => {
  // Direct passthrough to ZTG service (keeps /api/security prefix)
  const targetUrl = `${svc.zeroTrust}${req.path}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/security/zero-trust*', (req, res) => {
  // Map to /api/security routes in ZTG
  const targetPath = req.path.replace('/api/security/zero-trust', '/api/security');
  const targetUrl = `${svc.zeroTrust}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/ztg*', (req, res) => {
  // Map /api/ztg/* to /api/security/* on ZTG service
  const targetPath = req.path.replace('/api/ztg', '/api/security');
  const targetUrl = `${svc.zeroTrust}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Agent Assignment Service routes (Zone/Region/Device assignments)
// Main assignments routes - /api/agent-assignments -> /assignments
app.all('/api/agent-assignments/validate-access', (req, res) => {
  // Internal validation endpoint
  const targetUrl = `${svc.agentAssignment}/validate-access`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/agent-assignments/validate-ticket-assignment', (req, res) => {
  // Internal ticket validation endpoint
  const targetUrl = `${svc.agentAssignment}/validate-ticket-assignment`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/agent-assignments/eligible-agents/:type/:targetId', (req, res) => {
  // Internal eligible agents endpoint
  const { type, targetId } = req.params;
  const targetUrl = `${svc.agentAssignment}/eligible-agents/${type}/${targetId}`;
  simpleProxy(targetUrl, req, res);
});

// Main assignments CRUD routes
app.all('/api/agent-assignments/conflicts*', (req, res) => {
  const targetPath = req.path.replace('/api/agent-assignments/conflicts', '/conflicts');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/agent-assignments/api-keys*', (req, res) => {
  const targetPath = req.path.replace('/api/agent-assignments/api-keys', '/api-keys');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/agent-assignments/audit*', (req, res) => {
  const targetPath = req.path.replace('/api/agent-assignments/audit', '/audit-logs');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/agent-assignments/targets*', (req, res) => {
  const targetPath = req.path.replace('/api/agent-assignments/targets', '/targets');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/agent-assignments/external*', (req, res) => {
  const targetPath = req.path.replace('/api/agent-assignments/external', '/external');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/agent-assignments*', (req, res) => {
  const targetPath = req.path.replace('/api/agent-assignments', '/assignments');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// Legacy assignment routes (kept for backward compatibility)
app.all('/api/assignment-conflicts*', (req, res) => {
  const targetPath = req.path.replace('/api/assignment-conflicts', '/conflicts');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/external/assignments*', (req, res) => {
  const targetPath = req.path.replace('/api/external/assignments', '/external');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/assignment-api-keys*', (req, res) => {
  const targetPath = req.path.replace('/api/assignment-api-keys', '/api-keys');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/assignment-audit*', (req, res) => {
  const targetPath = req.path.replace('/api/assignment-audit', '/audit-logs');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

app.all('/api/assignment-targets*', (req, res) => {
  const targetPath = req.path.replace('/api/assignment-targets', '/targets');
  const targetUrl = `${svc.agentAssignment}${targetPath}${req.url.includes('?') ? '?' + req.url.split('?')[1] : ''}`;
  simpleProxy(targetUrl, req, res);
});

// WebSocket info route (WebSocket connects directly to port 3021)
app.get('/api/ws/info', (req, res) => {
  res.json({
    success: true,
    websocket: {
      url: process.env.WEBSOCKET_PUBLIC_URL || `ws://localhost:${servicePort('websocket')}`,
      secure_url: 'wss://yourdomain.com:3021',
      protocol: 'socket.io'
    }
  });
});

// Final error handler: never leak stack traces / internals to clients
const gatewayErrorHandler = createErrorHandler({ service: 'gateway' });
app.use((err, req, res, next) => {
  if (err && !err.type) console.error('Gateway error:', err.message);
  return gatewayErrorHandler(err, req, res, next);
});

// Start server
app.listen(PORT, () => {
  console.log(`\n🌐 === FlowTicket Direct API Gateway ===`);
  console.log(`📍 Gateway running on port ${PORT}`);
  console.log(`🔗 Frontend URL: http://localhost:${PORT}`);
  console.log(`❤️ Health check: http://localhost:${PORT}/health`);
  console.log(`⏰ Started at: ${new Date().toISOString()}`);
  console.log('=======================================\n');
});

export default app;
