/**
 * ~180 tickets over the last 90 days with the whole life cycle around them: status history, activity timeline,
 * public replies + internal notes, SLA state (computed with the SLA service's own engine), CSAT, links, a merged pair,
 * tags, custom fields and attachments' metadata.
 */
import { TENANT_ID, GLOBEX_TENANT_ID, uid, upsert, insert, J, DAY, HOUR, MIN, ensureTicketCategories } from './lib.js';
import { POOLS, TEMPLATES, GENERIC, CSAT_COMMENTS } from './ticket-content.js';
import { staffKeys, customerKeys } from './people.js';
import { evaluate, calendarLib } from './sla.js';

const TICKET_TOTAL = 170; // generated; plus the hand-written story tickets below
export const ID_PATTERN = '^TICK-1[0-9]{3}$'; // every id this seed owns

const EMAIL_REQUESTERS = [
  { name: 'Karen Doyle', email: 'karen.doyle@northwind-partners.com' },
  { name: 'Samir Patel', email: 'samir.patel@brightpath-consulting.com' },
  { name: 'Julia Fischer', email: 'j.fischer@acme-logistics.eu' },
];

const TEAM_AGENTS = {
  sd: ['demoagent', 'tom', 'sofia'],
  infra: ['daniel', 'daniel', 'daniel', 'tom'],
  sec: ['mei', 'mei', 'sofia'],
};

const WEIGHTS = { 'pw-reset': 2.2, 'access-app': 2, 'vpn-drop': 1.6, 'outlook-sync': 1.5, printer: 1.4, 'laptop-boot': 1.2, onboarding: 1.1 };

const fill = (s, ctx) => String(s).replace(/\{(\w+)\}/g, (_, k) => ctx[k] ?? `{${k}}`);

// ---- hand-written storylines (indices into TEMPLATES by id) -------------------------------------------------------
// ageH = hours ago the ticket was created; resH = hours after creation until resolution.
const STORIES = [
  { id: 'TICK-1171', tpl: 'vpn-connect', title: 'MAJOR INCIDENT: VPN gateway unreachable - all remote staff affected', prio: 'critical', status: 'resolved', ageH: 24 * 26, resH: 3.2, who: 'olivia', assignee: 'daniel', tags: ['major-incident', 'vpn', 'outage'],
    desc: 'Monitoring shows the primary VPN gateway (vpn-gw-01) is not accepting connections since 08:41 UTC. Roughly 300 remote users cannot reach internal systems. Failover to vpn-gw-02 did not trigger automatically.',
    res: 'Root cause: expired certificate on vpn-gw-01 combined with a failover health check that only tested the TCP port. The certificate was renewed, failover tested and the health check now validates the TLS handshake. Post-incident review PIR-2026-014 attached.' },
  { id: 'TICK-1172', tpl: 'vpn-connect', title: 'VPN not working - cannot reach the intranet from home', prio: 'high', status: 'closed', ageH: 24 * 26 - 0.4, resH: 3.4, who: 'rahul', assignee: 'daniel', tags: ['vpn'] },
  { id: 'TICK-1173', tpl: 'vpn-connect', title: 'Cannot connect to VPN (certificate error)', prio: 'high', status: 'closed', ageH: 24 * 26 - 0.7, resH: 3.4, who: 'lucas', assignee: 'daniel', tags: ['vpn'], mergedInto: 'TICK-1172' },
  { id: 'TICK-1174', tpl: 'vpn-drop', title: 'VPN connects but internal sites time out', prio: 'high', status: 'closed', ageH: 24 * 26 - 1.1, resH: 4.0, who: 'grace', assignee: 'tom', tags: ['vpn'] },
  { id: 'TICK-1175', tpl: 'portal-down', title: 'Customer portal returns 502 for about 30% of requests', prio: 'critical', status: 'in_progress', ageH: 2.3, who: 'ethan', assignee: 'daniel', tags: ['major-incident', 'outage', 'portal'],
    desc: 'Health checks on the customer portal web tier are failing intermittently (502 from the load balancer). Customer support is receiving calls. Started shortly after the 09:30 release.' },
  { id: 'TICK-1176', tpl: 'portal-down', title: 'Customers cannot submit orders - portal error 502', prio: 'critical', status: 'open', ageH: 1.4, who: 'nora', tags: ['outage', 'portal'], unassigned: true,
    desc: 'Three customers called about order submission failing with a 502 error.' },
  { id: 'TICK-1177', tpl: 'payroll', title: 'Payroll portal unavailable on the last day of the month', prio: 'high', status: 'waiting', ageH: 30, who: 'olivia', assignee: 'sofia', tags: ['payroll', 'hr', 'vip'] },
  { id: 'TICK-1178', tpl: 'sap', title: 'SAP posting fails for the whole Finance team after role change', prio: 'high', status: 'in_progress', ageH: 52, who: 'olivia', assignee: 'sofia', tags: ['sap', 'finance', 'vip'] },
  { id: 'TICK-1179', tpl: 'phishing', title: 'Credential-harvesting email targeting Finance (invoice lure)', prio: 'critical', status: 'resolved', ageH: 24 * 9, resH: 5, who: 'olivia', assignee: 'mei', tags: ['phishing', 'security', 'vip'] },
  { id: 'TICK-1180', tpl: 'backup', title: 'Quarterly restore test for the ERP database', prio: 'low', status: 'open', ageH: 24 * 6, who: 'ethan', assignee: 'daniel', tags: ['backup', 'compliance'] },
];

const LINKS = [
  // [source, target, type]  (parent: source is the parent; merged: source was merged into target)
  ['TICK-1171', 'TICK-1172', 'parent'],
  ['TICK-1171', 'TICK-1174', 'parent'],
  ['TICK-1173', 'TICK-1172', 'merged'],
  ['TICK-1176', 'TICK-1175', 'duplicate'],
  ['TICK-1178', 'TICK-1177', 'related'],
  ['TICK-1179', 'TICK-1171', 'related'],
];

// Office-hours helpers work in the tenant's effective time zone (the SLA calendars do), so that seeded timestamps
// fall inside business hours whatever zone the tenant is configured with.
let TZ = 'UTC';
const localDow = ({ y, m, d }) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
const addLocalDays = ({ y, m, d }, n) => { const x = new Date(Date.UTC(y, m - 1, d + n)); return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() }; };
const toUtc = (ld, h, min) => calendarLib.zonedToUtc(ld.y, ld.m, ld.d, h * 60 + min, TZ);

/** Move a timestamp to office hours (Mon-Fri 08:00-18:00 local). */
function snapBusiness(t) {
  let ld = calendarLib.localDate(t, TZ);
  while ([0, 6].includes(localDow(ld))) ld = addLocalDays(ld, 1);
  const h = 8 + (Math.floor(t / MIN) % 9);
  return toUtc(ld, h, Math.floor(t / 1000) % 60);
}

/** An office-hours instant on the local day of `t` (hour 8-17), moving weekend days back to Friday. */
function officeInstant(t, rnd) {
  let ld = calendarLib.localDate(t, TZ);
  while ([0, 6].includes(localDow(ld))) ld = addLocalDays(ld, -1);
  return toUtc(ld, rnd.int(8, 17), rnd.int(0, 59));
}

export async function purgeSeededTickets(client) {
  const fks = (await client.query(
    `SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
       FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.contype = 'f' AND c.confrelid = 'tickets'::regclass AND format_type(a.atttypid, a.atttypmod) LIKE 'character varying%'`)).rows;
  const ids = (await client.query(`SELECT id FROM tickets WHERE tenant_id = ANY($1::uuid[]) AND id ~ $2`, [[TENANT_ID, GLOBEX_TENANT_ID], '^TICK-[12][0-9]{3}$'])).rows.map((r) => r.id);
  if (ids.length === 0) return 0;
  await client.query('DELETE FROM sla_breach_alerts WHERE ticket_id = ANY($1::varchar[])', [ids]); // references sla_metrics
  for (const { tbl, col } of fks) {
    await client.query(`DELETE FROM ${tbl} WHERE ${col} = ANY($1::varchar[])`, [ids]);
  }
  await client.query('DELETE FROM tickets WHERE id = ANY($1::varchar[])', [ids]);
  return ids.length;
}

export async function seedTickets(client, ctx) {
  const { users, teams, rnd, now, policies, holidayDates, log } = ctx;
  const nowMs = now;
  const staffSet = new Set([...staffKeys, 'priya', 'marcus', 'admin']);
  const tenantTz = (await client.query(
    `SELECT COALESCE(NULLIF(ts.settings->>'timezone', ''), NULLIF(t.settings->>'timezone', '')) AS tz
       FROM tenants t LEFT JOIN tenant_settings ts ON ts.tenant_id = t.id WHERE t.id = $1`, [TENANT_ID]).catch(() => ({ rows: [] }))).rows[0]?.tz;
  const tenantTimezone = tenantTz && calendarLib.isValidTimezone(tenantTz) ? tenantTz : null;
  TZ = tenantTimezone || 'UTC';

  // Custom fields
  const fieldDefs = [
    { key: 'device', name: 'Affected Device', type: 'text', options: null },
    { key: 'site', name: 'Office Location', type: 'select', options: POOLS.site },
    { key: 'impact', name: 'Business Impact', type: 'select', options: ['None', 'Minor', 'Major', 'Critical'] },
    { key: 'os', name: 'Operating System', type: 'select', options: ['Windows 11', 'macOS 14', 'iOS 18', 'Android 15', 'Ubuntu 24.04'] },
  ];
  const fieldIds = {};
  for (const [i, f] of fieldDefs.entries()) {
    fieldIds[f.key] = uid(`cf:def:${f.key}`);
    await upsert(client, 'custom_field_definitions', {
      id: fieldIds[f.key], tenant_id: TENANT_ID, name: f.name, field_type: f.type, options: f.options ? J(f.options.map((o) => ({ label: o, value: o }))) : null,
      required: false, order_index: i + 1, category: null, field_config: J({ fieldKey: f.key, description: `${f.name} (demo field)`, createdBy: 'seed' }),
    });
  }

  const tplById = Object.fromEntries(TEMPLATES.map((t) => [t.id, t]));
  const weighted = {};
  for (const t of TEMPLATES) weighted[t.id] = WEIGHTS[t.id] ?? 1;

  // ---- plan every ticket -------------------------------------------------------------------------------------------
  const plans = [];
  for (let i = 0; i < TICKET_TOTAL; i++) {
    const tpl = tplById[rnd.weighted(weighted)];
    const ageDays = 90 * Math.pow(rnd.next(), 1.05);
    let created = nowMs - ageDays * DAY;
    if (rnd.chance(0.9)) {
      created = officeInstant(created, rnd);
      if (created > nowMs - 20 * MIN) created = officeInstant(created - DAY, rnd);
    }
    const age = (nowMs - created) / DAY;
    const status = rnd.weighted(age <= 3
      ? { open: 42, in_progress: 32, waiting: 10, resolved: 11, closed: 2, cancelled: 3 }
      : age <= 14 ? { open: 12, in_progress: 14, waiting: 12, resolved: 28, closed: 30, cancelled: 4 }
        : age <= 45 ? { open: 5, in_progress: 7, waiting: 6, resolved: 22, closed: 54, cancelled: 6 }
          : { open: 0, in_progress: 0, waiting: 0, resolved: 8, closed: 85, cancelled: 7 });
    plans.push({
      id: `TICK-${1001 + i}`, tpl, created, status,
      prio: rnd.weighted(tpl.prio.low + tpl.prio.medium + tpl.prio.high + tpl.prio.critical === 0 ? { medium: 1 } : tpl.prio),
      who: rnd.weighted({ ...Object.fromEntries(customerKeys.map((k) => [k, k === 'olivia' ? 1.2 : 1])), email: 1.0, agent: 0.25 }),
    });
  }
  for (const s of STORIES) {
    plans.push({
      id: s.id, tpl: tplById[s.tpl], created: nowMs - s.ageH * HOUR, status: s.status, prio: s.prio, who: s.who, story: s,
    });
  }
  plans.sort((a, b) => a.created - b.created);

  const counts = { tickets: 0, comments: 0, internal: 0, activities: 0, history: 0, csat: 0, breaches: 0, metrics: 0, links: 0, cfv: 0, watchers: 0 };
  const byId = {};

  for (const plan of plans) {
    const { tpl, story } = plan;
    const pol = policies.find((p) => p.priority === plan.prio);
    const calOf = (policy) => calendarLib.buildCalendar({ businessHoursOnly: policy.business_hours_only === true, start: policy.business_hours_start, end: policy.business_hours_end, days: policy.business_days, timezone: tenantTimezone || policy.timezone || 'UTC', holidays: holidayDates });
    const cal = calOf(pol);

    // requester
    let requester; let creatorId; let reqEmail = null; let reqName = null; let source = 'web'; let first;
    if (plan.who === 'email' && !story) {
      const e = rnd.pick(EMAIL_REQUESTERS);
      requester = { email: true, name: e.name, id: users.admin }; reqEmail = e.email; reqName = e.name; creatorId = users.admin; source = 'email'; first = e.name.split(' ')[0];
    } else if (plan.who === 'agent' && !story) {
      const cust = rnd.pick(customerKeys);
      requester = { key: cust, id: users[cust] }; creatorId = users.priya; first = cust[0].toUpperCase() + cust.slice(1); source = 'phone';
    } else {
      const k = story ? story.who : plan.who;
      requester = { key: k, id: users[k] }; creatorId = users[k];
      first = k[0].toUpperCase() + k.slice(1);
    }
    const reqDisplayFirst = reqName ? reqName.split(' ')[0] : first;

    const teamAgents = TEAM_AGENTS[tpl.team];
    const assigneeKey = story?.assignee ?? rnd.pick(rnd.chance(0.15) ? TEAM_AGENTS.sd : teamAgents);
    const ctx = {
      name: reqDisplayFirst, device: rnd.pick(POOLS.device), site: rnd.pick(POOLS.site), app: rnd.pick(POOLS.app), room: rnd.pick(POOLS.room), n: rnd.pick(POOLS.n),
    };
    const title = story?.title ?? fill(rnd.pick(tpl.titles), ctx);
    const description = story?.desc ?? fill(tpl.desc, ctx);

    // ---- timeline
    const created = plan.created;
    let status = plan.status;
    const slowFR = rnd.chance(0.07);
    const frFactor = slowFR ? 1.1 + rnd.next() * 3 : Math.min(0.95, Math.max(0.03, rnd.logn(0.22, 0.5)));
    const frAt = Math.round(calendarLib.addWorkingMinutes(cal, created, Math.max(3, pol.first_response_time * frFactor), []));
    const slowRes = rnd.chance(0.07);
    const resFactor = slowRes ? 1.1 + rnd.next() * 1.4 : Math.min(0.95, Math.max(0.1, rnd.logn(0.38, 0.5)));
    let resAt = story?.resH != null ? created + story.resH * HOUR
      : Math.round(calendarLib.addWorkingMinutes(cal, created, Math.max(20, pol.resolution_time * resFactor), []));
    resAt = Math.max(resAt, frAt + 20 * MIN);

    const hasResponse = frAt < nowMs - 5 * MIN;
    if (status !== 'open' && status !== 'cancelled' && !hasResponse) status = 'open';
    if ((status === 'resolved' || status === 'closed') && resAt > nowMs - 30 * MIN) status = 'in_progress';
    const closedAt = resAt + rnd.int(1, 3) * DAY + rnd.int(0, 8) * HOUR;
    if (status === 'closed' && closedAt > nowMs - HOUR) status = 'resolved';
    if (story?.status === 'closed') status = 'closed';
    const wAt = frAt + Math.round((Math.min(resAt, nowMs) - frAt) * (0.3 + 0.3 * rnd.next()));
    if (status === 'waiting' && wAt > nowMs - 15 * MIN) status = 'in_progress';

    const assigned = status !== 'cancelled' && !story?.unassigned && (status !== 'open' || rnd.chance(0.55) || story);
    const assigneeId = assigned ? users[assigneeKey] : null;
    const events = [];
    const E = (e) => events.push(e);
    const staffUser = (key) => users[key];
    const clampT = (t) => Math.min(t, nowMs - MIN);

    E({ t: created, type: 'created' });
    let lastT = created;
    if (assigned) {
      const at = clampT(Math.min(created + rnd.int(3, 25) * MIN, frAt));
      E({ t: at, type: 'assign', to: assigneeId, by: rnd.chance(0.5) ? users.priya : users.admin });
    }
    if (rnd.chance(0.08) && status !== 'cancelled') {
      const at = clampT(created + rnd.int(30, 120) * MIN);
      E({ t: at, type: 'priority', from: plan.prio === 'critical' ? 'high' : 'medium', to: plan.prio, by: users.priya });
    }

    const agentId = assigneeId || users.demoagent;
    const addComment = (t, who, text, { internal = false } = {}) => {
      const isEmailReq = who === 'customer' && requester.email;
      E({
        t: clampT(t), type: 'comment', internal, who,
        user: who === 'agent' ? agentId : (requester.email ? users.admin : requester.id),
        text, ...(isEmailReq ? { author_email: reqEmail, author_name: reqName, source: 'email' } : {}),
      });
    };
    const nm = (s) => fill(s, ctx);

    if (status === 'cancelled') {
      const at = created + rnd.int(1, 40) * HOUR;
      addComment(Math.min(at - 5 * MIN, nowMs - 2 * HOUR), 'customer', rnd.pick(GENERIC.cancelled));
      E({ t: clampT(Math.min(at, nowMs - HOUR)), type: 'status', from: 'open', to: 'cancelled', by: requester.email ? users.priya : requester.id });
    } else if (status !== 'open') {
      E({ t: frAt, type: 'status', from: 'open', to: 'in_progress', by: agentId });
      addComment(frAt + MIN, 'agent', nm(rnd.pick(GENERIC.firstReply)));
      const done = status === 'resolved' || status === 'closed';
      const endT = done ? resAt : nowMs;
      const span = Math.max(endT - frAt, HOUR);
      // snapBusiness() moves an instant to office hours of that local day, which can land BEFORE it: keep every event
      // between the first reply and the end of the ticket's work so nothing is dated before the ticket was created.
      const at = (f) => Math.max(frAt + 2 * MIN, Math.min(snapBusiness(frAt + span * f), endT - 5 * MIN));
      let step = 0.12;
      if (rnd.chance(0.55)) { addComment(at(step), 'agent', nm(tpl.note), { internal: true }); step += 0.1; }
      const asks = status === 'waiting' || rnd.chance(0.6);
      if (asks) {
        const askT = status === 'waiting' ? wAt : at(step);
        addComment(askT, 'agent', nm(tpl.ask));
        if (status === 'waiting') {
          E({ t: clampT(askT + MIN), type: 'status', from: 'in_progress', to: 'waiting', by: agentId });
        } else {
          addComment(askT + rnd.int(15, 240) * MIN, 'customer', nm(tpl.cust));
          step += 0.2;
          if (rnd.chance(0.35)) {
            E({ t: clampT(askT + 5 * MIN), type: 'status', from: 'in_progress', to: 'waiting', by: agentId });
            E({ t: clampT(askT + rnd.int(20, 240) * MIN + 1000), type: 'status', from: 'waiting', to: 'in_progress', by: requester.email ? users.admin : requester.id });
          }
        }
      }
      if (!done && status === 'in_progress' && rnd.chance(0.5)) addComment(at(0.8), 'agent', nm(rnd.pick(GENERIC.followUp)));
      if (done) {
        if (rnd.chance(0.12)) { addComment(at(0.5), 'customer', rnd.pick(GENERIC.stillBroken)); }
        addComment(resAt - 2 * MIN, 'agent', nm(story?.res ?? tpl.res));
        E({ t: resAt, type: 'status', from: 'in_progress', to: 'resolved', by: agentId });
        if (rnd.chance(0.55)) addComment(resAt + rnd.int(3, 25) * MIN, 'customer', rnd.pick(GENERIC.customerThanks));
        if (status === 'closed') {
          addComment(closedAt - MIN, 'agent', GENERIC.closed);
          E({ t: closedAt, type: 'status', from: 'resolved', to: 'closed', by: agentId });
        }
      }
    }
    if (story?.mergedInto) {
      const st = created + (story.resH + 0.2) * HOUR;
      E({ t: st, type: 'comment', internal: false, user: users.admin, text: `This ticket was merged into ${story.mergedInto}. Please follow ${story.mergedInto} for further updates.`, source: 'system' });
    }

    events.sort((a, b) => a.t - b.t);
    // never in the future
    for (const e of events) e.t = Math.min(e.t, nowMs - MIN);

    // ---- derive history / sla inputs
    const history = [{ from_status: null, to_status: 'open', changed_at: new Date(created) }];
    for (const e of events) if (e.type === 'status') history.push({ from_status: e.from, to_status: e.to, changed_at: new Date(e.t) });
    const firstStaff = events.find((e) => e.type === 'comment' && !e.internal && e.who === 'agent');
    const lastEvent = events.length ? events[events.length - 1].t : created;
    // Resolved/closed tickets keep updated_at close to resolution (the closing housekeeping step does not touch it) so
    // analytics that compare updated_at with the target stay meaningful.
    const lastT2 = (status === 'resolved' || status === 'closed') ? Math.min(lastEvent, resAt + 26 * MIN) : lastEvent;
    const resolvedAt = (status === 'resolved' || status === 'closed') ? new Date(resAt) : null;
    const slaTicket = {
      id: plan.id, status, priority: plan.prio, category: tpl.cat, created_at: new Date(created), updated_at: new Date(lastT2), resolved_at: resolvedAt,
    };
    const { policy, result: r } = evaluate({ policies, holidayDates, ticket: slaTicket, history, firstStaffCommentAt: firstStaff ? new Date(firstStaff.t) : null, now: nowMs });
    const ts = (v) => (v == null ? null : new Date(v));
    const breached = Boolean(policy && (r.firstResponseBreached || r.resolutionBreached));

    const tags = [...new Set([...(story?.tags ?? tpl.tags), ...(requester.key === 'olivia' ? ['vip'] : [])])];
    const cf = {
      'Affected Device': ctx.device, 'Office Location': ctx.site,
      'Business Impact': plan.prio === 'critical' ? 'Critical' : plan.prio === 'high' ? 'Major' : plan.prio === 'medium' ? 'Minor' : 'None',
      'Operating System': /MacBook/.test(ctx.device) ? 'macOS 14' : 'Windows 11',
    };
    const actualHours = resolvedAt ? Math.round((0.25 + rnd.next() * (plan.prio === 'critical' ? 8 : 4)) * 4) / 4 : null;

    await insert(client, 'tickets', {
      id: plan.id, title, description, status, priority: plan.prio, category: tpl.cat, assigned_to: assigneeId, created_by: creatorId, tenant_id: TENANT_ID,
      tags, due_date: policy && !resolvedAt ? ts(r.resolutionDueAt) : null,
      sla_due_date: policy ? ts(r.resolutionDueAt) : null, sla_due_at: policy ? ts(r.resolutionDueAt) : null,
      sla_first_response_due_at: policy ? ts(r.firstResponseDueAt) : null, sla_breached: breached, sla_paused: policy ? r.paused : false,
      sla_policy_id: policy ? policy.id : null, sla_calendar: policy ? (policy.business_hours_only ? 'business_hours' : 'calendar_hours') : null,
      first_response_at: ts(r.firstResponseAt),
      estimated_hours: policy ? Math.round(policy.resolution_time / 60 / 4 * 4) / 4 : null, actual_hours: actualHours,
      resolution: resolvedAt ? nm(story?.res ?? tpl.res) : null, workflow_state: J({}),
      resolved_at: resolvedAt, created_at: new Date(created), updated_at: new Date(lastT2),
      affected_service: tpl.svc, error_code: plan.id.endsWith('1') && tpl.id === 'vpn-connect' ? 'VPN-809' : null,
      custom_fields: J(cf), team_id: teams[tpl.team], source, requester_email: reqEmail, requester_name: reqName,
    });
    counts.tickets++;
    byId[plan.id] = { status, resolvedAt, requester, resAt, created, firstResponse: r.firstResponseAt, policy, r, assigneeId, tplId: tpl.id, prio: plan.prio, title, assigneeKey, creatorId, category: tpl.cat };

    // status history
    for (const h of history) {
      await client.query('INSERT INTO ticket_status_history (ticket_id, tenant_id, from_status, to_status, changed_at) VALUES ($1,$2,$3,$4,$5)', [plan.id, TENANT_ID, h.from_status, h.to_status, h.changed_at]);
      counts.history++;
    }

    // events -> comments + activities
    const activity = async (t, user, action, details) => {
      await client.query('INSERT INTO ticket_activities (id, ticket_id, user_id, action, details, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [uid(`act:${plan.id}:${counts.activities}`), plan.id, user, action, JSON.stringify(details), new Date(t)]);
      counts.activities++;
    };
    for (const e of events) {
      if (e.type === 'created') await activity(e.t, creatorId, 'ticket_created', { priority: plan.prio, category: tpl.cat, assigned_to: assigneeId, source });
      else if (e.type === 'assign') await activity(e.t, e.by, 'assignee_changed', { field: 'assigned_to', from: null, to: e.to });
      else if (e.type === 'priority') await activity(e.t, e.by, 'priority_changed', { field: 'priority', from: e.from, to: e.to });
      else if (e.type === 'status') await activity(e.t, e.by, 'status_changed', { field: 'status', from: e.from, to: e.to });
      else if (e.type === 'comment') {
        const c = (await client.query(
          `INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal, source, author_email, author_name, created_at, updated_at, merged_from_ticket_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,NULL) RETURNING id`,
          [plan.id, e.user, TENANT_ID, e.text, e.internal, e.source ?? null, e.author_email ?? null, e.author_name ?? null, new Date(e.t)])).rows[0];
        counts.comments++; if (e.internal) counts.internal++;
        await activity(e.t, e.user, 'comment_added', { commentId: c.id, is_internal: e.internal, excerpt: e.text.slice(0, 200) });
      }
    }

    // custom field values
    const vals = { device: cf['Affected Device'], site: cf['Office Location'], impact: cf['Business Impact'], os: cf['Operating System'] };
    for (const [k, v] of Object.entries(vals)) {
      await client.query(`INSERT INTO custom_field_values (id, ticket_id, field_id, tenant_id, value) VALUES ($1,$2,$3,$4,$5)
                          ON CONFLICT (ticket_id, field_id) DO UPDATE SET value = EXCLUDED.value`, [uid(`cfv:${plan.id}:${k}`), plan.id, fieldIds[k], TENANT_ID, v]);
      counts.cfv++;
    }

    // SLA breaches, metrics and alerts
    if (policy) {
      const fr = r.firstResponseAt != null ? Math.max(0, Math.round((r.firstResponseAt - created) / MIN)) : null;
      const total = resolvedAt ? Math.round((resAt - created) / MIN) : null;
      const metricId = uid(`sla:metric:${plan.id}`);
      await upsert(client, 'sla_metrics', {
        id: metricId, ticket_id: plan.id, sla_policy_id: policy.id, tenant_id: TENANT_ID, ticket_created_at: new Date(created),
        first_response_at: ts(r.firstResponseAt), last_response_at: ts(lastT2), resolved_at: resolvedAt, first_response_time: fr, total_response_time: fr, resolution_time: total,
        first_response_breached: r.firstResponseBreached, response_time_breached: false, resolution_time_breached: r.resolutionBreached,
        first_response_breach_at: ts(r.firstResponseBreachAt), resolution_time_breach_at: ts(r.resolutionBreachAt),
        status: resolvedAt ? 'completed' : 'active', created_at: new Date(created), updated_at: new Date(lastT2),
      });
      counts.metrics++;
      const addBreach = async (type, at, level) => {
        await client.query(
          `INSERT INTO sla_breaches (id, ticket_id, sla_policy_id, breach_type, breach_time, escalation_level, created_at, notified_at)
           VALUES ($1,$2,$3,$4,$5,$6,$5,$5) ON CONFLICT (ticket_id, sla_policy_id, breach_type) DO NOTHING`,
          [uid(`sla:breach:${plan.id}:${type}`), plan.id, policy.id, type, new Date(Math.min(at, nowMs - MIN)), level]);
        counts.breaches++;
        if (type !== 'escalation') {
          const label = type === 'first_response' ? 'first response' : 'resolution';
          const old = nowMs - at > 2 * DAY;
          await upsert(client, 'sla_breach_alerts', {
            id: uid(`sla:alert:${plan.id}:${type}`), sla_metric_id: metricId, ticket_id: plan.id, tenant_id: TENANT_ID, breach_type: type, breach_time: new Date(Math.min(at, nowMs - MIN)),
            severity: plan.prio === 'critical' ? 'critical' : plan.prio === 'high' ? 'high' : 'medium',
            message: `The ${label} target of policy "${policy.name}" was missed for ${plan.id}.`, notified_users: assigneeId ? [assigneeId] : [],
            notification_sent: true, notification_sent_at: new Date(Math.min(at, nowMs - MIN)), acknowledged: old, acknowledged_by: old ? users.priya : null,
            acknowledged_at: old ? new Date(at + 3 * HOUR) : null, created_at: new Date(Math.min(at, nowMs - MIN)),
          });
        }
      };
      if (r.firstResponseBreached) await addBreach('first_response', r.firstResponseBreachAt, 0);
      if (r.resolutionBreached) await addBreach('resolution', r.resolutionBreachAt, 0);
      if (r.escalate) await addBreach('escalation', r.escalationDueAt, 1);
    }

    // CSAT
    if (resolvedAt && resAt < nowMs - 3 * HOUR && (story ? false : rnd.chance(0.42))) {
      const rating = rnd.weighted({ good: slowRes ? 30 : 74, neutral: 18, bad: slowRes ? 40 : 8 });
      const when = Math.min(resAt + rnd.int(2, 40) * HOUR, nowMs - HOUR);
      await upsert(client, 'ticket_csat', {
        id: uid(`csat:${plan.id}`), tenant_id: TENANT_ID, ticket_id: plan.id, rating, comment: rnd.chance(0.6) ? rnd.pick(CSAT_COMMENTS[rating]) : null,
        respondent_user_id: requester.email ? null : requester.id, channel: rnd.pick(['email_link', 'app']), created_at: new Date(when), updated_at: new Date(when),
      }, { conflict: 'id' });
      counts.csat++;
    }
    if (story && (story.tags?.includes('vip') || plan.prio === 'critical')) {
      for (const w of [users.admin, users.priya]) {
        await client.query('INSERT INTO ticket_watchers (id, ticket_id, user_id, created_at) VALUES ($1,$2,$3,$4)', [uid(`watch:${plan.id}:${w}`), plan.id, w, new Date(created)]);
        counts.watchers++;
      }
    }
  }

  // ---- links ---------------------------------------------------------------------------------------------------------
  for (const [src, tgt, type] of LINKS) {
    const at = new Date(Math.min(byId[src].created, byId[tgt].created) + 20 * MIN);
    await upsert(client, 'ticket_links', { id: uid(`link:${src}:${tgt}`), tenant_id: TENANT_ID, source_ticket_id: src, target_ticket_id: tgt, link_type: type, created_by: users.priya, created_at: at });
    await client.query('INSERT INTO ticket_activities (id, ticket_id, user_id, action, details, created_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [uid(`act:link:${src}:${tgt}`), src, users.priya, type === 'merged' ? 'ticket_merged' : 'link_added', JSON.stringify(type === 'merged' ? { sourceTicketId: src, targetTicketId: tgt, role: 'source', commentsMoved: 0 } : { relation: type, otherTicketId: tgt }), at]);
    counts.links++;
  }
  // a few "related" links between similar generated tickets
  const generated = plans.filter((p) => !p.story);
  const seenPair = new Set();
  for (const tplId of ['vpn-drop', 'outlook-sync', 'printer', 'laptop-boot', 'pw-reset', 'access-app']) {
    const same = generated.filter((p) => p.tpl.id === tplId).slice(0, 2);
    if (same.length === 2) {
      const [a, b] = same; const key = `${a.id}|${b.id}`;
      if (seenPair.has(key)) continue; seenPair.add(key);
      await upsert(client, 'ticket_links', { id: uid(`link:${a.id}:${b.id}`), tenant_id: TENANT_ID, source_ticket_id: a.id, target_ticket_id: b.id, link_type: 'related', created_by: users.tom, created_at: new Date(Math.max(a.created, b.created) + HOUR) });
      counts.links++;
    }
  }

  // The tenant's category list is what the ticket forms offer: it has to contain every category the demo tickets use
  // (otherwise the edit page offers a list the tickets are not in). Idempotent: only missing ones are appended.
  await ensureTicketCategories(client, TENANT_ID, [...Object.values(byId).map((t) => t.category), ...TEMPLATES.map((t) => t.cat)]);

  return { counts, byId };
}
