/**
 * Credential encryption for stored third-party integration secrets.
 *
 * AES-256-GCM with a random 96-bit IV per record. The key comes from INTEGRATION_ENCRYPTION_KEY
 * (64 hex chars, e.g. `openssl rand -hex 32`, or any passphrase which is stretched with scrypt).
 * There is deliberately NO random fallback key: a key that changes on restart would silently make
 * every stored credential undecryptable.
 *
 * Stored format: "v1:<iv hex>:<auth tag hex>:<ciphertext hex>"
 */

import crypto from 'node:crypto';

const VERSION = 'v1';
const SCRYPT_SALT = 'flowticket-integration-credentials';

export class EncryptionNotConfiguredError extends Error {
  constructor() {
    super('INTEGRATION_ENCRYPTION_KEY is not set; stored integrations are unavailable');
    this.name = 'EncryptionNotConfiguredError';
    this.statusCode = 503;
  }
}

export function deriveKey(secret) {
  if (!secret) return null;
  if (/^[0-9a-fA-F]{64}$/.test(secret)) return Buffer.from(secret, 'hex');
  return crypto.scryptSync(secret, SCRYPT_SALT, 32);
}

export function isEncryptionConfigured(env = process.env) {
  return Boolean(env.INTEGRATION_ENCRYPTION_KEY);
}

export function encryptCredentials(data, env = process.env) {
  const key = deriveKey(env.INTEGRATION_ENCRYPTION_KEY);
  if (!key) throw new EncryptionNotConfiguredError();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('hex'), tag.toString('hex'), ciphertext.toString('hex')].join(':');
}

export function decryptCredentials(payload, env = process.env) {
  const key = deriveKey(env.INTEGRATION_ENCRYPTION_KEY);
  if (!key) throw new EncryptionNotConfiguredError();
  const [version, ivHex, tagHex, dataHex] = String(payload).split(':');
  if (version !== VERSION || !ivHex || !tagHex || !dataHex) {
    throw new Error('Stored credentials are in an unsupported format; reconnect the integration');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8'));
}
