/**
 * SLA policies + holiday, and a bridge to the SLA service's own pure engine (sla-engine.cjs) so the seeded
 * breach/due-date state is exactly what the running sla-service would compute (it re-evaluates open tickets every
 * 5 minutes and will not flip these results).
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { BACKEND_ROOT } from '../lib/env.js';
import { TENANT_ID, upsert, uid } from './lib.js';

const require = createRequire(import.meta.url);
const slaDir = path.join(BACKEND_ROOT, 'microservices', 'sla-service');
export const engine = require(path.join(slaDir, 'sla-engine.cjs'));
export const calendarLib = require(path.join(slaDir, 'sla-calendar.cjs'));

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];

export const POLICY_DEFS = [
  { key: 'critical', name: 'P1 - Critical incident (24x7)', priority: 'critical', fr: 15, resp: 60, res: 240, bh: false, esc: 120,
    description: 'Service down or security incident affecting many users. Clock runs 24x7.' },
  { key: 'high', name: 'P2 - High priority', priority: 'high', fr: 60, resp: 180, res: 360, bh: true, esc: 240,
    description: 'Major function impaired for a team or VIP. Business hours (Mon-Fri 08:00-18:00).' },
  { key: 'medium', name: 'P3 - Standard', priority: 'medium', fr: 240, resp: 360, res: 600, bh: true, esc: 0,
    description: 'Single user impacted with a workaround. Business hours.' },
  { key: 'low', name: 'P4 - Low / service request', priority: 'low', fr: 480, resp: 720, res: 1800, bh: true, esc: 0,
    description: 'Requests and minor questions. Business hours.' },
];

export async function seedSlaPolicies(client, { users, now }) {
  const policies = [];
  for (const p of POLICY_DEFS) {
    const row = await upsert(client, 'sla_policies', {
      id: uid(`sla:policy:${p.key}`),
      tenant_id: TENANT_ID,
      name: p.name,
      description: p.description,
      priority: p.priority,
      category: 'general',
      first_response_time: p.fr,
      response_time: p.resp,
      resolution_time: p.res,
      business_hours_only: p.bh,
      business_hours_start: '08:00:00',
      business_hours_end: '18:00:00',
      business_days: WEEKDAYS,
      timezone: 'UTC',
      escalation_enabled: p.esc > 0,
      escalation_time: p.esc || 720,
      escalation_assignee_id: p.esc > 0 ? users.priya : null,
      is_active: true,
      created_by: users.admin,
    });
    policies.push(row);
  }
  const year = new Date(now).getUTCFullYear();
  const holidays = [
    [`${year}-11-26`, 'Thanksgiving Day'],
    [`${year}-12-25`, 'Christmas Day'],
    [`${year + 1}-01-01`, "New Year's Day"],
    [`${year}-10-12`, 'Company Day of Rest'],
  ];
  for (const [date, name] of holidays) {
    await upsert(client, 'sla_holidays', { id: uid(`sla:holiday:${date}`), tenant_id: TENANT_ID, holiday_date: date, name, created_by: users.admin });
  }
  return { policies, holidayDates: holidays.map(([d]) => d) };
}

/** Evaluate one ticket with the real engine. history: [{from_status,to_status,changed_at}] */
export function evaluate({ policies, holidayDates, ticket, history, firstStaffCommentAt, now }) {
  const policy = ticket.status === 'cancelled' ? null : engine.pickPolicy(policies, ticket);
  const calendar = policy ? engine.calendarForPolicy(policy, { holidays: holidayDates, tenantTimezone: null }) : null;
  const result = engine.evaluateTicketSla({ ticket, policy, calendar, history, firstStaffCommentAt, now });
  return { policy, calendar, result };
}
