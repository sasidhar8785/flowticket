import { describe, expect, it } from 'vitest';
import { describeActivity } from '@/lib/ticket-activity';
import { formatHistoryValue } from '@/lib/customFieldValues';
import type { TicketActivity } from '@/services/ticketService';

const activity = (changes: Record<string, unknown>, extra: Partial<TicketActivity> = {}): TicketActivity => ({
  id: '1', type: 'custom_field_changed', createdAt: '2026-01-01T00:00:00Z', actor: { id: 'u', name: 'Ann Agent', email: null }, source: 'user', workflow: null,
  field: null, from: null, to: null, comment: null, attachment: null, changes, ...extra,
});

describe('history of custom field changes', () => {
  it('shows old value -> new value, formatted per type', () => {
    expect(describeActivity(activity({ field: 'Seats', fieldType: 'number', from: '12', to: '1500' })).detail).toBe(`${(12).toLocaleString()} → ${(1500).toLocaleString()}`);
    expect(describeActivity(activity({ field: 'Approved', fieldType: 'boolean', from: 'false', to: 'true' })).detail).toBe('No → Yes');
    expect(describeActivity(activity({ field: 'Tools', fieldType: 'multi_select', from: ['VPN'], to: ['VPN', 'Mail'] })).detail).toBe('VPN → VPN, Mail');
    const date = describeActivity(activity({ field: 'Contract end', fieldType: 'date', from: '2026-01-31', to: '2026-02-03' })).detail as string;
    expect(date).toContain('→');
    expect(date).not.toContain('2026-02-03'); // a readable date, not the stored text
  });

  it('shows the label people knew for dropdown values, not the stored value', () => {
    const d = describeActivity(activity({ field: 'Owner', fieldType: 'select', from: 'emp-1', to: 'emp-2', fromLabel: 'Maria Lopez', toLabel: 'Tom Becker' }));
    expect(d.title).toBe('Changed Owner');
    expect(d.detail).toBe('Maria Lopez → Tom Becker');
  });

  it('says so when a value was set for the first time or cleared', () => {
    expect(describeActivity(activity({ field: 'Office', fieldType: 'select', from: null, to: 'Berlin' })).detail).toBe('empty → Berlin');
    const cleared = describeActivity(activity({ field: 'Office', fieldType: 'select', from: 'Berlin', to: null }));
    expect(cleared.title).toBe('Cleared Office');
    expect(cleared.detail).toBe('Berlin → empty');
  });

  it('still reads entries written before old values were kept', () => {
    expect(describeActivity(activity({ field: 'Office', from: null, to: 'Berlin' })).detail).toBe('Set to Berlin');
    expect(describeActivity(activity({ field: 'Office' })).title).toBe('Changed Office');
    expect(describeActivity(activity({ field: 'Office', to: 'Berlin' }, { source: 'workflow', workflow: { id: 'w', name: 'Auto' } })).byline).toBe('by Workflow Auto');
  });

  it('returns plain text: markup stays text, the API-escaped characters are restored for people', () => {
    expect(formatHistoryValue('text', 'a &lt;b&gt; c')).toBe('a <b> c');
    expect(formatHistoryValue('text', '<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
    expect(formatHistoryValue('text', 'x'.repeat(300)).length).toBe(120);
    expect(formatHistoryValue('select', '')).toBe('empty');
  });
});
