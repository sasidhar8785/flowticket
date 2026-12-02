/**
 * Per-API-key rate limit (gateway). One counter per key id (never per IP), fixed one-minute windows.
 *
 *   - The limit is stored on the key (`api_keys.rate_limit_per_minute`, edited by tenant admins). A key without a value uses
 *     the default (API_KEY_RATE_LIMIT_PER_MINUTE, 600). There is no "unlimited": the value must be 1 .. MAX_KEY_RATE_LIMIT.
 *   - Counters live in Redis when it is reachable (INCR on `ft:keyrl:<key id>:<window>`), so several gateway workers share
 *     one counter. Without Redis (or while it is down) each process counts for itself; the limit is then per worker.
 *   - Every answer carries the standard headers: `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` (seconds until the
 *     window ends), `RateLimit-Policy` (`600;w=60`); a refused request is 429 with `Retry-After`.
 */

export const DEFAULT_KEY_RATE_LIMIT = 600;
export const MIN_KEY_RATE_LIMIT = 1;
export const MAX_KEY_RATE_LIMIT = 100_000;
export const WINDOW_SECONDS = 60;

/** The default per-minute limit (environment override, always within bounds). */
export function defaultKeyRateLimit(env = process.env) {
  const n = Number.parseInt(String(env.API_KEY_RATE_LIMIT_PER_MINUTE ?? ''), 10);
  return Number.isInteger(n) && n >= MIN_KEY_RATE_LIMIT && n <= MAX_KEY_RATE_LIMIT ? n : DEFAULT_KEY_RATE_LIMIT;
}

/** Limit that applies to a key row: its own value when valid, else the default. */
export function effectiveKeyLimit(value, env = process.env) {
  const n = Number(value);
  return Number.isInteger(n) && n >= MIN_KEY_RATE_LIMIT && n <= MAX_KEY_RATE_LIMIT ? n : defaultKeyRateLimit(env);
}

/** Validates what an admin typed. Returns { value } (null = use the default) or { error }. */
export function readKeyRateLimit(input) {
  if (input === undefined) return { value: undefined };
  if (input === null || input === '') return { value: null };
  const n = typeof input === 'number' ? input : /^\d+$/.test(String(input).trim()) ? Number(String(input).trim()) : Number.NaN;
  if (!Number.isInteger(n) || n < MIN_KEY_RATE_LIMIT || n > MAX_KEY_RATE_LIMIT) {
    return { error: `The rate limit must be a whole number of requests per minute between ${MIN_KEY_RATE_LIMIT} and ${MAX_KEY_RATE_LIMIT.toLocaleString('en')}.` };
  }
  return { value: n };
}

/**
 * @param {object} [o]
 * @param {{ multi: Function } | null} [o.redis]  node-redis client (optional-redis proxy); null = in-process counters only
 * @param {() => number} [o.now]
 */
export function createKeyRateLimiter({ redis = null, now = () => Date.now(), log = console } = {}) {
  const local = new Map(); // key -> { window, count }
  let lastSweep = 0;

  function sweep(window) {
    if (window === lastSweep) return;
    lastSweep = window;
    for (const [k, v] of local) if (v.window < window) local.delete(k);
  }

  async function increment(keyId, window) {
    if (redis) {
      try {
        const redisKey = `ft:keyrl:${keyId}:${window}`;
        const result = await redis.multi().incr(redisKey).expire(redisKey, WINDOW_SECONDS * 2).exec();
        const count = Array.isArray(result) ? Number(result[0]) : Number.NaN;
        if (Number.isFinite(count) && count > 0) return count;
      } catch (error) {
        log.warn?.(`GATEWAY: API key rate limit falls back to this process (Redis: ${error.message})`);
      }
    }
    sweep(window);
    const entry = local.get(keyId);
    if (!entry || entry.window !== window) {
      local.set(keyId, { window, count: 1 });
      return 1;
    }
    entry.count += 1;
    return entry.count;
  }

  /** Counts one request of key `keyId` against `limit`. */
  async function hit(keyId, limit) {
    const ms = now();
    const window = Math.floor(ms / (WINDOW_SECONDS * 1000));
    const count = await increment(String(keyId), window);
    const resetSeconds = Math.max(1, Math.ceil(((window + 1) * WINDOW_SECONDS * 1000 - ms) / 1000));
    return { allowed: count <= limit, limit, remaining: Math.max(0, limit - count), resetSeconds };
  }

  return { hit };
}

/** The standard RateLimit headers for one decision. */
export function rateLimitHeaders(result) {
  const headers = {
    'RateLimit-Limit': String(result.limit),
    'RateLimit-Remaining': String(result.remaining),
    'RateLimit-Reset': String(result.resetSeconds),
    'RateLimit-Policy': `${result.limit};w=${WINDOW_SECONDS}`,
  };
  if (!result.allowed) headers['Retry-After'] = String(result.resetSeconds);
  return headers;
}
