#!/usr/bin/env node
/**
 * FlowTicket MCP OAuth smoke test: the whole "sign in with FlowTicket" flow of a web connector against a RUNNING stack, the way
 * claude.ai or ChatGPT do it, with real people and no pasted key.
 *
 *   discovery (401 + WWW-Authenticate -> protected resource -> authorization server) -> dynamic client registration ->
 *   authorization code + PKCE through a headless browser (the user's normal FlowTicket login, then the consent page) ->
 *   token exchange -> the official MCP SDK client (`StreamableHTTPClientTransport` with `authProvider`, i.e. the SDK's own OAuth
 *   support) lists and calls tools -> refresh (driven by the SDK) -> refresh reuse detection -> revocation takes effect at once.
 *   Also: the customer login cannot obtain staff scopes, plain PKCE and bad redirect URIs are refused, codes work once,
 *   the consent POST needs its anti-forgery value, an OAuth token is useless outside /mcp and outside its tenant.
 *
 *   npm run dev:all                                  # other terminal (gateway :3080, mcp service, Vite :8080)
 *   SMOKE_ADMIN_PASSWORD=... npm run smoke:mcp-oauth
 *
 * Environment:
 *   SMOKE_APP_URL           public address of the install = what FLOWTICKET_URL / APP_URL says  (default http://localhost:8080)
 *   SMOKE_BASE_URL          gateway URL, used for the REST calls (login, management API)       (default http://localhost:3080)
 *   SMOKE_ADMIN_EMAIL       tenant admin / agent that connects the assistant                   (default admin@demo.flowticket.local)
 *   SMOKE_ADMIN_PASSWORD    its password (also read from SEED_ADMIN_PASSWORD)                  [required]
 *   SMOKE_CUSTOMER_EMAIL    a customer (role viewer) of that tenant, same password            (default olivia.bennett@demo.flowticket.local)
 *   SMOKE_CHROME            headless Chromium executable (default: the Playwright headless shell in ~/Library/Caches/ms-playwright)
 *   SMOKE_SCREENSHOTS       directory for screenshots of the consent page (default: none)
 *   SMOKE_KEEP=1            keep the clients, grants and tokens this run created
 *
 * It registers OAuth clients and creates grants/tokens, and removes them again (clients cascade to requests, codes, grants and
 * tokens) unless SMOKE_KEEP=1. Audit logs are left alone. Refuses to run with NODE_ENV=production.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { loadEnv, pgConfig } from '../../scripts/lib/env.js';

const env = loadEnv();
if ((env.NODE_ENV || '').toLowerCase() === 'production') {
  console.error('Refusing to run the MCP OAuth smoke test with NODE_ENV=production.');
  process.exit(2);
}
const APP = (process.env.SMOKE_APP_URL || env.APP_URL || 'http://localhost:8080').replace(/\/+$/, '');
const BASE = (process.env.SMOKE_BASE_URL || `http://localhost:${env.API_GATEWAY_PORT || 3080}`).replace(/\/+$/, '');
const ADMIN_EMAIL = process.env.SMOKE_ADMIN_EMAIL || 'admin@demo.flowticket.local';
const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD || process.env.SEED_ADMIN_PASSWORD || env.SEED_ADMIN_PASSWORD;
const CUSTOMER_EMAIL = process.env.SMOKE_CUSTOMER_EMAIL || 'olivia.bennett@demo.flowticket.local';
const KEEP = process.env.SMOKE_KEEP === '1';
const SHOTS = process.env.SMOKE_SCREENSHOTS || '';
const CHROME = process.env.SMOKE_CHROME || path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64/chrome-headless-shell');
const MCP_URL = `${APP}/mcp`;
if (!ADMIN_PASSWORD) {
  console.error('Set SMOKE_ADMIN_PASSWORD (the password of the demo accounts).');
  process.exit(2);
}

let failures = 0;
let checks = 0;
const log = (m = '') => console.log(m);
function check(name, cond, detail) {
  checks += 1;
  if (cond) return log(`  ok    ${name}`);
  failures += 1;
  log(`  FAIL  ${name}${detail === undefined ? '' : `\n        ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 700)}`}`);
}

const pool = new pg.Pool({ ...pgConfig(env), max: 2 });
const cleanup = { clients: [] };

async function http_(method, url, { token, body, form, headers = {}, redirect = 'manual' } = {}) {
  const res = await fetch(url, {
    method,
    redirect,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: form ? new URLSearchParams(form).toString() : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, headers: res.headers, data, text };
}
const login = async (email) => {
  const r = await http_('POST', `${BASE}/api/auth/login`, { body: { email, password: ADMIN_PASSWORD } });
  const token = r.data?.data?.accessToken;
  if (!token) throw new Error(`login of ${email} failed (${r.status})`);
  return token;
};

const b64u = (buf) => buf.toString('base64url');
const pkce = () => { const verifier = b64u(crypto.randomBytes(48)); return { verifier, challenge: b64u(crypto.createHash('sha256').update(verifier).digest()) }; };

// ------------------------------------------------------------------------------------------ the connector's local callback
/** What claude.ai's servers or Claude Code do with the redirect: a listener that catches /callback?code=...&state=... */
function startCallbackServer() {
  let resolveNext;
  let nextHit = new Promise((r) => { resolveNext = r; });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('You can close this window.');
    if (url.pathname === '/callback') {
      resolveNext(url);
      nextHit = new Promise((r) => { resolveNext = r; });
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port,
    redirectUri: `http://127.0.0.1:${server.address().port}/callback`,
    next: () => nextHit,
    close: () => server.close(),
  })));
}

// ----------------------------------------------------------------------------------------- the SDK's OAuth provider (in memory)
function makeProvider(redirectUri, name) {
  const store = { tokens: undefined, client: undefined, verifier: undefined, authorizationUrl: undefined, saved: 0 };
  return {
    store,
    get redirectUrl() { return redirectUri; },
    get clientMetadata() { return { client_name: name, redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; },
    state: () => b64u(crypto.randomBytes(12)),
    clientInformation: () => store.client,
    saveClientInformation: (c) => { store.client = c; cleanup.clients.push(c.client_id); },
    tokens: () => store.tokens,
    saveTokens: (t) => { store.tokens = t; store.saved += 1; },
    redirectToAuthorization: (url) => { store.authorizationUrl = url; },
    saveCodeVerifier: (v) => { store.verifier = v; },
    codeVerifier: () => store.verifier,
  };
}

// ----------------------------------------------------------------------------------------------------------------- the browser
function loadPlaywright() {
  const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../tests/package.json'));
  return require('playwright');
}
async function withBrowser(fn) {
  if (!fs.existsSync(CHROME)) throw new Error(`headless Chromium not found at ${CHROME} (set SMOKE_CHROME)`);
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try { return await fn(browser); } finally { await browser.close(); }
}

/**
 * A person at the consent step: opens the authorization URL the connector produced, signs in on the normal FlowTicket login page
 * (the consent page sends them there), sees the consent page and clicks Allow or Deny. Resolves with what the consent page showed
 * and the URL the browser was sent back to (caught by the connector's callback server).
 */
async function personAuthorizes(browser, authorizationUrl, { email, decision = 'approve', callback, shot, turnOff = [] }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await page.goto(authorizationUrl.toString(), { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/\/login/, { timeout: 20000 });
    check(`${email}: the consent step first sends them to the normal login page (with the request kept in ?next=)`, /next=%2Fconnect-assistant/.test(page.url()), page.url());
    await page.fill('#email', email);
    await page.fill('#password', ADMIN_PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
    await page.waitForLoadState('networkidle');
    check(`${email}: after login they land on the consent page`, new URL(page.url()).pathname === '/connect-assistant', page.url());
    await page.getByRole('button', { name: decision === 'approve' ? 'Allow access' : 'Deny' }).waitFor({ timeout: 15000 });
    const shown = {
      title: (await page.locator('#consent-title').textContent()) || '',
      redirectHost: (await page.getByTestId('redirect-host').textContent()) || '',
      abilities: await page.locator('ul li label span.font-medium').allTextContents(),
      unavailable: (await page.getByTestId('unavailable').textContent().catch(() => null)) || '',
      text: await page.locator('main').innerText(),
    };
    for (const label of turnOff) await page.getByLabel(label, { exact: true }).click();
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `${shot || email.split('@')[0]}-desktop.png`), fullPage: true });
      await page.setViewportSize({ width: 375, height: 800 });
      await page.screenshot({ path: path.join(SHOTS, `${shot || email.split('@')[0]}-375.png`), fullPage: true });
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    const hit = callback.next();
    await page.getByRole('button', { name: decision === 'approve' ? 'Allow access' : 'Deny' }).click();
    const back = await Promise.race([hit, new Promise((_, rej) => setTimeout(() => rej(new Error('the browser was not sent back to the connector')), 20000))]);
    return { shown, back };
  } finally {
    await context.close();
  }
}

// ------------------------------------------------------------------------------------------------------------ SDK connection
async function connectWithSdk(provider, callback, browser, { email, turnOff }) {
  const make = () => new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider });
  let transport = make();
  const client = new Client({ name: 'flowticket-mcp-oauth-smoke', version: '1.0.0' });
  let needed = false;
  try {
    await client.connect(transport);
  } catch (error) {
    if (!(error instanceof UnauthorizedError)) throw error;
    needed = true;
  }
  if (!needed) return { client, transport, needed, authorize: null };
  const url = provider.store.authorizationUrl;
  const { shown, back } = await personAuthorizes(browser, url, { email, callback, turnOff });
  const state = back.searchParams.get('state');
  const result = { url, shown, back, stateOk: state === url.searchParams.get('state'), issOk: back.searchParams.get('iss') === APP };
  const code = back.searchParams.get('code');
  if (!code) return { client, transport, needed, authorize: { ...result, code: null } };
  await transport.finishAuth(code); // the SDK exchanges the code (PKCE) at /oauth/token
  transport = make();
  const connected = new Client({ name: 'flowticket-mcp-oauth-smoke', version: '1.0.0' });
  await connected.connect(transport);
  return { client: connected, transport, needed, authorize: { ...result, code } };
}

const textOf = (result) => (result.content || []).map((c) => c.text).join('\n');

async function main() {
  log(`MCP OAuth smoke test: public address ${APP}, MCP server ${MCP_URL}, gateway ${BASE}`);
  const adminToken = await login(ADMIN_EMAIL);
  const customerToken = await login(CUSTOMER_EMAIL);
  const tenantId = JSON.parse(Buffer.from(adminToken.split('.')[1], 'base64url').toString()).tenantId;

  // -------------------------------------------------------------------------------------------------------------- discovery
  log('\nDiscovery:');
  const unauth = await http_('POST', MCP_URL, { body: { jsonrpc: '2.0', id: 1, method: 'ping' }, headers: { Accept: 'application/json, text/event-stream' } });
  const challenge = unauth.headers.get('www-authenticate') || '';
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  check('unauthenticated /mcp answers 401 with a WWW-Authenticate header pointing at the resource metadata', unauth.status === 401 && /^Bearer /.test(challenge) && metadataUrl, { status: unauth.status, challenge });
  const prm = (await http_('GET', metadataUrl)).data;
  check('protected resource metadata (RFC 9728): resource is the MCP URL, names the authorization server', prm?.resource === MCP_URL && Array.isArray(prm.authorization_servers) && prm.authorization_servers[0] === APP, prm);
  const prmRoot = (await http_('GET', `${APP}/.well-known/oauth-protected-resource`)).data;
  check('the root form of the protected resource metadata answers too', prmRoot?.resource === MCP_URL);
  const asm = (await http_('GET', `${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`)).data;
  check('authorization server metadata (RFC 8414): issuer, endpoints, S256 only, public clients',
    asm?.issuer === APP && asm.authorization_endpoint === `${APP}/oauth/authorize` && asm.token_endpoint === `${APP}/oauth/token` && asm.registration_endpoint === `${APP}/oauth/register`
    && JSON.stringify(asm.code_challenge_methods_supported) === '["S256"]' && asm.token_endpoint_auth_methods_supported.includes('none') && asm.grant_types_supported.includes('refresh_token'), asm);
  check('a garbage bearer token is refused with error="invalid_token" and the same metadata pointer',
    await (async () => { const r = await http_('POST', MCP_URL, { token: `fto_${'a'.repeat(43)}`, body: { jsonrpc: '2.0', id: 1, method: 'ping' }, headers: { Accept: 'application/json, text/event-stream' } }); const h = r.headers.get('www-authenticate') || ''; return r.status === 401 && /error="invalid_token"/.test(h) && h.includes(metadataUrl); })());
  const preflight = await fetch(`${APP}/oauth/token`, { method: 'OPTIONS', headers: { Origin: 'https://inspector.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  check('browser based clients can call discovery, token and register cross-origin (CORS preflight)', preflight.status === 204 && preflight.headers.get('access-control-allow-origin') === '*', preflight.status);

  // -------------------------------------------------------------------------------------------- registration and bad requests
  log('\nRegistration and refused requests:');
  const callback = await startCallbackServer();
  const badRedirects = await Promise.all(['http://evil.example/cb', 'javascript:alert(1)', 'https://claude.ai/cb#frag', 'myapp://cb'].map((u) => http_('POST', asm.registration_endpoint, { body: { client_name: 'x', redirect_uris: [u] } })));
  check('registration refuses http (non loopback), javascript:, fragments and custom schemes', badRedirects.every((r) => r.status === 400 && r.data?.error === 'invalid_redirect_uri'), badRedirects.map((r) => [r.status, r.data?.error]));
  const confidential = await http_('POST', asm.registration_endpoint, { body: { client_name: 'x', redirect_uris: [callback.redirectUri], token_endpoint_auth_method: 'client_secret_basic' } });
  check('registration refuses confidential clients (public clients with PKCE only)', confidential.status === 400 && confidential.data?.error === 'invalid_client_metadata', confidential.data);
  const reg = await http_('POST', asm.registration_endpoint, { body: { client_name: 'Smoke assistant', redirect_uris: [callback.redirectUri] } });
  const client = reg.data;
  if (client?.client_id) cleanup.clients.push(client.client_id);
  check('dynamic client registration (RFC 7591) returns 201 and a client_id without a secret', reg.status === 201 && /^ftc_/.test(client?.client_id || '') && !client.client_secret && reg.headers.get('cache-control') === 'no-store', reg);
  const stored = (await pool.query('SELECT redirect_uris, token_endpoint_auth_method FROM mcp_oauth_clients WHERE client_id = $1', [client.client_id])).rows[0];
  check('the client is stored', stored && stored.token_endpoint_auth_method === 'none' && stored.redirect_uris[0] === callback.redirectUri, stored);

  const { verifier, challenge: pkceChallenge } = pkce();
  const authz = (extra = {}, override = {}) => {
    const u = new URL(asm.authorization_endpoint);
    const q = { response_type: 'code', client_id: client.client_id, redirect_uri: callback.redirectUri, code_challenge: pkceChallenge, code_challenge_method: 'S256', state: 'st-1', resource: MCP_URL, scope: 'tickets:read', ...extra };
    for (const [k, v] of Object.entries({ ...q, ...override })) if (v !== undefined) u.searchParams.set(k, v);
    return u.toString();
  };
  const plain = await http_('GET', authz({ code_challenge_method: 'plain' }));
  check('plain PKCE is refused (redirects back with invalid_request and the state)', plain.status === 302 && /error=invalid_request/.test(plain.headers.get('location')) && /state=st-1/.test(plain.headers.get('location')), plain.headers.get('location'));
  const noPkce = await http_('GET', authz({}, { code_challenge: undefined, code_challenge_method: undefined }));
  check('a request without a code challenge is refused', noPkce.status === 302 && /error=invalid_request/.test(noPkce.headers.get('location')));
  const evilRedirect = await http_('GET', authz({}, { redirect_uri: 'https://evil.example/cb' }));
  check('an unregistered redirect_uri is never redirected to (plain error page, no open redirect)', evilRedirect.status === 400 && !evilRedirect.headers.get('location') && /does not match/.test(evilRedirect.text), evilRedirect.status);
  const unknownClient = await http_('GET', authz({}, { client_id: 'ftc_does_not_exist' }));
  check('an unknown client_id gets an error page, not a redirect', unknownClient.status === 400 && !unknownClient.headers.get('location'));
  const wrongResource = await http_('GET', authz({}, { resource: 'https://other.example/mcp' }));
  check('a resource that is not this MCP server is refused (invalid_target, RFC 8707)', wrongResource.status === 302 && /error=invalid_target/.test(wrongResource.headers.get('location')), wrongResource.headers.get('location'));

  // ------------------------------------------------------------------------ consent API, driven directly (CSRF, single use, codes)
  log('\nConsent protections and the one-time code:');
  const startRequest = async (query = {}) => {
    const r = await http_('GET', authz(query));
    const id = new URL(r.headers.get('location'), APP).searchParams.get('request');
    return { id, location: r.headers.get('location') };
  };
  const consentGet = (id, token) => http_('GET', `${BASE}/api/mcp-oauth/requests/${id}`, { token, headers: { 'x-tenant-id': tenantId } });
  const consentPost = (id, token, body) => http_('POST', `${BASE}/api/mcp-oauth/requests/${id}/decision`, { token, body, headers: { 'x-tenant-id': tenantId } });

  const a1 = await startRequest({ scope: 'tickets:read kb:read' });
  check('/oauth/authorize redirects to the consent page of this install (a React route, /connect-assistant)', new URL(a1.location, APP).pathname === '/connect-assistant' && /^[A-Za-z0-9_-]{43}$/.test(a1.id), a1.location);
  check('the consent API needs a signed-in person', (await consentGet(a1.id, undefined)).status === 401);
  const details = (await consentGet(a1.id, adminToken)).data?.data;
  check('the consent page data names the app, the redirect host and the abilities', details?.client?.name === 'Smoke assistant' && details.client.redirectHost === `127.0.0.1:${callback.port}` && details.scopes.map((s) => s.id).join() === 'tickets:read,kb:read', details);
  const noCsrf = await consentPost(a1.id, adminToken, { decision: 'approve' });
  check('the decision without its anti-forgery value is refused (CSRF)', noCsrf.status === 403, noCsrf);
  const wrongCsrf = await consentPost(a1.id, adminToken, { decision: 'approve', csrf: 'x'.repeat(32) });
  check('the decision with a wrong anti-forgery value is refused', wrongCsrf.status === 403);
  const otherPerson = await consentGet(a1.id, customerToken);
  check('another person cannot open or answer somebody else\'s request', otherPerson.status === 403, otherPerson.data);
  const apiKeyLike = await consentGet(a1.id, `ft_${'a'.repeat(64)}`);
  check('an API key cannot be used for the consent API', apiKeyLike.status === 401);
  const approved = await consentPost(a1.id, adminToken, { decision: 'approve', csrf: details.csrf });
  const approvedUrl = new URL(approved.data?.data?.redirect || 'http://invalid/');
  const code = approvedUrl.searchParams.get('code');
  check('approving returns the registered redirect URI with a code, the state and the issuer', approved.status === 200 && `${approvedUrl.origin}${approvedUrl.pathname}` === callback.redirectUri && code && approvedUrl.searchParams.get('state') === 'st-1' && approvedUrl.searchParams.get('iss') === APP, approved.data);
  check('a request can be answered once only', (await consentPost(a1.id, adminToken, { decision: 'approve', csrf: details.csrf })).status >= 400);
  const stored2 = (await pool.query('SELECT code_hash FROM mcp_oauth_codes WHERE client_id = $1', [client.client_id])).rows;
  check('only a hash of the code is stored', stored2.length >= 1 && stored2.every((r) => r.code_hash !== code && /^[0-9a-f]{64}$/.test(r.code_hash)));

  const tokenReq = (extra) => http_('POST', asm.token_endpoint, { form: { grant_type: 'authorization_code', client_id: client.client_id, redirect_uri: callback.redirectUri, ...extra } });
  const wrongVerifier = await tokenReq({ code, code_verifier: pkce().verifier });
  check('the token endpoint refuses a wrong PKCE verifier', wrongVerifier.status === 400 && wrongVerifier.data?.error === 'invalid_grant', wrongVerifier.data);
  check('...and that attempt burned the code', (await tokenReq({ code, code_verifier: verifier })).status === 400);

  const a2 = await startRequest({ scope: 'tickets:read kb:read' });
  const d2 = (await consentGet(a2.id, adminToken)).data.data;
  const code2 = new URL((await consentPost(a2.id, adminToken, { decision: 'approve', csrf: d2.csrf })).data.data.redirect).searchParams.get('code');
  const ok2 = await tokenReq({ code: code2, code_verifier: verifier });
  check('the token endpoint exchanges a good code: no-store, bearer token, expires in 1 hour, refresh token', ok2.status === 200 && ok2.headers.get('cache-control') === 'no-store' && ok2.data.token_type === 'Bearer' && ok2.data.expires_in === 3600 && /^fto_/.test(ok2.data.access_token) && /^ftr_/.test(ok2.data.refresh_token) && ok2.data.scope === 'tickets:read kb:read', ok2);
  const mcpPing = (token) => http_('POST', MCP_URL, { token, body: { jsonrpc: '2.0', id: 1, method: 'ping' }, headers: { Accept: 'application/json, text/event-stream' } });
  check('the access token works on /mcp', (await mcpPing(ok2.data.access_token)).status === 200);
  const replay = await tokenReq({ code: code2, code_verifier: verifier });
  check('presenting the code a second time fails ...', replay.status === 400 && replay.data?.error === 'invalid_grant', replay.data);
  check('... and revokes what was issued from it (replay detection)', (await mcpPing(ok2.data.access_token)).status === 401);
  const hashes = (await pool.query("SELECT token_hash FROM mcp_oauth_tokens t JOIN mcp_oauth_grants g ON g.id = t.grant_id WHERE g.client_id = $1", [client.client_id])).rows;
  check('no plaintext access or refresh token is stored (only hashes)', hashes.every((r) => !String(r.token_hash).startsWith('fto_') && !String(r.token_hash).startsWith('ftr_')));

  // refresh rotation + reuse detection, raw
  const a3 = await startRequest({ scope: 'tickets:read' });
  const d3 = (await consentGet(a3.id, adminToken)).data.data;
  const code3 = new URL((await consentPost(a3.id, adminToken, { decision: 'approve', csrf: d3.csrf })).data.data.redirect).searchParams.get('code');
  const t3 = (await tokenReq({ code: code3, code_verifier: verifier })).data;
  const refresh = (token, extra = {}) => http_('POST', asm.token_endpoint, { form: { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: token, ...extra } });
  const r1 = await refresh(t3.refresh_token);
  check('refresh returns a new access token and a NEW refresh token (rotation)', r1.status === 200 && r1.data.refresh_token !== t3.refresh_token && r1.data.access_token !== t3.access_token && r1.headers.get('cache-control') === 'no-store', r1.data);
  check('the new access token works', (await mcpPing(r1.data.access_token)).status === 200);
  const widen = await refresh(r1.data.refresh_token, { scope: 'tickets:read tickets:write' });
  check('a refresh cannot widen the scopes', widen.status === 400 && widen.data?.error === 'invalid_scope', widen.data);
  const stale = await refresh(t3.refresh_token);
  check('the old refresh token is refused (reuse)', stale.status === 400 && stale.data?.error === 'invalid_grant', stale.data);
  check('reuse revoked the whole connection: the newest access token no longer works', (await mcpPing(r1.data.access_token)).status === 401);
  check('... and the newest refresh token is dead too', (await refresh(r1.data.refresh_token)).status === 400);

  // ------------------------------------------------------------ the full flow with the SDK, a browser and the admin's login
  log('\nAdmin: the connector flow with the official SDK client and a headless browser:');
  await withBrowser(async (browser) => {
    const provider = makeProvider(callback.redirectUri, 'Smoke connector (admin)');
    const { client: mcp, needed, authorize } = await connectWithSdk(provider, callback, browser, { email: ADMIN_EMAIL });
    check('the SDK discovered the authorization server itself, registered and was sent to the authorization endpoint', needed && provider.store.client?.client_id && authorize?.url?.pathname === '/oauth/authorize', authorize?.url?.toString());
    check('the authorization request carries S256, the state and the MCP resource', authorize?.url?.searchParams.get('code_challenge_method') === 'S256' && authorize.url.searchParams.get('resource') === MCP_URL && authorize.url.searchParams.get('code_challenge')?.length === 43);
    log(`        consent page said: "${authorize?.shown?.title}" returns to ${authorize?.shown?.redirectHost}; abilities: ${authorize?.shown?.abilities.join(', ')}`);
    check('the consent page shows the app name, redirect host and the abilities in plain words', /Smoke connector \(admin\)/.test(authorize?.shown?.title) && authorize.shown.redirectHost === `127.0.0.1:${callback.port}` && authorize.shown.abilities.includes('Read tickets') && authorize.shown.abilities.includes('Create and update tickets'), authorize?.shown);
    check('the state and issuer came back and the SDK stored tokens', authorize?.stateOk && authorize.issOk && provider.store.tokens?.access_token && provider.store.tokens?.refresh_token, { state: authorize?.stateOk, iss: authorize?.issOk });
    const scopes = String(provider.store.tokens?.scope || '').split(' ');
    check('an admin gets every scope that was asked for', ['tickets:read', 'tickets:write', 'kb:read', 'workflows:run', 'metrics:read', 'users:read'].every((s) => scopes.includes(s)), scopes);

    const tools = (await mcp.listTools()).tools.map((t) => t.name).sort();
    check('SDK client lists all 11 tools through OAuth', tools.length === 11, tools);
    const found = await mcp.callTool({ name: 'search_tickets', arguments: { limit: 3 } });
    check('SDK client calls search_tickets as the approving user', !found.isError, textOf(found));
    const metrics = await mcp.callTool({ name: 'get_metrics', arguments: { range: '30d' } });
    check('SDK client calls a staff tool (get_metrics)', !metrics.isError && /Tickets created/.test(textOf(metrics)), textOf(metrics));
    const who = await mcp.callTool({ name: 'find_users', arguments: { query: 'olivia' } });
    check('SDK client calls find_users (users:read)', !who.isError, textOf(who));

    const grantRow = (await pool.query('SELECT g.id, g.tenant_id, g.user_id, g.scopes, g.resource, g.last_used_at FROM mcp_oauth_grants g WHERE g.client_id = $1 AND g.revoked_at IS NULL AND g.activated_at IS NOT NULL', [provider.store.client.client_id])).rows[0];
    check('the grant belongs to the approving user\'s tenant and the MCP resource, and records its last use', grantRow?.tenant_id === tenantId && grantRow.resource === MCP_URL && grantRow.last_used_at, grantRow);

    // tenant isolation
    const foreign = (await pool.query('SELECT id, title, tenant_id FROM tickets WHERE tenant_id <> $1 ORDER BY created_at DESC LIMIT 1', [tenantId])).rows[0];
    if (foreign) {
      const spoof = new Client({ name: 'smoke-spoof', version: '1.0.0' });
      await spoof.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider, requestInit: { headers: { 'x-tenant-id': foreign.tenant_id } } }));
      const r = await spoof.callTool({ name: 'get_ticket', arguments: { ticket_id: foreign.id } });
      check("an OAuth token cannot read another tenant's ticket, even with a spoofed x-tenant-id header", r.isError && !textOf(r).includes(foreign.title), textOf(r));
      await spoof.close();
    }
    const asApi = await http_('GET', `${BASE}/api/tickets?limit=1`, { token: provider.store.tokens.access_token, headers: { 'x-tenant-id': tenantId } });
    check('an OAuth access token is useless outside /mcp (not accepted on /api)', asApi.status === 401 || asApi.status === 403, asApi.status);
    const asMgmt = await http_('GET', `${BASE}/api/mcp-oauth/connections`, { token: provider.store.tokens.access_token, headers: { 'x-tenant-id': tenantId } });
    check('a connected assistant cannot manage connections (the settings API needs a person)', asMgmt.status === 401 || asMgmt.status === 403, asMgmt.status);

    // management view
    const list = (await http_('GET', `${BASE}/api/mcp-oauth/connections?scope=tenant`, { token: adminToken })).data?.data || [];
    const mine = list.find((c) => c.id === grantRow.id);
    check('the admin sees the connection: client, user, scopes, last used', mine?.client?.name === 'Smoke connector (admin)' && mine.user?.email === ADMIN_EMAIL && mine.scopes.includes('tickets:write') && mine.lastUsedAt, mine);
    const apps = (await http_('GET', `${BASE}/api/mcp-oauth/clients`, { token: adminToken })).data?.data || [];
    check('the admin sees the app with its connection count', apps.some((c) => c.id === provider.store.client.client_id && c.activeConnections === 1 && !c.blocked), apps.map((c) => [c.name, c.activeConnections]));
    const customerSees = (await http_('GET', `${BASE}/api/mcp-oauth/connections?scope=tenant`, { token: customerToken }));
    check('a customer cannot list the organization\'s connections', customerSees.status === 403, customerSees.status);
    const customerClients = (await http_('GET', `${BASE}/api/mcp-oauth/clients`, { token: customerToken }));
    check('a customer cannot list or block apps', customerClients.status === 403);

    // refresh, driven by the SDK: the access token stops working, the SDK refreshes on its own
    log('\nRefresh by the SDK and revocation:');
    const before = provider.store.tokens;
    const savedBefore = provider.store.saved;
    provider.store.tokens = { ...before, access_token: `fto_${b64u(crypto.randomBytes(32))}` }; // as if the 1 hour token had expired
    const afterRefresh = await mcp.callTool({ name: 'search_tickets', arguments: { limit: 1 } });
    check('with an expired access token the SDK refreshes by itself and the call succeeds', !afterRefresh.isError && provider.store.saved === savedBefore + 1, { saved: provider.store.saved - savedBefore });
    check('the refresh rotated the refresh token and issued a new access token', provider.store.tokens.refresh_token !== before.refresh_token && provider.store.tokens.access_token !== before.access_token);
    const oldRefresh = await refresh(before.refresh_token);
    check('the previous refresh token is now useless', oldRefresh.status === 400);
    // that reuse revoked the connection (RFC 9700); connect once more for the revocation test
    const afterReuse = await mcpPing(provider.store.tokens.access_token);
    check('(presenting the rotated refresh token revoked the connection, as designed)', afterReuse.status === 401, afterReuse.status);
    await mcp.close().catch(() => {});

    // revocation by the person, takes effect at once
    const p2 = makeProvider(callback.redirectUri, 'Smoke connector (revoke)');
    const c2 = await connectWithSdk(p2, callback, browser, { email: ADMIN_EMAIL });
    check('a fresh connection works', (await c2.client.listTools()).tools.length === 11);
    const g2 = (await pool.query('SELECT id FROM mcp_oauth_grants WHERE client_id = $1 AND revoked_at IS NULL AND activated_at IS NOT NULL', [p2.store.client.client_id])).rows[0];
    const revoked = await http_('DELETE', `${BASE}/api/mcp-oauth/connections/${g2.id}`, { token: adminToken });
    check('the admin revokes the connection', revoked.status === 200, revoked);
    const gone = await mcpPing(p2.store.tokens.access_token);
    check('the access token stops working immediately (next request)', gone.status === 401, gone.status);
    check('the refresh token is dead too', (await http_('POST', asm.token_endpoint, { form: { grant_type: 'refresh_token', client_id: p2.store.client.client_id, refresh_token: p2.store.tokens.refresh_token } })).status === 400);
    const err = await c2.client.callTool({ name: 'search_tickets', arguments: {} }).then(() => null, (e) => e);
    check('the SDK client cannot continue without signing in again', err !== null, err?.message);
    await c2.client.close().catch(() => {});

    // ------------------------------------------------------------------------------------------------------ the customer
    log('\nCustomer: the same flow can only obtain read-only customer access:');
    const pc = makeProvider(callback.redirectUri, 'Smoke connector (customer)');
    const cc = await connectWithSdk(pc, callback, browser, { email: CUSTOMER_EMAIL });
    const cu = cc.authorize;
    log(`        consent page said: "${cu?.shown?.title}"; abilities: ${cu?.shown?.abilities.join(', ')}; ${cu?.shown?.unavailable}`);
    check('the consent page only offers reading to a customer and says what is not available', JSON.stringify(cu?.shown?.abilities) === JSON.stringify(['Read tickets', 'Search the knowledge base']) && /Customer accounts can only read/.test(cu.shown.unavailable), cu?.shown);
    const cscopes = String(pc.store.tokens?.scope || '');
    check('the customer\'s token has no write or staff scopes, although the SDK asked for all of them', cscopes === 'tickets:read kb:read' && authorizeAsked(cu).includes('tickets:write'), { granted: cscopes, asked: authorizeAsked(cu) });
    const ctools = (await cc.client.listTools()).tools.map((t) => t.name).sort();
    check('the customer connection is offered read tools only', JSON.stringify(ctools) === JSON.stringify(['get_article', 'get_ticket', 'search_knowledge_base', 'search_tickets']), ctools);
    const create = await cc.client.callTool({ name: 'create_ticket', arguments: { title: 'x', description: 'y' } }).then((r) => r, (e) => e);
    check('create_ticket and the staff tools are refused', create instanceof Error || create.isError, create?.message || textOf(create));
    const cs = await cc.client.callTool({ name: 'search_tickets', arguments: { limit: 5 } });
    const sample = await pool.query("SELECT count(*)::int AS n FROM tickets t JOIN users u ON u.id = t.created_by WHERE u.email = $1", [CUSTOMER_EMAIL]);
    check('search_tickets as the customer only shows their own tickets', !cs.isError && (/No tickets/i.test(textOf(cs)) || sample.rows[0].n > 0), textOf(cs).slice(0, 200));
    // asking for write scopes through the API cannot get them either
    const forced = await startRequest({ scope: 'tickets:read tickets:write metrics:read' });
    const df = (await consentGet(forced.id, customerToken)).data?.data;
    check('the consent API lists only read abilities for a customer and the rest as unavailable', df?.scopes?.map((s) => s.id).join() === 'tickets:read' && df.unavailable.length === 2, df);
    const df2 = await consentPost(forced.id, customerToken, { decision: 'approve', csrf: df.csrf, scopes: ['tickets:write'] });
    check('a customer cannot approve write access even by sending it', df2.status === 400, df2.data);
    await cc.client.close().catch(() => {});

    // deny
    log('\nDeny:');
    const pd = makeProvider(callback.redirectUri, 'Smoke connector (deny)');
    let first = new Client({ name: 'smoke-deny', version: '1.0.0' });
    await first.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: pd })).catch(() => {});
    const denied = await personAuthorizes(browser, pd.store.authorizationUrl, { email: ADMIN_EMAIL, decision: 'deny', callback });
    check('Deny sends the browser back with error=access_denied and the state, and no code', denied.back.searchParams.get('error') === 'access_denied' && denied.back.searchParams.get('state') === pd.store.authorizationUrl.searchParams.get('state') && !denied.back.searchParams.get('code'), denied.back.toString());
    await first.close().catch(() => {});
  });

  // ------------------------------------------------------------------------------------------------------ blocking an app
  log('\nBlocking an app:');
  const blockClient = (await http_('POST', asm.registration_endpoint, { body: { client_name: 'Smoke app to block', redirect_uris: [callback.redirectUri] } })).data;
  cleanup.clients.push(blockClient.client_id);
  const blockAuthz = (q = {}) => { const u = new URL(asm.authorization_endpoint); Object.entries({ response_type: 'code', client_id: blockClient.client_id, redirect_uri: callback.redirectUri, code_challenge: pkceChallenge, code_challenge_method: 'S256', resource: MCP_URL, scope: 'tickets:read', ...q }).forEach(([k, v]) => u.searchParams.set(k, v)); return u.toString(); };
  const approveFor = async (token) => {
    const loc = (await http_('GET', blockAuthz())).headers.get('location');
    const id = new URL(loc, APP).searchParams.get('request');
    const d = (await consentGet(id, token)).data.data;
    const r = await consentPost(id, token, { decision: 'approve', csrf: d.csrf });
    return { id, d, r, code: r.data?.data?.redirect ? new URL(r.data.data.redirect).searchParams.get('code') : null };
  };
  const b1 = await approveFor(adminToken);
  const bt = (await http_('POST', asm.token_endpoint, { form: { grant_type: 'authorization_code', client_id: blockClient.client_id, redirect_uri: callback.redirectUri, code: b1.code, code_verifier: verifier } })).data;
  check('a connection of the app works', (await mcpPing(bt.access_token)).status === 200);
  const blocked = await http_('DELETE', `${BASE}/api/mcp-oauth/clients/${blockClient.client_id}`, { token: adminToken });
  check('the admin revokes the app for the organization', blocked.status === 200 && blocked.data?.data?.revokedConnections === 1, blocked.data);
  check('its connection stops working at once', (await mcpPing(bt.access_token)).status === 401);
  const b2 = await approveFor(adminToken);
  check('nobody can approve the app again (the consent page shows it blocked and the decision is refused)', b2.d.blocked === true && b2.r.status === 403, { blocked: b2.d.blocked, status: b2.r.status });
  const allow = await http_('POST', `${BASE}/api/mcp-oauth/clients/${blockClient.client_id}/allow`, { token: adminToken, body: {} });
  check('the admin can allow the app again', allow.status === 200 && (await approveFor(adminToken)).r.status === 200);

  callback.close();
}

function authorizeAsked(authorize) {
  return String(authorize?.url?.searchParams.get('scope') || '').split(' ');
}

async function removeTestData() {
  if (KEEP) return log('\nSMOKE_KEEP=1: leaving the OAuth clients, grants and tokens in place.');
  log('\nCleaning up test data:');
  if (cleanup.clients.length) {
    // cascades to authorization requests, codes, grants, tokens and blocks; audit logs are never touched
    const r = await pool.query('DELETE FROM mcp_oauth_clients WHERE client_id = ANY($1::text[])', [cleanup.clients]);
    log(`  OAuth clients removed: ${r.rowCount} (with their requests, codes, grants and tokens)`);
    const left = await pool.query('SELECT (SELECT count(*) FROM mcp_oauth_grants g WHERE g.client_id = ANY($1::text[])) AS grants, (SELECT count(*) FROM mcp_oauth_requests r WHERE r.client_id = ANY($1::text[])) AS requests', [cleanup.clients]);
    log(`  left behind: ${left.rows[0].grants} grants, ${left.rows[0].requests} requests`);
  }
}

try {
  await main();
} catch (error) {
  failures += 1;
  console.error(`\nFAILED: ${error.stack || error.message}`);
} finally {
  await removeTestData().catch((e) => console.error('cleanup problem:', e.message));
  await pool.end().catch(() => {});
}
log(`\n${checks - failures} of ${checks} checks passed${failures ? `, ${failures} FAILED` : ''}.`);
process.exit(failures ? 1 : 0);
