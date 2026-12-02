import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const cal = require('../../microservices/sla-service/sla-calendar.cjs');
const engine = require('../../microservices/sla-service/sla-engine.cjs');

const T = (iso) => Date.parse(iso);
const iso = (ms) => new Date(ms).toISOString();

describe('sla-calendar', () => {
  const ny = cal.buildCalendar({ businessHoursOnly: true, start: '09:00:00', end: '17:00:00', timezone: 'America/New_York', holidays: ['2026-12-07'] });

  it('skips weekends and holidays and respects the timezone', () => {
    // Fri 16:00 New York (21:00Z) + 120 min: 60 left Friday, Mon is a holiday, so Tue 09:00-10:00
    expect(iso(cal.addWorkingMinutes(ny, T('2026-12-04T21:00:00Z'), 120))).toBe('2026-12-08T15:00:00.000Z');
    expect(cal.workingMinutesBetween(ny, T('2026-12-04T21:00:00Z'), T('2026-12-08T15:00:00Z'))).toBe(120);
  });

  it('counts nothing outside business hours', () => {
    expect(cal.workingMinutesBetween(ny, T('2026-12-05T15:00:00Z'), T('2026-12-06T15:00:00Z'))).toBe(0); // Sat -> Sun
  });

  it('handles DST (New York springs forward on 2026-03-08)', () => {
    // Fri 2026-03-06 16:00 EST (21:00Z) +120 min -> Mon 2026-03-09 09:00-10:00 EDT = 13:00-14:00Z (+60 Friday)
    const c = cal.buildCalendar({ businessHoursOnly: true, timezone: 'America/New_York' });
    expect(iso(cal.addWorkingMinutes(c, T('2026-03-06T21:00:00Z'), 120))).toBe('2026-03-09T14:00:00.000Z');
  });

  it('calendar hours run 24x7', () => {
    const c = cal.buildCalendar({ businessHoursOnly: false });
    expect(iso(cal.addWorkingMinutes(c, T('2026-12-05T10:00:00Z'), 90))).toBe('2026-12-05T11:30:00.000Z');
  });

  it('pauses stop the clock', () => {
    const c = cal.buildCalendar({ businessHoursOnly: false });
    const paused = [{ from: T('2026-12-05T10:30:00Z'), to: T('2026-12-05T12:30:00Z') }];
    // 60 min target from 10:00: 30 min before the pause, 30 after -> 13:00
    expect(iso(cal.addWorkingMinutes(c, T('2026-12-05T10:00:00Z'), 60, paused))).toBe('2026-12-05T13:00:00.000Z');
    expect(cal.workingMinutesBetween(c, T('2026-12-05T10:00:00Z'), T('2026-12-05T13:00:00Z'), paused)).toBe(60);
  });

  it('an open-ended pause never reaches the target', () => {
    const c = cal.buildCalendar({ businessHoursOnly: false });
    expect(cal.addWorkingMinutes(c, T('2026-12-05T10:00:00Z'), 60, [{ from: T('2026-12-05T10:30:00Z'), to: Infinity }])).toBeNull();
  });

  it('builds paused intervals from status history', () => {
    const created = T('2026-12-01T09:00:00Z');
    const history = [
      { from_status: null, to_status: 'open', changed_at: '2026-12-01T09:00:00Z' },
      { from_status: 'open', to_status: 'waiting', changed_at: '2026-12-01T10:00:00Z' },
      { from_status: 'waiting', to_status: 'in_progress', changed_at: '2026-12-01T12:00:00Z' },
    ];
    const r = cal.pausedIntervals(history, { createdAtMs: created, nowMs: T('2026-12-01T13:00:00Z'), currentStatus: 'in_progress' });
    expect(r.pausedNow).toBe(false);
    expect(r.intervals).toEqual([{ from: T('2026-12-01T10:00:00Z'), to: T('2026-12-01T12:00:00Z') }]);
  });
});

describe('sla-engine', () => {
  const policy = {
    id: 'p1', priority: 'high', category: 'general', first_response_time: 60, resolution_time: 240,
    business_hours_only: false, escalation_enabled: true, escalation_time: 120, timezone: 'UTC',
  };
  const calendar = engine.calendarForPolicy(policy);
  const base = { created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-01T09:00:00Z', resolved_at: null };
  const h = (from, to, at) => ({ from_status: from, to_status: to, changed_at: at });

  it('first response = first staff comment, else first move away from open', () => {
    const history = [h(null, 'open', base.created_at), h('open', 'in_progress', '2026-12-01T09:20:00Z')];
    expect(engine.firstResponse({ history, firstStaffCommentAt: null })).toEqual({ at: T('2026-12-01T09:20:00Z'), source: 'status_change' });
    expect(engine.firstResponse({ history, firstStaffCommentAt: '2026-12-01T09:40:00Z' })).toEqual({ at: T('2026-12-01T09:40:00Z'), source: 'comment' });
    expect(engine.firstResponse({ history: [h(null, 'open', base.created_at)], firstStaffCommentAt: null }).at).toBeNull();
    // cancelling / deleting a ticket is not a response
    expect(engine.firstResponse({ history: [h(null, 'open', base.created_at), h('open', 'cancelled', '2026-12-01T09:20:00Z')], firstStaffCommentAt: null }).at).toBeNull();
  });

  it('flags first-response breach when nobody answered in time, and does not when answered in time', () => {
    const now = T('2026-12-01T10:30:00Z');
    const open = engine.evaluateTicketSla({ ticket: { ...base, status: 'open' }, policy, calendar, history: [h(null, 'open', base.created_at)], now });
    expect(open.firstResponseBreached).toBe(true);
    expect(iso(open.firstResponseDueAt)).toBe('2026-12-01T10:00:00.000Z');
    const answered = engine.evaluateTicketSla({ ticket: { ...base, status: 'open' }, policy, calendar, history: [h(null, 'open', base.created_at)], firstStaffCommentAt: '2026-12-01T09:50:00Z', now });
    expect(answered.firstResponseBreached).toBe(false);
  });

  it('does not breach while waiting and extends the due time by the paused period', () => {
    const history = [h(null, 'open', base.created_at), h('open', 'waiting', '2026-12-01T09:30:00Z')];
    const now = T('2026-12-01T20:00:00Z');
    const r = engine.evaluateTicketSla({ ticket: { ...base, status: 'waiting', updated_at: '2026-12-01T09:30:00Z' }, policy, calendar, history, firstStaffCommentAt: '2026-12-01T09:10:00Z', now });
    expect(r.paused).toBe(true);
    expect(r.resolutionBreached).toBe(false);
    expect(r.escalate).toBe(false);
  });

  it('evaluates resolution against resolved_at, including pauses', () => {
    const history = [
      h(null, 'open', base.created_at), h('open', 'waiting', '2026-12-01T10:00:00Z'),
      h('waiting', 'in_progress', '2026-12-01T16:00:00Z'), h('in_progress', 'resolved', '2026-12-01T19:30:00Z'),
    ];
    // 240 min target; active 09:00-10:00 (60) + 16:00-19:00 (180) => due 19:00; resolved 19:30 => breached
    const late = engine.evaluateTicketSla({ ticket: { ...base, status: 'resolved', resolved_at: '2026-12-01T19:30:00Z' }, policy, calendar, history, now: T('2026-12-02T09:00:00Z') });
    expect(iso(late.resolutionDueAt)).toBe('2026-12-01T19:00:00.000Z');
    expect(late.resolutionBreached).toBe(true);
    const ok = engine.evaluateTicketSla({ ticket: { ...base, status: 'resolved', resolved_at: '2026-12-01T18:30:00Z' }, policy, calendar, history: history.slice(0, 3).concat(h('in_progress', 'resolved', '2026-12-01T18:30:00Z')), now: T('2026-12-02T09:00:00Z') });
    expect(ok.resolutionBreached).toBe(false);
  });

  it('shows the due time a resolved ticket was judged against (not pushed out by the post-resolution pause)', () => {
    const history = [h(null, 'open', base.created_at), h('open', 'resolved', '2026-12-01T11:00:00Z')];
    const r = engine.evaluateTicketSla({ ticket: { ...base, status: 'resolved', resolved_at: '2026-12-01T11:00:00Z' }, policy, calendar, history, now: T('2026-12-20T09:00:00Z') });
    expect(iso(r.resolutionDueAt)).toBe('2026-12-01T13:00:00.000Z');
    expect(r.resolutionBreached).toBe(false);
  });

  it('escalates once the escalation time has run on a running ticket', () => {
    const r = engine.evaluateTicketSla({ ticket: { ...base, status: 'in_progress' }, policy, calendar, history: [h(null, 'open', base.created_at), h('open', 'in_progress', '2026-12-01T09:05:00Z')], firstStaffCommentAt: '2026-12-01T09:05:00Z', now: T('2026-12-01T11:30:00Z') });
    expect(r.escalate).toBe(true);
  });

  it('picks the most specific active policy', () => {
    const policies = [
      { id: 'all', priority: 'all', category: 'general', is_active: true },
      { id: 'high', priority: 'high', category: 'general', is_active: true },
      { id: 'high-net', priority: 'high', category: 'network', is_active: true },
      { id: 'off', priority: 'high', category: 'network', is_active: false },
    ];
    expect(engine.pickPolicy(policies, { priority: 'high', category: 'network' }).id).toBe('high-net');
    expect(engine.pickPolicy(policies, { priority: 'high', category: 'hardware' }).id).toBe('high');
    expect(engine.pickPolicy(policies, { priority: 'low', category: 'x' }).id).toBe('all');
  });

  it('business-hours policy: tenant timezone applies when the policy has none', () => {
    const c = engine.calendarForPolicy({ business_hours_only: true, business_hours_start: '09:00:00', business_hours_end: '17:00:00', business_days: ['monday'], timezone: 'UTC' }, { tenantTimezone: 'Asia/Tokyo' });
    expect(c.timezone).toBe('Asia/Tokyo');
  });
});

describe('first response and internal notes', () => {
  it('the first-response query only considers public comments in both comment tables', async () => {
    const fs = await import('node:fs');
    const source = fs.readFileSync(new URL('../../microservices/sla-service/server.cjs', import.meta.url), 'utf8');
    const start = source.indexOf('async function loadFirstStaffComments');
    const body = source.slice(start, source.indexOf('let notifier;', start));
    const selects = body.match(/FROM (comments|ticket_comments) x[\s\S]*?(?=UNION ALL|\) c GROUP)/g) || [];
    expect(selects).toHaveLength(2);
    for (const select of selects) expect(select).toContain('x.is_internal = false');
  });

  it('with no public staff comment (only internal notes) there is no first response; a public reply counts', () => {
    expect(engine.firstResponse({ firstStaffCommentAt: null, history: [] })).toEqual({ at: null, source: null });
    const replied = engine.firstResponse({ firstStaffCommentAt: '2026-12-01T10:00:00Z', history: [] });
    expect(replied).toEqual({ at: Date.parse('2026-12-01T10:00:00Z'), source: 'comment' });
  });
});
