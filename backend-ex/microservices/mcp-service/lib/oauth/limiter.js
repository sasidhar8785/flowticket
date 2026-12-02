/**
 * Small fixed-window rate limiter for the OAuth endpoints (per IP address and per client id). In memory, so the limit is per
 * replica; the gateway applies its own per-IP limits in front (api-gateway-direct.js) and the numbers are generous
 * enough that a real connector never notices them.
 */
export function createRateLimiter({ windowMs, max, now = () => Date.now() }) {
  const buckets = new Map(); // key -> { count, resetAt }
  const sweep = () => {
    const t = now();
    for (const [key, b] of buckets) if (b.resetAt <= t) buckets.delete(key);
  };
  const timer = setInterval(sweep, Math.max(windowMs, 60_000));
  timer.unref?.();

  return {
    /** Counts one hit. { allowed, retryAfterSeconds } */
    hit(key) {
      const t = now();
      let b = buckets.get(key);
      if (!b || b.resetAt <= t) {
        if (buckets.size > 50_000) sweep();
        b = { count: 0, resetAt: t + windowMs };
        buckets.set(key, b);
      }
      b.count += 1;
      return { allowed: b.count <= max, retryAfterSeconds: Math.max(1, Math.ceil((b.resetAt - t) / 1000)) };
    },
    reset: () => buckets.clear(),
    stop: () => clearInterval(timer),
  };
}

/** The client address as the gateway saw it (it overwrites x-forwarded-for with the real one), else the socket's. */
export function clientIp(req) {
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return (forwarded || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}
