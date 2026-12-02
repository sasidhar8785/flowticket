/**
 * Express handlers of the OAuth server. server.js mounts each one on its own route so the route coverage test
 * (shared/service-permissions.cjs) sees every path.
 *
 *   public (no session):   discovery documents, POST /oauth/register, GET /oauth/authorize, POST /oauth/token, POST /oauth/revoke
 *   signed in (FlowTicket session, the same JWT the app uses):   /api/mcp-oauth/*  (consent page and management)
 *
 * Every token response carries `Cache-Control: no-store`. Nothing here logs a token, code or request id.
 */
import jwt from 'jsonwebtoken';
import { createRequire } from 'node:module';
import { authorizationServerMetadata, protectedResourceMetadata } from '../../../../shared/mcp-oauth.js';
import { OAuthError } from './oauth-server.js';
import { clientIp, createRateLimiter } from './limiter.js';

const require = createRequire(import.meta.url);
const jwtConfig = require('../../../../shared/jwt-config.cjs');
const roles = require('../../../../shared/roles.cjs');

const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

/** The limits (per address and per client). Generous for real connectors, tight for scripts. Override with MCP_OAUTH_* variables. */
export function createOAuthLimiters(env = process.env) {
  // development / test allow 10x more registrations so the smoke tests can be re-run
  const devScale = ['development', 'test'].includes(String(env.NODE_ENV || '').toLowerCase()) ? 10 : 1;
  return {
    registerIp: createRateLimiter({ windowMs: 60 * 60 * 1000, max: num(env.MCP_OAUTH_REGISTER_MAX_PER_HOUR, 30 * devScale) }),
    authorizeIp: createRateLimiter({ windowMs: 5 * 60 * 1000, max: num(env.MCP_OAUTH_AUTHORIZE_MAX_PER_5MIN, 60) }),
    authorizeClient: createRateLimiter({ windowMs: 5 * 60 * 1000, max: num(env.MCP_OAUTH_AUTHORIZE_CLIENT_MAX_PER_5MIN, 300) }),
    tokenIp: createRateLimiter({ windowMs: 15 * 60 * 1000, max: num(env.MCP_OAUTH_TOKEN_MAX_PER_15MIN, 600) }),
    tokenClient: createRateLimiter({ windowMs: 15 * 60 * 1000, max: num(env.MCP_OAUTH_TOKEN_CLIENT_MAX_PER_15MIN, 1200) }),
    decisionUser: createRateLimiter({ windowMs: 5 * 60 * 1000, max: num(env.MCP_OAUTH_DECISION_MAX_PER_5MIN, 60) }),
  };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const noStore = (res) => res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });

/** A plain error page for requests that cannot safely be redirected (unknown app, unregistered return address). */
const errorPage = (res, { status, title, message }) => {
  noStore(res);
  res.set('Referrer-Policy', 'no-referrer');
  return res.status(status).type('html').send(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>` +
    '<style>:root{color-scheme:light dark}body{font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;display:grid;min-height:100vh;place-items:center;padding:16px}' +
    'main{max-width:30rem}h1{font-size:1.5rem;margin:0 0 .5rem}p{margin:0;color:GrayText}</style></head>' +
    `<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`
  );
};

const tokenError = (res, error) => {
  noStore(res);
  return res.status(error.status).json({ error: error.code, error_description: error.description });
};

export function createOAuthHandlers({ oauth, limiters = createOAuthLimiters(), env = process.env, log = console, isRevoked = async () => false } = {}) {
  const limited = (res, retryAfterSeconds, json = { error: 'temporarily_unavailable', error_description: 'Too many requests. Wait a moment and try again.' }) => {
    noStore(res);
    res.set('Retry-After', String(retryAfterSeconds));
    return res.status(429).json(json);
  };

  /** Maps anything thrown by the OAuth server to a response; unexpected errors become a generic 500 (no details leaked). */
  const guarded = (fn, { tokenStyle = false } = {}) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof OAuthError) {
        if (tokenStyle) return tokenError(res, error);
        noStore(res);
        // `error` is the sentence the app shows (the shared API client reads it); `code` is the machine readable reason
        return res.status(error.status).json({ success: false, error: error.description, code: error.code });
      }
      log.error?.('mcp-oauth request failed:', error.message);
      if (res.headersSent) return undefined;
      noStore(res);
      return res.status(500).json(tokenStyle ? { error: 'server_error', error_description: 'The server could not complete the request.' } : { success: false, error: 'The server could not complete the request.', code: 'server_error' });
    }
  };

  // ---------------------------------------------------------------------------------------------- discovery
  const cacheable = (res) => res.set('Cache-Control', 'public, max-age=300');
  const protectedResource = (_req, res) => { cacheable(res); res.json(protectedResourceMetadata(env)); };
  const authorizationServer = (_req, res) => { cacheable(res); res.json(authorizationServerMetadata(env)); };

  // --------------------------------------------------------------------------------------------- public endpoints
  const register = guarded(async (req, res) => {
    const ip = clientIp(req);
    const gate = limiters.registerIp.hit(ip);
    if (!gate.allowed) return limited(res, gate.retryAfterSeconds, { error: 'temporarily_unavailable', error_description: 'Too many registrations from this address. Try again later.' });
    try {
      const body = await oauth.registerClient(req.body, { ip });
      noStore(res);
      return res.status(201).json(body);
    } catch (error) {
      if (error instanceof OAuthError) return tokenError(res, error);
      throw error;
    }
  }, { tokenStyle: true });

  const authorize = guarded(async (req, res) => {
    const gateIp = limiters.authorizeIp.hit(clientIp(req));
    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id.slice(0, 64) : '-';
    const gateClient = limiters.authorizeClient.hit(clientId);
    if (!gateIp.allowed || !gateClient.allowed) {
      noStore(res);
      res.set('Retry-After', String(Math.max(gateIp.retryAfterSeconds, gateClient.retryAfterSeconds)));
      return errorPage(res, { status: 429, title: 'Too many sign-in attempts', message: 'Wait a few minutes and try again.' });
    }
    const result = await oauth.authorize(req.query);
    if (result.type === 'page') return errorPage(res, result);
    noStore(res);
    res.set('Referrer-Policy', 'no-referrer');
    return res.redirect(302, result.location);
  });

  const token = guarded(async (req, res) => {
    const gateIp = limiters.tokenIp.hit(clientIp(req));
    const clientId = typeof req.body?.client_id === 'string' ? req.body.client_id.slice(0, 64) : '-';
    const gateClient = limiters.tokenClient.hit(clientId);
    if (!gateIp.allowed || !gateClient.allowed) return limited(res, Math.max(gateIp.retryAfterSeconds, gateClient.retryAfterSeconds));
    const body = await oauth.exchange(req.body);
    noStore(res);
    return res.json(body);
  }, { tokenStyle: true });

  const revoke = guarded(async (req, res) => {
    const gateIp = limiters.tokenIp.hit(clientIp(req));
    if (!gateIp.allowed) return limited(res, gateIp.retryAfterSeconds);
    await oauth.revokeToken(req.body);
    noStore(res);
    return res.status(200).json({});
  }, { tokenStyle: true });

  // ----------------------------------------------------------------------------- the person's own FlowTicket session
  /**
   * The same access token the app uses (signature, expiry, revocation). API keys and OAuth connections are refused: a
   * connected assistant must not be able to approve another one or change its own access.
   */
  const authenticate = async (req, res, next) => {
    const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || '').trim());
    if (!m) return res.status(401).json({ success: false, error: 'Sign in to continue.' });
    let claims;
    try {
      claims = jwtConfig.verifyJwt(jwt, m[1], jwtConfig.getJwtSecret());
    } catch {
      return res.status(401).json({ success: false, error: 'Your session has expired. Sign in again.' });
    }
    if (claims.authType === 'api_key' || claims.authType === 'oauth') {
      return res.status(403).json({ success: false, error: 'Sign in as a person to do this; API keys and connected assistants cannot.' });
    }
    const id = claims.userId || claims.id;
    if (!id || !claims.tenantId) return res.status(401).json({ success: false, error: 'Your session has expired. Sign in again.' });
    try {
      if (await isRevoked(claims)) return res.status(401).json({ success: false, error: 'Your session has ended. Sign in again.' });
    } catch { /* fails open like every other service */ }
    req.user = { id, userId: id, tenantId: claims.tenantId, role: roles.normalizeRole(claims.role), email: claims.email, name: claims.name };
    return next();
  };

  const decisionAllowed = (req, res) => {
    const gate = limiters.decisionUser.hit(`${req.user.tenantId}:${req.user.id}`);
    if (gate.allowed) return true;
    limited(res, gate.retryAfterSeconds, { success: false, error: 'Too many attempts. Wait a moment and try again.', code: 'rate_limited' });
    return false;
  };

  const ok = (res, data) => { noStore(res); return res.json({ success: true, data }); };

  const info = guarded(async (_req, res) => ok(res, oauth.info()));
  const requestDetails = guarded(async (req, res) => {
    if (!decisionAllowed(req, res)) return undefined;
    return ok(res, await oauth.describeRequest(req.params.id, req.user));
  });
  const requestDecision = guarded(async (req, res) => {
    if (!decisionAllowed(req, res)) return undefined;
    return ok(res, await oauth.decideRequest(req.params.id, req.user, req.body || {}, { ip: clientIp(req) }));
  });
  const connections = guarded(async (req, res) => ok(res, await oauth.listConnections(req.user, { all: req.query.scope === 'tenant' })));
  const revokeConnection = guarded(async (req, res) => ok(res, await oauth.revokeConnection(req.user, req.params.id, { ip: clientIp(req) })));
  const clients = guarded(async (req, res) => ok(res, await oauth.listClients(req.user)));
  const blockClient = guarded(async (req, res) => ok(res, await oauth.blockClient(req.user, req.params.clientId, { ip: clientIp(req) })));
  const unblockClient = guarded(async (req, res) => ok(res, await oauth.unblockClient(req.user, req.params.clientId, { ip: clientIp(req) })));

  return { protectedResource, authorizationServer, register, authorize, token, revoke, authenticate, info, requestDetails, requestDecision, connections, revokeConnection, clients, blockClient, unblockClient };
}
