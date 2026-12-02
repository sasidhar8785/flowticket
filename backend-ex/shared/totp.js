/**
 * Minimal RFC 6238 TOTP (HMAC-SHA1, 30 s step, 6 digits) built on node:crypto.
 * Replaces a placeholder that accepted ANY six-digit code.
 */
import crypto from 'crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(input) {
  const clean = String(input).toUpperCase().replace(/=+$/g, '').replace(/[\s-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4648 base32 (no padding), the format authenticator apps expect for the shared secret. */
export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function hotp(secretBuffer, counter, digits = 6) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', secretBuffer).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(code % 10 ** digits).padStart(digits, '0');
}

/**
 * Verify a TOTP code. Returns the matched time-step counter (a number, possibly 0) or null.
 * Callers should remember the returned counter per user and reject re-use of the same step.
 */
export function verifyTotp(secretBase32, code, { window = 1, now = Date.now(), stepSeconds = 30, digits = 6 } = {}) {
  if (typeof code !== 'string' || !new RegExp(`^\\d{${digits}}$`).test(code)) return null;
  let secret;
  try {
    secret = base32Decode(secretBase32);
  } catch {
    return null;
  }
  if (secret.length === 0) return null;

  const counter = Math.floor(now / 1000 / stepSeconds);
  let matched = null;
  for (let w = -window; w <= window; w++) {
    const candidate = hotp(secret, counter + w, digits);
    // evaluate every window (no early exit) and compare in constant time
    if (crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(code)) && matched === null) {
      matched = counter + w;
    }
  }
  return matched;
}
