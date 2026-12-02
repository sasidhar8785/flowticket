/**
 * Turns the JSON input schema of an MCP tool into form fields, checks the values and prefills them from a ticket.
 * Pure functions (no React) so the workflow catalog, the workflow form and the ticket dialog share one implementation.
 *
 * Values are edited as text. A value may contain {{ticket.field}} placeholders: in a workflow they are filled in when the
 * workflow runs, so type checks are skipped for those. The server converts text to the schema's types before the call.
 */
import type { JsonSchema } from '@/services/mcpClientService';

export type ArgKind = 'text' | 'textarea' | 'number' | 'integer' | 'boolean' | 'select' | 'json';

export interface ArgField {
  name: string;
  label: string;
  kind: ArgKind;
  required: boolean;
  description?: string;
  options?: { value: string; label: string }[];
  placeholder?: string;
  schema: JsonSchema;
}

const PLACEHOLDER_RE = /\{\{[^}]+\}\}/;
export const hasPlaceholder = (v: unknown) => typeof v === 'string' && PLACEHOLDER_RE.test(v);

const primaryType = (schema: JsonSchema): string => {
  const t = Array.isArray(schema.type) ? schema.type.find((x) => x !== 'null') : schema.type;
  return t || (Array.isArray(schema.enum) ? 'string' : 'string');
};

const humanize = (name: string) => {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : name;
};

export function argFields(schema: JsonSchema | undefined): ArgField[] {
  const props = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const required = new Set(Array.isArray(schema?.required) ? schema!.required : []);
  return Object.entries(props).map(([name, prop]) => {
    const p = (prop && typeof prop === 'object' ? prop : {}) as JsonSchema;
    const type = primaryType(p);
    let kind: ArgKind = 'text';
    if (Array.isArray(p.enum) && p.enum.length > 0) kind = 'select';
    else if (type === 'boolean') kind = 'boolean';
    else if (type === 'integer') kind = 'integer';
    else if (type === 'number') kind = 'number';
    else if (type === 'object' || type === 'array') kind = 'json';
    else if ((p.maxLength ?? 0) > 200 || /^(description|body|text|content|message|details|notes|query|prompt)$/i.test(name)) kind = 'textarea';
    return {
      name,
      label: p.title || humanize(name),
      kind,
      required: required.has(name),
      description: p.description,
      options: kind === 'select' ? p.enum!.map((e) => ({ value: String(e), label: String(e) })) : undefined,
      placeholder: kind === 'json' ? (type === 'array' ? '["a", "b"]' : '{"key": "value"}') : undefined,
      schema: p,
    };
  });
}

const NUMBER_RE = /^-?\d+(\.\d+)?$/;

/** Error message for one value, or null. Placeholders pass (they are resolved at run time). */
export function validateField(field: ArgField, raw: unknown): string | null {
  const empty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
  if (empty) return field.required && field.kind !== 'boolean' ? `${field.label} is required` : null;
  if (typeof raw === 'boolean') return null;
  const value = String(raw).trim();
  if (hasPlaceholder(value)) return null;
  const s = field.schema;
  switch (field.kind) {
    case 'number':
    case 'integer': {
      if (!NUMBER_RE.test(value)) return `${field.label} must be a number`;
      const n = Number(value);
      if (field.kind === 'integer' && !Number.isInteger(n)) return `${field.label} must be a whole number`;
      if (typeof s.minimum === 'number' && n < s.minimum) return `${field.label} must be at least ${s.minimum}`;
      if (typeof s.maximum === 'number' && n > s.maximum) return `${field.label} must be at most ${s.maximum}`;
      return null;
    }
    case 'select':
      return field.options?.some((o) => o.value === value) ? null : `Choose a valid ${field.label.toLowerCase()}`;
    case 'json':
      try {
        const parsed = JSON.parse(value);
        const isArray = primaryType(s) === 'array';
        return isArray === Array.isArray(parsed) && parsed !== null && typeof parsed === 'object' ? null : `${field.label} must be a JSON ${isArray ? 'array' : 'object'}`;
      } catch {
        return `${field.label} is not valid JSON`;
      }
    default:
      if (typeof s.minLength === 'number' && value.length < s.minLength) return `${field.label} must be at least ${s.minLength} characters`;
      if (typeof s.maxLength === 'number' && value.length > s.maxLength) return `${field.label} must be at most ${s.maxLength} characters`;
      return null;
  }
}

export function validateValues(fields: ArgField[], values: Record<string, unknown>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const msg = validateField(f, values[f.name]);
    if (msg) errors[f.name] = msg;
  }
  return errors;
}

/** Values that go into the workflow config / the call: empty fields dropped, checkboxes as booleans, the rest as typed text. */
export function cleanValues(fields: ArgField[], values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.name];
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) continue;
    if (f.kind === 'boolean') out[f.name] = typeof v === 'boolean' ? v : String(v).trim() === 'true' ? true : hasPlaceholder(v) ? v : false;
    else out[f.name] = typeof v === 'string' ? v : String(v);
  }
  return out;
}

/** Drop values of properties the chosen tool does not have (after switching tools). */
export function pruneValues(fields: ArgField[], values: Record<string, unknown> | undefined): Record<string, unknown> {
  const names = new Set(fields.map((f) => f.name));
  return Object.fromEntries(Object.entries(values || {}).filter(([k]) => names.has(k)));
}

// ---------------------------------------------------------------------------------------------------------------------
// Ticket fields: placeholders for workflows, and real values for "Run tool" on a ticket
// ---------------------------------------------------------------------------------------------------------------------

export const TICKET_FIELDS: { key: string; label: string }[] = [
  { key: 'id', label: 'Ticket id' },
  { key: 'title', label: 'Title' },
  { key: 'description', label: 'Description' },
  { key: 'status', label: 'Status' },
  { key: 'priority', label: 'Priority' },
  { key: 'category', label: 'Category' },
  { key: 'requester_email', label: 'Requester email' },
  { key: 'requester_name', label: 'Requester name' },
];

/** Which ticket field an argument name most likely wants (by name), or null. */
export function guessTicketField(name: string): string | null {
  const n = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (/^(ticketid|ticketnumber|ticketref|ticket|incidentid|caseid)$/.test(n)) return 'id';
  if (/^(title|subject|summary|headline|name)$/.test(n)) return 'title';
  if (/^(description|body|text|content|details|message|query|prompt|question|issue)$/.test(n)) return 'description';
  if (/^priority$/.test(n)) return 'priority';
  if (/^status$/.test(n)) return 'status';
  if (/^category$/.test(n)) return 'category';
  if (/^(email|requesteremail|customeremail|useremail|from)$/.test(n)) return 'requester_email';
  if (/^(requester|requestername|customer|customername|username)$/.test(n)) return 'requester_name';
  return null;
}

export type TicketLike = Partial<Record<string, unknown>>;

/** Start values for a manual run on this ticket: text/select fields whose name matches a ticket field. */
export function prefillFromTicket(fields: ArgField[], ticket: TicketLike | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!ticket) return out;
  for (const f of fields) {
    if (f.kind !== 'text' && f.kind !== 'textarea') continue;
    const key = guessTicketField(f.name);
    const v = key ? ticket[key] : undefined;
    if (v !== undefined && v !== null && String(v).trim() !== '') out[f.name] = String(v);
  }
  return out;
}

/** Starter values for a workflow step: the same guesses as placeholders. */
export function suggestTemplates(fields: ArgField[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    if (f.kind !== 'text' && f.kind !== 'textarea') continue;
    const key = guessTicketField(f.name);
    if (key) out[f.name] = `{{ticket.${key}}}`;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Schema cache: the workflow catalog validates synchronously, so the form registers the schemas it loaded here.
// ---------------------------------------------------------------------------------------------------------------------

const schemaCache = new Map<string, JsonSchema>();
const cacheKey = (serverId: string, tool: string) => `${serverId}::${tool}`;
export const registerSchema = (serverId: string, tool: string, schema: JsonSchema) => { schemaCache.set(cacheKey(serverId, tool), schema); };
export const cachedSchema = (serverId: unknown, tool: unknown): JsonSchema | undefined => schemaCache.get(cacheKey(String(serverId ?? ''), String(tool ?? '')));

/** Validation of the saved `arguments` of a workflow step; checks nothing until the tool's schema has been loaded. */
export function validateSavedArguments(serverId: unknown, tool: unknown, value: unknown): string | null {
  if (value !== undefined && value !== null && (typeof value !== 'object' || Array.isArray(value))) return 'The tool arguments are not valid';
  const schema = cachedSchema(serverId, tool);
  if (!schema) return null;
  const errors = validateValues(argFields(schema), (value || {}) as Record<string, unknown>);
  const first = Object.values(errors)[0];
  return first || null;
}
