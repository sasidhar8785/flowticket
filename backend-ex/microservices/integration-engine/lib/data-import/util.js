/**
 * Value normalisation shared by every importable entity. All helpers are pure; they throw RowError with a message that
 * is shown to the administrator next to the row, so messages say what is wrong and what is accepted.
 */

export class RowError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = 'RowError';
    this.field = field;
  }
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Trimmed string or null. Numbers and booleans are stringified; objects are rejected. */
export function text(value, { max = 1000, field = null, required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new RowError(`${field || 'value'} is required`, field);
    return null;
  }
  if (typeof value === 'object') throw new RowError(`${field || 'value'} must be text`, field);
  const s = String(value).trim();
  if (s === '') {
    if (required) throw new RowError(`${field || 'value'} is required`, field);
    return null;
  }
  if (s.length > max) throw new RowError(`${field || 'value'} is longer than ${max} characters`, field);
  return s;
}

export function email(value, { field = 'email', required = false } = {}) {
  const s = text(value, { max: 254, field, required });
  if (s === null) return null;
  // "Jane Doe <jane@x.com>" is common in exports from mail systems.
  const angle = /<([^>]+)>/.exec(s);
  const candidate = (angle ? angle[1] : s).trim().toLowerCase();
  if (!EMAIL_RE.test(candidate)) throw new RowError(`${field} "${s.slice(0, 60)}" is not a valid email address`, field);
  return candidate;
}

const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'x', 'on', 'active', 'enabled', 'internal', 'private']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0', 'off', 'inactive', 'disabled', 'public', 'external']);

export function bool(value, { field = 'value', fallback = null } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  if (typeof value === 'boolean') return value;
  const s = String(value).trim().toLowerCase();
  if (TRUE_WORDS.has(s)) return true;
  if (FALSE_WORDS.has(s)) return false;
  throw new RowError(`${field} "${String(value).slice(0, 30)}" is not yes/no`, field);
}

/**
 * Dates: ISO 8601, YYYY-MM-DD, YYYY/MM/DD, and slash dates. 12/31/2024 (month first) and 31/12/2024 (day first,
 * detected because 31 cannot be a month) are accepted; an ambiguous 03/04/2024 is read month first and documented in
 * the field help. Returns an ISO string or null.
 */
export function date(value, { field = 'date' } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? bad() : value.toISOString();
  const s = String(value).trim();
  let d = null;
  const slash = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (slash && !/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    let [, a, b, c, hh = '0', mm = '0', ss = '0'] = slash;
    let year;
    let month;
    let day;
    if (a.length === 4) {
      year = +a; month = +b; day = +c;
    } else {
      year = +c;
      if (c.length === 2) year += 2000;
      if (+a > 12) { day = +a; month = +b; } else { month = +a; day = +b; }
    }
    if (month < 1 || month > 12 || day < 1 || day > 31) bad();
    d = new Date(Date.UTC(year, month - 1, day, +hh, +mm, +ss));
    if (d.getUTCMonth() !== month - 1) bad();
  } else {
    d = new Date(s);
  }
  if (Number.isNaN(d.getTime())) bad();
  const year = d.getUTCFullYear();
  if (year < 1970 || year > 2100) bad();
  return d.toISOString();

  function bad() {
    throw new RowError(`${field} "${s.slice(0, 40)}" is not a date (use 2024-12-31 or 2024-12-31T09:30:00Z)`, field);
  }
}

/** Comma, semicolon or pipe separated list (or an array). */
export function list(value, { max = 20, itemMax = 50 } = {}) {
  if (value === undefined || value === null || value === '') return [];
  const items = Array.isArray(value) ? value : String(value).split(/[,;|]/);
  const out = [];
  for (const item of items) {
    const s = String(item).trim();
    if (s && !out.includes(s)) out.push(s.slice(0, itemMax));
  }
  return out.slice(0, max);
}

/**
 * Maps free-form vocabulary onto an allowed set. `synonyms` maps lower-cased words to allowed values.
 */
export function pick(value, { allowed, synonyms = {}, field = 'value', fallback = null }) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const s = String(value).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (allowed.includes(s)) return s;
  const spaced = String(value).trim().toLowerCase();
  if (synonyms[spaced] !== undefined) return synonyms[spaced];
  if (synonyms[s] !== undefined) return synonyms[s];
  throw new RowError(`${field} "${String(value).slice(0, 40)}" is not recognised (use ${allowed.join(', ')})`, field);
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Public (function-free) description of an entity for the UI. */
export function describeEntity(entity) {
  return {
    id: entity.id,
    label: entity.label,
    description: entity.description,
    idempotency: entity.idempotency,
    options: entity.options || [],
    fields: entity.fields.map((f) => ({
      key: f.key,
      label: f.label,
      required: Boolean(f.required),
      description: f.description || '',
      example: f.example ?? '',
      aliases: f.aliases || [],
      values: f.values || undefined
    })),
    exportable: Boolean(entity.exportPage)
  };
}

/** Simple normaliser of header names: "Ticket ID" / "ticket_id" / "TicketId" all become "ticketid". */
export const headerKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
