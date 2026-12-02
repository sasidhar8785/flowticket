import { afterEach, describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, installDateLocalization, resolveLocale, resolveTimeZone, setDatePreferences, describeTimeZone } from '@/lib/datetime';

const instant = '2026-12-02T23:30:00Z';

describe('date preferences', () => {
  afterEach(() => setDatePreferences(null));

  it('follows the browser when nothing is chosen', () => {
    setDatePreferences(null);
    expect(resolveLocale()).toBeUndefined();
    expect(resolveTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  });

  it('renders in the chosen time zone (the same instant is a different day in Tokyo)', () => {
    setDatePreferences({ timeZone: 'Pacific/Honolulu', language: 'en' });
    expect(formatDate(instant, { year: 'numeric', month: '2-digit', day: '2-digit' })).toContain('02');
    setDatePreferences({ timeZone: 'Asia/Tokyo', language: 'en', dateFormat: 'ymd' });
    expect(formatDate(instant, { year: 'numeric', month: '2-digit', day: '2-digit' })).toBe('2026-12-03');
  });

  it('applies the date format preference', () => {
    setDatePreferences({ timeZone: 'UTC', dateFormat: 'mdy' });
    expect(formatDate(instant, { year: 'numeric', month: '2-digit', day: '2-digit' })).toBe('12/02/2026');
    setDatePreferences({ timeZone: 'UTC', dateFormat: 'dmy' });
    expect(formatDate(instant, { year: 'numeric', month: '2-digit', day: '2-digit' })).toBe('02/12/2026');
  });

  it('uses the language for month names', () => {
    setDatePreferences({ timeZone: 'UTC', language: 'de' });
    expect(formatDate(instant, { month: 'long' })).toBe('Dezember');
  });

  it('shows a dash for missing or invalid values', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDateTime('not a date')).toBe('—');
  });

  it('makes Date#toLocaleString follow the preferences (installDateLocalization)', () => {
    installDateLocalization();
    setDatePreferences({ timeZone: 'Asia/Tokyo', dateFormat: 'ymd' });
    expect(new Date(instant).toLocaleDateString()).toBe('2026-12-03');
    // an explicit time zone wins
    expect(new Date(instant).toLocaleDateString('en-US', { timeZone: 'UTC' })).toBe('12/2/2026');
  });

  it('describes a zone with its offset', () => {
    expect(describeTimeZone('Asia/Kolkata', new Date(instant))).toBe('Asia/Kolkata (GMT+5:30)');
  });
});
