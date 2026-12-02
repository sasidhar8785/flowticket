/**
 * FlowTicket MCP server (Model Context Protocol, Streamable HTTP transport): lets AI assistants (Claude, ChatGPT, Cursor,
 * VS Code, ...) work with a FlowTicket install through tools, resources and prompts.
 *
 *   public URL   https://<host>/mcp   (gateway or nginx -> API gateway -> this service on MCP_SERVICE_PORT / 3043)
 *   auth         Authorization: Bearer <FlowTicket API key>   (the gateway validates the key and forwards a short-lived
 *                token for the key's tenant, member and scopes), Authorization: Bearer fto_<OAuth access token> (same
 *                path, after a person approved the connector), or a normal user access token
 *   oauth        this service is also the OAuth 2.1 authorization server for web connectors (claude.ai, ChatGPT ...):
 *                /.well-known/oauth-*, /oauth/register|authorize|token|revoke, and /api/mcp-oauth/* for the consent page
 *                and the connection list (lib/oauth/)
 *   mode         stateless: every POST is a complete request, nothing is kept between calls, any number of replicas
 *   reach        tools call the other services with the caller's own token, so all role checks apply (see lib/backend.js)
 *
 * Docs: docs/guides/MCP_SERVER.md
 */
import express from 'express';
import helmet from 'helmet';
import { createRequire } from 'node:module';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpAuth } from './lib/auth.js';
import { createMcpServer } from './lib/mcp-server.js';
import { isTokenRevoked } from '../shared/token-revocation.js';
import pool from '../shared/database.js';
import { createOAuthServer } from './lib/oauth/oauth-server.js';
import { createPgOAuthStore } from './lib/oauth/pg-store.js';
import { createOAuthHandlers } from './lib/oauth/handlers.js';

const require = createRequire(import.meta.url);
const jwtConfig = require('../../shared/jwt-config.cjs');
const { guardFor } = require('../../shared/service-permissions.cjs');
const { createServiceLimiter } = require('../../shared/service-rate-limit.cjs');
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

jwtConfig.assertJwtConfig(); // refuse to start in production without a strong JWT_SECRET

const PORT = parseInt(process.env.PORT || process.env.MCP_SERVICE_PORT || '3043', 10);
const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(setupMetrics(app, 'mcp-service'));

app.get('/health', (_req, res) => res.json({ status: 'healthy', service: 'mcp-service', transport: 'streamable-http', mode: 'stateless' }));

// OAuth authorization server (lib/oauth). The public endpoints are rate limited per address and per client; the consent and
// management routes use the person's own FlowTicket session (the same access token as the app).
const oauth = createOAuthServer({ store: createPgOAuthStore(pool) });
const oauthHandlers = createOAuthHandlers({
  oauth,
  isRevoked: (claims) => isTokenRevoked(claims.jti, claims.sid, { uid: claims.userId, iat: claims.iat }),
});

// Route rules (shared/service-permissions.cjs): /mcp, the discovery documents and the OAuth endpoints authenticate themselves,
// /api/mcp-oauth/* needs a signed-in person (any member, or administrators), anything else fails closed (admin only).
app.use(guardFor('mcp-service', { authenticate: oauthHandlers.authenticate }));

// Public OAuth endpoints come before the per-user limiter below: callers are anonymous, and behind the gateway they would all
// share one address bucket with every unauthenticated /mcp probe. They have their own limits (lib/oauth/handlers.js).
const formBody = [express.urlencoded({ extended: false, limit: '16kb' }), express.json({ limit: '16kb' })];
app.get('/.well-known/oauth-protected-resource', oauthHandlers.protectedResource);
app.get('/.well-known/oauth-protected-resource/mcp', oauthHandlers.protectedResource);
app.get('/.well-known/oauth-authorization-server', oauthHandlers.authorizationServer);
app.post('/oauth/register', formBody, oauthHandlers.register);
app.get('/oauth/authorize', oauthHandlers.authorize);
app.post('/oauth/token', formBody, oauthHandlers.token);
app.post('/oauth/revoke', formBody, oauthHandlers.revoke);

// Per signed-in user (tenant + user id from a verified token), not per address: behind the gateway everyone shares one address.
app.use(createServiceLimiter({ max: parseInt(process.env.MCP_RATE_LIMIT || '600', 10), windowMs: 60 * 1000 }));

const auth = createMcpAuth({ isRevoked: (claims) => isTokenRevoked(claims.jti, claims.sid, { uid: claims.userId, iat: claims.iat }) });

const rpcError = (res, status, code, message) => res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });

app.post('/mcp', auth, express.json({ limit: '1mb' }), async (req, res) => {
  const server = createMcpServer(req.principal);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('MCP request failed:', error);
    if (!res.headersSent) rpcError(res, 500, -32603, 'Internal server error');
  }
});

// Stateless server: no server-initiated stream (GET) and no sessions to end (DELETE).
const methodNotAllowed = (req, res) => {
  res.set('Allow', 'POST');
  return rpcError(res, 405, -32000, 'Method not allowed. This MCP server is stateless: send JSON-RPC requests with POST.');
};
app.get('/mcp', methodNotAllowed);
app.delete('/mcp', methodNotAllowed);

// Consent page and "AI assistants" settings (signed-in person; the route guard above applied the role rules).
const jsonBody = express.json({ limit: '16kb' });
app.get('/api/mcp-oauth/info', oauthHandlers.info);
app.get('/api/mcp-oauth/requests/:id', oauthHandlers.requestDetails);
app.post('/api/mcp-oauth/requests/:id/decision', jsonBody, oauthHandlers.requestDecision);
app.get('/api/mcp-oauth/connections', oauthHandlers.connections);
app.delete('/api/mcp-oauth/connections/:id', oauthHandlers.revokeConnection);
app.get('/api/mcp-oauth/clients', oauthHandlers.clients);
app.delete('/api/mcp-oauth/clients/:clientId', oauthHandlers.blockClient);
app.post('/api/mcp-oauth/clients/:clientId/allow', jsonBody, oauthHandlers.unblockClient);

// body parser / malformed JSON
app.use((err, req, res, _next) => {
  if (req.path.startsWith('/oauth/') || req.path.startsWith('/api/mcp-oauth/')) {
    const tooLarge = err?.type === 'entity.too.large';
    const message = tooLarge ? 'The request is too large.' : 'The request body could not be read.';
    res.set('Cache-Control', 'no-store');
    return res.status(tooLarge ? 413 : 400).json(req.path.startsWith('/oauth/')
      ? { error: 'invalid_request', error_description: message }
      : { success: false, error: message, code: 'invalid_request' });
  }
  if (err?.type === 'entity.parse.failed') return rpcError(res, 400, -32700, 'Parse error: the body is not valid JSON.');
  if (err?.type === 'entity.too.large') return rpcError(res, 413, -32600, 'Request too large.');
  console.error('mcp-service error:', err);
  return rpcError(res, 500, -32603, 'Internal server error');
});

// Expired requests, codes and tokens are removed hourly (and once at start-up); audit logs are never touched.
const upkeep = () => oauth.cleanup()?.catch((error) => console.error('mcp-oauth cleanup failed:', error.message));
setTimeout(upkeep, 10_000).unref();
setInterval(upkeep, 60 * 60 * 1000).unref();

const server = app.listen(PORT, () => console.log(`mcp-service listening on :${PORT} (POST /mcp, stateless Streamable HTTP)`));
const shutdown = () => server.close(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
