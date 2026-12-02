/**
 * Custom field values on tickets: which fields apply to a ticket, who may see or write them, validation against the
 * field definition, and the (de)serialisation of the stored text.
 *
 *  - A field with no category applies to every ticket category; a field with a category applies to that category only
 *    (compared case-insensitively, because categories are free text typed by admins).
 *  - Inactive fields (field_config.isActive === false) are not offered on forms; their stored values are kept so that
 *    switching a field back on restores them.
 *  - Staff-only fields (field_config.visibility === 'staff') are never sent to, nor accepted from, customers.
 *  - Values are stored as text (custom_field_values.value); validateFieldValue() gives the canonical text.
 */

import { validateFieldValue, dbTypeToUi } from '../../../shared/custom-field-validation.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (x) => typeof x === 'string' && UUID_RE.test(x);
export const isFieldActive = (row) => (row.field_config || {}).isActive !== false;
export const isStaffOnly = (row) => (row.field_config || {}).visibility === 'staff';
export const appliesToCategory = (row, category) => {
  const own = typeof row.category === 'string' ? row.category.trim() : '';
  return own === '' || own.toLowerCase() === String(category ?? '').trim().toLowerCase();
};

const optionStrings = (options) =>
  (Array.isArray(options) ? options : Array.isArray(options?.options) ? options.options : []).map((o) =>
    o && typeof o === 'object' ? String(o.value ?? o.label) : String(o)
  );

/** custom_field_definitions row -> what ticket forms need (the GET /custom-fields/definitions shape). */
export function toDefinitionView(row) {
  const cfg = row.field_config || {};
  return {
    id: row.id,
    name: row.name,
    field_type: row.field_type,
    ui_type: dbTypeToUi(row.field_type, cfg),
    options: optionStrings(row.options),
    required: Boolean(row.required),
    order_index: row.order_index ?? 0,
    category: row.category || null,
    data_source_id: row.data_source_id || null,
    data_source_type: row.data_source_type || 'none',
    dynamic_options: Boolean(row.dynamic_options),
    description: cfg.description || null,
    default_value: cfg.defaultValue ?? null,
    validation_rules: cfg.validation || null,
    is_active: isFieldActive(row),
    staff_only: isStaffOnly(row),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** Stored text -> the value the UI works with (multi-select as a list). */
export function parseStoredValue(fieldType, stored) {
  if (stored === null || stored === undefined) return null;
  if (fieldType === 'multi_select') {
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // older rows: a Postgres array literal like {a,b}
    }
    const m = /^\{(.*)\}$/s.exec(stored);
    if (m) return m[1] ? m[1].split(',').map((x) => x.replace(/^"|"$/g, '')) : [];
    return stored ? [stored] : [];
  }
  return stored;
}

export async function loadFieldRows(db, tenantId) {
  return (await db.query('SELECT * FROM custom_field_definitions WHERE tenant_id = $1 ORDER BY order_index, name', [tenantId])).rows;
}

/** Fields shown on a ticket form / detail page for this category and this kind of user. */
export function fieldsForTicket(rows, category, { customer = false } = {}) {
  return rows.filter((r) => isFieldActive(r) && appliesToCategory(r, category) && !(customer && isStaffOnly(r)));
}

/**
 * Map a key of a name-keyed payload ({ "Office location": "Berlin" }) to a field row: id, then name, then field key.
 * When several fields share a name (one per category) the one that applies to the ticket's category wins.
 */
export function resolveKey(rows, key, category) {
  if (isUuid(key)) return rows.find((r) => r.id.toLowerCase() === key.toLowerCase()) || null;
  const k = String(key).trim().toLowerCase();
  const matches = rows.filter((r) => r.name.toLowerCase() === k || String((r.field_config || {}).fieldKey || '').toLowerCase() === k);
  const rank = (r) => (isFieldActive(r) && appliesToCategory(r, category) ? (r.category ? 0 : 1) : 2);
  return matches.sort((x, y) => rank(x) - rank(y))[0] || null;
}

/**
 * Validate the custom field values sent with a NEW ticket.
 *   input   { <field id or name>: value }
 * Missing values get the field's default; required fields that stay empty are errors. Keys that name no field of this
 * tenant are ignored (documented behaviour of the name-keyed API), except ids, which must exist.
 * @returns {{ errors: Record<string,string>, values: Map<string, string>, names: Record<string, unknown> }}
 *   values: field id -> text to store; names: field name -> raw value (the zone/region auto-assignment reads these)
 */
export function validateNewTicketValues(rows, input, { category, customer = false } = {}) {
  const errors = {};
  const values = new Map();
  const names = {};
  const applicable = fieldsForTicket(rows, category, { customer });
  const byId = new Map(applicable.map((r) => [r.id, r]));
  const supplied = new Map();

  if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) {
    return { errors: { custom_fields: 'custom_fields must be an object of field id (or name) to value' }, values, names };
  }
  for (const [key, value] of Object.entries(input || {})) {
    const row = resolveKey(rows, key, category);
    if (!row) {
      if (isUuid(key)) errors[key] = 'This field does not exist';
      else names[key] = value; // unknown name: not stored, but routing rules may still read it
      continue;
    }
    if (!byId.has(row.id)) {
      errors[row.id] = customer && isStaffOnly(row) ? 'This field does not exist' : `${row.name} is not available for this ticket`;
      continue;
    }
    supplied.set(row.id, value);
  }

  for (const row of applicable) {
    if (errors[row.id]) continue;
    let value = supplied.has(row.id) ? supplied.get(row.id) : undefined;
    const emptyValue = value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);
    if (emptyValue && !supplied.has(row.id)) value = (row.field_config || {}).defaultValue;
    const result = validateFieldValue(row, value);
    if (!result.isValid) {
      errors[row.id] = result.error;
      continue;
    }
    if (result.normalized !== null && result.normalized !== undefined) {
      values.set(row.id, result.normalized);
      names[row.name] = value;
    }
  }
  return { errors, values, names };
}

/**
 * Validate an UPDATE of values on an existing ticket. items: [{ fieldId, value }]. Empty values clear the field.
 * Only the fields that are listed change. Staff only (customers cannot edit values, see ROLES.md).
 * @returns {{ errors: Record<string,string>, changes: Array<{ row, stored: string|null }> }}
 */
export function validateTicketValueUpdate(rows, items, { category }) {
  const errors = {};
  const changes = new Map();
  if (!Array.isArray(items)) return { errors: { fieldValues: 'fieldValues must be an array' }, changes: [] };
  if (items.length > 500) return { errors: { fieldValues: 'At most 500 values can be saved at once' }, changes: [] };
  const byId = new Map(rows.map((r) => [r.id, r]));
  items.forEach((item, i) => {
    const id = item && typeof item === 'object' ? item.fieldId : undefined;
    const row = isUuid(id) ? byId.get(String(id).toLowerCase()) || byId.get(id) : undefined;
    if (!row) {
      errors[typeof id === 'string' ? id : `#${i + 1}`] = 'This field does not exist';
      return;
    }
    const value = item.value;
    const emptyValue = value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);
    if (!emptyValue && (!isFieldActive(row) || !appliesToCategory(row, category))) {
      errors[row.id] = !isFieldActive(row) ? `${row.name} is turned off` : `${row.name} is not available for this ticket's category`;
      return;
    }
    const result = validateFieldValue(row, value);
    if (!result.isValid) {
      errors[row.id] = result.error;
      return;
    }
    changes.set(row.id, { row, stored: result.normalized ?? null });
  });
  return { errors, changes: [...changes.values()] };
}

/**
 * Text that arrives from places that only carry text (workflow settings, e-mail forms, webhooks) -> the value the
 * field expects: a list for multi-select (JSON list or comma separated), true/false for yes/no. Everything else is left
 * to validateFieldValue.
 */
export function coerceTextValue(row, value) {
  if (typeof value !== 'string') return value;
  if (row.field_type === 'multi_select') {
    const t = value.trim();
    if (t === '') return value;
    if (t.startsWith('[')) {
      try {
        const parsed = JSON.parse(t);
        if (Array.isArray(parsed)) return parsed.map(String);
      } catch {
        // fall through to the comma list
      }
    }
    return t.split(',').map((x) => x.trim()).filter(Boolean);
  }
  return value;
}

/**
 * Validate values that are set by something other than the ticket form: a workflow step, an inbound channel, an import.
 *   input   { <field id or name>: value }   only the listed fields are touched; an empty value clears a field
 * Unlike validateNewTicketValues, fields that are not listed are never required here (an e-mail cannot carry them).
 * options.ignoreUnknown  names that match no field are skipped (the documented behaviour of the inbound webhook);
 *                        by default they are an error, so a typo in a workflow does not pass silently.
 * options.customer       the writer is a customer: staff-only fields do not exist for them.
 * @returns {{ errors: Record<string,string>, changes: Array<{ row, stored: string|null }>, skipped: string[] }}
 *   errors are keyed by field id, or by the given key when it matches no field.
 */
export function validateSuppliedValues(rows, input, { category, customer = false, ignoreUnknown = false } = {}) {
  const errors = {};
  const changes = new Map();
  const skipped = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { errors: { custom_fields: 'The custom field values must be given as field name and value pairs' }, changes: [], skipped };
  }
  const entries = Object.entries(input);
  if (entries.length > 500) return { errors: { custom_fields: 'At most 500 values can be saved at once' }, changes: [], skipped };
  for (const [key, raw] of entries) {
    const row = resolveKey(rows, key, category);
    if (!row || (customer && isStaffOnly(row))) {
      if (ignoreUnknown && !isUuid(key)) skipped.push(key);
      else errors[key] = `There is no custom field called "${key}" in this organization`;
      continue;
    }
    const value = coerceTextValue(row, raw);
    const emptyValue = value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);
    if (!emptyValue && (!isFieldActive(row) || !appliesToCategory(row, category))) {
      errors[row.id] = !isFieldActive(row) ? `${row.name} is turned off` : `${row.name} is not available for this ticket's category`;
      continue;
    }
    const result = validateFieldValue(row, value);
    if (!result.isValid) {
      errors[row.id] = result.error;
      continue;
    }
    changes.set(row.id, { row, stored: result.normalized ?? null });
  }
  return { errors, changes: [...changes.values()], skipped };
}

/** One plain sentence for a set of field errors ("Office: Must be one of: A, B. Seats: Must be a number"). */
export function describeFieldErrors(rows, errors) {
  const nameOf = (id) => rows.find((r) => r.id === id)?.name;
  return Object.entries(errors)
    .map(([key, message]) => {
      const name = nameOf(key);
      return name ? `${name}: ${message}` : message;
    })
    .join('. ');
}

/**
 * Details of a "custom_field_changed" history entry. from / to are the values as the UI works with them (text, list for
 * multi-select), fieldType lets the timeline show dates, yes/no and lists the way the field does.
 */
export function customFieldActivityDetails({ row, from, to }, lists) {
  const details = {
    field: row.name,
    fieldId: row.id,
    fieldType: row.field_type,
    from: parseStoredValue(row.field_type, from),
    to: parseStoredValue(row.field_type, to),
  };
  // dropdowns fed by a data source: the history keeps the labels people saw at the time
  const entry = lists?.get(row.id);
  if (entry?.known) {
    const labelOf = (v) => (v === null ? null : Array.isArray(v) ? v.map((x) => entry.labels.get(String(x)) ?? String(x)) : entry.labels.get(String(v)) ?? String(v));
    details.fromLabel = labelOf(details.from);
    details.toLabel = labelOf(details.to);
  }
  return details;
}

/** History details for a batch of changes ([{ row, from, to }]); looks the labels up once. */
export async function customFieldActivityDetailsFor(db, tenantId, changes) {
  const lists = await loadOptionLabels(db, tenantId, changes.map((c) => c.row)).catch(() => undefined);
  return changes.map((c) => customFieldActivityDetails(c, lists));
}

export function errorSummary(rows, errors) {
  const nameOf = (id) => rows.find((r) => r.id === id)?.name;
  return Object.entries(errors).map(([fieldId, message]) => ({ fieldId, name: nameOf(fieldId) || null, message }));
}

/** Insert/update/delete the values of one ticket. `changes`: [{ row, stored }] (stored null deletes the value). */
export async function writeTicketValues(db, tenantId, ticketId, changes) {
  const previous = new Map();
  if (changes.length) {
    const ids = changes.map((c) => c.row.id);
    const r = await db.query('SELECT field_id, value FROM custom_field_values WHERE ticket_id = $1 AND tenant_id = $2 AND field_id = ANY($3::uuid[])', [ticketId, tenantId, ids]);
    r.rows.forEach((x) => previous.set(x.field_id, x.value));
  }
  const changed = [];
  for (const { row, stored } of changes) {
    const before = previous.has(row.id) ? previous.get(row.id) : null;
    if (stored === null) {
      if (before !== null) await db.query('DELETE FROM custom_field_values WHERE ticket_id = $1 AND field_id = $2 AND tenant_id = $3', [ticketId, row.id, tenantId]);
    } else {
      await db.query(
        `INSERT INTO custom_field_values (ticket_id, field_id, value, tenant_id) VALUES ($1, $2, $3, $4)
         ON CONFLICT (ticket_id, field_id) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [ticketId, row.id, stored, tenantId]
      );
    }
    if (before !== stored) changed.push({ row, from: before, to: stored });
  }
  return changed;
}

/** The values of a ticket joined with their definitions, in the order of the field list. */
export async function readTicketValues(db, tenantId, ticketId, { customer = false, labels = false, refresh } = {}) {
  const r = await db.query(
    `SELECT cfv.id, cfv.field_id, cfv.value, cfd.name AS field_name, cfd.field_type, cfd.options, cfd.required, cfd.category,
            cfd.field_config, cfd.data_source_id
       FROM custom_field_values cfv JOIN custom_field_definitions cfd ON cfv.field_id = cfd.id
      WHERE cfv.ticket_id = $1 AND cfv.tenant_id = $2 AND cfd.tenant_id = $2
      ORDER BY cfd.order_index, cfd.name`,
    [ticketId, tenantId]
  );
  const visible = r.rows.filter((x) => !(customer && isStaffOnly(x)));
  const lists = labels ? await loadOptionLabels(db, tenantId, visible.map((x) => ({ id: x.field_id, field_type: x.field_type, options: x.options, data_source_id: x.data_source_id || null })), { refresh }) : null;
  return visible.map(({ field_config: cfg, ...x }) => {
    const value = parseStoredValue(x.field_type, x.value);
    return {
      ...x,
      options: optionStrings(x.options),
      value,
      ...(lists ? labelDisplay(x.field_type, value, lists.get(x.field_id)) : {}),
      is_active: isFieldActive({ field_config: cfg }),
      staff_only: isStaffOnly({ field_config: cfg }),
    };
  });
}

/**
 * SQL for the ticket search: tickets whose custom field shows a LABEL that matches the search text, although the stored value
 * is something else (a data source stores "emp-0042", people see "Maria Lopez"). Returns UNION branches that select
 * ticket ids. `p` is the SQL placeholder of the LIKE pattern, `customerOnly` the extra condition that hides staff-only fields
 * from customers; $1 is the tenant id, as everywhere in the list query.
 */
export function labelSearchBranches(p, customerOnly = '') {
  const tail = `WHERE v.tenant_id = $1 AND COALESCE(d.field_config->>'isActive', 'true') <> 'false'${customerOnly}
               AND jsonb_typeof(o) = 'object' AND o->>'label' ILIKE ${p}
               AND (v.value = COALESCE(o->>'value', o->>'label') OR (left(v.value, 1) = '[' AND v.value LIKE '%' || to_json(COALESCE(o->>'value', o->>'label'))::text || '%'))`;
  return `
      UNION SELECT v.ticket_id FROM custom_field_values v JOIN custom_field_definitions d ON d.id = v.field_id
             CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(d.options) = 'array' THEN d.options ELSE '[]'::jsonb END) o ${tail}
      UNION SELECT v.ticket_id FROM custom_field_values v JOIN custom_field_definitions d ON d.id = v.field_id
             JOIN data_source_cache c ON c.data_source_id = d.data_source_id AND c.tenant_id = v.tenant_id::text
             CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.raw_data) = 'array' THEN c.raw_data ELSE '[]'::jsonb END) o ${tail}`;
}

/** [{ value, label }] of a field's option list (options may be plain strings or { value, label }). */
export function normalizeOptions(options) {
  const list = Array.isArray(options) ? options : Array.isArray(options?.options) ? options.options : [];
  return list
    .filter((o) => o !== null && o !== undefined)
    .map((o) => (typeof o === 'object' ? { value: String(o.value ?? o.label), label: String(o.label ?? o.value) } : { value: String(o), label: String(o) }));
}

/**
 * What a stored value is called to people. Values are stored, labels are shown: a dropdown fed by a data source (or with
 * { label, value } options) keeps the value and shows the label.
 * @param {Array<{ id, field_type, options, data_source_id }>} rows  select / multi-select fields are looked at, others skipped
 * @param {{ refresh?: (row) => Promise<Array<{value,label}>|null> }} opts  how to fetch a source nobody has cached yet; without it
 *   (or when it fails) the list is "unknown" and the stored value is shown as it is.
 * @returns {Promise<Map<string, { known: boolean, labels: Map<string,string> }>>} by field id
 */
export async function loadOptionLabels(db, tenantId, rows, { refresh } = {}) {
  const out = new Map();
  const cache = new Map();
  for (const row of rows) {
    if (!['select', 'multi_select'].includes(row.field_type) || out.has(row.id)) continue;
    let list = null;
    if (row.data_source_id) {
      if (!cache.has(row.data_source_id)) {
        let items = null;
        try {
          // the newest cached copy, even when it is stale: a label does not expire the way the list's freshness does
          const c = await db.query(
            `SELECT raw_data FROM data_source_cache WHERE data_source_id = $1 AND tenant_id = $2 ORDER BY cached_at DESC LIMIT 1`,
            [row.data_source_id, String(tenantId)]
          );
          if (Array.isArray(c.rows[0]?.raw_data)) items = c.rows[0].raw_data;
          if (!items && refresh) items = await refresh(row);
        } catch {
          items = null; // the data source is unreachable: show stored values
        }
        cache.set(row.data_source_id, items);
      }
      list = cache.get(row.data_source_id);
    } else {
      list = row.options;
    }
    const known = Array.isArray(list);
    out.set(row.id, { known, labels: new Map(known ? normalizeOptions(list).map((o) => [o.value, o.label]) : []) });
  }
  return out;
}

/**
 * The display parts of one value: `value_label` (text, or a list for multi-select), `missing_values` (stored values that are no
 * longer in the list) and `list_known` (false when the list could not be read, so nobody is told a value is missing).
 */
export function labelDisplay(fieldType, value, entry) {
  if (!entry || value === null || value === undefined) return {};
  const values = Array.isArray(value) ? value.map(String) : [String(value)];
  const labelOf = (v) => (entry.labels.has(v) ? entry.labels.get(v) : v);
  const missing = entry.known ? values.filter((v) => !entry.labels.has(v)) : [];
  return {
    value_label: fieldType === 'multi_select' ? values.map(labelOf) : labelOf(values[0]),
    missing_values: missing,
    list_known: entry.known,
  };
}

/** Human readable text of a stored value (activity history, exports). */
export function displayValue(fieldType, stored, labels) {
  const v = parseStoredValue(fieldType, stored);
  if (v === null || v === undefined) return '';
  const labelOf = (x) => (labels && labels.has(String(x)) ? labels.get(String(x)) : x);
  if (Array.isArray(v)) return v.map(labelOf).join(', ');
  if (labels) return String(labelOf(v));
  if (fieldType === 'boolean') return v === 'true' ? 'Yes' : 'No';
  return String(v);
}

/**
 * The values of a ticket as workflows read them (`custom_field.<key>` in conditions and {{custom_field.<key>}} in
 * templates): keyed by the field name in lower case with underscores (the key the workflow designer offers), and also by the
 * exact name. Numbers and yes/no values are real numbers and booleans, multi-select values are lists.
 */
export async function readCustomFieldMap(db, tenantId, ticketId) {
  const out = {};
  for (const v of await readTicketValues(db, tenantId, ticketId)) {
    if (!v.is_active) continue;
    let value = v.value;
    if (v.field_type === 'number' && value !== null && Number.isFinite(Number(value))) value = Number(value);
    if (v.field_type === 'boolean') value = value === 'true';
    out[String(v.field_name).toLowerCase().replace(/\s+/g, '_')] = value;
    out[v.field_name] = value;
  }
  return out;
}
