/**
 * Server-side input validation shared by every service (and the gateway).
 *
 * The UI cannot be trusted, so a route that takes user input checks it here instead of passing it to SQL:
 *
 *   import { parseBody, text, oneOf, uuid, int, email, url, isoDate, bool, pageParams, sortBy } from '../../shared/validate.js';
 *
 *   const input = parseBody(req, res, {
 *     title:    text({ max: 500 }),                       // required text, trimmed, 1..500 characters
 *     priority: oneOf(['low', 'high'], { required: false }),
 *     assignee: uuid({ required: false }),
 *   });
 *   if (!input) return;                                  // a 400 {success:false, error, field} was already sent
 *
 * `parseBody` returns ONLY the fields named in the schema (so extra fields such as role, tenant_id, id or created_by never
 * reach the query: no mass assignment). Fields left out of the body are left out of the result (so PUT/PATCH can use
 * `required: false` and keep "not sent" distinct from "sent as empty"). Rules throw ValidationError; messages are plain
 * language and name the field the way a person would.
 *
 * Also here: pageParams (bounded page/limit/offset), sortBy (whitelisted ORDER BY), pgErrorToHttp (turns a database error
 * into a 400/409 without leaking SQL text), createErrorHandler (the last Express error handler of a service) and
 * rejectUnsafeInput (null bytes, __proto__ keys and absurd nesting in JSON bodies).
 */

export class ValidationError extends Error {
  constructor(message, field, status = 400) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
    this.status = status;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Deliberately simple: one @, no spaces, a dot in the domain. Real validation is the confirmation e-mail.
const EMAIL_RE = /^[^\s@<>()[\],;:"\\]+@[^\s@<>()[\],;:"\\]+\.[^\s@<>()[\],;:"\\]{2,}$/;
const PHONE_RE = /^\+?[0-9 ()./-]{5,30}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const BIDI_RE = /[\u202A-\u202E\u2066-\u2069]/g;
// U+200C / U+200D (joiners) are kept: emoji sequences and Persian/Indic scripts need them
const ZERO_WIDTH_RE = /[\u200B\u2060\uFEFF]/g;

/** "assignee_id" / "assigneeId" -> "Assignee". Used in messages when a rule has no explicit label. */
export function humanize(field) {
  const s = String(field || 'value')
    .replace(/_id$/i, '').replace(/Id$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return (s || 'value').replace(/^./, (c) => c.toUpperCase());
}

const isMissing = (v) => v === undefined || v === null;

function missing(rule, field, label) {
  if (rule.required === false) return undefined;
  throw new ValidationError(`${label} is required.`, field);
}

// ---------------------------------------------------------------------------------------------------------------------
// Rules. Each returns (value, field) => cleanedValue | undefined (undefined = not sent and not required).
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Text. Must be a string (numbers, arrays, objects and booleans are rejected, not coerced), trimmed, without null bytes
 * or control characters (newlines and tabs are kept when `multiline`). `stripInvisible` (default true) removes
 * right-to-left overrides and zero-width characters, which are used to spoof names and hide text.
 */
export function text(opts = {}) {
  const { min = 1, max = 255, required = true, multiline = false, label, nullable = false, stripInvisible = true, allowEmpty = false } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value)) {
      if (nullable && value === null) return null;
      return missing({ required }, field, name);
    }
    if (typeof value !== 'string') throw new ValidationError(`${name} must be text.`, field);
    let s = value;
    if (s.includes('\u0000')) throw new ValidationError(`${name} cannot contain null characters.`, field);
    if (stripInvisible) s = s.replace(BIDI_RE, '').replace(ZERO_WIDTH_RE, '');
    s = s.trim();
    if (!multiline) s = s.replace(/\s*[\t\r\n]+\s*/g, ' '); // a single-line field never holds a line break
    if (CONTROL_RE.test(s)) throw new ValidationError(`${name} contains characters that are not allowed.`, field);
    if (s.length === 0 && (allowEmpty || min === 0)) return s;
    if (s.length === 0) throw new ValidationError(`${name} is required.`, field);
    if (s.length < min) throw new ValidationError(`${name} must be at least ${min} characters.`, field);
    if (s.length > max) throw new ValidationError(`${name} must be at most ${max} characters (it has ${s.length}).`, field);
    return s;
  };
}

/** One of a fixed list. Matching is exact (after trimming); the value must be a string. */
export function oneOf(allowed, opts = {}) {
  const { required = true, label, lower = false, nullable = false } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value)) {
      if (nullable && value === null) return null;
      return missing({ required }, field, name);
    }
    if (typeof value !== 'string') throw new ValidationError(`${name} must be one of: ${allowed.join(', ')}.`, field);
    let s = value.trim();
    if (lower) s = s.toLowerCase();
    if (!allowed.includes(s)) throw new ValidationError(`${name} must be one of: ${allowed.join(', ')}.`, field);
    return s;
  };
}

export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

export function uuid(opts = {}) {
  const { required = true, label, nullable = false } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value) || value === '') {
      if (value === null && nullable) return null;
      if (value === '' && nullable) return null;
      return missing({ required }, field, name);
    }
    if (!isUuid(value)) throw new ValidationError(`${name} is not a valid id.`, field);
    return value.toLowerCase();
  };
}

/** Whole number in a range. Accepts a JSON number or a string of digits ("12"); rejects 1.5, NaN, "abc", 1e308. */
export function int(opts = {}) {
  const { min = 0, max = 2147483647, required = true, label, nullable = false } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value) || value === '') {
      if (value === null && nullable) return null;
      return missing({ required }, field, name);
    }
    const n = typeof value === 'number' ? value : (typeof value === 'string' && /^-?\d{1,15}$/.test(value.trim()) ? Number(value) : NaN);
    if (!Number.isInteger(n)) throw new ValidationError(`${name} must be a whole number.`, field);
    if (n < min || n > max) throw new ValidationError(`${name} must be between ${min} and ${max}.`, field);
    return n;
  };
}

export function num(opts = {}) {
  const { min = -1e12, max = 1e12, required = true, label, nullable = false } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value) || value === '') {
      if (nullable && (value === null || value === '')) return null;
      return missing({ required }, field, name);
    }
    const n = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
    if (!Number.isFinite(n)) throw new ValidationError(`${name} must be a number.`, field);
    if (n < min || n > max) throw new ValidationError(`${name} must be between ${min} and ${max}.`, field);
    return n;
  };
}

export function bool(opts = {}) {
  const { required = true, label } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value)) return missing({ required }, field, name);
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    throw new ValidationError(`${name} must be true or false.`, field);
  };
}

export function email(opts = {}) {
  const { required = true, label, max = 254, nullable = false } = opts;
  return (value, field) => {
    const name = label || 'Email address';
    if (isMissing(value) || value === '') {
      if (nullable && (value === null || value === '')) return null;
      return missing({ required }, field, name);
    }
    if (typeof value !== 'string') throw new ValidationError(`${name} must be text.`, field);
    const s = value.trim().toLowerCase();
    if (s.includes('\u0000')) throw new ValidationError(`${name} cannot contain null characters.`, field);
    if (s.length > max) throw new ValidationError(`${name} is too long.`, field);
    if (!EMAIL_RE.test(s) || s.includes('..') || s.startsWith('.') || s.split('@')[0].endsWith('.')) {
      throw new ValidationError(`Enter a valid email address, for example name@company.com.`, field);
    }
    return s;
  };
}

export function phone(opts = {}) {
  const { required = true, label } = opts;
  return (value, field) => {
    const name = label || 'Phone number';
    if (isMissing(value) || value === '') return missing({ required }, field, name);
    if (typeof value !== 'string') throw new ValidationError(`${name} must be text.`, field);
    const s = value.trim();
    if (!PHONE_RE.test(s)) throw new ValidationError(`Enter a valid phone number, for example +1 555 123 4567.`, field);
    return s;
  };
}

/** http(s) URL (or the protocols given), max length, no credentials in the URL, no control characters. */
export function url(opts = {}) {
  const { required = true, label, max = 2048, protocols = ['http:', 'https:'], nullable = false } = opts;
  return (value, field) => {
    const name = label || 'URL';
    if (isMissing(value) || value === '') {
      if (nullable && (value === null || value === '')) return null;
      return missing({ required }, field, name);
    }
    if (typeof value !== 'string') throw new ValidationError(`${name} must be text.`, field);
    const s = value.trim();
    if (s.length > max) throw new ValidationError(`${name} is too long.`, field);
    let parsed;
    try { parsed = new URL(s); } catch { throw new ValidationError(`Enter a valid web address starting with ${protocols.map((p) => p.replace(':', '://')).join(' or ')}.`, field); }
    if (!protocols.includes(parsed.protocol) || CONTROL_RE.test(s) || parsed.username || parsed.password) {
      throw new ValidationError(`Enter a valid web address starting with ${protocols.map((p) => p.replace(':', '://')).join(' or ')}.`, field);
    }
    return s;
  };
}

/** A date or date-time. Returns an ISO string. Rejects 2026-02-31, "tomorrow", numbers. */
export function isoDate(opts = {}) {
  const { required = true, label, nullable = false, min, max } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value) || value === '') {
      if (nullable && (value === null || value === '')) return null;
      return missing({ required }, field, name);
    }
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(value.trim())) {
      throw new ValidationError(`${name} must be a date like 2026-03-31 or 2026-03-31T09:30:00Z.`, field);
    }
    const s = value.trim();
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new ValidationError(`${name} is not a real date.`, field);
    const [y, m, day] = s.slice(0, 10).split('-').map(Number);
    const check = new Date(Date.UTC(y, m - 1, day));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== day) throw new ValidationError(`${name} is not a real date.`, field);
    if (y < 1900 || y > 2200) throw new ValidationError(`${name} is out of range.`, field);
    if (min && d < new Date(min)) throw new ValidationError(`${name} is too early.`, field);
    if (max && d > new Date(max)) throw new ValidationError(`${name} is too late.`, field);
    return d.toISOString();
  };
}

/** Time of day "HH:MM" or "HH:MM:SS" (24 hour). Returns "HH:MM:SS". */
export function timeOfDay(opts = {}) {
  const { required = true, label, nullable = false } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value) || value === '') {
      if (nullable && (value === null || value === '')) return null;
      return missing({ required }, field, name);
    }
    const m = typeof value === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value.trim()) : null;
    if (!m) throw new ValidationError(`${name} must be a time like 09:00.`, field);
    return `${m[1]}:${m[2]}:${m[3] || '00'}`;
  };
}

/** IANA time zone name such as "Europe/Berlin" or "UTC". */
export function timezone(opts = {}) {
  const { required = true, label = 'Time zone', nullable = false } = opts;
  return (value, field) => {
    if (isMissing(value) || value === '') {
      if (nullable && (value === null || value === '')) return null;
      return missing({ required }, field, label);
    }
    if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(value.trim())) throw new ValidationError(`${label} is not valid.`, field);
    try { new Intl.DateTimeFormat('en', { timeZone: value.trim() }); } catch { throw new ValidationError(`${label} is not valid.`, field); }
    return value.trim();
  };
}

/** Array of ids/values, each checked by `item` (default: text up to 255). Bounded so a request cannot carry 1e6 items. */
export function list(item = text({ max: 255 }), opts = {}) {
  const { required = true, min = 0, max = 200, label, unique = true } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value)) return missing({ required }, field, name);
    if (!Array.isArray(value)) throw new ValidationError(`${name} must be a list.`, field);
    if (value.length < min) throw new ValidationError(`${name} needs at least ${min} item${min === 1 ? '' : 's'}.`, field);
    if (value.length > max) throw new ValidationError(`${name} can have at most ${max} items.`, field);
    const out = value.map((v, i) => item(v, `${field}[${i}]`));
    return unique ? [...new Set(out)] : out;
  };
}

/** Plain JSON object (not array/null). Bounded by key count and serialised size so it cannot be a nesting bomb. */
export function object(opts = {}) {
  const { required = true, label, maxKeys = 100, maxBytes = 100000, nullable = false } = opts;
  return (value, field) => {
    const name = label || humanize(field);
    if (isMissing(value)) {
      if (nullable && value === null) return null;
      return missing({ required }, field, name);
    }
    if (typeof value !== 'object' || Array.isArray(value)) throw new ValidationError(`${name} must be an object.`, field);
    if (Object.keys(value).length > maxKeys) throw new ValidationError(`${name} has too many entries.`, field);
    if (JSON.stringify(value).length > maxBytes) throw new ValidationError(`${name} is too large.`, field);
    return value;
  };
}

/** Escape hatch: any value is kept as is (use for fields another layer validates). */
export const any = () => (value) => value;

// ---------------------------------------------------------------------------------------------------------------------
// Schema runner
// ---------------------------------------------------------------------------------------------------------------------

/**
 * validate(body, schema): body must be a plain object. Returns only the schema's fields; throws ValidationError.
 * Fields not in the schema are dropped silently, except a few that signal an attack on privileged columns when the
 * caller is not allowed to set them: that is handled by simply not listing them in the schema.
 */
export function validate(body, schema) {
  if (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('Send the details as a JSON object.', undefined);
  }
  const out = {};
  for (const [field, rule] of Object.entries(schema)) {
    const own = Object.prototype.hasOwnProperty.call(body, field);
    const value = rule(own ? body[field] : undefined, field);
    if (value !== undefined) out[field] = value;
  }
  return out;
}

/** The 400 response shape used everywhere: { success:false, error:'plain message', field? }. */
export function badRequest(res, message, field, status = 400) {
  const body = { success: false, error: message };
  if (field) body.field = field;
  return res.status(status).json(body);
}

/** Sends the response for a ValidationError and returns true; returns false for any other error. */
export function sendValidationError(res, err) {
  if (!(err instanceof ValidationError)) return false;
  badRequest(res, err.message, err.field, err.status);
  return true;
}

/** Validate req.body against schema; on failure answer 400 and return null. */
export function parseBody(req, res, schema) {
  try {
    return validate(req.body, schema);
  } catch (err) {
    if (sendValidationError(res, err)) return null;
    throw err;
  }
}

/** Validate a single value with a rule; on failure answer 400 and return `fail` (a symbol-free sentinel: undefined). */
export function checkValue(res, rule, value, field) {
  try {
    return { ok: true, value: rule(value, field) };
  } catch (err) {
    if (sendValidationError(res, err)) return { ok: false };
    throw err;
  }
}

/** Path/query id check for routes: `if (!requireUuid(res, req.params.id, 'ticket')) return;` */
export function requireUuid(res, value, label = 'item') {
  if (isUuid(value)) return true;
  badRequest(res, `That ${label} id is not valid.`, 'id');
  return false;
}

/**
 * Makes every route of `app` (or a Router) that has one of these :params answer 404 "not found" when the value is not a UUID,
 * instead of letting PostgreSQL fail with "invalid input syntax for type uuid" (a 500). Only list params that are always UUIDs
 * in that service (ticket ids such as TICK-12 are not).
 *   uuidParams(app, 'id', 'reportId');
 */
export function uuidParams(target, ...names) {
  for (const name of names) {
    target.param(name, (req, res, next, value) => (isUuid(value)
      ? next()
      : res.status(404).json({ success: false, error: 'We could not find that. It may have been removed.' })));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Pagination and sorting
// ---------------------------------------------------------------------------------------------------------------------

function boundedInt(raw, def, min, max) {
  if (raw === undefined || raw === null || raw === '') return def;
  const s = Array.isArray(raw) ? raw[0] : raw;
  const n = typeof s === 'number' ? s : (/^-?\d{1,15}$/.test(String(s).trim()) ? Number(s) : NaN);
  if (!Number.isInteger(n)) return null;
  return Math.min(Math.max(n, min), max);
}

/**
 * page/limit/offset from a query string. Never throws: garbage falls back to the defaults and out-of-range values are
 * clamped (limit 1..maxLimit, page >= 1, offset 0..1,000,000), so a request can never ask for 10^9 rows.
 */
export function pageParams(query = {}, { defaultLimit = 50, maxLimit = 100 } = {}) {
  let limit = boundedInt(query.limit ?? query.pageSize ?? query.per_page, defaultLimit, 1, maxLimit);
  if (limit === null) limit = defaultLimit;
  let page = boundedInt(query.page, 1, 1, 100000);
  if (page === null) page = 1;
  let offset = query.offset !== undefined ? boundedInt(query.offset, 0, 0, 1000000) : null;
  if (offset === null) offset = (page - 1) * limit;
  return { page, limit, offset };
}

/** ORDER BY column from a whitelist: sortBy(req.query.sort, { created: 'created_at', title: 't.title' }, 'created_at'). */
export function sortBy(value, whitelist, fallback) {
  const key = Array.isArray(value) ? value[0] : value;
  if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(whitelist, key)) return whitelist[key];
  if (typeof key === 'string' && Object.values(whitelist).includes(key)) return key;
  return fallback;
}

export function sortDir(value, fallback = 'DESC') {
  const s = String(Array.isArray(value) ? value[0] : value || '').toUpperCase();
  return s === 'ASC' || s === 'DESC' ? s : fallback;
}

// ---------------------------------------------------------------------------------------------------------------------
// Database and generic error mapping
// ---------------------------------------------------------------------------------------------------------------------

const PG_CODE_MAP = {
  '22P02': [400, 'One of the values is in the wrong format (for example an id that is not valid).'],
  '22001': [400, 'One of the values is too long.'],
  '22003': [400, 'One of the numbers is out of range.'],
  '22007': [400, 'One of the dates is not valid.'],
  '22008': [400, 'One of the dates is not valid.'],
  '22021': [400, 'Text cannot contain null characters.'],
  '22P05': [400, 'Text cannot contain null characters.'],
  '23502': [400, 'A required value is missing.'],
  '42703': [400, 'One of the fields or columns in the request does not exist.'],
  '23505': [409, 'That already exists.'],
  '23503': [409, 'That refers to something that does not exist, or is still in use.'],
  '23514': [400, 'One of the values is not allowed.'],
  '23P01': [409, 'That conflicts with something that already exists.'],
};

// The same mapping for services that only have the message text (the gateway sees a service's JSON, not its Error object).
const PG_MESSAGE_MAP = [
  [/invalid input syntax for type uuid|invalid input syntax for type (integer|bigint|smallint|numeric|double|boolean)|invalid input value for enum/i, 400, 'One of the values is in the wrong format (for example an id that is not valid).'],
  [/invalid input syntax for type (timestamp|date|time)|date\/time field value out of range|invalid input syntax for type json|invalid input syntax for type interval/i, 400, 'One of the dates is not valid.'],
  [/invalid byte sequence for encoding|unsupported Unicode escape sequence|\\u0000 cannot be converted to text/i, 400, 'Text cannot contain null characters.'],
  [/value too long for type/i, 400, 'One of the values is too long.'],
  [/out of range for type|numeric field overflow/i, 400, 'One of the numbers is out of range.'],
  [/column "[^"]+" does not exist/i, 400, 'One of the fields or columns in the request does not exist.'],
  [/null value in column "?([a-z0-9_]+)"?/i, 400, 'A required value is missing.'],
  [/duplicate key value violates unique constraint/i, 409, 'That already exists.'],
  [/violates foreign key constraint/i, 409, 'That refers to something that does not exist, or is still in use.'],
  [/violates check constraint/i, 400, 'One of the values is not allowed.'],
];

/** { status, message } for a pg error (by SQLSTATE code, falling back to its text), or null when it is not a client mistake. */
export function pgErrorToHttp(err) {
  if (!err) return null;
  const code = typeof err === 'object' ? err.code : null;
  if (code && PG_CODE_MAP[code]) {
    const [status, message] = PG_CODE_MAP[code];
    return { status, message };
  }
  const msg = typeof err === 'string' ? err : err.message;
  if (typeof msg === 'string') {
    for (const [re, status, message] of PG_MESSAGE_MAP) if (re.test(msg)) return { status, message };
  }
  return null;
}

/**
 * For a route's catch block: `if (sendDbError(res, error)) return;` answers 400/409 with a plain message when the database
 * refused the caller's input (bad uuid, value too long, duplicate, null byte ...). Returns false for anything else.
 */
export function sendDbError(res, err) {
  const mapped = pgErrorToHttp(err);
  if (!mapped) return false;
  badRequest(res, mapped.message, undefined, mapped.status);
  return true;
}

/** True when text looks like SQL / stack / driver internals that must never reach a person. */
export function looksInternal(textValue) {
  if (typeof textValue !== 'string') return false;
  return /\bat\s+[\w.<>$/ ]+\s*\(?(\/|file:|[A-Za-z]:\\)[^)\s]*:\d+:\d+|node_modules|\bECONN(REFUSED|RESET)\b|\bENOTFOUND\b|\bETIMEDOUT\b|relation "[^"]+" does not exist|column "[^"]+" (of relation|does not exist)|syntax error at or near|\bpg_[a-z_]+\b|violates (unique|foreign key|check|not-null)|invalid input syntax|invalid byte sequence|value too long for type|duplicate key value|SequelizeDatabaseError|\bTypeError\b|\bReferenceError\b|\bRangeError\b|\bSyntaxError\b|cannot read propert|is not a function|is not defined|\bUnhandledPromise|\bDETAIL:|deadlock detected|terminating connection|too many clients|permission denied for (table|schema|relation)|role "[^"]*" does not exist|database "[^"]*" does not exist/i.test(textValue);
}

const STATUS_TEXT = {
  400: 'Something in the request is not valid. Check what you entered and try again.',
  401: 'Your session has ended. Sign in again to continue.',
  403: 'You do not have permission to do that.',
  404: 'We could not find that.',
  405: 'That action is not supported.',
  409: 'That conflicts with something that already exists.',
  413: 'That is too large to send. Shorten it or remove some content and try again.',
  415: 'That type of content is not supported.',
  422: 'Something in the request is not valid. Check what you entered and try again.',
  429: 'Too many requests. Wait a moment and try again.',
  500: 'Something went wrong on our side. Try again in a moment.',
  502: 'The service is not reachable right now. Try again in a moment.',
  503: 'The service is temporarily unavailable. Try again in a moment.',
  504: 'The service took too long to answer. Try again in a moment.',
};
export const statusText = (status) => STATUS_TEXT[status] || (status >= 500 ? STATUS_TEXT[500] : STATUS_TEXT[400]);

/**
 * Express error-handling middleware (mount LAST, after every route):
 *   - body-parser errors: too large -> 413, bad JSON -> 400, wrong charset/encoding -> 415/400
 *   - pg errors that are the caller's mistake (bad uuid, too long, duplicate, ...) -> 400/409 plain message
 *   - ValidationError -> its message
 *   - everything else -> 500 with a generic message; the detail is logged here, never sent.
 */
export function createErrorHandler({ service = 'service', logger = console } = {}) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ValidationError) return badRequest(res, err.message, err.field, err.status);
    if (err && err.type === 'entity.too.large') return badRequest(res, statusText(413), undefined, 413);
    if (err && err.type === 'entity.parse.failed') return badRequest(res, 'The request body is not valid JSON.', undefined, 400);
    if (err && (err.type === 'encoding.unsupported' || err.type === 'charset.unsupported')) return badRequest(res, statusText(415), undefined, 415);
    if (err && err.type === 'request.aborted') return badRequest(res, 'The request was cancelled before it finished.', undefined, 400);
    if (err && err.type === 'entity.verify.failed') return badRequest(res, statusText(400), undefined, 400);
    const mapped = pgErrorToHttp(err);
    if (mapped) return badRequest(res, mapped.message, undefined, mapped.status);
    const status = err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) logger.error(`[${service}] ${req.method} ${req.path}:`, err && err.stack ? err.stack : err);
    return badRequest(res, status === 500 ? statusText(500) : (err.expose && err.message ? err.message : statusText(status)), undefined, status);
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Unsafe JSON detection (used by the gateway and available to services mounted without it)
// ---------------------------------------------------------------------------------------------------------------------

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype']);
// `constructor` is only dangerous as constructor.prototype; a bare key named constructor is allowed (a field could be called that).
const MAX_DEPTH = 24;
const MAX_NODES = 200000;

/**
 * Returns a plain-language problem string, or null when the value is fine:
 * null bytes in any string or key, __proto__ / constructor.prototype keys, nesting deeper than 24, more than 200k nodes.
 */
export function findUnsafeInput(value) {
  let nodes = 0;
  const walk = (v, depth) => {
    if (++nodes > MAX_NODES) return 'The request contains too many values.';
    if (typeof v === 'string') return v.includes('\u0000') ? 'Text cannot contain null characters.' : null;
    if (v === null || typeof v !== 'object') return null;
    if (depth > MAX_DEPTH) return 'The request is nested too deeply.';
    if (Array.isArray(v)) {
      for (const item of v) { const p = walk(item, depth + 1); if (p) return p; }
      return null;
    }
    for (const key of Object.keys(v)) {
      if (FORBIDDEN_KEYS.has(key)) return 'The request contains a field name that is not allowed.';
      if (key === 'constructor' && v[key] && typeof v[key] === 'object' && !Array.isArray(v[key]) && Object.prototype.hasOwnProperty.call(v[key], 'prototype')) return 'The request contains a field name that is not allowed.';
      if (key.includes('\u0000')) return 'Text cannot contain null characters.';
      const p = walk(v[key], depth + 1);
      if (p) return p;
    }
    return null;
  };
  return walk(value, 0);
}

/** Express middleware: 400 for a body/query that findUnsafeInput rejects. Mount after express.json(). */
export function rejectUnsafeInput(req, res, next) {
  const problem = findUnsafeInput(req.body) || findUnsafeInput(req.query);
  if (problem) return badRequest(res, problem, undefined, 400);
  return next();
}

// ---------------------------------------------------------------------------------------------------------------------
// Safety net at the gateway: error bodies coming back from any service
// ---------------------------------------------------------------------------------------------------------------------

const TEXT_FIELDS = ['error', 'message', 'details', 'detail', 'reason'];
const FRIENDLY_500 = /^(Failed to|Could not|Couldn't|Unable to|Something went wrong|Internal server error|Internal gateway error|[A-Z][A-Za-z ]+ service error$)/;

/**
 * Cleans a service's error response ({ status, body } in, { status, body, changed, original } out) so a person never sees SQL,
 * stack or driver text, whichever service produced it:
 *   - a database complaint that is really the caller's mistake (bad uuid, value too long, duplicate, null byte ...) becomes a
 *     400/409 with a plain message;
 *   - `details` / `detail` / `stack` are removed from every 5xx and every body that carries internals;
 *   - an `error` / `message` that looks like internals is replaced by a generic sentence for the status.
 * The caller logs `original` server side.
 */
export function scrubErrorBody(status, body) {
  if (!(status >= 400) || !body || typeof body !== 'object' || Array.isArray(body)) return { status, body, changed: false };
  const strings = TEXT_FIELDS.map((k) => body[k]).filter((v) => typeof v === 'string');
  const internal = strings.some((v) => looksInternal(v)) || typeof body.stack === 'string' || typeof body.sql === 'string';
  let mapped = null;
  for (const v of strings) { mapped = pgErrorToHttp(v); if (mapped) break; }
  // A plain 500 may carry a raw exception message (error.message). Sentences a developer wrote for people ("Failed to create
  // ticket") are kept; anything else is replaced.
  const rawMessage = status === 500 && !mapped && ['error', 'message'].some((k) => typeof body[k] === 'string' && !FRIENDLY_500.test(body[k]));
  if (!internal && !mapped && !rawMessage && status < 500) return { status, body, changed: false };
  const original = { status, body };
  const clean = { ...body };
  delete clean.stack; delete clean.sql; delete clean.detail;
  if (status >= 500 || internal || mapped) delete clean.details;
  let outStatus = status;
  if (mapped) {
    outStatus = mapped.status;
    clean.error = mapped.message;
    if ('message' in clean) clean.message = mapped.message;
    clean.success = false;
  } else {
    for (const k of ['error', 'message']) {
      if (typeof clean[k] === 'string' && (looksInternal(clean[k]) || (status === 500 && !FRIENDLY_500.test(clean[k])))) clean[k] = statusText(status);
    }
  }
  const changed = JSON.stringify(clean) !== JSON.stringify(body) || outStatus !== status;
  return { status: outStatus, body: clean, changed, original };
}

/**
 * Server-side maximum lengths (characters). They sit above the front end's limits (src/lib/validation.ts LIMITS) so a form
 * that passes in the browser always passes here, and at or below the database column sizes.
 */
export const LIMITS = Object.freeze({
  name: 255,        // names, labels, short titles (varchar(255) columns)
  title: 500,       // ticket / article titles (varchar(500))
  short: 100,       // categories, departments, job titles
  summary: 2000,    // one-paragraph descriptions
  long: 50000,      // descriptions, comments, template bodies, article bodies
  email: 254,
  url: 2048,
  password: 128,
  idList: 500,      // ids in one bulk call
});

/**
 * Paging parameters made safe for every list endpoint at once (the gateway applies this to the query string it forwards):
 * `limit` (also pageSize / per_page / page_size) is capped at `maxLimit`, `page` at 100000, `offset` at 10,000,000.
 * A value that is not a plain positive whole number (abc, -5, 0, 1e9, a repeated or `limit[]=` parameter) is dropped so the
 * service falls back to its own default instead of failing in SQL (negative LIMIT) or loading a whole table.
 * Takes and returns a query string without the leading "?".
 */
export function normalizePagingSearch(search, { maxLimit = 500 } = {}) {
  if (!search || !/(^|&)(limit|pageSize|per_page|page_size|page|offset)(\[\])?(=|&|$)/.test(search)) return search; // nothing to normalise: forward as sent
  const params = new URLSearchParams(search);
  const whole = (v) => (/^\d{1,12}$/.test(v) ? Number(v) : null);
  const apply = (key, { min, cap }) => {
    const values = params.getAll(key);
    if (values.length === 0) return;
    params.delete(key);
    if (values.length !== 1) return;
    const n = whole(values[0]);
    if (n === null || n < min) return;
    params.set(key, String(Math.min(n, cap)));
  };
  for (const key of ['limit', 'pageSize', 'per_page', 'page_size']) apply(key, { min: 1, cap: maxLimit });
  apply('page', { min: 1, cap: 100000 });
  apply('offset', { min: 0, cap: 10000000 });
  for (const key of ['limit[]', 'page[]', 'offset[]', 'pageSize[]']) params.delete(key);
  return params.toString();
}
