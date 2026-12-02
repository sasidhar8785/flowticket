/**
 * Access-token revocation lookup shared by every service that verifies JWTs
 * locally. The auth-service writes a row to auth_revoked_tokens on logout /
 * refresh-token reuse; every service consults it (with a short in-process
 * cache) so a logout takes effect everywhere within a few seconds instead of
 * only inside the auth-service process.
 *
 * Failure mode: if the table/DB is unreachable the check FAILS OPEN by default
 * (availability), set AUTH_REVOCATION_FAIL_CLOSED=true to fail closed.
 */
import pool from './database.js';

const NEGATIVE_TTL_MS = 5000;
const MAX_CACHE = 10000;
const cache = new Map(); // jti -> { revoked, checkedAt, expiresAtMs }
let lastErrorLog = 0;

export function _resetRevocationCacheForTests() {
  cache.clear();
}

export function rememberRevoked(jti, sid, expSeconds) {
  cache.set(`${jti || ''}|${sid || ''}`, { revoked: true, checkedAt: Date.now(), expiresAtMs: (expSeconds || 0) * 1000 });
}

/**
 * @param {string} jti  access-token id
 * @param {string} [sid] session (refresh-token family) id; a whole session can be revoked at once
 * @param {{uid?: string, iat?: number}} [user] user id + token issue time: every token of the user issued
 *        BEFORE a user-level revocation (password reset/change) is rejected
 * @returns {Promise<boolean>} true when the token, its session or the user's older tokens were revoked
 */
export async function isTokenRevoked(jti, sid, { uid, iat, queryFn } = {}) {
  if (!jti && !sid && !uid) return false; // legacy tokens without jti/sid cannot be revoked individually
  const cacheKey = `${jti || ''}|${sid || ''}|${uid || ''}`;

  const hit = cache.get(cacheKey);
  const now = Date.now();
  if (hit) {
    if (hit.revoked) return true;
    if (now - hit.checkedAt < NEGATIVE_TTL_MS) return false;
  }

  try {
    const run = queryFn || ((sql, params) => pool.query(sql, params));
    const ids = [jti, sid ? `sid:${sid}` : null].filter(Boolean);
    const result = await run(
      `SELECT 1 FROM auth_revoked_tokens
        WHERE expires_at > NOW()
          AND (jti = ANY($1::text[]) OR (jti = $2 AND revoked_at > to_timestamp($3)))
        LIMIT 1`,
      [ids, uid ? `uid:${uid}` : null, Number.isFinite(iat) ? iat : 0]
    );
    const revoked = result.rows.length > 0;
    if (cache.size >= MAX_CACHE) cache.clear();
    cache.set(cacheKey, { revoked, checkedAt: now, expiresAtMs: 0 });
    return revoked;
  } catch (error) {
    if (now - lastErrorLog > 60000) {
      lastErrorLog = now;
      console.error('[auth] token revocation lookup failed:', error.message);
    }
    if (process.env.AUTH_REVOCATION_FAIL_CLOSED === 'true') return true;
    cache.set(cacheKey, { revoked: false, checkedAt: now, expiresAtMs: 0 });
    return false;
  }
}
