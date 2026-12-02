/**
 * OAuth 2.1 for the MCP server: the pieces both the gateway (which turns an OAuth access token into the short-lived
 * signed token mcp-service already understands) and mcp-service (the authorization server) need.
 *
 *   - token formats and hashing: `fto_...` access tokens, `ftr_...` refresh tokens, `ftc_...` client ids. Only the SHA-256 of
 *     a credential is ever stored. They are 256 bit random values, so a plain hash is enough (nothing to brute force).
 *   - PKCE (S256 only), redirect URI validation, constant-time compare
 *   - scopes and how a person's role narrows them
 *   - the public URLs (issuer, protected resource) derived from the configured public address
 *
 * Docs: docs/guides/MCP_SERVER.md
 */
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { MCP_SCOPES } from './api-key-auth.js';

const roles = createRequire(import.meta.url)('./roles.cjs');

export const ACCESS_TOKEN_PREFIX = 'fto_';
export const REFRESH_TOKEN_PREFIX = 'ftr_';
export const CLIENT_ID_PREFIX = 'ftc_';
export const ACCESS_TOKEN_RE = /^fto_[A-Za-z0-9_-]{43}$/;
export const REFRESH_TOKEN_RE = /^ftr_[A-Za-z0-9_-]{43}$/;

export const hashSecret = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
export const randomToken = (prefix = '', bytes = 32) => prefix + crypto.randomBytes(bytes).toString('base64url');

/** Constant-time string equality (different lengths are simply unequal, without leaking where they differ). */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''), 'utf8');
  const y = Buffer.from(String(b ?? ''), 'utf8');
  if (x.length !== y.length) {
    crypto.timingSafeEqual(x, x); // keep the work similar
    return false;
  }
  return crypto.timingSafeEqual(x, y);
}

// ---------------------------------------------------------------------------------------------------------------- PKCE
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/; // RFC 7636 section 4.1
const CHALLENGE_RE = /^[A-Za-z0-9\-_]{43}$/; // base64url of a SHA-256 digest, no padding

export const isValidCodeChallenge = (challenge) => typeof challenge === 'string' && CHALLENGE_RE.test(challenge);
export const challengeForVerifier = (verifier) => crypto.createHash('sha256').update(String(verifier)).digest('base64url');

/** S256 only: BASE64URL(SHA256(verifier)) must equal the challenge stored with the code. `plain` does not exist here. */
export function verifyPkceS256(verifier, challenge) {
  if (typeof verifier !== 'string' || !VERIFIER_RE.test(verifier)) return false;
  if (!isValidCodeChallenge(challenge)) return false;
  return safeEqual(challengeForVerifier(verifier), challenge);
}

// ------------------------------------------------------------------------------------------------------ redirect URIs
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_URI_LENGTH = 2048;

/**
 * A redirect URI is acceptable when it is an absolute https URL, or http on a loopback host (desktop tools such as Claude
 * Code listen on http://127.0.0.1:<port>). No fragment, no user info, no other scheme (javascript:, data:, custom schemes).
 * Returns { ok: true, url } or { ok: false, reason }.
 */
export function validateRedirectUri(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_URI_LENGTH) return { ok: false, reason: 'must be a URL of at most 2048 characters' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\\s]/.test(value)) return { ok: false, reason: 'must not contain spaces, control characters or backslashes' };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: 'is not a valid absolute URL' };
  }
  if (url.hash || value.includes('#')) return { ok: false, reason: 'must not contain a fragment' };
  if (url.username || url.password) return { ok: false, reason: 'must not contain a user name or password' };
  if (!url.hostname) return { ok: false, reason: 'needs a host name' };
  if (url.protocol === 'https:') return { ok: true, url };
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return { ok: true, url };
  return { ok: false, reason: 'must use https (http is only allowed for localhost, 127.0.0.1 and [::1])' };
}

/** "claude.ai", "127.0.0.1:53124": what a person recognises on the consent page. */
export const redirectHost = (uri) => {
  try { return new URL(uri).host; } catch { return ''; }
};

// ------------------------------------------------------------------------------------------------------------- scopes
export const OAUTH_SCOPES = MCP_SCOPES; // tickets:read, tickets:write, workflows:run, kb:read, users:read, metrics:read
/** What a customer (role viewer) can ever be given: reading their own tickets and the published knowledge base. */
export const CUSTOMER_OAUTH_SCOPES = Object.freeze(['tickets:read', 'kb:read']);
/** Used when a client asks for no scope at all, or for nothing this server knows: read-only. */
export const DEFAULT_OAUTH_SCOPES = Object.freeze(['tickets:read', 'kb:read']);

export const SCOPE_TEXT = Object.freeze({
  'tickets:read': { label: 'Read tickets', text: 'Search and open tickets and read their comments.', writes: false },
  'tickets:write': { label: 'Create and update tickets', text: 'Open tickets, reply, add internal notes, change status, priority, category and assignee.', writes: true },
  'kb:read': { label: 'Search the knowledge base', text: 'Find and read published articles.', writes: false },
  'workflows:run': { label: 'Run workflows', text: 'List workflows and start the ones that use the "API call" trigger.', writes: true },
  'metrics:read': { label: 'Read support metrics', text: 'Ticket volume, response and resolution times, SLA and satisfaction.', writes: false },
  'users:read': { label: 'Look up people', text: 'Find colleagues by name or e-mail, for example to assign a ticket.', writes: false },
});

/** Scopes a person with this role may ever grant. Every staff role is treated alike (a connection never becomes an admin). */
export const allowedScopesForRole = (role) => (roles.normalizeRole(role) === 'viewer' ? [...CUSTOMER_OAUTH_SCOPES] : [...OAUTH_SCOPES]);

/** "tickets:read kb:read" -> ['tickets:read', 'kb:read'] (known scopes only, no duplicates). Unknown scopes are ignored (RFC 6749 3.3). */
export function parseScopes(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/\s+/);
  const seen = new Set();
  for (const s of list) if (typeof s === 'string' && OAUTH_SCOPES.includes(s)) seen.add(s);
  return OAUTH_SCOPES.filter((s) => seen.has(s));
}

/**
 * Narrow scopes to what the role allows. `granted` keeps the canonical order; `dropped` lists what the role ruled out.
 * tickets:write implies tickets:read, so a write scope pulls the read scope in (it is part of the same capability).
 */
export function narrowScopesForRole(scopes, role) {
  const wanted = parseScopes(scopes);
  const allowed = new Set(allowedScopesForRole(role));
  const granted = wanted.filter((s) => allowed.has(s));
  if (granted.includes('tickets:write') && !granted.includes('tickets:read')) granted.unshift('tickets:read');
  return { granted: OAUTH_SCOPES.filter((s) => granted.includes(s)), dropped: wanted.filter((s) => !allowed.has(s)) };
}

// ------------------------------------------------------------------------------------------------------------ URLs
/**
 * Public address of this FlowTicket install, e.g. https://help.example.com (no trailing slash). MCP_PUBLIC_URL wins, then the
 * install-wide FLOWTICKET_URL / APP_URL / FRONTEND_URL (the all-in-one compose sets all of them from FLOWTICKET_URL).
 * It is configuration, never derived from a request header: the issuer must not be something a caller can choose.
 */
export function publicBaseUrl(env = process.env) {
  const raw = [env.MCP_PUBLIC_URL, env.FLOWTICKET_URL, env.APP_URL, env.FRONTEND_URL].find((v) => typeof v === 'string' && v.trim());
  const base = (raw || 'http://localhost:8080').trim().replace(/\/+$/, '');
  try {
    const u = new URL(base);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('scheme');
    return `${u.origin}${u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return 'http://localhost:8080';
  }
}

export function oauthUrls(env = process.env) {
  const base = publicBaseUrl(env);
  return Object.freeze({
    base,
    issuer: base,
    resource: `${base}/mcp`,
    resourceMetadata: `${base}/.well-known/oauth-protected-resource/mcp`,
    authorizationServerMetadata: `${base}/.well-known/oauth-authorization-server`,
    authorization: `${base}/oauth/authorize`,
    token: `${base}/oauth/token`,
    registration: `${base}/oauth/register`,
    revocation: `${base}/oauth/revoke`,
    consent: `${base}/connect-assistant`,
    documentation: `${base}/help/guides/MCP_SERVER`,
  });
}

/** Do two resource indicators name the same MCP server? Trailing slashes and case of scheme/host do not matter. */
export function sameResource(a, b) {
  const norm = (v) => {
    try {
      const u = new URL(String(v));
      if (u.search || u.hash) return null;
      return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    } catch { return null; }
  };
  const x = norm(a);
  return x !== null && x === norm(b);
}

/** WWW-Authenticate challenge of a 401 from /mcp: points the client at the protected resource metadata (RFC 9728). */
export function wwwAuthenticate(env = process.env, { error, description } = {}) {
  const parts = ['realm="FlowTicket MCP"'];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${String(description).replace(/[\\"\r\n]/g, ' ')}"`);
  parts.push(`resource_metadata="${oauthUrls(env).resourceMetadata}"`);
  return `Bearer ${parts.join(', ')}`;
}

export const authorizationServerMetadata = (env = process.env) => {
  const u = oauthUrls(env);
  return {
    issuer: u.issuer,
    authorization_endpoint: u.authorization,
    token_endpoint: u.token,
    registration_endpoint: u.registration,
    revocation_endpoint: u.revocation,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [...OAUTH_SCOPES],
    authorization_response_iss_parameter_supported: true,
    service_documentation: u.documentation,
  };
};

export const protectedResourceMetadata = (env = process.env) => {
  const u = oauthUrls(env);
  return {
    resource: u.resource,
    authorization_servers: [u.issuer],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'FlowTicket MCP server',
    resource_documentation: u.documentation,
  };
};
