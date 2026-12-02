/**
 * Safety net for routes that catch their own database errors and answer a blanket 500.
 *
 * A route that stores a value PostgreSQL refuses (an id that is not a uuid, text longer than the column, a duplicate of a
 * unique value, a null byte, a number out of range ...) is a mistake of the caller, not a server fault, but most handlers
 * are written `try { await pool.query(...) } catch (e) { log; res.status(500).json({ error: 'Failed to ...' }) }`.
 *
 *   mapDbInputErrors(app, pool)   // once per service, right after express.json() and before the routes
 *
 * Every pool/client query made while a request is being served is watched. When one fails with a "caller's mistake" SQLSTATE
 * (see pgErrorToHttp in validate.js) and the handler then answers 5xx anyway, the response is replaced by the matching
 * 400 / 409 with a plain message ("One of the values is too long.", "That already exists."). Handlers that answer
 * 4xx themselves, or that succeed after a retry, are not touched. The detail stays in the service log.
 *
 * Explicit validation (shared/validate.js: parseBody, text, uuid ...) comes first and gives field-specific messages; this
 * only catches what slips past it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { pgErrorToHttp } from './validate.js';

const als = new AsyncLocalStorage();
const PATCHED = Symbol.for('flowticket.dbInputErrors');

function record(err) {
  const store = als.getStore();
  if (!store) return;
  // 42703 (unknown column) is as likely to be a bug in our SQL as a bad request: only explicit routes map it.
  if (!err || !err.code || err.code === '42703') return;
  const mapped = pgErrorToHttp({ code: err.code });
  if (mapped) store.clientError = mapped;
}

function patchQuery(target) {
  if (!target || target[PATCHED] || typeof target.query !== 'function') return target;
  const original = target.query.bind(target);
  target.query = (...args) => {
    const last = args[args.length - 1];
    if (typeof last === 'function') {
      args[args.length - 1] = (err, ...rest) => { if (err) record(err); return last(err, ...rest); };
      return original(...args);
    }
    const result = original(...args);
    return result && typeof result.then === 'function' ? result.catch((err) => { record(err); throw err; }) : result;
  };
  target[PATCHED] = true;
  return target;
}

/** Pool whose queries (and the clients it hands out) are watched. Returns the same pool. */
export function watchPool(pool) {
  if (!pool || pool[PATCHED]) return pool;
  patchQuery(pool);
  if (typeof pool.connect === 'function') {
    const connect = pool.connect.bind(pool);
    pool.connect = (...args) => {
      const last = args[args.length - 1];
      if (typeof last === 'function') {
        args[args.length - 1] = (err, client, done) => last(err, err ? client : patchQuery(client), done);
        return connect(...args);
      }
      return connect(...args).then((client) => patchQuery(client));
    };
  }
  return pool;
}

/** Express middleware: gives each request its own store and rewrites a 5xx caused by a client mistake. */
export function dbInputErrorsMiddleware(req, res, next) {
  als.run({ clientError: null }, () => {
    const json = res.json.bind(res);
    res.json = (body) => {
      const store = als.getStore();
      if (store && store.clientError && res.statusCode >= 500 && !res.headersSent) {
        const { status, message } = store.clientError;
        res.status(status);
        return json({ success: false, error: message });
      }
      return json(body);
    };
    next();
  });
}

export function mapDbInputErrors(app, pool) {
  watchPool(pool);
  app.use(dbInputErrorsMiddleware);
}
