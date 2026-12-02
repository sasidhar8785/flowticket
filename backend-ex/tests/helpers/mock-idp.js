import http from 'node:http';
import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Mock identity provider on a local port: discovery, JWKS and token endpoint.
// ---------------------------------------------------------------------------
export const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
export const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
export const otherRsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

export const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

/** Signs a JWT by hand so tests can build malformed / hostile tokens too. */
export function signJwt(claims, { alg = 'RS256', kid = 'rsa-1', key = rsa.privateKey, header = {} } = {}) {
  const head = b64u({ alg, typ: 'JWT', ...(kid ? { kid } : {}), ...header });
  const input = `${head}.${b64u(claims)}`;
  let sig;
  if (alg === 'RS256') sig = crypto.sign('sha256', Buffer.from(input), key);
  else if (alg === 'ES256') sig = crypto.sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  else if (alg === 'PS256') sig = crypto.sign('sha256', Buffer.from(input), { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST });
  else if (alg === 'HS256') sig = crypto.createHmac('sha256', key).update(input).digest();
  else sig = Buffer.alloc(0);
  return `${input}.${sig.toString('base64url')}`;
}

export class MockIdp {
  constructor() {
    this.codes = new Map(); // code -> { claims, challenge, redirectUri }
    this.requests = [];
    this.discoveryOverrides = {};
    this.jwks = null; // override the published keys
    this.tokenAuthMethods = ['client_secret_basic', 'client_secret_post'];
    this.clientId = 'client-abc';
    this.clientSecret = 's3cret/with space&chars';
    this.jwksFetches = 0;
  }

  get issuer() { return this.base; }

  publishedKeys() {
    return this.jwks || [
      { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1', use: 'sig', alg: 'RS256' },
      { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec-1', use: 'sig', alg: 'ES256' },
    ];
  }

  /** Registers an authorization code that the token endpoint will redeem for an ID token carrying `claims`. */
  issueCode(claims, { challenge, redirectUri, signOptions } = {}) {
    const code = crypto.randomBytes(12).toString('hex');
    this.codes.set(code, { claims, challenge, redirectUri, signOptions });
    return code;
  }

  idClaims(over = {}) {
    const now = Math.floor(Date.now() / 1000);
    return { iss: this.issuer, aud: this.clientId, sub: 'user-1', exp: now + 300, iat: now - 5, nonce: 'n-123', email: 'ada@acme.io', email_verified: true, name: 'Ada Lovelace', ...over };
  }

  async start() {
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url, this.base);
      const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (url.pathname === '/.well-known/openid-configuration') {
        return json(200, {
          issuer: this.issuer,
          authorization_endpoint: `${this.base}/authorize`,
          token_endpoint: `${this.base}/token`,
          jwks_uri: `${this.base}/jwks`,
          response_types_supported: ['code'],
          id_token_signing_alg_values_supported: ['RS256', 'ES256', 'HS256'],
          token_endpoint_auth_methods_supported: this.tokenAuthMethods,
          code_challenge_methods_supported: ['S256'],
          ...this.discoveryOverrides,
        });
      }
      if (url.pathname === '/jwks') { this.jwksFetches += 1; return json(200, { keys: this.publishedKeys() }); }
      if (url.pathname === '/token' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          const form = new URLSearchParams(body);
          this.requests.push({ form: Object.fromEntries(form), authorization: req.headers.authorization || null });
          let id = form.get('client_id'); let secret = form.get('client_secret');
          if (req.headers.authorization?.startsWith('Basic ')) {
            [id, secret] = Buffer.from(req.headers.authorization.slice(6), 'base64').toString().split(':').map((p) => decodeURIComponent(p.replace(/\+/g, ' ')));
          }
          if (id !== this.clientId || secret !== this.clientSecret) return json(401, { error: 'invalid_client' });
          const entry = this.codes.get(form.get('code'));
          this.codes.delete(form.get('code')); // codes are single use
          if (!entry || form.get('grant_type') !== 'authorization_code') return json(400, { error: 'invalid_grant' });
          if (entry.challenge && crypto.createHash('sha256').update(form.get('code_verifier') || '').digest('base64url') !== entry.challenge) {
            return json(400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
          }
          if (entry.redirectUri && form.get('redirect_uri') !== entry.redirectUri) return json(400, { error: 'invalid_grant' });
          const opts = entry.signOptions || {};
          return json(200, { access_token: 'at', token_type: 'Bearer', id_token: entry.noIdToken ? undefined : signJwt(entry.claims, opts) });
        });
        return undefined;
      }
      return json(404, { error: 'not_found' });
    });
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    this.base = `http://127.0.0.1:${this.server.address().port}`;
    return this;
  }

  async stop() { await new Promise((r) => this.server.close(r)); }
}

