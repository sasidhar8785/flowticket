/**
 * Webhook signing secrets: generated randomly, shown to the user once, stored AES-256-GCM sealed (the server has to
 * read them back to sign deliveries, so hashing is not an option). The ciphertext is bound to the webhook id.
 *
 * Key: WEBHOOK_ENCRYPTION_KEY (64 hex chars or a passphrase) if set, otherwise derived from JWT_SECRET.
 * Changing that key (or JWT_SECRET when no WEBHOOK_ENCRYPTION_KEY is set) makes stored secrets unreadable: rotate
 * the secrets afterwards.
 */
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { seal, open } from '../../../shared/secret-box.js';

const require = createRequire(import.meta.url);
const jwtConfig = require('../../../shared/jwt-config.cjs');

export const SECRET_PREFIX = 'whsec_';

function boxEnv(env = process.env) {
  const explicit = String(env.WEBHOOK_ENCRYPTION_KEY || '').trim();
  return { SSO_ENCRYPTION_KEY: explicit || jwtConfig.getDerivedSecret('webhook-secrets', env) };
}

export function generateWebhookSecret() {
  return SECRET_PREFIX + crypto.randomBytes(32).toString('hex');
}

export const sealSecret = (secret, webhookId, env = process.env) => seal(secret, `webhook:${webhookId}`, boxEnv(env));
export const openSecret = (sealed, webhookId, env = process.env) => open(sealed, `webhook:${webhookId}`, boxEnv(env));
/** Last 4 characters, so a user can tell their secrets apart without it being recoverable. */
export const secretHint = (secret) => `…${String(secret).slice(-4)}`;
