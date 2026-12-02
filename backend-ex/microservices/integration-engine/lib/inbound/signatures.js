/**
 * Provider signature checks for inbound e-mail webhooks.
 *
 *   Mailgun   signature = hex HMAC-SHA256(signing key, timestamp + token); timestamp must be recent (replay window).
 *   SendGrid  Inbound Parse is NOT signed by SendGrid -> the unguessable per-tenant URL token is the credential.
 *   Postmark  inbound webhooks are not signed either (Postmark supports HTTP Basic auth in the URL) -> URL token.
 */

import crypto from 'node:crypto';

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function signMailgun({ timestamp, token, signingKey }) {
  return crypto.createHmac('sha256', signingKey).update(`${timestamp}${token}`).digest('hex');
}

/** @returns {{valid: boolean, reason?: string}} */
export function verifyMailgunSignature({ timestamp, token, signature, signingKey, toleranceSeconds = 900, now = Date.now() }) {
  if (!signingKey) return { valid: false, reason: 'Mailgun signing key is not configured for this channel' };
  if (!timestamp || !token || !signature) return { valid: false, reason: 'missing signature fields' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > toleranceSeconds) return { valid: false, reason: 'timestamp outside tolerance' };
  return safeEqual(signature, signMailgun({ timestamp, token, signingKey })) ? { valid: true } : { valid: false, reason: 'signature mismatch' };
}
