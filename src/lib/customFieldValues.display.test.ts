import { describe, expect, it } from 'vitest';
import { displayItems } from '@/lib/customFieldValues';

describe('showing dropdown values (label shown, value stored)', () => {
  it('shows the label and keeps the stored value', () => {
    expect(displayItems('emp-1', { label: 'Maria Lopez', missing: [], listKnown: true })).toEqual([{ value: 'emp-1', text: 'Maria Lopez', missing: false }]);
  });
  it('falls back to the stored value, flags values that left the list, never blank', () => {
    expect(displayItems('emp-9', { label: 'emp-9', missing: ['emp-9'], listKnown: true })).toEqual([{ value: 'emp-9', text: 'emp-9', missing: true }]);
    expect(displayItems('emp-1')).toEqual([{ value: 'emp-1', text: 'emp-1', missing: false }]);
  });
  it('does not call a value missing when the list could not be read', () => {
    expect(displayItems('emp-1', { label: 'emp-1', missing: ['emp-1'], listKnown: false })[0].missing).toBe(false);
  });
  it('handles lists and empty values', () => {
    expect(displayItems(['a', 'b'], { label: ['Alpha', 'b'], missing: ['b'], listKnown: true }).map((i) => [i.text, i.missing])).toEqual([['Alpha', false], ['b', true]]);
    expect(displayItems('')).toEqual([]);
    expect(displayItems(null)).toEqual([]);
  });
});
