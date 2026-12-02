import { describe, it, expect } from 'vitest';
import {
  toTicketField, initialFieldValue, initialFieldValues, validateTicketFieldValue, validateTicketFieldValues, toApiValue, fromApiValue,
  formatTicketFieldValue, decodeSanitized, safeHttpUrl, isEmptyFieldValue,
} from '@/lib/customFieldValues';

const field = (field_type: string, extra: Record<string, unknown> = {}) =>
  toTicketField({ id: 'f1', name: 'Field', field_type, options: [], required: false, ...extra });

describe('toTicketField', () => {
  it('maps API types to form types and keeps what the form needs', () => {
    expect(field('multi_select', { options: ['a', 'b'] }).field_type).toBe('multiselect');
    expect(field('boolean').field_type).toBe('boolean');
    const dyn = field('select', { ui_type: 'searchable_select', data_source_id: 's1' });
    expect(dyn).toMatchObject({ field_type: 'select', searchable: true, data_source_id: 's1' });
    expect(field('weird').field_type).toBe('text');
    expect(toTicketField({ id: 'x', name: 'N', field_type: 'select', options: [{ label: 'A', value: 'a' }], required: true, order_index: 4, staff_only: true, is_active: false })).toMatchObject({
      options: ['a'], is_required: true, display_order: 4, staff_only: true, is_active: false,
    });
  });
});

describe('defaults', () => {
  it('starts from the default converted to the UI shape, else empty', () => {
    expect(initialFieldValue(field('text'))).toBe('');
    expect(initialFieldValue(field('multi_select'))).toEqual([]);
    expect(initialFieldValue(field('boolean'))).toBe(false);
    expect(initialFieldValue(field('boolean', { default_value: true }))).toBe(true);
    expect(initialFieldValue(field('number', { default_value: 5 }))).toBe('5');
    expect(initialFieldValue(field('multi_select', { default_value: 'a' }))).toEqual(['a']);
    expect(initialFieldValue(field('datetime', { default_value: '2026-12-01T08:30:00.000Z' }))).toMatch(/^2026-12-01T\d\d:\d\d$/);
    expect(initialFieldValues([field('text', { default_value: 'x' })])).toEqual({ f1: 'x' });
  });
});

describe('validation (same rules as the server)', () => {
  it('requires values and explains problems in plain words', () => {
    expect(validateTicketFieldValue(field('text', { required: true }), '  ')).toMatch(/required/);
    expect(validateTicketFieldValue(field('text'), '')).toBeNull();
    expect(validateTicketFieldValue(field('boolean', { required: true }), false)).toMatch(/Tick/);
    expect(validateTicketFieldValue(field('boolean', { required: true }), true)).toBeNull();
    expect(validateTicketFieldValue(field('number', { validation_rules: { min: -5, max: 5 } }), '-3.5')).toBeNull();
    expect(validateTicketFieldValue(field('number', { validation_rules: { max: 5 } }), '9')).toMatch(/5 or less/);
    expect(validateTicketFieldValue(field('number'), 'abc')).toMatch(/Enter a number/);
    expect(validateTicketFieldValue(field('number'), '0x10')).toMatch(/Enter a number/);
    expect(validateTicketFieldValue(field('date'), '2026-02-31')).toMatch(/valid date/);
    expect(validateTicketFieldValue(field('date'), '2026-02-28')).toBeNull();
    expect(validateTicketFieldValue(field('email'), 'a@b')).toMatch(/e-mail/);
    expect(validateTicketFieldValue(field('url'), 'javascript:alert(1)')).toMatch(/http/);
    expect(validateTicketFieldValue(field('url'), 'https://x.io')).toBeNull();
    expect(validateTicketFieldValue(field('select', { options: ['a'] }), 'b')).toMatch(/options/);
    expect(validateTicketFieldValue(field('select', { options: ['a'], data_source_id: 's' }), 'anything')).toBeNull();
    expect(validateTicketFieldValue(field('multiselect', { options: ['a'] }), ['a', 'z'])).toMatch(/options/);
    expect(validateTicketFieldValue(field('text', { validation_rules: { maxLength: 3 } }), 'abcd')).toMatch(/at most 3/);
    expect(validateTicketFieldValue(field('text', { validation_rules: { pattern: '^A-\\d+$', patternMessage: 'Use A-1' } }), 'B')).toBe('Use A-1');
    expect(validateTicketFieldValue(field('text'), 'x'.repeat(2001))).toMatch(/at most/);
    expect(validateTicketFieldValue(field('text', { validation_rules: { pattern: '(' } }), 'x')).toBeNull(); // a broken stored pattern never blocks people
  });

  it('collects errors by field id', () => {
    const fields = [field('text', { required: true }), toTicketField({ id: 'f2', name: 'Opt', field_type: 'text' })];
    expect(validateTicketFieldValues(fields, {})).toEqual({ f1: 'Field is required' });
  });
});

describe('API conversion and display', () => {
  it('sends clean values and reads stored ones back', () => {
    expect(toApiValue(field('boolean'), true)).toBe(true);
    expect(toApiValue(field('boolean'), false)).toBeNull();
    expect(toApiValue(field('text'), '  hi ')).toBe('hi');
    expect(toApiValue(field('text'), '')).toBeNull();
    expect(toApiValue(field('multi_select'), [])).toBeNull();
    expect(toApiValue(field('datetime'), '2026-12-25T23:30')).toBe(new Date('2026-12-25T23:30').toISOString());
    expect(fromApiValue(field('multi_select'), ['a'])).toEqual(['a']);
    expect(fromApiValue(field('boolean'), 'true')).toBe(true);
    expect(fromApiValue(field('datetime'), new Date('2026-12-25T23:30').toISOString())).toBe('2026-12-25T23:30');
    expect(fromApiValue(field('text'), 'a &lt; b')).toBe('a < b');
    expect(fromApiValue(field('text'), null)).toBe('');
  });

  it('formats values without shifting dates by time zone', () => {
    expect(formatTicketFieldValue(field('boolean'), 'true')).toBe('Yes');
    expect(formatTicketFieldValue(field('boolean'), undefined)).toBe('No');
    expect(formatTicketFieldValue(field('multi_select'), ['a', 'b'])).toBe('a, b');
    expect(formatTicketFieldValue(field('date'), '2026-12-25')).toContain('25');
    expect(formatTicketFieldValue(field('date'), '2026-12-25')).toContain('2026');
    expect(formatTicketFieldValue(field('number'), '-12.5')).toBe('-12.5');
    expect(formatTicketFieldValue(field('text'), '&lt;b&gt;')).toBe('<b>');
    expect(formatTicketFieldValue(field('text'), '')).toBe('');
  });

  it('decodes only the characters the API escapes, and only links http(s)', () => {
    expect(decodeSanitized('a &lt;b&gt; &amp; c')).toBe('a <b> &amp; c');
    expect(safeHttpUrl('https://x.io/a?b=1')).toBe('https://x.io/a?b=1');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('not a url')).toBeNull();
    expect(isEmptyFieldValue([])).toBe(true);
    expect(isEmptyFieldValue(0)).toBe(false);
  });
});
