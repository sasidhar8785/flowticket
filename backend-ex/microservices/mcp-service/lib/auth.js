/**
 * Authentication of /mcp requests. The service accepts ONLY signed access tokens:
 *   - Authorization: Bearer ft_<key> is presented to the API gateway, which validates the key (revocation, expiry, IP
 *     list, the member's current role), applies maintenance mode / IP allow-list / quota and forwards a short-lived
 *     token for it. A raw key that reaches this service directly is refused with an explanation.
 *   - Authorization: Bearer fto_<access token> (OAuth: claude.ai, ChatGPT ...) is presented to the gateway the same way; it
 *     validates it against the stored grant and forwards the same kind of short-lived token (authType 'oauth').
 *   - Authorization: Bearer <user access token> works too.
 * Signature (HS256 pinned), expiry and revocation are verified here exactly like in every other service.
 */
import jwt from 'jsonwebtoken';
import { createRequire } from 'node:module';
import { principalFromClaims } from './principal.js';
import { wwwAuthenticate } from '../../../shared/mcp-oauth.js';

const jwtConfig = createRequire(import.meta.url)('../../../shared/jwt-config.cjs');

const BEARER = /^Bearer\s+(\S+)$/i;
const JWT_SHAPE = /^[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*$/;

const rpcError = (res, status, code, message, headers = {}) => {
  for (const [k, v] of Object.entries(headers)) res.set(k, v);
  return res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
};

/**
 * 401 with the challenge MCP clients look for (RFC 9728 / the MCP authorization spec): `resource_metadata` points at the
 * protected resource metadata, from which a client discovers the authorization server and starts the OAuth sign-in.
 * `error` is only set when a credential was presented and rejected (RFC 6750 section 3).
 */
export const unauthorized = (res, message, { error } = {}) =>
  rpcError(res, 401, -32001, message, { 'WWW-Authenticate': wwwAuthenticate(process.env, { error }), 'Cache-Control': 'no-store' });

/**
 * @param {object} o
 * @param {(token: string) => object} [o.verify]                       token -> claims, throws when invalid
 * @param {(claims: object) => Promise<boolean>} [o.isRevoked]          true when the token was revoked
 */
export function createMcpAuth({ verify, isRevoked = async () => false } = {}) {
  const verifyToken = verify || ((token) => jwtConfig.verifyJwt(jwt, token, jwtConfig.getJwtSecret()));
  return async function mcpAuth(req, res, next) {
    const header = String(req.headers.authorization || '').trim();
    const m = BEARER.exec(header);
    if (!m) {
      return unauthorized(res, 'Authentication required. Sign in with OAuth (the WWW-Authenticate header names the resource metadata) or send "Authorization: Bearer <FlowTicket API key>" (Settings > Integrations > AI assistants).');
    }
    const token = m[1];
    if (!JWT_SHAPE.test(token)) {
      return unauthorized(
        res,
        /^ft[o]?_/.test(token)
          ? 'API keys and OAuth access tokens must be sent to the FlowTicket gateway (https://<your host>/mcp), which validates them. This service only accepts signed tokens.'
          : 'Invalid credentials.',
        { error: 'invalid_token' }
      );
    }
    let claims;
    try {
      claims = verifyToken(token);
    } catch (error) {
      return unauthorized(res, error.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid credentials.', { error: 'invalid_token' });
    }
    if (!claims || !claims.tenantId || !(claims.userId || claims.id)) return unauthorized(res, 'Invalid credentials.', { error: 'invalid_token' });
    try {
      if (await isRevoked(claims)) return unauthorized(res, 'Token has been revoked.', { error: 'invalid_token' });
    } catch {
      /* a revocation lookup failure fails open, like every other service (see shared token-revocation.js) */
    }
    req.principal = principalFromClaims(claims, token);
    return next();
  };
}
