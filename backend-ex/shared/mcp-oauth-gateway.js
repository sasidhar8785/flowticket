/**
 * Gateway side of OAuth for /mcp: `Authorization: Bearer fto_...` (an access token mcp-service issued after a person approved a
 * connector) becomes the same short-lived signed token an API key becomes (see api-key-auth.js), so mcp-service, the tools and
 * every service behind them see an ordinary tenant-scoped principal and nothing changes below this point.
 *
 *   - The token is opaque: only its SHA-256 is stored, looked up on EVERY request, so a revoked grant stops working at once.
 *   - It is bound to the MCP resource: it carries the resource it was issued for and is refused unless that is this server's
 *     /mcp URL (RFC 8707). It is not recognised on /api at all.
 *   - Tenant and person come from the grant. The role is read from the member on every request (customers stay customers,
 *     staff are capped at agent, a deactivated or removed member fails) and the scopes are the grant's scopes narrowed to
 *     what that role may hold, again on every request.
 *   - Failures answer 401 with `WWW-Authenticate: Bearer error="invalid_token", resource_metadata="..."` so a client knows to
 *     refresh or start the sign-in again.
 */
import crypto from 'node:crypto';
import { resolveKeyActor } from './api-key-auth.js';
import { ACCESS_TOKEN_PREFIX, ACCESS_TOKEN_RE, hashSecret, narrowScopesForRole, oauthUrls, sameResource, wwwAuthenticate } from './mcp-oauth.js';

const TOKEN_TTL = '2m';
const LAST_USED_GRANULARITY_SECONDS = 30;

/** The OAuth access token a request carries (Authorization: Bearer fto_...), or null. */
export function extractOAuthToken(req) {
  const auth = req.headers?.authorization;
  if (typeof auth !== 'string') return null;
  const m = /^Bearer\s+(fto_\S+)$/i.exec(auth.trim());
  return m ? m[1] : null;
}

/** Default lookups (PostgreSQL). Both are replaceable so the middleware can be tested without a database. */
export function pgOAuthLookups(pool) {
  return {
    async findAccessToken(tokenHash) {
      const { rows } = await pool.query(
        `SELECT g.id AS grant_id, g.tenant_id, g.user_id, g.scopes, g.resource, g.last_used_at,
                c.client_id, c.client_name
           FROM mcp_oauth_tokens t
           JOIN mcp_oauth_grants g ON g.id = t.grant_id
           JOIN mcp_oauth_clients c ON c.client_id = g.client_id
          WHERE t.token_hash = $1 AND t.kind = 'access' AND t.expires_at > NOW()
            AND g.revoked_at IS NULL AND g.activated_at IS NOT NULL`,
        [tokenHash]
      );
      return rows[0] || null;
    },
    resolveActor: (grant) => resolveKeyActor(pool, { acts_as_user_id: grant.user_id, tenant_id: grant.tenant_id }),
    async touchGrant(grantId) {
      await pool.query(
        `UPDATE mcp_oauth_grants SET last_used_at = NOW()
          WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < NOW() - make_interval(secs => $2))`,
        [grantId, LAST_USED_GRANULARITY_SECONDS]
      );
    },
  };
}

/**
 * @param {object} o
 * @param {{query: Function}} [o.pool]          pg pool (used by the default lookups)
 * @param {object} o.jwt                        jsonwebtoken
 * @param {string} o.secret                     JWT signing secret (the one downstream services verify with)
 * @param {object} [o.lookups]                  { findAccessToken(hash), resolveActor(grant), touchGrant(id) }
 * @param {object} [o.env]                      environment (public URL)
 */
export function createOAuthTokenMiddleware({ pool, jwt, secret, lookups, env = process.env, log = console } = {}) {
  const db = lookups || pgOAuthLookups(pool);
  const resource = () => oauthUrls(env).resource;
  const reject = (res, status, error, description) => {
    res.set('WWW-Authenticate', wwwAuthenticate(env, { error, description }));
    res.set('Cache-Control', 'no-store');
    return res.status(status).json({ success: false, error, error_description: description });
  };

  return async function oauthTokenAuth(req, res, next) {
    if (req.method === 'OPTIONS') return next();
    const presented = extractOAuthToken(req);
    if (!presented) return next();
    if (!ACCESS_TOKEN_RE.test(presented)) return reject(res, 401, 'invalid_token', 'The access token is not valid.');

    let grant;
    try {
      grant = await db.findAccessToken(hashSecret(presented));
    } catch (error) {
      log.error?.('GATEWAY: OAuth token lookup failed:', error.message);
      return res.status(503).json({ success: false, error: 'temporarily_unavailable', error_description: 'Sign-in is temporarily unavailable.' });
    }
    if (!grant) return reject(res, 401, 'invalid_token', 'The access token is unknown, expired or revoked.');
    // audience: the token only works for the MCP server it was issued for
    if (!sameResource(grant.resource, resource())) return reject(res, 401, 'invalid_token', 'The access token was issued for a different resource.');

    let actor;
    try {
      actor = await db.resolveActor(grant);
    } catch (error) {
      log.error?.('GATEWAY: OAuth member lookup failed:', error.message);
      return res.status(503).json({ success: false, error: 'temporarily_unavailable', error_description: 'Sign-in is temporarily unavailable.' });
    }
    if (!actor) return reject(res, 401, 'invalid_token', 'The person who approved this connection is no longer an active member of the organization.');

    // what the role allows NOW, not what it allowed when the person approved
    const scopes = narrowScopesForRole(Array.isArray(grant.scopes) ? grant.scopes : [], actor.role).granted;
    if (scopes.length === 0) return reject(res, 403, 'insufficient_scope', 'This connection has no access left for the person\'s current role.');

    Promise.resolve(db.touchGrant(grant.grant_id)).catch((error) => log.error?.('GATEWAY: could not record OAuth usage:', error.message));

    const token = jwt.sign(
      {
        userId: actor.id,
        id: actor.id,
        tenantId: grant.tenant_id,
        role: actor.role,
        email: actor.email,
        name: actor.name,
        authType: 'oauth',
        oauthGrantId: grant.grant_id,
        oauthClientId: grant.client_id,
        oauthClientName: grant.client_name,
        aud: grant.resource,
        scopes,
        jti: `oa:${grant.grant_id}:${crypto.randomBytes(6).toString('hex')}`,
      },
      secret,
      { algorithm: 'HS256', expiresIn: TOKEN_TTL }
    );

    delete req.headers['x-api-key'];
    req.headers.authorization = `Bearer ${token}`;
    req.headers['x-tenant-id'] = String(grant.tenant_id); // a connection only ever speaks for the tenant it was approved in
    req.oauthGrant = { id: grant.grant_id, tenantId: grant.tenant_id, scopes };
    return next();
  };
}

export { ACCESS_TOKEN_PREFIX };
