/**
 * Generic OpenID Connect relying party (authorization code flow with PKCE) built on node:crypto + axios only.
 * Works with any compliant provider: Microsoft Entra ID (Azure AD), Okta, Keycloak, Auth0, Google Workspace, ...
 *
 *   discover()            GET <issuer>/.well-known/openid-configuration
 *   buildAuthorizationUrl()  state + nonce + PKCE (S256)
 *   exchangeCode()        token endpoint (client_secret_basic, or _post when that is all the provider offers)
 *   verifyIdToken()       signature (RS256/RS384/RS512/ES256/ES384/PS256 via the provider's JWKS) and the
 *                         iss / aud / azp / exp / nbf / iat / nonce checks
 *   profileFromClaims()   e-mail + verified-e-mail rules
 *
 * Every request to a provider-controlled URL goes through shared/ssrf-guard.js (scheme, private ranges, DNS-rebinding
 * safe lookup, redirects off). Self-hosted providers on a private network need OUTBOUND_ALLOW_PRIVATE_HOSTS=true
 * (and OUTBOUND_ALLOW_HTTP=true for plain http), exactly like webhooks.
 */
import crypto from 'node:crypto';
import axios from 'axios';
import { assertSafeUrl, ssrfSafeAxiosOptions } from './ssrf-guard.js';

export const SUPPORTED_ID_TOKEN_ALGS = Object.freeze(['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'PS256']);
const HTTP_TIMEOUT_MS = 8000;
const MAX_BODY_BYTES = 1024 * 1024;
const DISCOVERY_TTL_MS = 10 * 60 * 1000;
const JWKS_TTL_MS = 10 * 60 * 1000;
const JWKS_MIN_REFETCH_MS = 30 * 1000;
const CLOCK_SKEW_SECONDS = 120;

export class OidcError extends Error {
  /** `code` is a stable, non-sensitive identifier; `message` is safe to show to an administrator. */
  constructor(code, message) {
    super(message);
    this.name = 'OidcError';
    this.code = code;
  }
}

const b64urlJson = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

// ---------------------------------------------------------------------------
// Issuer helpers
// ---------------------------------------------------------------------------

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** Entra ID issuer for a directory (tenant) id or verified domain. "common"/"organizations" are multi-tenant: refused. */
export function azureIssuer(directory) {
  const id = String(directory || '').trim();
  if (!GUID.test(id) && !DOMAIN.test(id)) {
    throw new OidcError('invalid_azure_tenant', 'Enter the Directory (tenant) ID as a GUID, or a verified domain such as contoso.onmicrosoft.com.');
  }
  return `https://login.microsoftonline.com/${id.toLowerCase()}/v2.0`;
}

/** Discovery document location for an issuer URL (a trailing slash on the issuer is tolerated). */
export function discoveryUrl(issuer) {
  return `${String(issuer).replace(/\/+$/, '')}/.well-known/openid-configuration`;
}

// ---------------------------------------------------------------------------
// HTTP (SSRF guarded)
// ---------------------------------------------------------------------------

/** assertSafeUrl, with the guard's SsrfError translated into an OidcError the callers already handle. */
async function guardUrl(url) {
  try {
    return await assertSafeUrl(url);
  } catch (error) {
    if (error?.code === 'SSRF_BLOCKED') throw new OidcError('ssrf_blocked', `The identity provider address is not allowed (${error.message.toLowerCase()}).`);
    throw error;
  }
}

async function safeRequest(method, url, { data, headers, auth } = {}) {
  await guardUrl(url);
  try {
    const response = await axios.request({
      method,
      url,
      data,
      auth,
      headers: { Accept: 'application/json', ...headers },
      timeout: HTTP_TIMEOUT_MS,
      maxContentLength: MAX_BODY_BYTES,
      maxBodyLength: MAX_BODY_BYTES,
      responseType: 'json',
      validateStatus: () => true,
      ...ssrfSafeAxiosOptions(),
    });
    return { status: response.status, body: response.data };
  } catch (error) {
    if (error?.code === 'SSRF_BLOCKED') throw new OidcError('ssrf_blocked', 'The identity provider address is not allowed (private or reserved network).');
    throw new OidcError('provider_unreachable', 'Could not reach the identity provider.');
  }
}

async function getJson(url) {
  const { status, body } = await safeRequest('GET', url);
  if (status !== 200 || !body || typeof body !== 'object') {
    throw new OidcError('provider_bad_response', `The identity provider answered HTTP ${status} for ${new URL(url).pathname}.`);
  }
  return body;
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

const discoveryCache = new Map(); // issuer -> { doc, at }
const jwksCache = new Map(); // jwks_uri -> { keys: Map(kid -> {key, alg, kty}), list: [...], at, lastFetch }

export function _resetOidcCachesForTests() {
  discoveryCache.clear();
  jwksCache.clear();
}

async function assertBrowserUrl(value, label) {
  let url;
  try { url = new URL(String(value)); } catch { throw new OidcError('discovery_invalid', `Discovery document: ${label} is not a URL.`); }
  const allowHttp = process.env.OUTBOUND_ALLOW_HTTP === 'true';
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new OidcError('discovery_invalid', `Discovery document: ${label} must use https.`);
  }
  if (url.username || url.password) throw new OidcError('discovery_invalid', `Discovery document: ${label} must not contain credentials.`);
  return url.toString();
}

/**
 * Fetches and validates the provider metadata. The returned `issuer` is the one the provider announces; it must equal
 * the configured one (ignoring a trailing slash), otherwise a mis-typed URL or a hijacked document could redirect
 * tokens of another issuer into this tenant.
 */
export async function discover(issuerInput, { now = Date.now, useCache = true } = {}) {
  const configured = String(issuerInput || '').trim();
  if (!configured) throw new OidcError('invalid_issuer', 'An issuer URL is required.');
  const cached = discoveryCache.get(configured);
  if (useCache && cached && now() - cached.at < DISCOVERY_TTL_MS) return cached.doc;

  const raw = await getJson(discoveryUrl(configured));
  const strip = (v) => String(v || '').replace(/\/+$/, '');
  if (typeof raw.issuer !== 'string' || strip(raw.issuer) !== strip(configured)) {
    throw new OidcError('issuer_mismatch', 'The provider announces a different issuer than the one configured.');
  }
  for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    if (typeof raw[field] !== 'string') throw new OidcError('discovery_invalid', `Discovery document has no ${field}.`);
  }
  if (Array.isArray(raw.code_challenge_methods_supported) && !raw.code_challenge_methods_supported.includes('S256')) {
    throw new OidcError('pkce_unsupported', 'The provider does not support PKCE with S256.');
  }
  if (Array.isArray(raw.response_types_supported) && !raw.response_types_supported.includes('code')) {
    throw new OidcError('discovery_invalid', 'The provider does not support the authorization code flow.');
  }
  const algs = Array.isArray(raw.id_token_signing_alg_values_supported)
    ? raw.id_token_signing_alg_values_supported.filter((a) => SUPPORTED_ID_TOKEN_ALGS.includes(a))
    : ['RS256']; // the spec default when omitted
  if (algs.length === 0) throw new OidcError('alg_unsupported', 'The provider signs ID tokens with an algorithm this server does not support (needs RS256 or ES256).');

  const doc = {
    issuer: raw.issuer,
    authorization_endpoint: await assertBrowserUrl(raw.authorization_endpoint, 'authorization_endpoint'),
    token_endpoint: (await guardUrl(raw.token_endpoint)).toString(),
    jwks_uri: (await guardUrl(raw.jwks_uri)).toString(),
    id_token_signing_alg_values_supported: algs,
    token_endpoint_auth_methods_supported: Array.isArray(raw.token_endpoint_auth_methods_supported) ? raw.token_endpoint_auth_methods_supported : ['client_secret_basic'],
    scopes_supported: Array.isArray(raw.scopes_supported) ? raw.scopes_supported : null,
  };
  discoveryCache.set(configured, { doc, at: now() });
  return doc;
}

// ---------------------------------------------------------------------------
// Authorization request (state, nonce, PKCE)
// ---------------------------------------------------------------------------

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function pkcePair() {
  const verifier = randomToken(48); // 64 chars, within RFC 7636's 43..128
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildAuthorizationUrl({ doc, clientId, redirectUri, scope, state, nonce, challenge, loginHint }) {
  const url = new URL(doc.authorization_endpoint);
  const params = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  };
  if (loginHint) params.login_hint = loginHint;
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

// ---------------------------------------------------------------------------
// Token endpoint
// ---------------------------------------------------------------------------

/** Exchanges the authorization code. Returns the raw token response (the id_token is verified separately). */
export async function exchangeCode({ doc, clientId, clientSecret, code, redirectUri, verifier }) {
  const methods = doc.token_endpoint_auth_methods_supported;
  const useBasic = methods.includes('client_secret_basic') || !methods.includes('client_secret_post');
  const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  let auth;
  if (useBasic) {
    // RFC 6749 section 2.3.1: the credentials are form-urlencoded before the Basic encoding
    auth = { username: encodeURIComponent(clientId).replace(/%20/g, '+'), password: encodeURIComponent(clientSecret).replace(/%20/g, '+') };
  } else {
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
  }
  const { status, body } = await safeRequest('POST', doc.token_endpoint, { data: form.toString(), headers, auth });
  if (status !== 200 || !body || typeof body !== 'object') {
    // `error` is a short code from the provider (invalid_grant, invalid_client...); never log the body.
    const code = typeof body?.error === 'string' ? body.error.replace(/[^a-z_]/gi, '').slice(0, 40) : `http_${status}`;
    throw new OidcError('token_exchange_failed', `The provider rejected the code exchange (${code}).`);
  }
  if (typeof body.id_token !== 'string') throw new OidcError('no_id_token', 'The provider returned no ID token (is the "openid" scope granted?).');
  return body;
}

// ---------------------------------------------------------------------------
// JWKS + ID token verification
// ---------------------------------------------------------------------------

function importJwk(jwk) {
  if (jwk.use && jwk.use !== 'sig') return null;
  if (jwk.kty !== 'RSA' && jwk.kty !== 'EC') return null;
  try {
    return { key: crypto.createPublicKey({ key: jwk, format: 'jwk' }), alg: jwk.alg || null, kty: jwk.kty, kid: jwk.kid || null };
  } catch {
    return null;
  }
}

async function loadJwks(jwksUri, now) {
  const body = await getJson(jwksUri);
  const list = (Array.isArray(body.keys) ? body.keys : []).map(importJwk).filter(Boolean);
  const entry = { list, at: now(), lastFetch: now() };
  jwksCache.set(jwksUri, entry);
  return entry;
}

async function findKey(jwksUri, kid, alg, now) {
  let entry = jwksCache.get(jwksUri);
  const matches = (e) => e.list.filter((k) => (kid ? k.kid === kid : true) && (!k.alg || k.alg === alg)
    && (alg.startsWith('ES') ? k.kty === 'EC' : k.kty === 'RSA'));
  if (!entry || now() - entry.at > JWKS_TTL_MS) entry = await loadJwks(jwksUri, now);
  let found = matches(entry);
  if (found.length === 0 && now() - entry.lastFetch > JWKS_MIN_REFETCH_MS) {
    // key rotation: the provider may have published a new key since the cached copy
    entry = await loadJwks(jwksUri, now);
    found = matches(entry);
  }
  // Without a kid in the token header only an unambiguous key may be used.
  if (found.length === 0 || (!kid && found.length > 1)) throw new OidcError('unknown_signing_key', 'The ID token is signed with a key the provider does not publish.');
  return found[0].key;
}

function verifySignature(alg, signingInput, signature, key) {
  const data = Buffer.from(signingInput);
  switch (alg) {
    case 'RS256': return crypto.verify('sha256', data, key, signature);
    case 'RS384': return crypto.verify('sha384', data, key, signature);
    case 'RS512': return crypto.verify('sha512', data, key, signature);
    case 'ES256': return crypto.verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
    case 'ES384': return crypto.verify('sha384', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
    case 'PS256': return crypto.verify('sha256', data, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST }, signature);
    default: return false;
  }
}

/**
 * Verifies an ID token and returns its claims. Throws OidcError('invalid_id_token', ...) for anything wrong.
 * `alg` is restricted to the intersection of what this server supports and what the provider announced; `none` and the
 * HMAC family can never be accepted, so a token cannot be "signed" with the public key or the client secret.
 */
export async function verifyIdToken(idToken, { doc, clientId, nonce, now = Date.now }) {
  const fail = (why) => new OidcError('invalid_id_token', `The ID token was rejected: ${why}.`);
  if (typeof idToken !== 'string' || idToken.length > 16384) throw fail('malformed');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw fail('malformed');
  let header; let claims;
  try { header = b64urlJson(parts[0]); claims = b64urlJson(parts[1]); } catch { throw fail('malformed'); }
  if (!header || !claims || typeof claims !== 'object') throw fail('malformed');
  if (!doc.id_token_signing_alg_values_supported.includes(header.alg)) throw fail('unsupported signing algorithm');

  const key = await findKey(doc.jwks_uri, typeof header.kid === 'string' ? header.kid : null, header.alg, now);
  let signature;
  try { signature = Buffer.from(parts[2], 'base64url'); } catch { throw fail('malformed signature'); }
  let valid = false;
  try { valid = verifySignature(header.alg, `${parts[0]}.${parts[1]}`, signature, key); } catch { valid = false; }
  if (!valid) throw fail('bad signature');

  const nowSec = Math.floor(now() / 1000);
  if (claims.iss !== doc.issuer) throw fail('wrong issuer');
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(clientId)) throw fail('not issued for this client');
  if (audiences.length > 1 && claims.azp !== clientId) throw fail('authorized party mismatch');
  if (claims.azp !== undefined && claims.azp !== clientId) throw fail('authorized party mismatch');
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < nowSec) throw fail('expired');
  if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf - CLOCK_SKEW_SECONDS > nowSec)) throw fail('not valid yet');
  if (typeof claims.iat !== 'number' || claims.iat - CLOCK_SKEW_SECONDS > nowSec) throw fail('issued in the future');
  if (typeof claims.nonce !== 'string' || !nonce || claims.nonce.length !== nonce.length
    || !crypto.timingSafeEqual(Buffer.from(claims.nonce), Buffer.from(nonce))) throw fail('nonce mismatch');
  if (typeof claims.sub !== 'string' || claims.sub.length === 0 || claims.sub.length > 255) throw fail('no subject');
  return claims;
}

// ---------------------------------------------------------------------------
// Claims -> profile
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isTrue = (v) => v === true || v === 'true';

/**
 * Returns {ok:true, email, name, subject} or {ok:false, code}.
 * By default the address must be flagged verified (`email_verified`, or Entra's `xms_edov`): an unverified address
 * would let an IdP user claim someone else's local account by e-mail match. Providers that never send the flag
 * (Entra ID without optional claims) work when the tenant administrator turns `requireVerifiedEmail` off - acceptable
 * because the issuer is pinned to the organization's own directory. Entra also falls back to `preferred_username`.
 */
export function profileFromClaims(claims, { requireVerifiedEmail = true } = {}) {
  let email = typeof claims.email === 'string' ? claims.email : '';
  if (!email && !requireVerifiedEmail && typeof claims.preferred_username === 'string') email = claims.preferred_username;
  email = email.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) return { ok: false, code: 'sso_no_email' };
  if (requireVerifiedEmail && !(isTrue(claims.email_verified) || isTrue(claims.xms_edov))) return { ok: false, code: 'sso_email_unverified' };
  const name = [claims.name, [claims.given_name, claims.family_name].filter(Boolean).join(' '), email.split('@')[0]]
    .find((v) => typeof v === 'string' && v.trim()) || email;
  return { ok: true, email, name: name.trim().slice(0, 200), subject: claims.sub };
}
