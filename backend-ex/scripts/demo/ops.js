/** Boards, canned responses, notifications, audit/security trails and agent assignments. */
import { TENANT_ID, uid, upsert, J, DAY, HOUR, MIN } from './lib.js';

// -------------------------------------------------------------------------------------------------------------- boards
export async function seedBoards(client, { users, now, tickets }) {
  const COLS = [
    { name: 'To Do', mapped_status: 'open', color: '#6B7280', wip: null },
    { name: 'In Progress', mapped_status: 'in_progress', color: '#3B82F6', wip: 12 },
    { name: 'Waiting', mapped_status: 'waiting', color: '#F59E0B', wip: 8 },
    { name: 'Done', mapped_status: 'resolved', color: '#10B981', wip: null },
  ];
  const makeBoard = async (key, name, description, settings, cols = COLS) => {
    const id = uid(`board:${key}`);
    await upsert(client, 'boards', { id, name, description, settings: J(settings), tenant_id: TENANT_ID, created_by: users.priya, updated_by: users.priya, created_at: new Date(now - 80 * DAY), updated_at: new Date(now - DAY) });
    const colIds = [];
    for (const [i, c] of cols.entries()) {
      const cid = uid(`board:${key}:col:${i}`);
      colIds.push(cid);
      await upsert(client, 'board_columns', { id: cid, board_id: id, name: c.name, position: i, wip_limit: c.wip, color: c.color, mapped_status: c.mapped_status });
    }
    return { id, colIds };
  };

  // 1) system "Tickets Board": every ticket, columns map to statuses (synced live by board-service)
  await makeBoard('tickets', 'Tickets Board', 'Automatically synchronized with tickets', {});

  // 2) filter board: security + access tickets
  await makeBoard('security', 'Security & Identity Queue', 'All security and access tickets, filtered live.', { filter_criteria: { categories: ['Security', 'Access & Accounts'] } });

  // 3) manual project board with standalone cards + a few assigned tickets
  const proj = await makeBoard('projects', 'IT Projects 2026', 'Planned infrastructure and service-desk improvements.', {}, [
    { name: 'Backlog', mapped_status: 'open', color: '#6B7280', wip: null },
    { name: 'In Progress', mapped_status: 'in_progress', color: '#3B82F6', wip: 4 },
    { name: 'Review', mapped_status: 'waiting', color: '#F59E0B', wip: 3 },
    { name: 'Done', mapped_status: 'resolved', color: '#10B981', wip: null },
  ]);
  const cards = [
    [0, 'Migrate file shares to SharePoint Online', 'Move department shares, redirect DFS links, train key users.', 'medium', 'daniel', 40],
    [0, 'Replace 40 end-of-life laptops (Q1 refresh)', 'Order, image with Autopilot, schedule hand-over by site.', 'medium', 'tom', 45],
    [0, 'Roll out passkeys for tenant admins', 'FIDO2 keys for all admin accounts.', 'high', 'mei', 30],
    [1, 'Windows 11 24H2 upgrade wave 1', 'Pilot group of 60 devices, document rollback.', 'high', 'tom', 12],
    [1, 'Replace VPN gateways with HA pair + health checks', 'Follow-up of major incident TICK-1171: TLS-aware health checks.', 'critical', 'daniel', 6],
    [1, 'Knowledge base clean-up and gap analysis', 'Review top-50 searched terms without a matching article.', 'low', 'sofia', 20],
    [2, 'Quarterly access review (Finance and HR systems)', 'Awaiting data-owner sign-off.', 'high', 'mei', 9],
    [2, 'Wi-Fi capacity upgrade - Berlin floor 3', 'Second AP installed; verify roaming settings.', 'medium', 'daniel', 4],
    [3, 'Rotate service account secrets', 'Completed for 24 service accounts.', 'high', 'mei', -10],
    [3, 'Move backups to immutable storage', 'Object-lock enabled on the backup target.', 'high', 'daniel', -21],
    [3, 'Enable MFA for all customers of the portal', 'Rolled out to 100% of accounts.', 'high', 'mei', -35],
  ];
  const posInCol = {};
  for (const [i, [col, title, description, priority, who, dueDays]] of cards.entries()) {
    posInCol[col] = (posInCol[col] ?? -1) + 1;
    await upsert(client, 'board_cards', {
      id: uid(`board:projects:card:${i}`), board_id: proj.id, column_id: proj.colIds[col], title, description, assignee_id: users[who], priority,
      due_date: new Date(now + dueDays * DAY).toISOString().slice(0, 10), position: posInCol[col], created_at: new Date(now - (60 - i * 3) * DAY), updated_at: new Date(now - (i % 7) * DAY),
    });
  }
  const assign = ['TICK-1171', 'TICK-1175', 'TICK-1180'];
  for (const t of assign) {
    await client.query('INSERT INTO ticket_board_assignments (ticket_id, board_id, assigned_by, assigned_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [t, proj.id, users.priya, new Date(now - 2 * DAY)]);
  }
  return '3 boards (Tickets Board synced, 1 filter board, 1 manual board with 11 cards)';
}

// ------------------------------------------------------------------------------------------------------------ canned
export async function seedCanned(client, { users, now }) {
  const shared = [
    ['Acknowledge ticket', 'Hi {{requester.name}},\n\nThanks for contacting {{tenant.name}} IT. We received your request ({{ticket.id}}: {{ticket.title}}) and {{agent.name}} is looking into it now.\n\nBest regards,\n{{agent.name}}'],
    ['Ask for more information', 'Hi {{requester.name}},\n\nTo continue with {{ticket.id}} we need a bit more detail:\n\n1. When did the problem start?\n2. Has anything changed recently (updates, new hardware, location)?\n3. Any error message or screenshot?\n\nThanks,\n{{agent.name}}'],
    ['Password reset instructions', 'Hi {{requester.name}},\n\nYou can reset your password yourself at https://passwordreset.demo.flowticket.local. If that does not work, reply here and we will verify your identity and reset it for you.\n\n{{agent.name}}'],
    ['VPN troubleshooting steps', 'Hi {{requester.name}},\n\nPlease try the following for the VPN problem:\n1. Restart the VPN client and your computer.\n2. Switch to another network (phone hotspot) and test again.\n3. Export diagnostics (Help > Export diagnostics) and attach the file to this ticket.\n\n{{agent.name}}'],
    ['Resolved - please confirm', 'Hi {{requester.name}},\n\nWe believe {{ticket.id}} is resolved. Please let us know within 3 days if the problem persists, otherwise the ticket will close automatically.\n\n{{agent.name}}'],
    ['Major incident update', 'Update on the ongoing incident ({{ticket.id}}):\n\nStatus: investigating\nImpact: see the ticket description\nNext update: in 30 minutes\n\n{{agent.name}}, {{tenant.name}} IT'],
    ['Phishing report - thank you', 'Hi {{requester.name}},\n\nThank you for reporting this message. We confirmed it is a phishing attempt, blocked the sender and removed it from all mailboxes. No action is needed from you if you did not click the link.\n\nSecurity team'],
    ['Access request received', 'Hi {{requester.name}},\n\nYour access request has been forwarded to the data owner for approval. Typical turnaround is 4 business hours.\n\n{{agent.name}}'],
  ];
  const personal = [
    ['demoagent', 'Printer quick fix', 'Hi {{requester.name}}, please remove and re-add the printer from \\\\printsrv01. If it is still offline I will restart the print service for you. {{agent.name}}'],
    ['tom', 'Mac onboarding checklist', 'Hi {{requester.name}}, for your new MacBook: sign in with your work email, install Company Portal, then enrol in Authenticator. I am happy to jump on a call. {{agent.name}}'],
    ['mei', 'MFA reset - verification call', 'Hi {{requester.name}}, to reset your MFA we need a short video call with you and your manager. Which time works today? {{agent.name}}'],
  ];
  let n = 0;
  for (const [i, [title, body]] of shared.entries()) {
    await upsert(client, 'canned_responses', { id: uid(`canned:shared:${i}`), tenant_id: TENANT_ID, title, body, scope: 'shared', owner_id: null, created_by: users.priya, created_at: new Date(now - (70 - i) * DAY), updated_at: new Date(now - (20 - i) * DAY) });
    n++;
  }
  for (const [i, [who, title, body]] of personal.entries()) {
    await upsert(client, 'canned_responses', { id: uid(`canned:personal:${i}`), tenant_id: TENANT_ID, title, body, scope: 'personal', owner_id: users[who], created_by: users[who], created_at: new Date(now - 30 * DAY), updated_at: new Date(now - 10 * DAY) });
    n++;
  }
  return `${n} canned responses (${shared.length} shared, ${personal.length} personal)`;
}

// ------------------------------------------------------------------------------------------------------ notifications
export async function seedNotifications(client, { users, now, tickets }) {
  const recent = Object.entries(tickets.byId).map(([id, t]) => ({ id, ...t })).sort((a, b) => b.created - a.created);
  const mk = async (key, userId, t, title, message, type, ageMin, { read = false, priority = 2, icon = 'ticket' } = {}) => {
    const at = new Date(now - ageMin * MIN);
    await upsert(client, 'in_app_notifications', {
      id: uid(`notif:${key}`), tenant_id: TENANT_ID, user_id: userId, title, message, notification_type: type, type, priority, action_url: t ? `/tickets/${t.id}` : null, action_text: t ? 'Open ticket' : null,
      is_read: read, is_dismissed: false, read_at: read ? new Date(at.getTime() + 20 * MIN) : null, source_entity_type: t ? 'ticket' : null, source_entity_id: t ? t.id : null, icon, metadata: J({ seeded: true }),
      created_at: at, updated_at: at,
    });
  };
  await client.query("DELETE FROM in_app_notifications WHERE tenant_id = $1 AND metadata->>'seeded' = 'true'", [TENANT_ID]);
  let n = 0;
  const open = recent.filter((t) => ['open', 'in_progress', 'waiting'].includes(t.status));
  const crit = recent.filter((t) => t.prio === 'critical').slice(0, 4);
  const breached = recent.filter((t) => t.r?.firstResponseBreached || t.r?.resolutionBreached).slice(0, 6);
  for (const [i, t] of crit.entries()) { await mk(`admin:crit:${t.id}`, users.admin, t, `Critical ticket: ${t.id}`, t.title, 'ticket_created', 25 + i * 190, { read: i > 1, priority: 1, icon: 'alert' }); n++; }
  for (const [i, t] of breached.entries()) { await mk(`admin:sla:${t.id}`, users.admin, t, `SLA breach: ${t.id}`, `The SLA target was missed for "${t.title}".`, 'sla_breach', 90 + i * 400, { read: i > 2, priority: 1, icon: 'clock' }); n++; }
  const agentKeys = ['demoagent', 'tom', 'sofia', 'daniel', 'mei'];
  for (const k of agentKeys) {
    const mine = open.filter((t) => t.assigneeKey === k).slice(0, 5);
    for (const [i, t] of mine.entries()) {
      await mk(`${k}:assigned:${t.id}`, users[k], t, `${t.id} was assigned to you`, t.title, 'ticket_assigned', 40 + i * 260, { read: i > 2 }); n++;
      if (i < 2) { await mk(`${k}:comment:${t.id}`, users[k], t, `New reply on ${t.id}`, 'The requester replied to your question.', 'comment_added', 15 + i * 90, { read: false, icon: 'message' }); n++; }
    }
  }
  const demoAgentOpen = open.filter((t) => t.assigneeKey === 'demoagent').slice(0, 2);
  await mk('admin:wf', users.admin, null, 'Workflow failed: VIP requester alert', 'Notification recipient not found in this tenant (1 execution failed in the last 7 days).', 'workflow', 60 * 30, { priority: 2, icon: 'workflow' }); n++;
  await mk('admin:kb', users.admin, null, 'Knowledge base: 2 articles awaiting review', 'Draft "Windows 11 24H2 upgrade" and runbook "Data center power failure" are waiting.', 'info', 60 * 22, { read: true, icon: 'book' }); n++;
  await mk('priya:report', users.priya, null, 'Weekly SLA summary is ready', 'First response SLA: 88%, resolution SLA: 91% over the last 7 days.', 'report', 60 * 20, { icon: 'chart' }); n++;
  await mk('priya:esc', users.priya, crit[0] || null, 'Escalation: SLA threshold reached', 'A critical ticket reached its escalation threshold.', 'sla_breach', 200, { priority: 1, icon: 'clock' }); n++;
  return `${n} in-app notifications for admin, manager and agents`;
}

// -------------------------------------------------------------------------------------------------------------- audit
export async function seedAudit(client, { users, now, tickets }) {
  const ua = ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) Safari/605.1.15', 'Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0'];
  const ips = ['10.20.4.17', '10.20.4.53', '10.20.8.9', '192.168.1.44', '84.173.22.101', '212.58.244.20'];
  const staff = ['admin', 'priya', 'marcus', 'demoagent', 'tom', 'sofia', 'daniel', 'mei'];
  const email = (k) => ({ admin: 'admin@demo.flowticket.local', priya: 'priya.raman@demo.flowticket.local', marcus: 'marcus.webb@demo.flowticket.local', demoagent: 'agent@demo.flowticket.local', tom: 'tom.nguyen@demo.flowticket.local', sofia: 'sofia.alvarez@demo.flowticket.local', daniel: 'daniel.okafor@demo.flowticket.local', mei: 'mei.lin@demo.flowticket.local' }[k]);
  const ids = Object.entries(tickets.byId).slice(0, 80);
  let n = 0;
  const events = [];
  // logins
  for (let i = 0; i < 60; i++) {
    const k = staff[i % staff.length];
    events.push({ k, action: 'user.login', cat: 'authentication', entity: 'user', eid: users[k], summary: `${email(k)} signed in`, risk: 'low', age: (i * 37) % (60 * 24 * 14) });
  }
  for (let i = 0; i < 6; i++) events.push({ k: 'mei', action: 'user.login_failed', cat: 'authentication', entity: 'user', eid: users.daniel, summary: 'Failed sign-in (wrong password) for daniel.okafor@demo.flowticket.local', risk: 'medium', age: 60 * 5 + i * 3 });
  // ticket changes
  for (const [i, [tid, t]] of ids.entries()) {
    const k = ['demoagent', 'tom', 'sofia', 'daniel', 'mei'][i % 5];
    const at = Math.max(0, (now - t.created) / MIN - 30);
    events.push({ k, action: i % 3 ? 'ticket.updated' : 'ticket.assigned', cat: 'ticket', entity: 'ticket', eid: null, summary: `${tid} ${i % 3 ? 'status changed' : 'assigned'}: ${t.title}`.slice(0, 200), risk: 'low', age: at, meta: { ticketId: tid } });
  }
  // admin actions
  const admin = [
    ['user.role_changed', 'user_management', 'Role of Tom Nguyen set to agent', 'medium', 60 * 24 * 40], ['user.created', 'user_management', 'User sofia.alvarez@demo.flowticket.local created', 'low', 60 * 24 * 38],
    ['user.created', 'user_management', 'User mei.lin@demo.flowticket.local created', 'low', 60 * 24 * 37], ['sla.policy_updated', 'configuration', 'SLA policy "P2 - High priority" updated (first response 60 min)', 'low', 60 * 24 * 21],
    ['workflow.activated', 'configuration', 'Workflow "Route critical tickets to the on-call engineer" activated', 'low', 60 * 24 * 30], ['workflow.activated', 'configuration', 'Workflow "Close resolved tickets after 3 days" activated', 'low', 60 * 24 * 18],
    ['settings.updated', 'configuration', 'Tenant settings updated: support email', 'low', 60 * 24 * 12], ['security.mfa_enforced', 'security', 'MFA enforcement enabled for all agents', 'medium', 60 * 24 * 55],
    ['api_key.created', 'security', 'API key "monitoring-integration" created', 'medium', 60 * 24 * 9], ['kb.article_published', 'knowledge_base', 'Article "How to connect to the company VPN" published', 'low', 60 * 24 * 28],
    ['cmdb.asset_updated', 'cmdb', 'Asset fw-fra-02 firmware updated to 11.1.2', 'low', 60 * 24 * 21], ['report.exported', 'reporting', 'Report "Monthly service desk review" exported (CSV)', 'low', 60 * 24 * 3],
    ['data.export', 'compliance', 'Audit log export requested', 'high', 60 * 24 * 2],
  ];
  for (const [action, cat, summary, risk, age] of admin) events.push({ k: ['admin', 'priya', 'marcus'][n++ % 3], action, cat, entity: action.split('.')[0], eid: null, summary, risk, age });
  n = 0;
  for (const [i, e] of events.entries()) {
    const when = new Date(now - e.age * MIN);
    await upsert(client, 'tenant_audit_logs', {
      id: uid(`audit:tenant:${i}`), tenant_id: TENANT_ID, user_id: users[e.k], user_email: email(e.k), action: e.action, action_category: e.cat, entity_type: e.entity, entity_id: e.eid,
      changes_summary: e.summary, ip_address: ips[i % ips.length], user_agent: ua[i % ua.length], request_id: uid(`req:${i}`).slice(0, 18), risk_level: e.risk, compliance_flags: e.risk === 'high' ? ['gdpr', 'sox'] : [],
      metadata: J(e.meta || {}), created_at: when, details: J({ summary: e.summary, ...(e.meta || {}) }),
    });
    n++;
  }
  // legacy audit_logs: the CMDB audit page and the security-hardening scans read this one
  const assetRows = (await client.query('SELECT id, name FROM cmdb_assets WHERE tenant_id = $1 ORDER BY name LIMIT 15', [TENANT_ID])).rows;
  let m = 0;
  for (const [i, a] of assetRows.entries()) {
    await upsert(client, 'audit_logs', {
      id: uid(`audit:cmdb:${a.id}`), tenant_id: TENANT_ID, user_id: users[['daniel', 'daniel', 'marcus', 'mei'][i % 4]], action: i % 4 === 0 ? 'create' : 'update', resource_type: 'asset', resource_id: a.name,
      old_values: i % 4 === 0 ? null : J({ status: 'maintenance' }), new_values: J({ status: 'active' }), ip_address: ips[i % 3], user_agent: ua[0], created_at: new Date(now - (i + 2) * DAY), details: J({ name: a.name }),
    });
    m++;
  }
  for (let i = 0; i < 5; i++) {
    await upsert(client, 'audit_logs', {
      id: uid(`audit:loginfail:${i}`), tenant_id: TENANT_ID, user_id: null, action: 'LOGIN_FAILED', resource_type: 'auth', resource_id: ips[3 + (i % 3)], old_values: null, new_values: null,
      ip_address: ips[3 + (i % 3)], user_agent: ua[2], created_at: new Date(now - (i * 3 + 1) * HOUR), details: J({ email: 'admin@demo.flowticket.local', reason: 'invalid_password' }),
    });
    m++;
  }
  return `${n} tenant audit-log entries, ${m} legacy audit_logs rows`;
}

// ---------------------------------------------------------------------------------------------------------- security
export async function seedSecurity(client, { users, now }) {
  const ips = ['84.173.22.101', '212.58.244.20', '185.220.101.34', '45.155.205.233', '10.20.4.17', '10.20.4.53', '91.198.174.192'];
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0';
  const spec = [
    // [event_type, risk, userKey|null, minutesAgo, details]
    ['failed_login', 'medium', 'daniel', 35, { reason: 'invalid_password', attempts: 3 }],
    ['failed_login', 'medium', 'daniel', 33, { reason: 'invalid_password', attempts: 4 }],
    ['failed_login', 'high', null, 95, { reason: 'unknown_user', email: 'admin@demo.flowticket.local', attempts: 12, note: 'password spray pattern' }],
    ['failed_login', 'high', null, 97, { reason: 'unknown_user', email: 'administrator@demo.flowticket.local', attempts: 9 }],
    ['failed_login', 'medium', 'olivia', 380, { reason: 'invalid_password', attempts: 2 }],
    ['mfa_triggered', 'low', 'priya', 61, { method: 'push' }],
    ['mfa_verified', 'low', 'priya', 60, { method: 'push' }],
    ['mfa_triggered', 'low', 'mei', 140, { method: 'totp' }],
    ['mfa_verified', 'low', 'mei', 139, { method: 'totp' }],
    ['mfa_triggered', 'medium', 'marcus', 410, { method: 'push', reason: 'new_device' }],
    ['mfa_failed', 'medium', 'marcus', 409, { method: 'push', reason: 'denied' }],
    ['mfa_verified', 'low', 'marcus', 405, { method: 'totp' }],
    ['device_registration', 'low', 'tom', 600, { device: 'MacBook Pro 14"', trust_level: 'trusted' }],
    ['device_registration', 'medium', 'rahul', 700, { device: 'Unknown Android', trust_level: 'unverified' }],
    ['behavioral_anomaly', 'medium', 'sofia', 780, { anomaly: 'unusual_login_hour', hour: 3 }],
    ['high_risk_session_blocked', 'high', 'lucas', 150, { reason: 'impossible_travel', from: 'Toronto', to: 'Lagos', minutes_between: 14 }],
    ['high_risk_session_blocked', 'critical', null, 52, { reason: 'tor_exit_node', ip_reputation: 'malicious' }],
    ['password_changed', 'low', 'grace', 1500, {}], ['password_changed', 'low', 'nora', 2900, {}],
    ['login_success', 'low', 'admin', 12, {}], ['login_success', 'low', 'demoagent', 22, {}], ['login_success', 'low', 'daniel', 31, {}], ['login_success', 'low', 'tom', 44, {}],
    ['account_locked', 'high', 'daniel', 30, { reason: 'too_many_failed_attempts' }],
    ['privilege_escalation_attempt', 'critical', 'ethan', 4000, { target_role: 'tenant_admin', result: 'denied' }],
  ];
  // plus a daily trickle over 30 days so trend charts have data
  for (let d = 1; d < 30; d++) {
    spec.push(['login_success', 'low', ['demoagent', 'tom', 'sofia', 'daniel', 'mei', 'priya'][d % 6], d * 1440 + 130, {}]);
    if (d % 3 === 0) spec.push(['failed_login', d % 9 === 0 ? 'high' : 'medium', null, d * 1440 + 400, { reason: 'invalid_password', attempts: 2 + (d % 5) }]);
    if (d % 5 === 0) spec.push(['mfa_triggered', 'low', ['priya', 'mei', 'marcus'][d % 3], d * 1440 + 800, { method: 'push' }]);
  }
  for (const [i, [type, risk, who, age, details]] of spec.entries()) {
    await upsert(client, 'security_events', {
      id: uid(`secev:${i}`), event_type: type, user_id: who ? users[who] : null, tenant_id: TENANT_ID, session_id: uid(`sess:${i}`), ip_address: ips[i % ips.length], user_agent: ua,
      device_hash: uid(`dev:${i % 9}`).slice(0, 16), geo_location: J({ country: ['DE', 'GB', 'US', 'NL', 'RU'][i % 5] }), details: J(details), risk_level: risk, created_at: new Date(now - age * MIN),
    });
  }
  const inc = [
    ['phishing', 'high', 'Credential-harvesting campaign against Finance (invoice lure). Domain blocked, 14 mailboxes purged.', 'resolved', 9, 'Domain and URLs blocked at the gateway, messages purged, two clickers reset.'],
    ['brute_force', 'medium', 'Password-spray attempts against admin accounts from a Tor exit node. Conditional access blocked all attempts.', 'resolved', 1, 'No successful sign-in. IP ranges added to the blocklist.'],
    ['malware', 'low', 'Endpoint protection quarantined a trojan downloader on a contractor laptop.', 'investigating', 0.4, null],
  ];
  for (const [i, [type, sev, description, status, ageDays, notes]] of inc.entries()) {
    await upsert(client, 'security_incidents', {
      id: uid(`secinc:${i}`), tenant_id: TENANT_ID, incident_type: type, severity: sev, description, affected_systems: J(['Microsoft 365', 'Entra ID']), reported_by: users.mei, source_ip: ips[i],
      status, resolved_at: status === 'resolved' ? new Date(now - (ageDays - 0.3) * DAY) : null, resolution_notes: notes, created_at: new Date(now - ageDays * DAY), updated_at: new Date(now - ageDays * DAY + 3 * HOUR),
    });
  }
  return `${spec.length} security events, ${inc.length} incidents`;
}

// ---------------------------------------------------------------------------------------------- agent assignments
export async function seedAssignments(client, { users, now }) {
  const rows = [
    ['demoagent', 'location', 'berlin-hq', 'Berlin HQ', true], ['demoagent', 'department', 'finance', 'Finance', false],
    ['tom', 'location', 'london-office', 'London office', true], ['tom', 'location', 'toronto-office', 'Toronto office', false], ['tom', 'device', 'macos', 'macOS devices', false],
    ['sofia', 'department', 'sales', 'Sales', true], ['sofia', 'department', 'finance', 'Finance', false], ['sofia', 'department', 'hr', 'Human Resources', false],
    ['daniel', 'zone', 'dc-frankfurt', 'Frankfurt data center', true], ['daniel', 'region', 'emea', 'EMEA', false], ['daniel', 'zone', 'network-core', 'Core network', false],
    ['mei', 'department', 'it-security', 'IT Security', true], ['mei', 'region', 'global', 'Global (security)', false],
  ];
  let n = 0;
  for (const [i, [who, type, target, name, primary]] of rows.entries()) {
    await upsert(client, 'agent_assignments', {
      id: uid(`assign:${i}`), tenant_id: TENANT_ID, agent_id: users[who], assignment_type: type, target_id: target, target_name: name, target_metadata: J({}), priority: primary ? 1 : 2, is_primary: primary,
      is_active: true, valid_from: new Date(now - 60 * DAY), source: 'manual', notes: primary ? 'Primary coverage' : null, tags: ['demo'], created_by: users.priya, updated_by: users.priya, created_at: new Date(now - 60 * DAY), updated_at: new Date(now - 60 * DAY),
    });
    await upsert(client, 'assignment_audit_logs', {
      id: uid(`assignaudit:${i}`), tenant_id: TENANT_ID, action: 'assignment_created', action_description: `${name} assigned`, actor_id: users.priya, actor_email: 'priya.raman@demo.flowticket.local', actor_name: 'Priya Raman', actor_role: 'tenant_admin',
      target_type: 'assignment', target_id: uid(`assign:${i}`), new_state: J({ agent_id: users[who], assignment_type: type, target_id: target }), changes: J({}), source: 'ui', metadata: J({}), created_at: new Date(now - 60 * DAY),
    });
    n++;
  }
  return `${n} agent assignments`;
}

// -------------------------------------------------------------------------------------- notification rules + history
export async function seedNotificationHistory(client, { users, now, tickets }) {
  const rules = [
    ['New ticket assigned', 'ticket_assigned', ['in_app', 'email'], 'assignee'],
    ['SLA breach alert', 'sla_breach', ['in_app', 'email'], 'assignee and manager'],
    ['Customer reply received', 'comment_added', ['in_app'], 'assignee'],
    ['Critical ticket created', 'ticket_created', ['in_app', 'email', 'webhook'], 'service managers'],
    ['Ticket resolved - CSAT request', 'ticket_resolved', ['email'], 'requester'],
  ];
  const ruleIds = [];
  for (const [i, [name, event, channels, who]] of rules.entries()) {
    const id = uid(`notif:rule:${i}`);
    ruleIds.push(id);
    await upsert(client, 'notification_rules', {
      id, tenant_id: TENANT_ID, rule_name: name, trigger_event: event, conditions: J(event === 'ticket_created' ? { priority: ['critical'] } : {}), notification_channels: J(channels),
      recipients: J({ type: who }), is_active: true, created_by: users.priya, updated_by: users.priya, created_at: new Date(now - 70 * DAY), updated_at: new Date(now - 10 * DAY),
    }, { conflict: 'id' });
  }
  // delivered / failed history (never 'pending': the notification worker would try to send those)
  const staff = ['demoagent', 'tom', 'sofia', 'daniel', 'mei', 'priya', 'marcus'];
  const mailOf = (k) => `${k === 'demoagent' ? 'agent' : (k === 'priya' ? 'priya.raman' : k === 'marcus' ? 'marcus.webb' : { tom: 'tom.nguyen', sofia: 'sofia.alvarez', daniel: 'daniel.okafor', mei: 'mei.lin' }[k])}@demo.flowticket.local`;
  const ticketIds = Object.keys(tickets.byId);
  let n = 0;
  for (let i = 0; i < 160; i++) {
    const rIdx = i % rules.length;
    const [name, event, channels] = rules[rIdx];
    const channel = channels[i % channels.length];
    const k = staff[(i * 3) % staff.length];
    const tid = ticketIds[(i * 7) % ticketIds.length];
    const created = new Date(now - (Math.floor(i * 30 * 1440 / 160) + 5) * MIN);
    const failed = i % 17 === 0;
    await upsert(client, 'notification_queue', {
      id: uid(`notif:queue:${i}`), tenant_id: TENANT_ID, user_id: users[k], rule_id: ruleIds[rIdx], notification_type: event, channel, recipient: channel === 'webhook' ? 'https://hooks.demo.flowticket.local/ops' : mailOf(k),
      subject: `${name}: ${tid}`, message: `${name} for ${tid}`, status: failed ? 'failed' : 'delivered', priority: event === 'sla_breach' || event === 'ticket_created' ? 1 : 3, scheduled_at: created,
      sent_at: failed ? null : new Date(created.getTime() + 2000), delivered_at: failed ? null : new Date(created.getTime() + 3500 + (i % 7) * 400), failed_at: failed ? new Date(created.getTime() + 5000) : null,
      error_message: failed ? 'SMTP 451 temporary failure - recipient server busy' : null, retry_count: failed ? 3 : 0, max_retries: 3, source_entity_type: 'ticket', source_entity_id: tid, created_at: created, updated_at: created,
    });
    n++;
  }
  return `${rules.length} notification rules, ${n} notification history rows`;
}
