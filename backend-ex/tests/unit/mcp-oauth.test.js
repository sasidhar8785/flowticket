import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import {
  challengeForVerifier, hashSecret, narrowScopesForRole, oauthUrls, parseScopes, publicBaseUrl, redirectHost, safeEqual, sameResource,
  validateRedirectUri, verifyPkceS256, wwwAuthenticate, authorizationServerMetadata, protectedResourceMetadata, OAUTH_SCOPES,
} from '../../shared/mcp-oauth.js';
import { createOAuthTokenMiddleware } from '../../shared/mcp-oauth-gateway.js';
import { createOAuthServer, OAuthError, CODE_TTL_MS } from '../../microservices/mcp-service/lib/oauth/oauth-server.js';
import { createOAuthHandlers, createOAuthLimiters } from '../../microservices/mcp-service/lib/oauth/handlers.js';
import { createRateLimiter } from '../../microservices/mcp-service/lib/oauth/limiter.js';
import { principalFromClaims } from '../../microservices/mcp-service/lib/principal.js';
import { toolsFor } from '../../microservices/mcp-service/lib/tools.js';
import { createMemoryOAuthStore } from './helpers/memory-oauth-store.js';

// OAuth 2.1 sign-in for the MCP server: PKCE, redirect URI rules, the one-time code, scope narrowing by role, refresh token
// rotation and reuse detection, revocation, tenant isolation, and the gateway step that turns an access token into the signed
// token mcp-service already understands. The PostgreSQL store is exercised by tests/smoke/mcp-oauth-smoke.mjs against a live
// stack; these tests run the same server logic over an in-memory store with the same contract.

const SECRET = 'unit-test-secret-unit-test-secret-0123456789';
const ENV = { FLOWTICKET_URL: 'https://help.example.test' };
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const ADMIN = { id: 'aaaaaaaa-0000-4000-8000-000000000001', tenantId: T1, role: 'tenant_admin' };
const AGENT = { id: 'aaaaaaaa-0000-4000-8000-000000000002', tenantId: T1, role: 'agent' };
const CUSTOMER = { id: 'cccccccc-0000-4000-8000-000000000003', tenantId: T1, role: 'viewer' };
const OTHER_ADMIN = { id: 'bbbbbbbb-0000-4000-8000-000000000004', tenantId: T2, role: 'tenant_admin' };
const REDIRECT = 'http://127.0.0.1:53124/callback';
const ALL = OAUTH_SCOPES.join(' ');

const verifier = () => crypto.randomBytes(48).toString('base64url');

function setup() {
  const clock = { t: Date.parse('2026-12-01T10:00:00Z') };
  const store = createMemoryOAuthStore({ now: () => clock.t });
  for (const [u, name, role, tenant] of [[ADMIN, 'Ada Admin', 'tenant_admin', T1], [AGENT, 'Alex Agent', 'agent', T1], [CUSTOMER, 'Olivia Customer', 'viewer', T1], [OTHER_ADMIN, 'Ola Other', 'tenant_admin', T2]]) {
    store.addMember(tenant, { id: u.id, name, email: `${name.split(' ')[0].toLowerCase()}@example.test`, storedRole: role });
  }
  store.setTenantName(T1, 'Acme');
  const oauth = createOAuthServer({ store, env: ENV, now: () => clock.t, log: { error() {} } });
  return { store, oauth, clock };
}

async function register(oauth, over = {}) {
  return oauth.registerClient({ client_name: 'Test assistant', redirect_uris: [REDIRECT], ...over });
}

/** register -> authorize -> consent (as `user`) -> approve; returns what a client needs to exchange the code. */
async function approve(ctx, user, { scope = ALL, scopes, client, v = verifier() } = {}) {
  const c = client || (await register(ctx.oauth));
  const result = await ctx.oauth.authorize({
    response_type: 'code', client_id: c.client_id, redirect_uri: REDIRECT, code_challenge: challengeForVerifier(v), code_challenge_method: 'S256',
    scope, state: 'xyz', resource: 'https://help.example.test/mcp',
  });
  expect(result.type).toBe('redirect');
  const requestId = new URL(result.location).searchParams.get('request');
  const details = await ctx.oauth.describeRequest(requestId, user);
  const decided = await ctx.oauth.decideRequest(requestId, user, { csrf: details.csrf, decision: 'approve', scopes });
  const back = new URL(decided.redirect);
  return { c, v, requestId, details, decided, code: back.searchParams.get('code'), back };
}

const tokenReq = (c, code, v, extra = {}) => ({ grant_type: 'authorization_code', client_id: c.client_id, code, code_verifier: v, redirect_uri: REDIRECT, ...extra });
const expectOAuthError = async (promise, code) => {
  const error = await promise.then(() => null, (e) => e);
  expect(error, `expected OAuthError ${code}`).toBeInstanceOf(OAuthError);
  expect(error.code).toBe(code);
  return error;
};

describe('PKCE (S256 only)', () => {
  it('accepts the matching verifier and nothing else', () => {
    const v = verifier();
    const challenge = challengeForVerifier(v);
    expect(verifyPkceS256(v, challenge)).toBe(true);
    expect(verifyPkceS256(verifier(), challenge)).toBe(false);
    expect(verifyPkceS256(`${v}x`, challenge)).toBe(false);
  });

  it('the RFC 7636 example verifies', () => {
    expect(verifyPkceS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(true);
  });

  it('refuses a verifier that is too short, has illegal characters, or equals the challenge (plain)', () => {
    const v = verifier();
    expect(verifyPkceS256('short', challengeForVerifier('short'))).toBe(false);
    expect(verifyPkceS256(`${v}!!`, challengeForVerifier(`${v}!!`))).toBe(false);
    expect(verifyPkceS256(challengeForVerifier(v), challengeForVerifier(v))).toBe(false); // "plain" use of the challenge
    expect(verifyPkceS256(undefined, challengeForVerifier(v))).toBe(false);
    expect(verifyPkceS256(v, 'not-a-challenge')).toBe(false);
  });

  it('the authorization endpoint rejects plain and missing methods and challenges', async () => {
    const { oauth } = setup();
    const c = await register(oauth);
    const base = { response_type: 'code', client_id: c.client_id, redirect_uri: REDIRECT, state: 's1' };
    const challenge = challengeForVerifier(verifier());
    for (const query of [
      { ...base, code_challenge: challenge, code_challenge_method: 'plain' },
      { ...base, code_challenge: challenge },
      { ...base, code_challenge_method: 'S256' },
      { ...base, code_challenge: 'short', code_challenge_method: 'S256' },
    ]) {
      const r = await oauth.authorize(query);
      expect(r.type).toBe('redirect');
      const url = new URL(r.location);
      expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
      expect(url.searchParams.get('error')).toBe('invalid_request');
      expect(url.searchParams.get('state')).toBe('s1');
    }
  });

  it('the token endpoint refuses a wrong verifier, and the wrong attempt burns the code', async () => {
    const ctx = setup();
    const a = await approve(ctx, ADMIN);
    await expectOAuthError(ctx.oauth.exchange(tokenReq(a.c, a.code, verifier())), 'invalid_grant');
    await expectOAuthError(ctx.oauth.exchange(tokenReq(a.c, a.code, a.v)), 'invalid_grant'); // even the right verifier no longer works
  });

  it('requires a code_verifier', async () => {
    const ctx = setup();
    const a = await approve(ctx, ADMIN);
    await expectOAuthError(ctx.oauth.exchange(tokenReq(a.c, a.code, undefined)), 'invalid_request');
  });
});

describe('redirect URIs', () => {
  const ok = ['https://claude.ai/api/mcp/auth_callback', 'https://example.com/cb?x=1', 'http://localhost:6274/oauth/callback', 'http://127.0.0.1:53124/callback', 'http://[::1]:8080/cb'];
  const bad = [
    'http://example.com/cb', 'http://localhost.evil.com/cb', 'http://127.0.0.1.evil.com/cb', 'http://0.0.0.0/cb', 'javascript:alert(1)', 'data:text/html,hi',
    'ftp://example.com/cb', 'myapp://callback', 'https://example.com/cb#frag', 'https://user:pass@example.com/cb', '/relative/path', 'https://exa mple.com/cb',
    'https://example.com/a\\b', '', 'not a url', `https://example.com/${'a'.repeat(2100)}`,
  ];
  it.each(ok)('accepts %s', (uri) => expect(validateRedirectUri(uri).ok).toBe(true));
  it.each(bad)('rejects %s', (uri) => expect(validateRedirectUri(uri).ok).toBe(false));
  it('shows the host people recognise', () => {
    expect(redirectHost('https://claude.ai/api/mcp/auth_callback')).toBe('claude.ai');
    expect(redirectHost(REDIRECT)).toBe('127.0.0.1:53124');
  });

  it('registration validates every URI and the client metadata', async () => {
    const { oauth } = setup();
    await expectOAuthError(oauth.registerClient({ client_name: 'x', redirect_uris: ['http://example.com/cb'] }), 'invalid_redirect_uri');
    await expectOAuthError(oauth.registerClient({ client_name: 'x', redirect_uris: [REDIRECT, 'javascript:alert(1)'] }), 'invalid_redirect_uri');
    await expectOAuthError(oauth.registerClient({ client_name: 'x', redirect_uris: [] }), 'invalid_redirect_uri');
    await expectOAuthError(oauth.registerClient({ client_name: 'x' }), 'invalid_redirect_uri');
    await expectOAuthError(oauth.registerClient({ redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' }), 'invalid_client_metadata');
    await expectOAuthError(oauth.registerClient({ redirect_uris: [REDIRECT], grant_types: ['password'] }), 'invalid_client_metadata');
    await expectOAuthError(oauth.registerClient({ redirect_uris: [REDIRECT], response_types: ['token'] }), 'invalid_client_metadata');
    await expectOAuthError(oauth.registerClient([]), 'invalid_client_metadata');
    const good = await register(oauth, { client_name: '  <b>Evil</b>\n name ', scope: 'tickets:read bogus' });
    expect(good).toMatchObject({ token_endpoint_auth_method: 'none', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], scope: 'tickets:read' });
    expect(good.client_id).toMatch(/^ftc_/);
    expect(good.client_name).toBe('b Evil /b name');
    expect(good.client_secret).toBeUndefined();
  });

  it('never redirects to an unregistered address or for an unknown app (no open redirect)', async () => {
    const { oauth } = setup();
    const c = await register(oauth);
    const q = { response_type: 'code', client_id: c.client_id, code_challenge: challengeForVerifier(verifier()), code_challenge_method: 'S256', state: 's' };
    for (const redirect_uri of ['https://evil.example/cb', `${REDIRECT}/../x`, 'http://127.0.0.1:53125/callback', `${REDIRECT}?x=1`, REDIRECT.toUpperCase(), 'javascript:alert(1)']) {
      const r = await oauth.authorize({ ...q, redirect_uri });
      expect(r.type, redirect_uri).toBe('page');
      expect(r.status).toBe(400);
    }
    expect((await oauth.authorize({ ...q, client_id: 'ftc_unknown', redirect_uri: REDIRECT })).type).toBe('page');
    expect((await oauth.authorize({ ...q, client_id: undefined, redirect_uri: REDIRECT })).type).toBe('page');
    // repeated parameters are not "a" redirect_uri either
    expect((await oauth.authorize({ ...q, redirect_uri: [REDIRECT, 'https://evil.example/cb'] })).type).toBe('page');
    // the single registered address is the default when none is sent
    expect((await oauth.authorize({ ...q, redirect_uri: undefined })).type).toBe('redirect');
  });

  it('the code only goes back to the registered address, with state and iss', async () => {
    const ctx = setup();
    const a = await approve(ctx, ADMIN);
    expect(`${a.back.origin}${a.back.pathname}`).toBe(REDIRECT);
    expect(a.back.searchParams.get('state')).toBe('xyz');
    expect(a.back.searchParams.get('iss')).toBe('https://help.example.test');
    expect(a.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('the token endpoint requires the same redirect_uri and client as the authorization request', async () => {
    const ctx = setup();
    const a = await approve(ctx, ADMIN);
    await expectOAuthError(ctx.oauth.exchange(tokenReq(a.c, a.code, a.v, { redirect_uri: 'http://127.0.0.1:53125/callback' })), 'invalid_grant');
    const b = await approve(ctx, ADMIN);
    const other = await register(ctx.oauth, { client_name: 'Other' });
    await expectOAuthError(ctx.oauth.exchange(tokenReq(other, b.code, b.v)), 'invalid_grant');
    const c = await approve(ctx, ADMIN);
    await expectOAuthError(ctx.oauth.exchange(tokenReq(c.c, c.code, c.v, { redirect_uri: undefined })), 'invalid_grant');
  });
});

describe('resource indicators and discovery', () => {
  it('honours the resource parameter and refuses another server', async () => {
    const { oauth } = setup();
    const c = await register(oauth);
    const q = { response_type: 'code', client_id: c.client_id, redirect_uri: REDIRECT, code_challenge: challengeForVerifier(verifier()), code_challenge_method: 'S256' };
    expect((await oauth.authorize({ ...q, resource: 'https://help.example.test/mcp' })).location).toContain('/connect-assistant?request=');
    expect((await oauth.authorize({ ...q, resource: 'https://help.example.test/mcp/' })).location).toContain('/connect-assistant?request=');
    expect((await oauth.authorize({ ...q })).location).toContain('/connect-assistant?request='); // none sent: bound to this server anyway
    for (const resource of ['https://evil.example/mcp', 'https://help.example.test/other', 'https://help.example.test/mcp?x=1', ['https://help.example.test/mcp', 'https://evil.example/mcp']]) {
      const r = await oauth.authorize({ ...q, resource });
      expect(new URL(r.location).searchParams.get('error'), String(resource)).toBe('invalid_target');
    }
  });

  it('derives issuer and resource from the configured public URL, never from a request', () => {
    expect(publicBaseUrl({ FLOWTICKET_URL: 'https://help.example.test/' })).toBe('https://help.example.test');
    expect(publicBaseUrl({ MCP_PUBLIC_URL: 'https://mcp.example.test', FLOWTICKET_URL: 'https://help.example.test' })).toBe('https://mcp.example.test');
    expect(publicBaseUrl({ APP_URL: 'http://localhost:8080', FRONTEND_URL: 'http://other' })).toBe('http://localhost:8080');
    expect(publicBaseUrl({})).toBe('http://localhost:8080');
    expect(publicBaseUrl({ FLOWTICKET_URL: 'javascript:alert(1)' })).toBe('http://localhost:8080');
    const u = oauthUrls(ENV);
    expect(u.resource).toBe('https://help.example.test/mcp');
    expect(u.resourceMetadata).toBe('https://help.example.test/.well-known/oauth-protected-resource/mcp');
  });

  it('publishes RFC 9728 and RFC 8414 documents', () => {
    const as = authorizationServerMetadata(ENV);
    expect(as).toMatchObject({
      issuer: 'https://help.example.test', authorization_endpoint: 'https://help.example.test/oauth/authorize', token_endpoint: 'https://help.example.test/oauth/token',
      registration_endpoint: 'https://help.example.test/oauth/register', code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      grant_types_supported: ['authorization_code', 'refresh_token'], response_types_supported: ['code'],
    });
    expect(protectedResourceMetadata(ENV)).toMatchObject({ resource: 'https://help.example.test/mcp', authorization_servers: ['https://help.example.test'], bearer_methods_supported: ['header'] });
    expect(wwwAuthenticate(ENV)).toBe('Bearer realm="FlowTicket MCP", resource_metadata="https://help.example.test/.well-known/oauth-protected-resource/mcp"');
    expect(wwwAuthenticate(ENV, { error: 'invalid_token', description: 'bad "token"\n' })).toContain('error="invalid_token", error_description="bad  token  "');
  });

  it('compares resources without being fooled by slashes or look-alikes', () => {
    expect(sameResource('https://a.test/mcp', 'https://a.test/mcp/')).toBe(true);
    expect(sameResource('HTTPS://A.test/mcp', 'https://a.test/mcp')).toBe(true);
    expect(sameResource('https://a.test/mcp', 'https://a.test.evil/mcp')).toBe(false);
    expect(sameResource('https://a.test/mcp#x', 'https://a.test/mcp')).toBe(false);
    expect(sameResource('nonsense', 'https://a.test/mcp')).toBe(false);
  });
});

describe('the authorization code', () => {
  it('works once; presenting it again revokes the connection and its tokens', async () => {
    const ctx = setup();
    const a = await approve(ctx, ADMIN);
    const first = await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v));
    expect(await ctx.store.findAccessToken(hashSecret(first.access_token))).not.toBeNull();
    await expectOAuthError(ctx.oauth.exchange(tokenReq(a.c, a.code, a.v)), 'invalid_grant');
    expect(await ctx.store.findAccessToken(hashSecret(first.access_token))).toBeNull(); // everything issued from the code is dead
    await expectOAuthError(ctx.oauth.exchange({ grant_type: 'refresh_token', client_id: a.c.client_id, refresh_token: first.refresh_token }), 'invalid_grant');
    expect((await ctx.oauth.listConnections(ADMIN))).toHaveLength(0);
  });

  it('expires after 60 seconds', async () => {
    const ctx = setup();
    const a = await approve(ctx, ADMIN);
    ctx.clock.t += CODE_TTL_MS + 1000;
    const error = await expectOAuthError(ctx.oauth.exchange(tokenReq(a.c, a.code, a.v)), 'invalid_grant');
    expect(error.description).toMatch(/expired/);
    expect(CODE_TTL_MS).toBe(60_000);
  });

  it('a code exchanged within the 60 seconds works', async () => {
    const ctx = setup();
    const a = await approve(ctx, ADMIN);
    ctx.clock.t += 59_000;
    const r = await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v));
    expect(r.token_type).toBe('Bearer');
  });

  it('is unknown garbage when guessed', async () => {
    const ctx = setup();
    const c = await register(ctx.oauth);
    await expectOAuthError(ctx.oauth.exchange(tokenReq(c, crypto.randomBytes(32).toString('base64url'), verifier())), 'invalid_grant');
    await expectOAuthError(ctx.oauth.exchange(tokenReq(c, '', verifier())), 'invalid_request');
  });

  it('refuses unknown clients and grant types', async () => {
    const { oauth } = setup();
    await expectOAuthError(oauth.exchange({ grant_type: 'authorization_code', client_id: 'ftc_nope', code: 'x', code_verifier: 'y' }), 'invalid_client');
    await expectOAuthError(oauth.exchange({ grant_type: 'password', client_id: 'x' }), 'unsupported_grant_type');
    await expectOAuthError(oauth.exchange({ grant_type: 'client_credentials', client_id: 'x' }), 'unsupported_grant_type');
    await expectOAuthError(oauth.exchange({}), 'unsupported_grant_type');
  });

  it('stores only hashes: no code, token or request id appears in the stored data', async () => {
    const ctx = setup();
    const a = await approve(ctx, ADMIN);
    const t = await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v));
    const dump = JSON.stringify({ requests: [...ctx.store.state.requests], codes: [...ctx.store.state.codes], tokens: [...ctx.store.state.tokens], grants: [...ctx.store.state.grants] });
    for (const secret of [a.code, a.requestId, a.details.csrf, t.access_token, t.refresh_token, a.v]) expect(dump).not.toContain(secret);
    expect(dump).toContain(hashSecret(t.access_token));
    expect(t.access_token).toMatch(/^fto_[A-Za-z0-9_-]{43}$/);
    expect(t.refresh_token).toMatch(/^ftr_[A-Za-z0-9_-]{43}$/);
  });

  it('the token response has everything a client needs', async () => {
    const ctx = setup();
    const a = await approve(ctx, ADMIN);
    const t = await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v, { resource: 'https://help.example.test/mcp' }));
    expect(t).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });
    expect(t.scope.split(' ').sort()).toEqual([...OAUTH_SCOPES].sort());
    const exp = ctx.store.state.tokens.get(hashSecret(t.access_token)).expiresAt.getTime();
    expect(exp - ctx.clock.t).toBe(3600 * 1000);
    const b = await approve(ctx, ADMIN, { client: a.c });
    await expectOAuthError(ctx.oauth.exchange(tokenReq(a.c, b.code, b.v, { resource: 'https://evil.example/mcp' })), 'invalid_target');
  });
});

describe('scopes are narrowed by role', () => {
  it('customers never get write or staff scopes; staff get everything that was asked for', () => {
    expect(narrowScopesForRole(ALL, 'viewer')).toEqual({ granted: ['tickets:read', 'kb:read'], dropped: ['tickets:write', 'workflows:run', 'users:read', 'metrics:read'] });
    expect(narrowScopesForRole(ALL, 'customer').granted).toEqual(['tickets:read', 'kb:read']);
    expect(narrowScopesForRole(ALL, 'agent').granted).toEqual(OAUTH_SCOPES);
    expect(narrowScopesForRole(ALL, 'tenant_admin').dropped).toEqual([]);
    expect(narrowScopesForRole('tickets:write', 'agent').granted).toEqual(['tickets:read', 'tickets:write']);
    expect(narrowScopesForRole('tickets:write nonsense', 'viewer')).toEqual({ granted: [], dropped: ['tickets:write'] });
    expect(narrowScopesForRole('', 'agent').granted).toEqual([]);
    expect(narrowScopesForRole(undefined, 'unknown-role').granted).toEqual([]);
    expect(parseScopes('kb:read  kb:read admin:all')).toEqual(['kb:read']);
  });

  it('a customer who approves "everything" is granted reading only, and the consent page says so', async () => {
    const ctx = setup();
    const a = await approve(ctx, CUSTOMER);
    expect(a.details.scopes.map((s) => s.id)).toEqual(['tickets:read', 'kb:read']);
    expect(a.details.unavailable.map((s) => s.id)).toEqual(['tickets:write', 'workflows:run', 'users:read', 'metrics:read']);
    const t = await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v));
    expect(t.scope).toBe('tickets:read kb:read');
    expect(ctx.store.state.grants.get([...ctx.store.state.grants.keys()][0]).scopes).toEqual(['tickets:read', 'kb:read']);
  });

  it('staff are offered every scope that was requested', async () => {
    const ctx = setup();
    const a = await approve(ctx, AGENT);
    expect(a.details.scopes.map((s) => s.id)).toEqual(OAUTH_SCOPES);
    expect(a.details.user).toMatchObject({ name: 'Alex Agent', role: 'agent' });
    expect(a.details.organization).toBe('Acme');
    expect(a.details.client).toMatchObject({ name: 'Test assistant', redirectHost: '127.0.0.1:53124' });
  });

  it('with no scope asked the grant is read-only; the person can only remove scopes, never add', async () => {
    const ctx = setup();
    const none = await approve(ctx, ADMIN, { scope: '' });
    expect((await ctx.oauth.exchange(tokenReq(none.c, none.code, none.v))).scope).toBe('tickets:read kb:read');
    const narrowed = await approve(ctx, ADMIN, { scope: 'tickets:read kb:read', scopes: ['tickets:read', 'tickets:write', 'metrics:read'] });
    expect((await ctx.oauth.exchange(tokenReq(narrowed.c, narrowed.code, narrowed.v))).scope).toBe('tickets:read'); // write was never requested
    const subset = await approve(ctx, ADMIN, { scopes: ['kb:read'] });
    expect((await ctx.oauth.exchange(tokenReq(subset.c, subset.code, subset.v))).scope).toBe('kb:read');
    const ctx2 = setup();
    const c = await register(ctx2.oauth);
    const r = await ctx2.oauth.authorize({ response_type: 'code', client_id: c.client_id, redirect_uri: REDIRECT, code_challenge: challengeForVerifier(verifier()), code_challenge_method: 'S256', scope: 'tickets:read' });
    const id = new URL(r.location).searchParams.get('request');
    const d = await ctx2.oauth.describeRequest(id, ADMIN);
    await expectOAuthError(ctx2.oauth.decideRequest(id, ADMIN, { csrf: d.csrf, decision: 'approve', scopes: ['metrics:read'] }), 'invalid_scope');
  });

  it('a person who is demoted to customer loses write and staff scopes at the next token exchange', async () => {
    const ctx = setup();
    const a = await approve(ctx, AGENT);
    ctx.store.addMember(T1, { id: AGENT.id, name: 'Alex Agent', email: 'alex@example.test', storedRole: 'viewer' });
    const t = await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v));
    expect(t.scope).toBe('tickets:read kb:read');
  });
});

describe('refresh tokens rotate and reuse is detected', () => {
  const connect = async (ctx, user = ADMIN) => {
    const a = await approve(ctx, user);
    return { ...a, tokens: await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v)) };
  };
  const refresh = (c, token, extra = {}) => ({ grant_type: 'refresh_token', client_id: c.client_id, refresh_token: token, ...extra });

  it('every refresh returns a new pair and the old refresh token stops working', async () => {
    const ctx = setup();
    const a = await connect(ctx);
    const r1 = await ctx.oauth.exchange(refresh(a.c, a.tokens.refresh_token));
    expect(r1.refresh_token).not.toBe(a.tokens.refresh_token);
    expect(r1.access_token).not.toBe(a.tokens.access_token);
    expect(r1.scope).toBe(a.tokens.scope);
    const r2 = await ctx.oauth.exchange(refresh(a.c, r1.refresh_token));
    expect(r2.refresh_token).not.toBe(r1.refresh_token);
    expect(await ctx.store.findAccessToken(hashSecret(r2.access_token))).not.toBeNull();
  });

  it('reusing a rotated refresh token revokes the whole connection, including the newest tokens', async () => {
    const ctx = setup();
    const a = await connect(ctx);
    const r1 = await ctx.oauth.exchange(refresh(a.c, a.tokens.refresh_token));
    const reuse = await expectOAuthError(ctx.oauth.exchange(refresh(a.c, a.tokens.refresh_token)), 'invalid_grant');
    expect(reuse.description).toMatch(/revoked/);
    expect(await ctx.store.findAccessToken(hashSecret(r1.access_token))).toBeNull();
    await expectOAuthError(ctx.oauth.exchange(refresh(a.c, r1.refresh_token)), 'invalid_grant');
    expect(await ctx.oauth.listConnections(ADMIN)).toEqual([]);
  });

  it('refuses another client, malformed tokens, widened scopes; allows narrowing', async () => {
    const ctx = setup();
    const a = await connect(ctx);
    const other = await register(ctx.oauth, { client_name: 'Other' });
    await expectOAuthError(ctx.oauth.exchange(refresh(other, a.tokens.refresh_token)), 'invalid_grant');
    await expectOAuthError(ctx.oauth.exchange(refresh(a.c, 'garbage')), 'invalid_grant');
    await expectOAuthError(ctx.oauth.exchange(refresh(a.c, a.tokens.access_token)), 'invalid_grant'); // an access token is not a refresh token
    const widened = setup();
    const w = await (async () => { const x = await approve(widened, CUSTOMER); return { ...x, tokens: await widened.oauth.exchange(tokenReq(x.c, x.code, x.v)) }; })();
    await expectOAuthError(widened.oauth.exchange(refresh(w.c, w.tokens.refresh_token, { scope: 'tickets:read tickets:write' })), 'invalid_scope');
    // that failed attempt used the token (it rotates before the scopes are checked): sign in again, then narrow
    const again = await connect(ctx);
    const narrowed = await ctx.oauth.exchange(refresh(again.c, again.tokens.refresh_token, { scope: 'kb:read' }));
    expect(narrowed.scope).toBe('kb:read');
  });

  it('the refresh token expires', async () => {
    const ctx = setup();
    const a = await connect(ctx);
    ctx.clock.t += 31 * 24 * 3600 * 1000;
    await expectOAuthError(ctx.oauth.exchange(refresh(a.c, a.tokens.refresh_token)), 'invalid_grant');
  });

  it('a person who left the organization cannot refresh, and the connection is revoked', async () => {
    const ctx = setup();
    const a = await connect(ctx, AGENT);
    ctx.store.state.members.get(`${T1}:${AGENT.id}`).active = false;
    await expectOAuthError(ctx.oauth.exchange(refresh(a.c, a.tokens.refresh_token)), 'invalid_grant');
    expect(await ctx.store.findAccessToken(hashSecret(a.tokens.access_token))).toBeNull();
  });

  it('refresh keeps working while the access token was short lived', async () => {
    const ctx = setup();
    const a = await connect(ctx);
    ctx.clock.t += 2 * 3600 * 1000; // access token (1 hour) has expired
    expect(await ctx.store.findAccessToken(hashSecret(a.tokens.access_token))).toBeNull();
    const r = await ctx.oauth.exchange(refresh(a.c, a.tokens.refresh_token));
    expect(await ctx.store.findAccessToken(hashSecret(r.access_token))).not.toBeNull();
  });
});

describe('consent decisions are protected against forgery and replay', () => {
  const start = async (ctx, user = ADMIN) => {
    const c = await register(ctx.oauth);
    const r = await ctx.oauth.authorize({ response_type: 'code', client_id: c.client_id, redirect_uri: REDIRECT, code_challenge: challengeForVerifier(verifier()), code_challenge_method: 'S256', state: 'st' });
    const id = new URL(r.location).searchParams.get('request');
    return { c, id, details: await ctx.oauth.describeRequest(id, user) };
  };

  it('needs the anti-forgery value from the page', async () => {
    const ctx = setup();
    const { id } = await start(ctx);
    await expectOAuthError(ctx.oauth.decideRequest(id, ADMIN, { decision: 'approve' }), 'invalid_request');
    await expectOAuthError(ctx.oauth.decideRequest(id, ADMIN, { csrf: 'x'.repeat(32), decision: 'approve' }), 'invalid_request');
    expect(ctx.store.state.grants.size).toBe(0);
  });

  it('is bound to the person who opened the request', async () => {
    const ctx = setup();
    const { id, details } = await start(ctx, ADMIN);
    await expectOAuthError(ctx.oauth.describeRequest(id, AGENT), 'wrong_account');
    await expectOAuthError(ctx.oauth.decideRequest(id, AGENT, { csrf: details.csrf, decision: 'approve' }), 'wrong_account');
    await expectOAuthError(ctx.oauth.decideRequest(id, { ...ADMIN, tenantId: T2 }, { csrf: details.csrf, decision: 'approve' }), 'wrong_account');
  });

  it('can be decided once, and a reload makes the previous page stale', async () => {
    const ctx = setup();
    const { id, details } = await start(ctx);
    const fresh = await ctx.oauth.describeRequest(id, ADMIN); // reloading the page issues a new anti-forgery value
    await expectOAuthError(ctx.oauth.decideRequest(id, ADMIN, { csrf: details.csrf, decision: 'approve' }), 'invalid_request');
    await ctx.oauth.decideRequest(id, ADMIN, { csrf: fresh.csrf, decision: 'approve' });
    await expectOAuthError(ctx.oauth.decideRequest(id, ADMIN, { csrf: fresh.csrf, decision: 'approve' }), 'expired_request');
    expect(ctx.store.state.codes.size).toBe(1);
  });

  it('expires after 10 minutes', async () => {
    const ctx = setup();
    const { id } = await start(ctx);
    ctx.clock.t += 11 * 60 * 1000;
    await expectOAuthError(ctx.oauth.describeRequest(id, ADMIN), 'expired_request');
  });

  it('rejects malformed ids and unknown decisions', async () => {
    const ctx = setup();
    await expectOAuthError(ctx.oauth.describeRequest('../etc/passwd', ADMIN), 'invalid_request');
    await expectOAuthError(ctx.oauth.describeRequest(crypto.randomBytes(32).toString('base64url'), ADMIN), 'expired_request');
    const { id, details } = await start(ctx);
    await expectOAuthError(ctx.oauth.decideRequest(id, ADMIN, { csrf: details.csrf, decision: 'maybe' }), 'invalid_request');
  });

  it('deny sends access_denied back with the state and creates nothing', async () => {
    const ctx = setup();
    const { id, details } = await start(ctx);
    const r = await ctx.oauth.decideRequest(id, ADMIN, { csrf: details.csrf, decision: 'deny' });
    const url = new URL(r.redirect);
    expect(url.searchParams.get('error')).toBe('access_denied');
    expect(url.searchParams.get('state')).toBe('st');
    expect(url.searchParams.get('code')).toBeNull();
    expect(ctx.store.state.grants.size).toBe(0);
    expect(ctx.store.state.codes.size).toBe(0);
  });

  it('a deactivated account cannot open or approve a request', async () => {
    const ctx = setup();
    const { id, details } = await start(ctx);
    ctx.store.state.members.get(`${T1}:${ADMIN.id}`).active = false;
    await expectOAuthError(ctx.oauth.describeRequest(id, ADMIN), 'access_denied');
    await expectOAuthError(ctx.oauth.decideRequest(id, ADMIN, { csrf: details.csrf, decision: 'approve' }), 'access_denied');
  });
});

describe('revocation, tenant isolation and blocking apps', () => {
  const connect = async (ctx, user, client) => {
    const a = await approve(ctx, user, { client });
    const tokens = await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v));
    return { ...a, tokens };
  };

  it('people list and revoke their own connections; the tokens die at once', async () => {
    const ctx = setup();
    const a = await connect(ctx, AGENT);
    const mine = await ctx.oauth.listConnections(AGENT);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ client: { name: 'Test assistant', redirectHosts: ['127.0.0.1:53124'] }, user: { name: 'Alex Agent', role: 'agent' } });
    expect(mine[0].scopes).toEqual(OAUTH_SCOPES);
    expect(await ctx.oauth.listConnections(ADMIN)).toEqual([]); // not theirs
    await ctx.oauth.revokeConnection(AGENT, mine[0].id);
    expect(await ctx.store.findAccessToken(hashSecret(a.tokens.access_token))).toBeNull();
    await expectOAuthError(ctx.oauth.exchange({ grant_type: 'refresh_token', client_id: a.c.client_id, refresh_token: a.tokens.refresh_token }), 'invalid_grant');
    expect(ctx.store.state.audit.map((e) => e.action)).toContain('mcp_oauth.revoked');
  });

  it("a member cannot revoke somebody else's connection (and cannot tell it exists); administrators can", async () => {
    const ctx = setup();
    const a = await connect(ctx, AGENT);
    const [{ id }] = await ctx.oauth.listConnections(AGENT);
    await expectOAuthError(ctx.oauth.revokeConnection(CUSTOMER, id), 'not_found');
    await expectOAuthError(ctx.oauth.revokeConnection(CUSTOMER, 'not-a-uuid'), 'not_found');
    expect(await ctx.store.findAccessToken(hashSecret(a.tokens.access_token))).not.toBeNull();
    await expectOAuthError(ctx.oauth.listConnections(AGENT, { all: true }), 'access_denied');
    expect(await ctx.oauth.listConnections(ADMIN, { all: true })).toHaveLength(1);
    await ctx.oauth.revokeConnection(ADMIN, id);
    expect(await ctx.store.findAccessToken(hashSecret(a.tokens.access_token))).toBeNull();
    await expectOAuthError(ctx.oauth.revokeConnection(ADMIN, id), 'not_found'); // already gone
  });

  it('another organization sees and touches nothing of ours', async () => {
    const ctx = setup();
    const a = await connect(ctx, AGENT);
    const [{ id }] = await ctx.oauth.listConnections(AGENT);
    expect(await ctx.oauth.listConnections(OTHER_ADMIN, { all: true })).toEqual([]);
    expect(await ctx.oauth.listClients(OTHER_ADMIN)).toEqual([]);
    await expectOAuthError(ctx.oauth.revokeConnection(OTHER_ADMIN, id), 'not_found');
    const blocked = await ctx.oauth.blockClient(OTHER_ADMIN, a.c.client_id); // blocking in T2 must not touch T1's connection
    expect(blocked.revokedConnections).toBe(0);
    expect(await ctx.store.findAccessToken(hashSecret(a.tokens.access_token))).not.toBeNull();
    expect(await ctx.oauth.listConnections(AGENT)).toHaveLength(1);
  });

  it('a member of another organization cannot approve into ours: the tenant comes from the signed-in session', async () => {
    const ctx = setup();
    const a = await approve(ctx, OTHER_ADMIN);
    await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v));
    expect(await ctx.oauth.listConnections(ADMIN, { all: true })).toEqual([]);
    expect((await ctx.oauth.listConnections(OTHER_ADMIN, { all: true }))[0].user.name).toBe('Ola Other');
    const grant = [...ctx.store.state.grants.values()][0];
    expect(grant.tenantId).toBe(T2);
  });

  it('administrators see apps with connections and revoke an app: all its connections end and nobody can approve it again', async () => {
    const ctx = setup();
    const a = await connect(ctx, AGENT);
    const b = await connect(ctx, CUSTOMER, a.c);
    const clients = await ctx.oauth.listClients(ADMIN);
    expect(clients).toEqual([expect.objectContaining({ id: a.c.client_id, name: 'Test assistant', activeConnections: 2, blocked: false })]);
    await expectOAuthError(ctx.oauth.listClients(AGENT), 'access_denied');
    await expectOAuthError(ctx.oauth.blockClient(AGENT, a.c.client_id), 'access_denied');
    const r = await ctx.oauth.blockClient(ADMIN, a.c.client_id);
    expect(r).toEqual({ blocked: true, revokedConnections: 2 });
    for (const x of [a, b]) expect(await ctx.store.findAccessToken(hashSecret(x.tokens.access_token))).toBeNull();
    // a new approval is refused at the decision, and the consent page already says it is blocked
    const q = await ctx.oauth.authorize({ response_type: 'code', client_id: a.c.client_id, redirect_uri: REDIRECT, code_challenge: challengeForVerifier(verifier()), code_challenge_method: 'S256' });
    const id = new URL(q.location).searchParams.get('request');
    const d = await ctx.oauth.describeRequest(id, ADMIN);
    expect(d.blocked).toBe(true);
    await expectOAuthError(ctx.oauth.decideRequest(id, ADMIN, { csrf: d.csrf, decision: 'approve' }), 'access_denied');
    expect((await ctx.oauth.listClients(ADMIN))[0]).toMatchObject({ blocked: true, activeConnections: 0 });
    await ctx.oauth.unblockClient(ADMIN, a.c.client_id);
    expect((await ctx.oauth.listClients(ADMIN))[0].blocked).toBe(false);
    await expectOAuthError(ctx.oauth.blockClient(ADMIN, 'ftc_unknown'), 'not_found');
  });

  it('the client can revoke with RFC 7009; other clients and unknown tokens do nothing', async () => {
    const ctx = setup();
    const a = await connect(ctx, ADMIN);
    const other = await register(ctx.oauth, { client_name: 'Other' });
    await ctx.oauth.revokeToken({ client_id: other.client_id, token: a.tokens.refresh_token });
    await ctx.oauth.revokeToken({ client_id: a.c.client_id, token: 'garbage' });
    expect(await ctx.store.findAccessToken(hashSecret(a.tokens.access_token))).not.toBeNull();
    await ctx.oauth.revokeToken({ client_id: a.c.client_id, token: a.tokens.access_token });
    expect(await ctx.store.findAccessToken(hashSecret(a.tokens.access_token))).toBeNull();
  });

  it('the settings page gets the exact server URL to paste', () => {
    const { oauth } = setup();
    expect(oauth.info()).toMatchObject({ serverUrl: 'https://help.example.test/mcp', https: true, local: false, accessTokenSeconds: 3600 });
  });
});

describe('gateway: an access token becomes the signed token mcp-service understands', () => {
  const run = async (ctx, authorization, { env = ENV } = {}) => {
    const lookups = {
      findAccessToken: (h) => ctx.store.findAccessToken(h),
      resolveActor: (g) => ctx.store.resolveActor(g.tenant_id, g.user_id),
      touchGrant: vi.fn(async () => {}),
    };
    const mw = createOAuthTokenMiddleware({ jwt, secret: SECRET, lookups, env, log: { error() {} } });
    const res = { code: 200, body: null, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    const req = { method: 'POST', headers: { authorization, 'x-tenant-id': T2 } };
    const next = vi.fn();
    await mw(req, res, next);
    return { req, res, next, lookups };
  };
  const connect = async (ctx, user = AGENT) => {
    const a = await approve(ctx, user);
    return ctx.oauth.exchange(tokenReq(a.c, a.code, a.v));
  };

  it('signs a 2 minute token for the approving person, in the grant\'s tenant, with the grant\'s scopes', async () => {
    const ctx = setup();
    const t = await connect(ctx);
    const { req, next, lookups } = await run(ctx, `Bearer ${t.access_token}`);
    expect(next).toHaveBeenCalled();
    const claims = jwt.verify(req.headers.authorization.slice(7), SECRET, { algorithms: ['HS256'] });
    expect(claims).toMatchObject({ userId: AGENT.id, tenantId: T1, role: 'agent', authType: 'oauth', aud: 'https://help.example.test/mcp', oauthClientName: 'Test assistant' });
    expect(claims.scopes).toEqual(OAUTH_SCOPES);
    expect(claims.exp - claims.iat).toBe(120);
    expect(claims.jti).toMatch(/^oa:/);
    expect(req.headers['x-tenant-id']).toBe(T1); // the caller's header cannot choose another tenant
    expect(lookups.touchGrant).toHaveBeenCalled();
    expect(JSON.stringify(claims)).not.toContain(t.access_token);
  });

  it('the token reaches mcp-service as the same kind of principal an API key becomes: tools unchanged', async () => {
    const ctx = setup();
    const t = await connect(ctx);
    const { req } = await run(ctx, `Bearer ${t.access_token}`);
    const claims = jwt.decode(req.headers.authorization.slice(7));
    const p = principalFromClaims(claims, 'tok');
    expect(p).toMatchObject({ authType: 'oauth', role: 'agent', keyName: 'Test assistant' });
    expect(toolsFor(p).map((x) => x.name).sort()).toEqual(toolsFor(principalFromClaims({ ...claims, authType: 'api_key' }, 't')).map((x) => x.name).sort());
    expect(principalFromClaims({ ...claims, scopes: undefined }, 't').scopes).toEqual([]);
  });

  it('staff are capped at agent and customers stay customers; the role is read on every request', async () => {
    const ctx = setup();
    const admin = await connect(ctx, ADMIN);
    expect(jwt.decode((await run(ctx, `Bearer ${admin.access_token}`)).req.headers.authorization.slice(7)).role).toBe('agent');
    const customer = await connect(ctx, CUSTOMER);
    const c1 = jwt.decode((await run(ctx, `Bearer ${customer.access_token}`)).req.headers.authorization.slice(7));
    expect(c1).toMatchObject({ role: 'viewer', scopes: ['tickets:read', 'kb:read'] });
    // promoted later: the grant still only holds what was approved
    ctx.store.addMember(T1, { id: CUSTOMER.id, name: 'Olivia Customer', email: 'o@example.test', storedRole: 'agent' });
    const c2 = jwt.decode((await run(ctx, `Bearer ${customer.access_token}`)).req.headers.authorization.slice(7));
    expect(c2).toMatchObject({ role: 'agent', scopes: ['tickets:read', 'kb:read'] });
    // demoted: an agent's write scope is gone at once
    const agent = await connect(ctx, AGENT);
    ctx.store.addMember(T1, { id: AGENT.id, name: 'Alex Agent', email: 'a@example.test', storedRole: 'viewer' });
    expect(jwt.decode((await run(ctx, `Bearer ${agent.access_token}`)).req.headers.authorization.slice(7))).toMatchObject({ role: 'viewer', scopes: ['tickets:read', 'kb:read'] });
  });

  it('a deactivated or removed person fails at once', async () => {
    const ctx = setup();
    const t = await connect(ctx);
    ctx.store.state.members.get(`${T1}:${AGENT.id}`).active = false;
    const { res, next } = await run(ctx, `Bearer ${t.access_token}`);
    expect(res.code).toBe(401);
    expect(res.headers['WWW-Authenticate']).toContain('error="invalid_token"');
    expect(next).not.toHaveBeenCalled();
  });

  it('a revoked grant stops working on the next request, with a challenge that points at the metadata', async () => {
    const ctx = setup();
    const t = await connect(ctx);
    expect((await run(ctx, `Bearer ${t.access_token}`)).next).toHaveBeenCalled();
    const [{ id }] = await ctx.oauth.listConnections(AGENT);
    await ctx.oauth.revokeConnection(AGENT, id);
    const { res, next } = await run(ctx, `Bearer ${t.access_token}`);
    expect(res.code).toBe(401);
    expect(res.headers['WWW-Authenticate']).toBe('Bearer realm="FlowTicket MCP", error="invalid_token", error_description="The access token is unknown, expired or revoked.", resource_metadata="https://help.example.test/.well-known/oauth-protected-resource/mcp"');
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(next).not.toHaveBeenCalled();
  });

  it('expired, unknown and malformed tokens are refused', async () => {
    const ctx = setup();
    const t = await connect(ctx);
    for (const bad of [`Bearer fto_${'a'.repeat(43)}`, 'Bearer fto_short', `Bearer fto_${'a'.repeat(43)}x`]) expect((await run(ctx, bad)).res.code).toBe(401);
    ctx.clock.t += 3601 * 1000;
    expect((await run(ctx, `Bearer ${t.access_token}`)).res.code).toBe(401);
  });

  it('is audience bound: a token issued for another MCP resource is refused', async () => {
    const ctx = setup();
    const t = await connect(ctx);
    const { res, next } = await run(ctx, `Bearer ${t.access_token}`, { env: { FLOWTICKET_URL: 'https://another-install.example.test' } });
    expect(res.code).toBe(401);
    expect(res.body.error_description).toMatch(/different resource/);
    expect(next).not.toHaveBeenCalled();
  });

  it('ignores requests without an OAuth token (API keys and user tokens take their own path)', async () => {
    const ctx = setup();
    for (const authorization of [undefined, 'Bearer ft_' + 'a'.repeat(64), 'Bearer eyJhbGciOi.x.y']) {
      const { next, res } = await run(ctx, authorization);
      expect(next).toHaveBeenCalled();
      expect(res.code).toBe(200);
    }
  });

  it('a token refreshed after rotation is the one that works', async () => {
    const ctx = setup();
    const a = await approve(ctx, AGENT);
    const t = await ctx.oauth.exchange(tokenReq(a.c, a.code, a.v));
    const r = await ctx.oauth.exchange({ grant_type: 'refresh_token', client_id: a.c.client_id, refresh_token: t.refresh_token });
    expect((await run(ctx, `Bearer ${r.access_token}`)).next).toHaveBeenCalled();
  });
});

describe('HTTP layer', () => {
  function app({ limiters, ctx = setup() } = {}) {
    const handlers = createOAuthHandlers({ oauth: ctx.oauth, env: ENV, limiters: limiters || createOAuthLimiters(ENV), log: { error() {} } });
    const a = express();
    const form = [express.urlencoded({ extended: false, limit: '16kb' }), express.json({ limit: '16kb' })];
    a.get('/.well-known/oauth-protected-resource/mcp', handlers.protectedResource);
    a.get('/.well-known/oauth-authorization-server', handlers.authorizationServer);
    a.post('/oauth/register', form, handlers.register);
    a.get('/oauth/authorize', handlers.authorize);
    a.post('/oauth/token', form, handlers.token);
    a.post('/oauth/revoke', form, handlers.revoke);
    a.use('/api/mcp-oauth', handlers.authenticate);
    a.get('/api/mcp-oauth/connections', handlers.connections);
    return { app: a, ctx };
  }
  const userToken = (user, extra = {}) => jwt.sign({ userId: user.id, id: user.id, tenantId: user.tenantId, role: user.role, ...extra }, SECRET, { algorithm: 'HS256', expiresIn: '5m' });

  beforeEach(() => { process.env.JWT_SECRET = SECRET; process.env.NODE_ENV = 'test'; });

  it('registers a client (201, no store), runs the code flow with form bodies and answers with no-store', async () => {
    const { app: a, ctx } = app();
    const reg = await request(a).post('/oauth/register').send({ client_name: 'Web', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
    expect(reg.status).toBe(201);
    expect(reg.headers['cache-control']).toBe('no-store');
    const clientId = reg.body.client_id;
    const v = verifier();
    const authz = await request(a).get('/oauth/authorize').query({ response_type: 'code', client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: challengeForVerifier(v), code_challenge_method: 'S256', state: 'abc', resource: 'https://help.example.test/mcp' });
    expect(authz.status).toBe(302);
    expect(authz.headers.location).toMatch(/^https:\/\/help\.example\.test\/connect-assistant\?request=[A-Za-z0-9_-]{43}$/);
    expect(authz.headers['cache-control']).toBe('no-store');
    const id = new URL(authz.headers.location).searchParams.get('request');
    const details = await ctx.oauth.describeRequest(id, ADMIN);
    const back = new URL((await ctx.oauth.decideRequest(id, ADMIN, { csrf: details.csrf, decision: 'approve' })).redirect);
    const tok = await request(a).post('/oauth/token').type('form').send({ grant_type: 'authorization_code', client_id: clientId, code: back.searchParams.get('code'), code_verifier: v, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' });
    expect(tok.status).toBe(200);
    expect(tok.headers['cache-control']).toBe('no-store');
    expect(tok.headers.pragma).toBe('no-cache');
    expect(tok.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });
    const again = await request(a).post('/oauth/token').type('form').send({ grant_type: 'authorization_code', client_id: clientId, code: back.searchParams.get('code'), code_verifier: v, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('invalid_grant');
    expect(again.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(again.body)).not.toContain(tok.body.access_token);
  });

  it('answers errors in OAuth format and unknown clients with 401', async () => {
    const { app: a } = app();
    const bad = await request(a).post('/oauth/register').send({ redirect_uris: ['http://evil.example/cb'] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_redirect_uri');
    const unknown = await request(a).post('/oauth/token').type('form').send({ grant_type: 'authorization_code', client_id: 'ftc_nope', code: 'x', code_verifier: 'y' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error).toBe('invalid_client');
    const nonsense = await request(a).post('/oauth/token').set('Content-Type', 'application/json').send('{broken');
    expect(nonsense.status).toBeGreaterThanOrEqual(400);
    expect((await request(a).post('/oauth/revoke').type('form').send({ client_id: 'x', token: 'y' })).status).toBe(200);
  });

  it('the authorize page for an unknown app is a plain page, never a redirect', async () => {
    const { app: a } = app();
    const r = await request(a).get('/oauth/authorize').query({ client_id: 'ftc_nope', redirect_uri: 'https://evil.example/cb', response_type: 'code' });
    expect(r.status).toBe(400);
    expect(r.headers.location).toBeUndefined();
    expect(r.text).toContain('not registered');
    const xss = await request(a).get('/oauth/authorize').query({ client_id: '<script>alert(1)</script>' });
    expect(xss.text).not.toContain('<script>alert');
  });

  it('serves the discovery documents', async () => {
    const { app: a } = app();
    expect((await request(a).get('/.well-known/oauth-protected-resource/mcp')).body.resource).toBe('https://help.example.test/mcp');
    expect((await request(a).get('/.well-known/oauth-authorization-server')).body.code_challenge_methods_supported).toEqual(['S256']);
  });

  it('rate limits per address and per client', async () => {
    const limiters = { ...createOAuthLimiters(ENV), registerIp: createRateLimiter({ windowMs: 60_000, max: 2 }), tokenClient: createRateLimiter({ windowMs: 60_000, max: 2 }) };
    const { app: a } = app({ limiters });
    const body = { redirect_uris: [REDIRECT] };
    expect((await request(a).post('/oauth/register').send(body)).status).toBe(201);
    expect((await request(a).post('/oauth/register').send(body)).status).toBe(201);
    const limited = await request(a).post('/oauth/register').send(body);
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    const t = { grant_type: 'authorization_code', client_id: 'ftc_same', code: 'x', code_verifier: 'y' };
    await request(a).post('/oauth/token').type('form').send(t);
    await request(a).post('/oauth/token').type('form').send(t);
    expect((await request(a).post('/oauth/token').type('form').send(t)).status).toBe(429);
    expect((await request(a).post('/oauth/token').type('form').send({ ...t, client_id: 'ftc_other' })).status).toBe(401); // another client is unaffected
  });

  it('the limiter counts per key and resets after the window', () => {
    let t = 0;
    const l = createRateLimiter({ windowMs: 1000, max: 2, now: () => t });
    expect([l.hit('a').allowed, l.hit('a').allowed, l.hit('a').allowed, l.hit('b').allowed]).toEqual([true, true, false, true]);
    t = 1001;
    expect(l.hit('a').allowed).toBe(true);
    l.stop();
  });

  it('management routes need a person: no token, expired token, API key and OAuth connection tokens are refused', async () => {
    const { app: a } = app();
    expect((await request(a).get('/api/mcp-oauth/connections')).status).toBe(401);
    expect((await request(a).get('/api/mcp-oauth/connections').set('Authorization', 'Bearer garbage')).status).toBe(401);
    const expired = jwt.sign({ userId: ADMIN.id, tenantId: T1, role: 'tenant_admin' }, SECRET, { algorithm: 'HS256', expiresIn: '-1m' });
    expect((await request(a).get('/api/mcp-oauth/connections').set('Authorization', `Bearer ${expired}`)).status).toBe(401);
    for (const authType of ['api_key', 'oauth']) {
      expect((await request(a).get('/api/mcp-oauth/connections').set('Authorization', `Bearer ${userToken(ADMIN, { authType })}`)).status).toBe(403);
    }
    const ok = await request(a).get('/api/mcp-oauth/connections').set('Authorization', `Bearer ${userToken(ADMIN)}`);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ success: true, data: [] });
    expect(ok.headers['cache-control']).toBe('no-store');
  });

  it('constant time compare', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual(undefined, '')).toBe(true);
  });
});
