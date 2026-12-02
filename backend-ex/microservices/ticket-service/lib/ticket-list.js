/**
 * GET /tickets: validated query parameters and the SQL built from them.
 *
 *   parseTicketListQuery(req.query, { customer })  ->  { error, status } | parsed
 *   buildTicketFilter(parsed, ctx)                 ->  { where, params }      (shared by page, count, stats, ids, csv)
 *   orderByFor(parsed)                              ->  'ORDER BY ...'        (whitelisted expressions only)
 *
 * Every value reaches SQL as a bind parameter; the only text that is spliced into SQL are the constants of this file
 * (sort expressions, status lists). Customers (role viewer) are restricted to the filters they can see the data of.
 *
 * Parameters (all optional; without any the endpoint behaves as before: newest first, 10 per page):
 *   page, limit (max 500), sort, dir        sort: created_at | updated_at | priority | status | due_date | number (id)
 *                                                 | title | category | assignee_name
 *   q / search                              number, title, description, requester, custom field values
 *   status, priority, category              comma separated lists (status / priority are validated enums)
 *   assignee                                comma separated user ids, 'me', 'unassigned'            (staff)
 *   assignee_id, created_by                 one user id (older parameters)
 *   requester                               a user id or an e-mail address                          (staff)
 *   tags                                    comma separated, any of                                  (staff)
 *   created_from/_to, updated_from/_to, due_from/_to   dates; a plain date is a whole day in `tz`
 *   created_within=today|7d|30d, updated_within=1d|7d|30d
 *   overdue, sla_breached, has_attachments  true | false (sla_breached, has_attachments: staff)
 *   tz                                      IANA time zone for plain dates and "today" (default UTC)
 *   include                                 comma list of: total, stats, ids (ids: staff), categories (the categories in use)
 *   format=csv                              download the filtered list as CSV (staff)
 */
import { parseListQuery, likePattern } from '../../../shared/list-query.js';
import { toCsv } from '../../../shared/csv.js';
import { TICKET_STATUSES, TICKET_PRIORITIES } from './input.js';
import { loadFieldRows, displayValue, fieldsForTicket, loadOptionLabels, labelSearchBranches } from './custom-field-values.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CLOSED_STATUSES_SQL = `('resolved', 'closed', 'cancelled')`;

export const MAX_LIST_LIMIT = 500;
export const MAX_IDS = 5000;
export const MAX_CSV_ROWS = 10000;
const MAX_LIST_VALUES = 25;

const first = (v) => (Array.isArray(v) ? v[0] : v);
const present = (v) => v !== undefined && v !== null && String(v).trim() !== '';

/** Sort keys -> column expression. `assignee` needs the assignee join (page query only). Ties break on the id. */
const SORT_EXPR = {
  created_at: 't.created_at',
  updated_at: 't.updated_at',
  // enum order is low < medium < high < critical, which is the semantic order (not alphabetical)
  priority: 't.priority',
  // enum order is open < in_progress < waiting < resolved < closed < cancelled (the order of the status filter)
  status: 't.status',
  due_date: 't.due_date',
  id: 't.id',
  title: 'LOWER(t.title)',
  category: 'LOWER(t.category)',
  assignee_name: 'LOWER(assignee.name)',
};
const SORT_ALIASES = { number: 'id', created: 'created_at', updated: 'updated_at', due: 'due_date', assignee: 'assignee_name' };

/** Filters customers may not use: they would reveal (or are built on) data customers never see. */
const STAFF_ONLY = ['assignee', 'requester', 'tags', 'sla_breached', 'has_attachments'];

function parseBool(value, name) {
  if (!present(value)) return { value: undefined };
  const v = String(first(value)).trim().toLowerCase();
  if (v === 'true' || v === '1') return { value: true };
  if (v === 'false' || v === '0') return { value: false };
  return { error: `Invalid ${name}: use true or false` };
}

function parseCsv(value, name, { max = MAX_LIST_VALUES, maxLength = 100 } = {}) {
  if (!present(value)) return { values: [] };
  const values = [...new Set(String(first(value)).split(',').map((v) => v.trim()).filter(Boolean))];
  if (values.length > max) return { error: `Invalid ${name}: at most ${max} values` };
  if (values.some((v) => v.length > maxLength)) return { error: `Invalid ${name}: a value is too long` };
  return { values };
}

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

const RANGES = [['created_from', 'created_to'], ['updated_from', 'updated_to'], ['due_from', 'due_to']];

/**
 * Validates the query string of GET /tickets. Returns { error, status } (status 400, or 403 for a customer using a
 * staff filter) or the parsed values used by buildTicketFilter().
 */
export function parseTicketListQuery(query = {}, { customer = false } = {}) {
  // the older `assignee_id` / `created_by` parameters and `search` keep working; `sort_by` / `order` are accepted aliases
  const sortKey = first(query.sort ?? query.sort_by);
  const normalized = { ...query };
  if (present(sortKey) && Object.prototype.hasOwnProperty.call(SORT_ALIASES, String(sortKey))) normalized.sort = SORT_ALIASES[String(sortKey)];

  const parsed = parseListQuery(normalized, {
    sorts: SORT_EXPR,
    defaultSort: 'created_at',
    defaultDir: 'desc',
    defaultLimit: 10,
    maxLimit: MAX_LIST_LIMIT,
    enums: {
      status: TICKET_STATUSES,
      priority: TICKET_PRIORITIES,
      created_within: ['today', '7d', '30d'],
      updated_within: ['1d', '7d', '30d'],
      include: ['total', 'stats', 'ids', 'categories'],
      format: ['csv'],
    },
    uuids: ['assignee_id', 'created_by'],
    dates: RANGES.flat(),
  });
  if (parsed.error) {
    // the shared helper's message for a bad sort lists internal keys: make it list the public ones
    if (/^Invalid sort/.test(parsed.error)) return { error: `Invalid sort: use one of ${Object.keys(SORT_ALIASES).concat(Object.keys(SORT_EXPR)).join(', ')}`, status: 400 };
    return { error: parsed.error, status: 400 };
  }
  const f = parsed.filters;

  for (const [from, to] of RANGES) {
    if (f[from] && f[to] && Date.parse(f[from]) > Date.parse(f[to])) return { error: `The start date (${from}) must be before the end date (${to})`, status: 400 };
  }
  for (const name of ['created_within', 'updated_within', 'format']) {
    if (f[name]) f[name] = f[name][0];
  }

  let tz = 'UTC';
  if (present(query.tz)) {
    tz = String(first(query.tz)).trim();
    if (tz.length > 64 || !validTimeZone(tz)) return { error: 'Invalid tz: use an IANA time zone such as Europe/Berlin', status: 400 };
  }

  const category = parseCsv(query.category, 'category');
  if (category.error) return { error: category.error, status: 400 };
  const tags = parseCsv(query.tags, 'tags', { maxLength: 50 });
  if (tags.error) return { error: tags.error, status: 400 };
  const assignee = parseCsv(query.assignee, 'assignee');
  if (assignee.error) return { error: assignee.error, status: 400 };
  if (assignee.values.some((v) => v !== 'me' && v !== 'unassigned' && !UUID_RE.test(v))) {
    return { error: 'Invalid assignee: use user ids, me or unassigned', status: 400 };
  }

  let requester = null;
  if (present(query.requester)) {
    const v = String(first(query.requester)).trim();
    if (UUID_RE.test(v)) requester = { id: v };
    else if (EMAIL_RE.test(v) && v.length <= 320) requester = { email: v.toLowerCase() };
    else return { error: 'Invalid requester: use a user id or an e-mail address', status: 400 };
  }

  const bools = {};
  for (const name of ['overdue', 'sla_breached', 'has_attachments']) {
    const b = parseBool(query[name], name);
    if (b.error) return { error: b.error, status: 400 };
    if (b.value !== undefined) bools[name] = b.value;
  }

  const include = new Set(f.include || []);
  const wants = {
    assignee: assignee.values.length > 0, requester: Boolean(requester), tags: tags.values.length > 0,
    sla_breached: 'sla_breached' in bools, has_attachments: 'has_attachments' in bools,
  };
  if (customer) {
    const denied = STAFF_ONLY.find((name) => wants[name]) || (include.has('ids') ? 'include=ids' : null) || (f.format ? 'format' : null);
    if (denied) return { error: `The ${denied} option is only available to support staff`, status: 403 };
  }

  return {
    page: parsed.page, limit: parsed.limit, offset: parsed.offset, q: parsed.q, sort: parsed.sort, dir: parsed.dir,
    status: f.status || [], priority: f.priority || [], category: category.values, tags: tags.values,
    assignee: assignee.values, assigneeId: f.assignee_id || null, createdBy: f.created_by || null, requester,
    ranges: Object.fromEntries(RANGES.flat().filter((n) => f[n]).map((n) => [n, f[n]])),
    createdWithin: f.created_within || null, updatedWithin: f.updated_within || null,
    overdue: bools.overdue, slaBreached: bools.sla_breached, hasAttachments: bools.has_attachments,
    tz, include, csv: f.format === 'csv',
  };
}

/** ORDER BY clause for the parsed sort (whitelisted expression, direction normalised, ids break ties, no NULLs first). */
export function orderByFor(parsed) {
  const expr = SORT_EXPR[parsed.sort] || SORT_EXPR.created_at;
  const dir = parsed.dir === 'asc' ? 'ASC' : 'DESC';
  const tie = expr === 't.id' ? '' : `, t.id ${dir}`;
  return `ORDER BY ${expr} ${dir} NULLS LAST${tie}`;
}

/** The sort refers to the assignee join: the count / stats queries do not have it and never sort. */
export const sortNeedsAssigneeJoin = (parsed) => parsed.sort === 'assignee_name';

/**
 * WHERE clause (without the word WHERE) and its bind values.
 * ctx: { tenantId, userId, customer, owner(startIndex) -> { sql, params } (customers), requesterColumns (bool),
 *        ownerSearchable fields... }
 */
export function buildTicketFilter(parsed, ctx) {
  const params = [ctx.tenantId];
  const where = ['t.tenant_id = $1'];
  const add = (value) => { params.push(value); return `$${params.length}`; };

  if (ctx.customer) {
    const owner = ctx.owner(params.length + 1);
    where.push(owner.sql);
    params.push(...owner.params);
  }

  if (parsed.status.length) where.push(`t.status = ANY(${add(parsed.status)}::ticket_status[])`);
  if (parsed.priority.length) where.push(`t.priority = ANY(${add(parsed.priority)}::ticket_priority[])`);
  if (parsed.category.length) where.push(`t.category = ANY(${add(parsed.category)}::text[])`);

  if (parsed.assignee.length) {
    const parts = [];
    const ids = parsed.assignee.filter((v) => v !== 'me' && v !== 'unassigned');
    if (parsed.assignee.includes('me') && ctx.userId) ids.push(ctx.userId);
    if (ids.length) parts.push(`t.assigned_to = ANY(${add([...new Set(ids)])}::uuid[])`);
    if (parsed.assignee.includes('unassigned')) parts.push('t.assigned_to IS NULL');
    // "me" without a user id matches nothing rather than everything
    where.push(parts.length ? `(${parts.join(' OR ')})` : 'FALSE');
  }
  if (parsed.assigneeId) where.push(`t.assigned_to = ${add(parsed.assigneeId)}`);
  if (parsed.createdBy) where.push(`t.created_by = ${add(parsed.createdBy)}`);

  if (parsed.requester?.id) {
    where.push(`t.created_by = ${add(parsed.requester.id)}`);
  } else if (parsed.requester?.email) {
    const p = add(parsed.requester.email);
    where.push(`(${ctx.requesterColumns ? `lower(t.requester_email) = ${p} OR ` : ''}EXISTS (SELECT 1 FROM users rq WHERE rq.id = t.created_by AND lower(rq.email) = ${p}))`);
  }

  if (parsed.tags.length) where.push(`t.tags && ${add(parsed.tags)}::text[]`);

  if (parsed.q) {
    const p = add(likePattern(parsed.q));
    // customers only search custom fields they may see
    const customerOnly = ctx.customer ? ` AND COALESCE(d.field_config->>'visibility', '') <> 'staff'` : '';
    const requester = ctx.requesterColumns ? ` OR s.requester_name ILIKE ${p} OR s.requester_email ILIKE ${p}` : '';
    // One UNION of independently indexable branches (trigram indexes, migration 450) instead of an OR that forces a scan of every ticket
    where.push(`t.id IN (
      SELECT s.id FROM tickets s WHERE s.tenant_id = $1 AND (s.id ILIKE ${p} OR s.title ILIKE ${p} OR s.description ILIKE ${p}${requester})
      UNION SELECT s.id FROM users cr JOIN tickets s ON s.created_by = cr.id WHERE s.tenant_id = $1 AND cr.name ILIKE ${p}
      UNION SELECT v.ticket_id FROM custom_field_values v JOIN custom_field_definitions d ON d.id = v.field_id
             WHERE v.tenant_id = $1 AND COALESCE(d.field_config->>'isActive', 'true') <> 'false'${customerOnly} AND v.value ILIKE ${p}${labelSearchBranches(p, customerOnly)})`);
  }

  // dates: a plain date is a whole day of `tz`, anything with a time is that instant
  let tzParam = null;
  const zone = () => { if (!tzParam) tzParam = add(parsed.tz); return tzParam; };
  const column = { created: 't.created_at', updated: 't.updated_at', due: 't.due_date' };
  for (const [name, value] of Object.entries(parsed.ranges)) {
    const [field, edge] = name.split('_');
    const col = column[field];
    const p = add(value);
    if (DATE_ONLY_RE.test(value)) {
      where.push(edge === 'from'
        ? `${col} >= (${p}::date)::timestamp AT TIME ZONE ${zone()}`
        : `${col} < (${p}::date + 1)::timestamp AT TIME ZONE ${zone()}`);
    } else {
      where.push(`${col} ${edge === 'from' ? '>=' : '<='} ${p}::timestamptz`);
    }
  }
  const within = (col, value) => {
    if (value === 'today') return `${col} >= (date_trunc('day', now() AT TIME ZONE ${zone()}) AT TIME ZONE ${zone()})`;
    const days = { '1d': 1, '7d': 7, '30d': 30 }[value];
    return `${col} >= now() - interval '${days} days'`;
  };
  if (parsed.createdWithin) where.push(within('t.created_at', parsed.createdWithin));
  if (parsed.updatedWithin) where.push(within('t.updated_at', parsed.updatedWithin));

  const overdueSql = `(t.due_date < now() AND t.status NOT IN ${CLOSED_STATUSES_SQL})`;
  if (parsed.overdue !== undefined) where.push(parsed.overdue ? overdueSql : `NOT COALESCE(${overdueSql}, FALSE)`);
  if (parsed.slaBreached !== undefined) where.push(parsed.slaBreached ? 'COALESCE(t.sla_breached, FALSE)' : 'NOT COALESCE(t.sla_breached, FALSE)');
  if (parsed.hasAttachments !== undefined) {
    const exists = 'EXISTS (SELECT 1 FROM ticket_attachments ta WHERE ta.ticket_id = t.id AND ta.tenant_id = t.tenant_id)';
    where.push(parsed.hasAttachments ? exists : `NOT ${exists}`);
  }

  return { where: where.join(' AND '), params };
}

/** One query for the counts of the whole filtered set: total, per status, per priority, overdue, SLA breached. */
export function statsSql(where) {
  const statuses = TICKET_STATUSES.map((s) => `count(*) FILTER (WHERE t.status = '${s}')::int AS s_${s}`);
  const priorities = TICKET_PRIORITIES.map((p) => `count(*) FILTER (WHERE t.priority = '${p}')::int AS p_${p}`);
  return `SELECT count(*)::int AS total, ${statuses.join(', ')}, ${priorities.join(', ')},
      count(*) FILTER (WHERE t.due_date < now() AND t.status NOT IN ${CLOSED_STATUSES_SQL})::int AS overdue,
      count(*) FILTER (WHERE COALESCE(t.sla_breached, FALSE))::int AS sla_breached
    FROM tickets t WHERE ${where}`;
}

export function statsFromRow(row, { customer = false } = {}) {
  const stats = {
    total: row.total,
    byStatus: Object.fromEntries(TICKET_STATUSES.map((s) => [s, row[`s_${s}`]])),
    byPriority: Object.fromEntries(TICKET_PRIORITIES.map((p) => [p, row[`p_${p}`]])),
    overdue: row.overdue,
    highPriority: row.p_high + row.p_critical,
  };
  if (!customer) stats.slaBreached = row.sla_breached; // customers never see SLA data
  return stats;
}

/**
 * CSV of tickets (rows carry assigned_to_email / created_by_email): the fixed columns plus one column per active
 * custom field. Used by the "export matching tickets" download and by POST /tickets/bulk/export.
 */
export async function ticketsToCsv(pool, tenantId, rows) {
  const exportFields = (await loadFieldRows(pool, tenantId)).filter((f) => fieldsForTicket([f], f.category || '').length > 0);
  const valueRows = exportFields.length && rows.length
    ? (await pool.query('SELECT ticket_id, field_id, value FROM custom_field_values WHERE tenant_id = $1 AND ticket_id = ANY($2::text[])', [tenantId, rows.map((t) => t.id)])).rows
    : [];
  const valueOf = new Map(valueRows.map((v) => [`${v.ticket_id}|${v.field_id}`, v.value]));
  // dropdowns fed by a data source: the file shows the label people see, not the stored value
  const optionLabels = await loadOptionLabels(pool, tenantId, exportFields);
  const headers = [
    'ID', 'Title', 'Description', 'Status', 'Priority', 'Category',
    'Assigned To', 'Created By', 'Created At', 'Updated At',
    ...exportFields.map((f) => f.name),
  ];
  return toCsv(headers, rows.map((ticket) => [
    ticket.id, ticket.title, ticket.description, ticket.status, ticket.priority, ticket.category,
    ticket.assigned_to_email, ticket.created_by_email, ticket.created_at, ticket.updated_at,
    ...exportFields.map((f) => displayValue(f.field_type, valueOf.get(`${ticket.id}|${f.id}`) ?? null, optionLabels.get(f.id)?.labels)),
  ]));
}
