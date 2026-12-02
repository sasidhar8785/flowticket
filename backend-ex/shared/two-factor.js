/**
 * Two-factor (TOTP) building blocks shared by the auth-service and the sso-service:
 * secret encryption at rest, otpauth URIs, backup codes and the short-lived login challenge.
 *
 * Nothing in here talks to Express; database access only happens through the injected `pool`.
 */
import crypto from 'crypto';
import { base32Encode } from './totp.js';

export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;
export const BACKUP_CODE_COUNT = 10;
const MFA_AUDIENCE = 'flowticket:mfa';
const ENCRYPTION_VERSION = 'v1';
const BACKUP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes (i, l, o, 0, 1)
const DEV_ONLY_KEY_SEED = 'flowticket-dev-only-two-factor-key-do-not-deploy';

const isDevLike = (env) => ['development', 'test'].includes(String(env.NODE_ENV || '').toLowerCase());

/**
 * 32-byte AES key from TWO_FACTOR_ENCRYPTION_KEY (64 hex characters or base64 of 32 bytes).
 * Returns null when 2FA must not be used: missing/invalid outside development/test (no fallback in production).
 */
export function getTwoFactorKey(env = process.env) {
  const raw = String(env.TWO_FACTOR_ENCRYPTION_KEY || '').trim();
  if (raw) {
    if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
    const b64 = Buffer.from(raw, 'base64');
    if (b64.length === 32) return b64;
    return null; // set but unusable: never silently fall back
  }
  if (isDevLike(env)) return crypto.createHash('sha256').update(DEV_ONLY_KEY_SEED).digest();
  return null;
}

/** Encrypts a TOTP secret (AES-256-GCM). The user id is bound as AAD so a blob cannot be moved to another user. */
export function encryptSecret(plaintext, key, userId) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Two-factor encryption key is not configured');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(userId)));
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [ENCRYPTION_VERSION, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
}

/** Returns the plaintext or throws (wrong key, tampered blob, other user). */
export function decryptSecret(blob, key, userId) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Two-factor encryption key is not configured');
  const [version, iv, tag, ct] = String(blob).split('.');
  if (version !== ENCRYPTION_VERSION || !iv || !tag || !ct) throw new Error('Unsupported two-factor secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(String(userId)));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}

/** 160-bit random secret, base32 encoded (what authenticator apps expect). */
export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

export function buildOtpauthUri({ issuer, account, secret }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: '6', period: '30' });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ---------- backup codes ----------

function randomBackupCode() {
  let out = '';
  for (let i = 0; i < 10; i += 1) out += BACKUP_ALPHABET[crypto.randomInt(BACKUP_ALPHABET.length)];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

export function generateBackupCodes(count = BACKUP_CODE_COUNT) {
  const codes = new Set();
  while (codes.size < count) codes.add(randomBackupCode());
  return [...codes];
}

/** Lower-cases and strips spaces / dashes; returns null unless the result looks like a backup code. */
export function normalizeBackupCode(input) {
  if (typeof input !== 'string') return null;
  const clean = input.toLowerCase().replace(/[\s-]/g, '');
  return new RegExp(`^[${BACKUP_ALPHABET}]{10}$`).test(clean) ? clean : null;
}

/** Codes carry ~49 bits of entropy and are single use, so a salted fast hash is appropriate. */
export function hashBackupCode(userId, normalizedCode) {
  return crypto.createHash('sha256').update(`flowticket:backup-code:${userId}:${normalizedCode}`).digest('hex');
}

/** Classifies what the user typed: a 6-digit TOTP code, a backup code, or neither (null). */
export function parseSecondFactor(input) {
  if (typeof input !== 'string' || input.length > 64) return null;
  const digits = input.replace(/\s/g, '');
  if (/^\d{6}$/.test(digits)) return { type: 'totp', code: digits };
  const backup = normalizeBackupCode(input);
  return backup ? { type: 'backup', code: backup } : null;
}

// ---------- login challenge ----------

function challengeSecret(jwtConfig, env) {
  // Domain-separated from JWT_SECRET: an mfa_token can never verify as an access token (and vice versa).
  return jwtConfig.getDerivedSecret('mfa-challenge', env);
}

/** True when the user has an ENABLED second factor. */
export async function isTwoFactorEnabled(pool, userId) {
  const r = await pool.query("SELECT 1 FROM user_two_factor WHERE user_id = $1 AND status = 'enabled' LIMIT 1", [userId]);
  return r.rows.length > 0;
}

/** Stores a single-use challenge row and returns the signed, 5-minute mfa_token. */
export async function issueMfaChallenge({ pool, jwt, jwtConfig, env = process.env, userId, tenantId = null }) {
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO auth_mfa_challenges (id, user_id, expires_at, tenant_id)
     VALUES ($1, $2, NOW() + ($3 || ' seconds')::interval, $4)`,
    [id, userId, String(MFA_CHALLENGE_TTL_SECONDS), tenantId]
  );
  pool.query("DELETE FROM auth_mfa_challenges WHERE expires_at < NOW() - INTERVAL '1 day'").catch(() => {});
  return jwt.sign(
    { typ: 'mfa' },
    challengeSecret(jwtConfig, env),
    { algorithm: jwtConfig.JWT_ALGORITHM, expiresIn: MFA_CHALLENGE_TTL_SECONDS, jwtid: id, subject: String(userId), audience: MFA_AUDIENCE }
  );
}

/** Verifies signature, expiry, audience and type. Returns {userId, challengeId} or null. */
export function verifyMfaChallengeToken({ jwt, jwtConfig, env = process.env, token }) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  try {
    const decoded = jwtConfig.verifyJwt(jwt, token, challengeSecret(jwtConfig, env), { audience: MFA_AUDIENCE });
    if (decoded.typ !== 'mfa' || !decoded.sub || !decoded.jti) return null;
    return { userId: decoded.sub, challengeId: decoded.jti };
  } catch {
    return null;
  }
}

// ---------- enrollment token (tenant policy "two-factor required") ----------

export const MFA_ENROLLMENT_TTL_SECONDS = 15 * 60;
const MFA_ENROLL_AUDIENCE = 'flowticket:mfa-enroll';

/**
 * Limited token handed out instead of a session when the password (or SSO) sign-in succeeded but the tenant requires
 * two-factor and the user has none yet. It is signed with a derived secret (never valid as an access token) and the
 * auth-service accepts it ONLY on POST /2fa/setup and POST /2fa/verify.
 */
export function issueMfaEnrollmentToken({ jwt, jwtConfig, env = process.env, userId, tenantId = null, email = null }) {
  return jwt.sign(
    // `tenantId` (not a shorter name) because the gateway reads that claim to fill in x-tenant-id for this request
    { typ: 'mfa_enroll', tenantId, email },
    jwtConfig.getDerivedSecret('mfa-enrollment', env),
    { algorithm: jwtConfig.JWT_ALGORITHM, expiresIn: MFA_ENROLLMENT_TTL_SECONDS, subject: String(userId), audience: MFA_ENROLL_AUDIENCE }
  );
}

/** Returns {userId, tenantId, email} or null. */
export function verifyMfaEnrollmentToken({ jwt, jwtConfig, env = process.env, token }) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  try {
    const decoded = jwtConfig.verifyJwt(jwt, token, jwtConfig.getDerivedSecret('mfa-enrollment', env), { audience: MFA_ENROLL_AUDIENCE });
    if (decoded.typ !== 'mfa_enroll' || !decoded.sub) return null;
    return { userId: decoded.sub, tenantId: decoded.tenantId || null, email: decoded.email || null };
  } catch {
    return null;
  }
}
