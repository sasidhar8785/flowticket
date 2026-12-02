/**
 * Validation of the query string of a list endpoint: page / limit / q / sort / dir plus a whitelist of
 * enum, uuid and date filters. A bad value yields { error } (answer 400) instead of reaching SQL.
 *
 *   const parsed = parseListQuery(req.query, {
 *     sorts: { name: 'LOWER(u.name)', created_at: 'u.created_at' }, defaultSort: 'created_at',
 *     enums: { status: ['active', 'inactive'] }, uuids: ['user_id'], dates: ['from', 'to'],
 *   });
 *   if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
 *   const { page, limit, offset, q, orderBy, filters } = parsed;
 *
 * Enum filters accept one value or a comma separated list (returned as an array).
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

const present = (value) => value !== undefined && value !== null && String(value) !== '';
const first = (value) => (Array.isArray(value) ? value[0] : value);

export function parseListQuery(query = {}, options = {}) {
  const {
    sorts = {}, defaultSort, defaultDir = 'desc', defaultLimit = 25, maxLimit = 200,
    enums = {}, uuids = [], dates = [], maxQueryLength = 200,
  } = options;

  for (const name of ['page', 'limit', 'offset']) {
    const raw = first(query[name]);
    if (present(raw) && !/^\d+$/.test(String(raw))) return { error: `Invalid ${name}: use a whole number` };
  }
  const limit = Math.min(Math.max(parseInt(first(query.limit), 10) || defaultLimit, 1), maxLimit);
  let page = Math.max(parseInt(first(query.page), 10) || 1, 1);
  let offset = (page - 1) * limit;
  if (present(query.offset) && !present(query.page)) {
    offset = parseInt(first(query.offset), 10);
    page = Math.floor(offset / limit) + 1;
  }

  const sortKey = first(query.sort ?? query.sort_by);
  if (present(sortKey) && !Object.prototype.hasOwnProperty.call(sorts, String(sortKey))) {
    return { error: `Invalid sort: use one of ${Object.keys(sorts).join(', ')}` };
  }
  const rawDir = first(query.dir ?? query.sort_order ?? query.order);
  if (present(rawDir) && !['asc', 'desc'].includes(String(rawDir).toLowerCase())) return { error: 'Invalid dir: use asc or desc' };
  const sort = present(sortKey) ? String(sortKey) : defaultSort;
  const dir = present(rawDir) ? String(rawDir).toLowerCase() : defaultDir;
  const orderBy = sort && sorts[sort] ? `${sorts[sort]} ${dir === 'asc' ? 'ASC' : 'DESC'}` : null;

  const filters = {};
  for (const [name, allowed] of Object.entries(enums)) {
    const raw = first(query[name]);
    if (!present(raw)) continue;
    const values = String(raw).split(',').map((v) => v.trim()).filter(Boolean);
    const unknown = values.find((v) => !allowed.includes(v));
    if (unknown !== undefined) return { error: `Invalid ${name}: use ${allowed.join(', ')}` };
    filters[name] = values;
  }
  for (const name of uuids) {
    const raw = first(query[name]);
    if (!present(raw)) continue;
    if (!UUID_RE.test(String(raw))) return { error: `Invalid ${name}` };
    filters[name] = String(raw);
  }
  for (const name of dates) {
    const raw = first(query[name]);
    if (!present(raw)) continue;
    if (!DATE_RE.test(String(raw)) || Number.isNaN(Date.parse(String(raw)))) return { error: `Invalid ${name}: use a date such as 2026-01-31` };
    filters[name] = String(raw);
  }
  if (filters.from && filters.to && Date.parse(filters.from) > Date.parse(filters.to)) return { error: 'The start date must be before the end date' };

  const q = String(first(query.q ?? query.search) ?? '').trim().slice(0, maxQueryLength);
  return { page, limit, offset, q, sort, dir, orderBy, filters };
}

/** ILIKE pattern for a user supplied search text (%, _ and \ are matched literally). */
export const likePattern = (text) => `%${String(text).replace(/[\\%_]/g, '\\$&')}%`;
