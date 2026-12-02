/**
 * The "Update custom field" step of a workflow, client side: which field the step points at, how its value is stored in the
 * step settings, and the checks the builder runs before saving. The server applies the same rules as the ticket form when the
 * step runs (backend-ex/shared/ticket-custom-fields.js), so what the builder accepts here is what the step can write.
 *
 * In the step settings the value is plain: text for text-like fields, "true"/"false" for yes/no, YYYY-MM-DD for dates, an ISO
 * instant for date and time, a list for multi-select. Text may contain {{placeholders}}; those are filled in when the step
 * runs, so they are not checked here.
 */

import { fromApiValue, toApiValue, validateTicketFieldValue, isEmptyFieldValue, type TicketField } from '@/lib/customFieldValues';

export const hasPlaceholder = (v: unknown): boolean => typeof v === 'string' && /\{\{[^}]+\}\}/.test(v);

/** The field a step points at: by id, otherwise by name (any letter case). */
export function findCustomField<T extends Pick<TicketField, 'id' | 'name'>>(fields: T[], key: unknown): T | undefined {
  const k = String(key ?? '').trim();
  if (!k) return undefined;
  return fields.find((f) => f.id === k) ?? fields.find((f) => f.name.trim().toLowerCase() === k.toLowerCase());
}

/** Step setting -> the value the field's form control works with. */
export function settingToControlValue(field: TicketField, setting: unknown): unknown {
  if (field.field_type === 'multiselect' && typeof setting === 'string') {
    const t = setting.trim();
    if (t.startsWith('[')) {
      try { const parsed = JSON.parse(t); if (Array.isArray(parsed)) return parsed.map(String); } catch { /* a comma list */ }
    }
    return t ? t.split(',').map((x) => x.trim()).filter(Boolean) : [];
  }
  return fromApiValue(field, setting === undefined || setting === null ? null : setting);
}

/**
 * Form control value -> step setting. An unticked box is the setting "false" (a step may set a field to No); an emptied
 * control is the empty string, which the builder reports as missing.
 */
export function controlValueToSetting(field: TicketField, value: unknown): unknown {
  if (field.field_type === 'boolean') return value === true ? 'true' : 'false';
  const api = toApiValue(field, value);
  if (api === null || api === undefined) return '';
  return api;
}

/** Plain-language problem with the field a step points at, or null (also while the tenant's fields are still loading). */
export function checkCustomFieldKey(fields: TicketField[] | null, key: unknown): string | null {
  const name = String(key ?? '').trim();
  if (!name) return 'Choose the custom field to set';
  if (fields === null || hasPlaceholder(name)) return null;
  return findCustomField(fields, name) ? null : `There is no custom field called "${name}". Choose one of the fields from the list`;
}

/** Plain-language problem with a step's field and value, or null. `fields` = the tenant's active fields once loaded. */
export function checkCustomFieldStep(fields: TicketField[] | null, key: unknown, value: unknown): string | null {
  const keyProblem = checkCustomFieldKey(fields, key);
  if (keyProblem) return keyProblem;
  const field = fields === null ? undefined : findCustomField(fields, key);
  if (!field) return null; // fields not loaded yet, or a {{placeholder}}: the server checks when the step runs
  if (field.field_type === 'boolean') return value === true || value === false || ['true', 'false'].includes(String(value).toLowerCase()) ? null : 'Choose Yes or No';
  if (isEmptyFieldValue(value)) return 'Enter the value to set';
  if (hasPlaceholder(value)) return null;
  return validateTicketFieldValue(field, settingToControlValue(field, value));
}

// The tenant's fields, loaded once per page by the controls and read by the builders' synchronous checks.
let known: TicketField[] | null = null;
export const rememberCustomFields = (fields: TicketField[] | null) => { known = fields; };
export const knownCustomFields = (): TicketField[] | null => known;
