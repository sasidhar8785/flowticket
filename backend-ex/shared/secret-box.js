/**
 * Encryption at rest for secrets that must be readable again by the server (e.g. an OIDC client secret).
 *
 * AES-256-GCM, random 96-bit IV per value, the owner id (tenant id) bound as additional authenticated data so a
 * ciphertext copied to another tenant's row does not decrypt. The key comes from SSO_ENCRYPTION_KEY, falling back
 * to INTEGRATION_ENCRYPTION_KEY (64 hex chars, or any passphrase which is stretched with scrypt).
 * There is NO fallback key: without one the feature reports "not available" instead of storing secrets badly.
 *
 * Stored format: "v1:<iv hex>:<tag hex>:<ciphertext hex>"
 */
import crypto from 'node:crypto';

const VERSION = 'v1';
const SCRYPT_SALT = 'flowticket-sso-client-secrets';

export class EncryptionKeyMissingError extends Error {
  constructor() {
    super('SSO_ENCRYPTION_KEY (or INTEGRATION_ENCRYPTION_KEY) is not set; single sign-on settings cannot be stored');
    this.name = 'EncryptionKeyMissingError';
    this.code = 'SSO_ENCRYPTION_NOT_CONFIGURED';
  }
}

let scryptCache = new Map();

export function getSecretBoxKey(env = process.env) {
  const raw = String(env.SSO_ENCRYPTION_KEY || env.INTEGRATION_ENCRYPTION_KEY || '').trim();
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  if (!scryptCache.has(raw)) scryptCache.set(raw, crypto.scryptSync(raw, SCRYPT_SALT, 32));
  return scryptCache.get(raw);
}

export function isSecretBoxConfigured(env = process.env) {
  return getSecretBoxKey(env) !== null;
}

export function seal(plaintext, aad, env = process.env) {
  const key = getSecretBoxKey(env);
  if (!key) throw new EncryptionKeyMissingError();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(aad)));
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('hex'), cipher.getAuthTag().toString('hex'), ct.toString('hex')].join(':');
}

/** Returns the plaintext; throws on a wrong key, tampering or a different `aad`. */
export function open(blob, aad, env = process.env) {
  const key = getSecretBoxKey(env);
  if (!key) throw new EncryptionKeyMissingError();
  const [version, ivHex, tagHex, dataHex] = String(blob).split(':');
  if (version !== VERSION || !ivHex || !tagHex || !dataHex) throw new Error('Unsupported stored secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAAD(Buffer.from(String(aad)));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}
