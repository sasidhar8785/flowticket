import { describe, it, expect } from 'vitest';
import {
  appliesToCategory, isFieldActive, isStaffOnly, fieldsForTicket, validateNewTicketValues, validateTicketValueUpdate,
  parseStoredValue, toDefinitionView, displayValue, errorSummary, validateSuppliedValues, coerceTextValue, describeFieldErrors, customFieldActivityDetails,
  customFieldActivityDetailsFor, loadOptionLabels, labelDisplay, normalizeOptions, labelSearchBranches,
} from '../../microservices/ticket-service/lib/custom-field-values.js';
import { validateFieldValue, legacyBodyToInput, normalizeFieldInput } from '../../microservices/ticket-service/custom-fields-routes.js';
import { setTicketCustomFieldValues } from '../../shared/ticket-custom-fields.js';
import { normalizeActivity } from '../../microservices/ticket-service/lib/activity.js';
import { customFieldMapFromRows, resolveField } from '../../microservices/workflow-service/workflowUtils.js';

let n = 0;
const uid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const row = (name, field_type, extra = {}) => ({ id: uid(), name, field_type, required: false, options: null, category: null, field_config: {}, order_index: 0, ...extra });

describe('which fields a ticket gets', () => {
  it('applies fields without a category everywhere and others to their category only (any letter case)', () => {
    expect(appliesToCategory(row('A', 'text'), 'Hardware')).toBe(true);
    expect(appliesToCategory(row('A', 'text', { category: '  ' }), 'Hardware')).toBe(true);
    expect(appliesToCategory(row('A', 'text', { category: 'hardware' }), 'Hardware')).toBe(true);
    expect(appliesToCategory(row('A', 'text', { category: 'Billing' }), 'Hardware')).toBe(false);
  });

  it('hides inactive fields, and staff-only fields from customers', () => {
    const rows = [row('open', 'text'), row('off', 'text', { field_config: { isActive: false } }), row('internal', 'text', { field_config: { visibility: 'staff' } })];
    expect(isFieldActive(rows[1])).toBe(false);
    expect(isStaffOnly(rows[2])).toBe(true);
    expect(fieldsForTicket(rows, 'X').map((r) => r.name)).toEqual(['open', 'internal']);
    expect(fieldsForTicket(rows, 'X', { customer: true }).map((r) => r.name)).toEqual(['open']);
  });
});

describe('values sent with a new ticket', () => {
  const num = row('Impact score', 'number', { required: true, category: 'Hardware', field_config: { validation: { min: 0, max: 10 } } });
  const color = row('Color', 'select', { options: ['Red', 'Green'], field_config: { defaultValue: 'Green' } });
  const secret = row('Internal', 'text', { field_config: { visibility: 'staff' } });
  const off = row('Old', 'text', { field_config: { isActive: false } });
  const rows = [num, color, secret, off];

  it('accepts ids and names, applies defaults, stores canonical text', () => {
    const r = validateNewTicketValues(rows, { [num.id]: ' 7.50 ', Internal: 'x' }, { category: 'hardware' });
    expect(r.errors).toEqual({});
    expect(r.values.get(num.id)).toBe('7.50');
    expect(r.values.get(color.id)).toBe('Green'); // default
    expect(r.values.get(secret.id)).toBe('x');
    expect(r.names['Impact score']).toBe(' 7.50 ');
  });

  it('enforces required and validation per field with the field id as key', () => {
    expect(validateNewTicketValues(rows, {}, { category: 'Hardware' }).errors[num.id]).toMatch(/required/);
    expect(validateNewTicketValues(rows, { [num.id]: 11 }, { category: 'Hardware' }).errors[num.id]).toMatch(/at most 10/);
    expect(validateNewTicketValues(rows, { [num.id]: 1, [color.id]: 'Blue' }, { category: 'Hardware' }).errors[color.id]).toMatch(/one of/);
  });

  it('does not require a field of another category', () => {
    expect(validateNewTicketValues(rows, {}, { category: 'Billing' }).errors).toEqual({});
  });

  it('rejects unknown ids, inactive fields and staff-only fields from customers; ignores unknown names', () => {
    const missing = uid();
    const r = validateNewTicketValues(rows, { [num.id]: 1, [missing]: 'x', [off.id]: 'y', [secret.id]: 'z', 'No such field': 'q' }, { category: 'Hardware', customer: true });
    expect(r.errors[missing]).toMatch(/does not exist/);
    expect(r.errors[off.id]).toMatch(/not available/);
    expect(r.errors[secret.id]).toMatch(/does not exist/);
    expect(r.values.has(secret.id)).toBe(false);
    expect(r.errors['No such field']).toBeUndefined();
    expect(r.names['No such field']).toBe('q');
  });

  it('rejects a body that is not an object', () => {
    expect(validateNewTicketValues(rows, ['x'], { category: 'X' }).errors.custom_fields).toBeTruthy();
  });

  it('prefers the field of the ticket category when two fields share a name', () => {
    const a = row('Site', 'text', { category: 'Billing' });
    const b = row('Site', 'text', { category: 'Hardware' });
    const r = validateNewTicketValues([a, b], { Site: 'Berlin' }, { category: 'Hardware' });
    expect(r.values.get(b.id)).toBe('Berlin');
    expect(r.values.has(a.id)).toBe(false);
  });
});

describe('updating values on an existing ticket', () => {
  const num = row('N', 'number', { required: true });
  const txt = row('T', 'text', { category: 'Billing' });
  const off = row('O', 'text', { field_config: { isActive: false } });
  const rows = [num, txt, off];

  it('validates only the listed fields; empty clears', () => {
    const r = validateTicketValueUpdate(rows, [{ fieldId: txt.id, value: 'hello' }], { category: 'Billing' });
    expect(r.errors).toEqual({});
    expect(r.changes).toEqual([{ row: txt, stored: 'hello' }]);
    expect(validateTicketValueUpdate(rows, [{ fieldId: txt.id, value: '' }], { category: 'Billing' }).changes[0].stored).toBeNull();
  });

  it('refuses unknown, malformed, wrong-category and inactive fields and bad values', () => {
    const e = (items) => validateTicketValueUpdate(rows, items, { category: 'Hardware' }).errors;
    expect(e([{ fieldId: 'nope', value: 'x' }]).nope).toMatch(/does not exist/);
    expect(e([{ fieldId: uid(), value: 'x' }])).not.toEqual({});
    expect(e([null])['#1']).toBeTruthy();
    expect(e([{ fieldId: txt.id, value: 'x' }])[txt.id]).toMatch(/category/);
    expect(e([{ fieldId: off.id, value: 'x' }])[off.id]).toMatch(/turned off/);
    expect(e([{ fieldId: num.id, value: 'abc' }])[num.id]).toMatch(/number/);
    expect(e([{ fieldId: num.id, value: '' }])[num.id]).toMatch(/required/);
    expect(validateTicketValueUpdate(rows, 'x', { category: 'X' }).errors.fieldValues).toBeTruthy();
    // clearing a value of a turned-off field stays possible
    expect(e([{ fieldId: off.id, value: '' }])).toEqual({});
  });

  it('summarises errors with field names', () => {
    expect(errorSummary(rows, { [num.id]: 'bad' })).toEqual([{ fieldId: num.id, name: 'N', message: 'bad' }]);
  });
});

describe('value validation and canonical storage', () => {
  const f = (field_type, extra = {}) => ({ name: 'F', field_type, required: false, options: null, field_config: {}, ...extra });
  it('normalises numbers, booleans, dates, date-times, multi-selects', () => {
    expect(validateFieldValue(f('number'), ' -12.50 ').normalized).toBe('-12.50');
    expect(validateFieldValue(f('number'), 1e3).normalized).toBe('1000');
    expect(validateFieldValue(f('number'), '0x10').isValid).toBe(false);
    expect(validateFieldValue(f('number'), '1e400').isValid).toBe(false);
    expect(validateFieldValue(f('number'), true).isValid).toBe(false);
    expect(validateFieldValue(f('boolean'), 'TRUE').normalized).toBe('true');
    expect(validateFieldValue(f('date'), '2026-02-28').normalized).toBe('2026-02-28');
    expect(validateFieldValue(f('date'), '2026-02-31').isValid).toBe(false);
    expect(validateFieldValue(f('date'), '2026-12-01T10:00:00Z').isValid).toBe(false);
    expect(validateFieldValue(f('datetime'), '2026-12-01T10:30:00+02:00').normalized).toBe('2026-12-01T08:30:00.000Z');
    expect(validateFieldValue(f('datetime'), '2026-12-01T10:30').normalized).toBe('2026-12-01T10:30:00.000Z'); // no zone = UTC
    expect(validateFieldValue(f('datetime'), 'tomorrow').isValid).toBe(false);
    expect(validateFieldValue(f('multi_select', { options: ['a', 'b'] }), ['a', 'a', 'b']).normalized).toBe('["a","b"]');
  });

  it('treats an unticked required checkbox as no answer', () => {
    expect(validateFieldValue(f('boolean', { required: true }), false).isValid).toBe(false);
    expect(validateFieldValue(f('boolean', { required: true }), true).isValid).toBe(true);
    expect(validateFieldValue(f('boolean'), false).normalized).toBe('false');
  });

  it('caps text lengths and keeps HTML as plain text', () => {
    expect(validateFieldValue(f('text'), 'x'.repeat(2001)).isValid).toBe(false);
    expect(validateFieldValue(f('textarea'), 'x'.repeat(20000)).isValid).toBe(true);
    expect(validateFieldValue(f('textarea'), 'x'.repeat(20001)).isValid).toBe(false);
    expect(validateFieldValue(f('text'), '<script>alert(1)</script> 😀').normalized).toBe('<script>alert(1)</script> 😀');
    expect(validateFieldValue(f('text', { field_config: { validation: { pattern: '^A$', patternMessage: 'Use A' } } }), 'B').error).toBe('Use A');
    expect(validateFieldValue(f('email'), 'a@b.co').isValid).toBe(true);
  });
});

describe('field definitions: input and views', () => {
  it('maps the older column-name body to the UI shape', () => {
    const input = legacyBodyToInput({ name: 'X', field_type: 'checkbox', required: true, order_index: 3, options: { options: ['a', { value: 'b' }] }, category: 'Hardware', default_value: true, is_active: false });
    expect(input).toMatchObject({ name: 'X', fieldType: 'checkbox', isRequired: true, displayOrder: 3, staticOptions: ['a', 'b'], category: 'Hardware', defaultValue: true, isActive: false });
    expect('description' in legacyBodyToInput({ name: 'X' })).toBe(false);
  });

  it('keeps active, staff-only and default in field_config and checks the default', () => {
    const ok = normalizeFieldInput({ name: 'Color', fieldType: 'select', staticOptions: ['a', 'b'], defaultValue: 'a', staffOnly: true, isActive: false });
    expect(ok.errors).toEqual([]);
    expect(ok.value.field_config).toMatchObject({ defaultValue: 'a', visibility: 'staff', isActive: false });
    expect(normalizeFieldInput({ name: 'C', fieldType: 'select', staticOptions: ['a'], defaultValue: 'z' }).errors[0]).toMatch(/default value/);
    expect(normalizeFieldInput({ name: 'C', fieldType: 'select' }).errors).toContain('Add at least one option');
    expect(normalizeFieldInput({ name: 'C', fieldType: 'dynamic_select' }).errors[0]).toMatch(/data source/);
    expect(normalizeFieldInput({ name: 'C', fieldType: 'number', validation: { min: 5, max: 1 } }).errors[0]).toMatch(/smallest/);
    expect(normalizeFieldInput({ name: 'C', fieldType: 'number', validation: { min: 'abc' } }).errors[0]).toMatch(/validation.min/);
    expect(normalizeFieldInput({ staffOnly: false }, { partial: true }).value.field_config.visibility).toBeNull();
    expect(normalizeFieldInput({ name: 'C', fieldType: 'text', description: null }).errors).toEqual([]); // null clears the help text
  });

  it('renders definitions for ticket forms', () => {
    const view = toDefinitionView(row('Where', 'select', { options: [{ label: 'B', value: 'b' }, 'c'], required: true, category: 'Hardware', field_config: { description: 'help', defaultValue: 'b', validation: { min: 1 }, uiType: 'searchable_select' } }));
    expect(view).toMatchObject({ name: 'Where', field_type: 'select', ui_type: 'searchable_select', options: ['b', 'c'], required: true, category: 'Hardware', description: 'help', default_value: 'b', is_active: true, staff_only: false });
  });

  it('parses and prints stored values', () => {
    expect(parseStoredValue('multi_select', '["a","b"]')).toEqual(['a', 'b']);
    expect(parseStoredValue('multi_select', '{a,b}')).toEqual(['a', 'b']);
    expect(parseStoredValue('multi_select', 'solo')).toEqual(['solo']);
    expect(parseStoredValue('text', null)).toBeNull();
    expect(displayValue('boolean', 'true')).toBe('Yes');
    expect(displayValue('multi_select', '["a","b"]')).toBe('a, b');
  });
});

describe('custom field values in workflow conditions', () => {
  it('builds the map conditions read and resolves custom_field.<key>', () => {
    const map = customFieldMapFromRows([
      { name: 'Office Location', field_type: 'select', value: 'Berlin' },
      { name: 'Impact score', field_type: 'number', value: '7.5' },
      { name: 'Needs approval', field_type: 'boolean', value: 'true' },
      { name: 'Tags', field_type: 'multi_select', value: '["a","b"]' },
    ]);
    expect(map).toMatchObject({ office_location: 'Berlin', 'Office Location': 'Berlin', impact_score: 7.5, needs_approval: true, tags: ['a', 'b'] });
    const ctx = { ticket: { priority: 'low', custom_fields: map } };
    expect(resolveField(ctx, 'custom_field.office_location')).toBe('Berlin');
    expect(resolveField(ctx, 'custom_field.impact_score')).toBe(7.5);
    expect(resolveField(ctx, 'custom_field.missing')).toBeUndefined();
  });
});

describe('values set by workflows, inbound channels and imports', () => {
  const rows = () => [
    row('Office', 'select', { options: ['Berlin', 'Paris'], required: true }),
    row('Seats', 'number', { field_config: { validation: { min: 1, max: 50 } } }),
    row('Tools', 'multi_select', { options: ['VPN', 'Mail'] }),
    row('Billing ref', 'text', { category: 'Billing' }),
    row('Internal flag', 'text', { field_config: { visibility: 'staff' } }),
    row('Old field', 'text', { field_config: { isActive: false } }),
  ];

  it('only touches the listed fields: a missing required field is not an error here', () => {
    const r = rows();
    const out = validateSuppliedValues(r, { Seats: '12' }, { category: 'Hardware' });
    expect(out.errors).toEqual({});
    expect(out.changes.map((c) => [c.row.name, c.stored])).toEqual([['Seats', '12']]);
  });

  it('rejects wrong types, options and ranges with plain reasons, keyed by field id', () => {
    const r = rows();
    const out = validateSuppliedValues(r, { Office: 'Rome', Seats: '99', Tools: 'VPN, Fax' }, { category: 'Hardware' });
    expect(out.changes).toEqual([]);
    expect(describeFieldErrors(r, out.errors)).toBe('Office: Must be one of: Berlin, Paris. Seats: Must be at most 50. Tools: Values must be among: VPN, Mail');
  });

  it('refuses unknown names unless told to skip them, accepts ids and names in any case', () => {
    const r = rows();
    expect(validateSuppliedValues(r, { Nope: 'x' }, { category: 'X' }).errors).toEqual({ Nope: 'There is no custom field called "Nope" in this organization' });
    const lenient = validateSuppliedValues(r, { Nope: 'x', office: 'Paris' }, { category: 'X', ignoreUnknown: true });
    expect(lenient.errors).toEqual({});
    expect(lenient.skipped).toEqual(['Nope']);
    expect(lenient.changes[0].stored).toBe('Paris');
    expect(validateSuppliedValues(r, { [r[1].id]: 5 }, { category: 'X' }).changes[0].stored).toBe('5');
    expect(validateSuppliedValues(r, { '00000000-0000-4000-8000-00000000ffff': 5 }, { category: 'X', ignoreUnknown: true }).errors).toHaveProperty('00000000-0000-4000-8000-00000000ffff');
  });

  it('respects category, inactive and staff-only rules; clearing is always allowed', () => {
    const r = rows();
    expect(validateSuppliedValues(r, { 'Billing ref': 'INV-1' }, { category: 'Hardware' }).errors[r[3].id]).toMatch(/not available for this ticket's category/);
    expect(validateSuppliedValues(r, { 'Billing ref': 'INV-1' }, { category: 'billing' }).errors).toEqual({});
    expect(validateSuppliedValues(r, { 'Old field': 'x' }, { category: 'X' }).errors[r[5].id]).toMatch(/turned off/);
    expect(validateSuppliedValues(r, { 'Old field': '' }, { category: 'X' }).changes).toEqual([{ row: r[5], stored: null }]);
    expect(validateSuppliedValues(r, { 'Internal flag': 'x' }, { category: 'X' }).errors).toEqual({});
    expect(validateSuppliedValues(r, { 'Internal flag': 'x' }, { category: 'X', customer: true }).errors).toEqual({ 'Internal flag': 'There is no custom field called "Internal flag" in this organization' });
    expect(validateSuppliedValues(r, { 'Internal flag': 'x' }, { category: 'X', customer: true, ignoreUnknown: true }).skipped).toEqual(['Internal flag']);
  });

  it('rejects anything that is not a name to value object', () => {
    expect(validateSuppliedValues(rows(), ['a'], {}).errors).toHaveProperty('custom_fields');
    expect(validateSuppliedValues(rows(), null, {}).errors).toHaveProperty('custom_fields');
  });

  it('turns text into a list for multi-select fields', () => {
    const f = row('T', 'multi_select');
    expect(coerceTextValue(f, 'a, b')).toEqual(['a', 'b']);
    expect(coerceTextValue(f, '["a","b"]')).toEqual(['a', 'b']);
    expect(coerceTextValue(f, '  ')).toBe('  ');
    expect(coerceTextValue(row('N', 'number'), '5')).toBe('5');
  });

  it('setTicketCustomFieldValues: tenant scoped, validates before writing, reports the reason', async () => {
    const r = rows();
    const queries = [];
    const db = {
      async query(sql, params) {
        queries.push([sql.replace(/\s+/g, ' ').trim(), params]);
        if (/^SELECT category FROM tickets/.test(sql.trim())) return { rows: params[0] === 'T-1' && params[1] === 'tenant-a' ? [{ category: 'Hardware' }] : [] };
        if (/FROM custom_field_definitions/.test(sql)) return { rows: params[0] === 'tenant-a' ? r : [] };
        return { rows: [] };
      },
    };
    expect(await setTicketCustomFieldValues(db, { tenantId: 'tenant-b', ticketId: 'T-1', values: { Seats: 1 } })).toMatchObject({ ok: false, code: 'TICKET_NOT_FOUND' });
    const bad = await setTicketCustomFieldValues(db, { tenantId: 'tenant-a', ticketId: 'T-1', values: { Seats: 1000 } });
    expect(bad).toMatchObject({ ok: false, code: 'INVALID_CUSTOM_FIELD', reason: 'Seats: Must be at most 50' });
    expect(queries.some(([sql]) => /INSERT INTO custom_field_values/.test(sql))).toBe(false);
    const good = await setTicketCustomFieldValues(db, { tenantId: 'tenant-a', ticketId: 'T-1', values: { Seats: 7 } });
    expect(good.ok).toBe(true);
    expect(good.changed).toEqual([{ row: r[1], from: null, to: '7' }]);
    const insert = queries.find(([sql]) => /INSERT INTO custom_field_values/.test(sql));
    expect(insert[1]).toEqual(['T-1', r[1].id, '7', 'tenant-a']);
    const dry = await setTicketCustomFieldValues(db, { tenantId: 'tenant-a', ticketId: 'T-1', values: { Seats: 8 }, validateOnly: true });
    expect(dry.ok).toBe(true);
    expect(queries.filter(([sql]) => /INSERT INTO custom_field_values/.test(sql))).toHaveLength(1);
  });
});

describe('history entries of custom field changes', () => {
  it('keeps old and new value with the field type; older rows that only know the new value still show it', () => {
    const f = row('Contract end', 'date');
    const details = customFieldActivityDetails({ row: f, from: '2026-01-01', to: '2026-02-03' });
    expect(details).toEqual({ field: 'Contract end', fieldId: f.id, fieldType: 'date', from: '2026-01-01', to: '2026-02-03' });
    const multi = customFieldActivityDetails({ row: row('Tools', 'multi_select'), from: null, to: '["a","b"]' });
    expect(multi).toMatchObject({ from: null, to: ['a', 'b'] });
    const event = normalizeActivity({ id: 1, action: 'custom_field_changed', details, created_at: 'x', user_id: null });
    expect(event.changes).toEqual({ field: 'Contract end', fieldId: f.id, fieldType: 'date', from: '2026-01-01', to: '2026-02-03', fromLabel: null, toLabel: null });
    const old = normalizeActivity({ id: 2, action: 'custom_field_changed', details: { source: 'workflow', field: 'Office', value: 'Berlin' }, created_at: 'x', user_id: null });
    expect(old.changes).toEqual({ field: 'Office', fieldId: null, fieldType: null, from: null, to: 'Berlin', fromLabel: null, toLabel: null });
  });
});

describe('labels of dropdown values (value stored, label shown)', () => {
  const sourceField = () => row('Owner', 'select', { data_source_id: 'ds-1', field_config: { uiType: 'dynamic_select' } });
  const dbWith = (cached) => ({
    async query(sql, params) {
      if (/FROM data_source_cache/.test(sql)) return { rows: cached && params[0] === 'ds-1' && params[1] === 'tenant-a' ? [{ raw_data: cached }] : [] };
      return { rows: [] };
    },
  });
  const people = [{ value: 'emp-1', label: 'Maria Lopez' }, { value: 'emp-2', label: 'Tom Becker' }];

  it('reads the labels from the cached copy of the data source, per tenant', async () => {
    const f = sourceField();
    const lists = await loadOptionLabels(dbWith(people), 'tenant-a', [f]);
    expect(lists.get(f.id)).toMatchObject({ known: true });
    expect(labelDisplay('select', 'emp-1', lists.get(f.id))).toEqual({ value_label: 'Maria Lopez', missing_values: [], list_known: true });
    const other = await loadOptionLabels(dbWith(people), 'tenant-b', [f]);
    expect(other.get(f.id).known).toBe(false);
  });

  it('keeps the stored value and flags it when it is no longer in the list; never blank', async () => {
    const f = sourceField();
    const lists = await loadOptionLabels(dbWith(people), 'tenant-a', [f]);
    expect(labelDisplay('select', 'emp-9', lists.get(f.id))).toEqual({ value_label: 'emp-9', missing_values: ['emp-9'], list_known: true });
    expect(labelDisplay('multi_select', ['emp-2', 'emp-9'], lists.get(f.id))).toEqual({ value_label: ['Tom Becker', 'emp-9'], missing_values: ['emp-9'], list_known: true });
  });

  it('when the source cannot be read the stored value is shown and nobody is told it is missing', async () => {
    const f = sourceField();
    const lists = await loadOptionLabels(dbWith(null), 'tenant-a', [f], { refresh: async () => { throw new Error('down'); } });
    expect(labelDisplay('select', 'emp-1', lists.get(f.id))).toEqual({ value_label: 'emp-1', missing_values: [], list_known: false });
    const fetched = await loadOptionLabels(dbWith(null), 'tenant-a', [f], { refresh: async () => people });
    expect(labelDisplay('select', 'emp-2', fetched.get(f.id)).value_label).toBe('Tom Becker');
  });

  it('uses the labels of static { label, value } options, and ignores other field types', async () => {
    const f = row('Impact', 'select', { options: [{ label: 'Very high', value: 'p1' }, 'plain'] });
    const t = row('Note', 'text');
    const lists = await loadOptionLabels(dbWith(null), 'tenant-a', [f, t]);
    expect(lists.has(t.id)).toBe(false);
    expect(labelDisplay('select', 'p1', lists.get(f.id)).value_label).toBe('Very high');
    expect(labelDisplay('select', 'plain', lists.get(f.id)).value_label).toBe('plain');
    expect(normalizeOptions({ options: ['a'] })).toEqual([{ value: 'a', label: 'a' }]);
  });

  it('prints labels in exports and keeps values that are not in the list', () => {
    const labels = new Map([['emp-1', 'Maria Lopez']]);
    expect(displayValue('select', 'emp-1', labels)).toBe('Maria Lopez');
    expect(displayValue('select', 'emp-9', labels)).toBe('emp-9');
    expect(displayValue('multi_select', '["emp-1","emp-9"]', labels)).toBe('Maria Lopez, emp-9');
    expect(displayValue('select', 'emp-1')).toBe('emp-1');
  });

  it('history keeps the labels of the time, and the search can match a label', async () => {
    const f = sourceField();
    const [d] = await customFieldActivityDetailsFor(dbWith(people), 'tenant-a', [{ row: f, from: 'emp-1', to: 'emp-2' }]);
    expect(d).toMatchObject({ from: 'emp-1', to: 'emp-2', fromLabel: 'Maria Lopez', toLabel: 'Tom Becker', fieldType: 'select' });
    const sql = labelSearchBranches('$7', " AND x = 1");
    expect(sql).toMatch(/UNION SELECT v\.ticket_id/);
    expect(sql).toMatch(/o->>'label' ILIKE \$7/);
    expect(sql).toMatch(/data_source_cache/);
    expect(sql.match(/AND x = 1/g)).toHaveLength(2);
  });
});
