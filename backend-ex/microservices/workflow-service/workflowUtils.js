/**
 * Pure helpers shared by the workflow engine: context lookup, {{placeholder}} templating,
 * condition operators, a small SAFE expression evaluator (no eval) and duration parsing.
 */

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Read `a.b.c` from an object; returns undefined for missing paths and never walks prototypes. */
export function getPath(obj, path) {
  if (obj === undefined || obj === null || typeof path !== 'string' || path === '') return undefined;
  let value = obj;
  for (const part of path.split('.')) {
    if (UNSAFE_KEYS.has(part)) return undefined;
    if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, part)) {
      value = value[part];
    } else {
      return undefined;
    }
  }
  return value;
}

const FIELD_ALIASES = {
  assignee: 'assigned_to',
  assignee_id: 'assigned_to',
  assigneeId: 'assigned_to',
  reporter: 'created_by',
  created_date: 'created_at',
  updated_date: 'updated_at'
};

/**
 * Resolve a field referenced by a condition / template. Order: explicit context path
 * (`ticket.priority`, `loop.index`), loop/workflow variables, then ticket columns
 * (`priority` -> context.ticket.priority), including `custom_field.<key>`.
 */
export function resolveField(context, field) {
  if (typeof field !== 'string' || field === '') return undefined;
  const direct = getPath(context, field);
  if (direct !== undefined) return direct;
  const fromVars = getPath(context?.vars, field);
  if (fromVars !== undefined) return fromVars;
  const ticket = context?.ticket;
  if (ticket && typeof ticket === 'object') {
    if (field.startsWith('custom_field.') || field.startsWith('customFields.')) {
      const key = field.slice(field.indexOf('.') + 1);
      const fromCustom = getPath(ticket.custom_fields, key) ?? getPath(ticket.customFields, key);
      if (fromCustom !== undefined) return fromCustom;
    }
    const fromTicket = getPath(ticket, field);
    if (fromTicket !== undefined) return fromTicket;
    const alias = FIELD_ALIASES[field];
    if (alias) return getPath(ticket, alias);
  }
  return undefined;
}

function stringifyForTemplate(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Replace `{{path}}` tokens in a string. Unknown tokens are left as-is. Non-strings pass through. */
export function replacePlaceholders(text, context) {
  if (typeof text !== 'string' || text === '') return text;
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (match, field) => {
    const value = resolveField(context, field.trim());
    return value !== undefined ? stringifyForTemplate(value) : match;
  });
}

/** Apply replacePlaceholders to every string inside a JSON-like value. */
export function deepReplacePlaceholders(value, context) {
  if (typeof value === 'string') return replacePlaceholders(value, context);
  if (Array.isArray(value)) return value.map((v) => deepReplacePlaceholders(v, context));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (UNSAFE_KEYS.has(k)) continue;
      out[k] = deepReplacePlaceholders(v, context);
    }
    return out;
  }
  return value;
}

function isEmpty(v) {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

function looseEquals(a, b) {
  if (a === b) return true;
  if (isEmpty(a) && isEmpty(b)) return true;
  if (a === undefined || a === null || b === undefined || b === null) return false;
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  const na = Number(a);
  const nb = Number(b);
  if (String(a).trim() !== '' && String(b).trim() !== '' && !Number.isNaN(na) && !Number.isNaN(nb)) return na === nb;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function toList(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim().toLowerCase());
  return String(value ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/**
 * Evaluate one comparison. Throws on an unknown operator so a misconfigured
 * condition fails the node instead of silently taking the "false" branch.
 */
export function compareValues(actual, operator, expected) {
  switch (operator) {
    case 'equals':
    case '==':
    case '===':
      return looseEquals(actual, expected);
    case 'not_equals':
    case '!=':
    case '!==':
      return !looseEquals(actual, expected);
    case 'contains':
      if (Array.isArray(actual)) return actual.some((v) => looseEquals(v, expected));
      return String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase());
    case 'not_contains':
      if (Array.isArray(actual)) return !actual.some((v) => looseEquals(v, expected));
      return !String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase());
    case 'between': {
      // "10,20" or "10-20" (numbers or ISO dates), bounds included
      const parts = String(expected ?? '').split(/\s*(?:,|\.\.|\bto\b)\s*/);
      if (parts.length !== 2) throw new Error('Between needs two values separated by a comma, for example 1,5');
      const asNum = (v) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : Date.parse(v));
      const [lo, hi, x] = [asNum(parts[0]), asNum(parts[1]), asNum(actual)];
      return Number.isFinite(lo) && Number.isFinite(hi) && Number.isFinite(x) && x >= Math.min(lo, hi) && x <= Math.max(lo, hi);
    }
    case 'greater_than':
    case '>':
      return Number(actual) > Number(expected);
    case 'less_than':
    case '<':
      return Number(actual) < Number(expected);
    case 'greater_or_equal':
    case 'greater_than_or_equal':
    case 'gte':
    case '>=':
      return Number(actual) >= Number(expected);
    case 'less_or_equal':
    case 'less_than_or_equal':
    case 'lte':
    case '<=':
      return Number(actual) <= Number(expected);
    case 'is_empty':
      return isEmpty(actual);
    case 'is_not_empty':
      return !isEmpty(actual);
    case 'starts_with':
      return String(actual ?? '').toLowerCase().startsWith(String(expected ?? '').toLowerCase());
    case 'ends_with':
      return String(actual ?? '').toLowerCase().endsWith(String(expected ?? '').toLowerCase());
    case 'matches_regex': {
      const pattern = String(expected ?? '');
      if (pattern.length > 200) throw new Error('Regex pattern too long (max 200 characters)');
      try {
        return new RegExp(pattern, 'i').test(String(actual ?? ''));
      } catch {
        throw new Error(`Invalid regular expression: ${pattern}`);
      }
    }
    case 'in':
    case 'in_list':
      return toList(expected).includes(String(actual ?? '').trim().toLowerCase());
    case 'not_in':
    case 'not_in_list':
      return !toList(expected).includes(String(actual ?? '').trim().toLowerCase());
    default:
      throw new Error(`Unknown operator: ${operator}`);
  }
}

function parseOperand(token, context, bareWordIsLiteral = false) {
  const t = token.trim();
  if (t === '') return undefined;
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0]) {
    const inner = t.slice(1, -1);
    return t[0] === '"' ? inner.replace(/\\(["\\])/g, '$1') : inner;
  }
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t === 'null') return null;
  const resolved = resolveField(context, t);
  // right-hand side: `status == open` / `tags contains vip` compare against the bare word
  return resolved === undefined && bareWordIsLiteral && /^[A-Za-z0-9_.@-]+$/.test(t) ? t : resolved;
}

/** Find `needle` (case sensitive) outside quoted strings; returns index or -1. Handles backslash escapes. */
function indexOutsideQuotes(text, needle, from = 0) {
  let quote = null;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (text.startsWith(needle, i)) {
      return i;
    }
  }
  return -1;
}

function splitOutsideQuotes(text, sep) {
  const parts = [];
  let rest = text;
  for (;;) {
    const i = indexOutsideQuotes(rest, sep);
    if (i === -1) { parts.push(rest); return parts; }
    parts.push(rest.slice(0, i));
    rest = rest.slice(i + sep.length);
  }
}

const SYMBOL_OPS = ['===', '!==', '==', '!=', '>=', '<=', '>', '<'];
const WORD_OPS = ['contains', 'starts_with', 'ends_with', 'in_list'];

/** Split `left OP right` at the first operator that is outside quotes. */
function splitClause(clause) {
  let best = null;
  for (const op of SYMBOL_OPS) {
    const i = indexOutsideQuotes(clause, op);
    // prefer the earliest position; at equal position the longer operator (listed first) wins
    if (i > 0 && (!best || i < best.i)) best = { i, op };
  }
  for (const op of WORD_OPS) {
    const i = indexOutsideQuotes(clause, ` ${op} `);
    if (i > 0 && (!best || i < best.i)) best = { i: i + 1, op };
  }
  if (!best) return null;
  return { left: clause.slice(0, best.i), op: best.op, right: clause.slice(best.i + best.op.length) };
}

/**
 * Evaluate a boolean expression such as `ticket.priority == "high" && loop.index < 3`.
 * Supports ==, !=, <, >, <=, >=, contains, starts_with, ends_with, in_list, && and ||
 * (|| binds weaker than &&). No parentheses, no arbitrary code. {{path}} values are inserted as quoted
 * literals and operators are only recognised outside quotes, so ticket content cannot alter the logic.
 */
export function evaluateExpression(expression, context) {
  const literal = (field) => {
    const v = resolveField(context, field.trim());
    if (v === undefined) return null;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    return JSON.stringify(typeof v === 'object' ? JSON.stringify(v) : String(v));
  };
  const source = String(expression ?? '')
    .replace(/(["'])\{\{\s*([^}]+?)\s*\}\}\1/g, (m, _q, f) => literal(f) ?? m)
    .replace(/\{\{\s*([^}]+?)\s*\}\}/g, (m, f) => literal(f) ?? m)
    .trim();
  if (source === '') throw new Error('Empty condition expression');
  if (source.length > 2000) throw new Error('Condition expression too long');

  const evalClause = (clause) => {
    let c = clause.trim();
    let negate = false;
    if (c.startsWith('!') && !c.startsWith('!=')) { negate = true; c = c.slice(1).trim(); }
    const parts = splitClause(c);
    let result;
    if (parts) {
      result = compareValues(parseOperand(parts.left, context), parts.op, parseOperand(parts.right, context, true));
    } else {
      const v = parseOperand(c, context);
      result = Boolean(v) && v !== 'false' && v !== 0;
    }
    return negate ? !result : result;
  };

  return splitOutsideQuotes(source, '||').some((orPart) => splitOutsideQuotes(orPart, '&&').every(evalClause));
}

const UNIT_MS = {
  ms: 1,
  millisecond: 1, milliseconds: 1,
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000,
  d: 86_400_000, day: 86_400_000, days: 86_400_000,
  w: 604_800_000, week: 604_800_000, weeks: 604_800_000
};

/** Convert `{duration, unit}` or a string like "24h" / "30 minutes" to milliseconds. Returns null if unparseable. */
export function parseDurationMs({ duration, unit, value, defaultUnit = 'ms' } = {}) {
  if (duration !== undefined && duration !== null && duration !== '' && !Number.isNaN(Number(duration))) {
    const mult = UNIT_MS[String(unit || defaultUnit).toLowerCase()];
    if (!mult) return null;
    return Number(duration) * mult;
  }
  if (value !== undefined && value !== null && value !== '') {
    if (typeof value === 'number') return value * UNIT_MS[defaultUnit];
    const m = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]*)\s*$/.exec(String(value));
    if (!m) return null;
    const mult = UNIT_MS[(m[2] || defaultUnit).toLowerCase()];
    return mult ? Number(m[1]) * mult : null;
  }
  return null;
}

/**
 * Does an update-style trigger type apply to the fields a ticket_updated event changed?
 * ticket_updated fires for any update; the others only for their own change. Bulk updates carry the same
 * `changes` object as single updates, so they trigger workflows the same way.
 */
export function updateTriggerApplies(triggerType, changes = {}) {
  const type = String(triggerType || '').replace(/-/g, '_');
  const c = changes || {};
  switch (type) {
    case 'status_changed': return c.status !== undefined;
    case 'priority_changed': return c.priority !== undefined;
    case 'user_assigned':
    case 'ticket_assigned': return c.assigned_to !== undefined && c.assigned_to !== null;
    case 'ticket_closed': return c.status === 'closed';
    case 'ticket_resolved': return c.status === 'resolved';
    default: return true; // ticket_updated: any update
  }
}

/**
 * The trigger type of a stored workflow definition: the `triggerType` the builders write at the top level, otherwise the
 * one chosen on the trigger node. Underscores, never dashes ("ticket-created" is "ticket_created"). '' = manual.
 */
export function definitionTriggerType(definition) {
  let def = definition;
  if (typeof def === 'string') { try { def = JSON.parse(def); } catch { def = null; } }
  if (!def || typeof def !== 'object') return '';
  const node = Array.isArray(def.nodes) ? def.nodes.find((n) => n?.type === 'trigger') : null;
  const raw = def.triggerType || node?.data?.config?.triggerType || node?.data?.triggerType || '';
  return String(raw).trim().replace(/-/g, '_');
}

/** Rows of workflows ({ definition }) whose trigger type is one of `types`. */
export function workflowsStartedBy(rows, types) {
  return (rows || [])
    .map((row) => ({ ...row, definition: typeof row.definition === 'string' ? (() => { try { return JSON.parse(row.definition); } catch { return {}; } })() : row.definition }))
    .filter((row) => types.includes(definitionTriggerType(row.definition)));
}

/** Types that start a workflow when a ticket is created / updated (the same set the event handlers use). */
export const TICKET_CREATED_TRIGGERS = ['ticket_created'];
export const TICKET_UPDATE_TRIGGERS = ['ticket_updated', 'status_changed', 'priority_changed', 'user_assigned', 'ticket_assigned', 'ticket_closed', 'ticket_resolved'];

/**
 * Custom field values of a ticket as conditions and templates read them (`custom_field.<key>`): rows of
 * { name, field_type, value } from custom_field_values joined with the definitions. The key is the field name in lower case with
 * underscores (what the workflow designer offers) and the exact name; numbers and yes/no values are typed, multi-select
 * values are lists.
 */
export function customFieldMapFromRows(rows) {
  const out = {};
  for (const r of rows || []) {
    let value = r.value;
    if (r.field_type === 'number' && value !== null && value !== '' && Number.isFinite(Number(value))) value = Number(value);
    else if (r.field_type === 'boolean') value = String(value).toLowerCase() === 'true';
    else if (r.field_type === 'multi_select') {
      try { const parsed = JSON.parse(value); value = Array.isArray(parsed) ? parsed : [String(value)]; } catch { value = value ? [String(value)] : []; }
    }
    out[String(r.name).toLowerCase().replace(/\s+/g, '_')] = value;
    out[r.name] = value;
  }
  return out;
}
