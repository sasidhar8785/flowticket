'use strict';

/**
 * SLA clock maths: business-hours calendars (with tenant holidays and a timezone) and paused intervals.
 *
 * Pure functions, no I/O, so they are unit-tested (tests/unit/sla-calendar.test.js).
 *
 * Vocabulary
 *   calendar   { businessHoursOnly, start, end, days, timezone, holidays }  - when the SLA clock may run
 *   paused     [{ from, to }] (epoch ms)                                    - when it may not (waiting on the
 *                                                                              customer, resolved/closed ...)
 *   "working minutes" = minutes inside the calendar and outside every paused interval.
 *
 * A policy with business_hours_only = false runs on calendar hours (24x7, holidays ignored); pauses still apply.
 */

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MAX_DAYS_SCANNED = 800; // hard stop for runaway loops (e.g. a calendar with no business days)
const MS_MIN = 60_000;
const MS_DAY = 86_400_000;
const FAR_FUTURE = 8.64e15; // max JS date

const dtfCache = new Map();
function formatter(timeZone) {
  let f = dtfCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    dtfCache.set(timeZone, f);
  }
  return f;
}

/** True when `tz` is an IANA zone this runtime knows. */
function isValidTimezone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try { formatter(tz); return true; } catch { return false; }
}

/** Offset (ms) of `tz` from UTC at the instant `ms` (positive east of UTC). */
function tzOffsetMs(ms, tz) {
  const p = {};
  for (const part of formatter(tz).formatToParts(new Date(ms))) p[part.type] = Number(part.value);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Local calendar date of instant `ms` in `tz`. */
function localDate(ms, tz) {
  const p = {};
  for (const part of formatter(tz).formatToParts(new Date(ms))) p[part.type] = Number(part.value);
  return { y: p.year, m: p.month, d: p.day };
}

/** UTC instant of a wall-clock time in `tz` (DST-safe: re-checks the offset at the guess). */
function zonedToUtc(y, m, d, minutesOfDay, tz) {
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0) + minutesOfDay * MS_MIN;
  const first = guess - tzOffsetMs(guess, tz);
  const second = guess - tzOffsetMs(first, tz);
  return second;
}

function parseTimeToMinutes(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value.trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 24 || mi > 59) return fallback;
  return h * 60 + mi;
}

function normalizeDays(days) {
  const out = new Set();
  const list = Array.isArray(days) ? days : [];
  for (const d of list) {
    if (typeof d === 'number' && d >= 0 && d <= 6) out.add(d);
    else {
      const idx = DAY_NAMES.indexOf(String(d).trim().toLowerCase());
      if (idx >= 0) out.add(idx);
    }
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');
const dateKey = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

/**
 * @param {object} o
 * @param {boolean} o.businessHoursOnly
 * @param {string}  [o.start='09:00:00']
 * @param {string}  [o.end='17:00:00']
 * @param {Array}   [o.days]       names ('monday') or 0-6 (0 = Sunday); default Mon-Fri
 * @param {string}  [o.timezone='UTC']
 * @param {Iterable<string>} [o.holidays]  'YYYY-MM-DD' local dates with no business hours
 */
function buildCalendar(o = {}) {
  const timezone = isValidTimezone(o.timezone) ? o.timezone : 'UTC';
  const startMin = parseTimeToMinutes(o.start, 9 * 60);
  let endMin = parseTimeToMinutes(o.end, 17 * 60);
  if (endMin <= startMin) endMin += 24 * 60; // overnight shift, e.g. 22:00-06:00
  const days = normalizeDays(o.days && o.days.length ? o.days : ['monday', 'tuesday', 'wednesday', 'thursday', 'friday']);
  return {
    businessHoursOnly: o.businessHoursOnly === true,
    startMin,
    endMin,
    days,
    timezone,
    holidays: new Set(o.holidays || []),
  };
}

/** Yields [startMs, endMs] working windows (before pauses) that end after `fromMs`, in order. */
function* windows(cal, fromMs) {
  if (!cal.businessHoursOnly) {
    yield [fromMs, FAR_FUTURE];
    return;
  }
  let { y, m, d } = localDate(fromMs, cal.timezone);
  // an overnight shift that started yesterday may still be running
  const startDay = new Date(Date.UTC(y, m - 1, d));
  startDay.setUTCDate(startDay.getUTCDate() - 1);
  let cursor = { y: startDay.getUTCFullYear(), m: startDay.getUTCMonth() + 1, d: startDay.getUTCDate() };
  for (let i = 0; i < MAX_DAYS_SCANNED; i += 1) {
    const dow = new Date(Date.UTC(cursor.y, cursor.m - 1, cursor.d)).getUTCDay();
    if (cal.days.has(dow) && !cal.holidays.has(dateKey(cursor.y, cursor.m, cursor.d))) {
      const s = zonedToUtc(cursor.y, cursor.m, cursor.d, cal.startMin, cal.timezone);
      const e = zonedToUtc(cursor.y, cursor.m, cursor.d, cal.endMin, cal.timezone);
      if (e > fromMs && e > s) yield [Math.max(s, fromMs), e];
    }
    const next = new Date(Date.UTC(cursor.y, cursor.m - 1, cursor.d));
    next.setUTCDate(next.getUTCDate() + 1);
    cursor = { y: next.getUTCFullYear(), m: next.getUTCMonth() + 1, d: next.getUTCDate() };
  }
}

/** Merge and sort paused intervals ({from,to} in ms; `to` may be Infinity). */
function normalizePaused(paused) {
  const list = (paused || [])
    .filter((p) => p && Number.isFinite(p.from) && p.to > p.from)
    .map((p) => ({ from: p.from, to: p.to }))
    .sort((a, b) => a.from - b.from);
  const out = [];
  for (const p of list) {
    const last = out[out.length - 1];
    if (last && p.from <= last.to) last.to = Math.max(last.to, p.to);
    else out.push(p);
  }
  return out;
}

/** Subtract paused intervals from [s, e]; returns active sub-segments. */
function subtractPaused(s, e, paused) {
  let segs = [[s, e]];
  for (const p of paused) {
    if (p.to <= s || p.from >= e) continue;
    const next = [];
    for (const [a, b] of segs) {
      if (p.to <= a || p.from >= b) { next.push([a, b]); continue; }
      if (p.from > a) next.push([a, p.from]);
      if (p.to < b) next.push([p.to, b]);
    }
    segs = next;
  }
  return segs;
}

/** Working minutes between two instants. */
function workingMinutesBetween(cal, fromMs, toMs, paused = []) {
  if (!(toMs > fromMs)) return 0;
  const pz = normalizePaused(paused);
  let total = 0;
  for (const [ws, we] of windows(cal, fromMs)) {
    if (ws >= toMs) break;
    for (const [a, b] of subtractPaused(ws, Math.min(we, toMs), pz)) total += Math.max(0, b - a);
  }
  return total / MS_MIN;
}

/**
 * Instant at which `minutes` working minutes have elapsed since `startMs`. Returns null if the target is never
 * reached (paused forever / no business days).
 */
function addWorkingMinutes(cal, startMs, minutes, paused = []) {
  const target = Math.max(0, Number(minutes) || 0) * MS_MIN;
  if (target === 0) return startMs;
  const pz = normalizePaused(paused);
  let acc = 0;
  for (const [ws, we] of windows(cal, startMs)) {
    for (const [a, b] of subtractPaused(ws, we, pz)) {
      const len = b - a;
      if (acc + len >= target) return a + (target - acc);
      acc += len;
    }
    if (we >= FAR_FUTURE && pz.length && pz[pz.length - 1].to === Infinity) return null;
  }
  return null;
}

/**
 * Turn status history into paused intervals.
 * @param {Array<{from_status,to_status,changed_at}>} history  any order
 * @param {object} o
 * @param {number} o.createdAtMs
 * @param {number} o.nowMs
 * @param {string} o.currentStatus
 * @param {number} [o.updatedAtMs]  used when there is no history for a ticket that is currently paused
 * @param {Set<string>} [o.pausedStatuses]
 * @returns {{ intervals: Array<{from:number,to:number}>, pausedNow: boolean, pausedSince: number|null }}
 *   `intervals` contains closed intervals plus, when the ticket is paused now, an interval ending at nowMs.
 */
function pausedIntervals(history, o) {
  const pausedStatuses = o.pausedStatuses || new Set(['waiting', 'resolved', 'closed', 'cancelled']);
  const rows = [...(history || [])]
    .map((h) => ({ from: h.from_status, to: h.to_status, at: new Date(h.changed_at).getTime() }))
    .filter((h) => Number.isFinite(h.at))
    .sort((a, b) => a.at - b.at);

  const intervals = [];
  let status;
  let since = o.createdAtMs;
  if (rows.length === 0) {
    // No history (ticket predates tracking): a ticket that is paused now is assumed to have been active until
    // its last update (callers pass resolved_at for resolved tickets).
    status = o.currentStatus;
    if (!pausedStatuses.has(status)) return { intervals: [], pausedNow: false, pausedSince: null };
    since = Math.max(o.createdAtMs, o.updatedAtMs || o.createdAtMs);
    return { intervals: [{ from: since, to: o.nowMs }], pausedNow: true, pausedSince: since };
  }

  status = rows[0].from != null ? rows[0].from : rows[0].to;
  let openSince = pausedStatuses.has(status) ? o.createdAtMs : null;
  for (const r of rows) {
    if (r.from == null) continue; // the creation row itself
    const wasPaused = pausedStatuses.has(r.from);
    const isPaused = pausedStatuses.has(r.to);
    if (wasPaused && !isPaused && openSince != null) { intervals.push({ from: openSince, to: r.at }); openSince = null; }
    if (!wasPaused && isPaused && openSince == null) openSince = r.at;
  }
  if (openSince != null) intervals.push({ from: openSince, to: o.nowMs });
  return { intervals, pausedNow: openSince != null, pausedSince: openSince };
}

module.exports = {
  DAY_NAMES,
  isValidTimezone,
  buildCalendar,
  workingMinutesBetween,
  addWorkingMinutes,
  pausedIntervals,
  normalizePaused,
  zonedToUtc,
  localDate,
};
