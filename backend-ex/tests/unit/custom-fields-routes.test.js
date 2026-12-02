import { describe, it, expect, vi } from 'vitest';
import { normalizeFieldInput, validateFieldValue, suggestName, rowToDynamic, uiTypeToDb, dbTypeToUi, slugify } from '../../microservices/ticket-service/custom-fields-routes.js';
import { FIELD_TEMPLATES, getTemplate } from '../../microservices/ticket-service/custom-field-templates.js';

describe('custom field type mapping', () => {
  it('maps UI types to the enum and back, remembering lossy ones', () => {
    expect(uiTypeToDb('multiselect')).toBe('multi_select');
    expect(uiTypeToDb('checkbox')).toBe('boolean');
    expect(uiTypeToDb('dynamic_select')).toBe('select');
    expect(uiTypeToDb('nope')).toBeNull();
    expect(dbTypeToUi('multi_select')).toBe('multiselect');
    expect(dbTypeToUi('select', { uiType: 'dynamic_select' })).toBe('dynamic_select');
    expect(dbTypeToUi('text', { uiType: 'dynamic_select' })).toBe('text');
    expect(slugify('Planned  Start (UTC)')).toBe('planned_start_utc');
  });

  it('normalizes input, keeping extras in field_config and clearing uiType when a plain type is used', () => {
    const { errors, value } = normalizeFieldInput({ name: ' Impact ', fieldType: 'dynamic_select', category: 'Inc', isRequired: true, staticOptions: ['a', 'a', 'b'], description: 'd', validation: { min: 1 } });
    expect(errors).toEqual([]);
    expect(value).toMatchObject({ name: 'Impact', field_type: 'select', category: 'Inc', required: true, options: ['a', 'b'] });
    expect(value.field_config).toMatchObject({ uiType: 'dynamic_select', description: 'd', validation: { min: 1 } });
    expect(normalizeFieldInput({ name: 'x', fieldType: 'select' }).value.field_config.uiType).toBeNull();
    expect(normalizeFieldInput({ name: 'x', fieldType: 'multi_select' }).value.field_config.uiType).toBeNull();
  });

  it('rejects bad input', () => {
    expect(normalizeFieldInput({ fieldType: 'text' }).errors).toContain('name is required');
    expect(normalizeFieldInput({ name: 'x', fieldType: 'blob' }).errors[0]).toMatch(/fieldType/);
    expect(normalizeFieldInput({ name: 'x', fieldType: 'text', validation: { pattern: '(' } }).errors[0]).toMatch(/regular expression/);
    expect(normalizeFieldInput({ name: 'x', fieldType: 'text', staticOptions: [1] }).errors[0]).toMatch(/staticOptions/);
    expect(normalizeFieldInput({ name: 'x', fieldType: 'text', dataSourceId: 'nope' }).errors[0]).toMatch(/dataSourceId/);
    expect(normalizeFieldInput('x').errors).toHaveLength(1);
    expect(normalizeFieldInput({ displayOrder: -1 }, { partial: true }).errors[0]).toMatch(/displayOrder/);
  });

  it('renders a definition row in the UI shape', () => {
    const dto = rowToDynamic({ id: 'i', tenant_id: 't', name: 'Impact Level', field_type: 'multi_select', options: ['a', { label: 'B', value: 'b' }], required: true, order_index: 3, category: 'Inc', field_config: { description: 'd' }, created_at: 'c', updated_at: 'u' });
    expect(dto).toMatchObject({ fieldKey: 'impact_level', fieldType: 'multiselect', staticOptions: ['a', 'B'], isRequired: true, displayOrder: 3, description: 'd', category: 'Inc' });
  });
});

describe('field value validation', () => {
  const f = (field_type, extra = {}) => ({ name: 'F', field_type, required: false, options: null, field_config: {}, ...extra });
  it('checks required, numbers with bounds, booleans, dates, e-mail, url', () => {
    expect(validateFieldValue(f('text', { required: true }), '').isValid).toBe(false);
    expect(validateFieldValue(f('number', { field_config: { validation: { min: 1, max: 5 } } }), 6).error).toMatch(/at most 5/);
    expect(validateFieldValue(f('number'), 'abc').isValid).toBe(false);
    expect(validateFieldValue(f('number'), '3.5').isValid).toBe(true);
    expect(validateFieldValue(f('boolean'), 'maybe').isValid).toBe(false);
    expect(validateFieldValue(f('date'), 'not a date').isValid).toBe(false);
    expect(validateFieldValue(f('date'), '2026-01-31').isValid).toBe(true);
    expect(validateFieldValue(f('email'), 'a@b').isValid).toBe(false);
    expect(validateFieldValue(f('url'), 'javascript:alert(1)').isValid).toBe(false);
    expect(validateFieldValue(f('url'), 'https://x.io').isValid).toBe(true);
  });
  it('checks options, lengths and patterns', () => {
    expect(validateFieldValue(f('select', { options: ['a', 'b'] }), 'c').isValid).toBe(false);
    expect(validateFieldValue(f('select', { options: ['a', 'b'] }), 'a').isValid).toBe(true);
    expect(validateFieldValue(f('select', { options: ['a'], field_config: { uiType: 'dynamic_select' } }), 'zzz').isValid).toBe(true);
    expect(validateFieldValue(f('multi_select', { options: ['a', 'b'] }), ['a', 'x']).isValid).toBe(false);
    expect(validateFieldValue(f('multi_select'), 'a').isValid).toBe(false);
    expect(validateFieldValue(f('text', { field_config: { validation: { maxLength: 3 } } }), 'abcd').isValid).toBe(false);
    expect(validateFieldValue(f('text', { field_config: { validation: { pattern: '^A-\\d+$' } } }), 'A-12').isValid).toBe(true);
    expect(validateFieldValue(f('text', { field_config: { validation: { pattern: '^A-\\d+$' } } }), 'B').isValid).toBe(false);
  });
  it('suggests the first free name', () => {
    expect(suggestName('Impact', ['impact', 'Impact 2'])).toBe('Impact 3');
  });
});

describe('built-in templates', () => {
  it('are well formed: valid types, unique names, valid regexes', () => {
    expect(FIELD_TEMPLATES.length).toBeGreaterThanOrEqual(5);
    for (const t of FIELD_TEMPLATES) {
      expect(getTemplate(t.id)).toBe(t);
      const names = new Set();
      for (const field of t.fields) {
        const { errors } = normalizeFieldInput({ ...field, category: t.category });
        expect(errors, `${t.id}/${field.name}`).toEqual([]);
        expect(names.has(field.name.toLowerCase())).toBe(false);
        names.add(field.name.toLowerCase());
      }
    }
    expect(getTemplate('nope')).toBeNull();
  });
});
