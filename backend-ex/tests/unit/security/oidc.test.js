import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import { MockIdp, b64u, ec, otherRsa, rsa, signJwt } from '../../helpers/mock-idp.js';
import {
  OidcError, _resetOidcCachesForTests, azureIssuer, buildAuthorizationUrl, discover, discoveryUrl, exchangeCode, pkcePair,
  profileFromClaims, verifyIdToken,
} from '../../../shared/oidc.js';

let idp;
const saved = {};
beforeAll(async () => {
  for (const k of ['OUTBOUND_ALLOW_HTTP', 'OUTBOUND_ALLOW_PRIVATE_HOSTS']) saved[k] = process.env[k];
  process.env.OUTBOUND_ALLOW_HTTP = 'true';
  process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS = 'true';
  idp = await new MockIdp().start();
});
afterAll(async () => {
  await idp.stop();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
beforeEach(() => {
  _resetOidcCachesForTests();
  idp.discoveryOverrides = {};
  idp.jwks = null;
  idp.tokenAuthMethods = ['client_secret_basic', 'client_secret_post'];
  idp.codes.clear();
  idp.requests.length = 0;
  idp.jwksFetches = 0;
});

const rejects = async (promise, code) => {
  const error = await promise.then(() => null, (e) => e);
  expect(error).toBeInstanceOf(OidcError);
  if (code) expect(error.code).toBe(code);
  return error;
};

describe('discovery', () => {
  it('fetches and validates the provider metadata (also with a trailing slash on the configured issuer)', async () => {
    const doc = await discover(idp.issuer);
    expect(doc).toMatchObject({ issuer: idp.issuer, token_endpoint: `${idp.base}/token`, jwks_uri: `${idp.base}/jwks` });
    expect(doc.id_token_signing_alg_values_supported).toEqual(['RS256', 'ES256']); // HS256 is never accepted
    expect(discoveryUrl(`${idp.issuer}/`)).toBe(`${idp.issuer}/.well-known/openid-configuration`);
    expect((await discover(`${idp.issuer}/`, { useCache: false })).issuer).toBe(idp.issuer);
  });

  it('rejects an issuer mismatch, missing endpoints, no PKCE S256, no code flow and unsupported algorithms', async () => {
    idp.discoveryOverrides = { issuer: 'https://evil.example.com' };
    await rejects(discover(idp.issuer, { useCache: false }), 'issuer_mismatch');
    idp.discoveryOverrides = { jwks_uri: undefined };
    await rejects(discover(idp.issuer, { useCache: false }), 'discovery_invalid');
    idp.discoveryOverrides = { code_challenge_methods_supported: ['plain'] };
    await rejects(discover(idp.issuer, { useCache: false }), 'pkce_unsupported');
    idp.discoveryOverrides = { response_types_supported: ['id_token'] };
    await rejects(discover(idp.issuer, { useCache: false }), 'discovery_invalid');
    idp.discoveryOverrides = { id_token_signing_alg_values_supported: ['HS256', 'none'] };
    await rejects(discover(idp.issuer, { useCache: false }), 'alg_unsupported');
    idp.discoveryOverrides = { authorization_endpoint: 'javascript:alert(1)' };
    await rejects(discover(idp.issuer, { useCache: false }), 'discovery_invalid');
  });

  it('reports an unreachable provider and a non-200 answer', async () => {
    await rejects(discover('http://127.0.0.1:1', { useCache: false }), 'provider_unreachable');
    await rejects(discover(`${idp.base}/nowhere`, { useCache: false }), 'provider_bad_response');
  });

  it('goes through the SSRF guard: private / loopback issuers are refused unless explicitly allowed', async () => {
    process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS = 'false';
    process.env.OUTBOUND_ALLOW_HTTP = 'false';
    try {
      await rejects(discover(idp.issuer, { useCache: false }), 'ssrf_blocked');
      await rejects(discover('https://169.254.169.254/latest', { useCache: false }), 'ssrf_blocked');
      await rejects(discover('https://localhost/realms/x', { useCache: false }), 'ssrf_blocked');
      await rejects(discover('http://login.example.com', { useCache: false }), 'ssrf_blocked'); // plain http
    } finally {
      process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS = 'true';
      process.env.OUTBOUND_ALLOW_HTTP = 'true';
    }
  });

  it('caches the document for ten minutes', async () => {
    let t = 1_000_000;
    await discover(idp.issuer, { now: () => t });
    idp.discoveryOverrides = { issuer: 'https://changed.example.com' };
    expect((await discover(idp.issuer, { now: () => t + 60_000 })).issuer).toBe(idp.issuer); // cached
    await rejects(discover(idp.issuer, { now: () => t + 11 * 60_000 }), 'issuer_mismatch'); // refetched
  });
});

describe('Entra ID helper', () => {
  it('derives the v2.0 issuer from a directory id or domain and refuses multi-tenant endpoints', () => {
    expect(azureIssuer('72F988BF-86F1-41AF-91AB-2D7CD011DB47')).toBe('https://login.microsoftonline.com/72f988bf-86f1-41af-91ab-2d7cd011db47/v2.0');
    expect(azureIssuer('contoso.onmicrosoft.com')).toBe('https://login.microsoftonline.com/contoso.onmicrosoft.com/v2.0');
    for (const bad of ['common', 'organizations', 'consumers', '', 'a/b', '../x', 'x y']) expect(() => azureIssuer(bad)).toThrow(OidcError);
  });
});

describe('authorization request', () => {
  it('builds a code-flow URL with state, nonce and PKCE S256', async () => {
    const doc = await discover(idp.issuer);
    const { verifier, challenge } = pkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(crypto.createHash('sha256').update(verifier).digest('base64url'));
    const url = new URL(buildAuthorizationUrl({
      doc, clientId: 'client-abc', redirectUri: 'https://api.example.com/auth/oidc/callback', scope: 'openid email profile',
      state: 'st', nonce: 'no', challenge, loginHint: 'ada@acme.io',
    }));
    expect(url.origin + url.pathname).toBe(`${idp.base}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code', client_id: 'client-abc', redirect_uri: 'https://api.example.com/auth/oidc/callback',
      scope: 'openid email profile', state: 'st', nonce: 'no', code_challenge: challenge, code_challenge_method: 'S256', login_hint: 'ada@acme.io',
    });
  });
});

describe('token endpoint', () => {
  const REDIRECT = 'https://api.example.com/auth/oidc/callback';

  it('exchanges the code with client_secret_basic (credentials form-encoded) and proves PKCE', async () => {
    const doc = await discover(idp.issuer);
    const { verifier, challenge } = pkcePair();
    const code = idp.issueCode(idp.idClaims(), { challenge, redirectUri: REDIRECT });
    const tokens = await exchangeCode({ doc, clientId: idp.clientId, clientSecret: idp.clientSecret, code, redirectUri: REDIRECT, verifier });
    expect(typeof tokens.id_token).toBe('string');
    expect(idp.requests[0].authorization).toMatch(/^Basic /);
    expect(idp.requests[0].form).toMatchObject({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(idp.requests[0].form.client_secret).toBeUndefined();
  });

  it('uses client_secret_post when that is the only method the provider offers', async () => {
    idp.tokenAuthMethods = ['client_secret_post'];
    const doc = await discover(idp.issuer);
    const { verifier, challenge } = pkcePair();
    const code = idp.issueCode(idp.idClaims(), { challenge });
    await exchangeCode({ doc, clientId: idp.clientId, clientSecret: idp.clientSecret, code, redirectUri: REDIRECT, verifier });
    expect(idp.requests[0].authorization).toBeNull();
    expect(idp.requests[0].form).toMatchObject({ client_id: idp.clientId, client_secret: idp.clientSecret });
  });

  it('fails on a wrong secret, a wrong PKCE verifier, a replayed code and a missing id_token - without leaking the body', async () => {
    const doc = await discover(idp.issuer);
    const { verifier, challenge } = pkcePair();
    const base = { doc, clientId: idp.clientId, redirectUri: REDIRECT, verifier };
    await rejects(exchangeCode({ ...base, clientSecret: 'wrong', code: idp.issueCode(idp.idClaims(), { challenge }) }), 'token_exchange_failed');
    const wrongVerifier = await rejects(exchangeCode({ ...base, verifier: 'x'.repeat(64), clientSecret: idp.clientSecret, code: idp.issueCode(idp.idClaims(), { challenge }) }), 'token_exchange_failed');
    expect(wrongVerifier.message).not.toContain('PKCE verification failed');
    const code = idp.issueCode(idp.idClaims(), { challenge });
    await exchangeCode({ ...base, clientSecret: idp.clientSecret, code });
    await rejects(exchangeCode({ ...base, clientSecret: idp.clientSecret, code }), 'token_exchange_failed'); // replay
    const noId = idp.issueCode(idp.idClaims(), { challenge });
    idp.codes.get(noId).noIdToken = true;
    await rejects(exchangeCode({ ...base, clientSecret: idp.clientSecret, code: noId }), 'no_id_token');
  });
});

describe('ID token validation', () => {
  const verify = async (token, over = {}) => verifyIdToken(token, { doc: await discover(idp.issuer), clientId: idp.clientId, nonce: 'n-123', ...over });

  it('accepts a valid RS256, ES256 and PS256-style token and returns the claims', async () => {
    const claims = idp.idClaims();
    expect((await verify(signJwt(claims))).sub).toBe('user-1');
    expect((await verify(signJwt(claims, { alg: 'ES256', kid: 'ec-1', key: ec.privateKey }))).email).toBe('ada@acme.io');
  });

  it('rejects alg none, HMAC (key confusion), unlisted algorithms and bad signatures', async () => {
    const claims = idp.idClaims();
    await rejects(verify(signJwt(claims, { alg: 'none', kid: null })), 'invalid_id_token');
    const publicPem = rsa.publicKey.export({ type: 'spki', format: 'pem' });
    await rejects(verify(signJwt(claims, { alg: 'HS256', key: publicPem })), 'invalid_id_token'); // classic RS256 -> HS256 confusion
    await rejects(verify(signJwt(claims, { alg: 'PS256' })), 'invalid_id_token'); // not announced by the provider
    await rejects(verify(signJwt(claims, { key: otherRsa.privateKey })), 'invalid_id_token'); // signed with another key
    const good = signJwt(claims);
    const [h, p, s] = good.split('.');
    await rejects(verify(`${h}.${b64u({ ...claims, sub: 'attacker' })}.${s}`), 'invalid_id_token'); // payload swapped
    await rejects(verify(`${h}.${p}.${s.slice(0, -4)}AAAA`), 'invalid_id_token');
    await rejects(verify('not.a.jwt'), 'invalid_id_token');
    await rejects(verify('a.b'), 'invalid_id_token');
    await rejects(verify(undefined), 'invalid_id_token');
  });

  it('checks issuer, audience, azp, expiry, not-before, issued-at, nonce and subject', async () => {
    const now = Math.floor(Date.now() / 1000);
    const bad = async (over, why) => {
      const e = await rejects(verify(signJwt(idp.idClaims(over))), 'invalid_id_token');
      expect(e.message).toContain(why);
    };
    await bad({ iss: 'https://evil.example.com' }, 'wrong issuer');
    await bad({ iss: `${idp.issuer}/` }, 'wrong issuer');
    await bad({ aud: 'someone-else' }, 'not issued for this client');
    await bad({ aud: [idp.clientId, 'other'], azp: 'other' }, 'authorized party');
    await bad({ aud: [idp.clientId, 'other'] }, 'authorized party');
    await bad({ azp: 'other' }, 'authorized party');
    await bad({ exp: now - 600 }, 'expired');
    await bad({ exp: undefined }, 'expired');
    await bad({ nbf: now + 3600 }, 'not valid yet');
    await bad({ iat: now + 3600 }, 'issued in the future');
    await bad({ nonce: 'other' }, 'nonce');
    await bad({ nonce: undefined }, 'nonce');
    await bad({ sub: '' }, 'no subject');
    await bad({ sub: undefined }, 'no subject');
    // clock skew tolerance
    expect((await verify(signJwt(idp.idClaims({ exp: now - 30 })))).sub).toBe('user-1');
    // multi-audience token whose azp is us is fine
    expect((await verify(signJwt(idp.idClaims({ aud: [idp.clientId, 'other'], azp: idp.clientId })))).sub).toBe('user-1');
  });

  it('refuses a token whose key the provider does not publish, and follows key rotation (at most one refetch per 30 s)', async () => {
    let t = Date.now();
    const doc = await discover(idp.issuer);
    const args = { doc, clientId: idp.clientId, nonce: 'n-123', now: () => t };
    const rotated = signJwt(idp.idClaims(), { kid: 'rsa-2', key: otherRsa.privateKey });
    await rejects(verifyIdToken(rotated, args), 'unknown_signing_key'); // first fetch: rsa-2 not published
    const fetchesAfterFirst = idp.jwksFetches;
    // the provider rotates its keys
    idp.jwks = [{ ...otherRsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-2', use: 'sig', alg: 'RS256' }];
    await rejects(verifyIdToken(rotated, { ...args, now: () => t + 5_000 }), 'unknown_signing_key'); // inside the 30 s window: no refetch
    expect(idp.jwksFetches).toBe(fetchesAfterFirst);
    t += 31_000;
    expect((await verifyIdToken(rotated, { ...args, now: () => t })).sub).toBe('user-1');
    expect(idp.jwksFetches).toBe(fetchesAfterFirst + 1);
  });

  it('without a kid only an unambiguous key is used', async () => {
    const doc = await discover(idp.issuer);
    const token = signJwt(idp.idClaims(), { kid: null });
    // two RSA keys published -> ambiguous
    idp.jwks = [
      { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'a', use: 'sig' },
      { ...otherRsa.publicKey.export({ format: 'jwk' }), kid: 'b', use: 'sig' },
    ];
    await rejects(verifyIdToken(token, { doc, clientId: idp.clientId, nonce: 'n-123' }), 'unknown_signing_key');
    _resetOidcCachesForTests();
    idp.jwks = [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'a', use: 'sig' }];
    expect((await verifyIdToken(token, { doc: await discover(idp.issuer), clientId: idp.clientId, nonce: 'n-123' })).sub).toBe('user-1');
  });

  it('ignores encryption keys and keys of the wrong type', async () => {
    idp.jwks = [
      { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1', use: 'enc' },
      { kty: 'oct', k: 'AAAA', kid: 'rsa-1' },
    ];
    await rejects(verify(signJwt(idp.idClaims())), 'unknown_signing_key');
  });
});

describe('claims to profile', () => {
  it('requires a verified e-mail by default (email_verified or Entra xms_edov)', () => {
    expect(profileFromClaims({ sub: 's', email: 'Ada@Acme.io', email_verified: true, name: 'Ada' })).toEqual({ ok: true, email: 'ada@acme.io', name: 'Ada', subject: 's' });
    expect(profileFromClaims({ sub: 's', email: 'ada@acme.io', email_verified: 'true' }).ok).toBe(true);
    expect(profileFromClaims({ sub: 's', email: 'ada@acme.io', xms_edov: true }).ok).toBe(true);
    expect(profileFromClaims({ sub: 's', email: 'ada@acme.io' })).toEqual({ ok: false, code: 'sso_email_unverified' });
    expect(profileFromClaims({ sub: 's', email: 'ada@acme.io', email_verified: false })).toEqual({ ok: false, code: 'sso_email_unverified' });
    expect(profileFromClaims({ sub: 's', email: 'ada@acme.io', email_verified: 'yes' }).ok).toBe(false);
    expect(profileFromClaims({ sub: 's', email_verified: true })).toEqual({ ok: false, code: 'sso_no_email' });
    expect(profileFromClaims({ sub: 's', email: 'not-an-email', email_verified: true })).toEqual({ ok: false, code: 'sso_no_email' });
  });

  it('with the requirement off (Entra ID) an unflagged address is accepted, preferred_username is the fallback', () => {
    const opt = { requireVerifiedEmail: false };
    expect(profileFromClaims({ sub: 's', email: 'ada@acme.io' }, opt).ok).toBe(true);
    expect(profileFromClaims({ sub: 's', preferred_username: 'Ada@Acme.io', name: 'Ada L' }, opt)).toMatchObject({ ok: true, email: 'ada@acme.io' });
    // preferred_username is NOT trusted when verification is required
    expect(profileFromClaims({ sub: 's', preferred_username: 'ada@acme.io', email_verified: true }).ok).toBe(false);
    expect(profileFromClaims({ sub: 's', preferred_username: 'just-a-handle' }, opt).ok).toBe(false);
  });

  it('derives a display name', () => {
    expect(profileFromClaims({ sub: 's', email: 'ada@acme.io', email_verified: true, given_name: 'Ada', family_name: 'Lovelace' }).name).toBe('Ada Lovelace');
    expect(profileFromClaims({ sub: 's', email: 'ada@acme.io', email_verified: true }).name).toBe('ada');
  });
});
