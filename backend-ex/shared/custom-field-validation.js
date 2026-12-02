/**
 * Pure rules for custom field values, shared by every service that writes them (ticket-service routes, workflow actions,
 * inbound channels): the UI <-> database type names and the check of one candidate value against a field definition.
 * No database, no framework: importing this file never opens a connection.
 */

// UI field type -> custom_field_type enum value (+ the UI type is remembered in field_config.uiType when lossy)
export const UI_TO_DB = {
  text: 'text', textarea: 'textarea', number: 'number', select: 'select', multiselect: 'multi_select', multi_select: 'multi_select',
  checkbox: 'boolean', boolean: 'boolean', date: 'date', datetime: 'datetime', email: 'email', url: 'url',
  file: 'text', dynamic_select: 'select', searchable_select: 'select', cascading_select: 'select'
};
export const DB_TO_UI = { multi_select: 'multiselect', boolean: 'checkbox' };
export const dbTypeToUi = (dbType, config) => (config?.uiType && UI_TO_DB[config.uiType] === dbType ? config.uiType : DB_TO_UI[dbType] || dbType);

const MAX_TEXT = 2000;
const MAX_TEXTAREA = 20000;
const isRealDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

/**
 * Check a candidate ticket value against the field (type, required, options, validation rules).
 * Valid results also carry `normalized`: the canonical text that is stored (null = nothing to store).
 * date -> YYYY-MM-DD, datetime -> ISO instant (UTC), number -> plain decimal, boolean -> true|false,
 * multi_select -> JSON list.
 */
export function validateFieldValue(field, value) {
  const cfg = field.field_config || {};
  const rules = cfg.validation || {};
  // an unticked required checkbox counts as no answer
  const unticked = field.field_type === 'boolean' && field.required && (value === false || String(value).toLowerCase() === 'false');
  const empty = unticked || value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);
  if (empty) return field.required ? { isValid: false, error: `${field.name} is required` } : { isValid: true, normalized: null };

  const options = (Array.isArray(field.options) ? field.options : []).map((o) => (o && typeof o === 'object' ? String(o.value ?? o.label) : String(o)));
  const text = (x) => (typeof x === 'string' || typeof x === 'number' ? String(x) : null);
  const ok = (normalized) => ({ isValid: true, normalized });
  const bad = (error) => ({ isValid: false, error });
  switch (field.field_type) {
    case 'number': {
      const raw = typeof value === 'string' ? value.trim() : value;
      const n = Number(raw);
      if (typeof raw === 'boolean' || typeof raw === 'object' || raw === '' || !Number.isFinite(n) || /^0x/i.test(String(raw))) return bad('Must be a number');
      if (Math.abs(n) > 1e15) return bad('That number is too large');
      if (rules.min !== undefined && rules.min !== null && rules.min !== '' && n < Number(rules.min)) return bad(`Must be at least ${rules.min}`);
      if (rules.max !== undefined && rules.max !== null && rules.max !== '' && n > Number(rules.max)) return bad(`Must be at most ${rules.max}`);
      return ok(typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw) ? raw : String(n));
    }
    case 'boolean': {
      const b = typeof value === 'boolean' ? value : ['true', 'false'].includes(String(value).toLowerCase()) ? String(value).toLowerCase() === 'true' : null;
      return b === null ? bad('Must be true or false') : ok(String(b));
    }
    case 'date': {
      const s = typeof value === 'string' ? value.trim() : '';
      return isRealDate(s) ? ok(s) : bad('Must be a valid date (YYYY-MM-DD)');
    }
    case 'datetime': {
      const s = typeof value === 'string' ? value.trim() : '';
      // Without a time zone the value is read as UTC, never as the server's local time.
      const t = s && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s) ? Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : `${s}Z`) : NaN;
      return Number.isNaN(t) ? bad('Must be a valid date and time') : ok(new Date(t).toISOString());
    }
    case 'email': {
      const s = text(value)?.trim();
      if (!s || s.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return bad('Must be a valid e-mail address');
      return ok(s);
    }
    case 'url': {
      const s = text(value)?.trim();
      if (!s || s.length > MAX_TEXT) return bad('Must be a valid URL');
      try {
        const u = new URL(s);
        return ['http:', 'https:'].includes(u.protocol) ? ok(s) : bad('Must be an http(s) URL');
      } catch {
        return bad('Must be a valid URL');
      }
    }
    case 'select': {
      const s = text(value);
      if (s === null) return bad('Must be a single value');
      if (s.length > 500) return bad('That value is too long');
      if (options.length && !cfg.uiType && !options.includes(s)) return bad(`Must be one of: ${options.join(', ')}`);
      return ok(s);
    }
    case 'multi_select': {
      if (!Array.isArray(value)) return bad('Must be a list of values');
      if (value.length > 200 || value.some((x) => typeof x !== 'string' || x.length > 500)) return bad('Must be a list of values');
      if (options.length && value.some((x) => !options.includes(String(x)))) return bad(`Values must be among: ${options.join(', ')}`);
      return ok(JSON.stringify([...new Set(value)]));
    }
    default: {
      const s = text(value);
      if (s === null) return bad('Must be text');
      const cap = field.field_type === 'textarea' ? MAX_TEXTAREA : MAX_TEXT;
      if (s.length > cap) return bad(`Must be at most ${cap} characters`);
      if (rules.minLength !== undefined && rules.minLength !== null && rules.minLength !== '' && s.length < Number(rules.minLength)) return bad(`Must be at least ${rules.minLength} characters`);
      if (rules.maxLength !== undefined && rules.maxLength !== null && rules.maxLength !== '' && s.length > Number(rules.maxLength)) return bad(`Must be at most ${rules.maxLength} characters`);
      if (rules.pattern) {
        try {
          if (!new RegExp(rules.pattern).test(s.slice(0, 10_000))) return bad(rules.patternMessage || 'Does not match the required format');
        } catch {
          // a stored invalid pattern must not block ticket work
        }
      }
      return ok(s);
    }
  }
}
