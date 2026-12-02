'use strict';

/**
 * Central JWT configuration for every FlowTicket service.
 *
 * Rules (enforced here so no service can forget them):
 *  - Secrets ALWAYS come from the environment (JWT_SECRET, JWT_REFRESH_SECRET).
 *  - There is NO hardcoded fallback in production. A missing, short or
 *    well-known placeholder secret makes the service refuse to start.
 *  - A throwaway development secret is only used when NODE_ENV is explicitly
 *    "development" or "test". An unset NODE_ENV is treated as production, so a
 *    careless self-hosted deployment fails closed instead of running with a
 *    secret that everybody can read in the public repository.
 *  - Verification pins the algorithm (HS256) and requires an `exp` claim.
 *
 * Usable from ESM (`import jwtConfig from '../../shared/jwt-config.cjs'`) and
 * CommonJS (`require('../../shared/jwt-config.cjs')`).
 */

const crypto = require('crypto');

const JWT_ALGORITHM = 'HS256';
const MIN_SECRET_LENGTH = 32;

// Values that have shipped in this repository / its docs at some point.
// They are public knowledge and must never be accepted in production.
const KNOWN_WEAK_FRAGMENTS = [
  'your-secret',
  'your_secret',
  'your-super-secret',
  'your-production',
  'your-session-secret',
  'make-it-complex',
  'flowticket-enterprise',
  'flowticket-super-secret',
  'flowticket-sso',
  'flowticket-jwt',
  'dev-jwt',
  'dev-refresh',
  'prod-jwt',
  'prod-refresh',
  'test-jwt',
  'change-me',
  'changeme',
  'change_me',
  'replace-me',
  'replace_me',
  'insecure',
  'placeholder',
];
const KNOWN_WEAK_EXACT = new Set([
  'secret', 'password', 'jwt', 'jwtsecret', 'jwt-secret', 'jwt_secret',
  'supersecret', 'super-secret', 'mysecret', 'my-secret', 'default', 'test', 'dev', '12345678',
]);

// Only used when NODE_ENV is 'development' or 'test'. Deliberately ugly.
const DEV_ONLY_SECRETS = {
  JWT_SECRET: 'dev-only-INSECURE-access-token-secret-do-not-deploy-0000',
  JWT_REFRESH_SECRET: 'dev-only-INSECURE-refresh-token-secret-do-not-deploy-1111',
};

const warned = new Set();

/** True unless NODE_ENV is explicitly "development" or "test". */
function isProductionLike(env = process.env) {
  const nodeEnv = (env.NODE_ENV || '').toLowerCase();
  return nodeEnv !== 'development' && nodeEnv !== 'test';
}

/** Returns a human readable reason if the secret is unacceptable, else null. */
function weakSecretReason(secret) {
  if (typeof secret !== 'string' || secret.length === 0) return 'is empty';
  const lower = secret.toLowerCase();
  if (KNOWN_WEAK_EXACT.has(lower)) return 'is a well-known placeholder';
  if (KNOWN_WEAK_FRAGMENTS.some((f) => lower.includes(f))) return 'looks like a placeholder/default value';
  if (secret.length < MIN_SECRET_LENGTH) return `is shorter than ${MIN_SECRET_LENGTH} characters`;
  if (/^(.)\1+$/.test(secret)) return 'is a repeated character';
  return null;
}

function readSecret(name, env = process.env) {
  const value = env[name];

  if (isProductionLike(env)) {
    if (!value) {
      throw new Error(
        `[security] ${name} is not set. Refusing to start: set a random value of at least ` +
          `${MIN_SECRET_LENGTH} characters (e.g. \`openssl rand -base64 48\`) in the environment.`
      );
    }
    const reason = weakSecretReason(value);
    if (reason) {
      throw new Error(`[security] ${name} ${reason}. Refusing to start with an insecure secret.`);
    }
    return value;
  }

  // development / test
  if (value) return value;
  if (!warned.has(name)) {
    warned.add(name);
    console.warn(
      `[security] ${name} is not set - using an INSECURE development-only secret ` +
        `(NODE_ENV=${process.env.NODE_ENV}). Never run like this in production.`
    );
  }
  return DEV_ONLY_SECRETS[name] || crypto.randomBytes(48).toString('base64');
}

/** Secret used to sign / verify access tokens. Throws when unsafe. */
function getJwtSecret(env = process.env) {
  return readSecret('JWT_SECRET', env);
}

/**
 * Secret for refresh tokens, if a service signs them as JWTs.
 * In production it must differ from the access-token secret.
 */
function getJwtRefreshSecret(env = process.env) {
  const refresh = readSecret('JWT_REFRESH_SECRET', env);
  if (isProductionLike(env) && refresh === env.JWT_SECRET) {
    throw new Error('[security] JWT_REFRESH_SECRET must differ from JWT_SECRET. Refusing to start.');
  }
  return refresh;
}

/**
 * Domain-separated secret derived from JWT_SECRET. Used for third-party
 * (OAuth/API-client) tokens so they can never be replayed as first-party
 * user session tokens even though both are HS256 JWTs.
 */
function getDerivedSecret(purpose, env = process.env) {
  if (!purpose) throw new Error('getDerivedSecret requires a purpose label');
  return crypto
    .createHmac('sha256', getJwtSecret(env))
    .update(`flowticket:derived-secret:${purpose}`)
    .digest('hex');
}

/** Options to pass to jwt.verify(): algorithm pinned. */
const JWT_VERIFY_OPTIONS = Object.freeze({ algorithms: [JWT_ALGORITHM] });

/** Default options for jwt.sign(): algorithm pinned, short-lived by default. */
function getSignOptions(overrides = {}, env = process.env) {
  return {
    algorithm: JWT_ALGORITHM,
    expiresIn: env.JWT_EXPIRES_IN || '15m',
    ...overrides,
  };
}

/**
 * Verify a token with a pinned algorithm and make sure it expires.
 * `jwt` is the jsonwebtoken module (injected so this file has no dependency).
 * Throws the jsonwebtoken errors (TokenExpiredError, JsonWebTokenError...).
 */
function verifyJwt(jwt, token, secret = getJwtSecret(), options = {}) {
  const decoded = jwt.verify(token, secret, { ...JWT_VERIFY_OPTIONS, ...options });
  if (!decoded || typeof decoded !== 'object' || typeof decoded.exp !== 'number') {
    const err = new Error('Token has no expiry');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
}

/** Call at service start-up for fail-fast behaviour. */
function assertJwtConfig(env = process.env) {
  getJwtSecret(env);
  return true;
}

module.exports = {
  JWT_ALGORITHM,
  JWT_VERIFY_OPTIONS,
  MIN_SECRET_LENGTH,
  isProductionLike,
  weakSecretReason,
  getJwtSecret,
  getJwtRefreshSecret,
  getDerivedSecret,
  getSignOptions,
  verifyJwt,
  assertJwtConfig,
};
