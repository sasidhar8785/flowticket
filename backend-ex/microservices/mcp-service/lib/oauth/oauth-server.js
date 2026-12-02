/**
 * The OAuth 2.1 authorization server of the MCP server: dynamic client registration (RFC 7591), the authorization code flow
 * with PKCE S256 (RFC 7636), refresh tokens with rotation and reuse detection, revocation (RFC 7009), resource indicators
 * (RFC 8707) and the management operations behind the consent page and the "AI assistants" settings.
 *
 * Pure logic over a `store` (see pg-store.js for the contract; tests use an in-memory one): no Express, no SQL here.
 *
 * What is true everywhere in this file:
 *   - Credentials (codes, access and refresh tokens, the consent request id and its anti-forgery value) are random 256 bit
 *     values; only their SHA-256 is stored and they are never logged.
 *   - Codes live 60 seconds, work once and are bound to client, redirect URI and PKCE challenge. Using one twice revokes
 *     everything issued from it.
 *   - Refresh tokens rotate on every use; presenting an old one revokes the whole grant.
 *   - The user's role is read from the member whenever it matters, and the scopes granted never exceed what that role allows.
 *   - Redirects only ever go to a redirect URI the client registered, compared exactly.
 */
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {
  ACCESS_TOKEN_PREFIX, CLIENT_ID_PREFIX, DEFAULT_OAUTH_SCOPES, REFRESH_TOKEN_PREFIX, REFRESH_TOKEN_RE, SCOPE_TEXT,
  hashSecret, isValidCodeChallenge, narrowScopesForRole, oauthUrls, parseScopes, randomToken, redirectHost, safeEqual,
  sameResource, validateRedirectUri, verifyPkceS256,
} from '../../../../shared/mcp-oauth.js';

const roles = createRequire(import.meta.url)('../../../../shared/roles.cjs');

export const REQUEST_TTL_MS = 10 * 60 * 1000;
export const CODE_TTL_MS = 60 * 1000;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_REDIRECT_URIS = 10;
const ALLOWED_GRANT_TYPES = ['authorization_code', 'refresh_token'];

/** An OAuth error: `code` is the RFC 6749 error code, `status` the HTTP status. */
export class OAuthError extends Error {
  constructor(code, description, status = 400, extra = {}) {
    super(description);
    this.name = 'OAuthError';
    this.code = code;
    this.description = description;
    this.status = status;
    Object.assign(this, extra);
  }
}

const cleanText = (value, max) =>
  String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** Redirect to `redirectUri` with extra query parameters, keeping any the URI already had. */
export function buildRedirect(redirectUri, params) {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  return url.toString();
}

const numberFrom = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function createOAuthServer({ store, env = process.env, now = () => Date.now(), log = console } = {}) {
  if (!store) throw new Error('createOAuthServer: store is required');
  const urls = () => oauthUrls(env);
  const accessTtlSeconds = () => numberFrom(env.MCP_OAUTH_ACCESS_TTL_SECONDS, 3600);
  const refreshTtlMs = () => numberFrom(env.MCP_OAUTH_REFRESH_TTL_DAYS, 30) * 24 * 3600 * 1000;
  const iso = (ms) => new Date(ms);

  const audit = (event) => Promise.resolve(store.audit?.(event)).catch((error) => log.error?.('mcp-oauth audit failed:', error.message));

  // -------------------------------------------------------------------------------------------- client registration
  /** RFC 7591. Public clients only (no secret); every redirect URI must be https or loopback http. */
  async function registerClient(body, { ip = null } = {}) {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    if (!b) throw new OAuthError('invalid_client_metadata', 'The registration request must be a JSON object.');

    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
      throw new OAuthError('invalid_redirect_uri', `redirect_uris must list between 1 and ${MAX_REDIRECT_URIS} URIs.`);
    }
    const redirectUris = [];
    for (const uri of uris) {
      const checked = validateRedirectUri(uri);
      if (!checked.ok) throw new OAuthError('invalid_redirect_uri', `Redirect URI ${String(uri).slice(0, 80)} ${checked.reason}.`);
      if (!redirectUris.includes(uri)) redirectUris.push(uri);
    }

    const method = b.token_endpoint_auth_method === undefined ? 'none' : b.token_endpoint_auth_method;
    if (method !== 'none') throw new OAuthError('invalid_client_metadata', 'Only public clients are supported: token_endpoint_auth_method must be "none" (use PKCE).');

    const grantTypes = b.grant_types === undefined ? [...ALLOWED_GRANT_TYPES] : b.grant_types;
    if (!Array.isArray(grantTypes) || grantTypes.length === 0 || !grantTypes.every((g) => ALLOWED_GRANT_TYPES.includes(g)) || !grantTypes.includes('authorization_code')) {
      throw new OAuthError('invalid_client_metadata', 'grant_types must be authorization_code, optionally with refresh_token.');
    }
    const responseTypes = b.response_types === undefined ? ['code'] : b.response_types;
    if (!Array.isArray(responseTypes) || responseTypes.length !== 1 || responseTypes[0] !== 'code') {
      throw new OAuthError('invalid_client_metadata', 'response_types must be ["code"].');
    }

    let clientUri = null;
    if (b.client_uri !== undefined && b.client_uri !== null && b.client_uri !== '') {
      const checked = validateRedirectUri(String(b.client_uri));
      if (!checked.ok || checked.url.protocol !== 'https:') throw new OAuthError('invalid_client_metadata', 'client_uri must be an https URL.');
      clientUri = checked.url.toString();
    }

    const client = {
      clientId: randomToken(CLIENT_ID_PREFIX, 16),
      clientName: cleanText(b.client_name, 120) || 'Unnamed app',
      redirectUris,
      grantTypes: ALLOWED_GRANT_TYPES.filter((g) => grantTypes.includes(g)),
      scope: parseScopes(b.scope).join(' ') || null,
      clientUri,
      softwareId: cleanText(b.software_id, 200) || null,
      softwareVersion: cleanText(b.software_version, 100) || null,
      registeredIp: ip ? String(ip).slice(0, 64) : null,
    };
    await store.insertClient(client);
    return {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(now() / 1000),
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      grant_types: client.grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(client.scope ? { scope: client.scope } : {}),
      ...(client.clientUri ? { client_uri: client.clientUri } : {}),
    };
  }

  // ------------------------------------------------------------------------------------------------- authorization
  /**
   * GET /oauth/authorize. Returns { type: 'redirect', location } (to the consent page, or back to the client with an error) or
   * { type: 'page', status, title, message } when the request cannot be trusted enough to redirect anywhere (unknown client,
   * redirect URI that is not registered): RFC 6749 section 4.1.2.1 says never to redirect then.
   */
  async function authorize(query) {
    const q = {};
    for (const [key, value] of Object.entries(query || {})) q[key] = typeof value === 'string' ? value : Array.isArray(value) ? '\u0000multiple' : '';
    const page = (title, message) => ({ type: 'page', status: 400, title, message });

    const client = typeof q.client_id === 'string' && q.client_id ? await store.getClient(q.client_id.slice(0, 64)) : null;
    if (!client) return page('This app is not registered', 'The assistant that sent you here is not known to this FlowTicket. Go back to the assistant and connect again.');

    let redirectUri = q.redirect_uri;
    if (!redirectUri && client.redirectUris.length === 1) [redirectUri] = client.redirectUris;
    if (!redirectUri || !client.redirectUris.includes(redirectUri) || !validateRedirectUri(redirectUri).ok) {
      return page('The return address does not match', 'The assistant asked FlowTicket to send you back to an address it did not register, so nothing was shared. Go back to the assistant and connect again.');
    }

    const state = q.state && q.state.length <= 512 && !q.state.includes('\u0000') ? q.state : undefined;
    const fail = (error, description) => ({ type: 'redirect', location: buildRedirect(redirectUri, { error, error_description: description, state, iss: urls().issuer }) });

    if (q.state && !state) return fail('invalid_request', 'state must be a single value of at most 512 characters.');
    if (q.response_type !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported.');
    if (!isValidCodeChallenge(q.code_challenge)) return fail('invalid_request', 'code_challenge is required (the S256 challenge of a code verifier).');
    if (q.code_challenge_method !== 'S256') return fail('invalid_request', 'code_challenge_method must be S256; plain PKCE is not supported.');
    if (q.resource !== undefined && (typeof q.resource !== 'string' || !sameResource(q.resource, urls().resource))) {
      return fail('invalid_target', `resource must be ${urls().resource}.`);
    }
    if (q.scope !== undefined && q.scope.includes('\u0000')) return fail('invalid_scope', 'scope must be a single space separated list.');

    const requested = parseScopes(q.scope);
    const requestId = randomToken('', 32);
    await store.insertRequest({
      idHash: hashSecret(requestId),
      clientId: client.clientId,
      redirectUri,
      state: state ?? null,
      codeChallenge: q.code_challenge,
      scopes: requested.length ? requested : [...DEFAULT_OAUTH_SCOPES],
      resource: urls().resource,
      expiresAt: iso(now() + REQUEST_TTL_MS),
    });
    return { type: 'redirect', location: `${urls().consent}?request=${requestId}` };
  }

  async function loadOpenRequest(requestId) {
    if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) throw new OAuthError('invalid_request', 'This sign-in request is not valid. Go back to the assistant and connect again.', 404);
    const idHash = hashSecret(requestId);
    const row = await store.getRequest(idHash);
    if (!row || row.consumedAt || new Date(row.expiresAt).getTime() <= now()) {
      throw new OAuthError('expired_request', 'This sign-in request has expired or was already used. Go back to the assistant and connect again.', 410);
    }
    return { idHash, row };
  }

  /** The signed-in user's view of a pending request: who is asking, for what, and the anti-forgery value for the decision. */
  async function describeRequest(requestId, user) {
    const { idHash, row } = await loadOpenRequest(requestId);
    const actor = await store.resolveActor(user.tenantId, user.id);
    if (!actor) throw new OAuthError('access_denied', 'Your account is not an active member of this organization.', 403);
    const bound = await store.bindRequest(idHash, { userId: user.id, tenantId: user.tenantId });
    if (!bound) throw new OAuthError('wrong_account', 'This sign-in request was opened by another account. Go back to the assistant and connect again.', 403);
    const csrf = randomToken('', 24);
    await store.setRequestCsrf(idHash, hashSecret(csrf));

    const client = await store.getClient(row.clientId);
    if (!client) throw new OAuthError('invalid_client', 'This app is no longer registered.', 404);
    const { granted, dropped } = narrowScopesForRole(row.scopes, actor.role);
    const blocked = await store.isClientBlocked(user.tenantId, client.clientId);
    return {
      csrf,
      expiresAt: new Date(row.expiresAt).toISOString(),
      blocked,
      client: { id: client.clientId, name: client.clientName, uri: client.clientUri || null, redirectHost: redirectHost(row.redirectUri), redirectUri: row.redirectUri },
      user: { name: actor.name, email: actor.email, role: actor.storedRole },
      organization: (await store.getTenantName?.(user.tenantId)) || null,
      resource: row.resource,
      scopes: granted.map((id) => ({ id, label: SCOPE_TEXT[id].label, text: SCOPE_TEXT[id].text, writes: SCOPE_TEXT[id].writes })),
      unavailable: dropped.map((id) => ({ id, label: SCOPE_TEXT[id].label })),
    };
  }

  /**
   * The user's decision. Needs the user's own session AND the anti-forgery value from describeRequest (CSRF protection).
   * Returns { redirect } for the browser to follow: back to the client with a code (approve) or access_denied (deny).
   */
  async function decideRequest(requestId, user, { csrf, decision, scopes } = {}, { ip = null } = {}) {
    const { idHash, row } = await loadOpenRequest(requestId);
    if (!row.userId || row.userId !== user.id || row.tenantId !== user.tenantId) {
      throw new OAuthError('wrong_account', 'This sign-in request belongs to another account. Go back to the assistant and connect again.', 403);
    }
    if (typeof csrf !== 'string' || !row.csrfHash || !safeEqual(hashSecret(csrf), row.csrfHash)) {
      throw new OAuthError('invalid_request', 'The page is out of date. Reload it and try again.', 403);
    }
    if (decision !== 'approve' && decision !== 'deny') throw new OAuthError('invalid_request', 'decision must be "approve" or "deny".');

    const client = await store.getClient(row.clientId);
    if (!client) throw new OAuthError('invalid_client', 'This app is no longer registered.', 404);
    const back = (params) => buildRedirect(row.redirectUri, { ...params, state: row.state, iss: urls().issuer });

    if (decision === 'deny') {
      if (!(await store.consumeRequest(idHash, user.id))) throw new OAuthError('expired_request', 'This sign-in request was already used.', 410);
      await audit({ tenantId: user.tenantId, userId: user.id, action: 'mcp_oauth.denied', resourceId: client.clientId, details: { client: client.clientName }, ip });
      return { redirect: back({ error: 'access_denied', error_description: 'The user did not approve the connection.' }), approved: false };
    }

    const actor = await store.resolveActor(user.tenantId, user.id);
    if (!actor) throw new OAuthError('access_denied', 'Your account is not an active member of this organization.', 403);
    if (await store.isClientBlocked(user.tenantId, client.clientId)) throw new OAuthError('access_denied', 'An administrator blocked this app for your organization.', 403);

    // the person can only take scopes away from what was requested, never add; the role caps it either way
    const requested = parseScopes(row.scopes);
    const chosen = Array.isArray(scopes) ? parseScopes(scopes).filter((s) => requested.includes(s)) : requested;
    const { granted } = narrowScopesForRole(chosen, actor.role);
    if (granted.length === 0) throw new OAuthError('invalid_scope', 'Choose at least one thing the assistant may do, or deny the request.');

    if (!(await store.consumeRequest(idHash, user.id))) throw new OAuthError('expired_request', 'This sign-in request was already used.', 410);

    const grantId = crypto.randomUUID();
    await store.createGrant({ id: grantId, tenantId: user.tenantId, userId: user.id, clientId: client.clientId, scopes: granted, resource: row.resource });
    const code = randomToken('', 32);
    await store.insertCode({
      codeHash: hashSecret(code), grantId, clientId: client.clientId, redirectUri: row.redirectUri,
      codeChallenge: row.codeChallenge, resource: row.resource, expiresAt: iso(now() + CODE_TTL_MS),
    });
    await audit({ tenantId: user.tenantId, userId: user.id, action: 'mcp_oauth.approved', resourceId: grantId, details: { client: client.clientName, scopes: granted }, ip });
    return { redirect: back({ code }), approved: true, scopes: granted };
  }

  // ------------------------------------------------------------------------------------------------------- tokens
  async function issueTokens(grant, scopes) {
    const access = randomToken(ACCESS_TOKEN_PREFIX, 32);
    const refresh = randomToken(REFRESH_TOKEN_PREFIX, 32);
    await store.insertToken({ grantId: grant.id, kind: 'access', hash: hashSecret(access), expiresAt: iso(now() + accessTtlSeconds() * 1000) });
    await store.insertToken({ grantId: grant.id, kind: 'refresh', hash: hashSecret(refresh), expiresAt: iso(now() + refreshTtlMs()) });
    return { access_token: access, token_type: 'Bearer', expires_in: accessTtlSeconds(), refresh_token: refresh, scope: scopes.join(' ') };
  }

  /** The grant is only good while its person is an active member and the client is not blocked for the organization. */
  async function usableActor(grant) {
    const actor = await store.resolveActor(grant.tenantId, grant.userId);
    if (!actor || (await store.isClientBlocked(grant.tenantId, grant.clientId))) {
      await store.revokeGrant(grant.id, { reason: 'user_inactive' });
      return null;
    }
    return actor;
  }

  const str = (v) => (typeof v === 'string' ? v : undefined);

  /** POST /oauth/token. Throws OAuthError; returns the token response body. */
  async function exchange(body) {
    const p = body && typeof body === 'object' ? body : {};
    const grantType = str(p.grant_type);
    if (!ALLOWED_GRANT_TYPES.includes(grantType)) throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token.');
    const clientId = str(p.client_id);
    const client = clientId ? await store.getClient(clientId.slice(0, 64)) : null;
    if (!client) throw new OAuthError('invalid_client', 'Unknown client_id. Register the client first (POST /oauth/register).', 401);
    if (!client.grantTypes.includes(grantType)) throw new OAuthError('unauthorized_client', `This client did not register the ${grantType} grant.`);

    if (grantType === 'authorization_code') return exchangeCode(client, p);
    return exchangeRefresh(client, p);
  }

  async function exchangeCode(client, p) {
    const code = str(p.code);
    const verifier = str(p.code_verifier);
    if (!code || code.length > 200) throw new OAuthError('invalid_request', 'code is required.');
    if (!verifier) throw new OAuthError('invalid_request', 'code_verifier is required (PKCE).');
    const redeemed = await store.redeemCode(hashSecret(code));
    if (redeemed.status === 'missing') throw new OAuthError('invalid_grant', 'The authorization code is not valid.');
    const { code: row } = redeemed;
    if (redeemed.status === 'reused') {
      // a code that is presented twice was stolen or replayed: nothing issued from it may stay alive (RFC 6749 4.1.2)
      await store.revokeGrant(row.grantId, { reason: 'code_reuse' });
      throw new OAuthError('invalid_grant', 'The authorization code was already used. The connection it created was revoked.');
    }
    const reject = async (description) => {
      await store.revokeGrant(row.grantId, { reason: 'exchange_failed' });
      throw new OAuthError('invalid_grant', description);
    };
    if (redeemed.status === 'expired') return reject('The authorization code expired. Start the sign-in again.');
    if (row.clientId !== client.clientId) return reject('The authorization code was issued to another client.');
    if (str(p.redirect_uri) !== row.redirectUri) return reject('redirect_uri does not match the authorization request.');
    if (!verifyPkceS256(verifier, row.codeChallenge)) return reject('The code_verifier does not match the code_challenge.');
    if (p.resource !== undefined && !(typeof p.resource === 'string' && sameResource(p.resource, row.resource))) {
      throw new OAuthError('invalid_target', `resource must be ${row.resource}.`);
    }

    const grant = await store.getGrant(row.grantId);
    if (!grant || grant.revokedAt) throw new OAuthError('invalid_grant', 'This connection was revoked.');
    const actor = await usableActor(grant);
    if (!actor) throw new OAuthError('invalid_grant', 'The person who approved this connection is no longer an active member of the organization.');
    const { granted } = narrowScopesForRole(grant.scopes, actor.role);
    if (granted.length === 0) return reject('The approved access is no longer available for this person.');
    if (!(await store.activateGrant(grant.id))) throw new OAuthError('invalid_grant', 'This connection was revoked.');
    return issueTokens(grant, granted);
  }

  async function exchangeRefresh(client, p) {
    const token = str(p.refresh_token);
    if (!token || !REFRESH_TOKEN_RE.test(token)) throw new OAuthError('invalid_grant', 'The refresh token is not valid.');
    const r = await store.redeemRefreshToken(hashSecret(token), { clientId: client.clientId });
    if (r.status === 'reused') {
      // an already-rotated token came back: somebody holds a copy. End the whole connection.
      await store.revokeGrant(r.grantId, { reason: 'refresh_reuse' });
      throw new OAuthError('invalid_grant', 'This refresh token was already used. The connection was revoked; sign in again.');
    }
    if (r.status !== 'ok') throw new OAuthError('invalid_grant', r.status === 'expired' ? 'The refresh token expired. Sign in again.' : 'The refresh token is not valid.');
    const { grant } = r;
    const actor = await usableActor(grant);
    if (!actor) throw new OAuthError('invalid_grant', 'The person who approved this connection is no longer an active member of the organization.');
    let { granted } = narrowScopesForRole(grant.scopes, actor.role);
    if (p.scope !== undefined) {
      const asked = parseScopes(str(p.scope));
      if (asked.length === 0 || !asked.every((s) => granted.includes(s))) throw new OAuthError('invalid_scope', 'A refresh can only keep or reduce the granted scopes.');
      granted = asked;
    }
    if (granted.length === 0) throw new OAuthError('invalid_grant', 'The approved access is no longer available for this person.');
    return issueTokens(grant, granted);
  }

  /** RFC 7009: the client tells us it is done. Revokes the whole connection; unknown tokens are not an error. */
  async function revokeToken(body) {
    const p = body && typeof body === 'object' ? body : {};
    const clientId = str(p.client_id);
    const token = str(p.token);
    if (!clientId || !token || token.length > 200) return;
    const found = await store.findGrantByToken(hashSecret(token));
    if (found && found.clientId === clientId) await store.revokeGrant(found.grantId, { reason: 'client_revoked' });
  }

  // --------------------------------------------------------------------------------------------------- management
  const isAdmin = (user) => roles.isTenantAdmin(user);
  const view = (g) => ({
    id: g.id,
    client: { id: g.clientId, name: g.clientName, redirectHosts: [...new Set((g.redirectUris || []).map(redirectHost).filter(Boolean))] },
    user: { id: g.userId, name: g.userName, email: g.userEmail, role: g.userRole ? roles.normalizeRole(g.userRole) : null },
    scopes: g.scopes,
    createdAt: new Date(g.createdAt).toISOString(),
    lastUsedAt: g.lastUsedAt ? new Date(g.lastUsedAt).toISOString() : null,
  });

  /** Connections of the signed-in person, or (administrators, `all`) of the whole organization. */
  async function listConnections(user, { all = false } = {}) {
    if (all && !isAdmin(user)) throw new OAuthError('access_denied', 'Only administrators can see every connection.', 403);
    return (await store.listGrants({ tenantId: user.tenantId, userId: all ? null : user.id })).map(view);
  }

  /** People revoke their own connections, administrators any connection of their organization. Others see "not found". */
  async function revokeConnection(user, grantId, { ip = null } = {}) {
    const grant = typeof grantId === 'string' ? await store.getGrant(grantId) : null;
    const allowed = grant && grant.tenantId === user.tenantId && grant.activatedAt && !grant.revokedAt && (grant.userId === user.id || isAdmin(user));
    if (!allowed) throw new OAuthError('not_found', 'Connection not found.', 404);
    await store.revokeGrant(grant.id, { reason: grant.userId === user.id ? 'user' : 'admin', by: user.id });
    await audit({ tenantId: user.tenantId, userId: user.id, action: 'mcp_oauth.revoked', resourceId: grant.id, details: { by: grant.userId === user.id ? 'user' : 'admin' }, ip });
    return { revoked: true };
  }

  async function listClients(user) {
    if (!isAdmin(user)) throw new OAuthError('access_denied', 'Only administrators can manage connected apps.', 403);
    return (await store.listClientsForTenant(user.tenantId)).map((c) => ({
      id: c.clientId,
      name: c.clientName,
      redirectHosts: [...new Set((c.redirectUris || []).map(redirectHost).filter(Boolean))],
      registeredAt: new Date(c.createdAt).toISOString(),
      activeConnections: Number(c.activeGrants) || 0,
      lastUsedAt: c.lastUsedAt ? new Date(c.lastUsedAt).toISOString() : null,
      blocked: Boolean(c.blockedAt),
    }));
  }

  /** Administrator revokes an app for the organization: every connection it has here ends now and nobody here can approve it again. */
  async function blockClient(user, clientId, { ip = null } = {}) {
    if (!isAdmin(user)) throw new OAuthError('access_denied', 'Only administrators can manage connected apps.', 403);
    const client = typeof clientId === 'string' ? await store.getClient(clientId.slice(0, 64)) : null;
    if (!client) throw new OAuthError('not_found', 'App not found.', 404);
    const revoked = await store.revokeGrantsForClient(user.tenantId, client.clientId, { by: user.id });
    await store.blockClient(user.tenantId, client.clientId, user.id);
    await audit({ tenantId: user.tenantId, userId: user.id, action: 'mcp_oauth.client_blocked', resourceId: client.clientId, details: { client: client.clientName, connections: revoked }, ip });
    return { blocked: true, revokedConnections: revoked };
  }

  async function unblockClient(user, clientId, { ip = null } = {}) {
    if (!isAdmin(user)) throw new OAuthError('access_denied', 'Only administrators can manage connected apps.', 403);
    const client = typeof clientId === 'string' ? await store.getClient(clientId.slice(0, 64)) : null;
    if (!client) throw new OAuthError('not_found', 'App not found.', 404);
    await store.unblockClient(user.tenantId, client.clientId);
    await audit({ tenantId: user.tenantId, userId: user.id, action: 'mcp_oauth.client_unblocked', resourceId: client.clientId, details: { client: client.clientName }, ip });
    return { blocked: false };
  }

  /** What the settings page shows: the exact addresses a person pastes into a connector. */
  function info() {
    const u = urls();
    let host = '';
    try { host = new URL(u.base).hostname; } catch { /* keep empty */ }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(host);
    return {
      serverUrl: u.resource,
      issuer: u.issuer,
      authorizationUrl: u.authorization,
      tokenUrl: u.token,
      registrationUrl: u.registration,
      resourceMetadataUrl: u.resourceMetadata,
      https: u.base.startsWith('https://'),
      local,
      scopes: Object.entries(SCOPE_TEXT).map(([id, t]) => ({ id, ...t })),
      accessTokenSeconds: accessTtlSeconds(),
    };
  }

  const cleanup = () => store.cleanup?.({ now: iso(now()) });

  return {
    registerClient, authorize, describeRequest, decideRequest, exchange, revokeToken,
    listConnections, revokeConnection, listClients, blockClient, unblockClient, info, cleanup,
  };
}
