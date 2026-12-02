import { describe, expect, it } from 'vitest';
import type { TicketField } from '@/lib/customFieldValues';
import { checkCustomFieldStep, controlValueToSetting, findCustomField, settingToControlValue, hasPlaceholder } from '@/lib/workflowCustomFields';

const f = (over: Partial<TicketField>): TicketField => ({
  id: over.id || 'id-' + over.name, name: 'X', field_type: 'text', is_required: false, options: [], display_order: 0, is_active: true, staff_only: false, ...over,
});
const fields = [
  f({ name: 'Office', field_type: 'select', options: ['Berlin', 'Paris'] }),
  f({ name: 'Seats', field_type: 'number', validation_rules: { min: 1, max: 50 } }),
  f({ name: 'Tools', field_type: 'multiselect', options: ['VPN', 'Mail'] }),
  f({ name: 'Approved', field_type: 'boolean' }),
  f({ name: 'Contract end', field_type: 'date' }),
  f({ name: 'Site', field_type: 'select', options: [], data_source_id: 'ds-1' }),
];

describe('workflow step "Update custom field"', () => {
  it('finds the field by id or name in any letter case', () => {
    expect(findCustomField(fields, 'office')?.name).toBe('Office');
    expect(findCustomField(fields, fields[1].id)?.name).toBe('Seats');
    expect(findCustomField(fields, 'Nope')).toBeUndefined();
    expect(findCustomField(fields, '')).toBeUndefined();
  });

  it('accepts only values that the field accepts, with plain reasons', () => {
    expect(checkCustomFieldStep(fields, 'Office', 'Berlin')).toBeNull();
    expect(checkCustomFieldStep(fields, 'Office', 'Mars')).toMatch(/Choose one of the options/);
    expect(checkCustomFieldStep(fields, 'Seats', '12')).toBeNull();
    expect(checkCustomFieldStep(fields, 'Seats', '99')).toMatch(/50 or less/);
    expect(checkCustomFieldStep(fields, 'Seats', 'many')).toMatch(/number/);
    expect(checkCustomFieldStep(fields, 'Contract end', '2026-02-31')).toMatch(/valid date/);
    expect(checkCustomFieldStep(fields, 'Tools', ['VPN', 'Fax'])).toMatch(/Choose from the options/);
    expect(checkCustomFieldStep(fields, 'Tools', 'VPN, Mail')).toBeNull();
    expect(checkCustomFieldStep(fields, 'Site', 'anything from the source')).toBeNull();
  });

  it('asks for a field and a value, and reports unknown fields', () => {
    expect(checkCustomFieldStep(fields, '', 'x')).toMatch(/Choose the custom field/);
    expect(checkCustomFieldStep(fields, 'Office', '')).toMatch(/Enter the value/);
    expect(checkCustomFieldStep(fields, 'Nope', 'x')).toMatch(/no custom field called "Nope"/);
    expect(checkCustomFieldStep(fields, 'Approved', 'false')).toBeNull();
    expect(checkCustomFieldStep(fields, 'Approved', 'maybe')).toMatch(/Yes or No/);
  });

  it('does not check what is filled in when the step runs, nor before the fields are loaded', () => {
    expect(hasPlaceholder('{{ticket.title}}')).toBe(true);
    expect(checkCustomFieldStep(fields, 'Office', '{{ticket.category}}')).toBeNull();
    expect(checkCustomFieldStep(null, 'Anything', 'x')).toBeNull();
  });

  it('keeps the value in the settings as plain text, "true"/"false" or a list', () => {
    const bool = fields[3];
    expect(controlValueToSetting(bool, true)).toBe('true');
    expect(controlValueToSetting(bool, false)).toBe('false');
    expect(settingToControlValue(bool, 'true')).toBe(true);
    const tools = fields[2];
    expect(controlValueToSetting(tools, ['VPN', 'Mail'])).toEqual(['VPN', 'Mail']);
    expect(settingToControlValue(tools, 'VPN, Mail')).toEqual(['VPN', 'Mail']);
    expect(settingToControlValue(tools, '["VPN"]')).toEqual(['VPN']);
    expect(controlValueToSetting(fields[0], '')).toBe('');
  });
});
