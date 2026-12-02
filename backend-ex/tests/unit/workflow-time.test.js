import { describe, it, expect } from 'vitest';
import {
  parseCron, nextCronTime, parseScheduleSpec, nextRunAfter, businessHoursState, evaluateTimeCondition, resolveRunAt, localParts, zonedTimeToUtc, ScheduleError
} from '../../microservices/workflow-service/workflowTime.js';
import { evaluateDataValidation, VALIDATION_RULES } from '../../microservices/workflow-service/workflowValidation.js';
import { updateTriggerApplies } from '../../microservices/workflow-service/workflowUtils.js';

const at = (iso) => Date.parse(iso);
const iso = (ms) => new Date(ms).toISOString();

describe('cron + schedule specs', () => {
  it('computes the next fire time of a 5 field cron in UTC and in a time zone (DST aware)', () => {
    const weekdays9 = parseCron('0 9 * * 1-5');
    expect(iso(nextCronTime(weekdays9, at('2026-12-04T08:59:00Z'), 'UTC'))).toBe('2026-12-04T09:00:00.000Z'); // Friday
    expect(iso(nextCronTime(weekdays9, at('2026-12-04T09:00:00Z'), 'UTC'))).toBe('2026-12-07T09:00:00.000Z'); // strictly after -> Monday
    // New York is UTC-5 in December and UTC-4 in July
    expect(iso(nextCronTime(weekdays9, at('2026-12-04T15:00:00Z'), 'America/New_York'))).toBe('2026-12-07T14:00:00.000Z');
    expect(iso(nextCronTime(weekdays9, at('2026-07-03T15:00:00Z'), 'America/New_York'))).toBe('2026-07-06T13:00:00.000Z');
    expect(iso(nextCronTime(parseCron('*/15 * * * *'), at('2026-12-04T10:07:00Z')))).toBe('2026-12-04T10:15:00.000Z');
    expect(iso(nextCronTime(parseCron('30 2 1 * *'), at('2026-12-04T10:07:00Z')))).toBe('2027-01-01T02:30:00.000Z');
    expect(iso(nextCronTime(parseCron('0 0 * * sun'), at('2026-12-04T10:07:00Z')))).toBe('2026-12-06T00:00:00.000Z');
    expect(iso(nextCronTime(parseCron('0 12 1,15 jan,jul *'), at('2026-12-04T10:07:00Z')))).toBe('2027-01-01T12:00:00.000Z');
  });

  it('day-of-month and day-of-week are OR-ed when both are restricted (classic cron)', () => {
    const c = parseCron('0 8 13 * 5'); // the 13th OR any Friday
    expect(iso(nextCronTime(c, at('2026-12-07T00:00:00Z')))).toBe('2026-12-11T08:00:00.000Z'); // Friday before the 13th
  });

  it('rejects malformed cron expressions with a readable message', () => {
    for (const bad of ['', '* * * *', '61 * * * *', '* 24 * * *', '*/0 * * * *', '* * 32 * *', '* * * 13 *', 'a b c d e', '5-1 * * * *']) {
      expect(() => parseCron(bad), bad).toThrow(ScheduleError);
    }
    expect(() => parseCron('0 9 * * 8')).toThrow(/outside/);
  });

  it('parses "every N minutes", "daily at HH:MM" and structured builder fields', () => {
    expect(parseScheduleSpec({ schedule: 'every 15 minutes' })).toEqual({ kind: 'interval', everyMinutes: 15, timezone: 'UTC' });
    expect(parseScheduleSpec({ schedule: 'Every 2 hours' })).toMatchObject({ kind: 'interval', everyMinutes: 120 });
    expect(parseScheduleSpec({ schedule: 'daily at 9:05', timezone: 'Europe/Berlin' })).toEqual({ kind: 'daily', time: '09:05', timezone: 'Europe/Berlin' });
    expect(parseScheduleSpec({ scheduleType: 'interval', intervalMinutes: 30 })).toMatchObject({ kind: 'interval', everyMinutes: 30 });
    expect(parseScheduleSpec({ scheduleType: 'daily', dailyTime: '17:30' })).toMatchObject({ kind: 'daily', time: '17:30' });
    expect(parseScheduleSpec({ scheduleType: 'cron', cronExpression: '0  9 * * 1-5' })).toMatchObject({ kind: 'cron', expression: '0 9 * * 1-5' });
    expect(parseScheduleSpec({ schedule: '0 9 * * 1-5' })).toMatchObject({ kind: 'cron' });
  });

  it('refuses invalid schedules: empty, bad interval, bad time, bad cron, unknown zone', () => {
    for (const cfg of [{}, { schedule: '   ' }, { scheduleType: 'interval', intervalMinutes: 0 }, { scheduleType: 'interval', intervalMinutes: 1.5 }, { scheduleType: 'interval', intervalMinutes: 99999 },
      { scheduleType: 'daily', dailyTime: '25:00' }, { schedule: 'daily at 7pm' }, { schedule: 'whenever' }, { schedule: '0 9 * * *', timezone: 'Mars/Phobos' }]) {
      expect(() => parseScheduleSpec(cfg), JSON.stringify(cfg)).toThrow(ScheduleError);
    }
  });

  it('nextRunAfter advances intervals, daily and cron specs', () => {
    const now = new Date('2026-12-04T15:00:00Z');
    expect(iso(nextRunAfter(parseScheduleSpec({ schedule: 'every 10 minutes' }), now))).toBe('2026-12-04T15:10:00.000Z');
    expect(iso(nextRunAfter(parseScheduleSpec({ schedule: 'daily at 09:30' }), now))).toBe('2026-12-05T09:30:00.000Z');
    expect(iso(nextRunAfter(parseScheduleSpec({ schedule: 'daily at 16:00' }), now))).toBe('2026-12-04T16:00:00.000Z');
    expect(iso(nextRunAfter(parseScheduleSpec({ schedule: '0 9 * * 1-5', timezone: 'Asia/Tokyo' }), now))).toBe('2026-12-07T00:00:00.000Z');
    expect(() => nextRunAfter({ kind: 'cron', expression: '0 0 31 2 *', timezone: 'UTC' }, now)).toThrow(/never fires/);
  });

  it('zone helpers round-trip wall clock time', () => {
    const t = zonedTimeToUtc(2026, 7, 4, 9, 30, 'America/Los_Angeles');
    expect(iso(t)).toBe('2026-07-04T16:30:00.000Z');
    expect(localParts(t, 'America/Los_Angeles')).toMatchObject({ year: 2026, month: 7, day: 4, hour: 9, minute: 30, dow: 6 });
  });
});

describe('business hours and time_based conditions', () => {
  const cfg = { timeMode: 'business_hours', timezone: 'UTC', businessHoursStart: '09:00', businessHoursEnd: '17:00', businessDays: ['mon', 'tue', 'wed', 'thu', 'fri'] };

  it('knows when the window is open and when it opens next', () => {
    expect(businessHoursState(cfg, at('2026-12-04T10:00:00Z')).open).toBe(true); // Friday
    const fridayEvening = businessHoursState(cfg, at('2026-12-04T18:00:00Z'));
    expect(fridayEvening.open).toBe(false);
    expect(iso(fridayEvening.nextOpenAt)).toBe('2026-12-07T09:00:00.000Z'); // Monday
    expect(iso(businessHoursState(cfg, at('2026-12-04T07:00:00Z')).nextOpenAt)).toBe('2026-12-04T09:00:00.000Z');
    expect(iso(businessHoursState(cfg, at('2026-12-04T10:00:00Z')).closesAt)).toBe('2026-12-04T17:00:00.000Z');
    expect(businessHoursState({ ...cfg, businessDays: 'sat,sun' }, at('2026-12-05T10:00:00Z')).open).toBe(true);
  });

  it('time zones shift the window', () => {
    const ny = { ...cfg, timezone: 'America/New_York' };
    expect(businessHoursState(ny, at('2026-12-04T14:00:00Z')).open).toBe(true); // 09:00 in New York
    expect(businessHoursState(ny, at('2026-12-04T13:59:00Z')).open).toBe(false);
  });

  it('evaluates within / outside and says when a false condition becomes true', () => {
    const closed = evaluateTimeCondition(cfg, {}, at('2026-12-05T10:00:00Z')); // Saturday
    expect(closed).toMatchObject({ met: false, mode: 'business_hours' });
    expect(iso(closed.resumeAt)).toBe('2026-12-07T09:00:00.000Z');
    expect(evaluateTimeCondition(cfg, {}, at('2026-12-04T10:00:00Z')).met).toBe(true);
    const outside = evaluateTimeCondition({ ...cfg, operator: 'outside' }, {}, at('2026-12-04T10:00:00Z'));
    expect(outside.met).toBe(false);
    expect(iso(outside.resumeAt)).toBe('2026-12-04T17:00:00.000Z');
    expect(() => evaluateTimeCondition({ ...cfg, operator: 'maybe' }, {})).toThrow(/Unknown business hours operator/);
    expect(() => evaluateTimeCondition({ ...cfg, businessHoursEnd: '08:00' }, {})).toThrow(/after the start/);
    expect(() => evaluateTimeCondition({ ...cfg, businessDays: ['funday'] }, {})).toThrow(/day names/);
  });

  it('ticket_age compares the ticket age to a duration and knows the moment it becomes true', () => {
    const ticket = { created_at: '2026-12-04T08:00:00Z' };
    const young = evaluateTimeCondition({ timeMode: 'ticket_age', operator: 'greater_than', duration: 4, unit: 'hours' }, { ticket }, at('2026-12-04T10:00:00Z'));
    expect(young.met).toBe(false);
    expect(iso(young.resumeAt)).toBe('2026-12-04T12:00:00.001Z');
    expect(evaluateTimeCondition({ timeMode: 'ticket_age', operator: 'greater_than', duration: 4, unit: 'hours' }, { ticket }, at('2026-12-04T13:00:00Z')).met).toBe(true);
    expect(evaluateTimeCondition({ timeMode: 'ticket_age', operator: 'less_than', duration: 4, unit: 'hours' }, { ticket }, at('2026-12-04T10:00:00Z'))).toMatchObject({ met: true, resumeAt: null });
    expect(() => evaluateTimeCondition({ timeMode: 'ticket_age', operator: 'greater_than' }, { ticket })).toThrow(/needs a duration/);
    expect(() => evaluateTimeCondition({ timeMode: 'ticket_age', duration: 1 }, { ticket: {} })).toThrow(/no usable/);
  });

  it('date_compare checks a ticket date against now', () => {
    const ctx = { ticket: { due_date: '2026-12-04T12:00:00Z' } };
    const future = evaluateTimeCondition({ timeMode: 'date_compare', field: 'due_date', operator: 'past' }, ctx, at('2026-12-04T10:00:00Z'));
    expect(future.met).toBe(false);
    expect(iso(future.resumeAt)).toBe('2026-12-04T12:00:00.001Z');
    expect(evaluateTimeCondition({ timeMode: 'date_compare', operator: 'past' }, ctx, at('2026-12-04T13:00:00Z')).met).toBe(true);
    expect(evaluateTimeCondition({ timeMode: 'date_compare', operator: 'future' }, ctx, at('2026-12-04T10:00:00Z')).met).toBe(true);
    expect(() => evaluateTimeCondition({ timeMode: 'date_compare' }, { ticket: {} })).toThrow(/no usable "due_date"/);
    expect(() => evaluateTimeCondition({ timeMode: 'lunar' }, {})).toThrow(/Unknown time condition mode/);
  });

  it('resolveRunAt handles absolute and relative values', () => {
    const now = at('2026-12-04T10:00:00Z');
    expect(iso(resolveRunAt('+2h', now))).toBe('2026-12-04T12:00:00.000Z');
    expect(iso(resolveRunAt('+3d', now))).toBe('2026-12-07T10:00:00.000Z');
    expect(iso(resolveRunAt('2026-12-25T08:00:00Z', now))).toBe('2026-12-25T08:00:00.000Z');
    expect(() => resolveRunAt('soon', now)).toThrow(ScheduleError);
    expect(() => resolveRunAt('+banana', now)).toThrow(ScheduleError);
  });
});

describe('data_validation condition', () => {
  const ctx = { ticket: { title: 'Printer', requester_email: 'a@b.co', description: '', custom_fields: { employee_id: '12345', site: 'HQ', phone: '+1 555 123 4567' }, priority: 'high' } };

  it('checks required/format/length/range/list rules in all or any mode', () => {
    const ok = evaluateDataValidation({ validationRules: [
      { field: 'title', rule: 'required' }, { field: 'requester_email', rule: 'email' }, { field: 'custom_field.employee_id', rule: 'integer' },
      { field: 'custom_field.employee_id', rule: 'min_length', value: 5 }, { field: 'custom_field.employee_id', rule: 'min', value: 10000 },
      { field: 'custom_field.site', rule: 'one_of', value: 'HQ, Remote' }, { field: 'custom_field.phone', rule: 'phone' }, { field: 'title', rule: 'regex', value: '^Prin' }
    ] }, ctx);
    expect(ok.met).toBe(true);
    const bad = evaluateDataValidation({ validationRules: [{ field: 'description', rule: 'required' }, { field: 'requester_email', rule: 'url' }] }, ctx);
    expect(bad.met).toBe(false);
    expect(bad.results.map((r) => r.passed)).toEqual([false, false]);
    expect(evaluateDataValidation({ validationMode: 'any', validationRules: [{ field: 'description', rule: 'required' }, { field: 'title', rule: 'required' }] }, ctx).met).toBe(true);
    expect(evaluateDataValidation({ field: 'requester_email', validationRule: 'email' }, ctx).met).toBe(true); // single-rule shorthand
    expect(evaluateDataValidation({ validationRules: [{ field: 'nope', rule: 'email' }] }, ctx).met).toBe(false); // missing value never validates
    expect(evaluateDataValidation({ validationRules: [{ field: 'title', rule: 'max', value: 3 }] }, ctx).met).toBe(false);
  });

  it('fails misconfigured rules instead of choosing a branch', () => {
    expect(() => evaluateDataValidation({}, ctx)).toThrow(/at least one rule/);
    expect(() => evaluateDataValidation({ validationRules: [{ field: 'title', rule: 'sparkly' }] }, ctx)).toThrow(/Unknown validation rule/);
    expect(() => evaluateDataValidation({ validationRules: [{ field: 'title', rule: 'regex' }] }, ctx)).toThrow(/needs a value/);
    expect(() => evaluateDataValidation({ validationRules: [{ field: 'title', rule: 'min', value: 'x' }] }, ctx)).toThrow(/numeric/);
    expect(() => evaluateDataValidation({ validationRules: [{ rule: 'required' }] }, ctx)).toThrow(/field and a rule/);
    expect(() => evaluateDataValidation({ validationRules: '{oops' }, ctx)).toThrow(/not valid JSON/);
    expect(() => evaluateDataValidation({ validationMode: 'most', validationRules: [{ field: 'title', rule: 'required' }] }, ctx)).toThrow(/Unknown validation mode/);
    expect(() => evaluateDataValidation({ validationRules: Array.from({ length: 26 }, () => ({ field: 'title', rule: 'required' })) }, ctx)).toThrow(/at most 25/);
    expect(VALIDATION_RULES).toContain('regex');
  });
});

describe('update-style triggers (single and bulk updates carry the same `changes`)', () => {
  it('fires each trigger type only for its own change', () => {
    expect(updateTriggerApplies('ticket_updated', { title: 'x' })).toBe(true);
    expect(updateTriggerApplies('ticket-updated', {})).toBe(true);
    expect(updateTriggerApplies('status_changed', { status: 'closed' })).toBe(true);
    expect(updateTriggerApplies('status_changed', { priority: 'high' })).toBe(false);
    expect(updateTriggerApplies('priority_changed', { priority: 'high' })).toBe(true);
    expect(updateTriggerApplies('priority_changed', { status: 'open' })).toBe(false);
    expect(updateTriggerApplies('user_assigned', { assigned_to: 'u1' })).toBe(true);
    expect(updateTriggerApplies('user_assigned', { assigned_to: null })).toBe(false);
    expect(updateTriggerApplies('ticket_closed', { status: 'closed' })).toBe(true);
    expect(updateTriggerApplies('ticket_closed', { status: 'resolved' })).toBe(false);
    expect(updateTriggerApplies('ticket_resolved', { status: 'resolved' })).toBe(true);
    expect(updateTriggerApplies('status_changed', undefined)).toBe(false);
  });
});
