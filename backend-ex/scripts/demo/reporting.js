/** Dashboards, saved reports, saved searches, tenant usage and the second demo tenant ("Globex"). */
import bcrypt from 'bcryptjs';
import { TENANT_ID, GLOBEX_TENANT_ID, uid, upsert, insert, J, DAY, HOUR, MIN, ensureTicketCategories } from './lib.js';

// Panels in the format the dashboard UI stores and queries (src/types/dashboard.types.ts, POST /api/dashboards/query).
const flt = (field, operator, value) => ({ field, operator, value, enabled: true });
const P = (id, title, type, gridPos, { ds = 'tickets', metrics = [{ field: '*', aggregation: 'count', alias: 'value' }], groupBy = [], filters = [], orderBy, limit, options = {}, unit, description } = {}) => ({
  id, title, type, description, gridPos: { ...gridPos, minW: 2, minH: 2 },
  queries: [{ id: `${id}-q`, dataSource: ds, metrics, groupBy, filters, ...(orderBy ? { orderBy } : {}), ...(limit ? { limit } : {}) }],
  transformations: [], options: { legend: { show: true, position: 'bottom' }, ...options }, fieldConfig: { defaults: unit ? { unit } : {}, overrides: [] }, links: [],
});
const DAILY = [{ field: 'created_at', interval: 'day' }];

function dashboardDefs() {
  return [
    {
      key: 'overview', name: 'Service Desk Overview', description: 'Daily view of the queue: volume, status and priority mix.', owner: 'priya', views: 214, favs: 3, range: '90d',
      panels: [
        P('s1', 'Tickets created', 'stat', { x: 0, y: 0, w: 4, h: 3 }),
        P('s2', 'Open tickets', 'stat', { x: 4, y: 0, w: 4, h: 3 }, { filters: [flt('status', 'in', ['open', 'in_progress', 'waiting'])], description: 'Open, in progress or waiting' }),
        P('s3', 'In progress', 'stat', { x: 8, y: 0, w: 4, h: 3 }, { filters: [flt('status', 'eq', 'in_progress')] }),
        P('p1', 'Tickets by status', 'pie', { x: 0, y: 3, w: 6, h: 6 }, { groupBy: [{ field: 'status' }] }),
        P('b1', 'Tickets by priority', 'bar', { x: 6, y: 3, w: 6, h: 6 }, { groupBy: [{ field: 'priority' }] }),
        P('l1', 'Tickets created per day', 'line', { x: 0, y: 9, w: 12, h: 6 }, { groupBy: DAILY, orderBy: { field: 'name', direction: 'asc' } }),
        P('b2', 'Tickets by category', 'bar', { x: 0, y: 15, w: 12, h: 6 }, { groupBy: [{ field: 'category' }], options: { orientation: 'horizontal' } }),
      ],
    },
    {
      key: 'sla', name: 'SLA Performance', description: 'Breaches, resolution effort and workflow automation at a glance.', owner: 'priya', views: 96, favs: 2, range: '30d',
      panels: [
        P('s1', 'Tickets that missed an SLA target', 'stat', { x: 0, y: 0, w: 4, h: 3 }, { filters: [flt('sla_breached', 'eq', true)] }),
        P('s2', 'Avg effort per ticket (hours)', 'stat', { x: 4, y: 0, w: 4, h: 3 }, { metrics: [{ field: 'actual_hours', aggregation: 'avg', alias: 'value' }], unit: 'h' }),
        P('s3', 'SLA policies', 'stat', { x: 8, y: 0, w: 4, h: 3 }, { ds: 'sla' }),
        P('b1', 'Missed SLA targets by priority', 'bar', { x: 0, y: 3, w: 6, h: 6 }, { groupBy: [{ field: 'priority' }], filters: [flt('sla_breached', 'eq', true)] }),
        P('p1', 'Workflow runs by status', 'donut', { x: 6, y: 3, w: 6, h: 6 }, { ds: 'workflow', groupBy: [{ field: 'status' }] }),
        P('l1', 'Tickets that missed an SLA target per day', 'area', { x: 0, y: 9, w: 12, h: 6 }, { groupBy: DAILY, filters: [flt('sla_breached', 'eq', true)], orderBy: { field: 'name', direction: 'asc' } }),
      ],
    },
    {
      key: 'exec', name: 'Executive Overview', description: 'Monthly summary for management: volume, backlog, assets and automation.', owner: 'admin', views: 58, favs: 4, range: '90d',
      panels: [
        P('t1', 'About this dashboard', 'text', { x: 0, y: 0, w: 12, h: 2 }, { ds: 'tickets', options: { mode: 'markdown', content: '**Executive overview** - ticket volume, backlog, configuration items and workflow automation for the last 90 days. Data is live.' } }),
        P('s1', 'Tickets (90 days)', 'stat', { x: 0, y: 2, w: 3, h: 3 }),
        P('s2', 'Critical tickets', 'stat', { x: 3, y: 2, w: 3, h: 3 }, { filters: [flt('priority', 'eq', 'critical')] }),
        P('s3', 'Configuration items', 'stat', { x: 6, y: 2, w: 3, h: 3 }, { ds: 'cmdb' }),
        P('s4', 'Workflow executions', 'stat', { x: 9, y: 2, w: 3, h: 3 }, { ds: 'workflow' }),
        P('l1', 'Ticket volume per day', 'line', { x: 0, y: 5, w: 8, h: 6 }, { groupBy: DAILY, orderBy: { field: 'name', direction: 'asc' } }),
        P('p1', 'Tickets by status', 'pie', { x: 8, y: 5, w: 4, h: 6 }, { groupBy: [{ field: 'status' }] }),
        P('b1', 'CIs by type', 'bar', { x: 0, y: 11, w: 6, h: 6 }, { ds: 'cmdb', groupBy: [{ field: 'type' }] }),
        P('b2', 'CIs by environment', 'donut', { x: 6, y: 11, w: 6, h: 6 }, { ds: 'cmdb', groupBy: [{ field: 'environment' }] }),
      ],
    },
  ];
}

export async function seedDashboards(client, { users, now }) {
  let n = 0; let panels = 0;
  // an earlier iteration of this seed copied the legacy template panels (a format the dashboard UI cannot render)
  await client.query('DELETE FROM dashboards WHERE id = ANY($1::uuid[])', [['Ticket Overview', 'SLA Performance', 'Executive Overview', 'Operations Command Center'].map((k) => uid(`dash:${k}`))]);
  for (const d of dashboardDefs()) {
    await upsert(client, 'dashboards', {
      id: uid(`dash:${d.key}`), tenant_id: TENANT_ID, created_by: users[d.owner], name: d.name, description: d.description, panels: J(d.panels), global_filters: J({}), time_range: d.range,
      auto_refresh: true, refresh_interval: 60, layout: 'grid', is_template: false, is_public: false, tags: ['demo'], view_count: d.views, favorite_count: d.favs,
      created_at: new Date(now - (60 - n * 8) * DAY), updated_at: new Date(now - (n + 1) * DAY),
    });
    n++; panels += d.panels.length;
  }
  return `${n} dashboards with ${panels} panels`;
}

export async function seedReports(client, { users, now }) {
  const reports = [
    ['open-by-priority', 'Open tickets by priority', 'Everything that is still open, in progress or waiting - the daily stand-up list.', 'custom', { filters: { status: ['open', 'in_progress', 'waiting'] }, columns: ['id', 'title', 'status', 'priority', 'category', 'created_at'], groupBy: [], sortBy: 'priority', sortOrder: 'DESC', limit: 200 }, true],
    ['by-category', 'Monthly service desk review - tickets by category', 'Ticket volume per category for the monthly review.', 'analytics', { filters: {}, columns: [], groupBy: ['category'], aggregations: [{ field: '*', function: 'count', alias: 'tickets' }], sortBy: 'tickets', sortOrder: 'DESC' }, true],
    ['by-status', 'Tickets by status', 'Backlog health: distribution across statuses.', 'analytics', { filters: {}, columns: [], groupBy: ['status'], aggregations: [{ field: '*', function: 'count', alias: 'tickets' }] }, false],
    ['critical-high', 'Critical and high priority tickets', 'All P1/P2 tickets for the incident review.', 'custom', { filters: { priority: ['critical', 'high'] }, columns: ['id', 'title', 'status', 'priority', 'category', 'created_at'], groupBy: [], sortBy: 'created_at', sortOrder: 'DESC', limit: 100 }, false],
    ['by-priority', 'Ticket volume by priority', 'How the work splits across priorities.', 'analytics', { filters: {}, columns: [], groupBy: ['priority'], aggregations: [{ field: '*', function: 'count', alias: 'tickets' }] }, false],
    ['security-queue', 'Security and access requests', 'Security and access tickets for the monthly access review.', 'custom', { filters: { category: ['Security', 'Access & Accounts'] }, columns: ['id', 'title', 'status', 'priority', 'created_at'], groupBy: [], sortBy: 'created_at', sortOrder: 'DESC', limit: 100 }, false],
  ];
  let n = 0; let runs = 0;
  for (const [i, [key, name, description, type, configuration, isPublic]] of reports.entries()) {
    const id = uid(`report:${key}`);
    await upsert(client, 'custom_reports', { id, tenant_id: TENANT_ID, created_by: users[i % 2 ? 'priya' : 'admin'], name, description, report_type: type, configuration: J(configuration), is_public: isPublic, is_template: false, type, created_at: new Date(now - (50 - i * 6) * DAY), updated_at: new Date(now - (i + 1) * 2 * DAY) });
    n++;
    for (let r = 0; r < (i < 3 ? 3 : 1); r++) {
      const started = new Date(now - (r * 9 + i + 1) * DAY - 3 * HOUR);
      await upsert(client, 'report_executions', { id: uid(`report:exec:${key}:${r}`), report_id: id, tenant_id: TENANT_ID, executed_by: users[r % 2 ? 'priya' : 'admin'], execution_type: r === 0 && i === 0 ? 'scheduled' : 'manual', parameters: J({}), status: 'completed', result_data: J({}), execution_time_ms: 120 + r * 40 + i * 15, started_at: started, completed_at: new Date(started.getTime() + 400), results_count: 20 + i * 11 });
      runs++;
    }
  }
  await upsert(client, 'report_subscriptions', { id: uid('report:sub:weekly'), report_id: uid('report:open-by-priority'), tenant_id: TENANT_ID, user_id: users.priya, schedule_cron: '0 7 * * 1', is_active: true, delivery_method: 'email', delivery_config: J({ recipients: ['priya.raman@demo.flowticket.local'] }), last_executed_at: new Date(now - 2 * DAY), next_execution_at: new Date(now + 5 * DAY) });
  return `${n} saved reports, ${runs} report executions, 1 weekly subscription`;
}

export async function seedSavedSearches(client, { users, now }) {
  const rows = [
    ['VPN issues', 'All tickets that mention VPN', 'vpn', {}],
    ['Critical and open', 'Critical tickets that are not yet resolved', '', { priority: ['critical'], status: ['open', 'in_progress', 'waiting'] }],
    ['Unassigned tickets', 'Tickets nobody owns yet', '', { unassigned: true }],
    ['Phishing reports', 'Phishing and suspicious email', 'phishing', { category: ['Security'] }],
  ];
  for (const [i, [name, description, query, filters]] of rows.entries()) {
    await upsert(client, 'saved_searches', { id: uid(`search:${i}`), tenant_id: TENANT_ID, name, description, entity_type: 'ticket', query, filters: J(filters), sort: J({ field: 'created_at', direction: 'desc' }), is_public: true, tags: ['demo'], created_by: users.priya, created_at: new Date(now - 20 * DAY), updated_at: new Date(now - 20 * DAY) });
  }
  return `${rows.length} saved searches`;
}

export async function seedUsage(client, { now }) {
  const month = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1));
  const nextMonth = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1));
  const counts = (await client.query(
    `SELECT (SELECT COUNT(*) FROM tenant_memberships WHERE tenant_id = $1 AND is_active)::int AS users,
            (SELECT COUNT(*) FROM tickets WHERE tenant_id = $1 AND created_at >= $2)::int AS tickets`, [TENANT_ID, month])).rows[0];
  const metrics = [['users', counts.users, 'count'], ['active_users', Math.max(1, counts.users - 2), 'count'], ['tickets', counts.tickets, 'count'], ['storage_gb', 3, 'GB'], ['api_calls', 18420, 'count']];
  for (const [type, value, unit] of metrics) {
    await upsert(client, 'tenant_usage', { id: uid(`usage:demo:${type}`), tenant_id: TENANT_ID, metric_type: type, metric_value: value, metric_unit: unit, recorded_at: new Date(now), period_start: month, period_end: nextMonth, source: 'seed', details: J({}) }, { conflict: ['tenant_id', 'metric_type', 'period_start'] });
  }
  await client.query(`UPDATE tenants SET plan = 'enterprise', subscription_plan = 'enterprise' WHERE id = $1 AND (plan IS NULL OR subscription_plan IS NULL)`, [TENANT_ID]);
  return `${metrics.length} usage metrics`;
}

// ------------------------------------------------------------------------------------------------------------ Globex
export async function seedGlobex(client, { password, rounds, now }) {
  await client.query(`INSERT INTO tenants (id, name, domain, is_active, plan, subscription_plan, created_at, settings) VALUES ($1,'Globex','globex.flowticket.local',true,'professional','professional',$2,'{}')
                      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_active = true, plan = 'professional', subscription_plan = 'professional'`, [GLOBEX_TENANT_ID, new Date(now - 45 * DAY)]);
  await client.query(`INSERT INTO tenant_settings (tenant_id, support_email) VALUES ($1, 'support@globex.flowticket.local') ON CONFLICT (tenant_id) DO NOTHING`, [GLOBEX_TENANT_ID]);
  const sub = (await client.query("SELECT 1 FROM tenant_subscriptions WHERE tenant_id = $1 AND status = 'active'", [GLOBEX_TENANT_ID])).rows[0];
  if (!sub) {
    await client.query(`INSERT INTO tenant_subscriptions (tenant_id, plan_id, plan_name, price_per_month, status, current_period_start, current_period_end) SELECT $1, id, name, price_monthly, 'active', NOW() - interval '12 days', NOW() + interval '18 days' FROM subscription_plans WHERE id = 'professional'`, [GLOBEX_TENANT_ID]);
  }
  const hash = await bcrypt.hash(password, rounds);
  const people = [
    ['gadmin', 'hank.scorpio@globex.flowticket.local', 'Hank Scorpio', 'tenant_admin'],
    ['gagent', 'frank.grimes@globex.flowticket.local', 'Frank Grimes', 'agent'],
    ['gcust1', 'homer.simpson@globex.flowticket.local', 'Homer Simpson', 'viewer'],
    ['gcust2', 'lenny.leonard@globex.flowticket.local', 'Lenny Leonard', 'viewer'],
  ];
  const g = {};
  for (const [key, email, name, role] of people) {
    const found = (await client.query('SELECT id FROM users WHERE LOWER(email) = $1', [email])).rows[0];
    g[key] = found?.id ?? uid(`user:${key}`);
    if (!found) await client.query(`INSERT INTO users (id, email, name, password_hash, is_active, email_verified, created_at) VALUES ($1,$2,$3,$4,true,true,$5)`, [g[key], email, name, hash, new Date(now - 44 * DAY)]);
    else await client.query('UPDATE users SET name = $2, password_hash = $3 WHERE id = $1', [g[key], name, hash]);
    await client.query(`INSERT INTO tenant_memberships (user_id, tenant_id, role, is_active) VALUES ($1,$2,$3,true) ON CONFLICT (user_id, tenant_id) DO UPDATE SET role = EXCLUDED.role, is_active = true`, [g[key], GLOBEX_TENANT_ID, role]);
  }
  await client.query("DELETE FROM tickets WHERE tenant_id = $1 AND id ~ '^TICK-2[0-9]{3}$'", [GLOBEX_TENANT_ID]); // children were purged earlier
  const T = [
    ['TICK-2001', 'Badge reader at the reactor entrance keeps rejecting valid badges', 'Facilities', 'high', 'in_progress', 'gcust1', 'gagent', 6 * 24],
    ['TICK-2002', 'Request: second monitor for the control room workstation', 'Hardware', 'low', 'open', 'gcust2', null, 2 * 24],
    ['TICK-2003', 'VPN login fails for contractors after password policy change', 'Network', 'high', 'waiting', 'gcust2', 'gagent', 4 * 24],
    ['TICK-2004', 'Printer jam on level 3 - label printer not responding', 'Hardware', 'medium', 'resolved', 'gcust1', 'gagent', 12 * 24],
    ['TICK-2005', 'Need access to the supplier portal', 'Access & Accounts', 'medium', 'closed', 'gcust2', 'gagent', 25 * 24],
    ['TICK-2006', 'Outlook calendar shows wrong time zone for the Cypress Creek team', 'Email & Collaboration', 'low', 'open', 'gcust1', null, 20],
    ['TICK-2007', 'Laptop fan noise and overheating', 'Hardware', 'medium', 'in_progress', 'gcust2', 'gagent', 3 * 24],
    ['TICK-2008', 'Phishing email pretending to be the CEO', 'Security', 'critical', 'resolved', 'gcust1', 'gagent', 9 * 24],
  ];
  for (const [id, title, category, priority, status, who, assignee, ageH] of T) {
    const created = new Date(now - ageH * HOUR);
    const done = status === 'resolved' || status === 'closed';
    const resolved = done ? new Date(created.getTime() + 20 * HOUR) : null;
    await insert(client, 'tickets', {
      id, title, description: `${title}. Reported via the Globex service desk portal.`, status, priority, category, assigned_to: assignee ? g[assignee] : null, created_by: g[who], tenant_id: GLOBEX_TENANT_ID,
      tags: [], created_at: created, updated_at: resolved ?? new Date(created.getTime() + 3 * HOUR), resolved_at: resolved, resolution: done ? 'Resolved by the Globex service desk.' : null, source: 'web',
    });
    await client.query('INSERT INTO ticket_status_history (ticket_id, tenant_id, from_status, to_status, changed_at) VALUES ($1,$2,NULL,$3,$4)', [id, GLOBEX_TENANT_ID, 'open', created]);
    if (status !== 'open') await client.query('INSERT INTO ticket_status_history (ticket_id, tenant_id, from_status, to_status, changed_at) VALUES ($1,$2,$3,$4,$5)', [id, GLOBEX_TENANT_ID, 'open', status === 'closed' ? 'resolved' : status, resolved ?? new Date(created.getTime() + 3 * HOUR)]);
    await client.query('INSERT INTO ticket_activities (id, ticket_id, user_id, action, details, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [uid(`act:${id}`), id, g[who], 'ticket_created', JSON.stringify({ priority, category }), created]);
    if (assignee) await client.query('INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal, created_at, updated_at) VALUES ($1,$2,$3,$4,false,$5,$5)', [id, g[assignee], GLOBEX_TENANT_ID, 'Hi, thanks for reporting this. I am looking into it.', new Date(created.getTime() + 2 * HOUR)]);
  }
  await ensureTicketCategories(client, GLOBEX_TENANT_ID, T.map((t) => t[2])); // Globex's category list agrees with its demo tickets
  const month = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1));
  const nextMonth = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1));
  for (const [type, value, unit] of [['users', 4, 'count'], ['active_users', 4, 'count'], ['tickets', T.length, 'count'], ['storage_gb', 1, 'GB']]) {
    await upsert(client, 'tenant_usage', { id: uid(`usage:globex:${type}`), tenant_id: GLOBEX_TENANT_ID, metric_type: type, metric_value: value, metric_unit: unit, recorded_at: new Date(now), period_start: month, period_end: nextMonth, source: 'seed', details: J({}) }, { conflict: ['tenant_id', 'metric_type', 'period_start'] });
  }
  return `tenant Globex with ${people.length} users and ${T.length} tickets (login e.g. hank.scorpio@globex.flowticket.local)`;
}
