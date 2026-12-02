/**
 * Time helpers for the workflow engine: schedule specs ("every N minutes", "daily at HH:MM", 5 field cron),
 * "next run" computation in an IANA time zone, business-hours maths and the time_based condition.
 * Pure functions (no I/O) so they are unit tested with fixed clocks.
 */

import { parseDurationMs, resolveField } from './workflowUtils.js';

export class ScheduleError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScheduleError';
  }
}

const MINUTE = 60_000;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const FULL_DAY_NAMES = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

// ---------------------------------------------------------------------------- time zones

const formatterCache = new Map();

function formatterFor(timeZone) {
  let f = formatterCache.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short'
      });
    } catch {
      throw new ScheduleError(`Unknown time zone "${timeZone}"`);
    }
    formatterCache.set(timeZone, f);
  }
  return f;
}

export function assertTimeZone(timeZone) {
  formatterFor(timeZone || 'UTC');
  return timeZone || 'UTC';
}

/** Wall clock parts of an instant in a zone: {year, month (1-12), day, hour, minute, dow (0=Sun)}. */
export function localParts(ms, timeZone = 'UTC') {
  const parts = {};
  for (const p of formatterFor(timeZone).formatToParts(new Date(ms))) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    dow: DAY_NAMES.indexOf(String(parts.weekday).slice(0, 3).toLowerCase())
  };
}

function offsetMs(ms, timeZone) {
  const p = localParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return asUtc - Math.floor(ms / MINUTE) * MINUTE;
}

/** The instant at which the wall clock in `timeZone` shows y-m-d h:mi. */
export function zonedTimeToUtc(year, month, day, hour, minute, timeZone = 'UTC') {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess - offsetMs(guess, timeZone);
  t = guess - offsetMs(t, timeZone);
  return t;
}

// ---------------------------------------------------------------------------- cron

function parseField(text, min, max, names, label) {
  const values = new Set();
  for (const rawPart of String(text).split(',')) {
    const part = rawPart.trim().toLowerCase();
    if (!part) throw new ScheduleError(`Cron ${label} field is empty`);
    const [rangePart, stepPart] = part.split('/');
    let step = 1;
    if (stepPart !== undefined) {
      step = Number(stepPart);
      if (!Number.isInteger(step) || step < 1) throw new ScheduleError(`Cron ${label} step "${stepPart}" is invalid`);
    }
    const num = (s) => {
      if (names) {
        const idx = names.indexOf(s.slice(0, 3));
        if (idx !== -1 && /^[a-z]+$/.test(s)) return idx + (label === 'month' ? 1 : 0);
      }
      if (!/^\d+$/.test(s)) throw new ScheduleError(`Cron ${label} value "${s}" is invalid`);
      return Number(s);
    };
    let lo;
    let hi;
    if (rangePart === '*') {
      lo = min; hi = max;
    } else if (rangePart.includes('-')) {
      const [a, b] = rangePart.split('-');
      lo = num(a); hi = num(b);
    } else {
      lo = num(rangePart);
      hi = stepPart !== undefined ? max : lo;
    }
    if (label === 'day-of-week') { if (lo === 7) lo = 0; if (hi === 7 && lo !== 0) hi = 6; if (hi === 7) hi = 6; }
    if (lo < min || hi > max || lo > hi) throw new ScheduleError(`Cron ${label} range "${rawPart.trim()}" is outside ${min}-${max}`);
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return values;
}

/** Parse a 5 field cron expression (minute hour day-of-month month day-of-week). */
export function parseCron(expression) {
  const fields = String(expression ?? '').trim().split(/\s+/);
  if (fields.length !== 5) throw new ScheduleError('Cron expression needs 5 fields: minute hour day-of-month month day-of-week');
  const [mi, h, dom, mon, dow] = fields;
  return {
    minutes: parseField(mi, 0, 59, null, 'minute'),
    hours: parseField(h, 0, 23, null, 'hour'),
    days: parseField(dom, 1, 31, null, 'day-of-month'),
    months: parseField(mon, 1, 12, MONTH_NAMES, 'month'),
    weekdays: parseField(dow, 0, 7, DAY_NAMES, 'day-of-week'),
    domRestricted: dom.trim() !== '*',
    dowRestricted: dow.trim() !== '*'
  };
}

function dayMatches(cron, y, m, d) {
  if (!cron.months.has(m)) return false;
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const domOk = cron.days.has(d);
  const dowOk = cron.weekdays.has(dow);
  if (cron.domRestricted && cron.dowRestricted) return domOk || dowOk; // classic cron: either matches
  return domOk && dowOk;
}

/** Next fire time strictly after `afterMs`, or null when the expression never fires within ~2 years. */
export function nextCronTime(cron, afterMs, timeZone = 'UTC') {
  const start = localParts(afterMs, timeZone);
  const hours = [...cron.hours].sort((a, b) => a - b);
  const minutes = [...cron.minutes].sort((a, b) => a - b);
  for (let offset = 0; offset < 800; offset++) {
    const day = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    if (!dayMatches(cron, y, m, d)) continue;
    for (const h of hours) {
      for (const mi of minutes) {
        const t = zonedTimeToUtc(y, m, d, h, mi, timeZone);
        if (t > afterMs) return t;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------- schedule specs

const ALL_DAYS = new Set(Array.from({ length: 31 }, (_, i) => i + 1));
const ALL_MONTHS = new Set(Array.from({ length: 12 }, (_, i) => i + 1));
const ALL_WEEKDAYS = new Set([0, 1, 2, 3, 4, 5, 6]);
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/**
 * Normalise a schedule trigger configuration into a spec:
 *   {kind:'interval', everyMinutes, timezone} | {kind:'daily', time:'HH:MM', timezone} | {kind:'cron', expression, timezone}
 * Accepts the structured builder fields (scheduleType, intervalMinutes, dailyTime, cronExpression, timezone)
 * and a single free-text `schedule` ("every 15 minutes", "daily at 09:30", "0 9 * * 1-5").
 */
export function parseScheduleSpec(config = {}) {
  const timezone = assertTimeZone(config.timezone || 'UTC');
  const type = config.scheduleType;
  const text = typeof config.schedule === 'string' ? config.schedule.trim() : '';

  const interval = (minutes) => {
    const n = Number(minutes);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 10080) throw new ScheduleError('Interval must be a whole number of minutes between 1 and 10080');
    return { kind: 'interval', everyMinutes: n, timezone };
  };
  const daily = (time) => {
    const m = HHMM.exec(String(time ?? '').trim());
    if (!m) throw new ScheduleError('Daily time must be HH:MM (24 hour clock)');
    return { kind: 'daily', time: `${m[1].padStart(2, '0')}:${m[2]}`, timezone };
  };
  const cron = (expression) => {
    parseCron(expression);
    return { kind: 'cron', expression: String(expression).trim().replace(/\s+/g, ' '), timezone };
  };

  if (type === 'interval') return interval(config.intervalMinutes);
  if (type === 'daily') return daily(config.dailyTime);
  if (type === 'cron') return cron(config.cronExpression ?? text);

  if (!text) throw new ScheduleError('Schedule trigger has no schedule configured');
  let m = /^every\s+(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i.exec(text);
  if (m) {
    const unit = m[2].toLowerCase();
    const factor = unit.startsWith('m') ? 1 : unit.startsWith('h') ? 60 : 1440;
    return interval(Number(m[1]) * factor);
  }
  m = /^(?:daily|every day)\s+at\s+(\d{1,2}:\d{2})$/i.exec(text);
  if (m) return daily(m[1]);
  return cron(text);
}

export function nextRunAfter(spec, after = new Date()) {
  const afterMs = after instanceof Date ? after.getTime() : Number(after);
  if (spec.kind === 'interval') return new Date(afterMs + spec.everyMinutes * MINUTE);
  if (spec.kind === 'daily') {
    const [h, mi] = spec.time.split(':').map(Number);
    const everyDay = { minutes: new Set([mi]), hours: new Set([h]), days: ALL_DAYS, months: ALL_MONTHS, weekdays: ALL_WEEKDAYS, domRestricted: false, dowRestricted: false };
    return new Date(nextCronTime(everyDay, afterMs, spec.timezone) ?? afterMs + 86_400_000);
  }
  if (spec.kind === 'cron') {
    const t = nextCronTime(parseCron(spec.expression), afterMs, spec.timezone);
    if (t === null) throw new ScheduleError('Cron expression never fires');
    return new Date(t);
  }
  throw new ScheduleError(`Unknown schedule kind "${spec.kind}"`);
}

// ---------------------------------------------------------------------------- business hours

function dayNumber(token) {
  if (typeof token === 'number' && token >= 0 && token <= 7) return token % 7;
  const s = String(token).trim().toLowerCase();
  if (/^\d$/.test(s)) return Number(s) % 7;
  if (FULL_DAY_NAMES[s] !== undefined) return FULL_DAY_NAMES[s];
  const idx = DAY_NAMES.indexOf(s.slice(0, 3));
  return idx === -1 ? null : idx;
}

function toMinutesOfDay(text, fallback) {
  const m = HHMM.exec(String(text ?? fallback).trim());
  if (!m) throw new ScheduleError(`Time "${text}" must be HH:MM`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function businessWindow(cfg) {
  const timeZone = assertTimeZone(cfg.timezone || 'UTC');
  const startMin = toMinutesOfDay(cfg.businessHoursStart ?? cfg.windowStart, '09:00');
  const endMin = toMinutesOfDay(cfg.businessHoursEnd ?? cfg.windowEnd, '17:00');
  if (endMin <= startMin) throw new ScheduleError('Business hours end must be after the start');
  let days = cfg.businessDays;
  if (typeof days === 'string') days = days.split(',').map((s) => s.trim()).filter(Boolean);
  if (!Array.isArray(days) || days.length === 0) days = ['mon', 'tue', 'wed', 'thu', 'fri'];
  const dowSet = new Set(days.map(dayNumber));
  if (dowSet.has(null)) throw new ScheduleError('Business days must be day names (mon, tue, ...)');
  return { timeZone, startMin, endMin, dowSet };
}

/** {open: boolean, nextOpenAt: ms, closesAt: ms|null} for the instant `nowMs`. */
export function businessHoursState(cfg, nowMs) {
  const { timeZone, startMin, endMin, dowSet } = businessWindow(cfg);
  const p = localParts(nowMs, timeZone);
  const minutesNow = p.hour * 60 + p.minute;
  const todayOpen = dowSet.has(p.dow) && minutesNow >= startMin && minutesNow < endMin;
  const at = (dayOffset, minutes) => {
    const day = new Date(Date.UTC(p.year, p.month - 1, p.day + dayOffset));
    return zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Math.floor(minutes / 60), minutes % 60, timeZone);
  };
  let nextOpenAt = null;
  for (let off = 0; off <= 8 && nextOpenAt === null; off++) {
    const dow = (p.dow + off) % 7;
    if (!dowSet.has(dow)) continue;
    if (off === 0 && minutesNow >= startMin) continue;
    nextOpenAt = at(off, startMin);
  }
  return { open: todayOpen, nextOpenAt, closesAt: todayOpen ? at(0, endMin) : null };
}

// ---------------------------------------------------------------------------- time_based condition

/**
 * Evaluate a `time_based` condition. Returns {met, resumeAt (ms | null), mode, detail}.
 * `resumeAt` is when the condition is going to become true if it is not true now (null = it will not on its own).
 * Modes: business_hours (operator within|outside), ticket_age (greater_than|less_than + duration/unit),
 * date_compare (field + operator past|future).
 */
export function evaluateTimeCondition(cfg, context, nowMs = Date.now()) {
  const mode = String(cfg.timeMode || cfg.timeType || 'business_hours');

  if (mode === 'business_hours' || mode === 'time_window') {
    const operator = String(cfg.operator || 'within');
    if (!['within', 'outside'].includes(operator)) throw new ScheduleError(`Unknown business hours operator "${operator}" (use within or outside)`);
    const s = businessHoursState(cfg, nowMs);
    const met = operator === 'within' ? s.open : !s.open;
    let resumeAt = null;
    if (!met) resumeAt = operator === 'within' ? s.nextOpenAt : s.closesAt;
    return { met, resumeAt, mode, detail: { open: s.open, nextOpenAt: s.nextOpenAt ? new Date(s.nextOpenAt).toISOString() : null } };
  }

  if (mode === 'ticket_age') {
    const operator = String(cfg.operator || 'greater_than');
    if (!['greater_than', 'less_than'].includes(operator)) throw new ScheduleError(`Unknown ticket age operator "${operator}" (use greater_than or less_than)`);
    const limit = parseDurationMs({ duration: cfg.duration, unit: cfg.unit, value: cfg.value, defaultUnit: cfg.unit ? undefined : 'hours' });
    if (limit === null || !(limit >= 0)) throw new ScheduleError('Ticket age condition needs a duration (for example 4 hours)');
    const created = resolveField(context, cfg.field || 'created_at');
    const createdMs = created ? new Date(created).getTime() : NaN;
    if (Number.isNaN(createdMs)) throw new ScheduleError(`Ticket has no usable "${cfg.field || 'created_at'}" date`);
    const age = nowMs - createdMs;
    const met = operator === 'greater_than' ? age > limit : age < limit;
    return { met, resumeAt: !met && operator === 'greater_than' ? createdMs + limit + 1 : null, mode, detail: { ageMs: age, limitMs: limit } };
  }

  if (mode === 'date_compare') {
    const operator = String(cfg.operator || 'past');
    if (!['past', 'future'].includes(operator)) throw new ScheduleError(`Unknown date operator "${operator}" (use past or future)`);
    const field = cfg.field || 'due_date';
    const raw = resolveField(context, field);
    const ms = raw ? new Date(raw).getTime() : NaN;
    if (Number.isNaN(ms)) throw new ScheduleError(`Ticket has no usable "${field}" date`);
    const met = operator === 'past' ? ms <= nowMs : ms > nowMs;
    return { met, resumeAt: !met && operator === 'past' ? ms + 1 : null, mode, detail: { field, value: new Date(ms).toISOString() } };
  }

  throw new ScheduleError(`Unknown time condition mode "${mode}" (use business_hours, ticket_age or date_compare)`);
}

/** Resolve a "wait until" value: ISO date/time or a relative "+2d" / "+90m" offset. Returns ms. */
export function resolveRunAt(raw, nowMs = Date.now()) {
  const rel = /^\s*\+\s*(.+)$/.exec(String(raw ?? ''));
  if (rel) {
    const ms = parseDurationMs({ value: rel[1], defaultUnit: 'minutes' });
    if (ms === null || ms < 0) throw new ScheduleError(`Invalid relative time "${raw}" (use for example +30m, +2h, +3d)`);
    return nowMs + ms;
  }
  const t = new Date(String(raw)).getTime();
  if (Number.isNaN(t)) throw new ScheduleError(`Invalid date/time "${raw}"`);
  return t;
}
