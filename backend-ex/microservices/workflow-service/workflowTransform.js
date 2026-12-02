/**
 * Declarative data transforms for the `data_transform` workflow action.
 *
 * Pure and safe by construction: there is no eval, no Function and no regular-expression built from user input.
 * A transform reads values from the execution context with JSONPath-ish paths (`ticket.title`, `payload.items[0].name`,
 * `$.vars.total`), combines them with a fixed set of operations and writes ONE result to a workflow variable
 * (`vars.<targetVariable>`), where later nodes read it as {{targetVariable}}.
 *
 *   extract    value of sourceField                                (default value optional)
 *   format     text template with {{path | filter | filter:arg}}   (upper, lower, trim, title, truncate:N, default:X,
 *                                                                  date, json, join:SEP, length, number:N, urlencode)
 *   calculate  arithmetic expression: numbers, paths, + - * / % ( ), round/floor/ceil/abs/min/max/sum
 *   lookup     table (JSON object) keyed by the text value of sourceField, with defaultValue
 *   map        build an object from `mappings`: [{to, from | value | template, op?}]
 */

import { ActionError } from './workflowErrors.js';

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

export const TRANSFORM_TYPES = Object.freeze(['extract', 'format', 'calculate', 'lookup', 'map']);
export const TRANSFORM_LIMITS = Object.freeze({
  MAX_PATH_DEPTH: 10,
  MAX_TEMPLATE: 4000,
  MAX_EXPRESSION: 500,
  MAX_LOOKUP_ENTRIES: 1000,
  MAX_MAPPINGS: 50,
  MAX_OUTPUT_BYTES: 64 * 1024,
  MAX_TOKENS: 200
});

const bad = (message) => new ActionError(message, 'INVALID_CONFIG');

// ---------------------------------------------------------------------------------------------- paths

/** `a.b[0].c`, `a.b.0.c`, `$.a`, `{{a.b}}` -> ['a','b','0','c'] */
export function parsePath(path) {
  let p = String(path ?? '').trim();
  const wrapped = /^\{\{\s*([^}]+?)\s*\}\}$/.exec(p);
  if (wrapped) p = wrapped[1];
  p = p.replace(/^\$\.?/, '');
  if (!p) return [];
  const parts = [];
  for (const chunk of p.replace(/\[(\d+)\]/g, '.$1').replace(/\["([^"]+)"\]|\['([^']+)'\]/g, (_m, a, b) => `.${a ?? b}`).split('.')) {
    if (chunk === '') continue;
    parts.push(chunk);
  }
  if (parts.length > TRANSFORM_LIMITS.MAX_PATH_DEPTH) throw bad(`Path "${path}" is nested too deeply`);
  if (parts.some((x) => UNSAFE.has(x))) throw bad(`Path "${path}" is not allowed`);
  return parts;
}

function walk(root, parts) {
  let value = root;
  for (const part of parts) {
    if (value === null || value === undefined) return undefined;
    if (Array.isArray(value) && /^\d+$/.test(part)) value = value[Number(part)];
    else if (typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, part)) value = value[part];
    else return undefined;
  }
  return value;
}

/** Read a value from the execution context: explicit path first, then workflow variables, then ticket columns. */
export function getValue(ctx, path) {
  const parts = parsePath(path);
  if (parts.length === 0) return undefined;
  const direct = walk(ctx, parts);
  if (direct !== undefined) return direct;
  const fromVars = walk(ctx?.vars, parts);
  if (fromVars !== undefined) return fromVars;
  const fromTicket = walk(ctx?.ticket, parts);
  if (fromTicket !== undefined) return fromTicket;
  if (parts[0] === 'custom_field' || parts[0] === 'customFields' || parts[0] === 'custom_fields') {
    const custom = walk(ctx?.ticket?.custom_fields, parts.slice(1)) ?? walk(ctx?.ticket?.customFields, parts.slice(1));
    if (custom !== undefined) return custom;
  }
  const payload = walk(ctx?.payload, parts);
  return payload;
}

/** Write `value` at `path` inside `target` (an object), creating plain objects on the way. */
export function setValue(target, path, value) {
  const parts = parsePath(path);
  if (parts.length === 0) throw bad('The target variable name is empty');
  let node = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (node[key] === null || typeof node[key] !== 'object') node[key] = {};
    node = node[key];
  }
  node[parts[parts.length - 1]] = value;
}

// ---------------------------------------------------------------------------------------------- format

const toText = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch { return ''; } }
  return String(v);
};

const title = (s) => s.toLowerCase().replace(/(^|[\s\-_])([a-zà-ɏ])/g, (_m, a, b) => a + b.toUpperCase());

const FILTERS = {
  upper: (v) => toText(v).toUpperCase(),
  lower: (v) => toText(v).toLowerCase(),
  trim: (v) => toText(v).trim(),
  title: (v) => title(toText(v)),
  truncate: (v, arg) => {
    const n = Math.min(Math.max(parseInt(arg, 10) || 100, 1), 10000);
    const s = toText(v);
    return s.length > n ? `${s.slice(0, Math.max(n - 1, 0))}…` : s;
  },
  default: (v, arg) => (v === undefined || v === null || toText(v) === '' ? (arg ?? '') : v),
  date: (v) => {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? toText(v) : d.toISOString().slice(0, 10);
  },
  json: (v) => { try { return JSON.stringify(v ?? null); } catch { return 'null'; } },
  join: (v, arg) => (Array.isArray(v) ? v.map(toText).join(arg === undefined ? ', ' : arg) : toText(v)),
  length: (v) => (Array.isArray(v) || typeof v === 'string' ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0),
  number: (v, arg) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return toText(v);
    const digits = Math.min(Math.max(parseInt(arg, 10) || 0, 0), 10);
    return n.toFixed(digits);
  },
  urlencode: (v) => encodeURIComponent(toText(v))
};

export function renderTemplate(template, ctx) {
  const text = String(template ?? '');
  if (text.length > TRANSFORM_LIMITS.MAX_TEMPLATE) throw bad(`The template is longer than ${TRANSFORM_LIMITS.MAX_TEMPLATE} characters`);
  let tokens = 0;
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (match, inner) => {
    if (++tokens > TRANSFORM_LIMITS.MAX_TOKENS) throw bad('The template has too many placeholders');
    const [pathPart, ...filterParts] = inner.split('|').map((s) => s.trim());
    let value = getValue(ctx, pathPart);
    if (value === undefined && filterParts.length === 0) return match; // unknown: leave visible
    for (const f of filterParts) {
      const colon = f.indexOf(':');
      const name = (colon === -1 ? f : f.slice(0, colon)).trim();
      const arg = colon === -1 ? undefined : f.slice(colon + 1).trim().replace(/^["']|["']$/g, '');
      if (!Object.prototype.hasOwnProperty.call(FILTERS, name)) throw bad(`Unknown filter "${name}". Available: ${Object.keys(FILTERS).join(', ')}`);
      value = FILTERS[name](value, arg);
    }
    return toText(value);
  });
}

// ---------------------------------------------------------------------------------------------- calculate

const FUNCTIONS = {
  round: (a, d = 0) => { const f = 10 ** Math.min(Math.max(Math.trunc(d), 0), 10); return Math.round(a * f) / f; },
  floor: Math.floor, ceil: Math.ceil, abs: Math.abs,
  min: (...a) => Math.min(...a), max: (...a) => Math.max(...a),
  sum: (...a) => a.reduce((x, y) => x + y, 0)
};

/** Recursive descent over a token list; never evaluates source text. */
export function calculate(expression, ctx) {
  const src = String(expression ?? '').trim();
  if (!src) throw bad('The expression is empty');
  if (src.length > TRANSFORM_LIMITS.MAX_EXPRESSION) throw bad(`The expression is longer than ${TRANSFORM_LIMITS.MAX_EXPRESSION} characters`);

  const tokens = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|(\{\{[^}]+\}\})|([A-Za-z_$][A-Za-z0-9_$.\[\]]*)|([-+*/%(),]))/y;
  let pos = 0;
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) { if (/^\s*$/.test(src.slice(pos))) break; throw bad(`Unexpected character "${src.slice(pos).trim()[0]}" in the expression`); }
    pos = re.lastIndex;
    if (m[1] !== undefined) tokens.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) tokens.push({ t: 'id', v: m[2] });
    else if (m[3] !== undefined) tokens.push({ t: 'id', v: m[3] });
    else tokens.push({ t: 'op', v: m[4] });
    if (tokens.length > 200) throw bad('The expression is too long');
  }

  let i = 0;
  const peek = () => tokens[i];
  const take = () => tokens[i++];
  const isOp = (v) => peek()?.t === 'op' && peek().v === v;

  const num = (path) => {
    const raw = getValue(ctx, path);
    const n = typeof raw === 'string' && raw.trim() === '' ? NaN : Number(raw);
    if (!Number.isFinite(n)) throw bad(`"${path}" is not a number (it is ${raw === undefined ? 'missing' : JSON.stringify(raw)})`);
    return n;
  };

  function primary() {
    const tok = take();
    if (!tok) throw bad('The expression ends unexpectedly');
    if (tok.t === 'num') return tok.v;
    if (tok.t === 'op' && tok.v === '(') { const v = expr(); if (!isOp(')')) throw bad('Missing closing )'); take(); return v; }
    if (tok.t === 'op' && tok.v === '-') return -primary();
    if (tok.t === 'op' && tok.v === '+') return primary();
    if (tok.t === 'id') {
      if (isOp('(')) {
        const fn = Object.prototype.hasOwnProperty.call(FUNCTIONS, tok.v) ? FUNCTIONS[tok.v] : null;
        if (!fn) throw bad(`Unknown function "${tok.v}". Available: ${Object.keys(FUNCTIONS).join(', ')}`);
        take();
        const args = [];
        if (!isOp(')')) { do { args.push(expr()); } while (isOp(',') && take()); }
        if (!isOp(')')) throw bad('Missing closing ) after function arguments');
        take();
        return fn(...args);
      }
      return num(tok.v);
    }
    throw bad(`Unexpected "${tok.v}" in the expression`);
  }
  function term() {
    let v = primary();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = take().v; const r = primary();
      if ((op === '/' || op === '%') && r === 0) throw bad('Division by zero');
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  }
  function expr() {
    let v = term();
    while (isOp('+') || isOp('-')) { const op = take().v; const r = term(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  const out = expr();
  if (i < tokens.length) throw bad(`Unexpected "${tokens[i].v}" in the expression`);
  if (!Number.isFinite(out)) throw bad('The result is not a finite number');
  return out;
}

// ---------------------------------------------------------------------------------------------- lookup / map

function parseJsonValue(value, label) {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(String(value)); } catch { throw bad(`${label} is not valid JSON`); }
}

export function lookup(cfg, ctx) {
  const table = parseJsonValue(cfg.lookupTable, 'The lookup table');
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw bad('The lookup table must be a JSON object such as {"high": "P1"}');
  const keys = Object.keys(table);
  if (keys.length > TRANSFORM_LIMITS.MAX_LOOKUP_ENTRIES) throw bad(`The lookup table has more than ${TRANSFORM_LIMITS.MAX_LOOKUP_ENTRIES} entries`);
  const raw = toText(getValue(ctx, cfg.sourceField)).trim();
  const key = Object.prototype.hasOwnProperty.call(table, raw)
    ? raw
    : keys.find((k) => k.toLowerCase() === raw.toLowerCase());
  if (key !== undefined && !UNSAFE.has(key)) return { value: table[key], matched: true };
  if (cfg.defaultValue !== undefined && cfg.defaultValue !== null && cfg.defaultValue !== '') return { value: cfg.defaultValue, matched: false };
  if (cfg.failIfMissing === true || cfg.failIfMissing === 'true') throw bad(`"${raw}" is not in the lookup table`);
  return { value: null, matched: false };
}

const OPS = {
  copy: (v) => v,
  upper: (v) => toText(v).toUpperCase(),
  lower: (v) => toText(v).toLowerCase(),
  trim: (v) => toText(v).trim(),
  string: (v) => toText(v),
  number: (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; },
  boolean: (v) => v === true || ['true', 'yes', '1', 'y'].includes(toText(v).trim().toLowerCase()),
  length: (v) => FILTERS.length(v),
  join: (v) => (Array.isArray(v) ? v.map(toText).join(', ') : toText(v)),
  first: (v) => (Array.isArray(v) ? v[0] : v),
  last: (v) => (Array.isArray(v) ? v[v.length - 1] : v)
};

export function mapObject(cfg, ctx) {
  const mappings = parseJsonValue(cfg.mappings, 'The mappings');
  if (!Array.isArray(mappings) || mappings.length === 0) throw bad('Mappings must be a JSON list such as [{"to": "name", "from": "ticket.title"}]');
  if (mappings.length > TRANSFORM_LIMITS.MAX_MAPPINGS) throw bad(`At most ${TRANSFORM_LIMITS.MAX_MAPPINGS} mappings`);
  const out = {};
  mappings.forEach((m, idx) => {
    if (!m || typeof m !== 'object') throw bad(`Mapping ${idx + 1} must be an object`);
    if (!m.to || typeof m.to !== 'string') throw bad(`Mapping ${idx + 1} needs a "to" name`);
    let value;
    if (m.template !== undefined) value = renderTemplate(m.template, ctx);
    else if (m.from !== undefined) value = getValue(ctx, m.from);
    else if (m.value !== undefined) value = m.value;
    else throw bad(`Mapping ${idx + 1} needs "from", "value" or "template"`);
    const op = m.op === undefined ? 'copy' : String(m.op);
    if (!Object.prototype.hasOwnProperty.call(OPS, op)) throw bad(`Mapping ${idx + 1}: unknown op "${op}". Available: ${Object.keys(OPS).join(', ')}`);
    value = OPS[op](value);
    if (value === undefined) value = m.default !== undefined ? m.default : null;
    setValue(out, m.to, value);
  });
  return out;
}

// ---------------------------------------------------------------------------------------------- entry point

/**
 * Compute a transform. Returns {value, details}. Does not touch ctx.
 * @param {object} cfg  {transformType, sourceField, template, expression, lookupTable, defaultValue, mappings, ...}
 */
export function runTransform(cfg, ctx) {
  const type = String(cfg.transformType || 'extract').trim().toLowerCase();
  if (!TRANSFORM_TYPES.includes(type)) throw bad(`Unknown transform type "${cfg.transformType}". Available: ${TRANSFORM_TYPES.join(', ')}`);
  let value;
  let details = {};
  switch (type) {
    case 'extract': {
      if (!cfg.sourceField) throw bad('Extract needs a source field');
      value = getValue(ctx, cfg.sourceField);
      if (value === undefined) {
        if (cfg.defaultValue !== undefined && cfg.defaultValue !== '') value = cfg.defaultValue;
        else value = null;
        details = { found: false };
      } else details = { found: true };
      break;
    }
    case 'format':
      if (!cfg.template) throw bad('Format needs a template');
      value = renderTemplate(cfg.template, ctx);
      break;
    case 'calculate':
      value = calculate(cfg.expression, ctx);
      if (cfg.precision !== undefined && cfg.precision !== '') {
        const p = Math.min(Math.max(parseInt(cfg.precision, 10) || 0, 0), 10);
        value = Number(value.toFixed(p));
      }
      break;
    case 'lookup': {
      if (!cfg.sourceField) throw bad('Lookup needs a source field');
      const r = lookup(cfg, ctx);
      value = r.value; details = { matched: r.matched };
      break;
    }
    case 'map':
      value = mapObject(cfg, ctx);
      break;
    default:
      throw bad(`Unknown transform type "${type}"`);
  }
  let size;
  try { size = Buffer.byteLength(JSON.stringify(value ?? null)); } catch { throw bad('The result cannot be stored'); }
  if (size > TRANSFORM_LIMITS.MAX_OUTPUT_BYTES) throw bad(`The result is larger than ${TRANSFORM_LIMITS.MAX_OUTPUT_BYTES / 1024} KB`);
  return { type, value: value === undefined ? null : value, details };
}
