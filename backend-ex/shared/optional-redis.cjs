/**
 * Optional Redis helper (node-redis v4).
 *
 * Redis is an optimisation (caching / rate-limit state) for these services, not a hard
 * requirement. Use this instead of `await client.connect()` at module top level, which
 * crashes the whole process with an unhandled 'error' event when Redis is not running.
 *
 *   import { createClient } from 'redis';
 *   import { createOptionalRedis } from '../../shared/optional-redis.cjs';   // or require() from CJS
 *   const redisClient = createOptionalRedis(createClient, { url: process.env.REDIS_URL, name: 'my-service' });
 *
 * Behaviour:
 *  - never throws at startup; logs ONE warning while Redis is unreachable
 *  - keeps retrying in the background (capped exponential backoff) and logs when it connects
 *  - while disconnected, commands (get/set/setEx/del/...) resolve to null instead of rejecting
 *    or queueing forever, so cache reads become misses and cache writes are dropped
 */

const PASSTHROUGH = new Set([
  'connect', 'disconnect', 'quit', 'on', 'once', 'off', 'emit', 'removeListener', 'addListener',
  'duplicate', 'subscribe', 'pSubscribe', 'unsubscribe', 'pUnsubscribe', 'isReady', 'isOpen',
  'then', 'options', 'multi', 'scanIterator'
]);

// Cache metrics (cache_operations_total, cache_hits_total, cache_misses_total): only the plain read / write / delete
// commands are counted; the key and the value are never recorded.
const { businessMetrics } = require('./business-metrics.cjs');
const CACHE_COMMANDS = {
  get: 'get', mGet: 'get', hGet: 'get', hGetAll: 'get',
  set: 'set', setEx: 'set', setEX: 'set', pSetEx: 'set', hSet: 'set',
  del: 'del', unlink: 'del', hDel: 'del'
};

function defaultRedisUrl() {
  if (process.env.REDIS_URL) return process.env.REDIS_URL;
  const host = process.env.REDIS_HOST || 'localhost';
  const port = process.env.REDIS_PORT || 6380;
  const password = process.env.REDIS_PASSWORD ?? 'flowticket_redis_2024'; // dev default, same as docker-compose.yml
  const auth = password ? `:${encodeURIComponent(password)}@` : '';
  return `redis://${auth}${host}:${port}`;
}

function createOptionalRedis(createClient, { url, name = 'service' } = {}) {
  const client = createClient({
    url: url || defaultRedisUrl(),
    socket: { reconnectStrategy: (retries) => Math.min(500 * 2 ** Math.min(retries, 5), 15000) },
    disableOfflineQueue: true
  });

  let warned = false;
  client.on('error', (err) => {
    if (warned) return;
    warned = true;
    console.warn(`⚠️  [${name}] Redis unavailable (${err?.code || err?.message || 'unknown error'}) - ` +
      'continuing without cache; will keep retrying in the background');
  });
  client.on('ready', () => {
    warned = false;
    console.log(`✅ [${name}] Redis connected`);
  });
  client.connect().catch(() => { /* reported through the 'error' handler */ });

  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function' || typeof prop !== 'string' || PASSTHROUGH.has(prop)) {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      const operation = CACHE_COMMANDS[prop];
      return (...args) => {
        if (!target.isReady) {
          if (operation) businessMetrics.recordCacheOperation(operation, 'unavailable');
          return Promise.resolve(null);
        }
        const out = value.apply(target, args);
        if (!operation || !out || typeof out.then !== 'function') return out;
        return out.then((reply) => {
          const empty = reply == null || (typeof reply === 'object' && !Array.isArray(reply) && Object.keys(reply).length === 0);
          businessMetrics.recordCacheOperation(operation, operation === 'get' ? (empty ? 'miss' : 'hit') : 'ok');
          return reply;
        });
      };
    }
  });
}

module.exports = { createOptionalRedis, defaultRedisUrl };
