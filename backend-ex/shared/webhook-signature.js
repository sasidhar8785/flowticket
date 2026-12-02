/**
 * Outbound webhook signing and inbound signature verification.
 *
 * Scheme (Stripe-style, replay-resistant):
 *   X-Webhook-Timestamp: <unix seconds>
 *   X-Webhook-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">
 *
 * Receivers must verify against the RAW request body bytes, compare in constant time, and reject
 * timestamps outside a tolerance window (default 5 minutes).
 *
 * Also provides verification for Slack's request signing (v0) for any future inbound Slack endpoint.
 */

import crypto from 'node:crypto';

export function signWebhookBody(rawBody, secret, timestampSeconds = Math.floor(Date.now() / 1000)) {
  const mac = crypto.createHmac('sha256', secret).update(`${timestampSeconds}.${rawBody}`, 'utf8').digest('hex');
  return { timestamp: String(timestampSeconds), signature: `sha256=${mac}` };
}

function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * @returns {{valid: boolean, reason?: string}}
 */
export function verifyWebhookSignature({ rawBody, signature, timestamp, secret, toleranceSeconds = 300, now = Date.now() }) {
  if (!secret) return { valid: false, reason: 'no secret configured' };
  if (!signature || !timestamp) return { valid: false, reason: 'missing signature headers' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { valid: false, reason: 'invalid timestamp' };
  if (Math.abs(now / 1000 - ts) > toleranceSeconds) return { valid: false, reason: 'timestamp outside tolerance' };
  const expected = signWebhookBody(rawBody, secret, ts).signature;
  return safeEqualHex(signature, expected) ? { valid: true } : { valid: false, reason: 'signature mismatch' };
}

/** Slack request signing: v0=HMAC-SHA256("v0:<ts>:<body>") using the app's signing secret. */
export function verifySlackSignature({ rawBody, signature, timestamp, signingSecret, toleranceSeconds = 300, now = Date.now() }) {
  if (!signingSecret) return { valid: false, reason: 'no signing secret configured' };
  if (!signature || !timestamp) return { valid: false, reason: 'missing signature headers' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > toleranceSeconds) return { valid: false, reason: 'timestamp outside tolerance' };
  const expected = `v0=${crypto.createHmac('sha256', signingSecret).update(`v0:${timestamp}:${rawBody}`, 'utf8').digest('hex')}`;
  return safeEqualHex(signature, expected) ? { valid: true } : { valid: false, reason: 'signature mismatch' };
}
