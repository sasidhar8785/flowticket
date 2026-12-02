/**
 * Custom field values on tickets, client side: defaults, validation (the same rules the ticket-service enforces in
 * backend-ex/microservices/ticket-service/custom-fields-routes.js, so people see the problem before sending), conversion
 * to and from the API form, and display text.
 *
 * Value shapes in the UI: text-like and number fields hold strings, date holds "YYYY-MM-DD", datetime holds the
 * "YYYY-MM-DDTHH:mm" text of <input type="datetime-local"> (local time; the API gets an ISO instant), boolean holds true or
 * false, multiselect holds string[].
 */

export type TicketFieldType = 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'boolean' | 'date' | 'datetime' | 'email' | 'url';

export interface TicketField {
  id: string;
  name: string;
  field_type: TicketFieldType;
  is_required: boolean;
  options: string[];
  description?: string;
  default_value?: unknown;
  validation_rules?: { min?: number; max?: number; minLength?: number; maxLength?: number; pattern?: string; patternMessage?: string } | null;
  category?: string | null;
  display_order: number;
  data_source_id?: string | null;
  searchable?: boolean;
  is_active: boolean;
  staff_only: boolean;
}

const MAX_TEXT = 2000;
const MAX_TEXTAREA = 20000;

/** The API HTML-escapes < and > in everything people type; show the characters they typed. React escapes them again. */
export function decodeSanitized(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

export function isEmptyFieldValue(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);
}

/** Row of GET /api/custom-fields/definitions -> TicketField. */
export function toTicketField(raw: Record<string, any>): TicketField {
  const apiType = String(raw.ui_type || raw.field_type || 'text');
  const type: TicketFieldType =
    apiType === 'multi_select' || apiType === 'multiselect' ? 'multiselect'
    : apiType === 'boolean' || apiType === 'checkbox' ? 'boolean'
    : apiType === 'dynamic_select' || apiType === 'searchable_select' || apiType === 'cascading_select' ? 'select'
    : (['text', 'textarea', 'number', 'select', 'date', 'datetime', 'email', 'url'].includes(apiType) ? (apiType as TicketFieldType) : 'text');
  const options = Array.isArray(raw.options) ? raw.options : Array.isArray(raw.options?.options) ? raw.options.options : [];
  return {
    id: raw.id,
    name: String(raw.name ?? ''),
    field_type: type,
    is_required: Boolean(raw.required ?? raw.is_required),
    options: options.map((o: unknown) => (o && typeof o === 'object' ? String((o as any).value ?? (o as any).label) : String(o))),
    description: raw.description || undefined,
    default_value: raw.default_value ?? undefined,
    validation_rules: raw.validation_rules || null,
    category: raw.category || null,
    display_order: Number(raw.order_index ?? raw.display_order ?? 0),
    data_source_id: raw.data_source_id || null,
    searchable: apiType === 'searchable_select',
    is_active: raw.is_active !== false,
    staff_only: Boolean(raw.staff_only),
  };
}

/** Value the form starts with: the field's default, converted to the UI shape. */
export function initialFieldValue(field: TicketField): unknown {
  const d = field.default_value;
  if (isEmptyFieldValue(d)) return field.field_type === 'multiselect' ? [] : field.field_type === 'boolean' ? false : '';
  if (field.field_type === 'multiselect') return Array.isArray(d) ? d.map(String) : [String(d)];
  if (field.field_type === 'boolean') return d === true || String(d).toLowerCase() === 'true';
  if (field.field_type === 'datetime') return isoToLocalInput(String(d));
  return typeof d === 'number' ? String(d) : d;
}

export function initialFieldValues(fields: TicketField[]): Record<string, unknown> {
  return Object.fromEntries(fields.map((f) => [f.id, initialFieldValue(f)]));
}

const pad = (n: number) => String(n).padStart(2, '0');
/** ISO instant -> "YYYY-MM-DDTHH:mm" in the viewer's time zone (value of datetime-local). */
export function isoToLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Stored value from the API -> UI shape. */
export function fromApiValue(field: TicketField, stored: unknown): unknown {
  if (stored === null || stored === undefined) return initialEmpty(field);
  switch (field.field_type) {
    case 'multiselect': return Array.isArray(stored) ? stored.map(String) : [String(stored)];
    case 'boolean': return stored === true || String(stored).toLowerCase() === 'true';
    case 'datetime': return isoToLocalInput(String(stored));
    case 'text': case 'textarea': case 'email': case 'url': case 'select': return decodeSanitized(String(stored));
    default: return String(stored);
  }
}

function initialEmpty(field: TicketField): unknown {
  return field.field_type === 'multiselect' ? [] : field.field_type === 'boolean' ? false : '';
}

/** UI value -> what the API takes (null clears the value). */
export function toApiValue(field: TicketField, value: unknown): unknown {
  // An unticked box is "no answer": it stores nothing, and a required box has to be ticked.
  if (field.field_type === 'boolean') return value === true ? true : null;
  if (isEmptyFieldValue(value)) return null;
  if (field.field_type === 'datetime') {
    const d = new Date(String(value));
    return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
  }
  if (field.field_type === 'number' || field.field_type === 'text' || field.field_type === 'textarea' || field.field_type === 'email' || field.field_type === 'url') return String(value).trim() === String(value) ? value : String(value).trim();
  return value;
}

function isRealDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** Plain-language problem with a value, or null when it is fine. */
export function validateTicketFieldValue(field: TicketField, value: unknown): string | null {
  if (field.field_type === 'boolean') return field.is_required && value !== true ? `Tick the box for ${field.name} to continue` : null;
  if (isEmptyFieldValue(value)) return field.is_required ? `${field.name} is required` : null;
  const rules = field.validation_rules || {};
  const s = typeof value === 'string' ? value : String(value);
  switch (field.field_type) {
    case 'number': {
      const n = Number(s.trim());
      if (!Number.isFinite(n) || /^0x/i.test(s.trim())) return 'Enter a number, for example 12 or -3.5';
      if (Math.abs(n) > 1e15) return 'That number is too large';
      if (rules.min !== undefined && rules.min !== null && n < Number(rules.min)) return `Enter ${rules.min} or more`;
      if (rules.max !== undefined && rules.max !== null && n > Number(rules.max)) return `Enter ${rules.max} or less`;
      return null;
    }
    case 'date': return isRealDate(s) ? null : 'Choose a valid date';
    case 'datetime': return Number.isNaN(new Date(s).getTime()) ? 'Choose a valid date and time' : null;
    case 'email': return s.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim()) ? null : 'Enter an e-mail address like name@example.com';
    case 'url': {
      try {
        const u = new URL(s.trim());
        return ['http:', 'https:'].includes(u.protocol) && s.length <= MAX_TEXT ? null : 'Enter a web address starting with http:// or https://';
      } catch {
        return 'Enter a web address starting with http:// or https://';
      }
    }
    case 'select':
      if (field.options.length > 0 && !field.data_source_id && !field.options.includes(s)) return 'Choose one of the options';
      return null;
    case 'multiselect':
      if (!Array.isArray(value)) return 'Choose from the options';
      if (field.options.length > 0 && !field.data_source_id && value.some((x) => !field.options.includes(String(x)))) return 'Choose from the options';
      return null;
    default: {
      const cap = field.field_type === 'textarea' ? MAX_TEXTAREA : MAX_TEXT;
      if (s.length > cap) return `Use at most ${cap.toLocaleString()} characters`;
      if (rules.minLength !== undefined && rules.minLength !== null && s.length < Number(rules.minLength)) return `Use at least ${rules.minLength} characters`;
      if (rules.maxLength !== undefined && rules.maxLength !== null && s.length > Number(rules.maxLength)) return `Use at most ${rules.maxLength} characters`;
      if (rules.pattern) {
        try {
          if (!new RegExp(rules.pattern).test(s.slice(0, 10000))) return rules.patternMessage || 'This does not match the required format';
        } catch {
          // an invalid stored pattern must not block people
        }
      }
      return null;
    }
  }
}

/** { fieldId: message } for every field with a problem. */
export function validateTicketFieldValues(fields: TicketField[], values: Record<string, unknown>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const message = validateTicketFieldValue(f, values[f.id]);
    if (message) errors[f.id] = message;
  }
  return errors;
}

/** Display text of a value. Dates are written without any time zone shift. */
export function formatTicketFieldValue(field: TicketField, value: unknown): string {
  if (field.field_type === 'boolean') return value === true || String(value).toLowerCase() === 'true' ? 'Yes' : 'No';
  if (isEmptyFieldValue(value)) return '';
  switch (field.field_type) {
    case 'multiselect': return (Array.isArray(value) ? value : [value]).map(String).join(', ');
    case 'date': {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
      return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString(undefined, { dateStyle: 'medium' }) : String(value);
    }
    case 'datetime': {
      const d = new Date(String(value));
      return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    }
    case 'number': {
      const n = Number(value);
      return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 20 }) : String(value);
    }
    default: return decodeSanitized(String(value));
  }
}

/**
 * How a stored value is shown to people. Dropdowns fed by a data source (or with label and value options) store the value and
 * show the label; the server sends the label with the value (`value_label`), plus the stored values that are no longer in the
 * list (`missing_values`) and whether the list could be read at all (`list_known`).
 */
export interface FieldValueDisplay {
  label?: string | string[] | null;
  missing?: string[];
  listKnown?: boolean;
}

/** One entry per chosen option: the stored value, the text to show (the label when there is one, else the value) and whether the value left the list. */
export function displayItems(value: unknown, display?: FieldValueDisplay): Array<{ value: string; text: string; missing: boolean }> {
  if (isEmptyFieldValue(value)) return [];
  const values = (Array.isArray(value) ? value : [value]).map(String);
  const labels = display?.label === undefined || display?.label === null ? [] : Array.isArray(display.label) ? display.label.map(String) : [String(display.label)];
  return values.map((v, i) => ({
    value: v,
    text: decodeSanitized(labels[i] ?? v),
    missing: display?.listKnown !== false && (display?.missing ?? []).includes(v),
  }));
}

/** The words shown next to a value that is no longer in the field's list. */
export const NO_LONGER_IN_LIST = 'No longer in the list';

/**
 * A value as the ticket history shows it: "Yes"/"No" for yes/no fields, readable dates, lists joined with commas, and the label
 * people knew for dropdown values (`label`, when the history stored one). Nothing is blank: an empty value reads "empty".
 * The result is plain text; the caller renders it as text, never as markup.
 */
export function formatHistoryValue(fieldType: string | null | undefined, value: unknown, label?: unknown): string {
  const shown = label !== undefined && label !== null ? label : value;
  const empty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
  if (empty(shown)) return 'empty';
  const type = fieldType === 'multi_select' ? 'multiselect' : fieldType;
  const list = (Array.isArray(shown) ? shown : [shown]).map(String);
  if (type === 'multiselect' || Array.isArray(shown)) return list.map(decodeSanitized).join(', ');
  const text = String(shown);
  if (type === 'boolean') return text === 'true' || text === 'Yes' ? 'Yes' : text === 'false' || text === 'No' ? 'No' : decodeSanitized(text);
  if (type === 'date' || type === 'datetime') {
    const field = { field_type: type } as TicketField;
    return formatTicketFieldValue(field, text);
  }
  if (type === 'number') {
    const n = Number(text);
    return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 20 }) : decodeSanitized(text);
  }
  const clean = decodeSanitized(text);
  return clean.length > 120 ? `${clean.slice(0, 119)}…` : clean;
}

/** Safe target of a link for url fields (only http and https ever become links). */
export function safeHttpUrl(value: string): string | null {
  try {
    const u = new URL(value.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}
