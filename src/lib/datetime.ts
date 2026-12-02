/**
 * Date and time rendering that follows the signed-in user's Profile > Preferences (time zone, language, date format).
 *
 *  - `formatDate` / `formatDateTime` / `formatTime` are the helpers to use in new code.
 *  - `installDateLocalization()` (called once from main.tsx) makes the existing `Date#toLocaleString`,
 *    `toLocaleDateString` and `toLocaleTimeString` calls honour the same preferences when they do not pass their own
 *    `timeZone` / locale, so every page picks them up without being rewritten.
 *
 * With nothing chosen (every field empty) the browser's own time zone and locale are used, exactly as before.
 */
import { useSyncExternalStore } from 'react';

export type DateFormatPreference = 'locale' | 'mdy' | 'dmy' | 'ymd';

export interface DatePreferences {
  /** IANA time zone, e.g. "Europe/London"; empty = the browser's time zone. */
  timeZone?: string | null;
  /** Language code, e.g. "de"; used for month names and number style. */
  language?: string | null;
  dateFormat?: DateFormatPreference | null;
}

const STORAGE_KEY = 'flowticket_date_prefs';

// A locale whose default numeric date layout is the wanted one (month-day-year, day-month-year, year-month-day).
const LOCALE_FOR_FORMAT: Record<Exclude<DateFormatPreference, 'locale'>, string> = {
  mdy: 'en-US',
  dmy: 'en-GB',
  ymd: 'en-CA',
};

export const LANGUAGE_LOCALES: Record<string, string> = {
  en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', pt: 'pt-PT', it: 'it-IT', nl: 'nl-NL', ja: 'ja-JP', zh: 'zh-CN', hi: 'hi-IN',
};

function readStored(): DatePreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as DatePreferences) : {};
  } catch {
    return {};
  }
}

let prefs: DatePreferences = readStored();
let version = 0;
const listeners = new Set<() => void>();

export function getDatePreferences(): DatePreferences {
  return prefs;
}

/** Replaces the preferences (null / empty fields mean "follow the browser") and notifies subscribers. */
export function setDatePreferences(next: DatePreferences | null): void {
  prefs = {
    timeZone: next?.timeZone || null,
    language: next?.language || null,
    dateFormat: next?.dateFormat || null,
  };
  version += 1;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode: preferences simply last for this tab */
  }
  try {
    document.documentElement.lang = prefs.language || 'en';
  } catch {
    /* no document (tests) */
  }
  listeners.forEach((l) => l());
}

/** Subscribe a component to preference changes (re-renders it so its dates are formatted again). */
export function useDatePreferences(): DatePreferences {
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => version,
  );
  return prefs;
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The time zone dates are shown in: the chosen one, else the browser's. */
export function resolveTimeZone(): string {
  return prefs.timeZone || browserTimeZone();
}

/** The locale dates are formatted with, or undefined to let the browser decide. */
export function resolveLocale(): string | undefined {
  if (prefs.dateFormat && prefs.dateFormat !== 'locale') return LOCALE_FOR_FORMAT[prefs.dateFormat];
  if (prefs.language) return LANGUAGE_LOCALES[prefs.language] || prefs.language;
  return undefined;
}

function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function format(value: Date | string | number | null | undefined, options: Intl.DateTimeFormatOptions, fallback: string): string {
  const d = toDate(value);
  if (!d) return fallback;
  try {
    return new Intl.DateTimeFormat(resolveLocale(), { timeZone: resolveTimeZone(), ...options }).format(d);
  } catch {
    return d.toISOString();
  }
}

export const DATE_ONLY: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' };
export const TIME_ONLY: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };

/** "2 Dec 2026" in the user's time zone. */
export function formatDate(value: Date | string | number | null | undefined, options: Intl.DateTimeFormatOptions = DATE_ONLY, fallback = '—'): string {
  return format(value, options, fallback);
}

/** "2 Dec 2026, 4:30 AM" in the user's time zone. */
export function formatDateTime(value: Date | string | number | null | undefined, options: Intl.DateTimeFormatOptions = { ...DATE_ONLY, ...TIME_ONLY }, fallback = '—'): string {
  return format(value, options, fallback);
}

export function formatTime(value: Date | string | number | null | undefined, options: Intl.DateTimeFormatOptions = TIME_ONLY, fallback = '—'): string {
  return format(value, options, fallback);
}

/** Timezone label for UI, e.g. "Europe/London (GMT+1)". */
export function describeTimeZone(zone: string, at: Date = new Date()): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName');
    return part ? `${zone.replace(/_/g, ' ')} (${part.value})` : zone;
  } catch {
    return zone;
  }
}

let installed = false;

/** Makes Date#toLocale{,Date,Time}String default to the user's time zone and locale. Safe to call repeatedly. */
export function installDateLocalization(): void {
  if (installed || typeof Date === 'undefined') return;
  installed = true;
  const methods = ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'] as const;
  for (const name of methods) {
    const original = Date.prototype[name];
    Date.prototype[name] = function patched(this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      const nextOptions = options && options.timeZone === undefined && prefs.timeZone
        ? { ...options, timeZone: prefs.timeZone }
        : options === undefined && prefs.timeZone
          ? { timeZone: prefs.timeZone }
          : options;
      const nextLocales = locales === undefined ? resolveLocale() : locales;
      try {
        return original.call(this, nextLocales, nextOptions);
      } catch {
        return original.call(this, locales, options);
      }
    } as typeof original;
  }
}
