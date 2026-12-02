import { describe, expect, it } from 'vitest';
import { describeRange, isDateKey, rangeBounds, startOfDayMs } from './date-range';

describe('date range filter', () => {
  it('turns a calendar day into UTC bounds in the given time zone', () => {
    expect(new Date(startOfDayMs('2026-03-10', 'UTC')).toISOString()).toBe('2026-03-10T00:00:00.000Z');
    expect(new Date(startOfDayMs('2026-01-15', 'America/New_York')).toISOString()).toBe('2026-01-15T05:00:00.000Z');
    expect(new Date(startOfDayMs('2026-07-15', 'America/New_York')).toISOString()).toBe('2026-07-15T04:00:00.000Z');
    expect(new Date(startOfDayMs('2026-03-10', 'Asia/Kolkata')).toISOString()).toBe('2026-03-09T18:30:00.000Z');
  });

  it('makes a custom range inclusive of the whole last day', () => {
    expect(rangeBounds('custom', '2026-03-01', '2026-03-31', 0, 'UTC')).toEqual({ start: '2026-03-01T00:00:00.000Z', end: '2026-03-31T23:59:59.999Z' });
    expect(rangeBounds('custom', '', '2026-12-31', 0, 'UTC')).toEqual({ end: '2026-12-31T23:59:59.999Z' });
    expect(rangeBounds('custom', 'nope', '', 0, 'UTC')).toEqual({});
  });

  it('computes presets from now', () => {
    const now = Date.parse('2026-06-10T12:00:00Z');
    expect(rangeBounds('7d', '', '', now, 'UTC')).toEqual({ start: '2026-06-03T12:00:00.000Z' });
    expect(rangeBounds('1d', '', '', now, 'UTC')).toEqual({ start: '2026-06-09T12:00:00.000Z' });
    expect(rangeBounds('', '', '', now, 'UTC')).toEqual({});
  });

  it('validates date keys and describes ranges', () => {
    expect(isDateKey('2026-02-30')).toBe(false);
    expect(isDateKey('2026-02-28')).toBe(true);
    expect(isDateKey('02/28/2026')).toBe(false);
    expect(describeRange('30d', '', '', (k) => k)).toBe('Last 30 days');
    expect(describeRange('custom', '2026-01-01', '2026-01-31', (k) => k)).toBe('2026-01-01 – 2026-01-31');
    expect(describeRange('custom', '2026-01-01', '', (k) => k)).toBe('Since 2026-01-01');
  });
});
