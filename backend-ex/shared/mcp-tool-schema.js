/**
 * JSON-schema helpers for MCP tool arguments. Tool schemas come from a remote server, so they are treated as untrusted
 * data: they are size limited, only the parts needed for a form are kept, and arguments are checked here before anything
 * is sent to the server.
 *
 *   sanitizeTool(raw)                      -> tool entry for the cache, or null when it is unusable
 *   coerceArguments(schema, args)          string values from templates/forms -> the types the schema asks for
 *   validateArguments(schema, args)        -> list of problems in plain language (required, type, enum, bounds)
 */

export const MAX_TOOLS = 500;
export const MAX_SCHEMA_BYTES = 50_000;
const TOOL_NAME_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const clip = (s, n) => (typeof s === 'string' ? (s.length > n ? `${s.slice(0, n - 3)}...` : s) : '');

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Deep copy through JSON so only plain data survives, with a size cap. Returns null when too large or not serialisable. */
function plainCopy(value, maxBytes) {
  try {
    const text = JSON.stringify(value);
    if (text === undefined || Buffer.byteLength(text) > maxBytes) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function sanitizeTool(raw) {
  if (!isPlainObject(raw) || typeof raw.name !== 'string' || !TOOL_NAME_RE.test(raw.name)) return null;
  let inputSchema = isPlainObject(raw.inputSchema) ? plainCopy(raw.inputSchema, MAX_SCHEMA_BYTES) : null;
  if (!inputSchema || inputSchema.type !== 'object') inputSchema = { type: 'object', properties: {}, ...(inputSchema && !inputSchema.type ? inputSchema : {}) };
  if (!isPlainObject(inputSchema.properties)) inputSchema.properties = {};
  const annotations = isPlainObject(raw.annotations)
    ? Object.fromEntries(['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'].filter((k) => typeof raw.annotations[k] === 'boolean').map((k) => [k, raw.annotations[k]]))
    : null;
  return {
    name: raw.name,
    title: clip(raw.title || raw.annotations?.title || '', 200) || null,
    description: clip(raw.description || '', 2000),
    inputSchema: { ...inputSchema, type: 'object' },
    annotations: annotations && Object.keys(annotations).length > 0 ? annotations : null
  };
}

/** Primary JSON type of a property schema ("string" when unspecified). */
export function propertyType(prop) {
  if (!isPlainObject(prop)) return 'string';
  const t = Array.isArray(prop.type) ? prop.type.find((x) => x !== 'null') : prop.type;
  if (typeof t === 'string') return t;
  if (Array.isArray(prop.enum)) return 'string';
  return 'string';
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

function coerceValue(prop, value) {
  const type = propertyType(prop);
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (type === 'integer' || type === 'number') return NUMERIC.test(text) ? Number(text) : value;
  if (type === 'boolean') return text === 'true' ? true : text === 'false' ? false : value;
  if (type === 'object' || type === 'array') {
    try { return JSON.parse(text); } catch { return value; }
  }
  return value;
}

/** Drops empty strings (an untouched form field), converts strings to the schema's types. Unknown keys are kept. */
export function coerceArguments(schema, args) {
  const props = isPlainObject(schema?.properties) ? schema.properties : {};
  const out = {};
  for (const [key, value] of Object.entries(isPlainObject(args) ? args : {})) {
    if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) continue;
    out[key] = coerceValue(props[key], value);
  }
  return out;
}

export function validateArguments(schema, args) {
  const problems = [];
  const props = isPlainObject(schema?.properties) ? schema.properties : {};
  const required = Array.isArray(schema?.required) ? schema.required : [];
  for (const key of required) {
    if (args[key] === undefined) problems.push(`"${key}" is required`);
  }
  for (const [key, value] of Object.entries(args)) {
    const prop = props[key];
    if (!prop) continue;
    const type = propertyType(prop);
    const label = `"${key}"`;
    if (type === 'integer' && !(typeof value === 'number' && Number.isInteger(value))) problems.push(`${label} must be a whole number`);
    else if (type === 'number' && typeof value !== 'number') problems.push(`${label} must be a number`);
    else if (type === 'boolean' && typeof value !== 'boolean') problems.push(`${label} must be true or false`);
    else if (type === 'array' && !Array.isArray(value)) problems.push(`${label} must be a list (JSON array)`);
    else if (type === 'object' && !isPlainObject(value)) problems.push(`${label} must be a JSON object`);
    else if (type === 'string' && typeof value !== 'string') problems.push(`${label} must be text`);
    if (Array.isArray(prop.enum) && !prop.enum.some((e) => e === value)) problems.push(`${label} must be one of: ${prop.enum.map(String).join(', ')}`);
    if (typeof value === 'number') {
      if (typeof prop.minimum === 'number' && value < prop.minimum) problems.push(`${label} must be at least ${prop.minimum}`);
      if (typeof prop.maximum === 'number' && value > prop.maximum) problems.push(`${label} must be at most ${prop.maximum}`);
    }
    if (typeof value === 'string') {
      if (typeof prop.minLength === 'number' && value.length < prop.minLength) problems.push(`${label} must be at least ${prop.minLength} characters`);
      if (typeof prop.maxLength === 'number' && value.length > prop.maxLength) problems.push(`${label} must be at most ${prop.maxLength} characters`);
    }
  }
  return problems;
}
