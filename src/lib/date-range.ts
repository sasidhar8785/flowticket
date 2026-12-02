/**
 * "Any time / last 24 hours / 7 days / 30 days / custom" date filter shared by the list screens. Custom dates are
 * calendar days (YYYY-MM-DD) in the signed-in user's time zone and are turned into inclusive UTC bounds for the API.
 */
import { resolveTimeZone } from '@/lib/datetime';

export type RangePreset = '' | '1d' | '7d' | '30d' | 'custom';

export const RANGE_PRESETS: Array<{ value: Exclude<RangePreset, 'custom'>; label: string; chip: string; hours?: number }> = [
  { value: '', label: 'Any time', chip: '' },
  { value: '1d', label: 'Last 24 hours', chip: 'Last 24 hours', hours: 24 },
  { value: '7d', label: 'Last 7 days', chip: 'Last 7 days', hours: 24 * 7 },
  { value: '30d', label: 'Last 30 days', chip: 'Last 30 days', hours: 24 * 30 },
];

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDateKey = (value: string) => {
  if (!DATE_KEY_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** Offset (ms) of `timeZone` from UTC at the instant `ms`. */
function zoneOffset(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(ms / 1000) * 1000;
}

/** UTC milliseconds of 00:00:00 on the calendar day `key` in `timeZone`. */
export function startOfDayMs(key: string, timeZone: string = resolveTimeZone()): number {
  const [y, m, d] = key.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let ms = guess - zoneOffset(guess, timeZone);
  ms = guess - zoneOffset(ms, timeZone);
  return ms;
}

/** Inclusive bounds as ISO strings; either end may be undefined. */
export function rangeBounds(
  range: RangePreset, from: string, to: string, now: number = Date.now(), timeZone: string = resolveTimeZone(),
): { start?: string; end?: string } {
  if (range === 'custom') {
    const out: { start?: string; end?: string } = {};
    if (isDateKey(from)) out.start = new Date(startOfDayMs(from, timeZone)).toISOString();
    if (isDateKey(to)) {
      const [y, m, d] = to.split('-').map(Number);
      const next = new Date(Date.UTC(y, m - 1, d + 1));
      const nextKey = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
      out.end = new Date(startOfDayMs(nextKey, timeZone) - 1).toISOString();
    }
    return out;
  }
  const preset = RANGE_PRESETS.find((p) => p.value === range);
  return preset?.hours ? { start: new Date(now - preset.hours * 3600_000).toISOString() } : {};
}

/** Text for the chip / button of an active range. */
export function describeRange(range: RangePreset, from: string, to: string, format: (key: string) => string): string {
  if (range === 'custom') {
    if (from && to) return `${format(from)} – ${format(to)}`;
    if (from) return `Since ${format(from)}`;
    return to ? `Until ${format(to)}` : '';
  }
  return RANGE_PRESETS.find((p) => p.value === range)?.chip ?? '';
}
