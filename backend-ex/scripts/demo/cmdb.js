/**
 * CMDB: asset types, ~40 configuration items in BOTH stores the UI reads (cmdb_assets "v2" and configuration_items
 * "legacy"), relationships, business services, change history and ticket links.
 */
import { TENANT_ID, uid, upsert, insert, J, DAY } from './lib.js';

const TYPES = [
  { name: 'Physical Server', category: 'Hardware', icon: 'server', color: '#475569', ci: 'server' },
  { name: 'Virtual Machine', category: 'Hardware', icon: 'cloud', color: '#2563eb', ci: 'virtual_machine' },
  { name: 'Laptop', category: 'Hardware', icon: 'laptop', color: '#0891b2', ci: 'laptop' },
  { name: 'Network Device', category: 'Network', icon: 'network', color: '#7c3aed', ci: 'network' },
  { name: 'Storage System', category: 'Hardware', icon: 'database', color: '#ea580c', ci: 'storage_account' },
  { name: 'Database', category: 'Software', icon: 'database', color: '#16a34a', ci: 'database' },
  { name: 'Business Application', category: 'Software', icon: 'app-window', color: '#db2777', ci: 'application' },
  { name: 'SaaS Application', category: 'Software', icon: 'cloud', color: '#0d9488', ci: 'web_app' },
];

// [key, name, type, env, criticality, location, specs, owner key, extra]
const A = (key, name, type, env, crit, location, specs, owner = 'daniel', extra = {}) => ({ key, name, type, env, crit, location, specs, owner, ...extra });
export const ASSETS = [
  A('esx01', 'dc-fra-esx01', 'Physical Server', 'production', 'critical', 'Frankfurt DC, rack A12', { cpu: '2x Xeon Gold 6338', ram_gb: 512, os: 'VMware ESXi 8.0' }, 'daniel', { cost: 18400 }),
  A('esx02', 'dc-fra-esx02', 'Physical Server', 'production', 'critical', 'Frankfurt DC, rack A13', { cpu: '2x Xeon Gold 6338', ram_gb: 512, os: 'VMware ESXi 8.0' }, 'daniel', { cost: 18400 }),
  A('san01', 'san-fra-01', 'Storage System', 'production', 'critical', 'Frankfurt DC, rack B03', { capacity_tb: 180, vendor: 'NetApp AFF A400', raid: 'RAID-DP' }, 'daniel', { cost: 96000 }),
  A('vpn1', 'vpn-gw-01', 'Virtual Machine', 'production', 'critical', 'Frankfurt DC', { os: 'Ubuntu 22.04', vcpu: 4, ram_gb: 16, software: 'StrongSwan 5.9' }, 'daniel'),
  A('vpn2', 'vpn-gw-02', 'Virtual Machine', 'production', 'high', 'Frankfurt DC', { os: 'Ubuntu 22.04', vcpu: 4, ram_gb: 16, software: 'StrongSwan 5.9' }, 'daniel'),
  A('web1', 'web-portal-01', 'Virtual Machine', 'production', 'critical', 'Frankfurt DC', { os: 'Ubuntu 22.04', vcpu: 8, ram_gb: 32, runtime: 'Node.js 20' }, 'daniel'),
  A('web2', 'web-portal-02', 'Virtual Machine', 'production', 'critical', 'Frankfurt DC', { os: 'Ubuntu 22.04', vcpu: 8, ram_gb: 32, runtime: 'Node.js 20' }, 'daniel'),
  A('addc1', 'ad-dc-01', 'Virtual Machine', 'production', 'critical', 'Frankfurt DC', { os: 'Windows Server 2022', role: 'Domain controller' }, 'mei'),
  A('addc2', 'ad-dc-02', 'Virtual Machine', 'production', 'critical', 'London DC', { os: 'Windows Server 2022', role: 'Domain controller' }, 'mei'),
  A('fs01', 'fs01', 'Virtual Machine', 'production', 'high', 'Frankfurt DC', { os: 'Windows Server 2022', role: 'File server (DFS)', disk_tb: 12 }, 'daniel'),
  A('print', 'printsrv01', 'Virtual Machine', 'production', 'medium', 'Frankfurt DC', { os: 'Windows Server 2022', role: 'Print server' }, 'demoagent'),
  A('build', 'build-agent-pool', 'Virtual Machine', 'production', 'high', 'Frankfurt DC', { os: 'Ubuntu 22.04', agents: 12, runtime: 'Docker 26' }, 'daniel'),
  A('mon', 'monitoring-01', 'Virtual Machine', 'production', 'high', 'Frankfurt DC', { software: 'Prometheus + Grafana' }, 'daniel'),
  A('mailrelay', 'mail-relay-01', 'Virtual Machine', 'production', 'high', 'Frankfurt DC', { software: 'Postfix 3.8' }, 'daniel'),
  A('erpdb', 'erp-db-prod', 'Database', 'production', 'critical', 'Frankfurt DC', { engine: 'PostgreSQL 15', size_gb: 820, replicas: 1 }, 'daniel'),
  A('crmdb', 'reporting-replica-01', 'Database', 'production', 'high', 'Frankfurt DC', { engine: 'PostgreSQL 15', role: 'Read replica for reporting' }, 'daniel'),
  A('hrdb', 'hr-db-prod', 'Database', 'production', 'high', 'Frankfurt DC', { engine: 'SQL Server 2022', size_gb: 140 }, 'sofia'),
  A('dwh', 'analytics-warehouse', 'Database', 'production', 'medium', 'Cloud (eu-central-1)', { engine: 'Snowflake', size_gb: 2400 }, 'daniel', { cloud: 'aws', region: 'eu-central-1' }),
  A('sap', 'SAP S/4HANA', 'Business Application', 'production', 'critical', 'Frankfurt DC', { version: '2023 FPS02', users: 420 }, 'sofia'),
  A('portal', 'Customer Portal', 'Business Application', 'production', 'critical', 'Frankfurt DC', { stack: 'React + Node.js', release: '2026.11.3' }, 'daniel'),
  A('intranet', 'Intranet', 'Business Application', 'production', 'medium', 'Frankfurt DC', { platform: 'SharePoint Online' }, 'tom'),
  A('m365', 'Microsoft 365 tenant', 'SaaS Application', 'production', 'critical', 'Microsoft cloud', { licences: 520, plan: 'E3' }, 'demoagent', { cloud: 'azure' }),
  A('sfdc', 'Salesforce CRM', 'SaaS Application', 'production', 'high', 'Salesforce cloud', { licences: 85, edition: 'Enterprise' }, 'sofia'),
  A('workday', 'Workday HCM', 'SaaS Application', 'production', 'high', 'Workday cloud', { modules: 'HR, Payroll, Time' }, 'sofia'),
  A('entra', 'Entra ID (SSO)', 'SaaS Application', 'production', 'critical', 'Microsoft cloud', { sso_apps: 38, mfa: 'enforced' }, 'mei', { cloud: 'azure' }),
  A('jira', 'Jira Cloud', 'SaaS Application', 'production', 'medium', 'Atlassian cloud', { licences: 140 }, 'tom'),
  A('fw1', 'fw-fra-01', 'Network Device', 'production', 'critical', 'Frankfurt DC', { vendor: 'Palo Alto PA-3430', firmware: '11.1.2' }, 'daniel'),
  A('fw2', 'fw-fra-02', 'Network Device', 'production', 'critical', 'Frankfurt DC', { vendor: 'Palo Alto PA-3430', firmware: '11.1.2' }, 'daniel'),
  A('sw1', 'core-sw-01', 'Network Device', 'production', 'critical', 'Frankfurt DC', { vendor: 'Cisco Catalyst 9500', ports: 48 }, 'daniel'),
  A('sw2', 'core-sw-02', 'Network Device', 'production', 'critical', 'Frankfurt DC', { vendor: 'Cisco Catalyst 9500', ports: 48 }, 'daniel'),
  A('lb', 'lb-portal-01', 'Network Device', 'production', 'critical', 'Frankfurt DC', { vendor: 'F5 BIG-IP', certificate_expires: 'in 45 days' }, 'daniel'),
  A('ap3f', 'ap-berlin-3f-02', 'Network Device', 'production', 'medium', 'Berlin HQ, floor 3', { vendor: 'Aruba AP-635', clients_peak: 61 }, 'daniel'),
  A('aplon', 'ap-london-1f-01', 'Network Device', 'production', 'low', 'London office, floor 1', { vendor: 'Aruba AP-635' }, 'daniel'),
  A('isp', 'ISP uplink Frankfurt (10G)', 'Network Device', 'production', 'critical', 'Frankfurt DC', { carrier: 'Telia', bandwidth: '10 Gbit/s' }, 'daniel'),
  A('ltolivia', 'LT-0412 (Olivia Bennett)', 'Laptop', 'production', 'medium', 'Berlin HQ', { model: 'ThinkPad T14 Gen 4', os: 'Windows 11', serial: 'PF3X1A04' }, 'demoagent', { user: 'olivia', warranty: 420 }),
  A('ltrahul', 'LT-0388 (Rahul Mehta)', 'Laptop', 'production', 'medium', 'Austin office', { model: 'MacBook Pro 14"', os: 'macOS 14', serial: 'C02XK1RMJG5H' }, 'tom', { user: 'rahul', warranty: 150 }),
  A('ltgrace', 'LT-0301 (Grace Turner)', 'Laptop', 'production', 'low', 'London office', { model: 'Dell Latitude 7440', os: 'Windows 11' }, 'demoagent', { user: 'grace', warranty: -30 }),
  A('ltlucas', 'LT-0455 (Lucas Meyer)', 'Laptop', 'production', 'low', 'Toronto office', { model: 'HP EliteBook 840', os: 'Windows 11' }, 'demoagent', { user: 'lucas', warranty: 600 }),
  A('ltnora', 'LT-0467 (Nora Haddad)', 'Laptop', 'production', 'low', 'Singapore office', { model: 'MacBook Air M2', os: 'macOS 14' }, 'tom', { user: 'nora', warranty: 700 }),
  A('stage', 'web-portal-staging', 'Virtual Machine', 'staging', 'low', 'Frankfurt DC', { os: 'Ubuntu 22.04', vcpu: 4 }, 'daniel'),
];

// [source, target, type]
const RELS = [
  ['vpn1', 'esx01', 'hosted_on'], ['vpn2', 'esx02', 'hosted_on'], ['web1', 'esx01', 'hosted_on'], ['web2', 'esx02', 'hosted_on'],
  ['addc1', 'esx01', 'hosted_on'], ['addc2', 'esx02', 'hosted_on'], ['fs01', 'esx01', 'hosted_on'], ['print', 'esx02', 'hosted_on'], ['build', 'esx02', 'hosted_on'],
  ['mon', 'esx02', 'hosted_on'], ['mailrelay', 'esx01', 'hosted_on'], ['stage', 'esx02', 'hosted_on'],
  ['erpdb', 'san01', 'hosted_on'], ['crmdb', 'san01', 'hosted_on'], ['fs01', 'san01', 'depends_on'],
  ['portal', 'web1', 'runs_on'], ['portal', 'web2', 'runs_on'], ['portal', 'erpdb', 'depends_on'], ['portal', 'entra', 'depends_on'], ['lb', 'web1', 'connects_to'], ['lb', 'web2', 'connects_to'],
  ['sap', 'erpdb', 'depends_on'], ['sap', 'entra', 'depends_on'], ['sfdc', 'entra', 'depends_on'], ['workday', 'entra', 'depends_on'], ['jira', 'entra', 'depends_on'], ['m365', 'entra', 'depends_on'],
  ['intranet', 'm365', 'part_of'], ['hrdb', 'workday', 'part_of'], ['dwh', 'crmdb', 'depends_on'],
  ['vpn1', 'fw1', 'connects_to'], ['vpn2', 'fw2', 'connects_to'], ['fw1', 'sw1', 'connects_to'], ['fw2', 'sw2', 'connects_to'], ['sw1', 'sw2', 'connects_to'], ['sw1', 'isp', 'connects_to'],
  ['esx01', 'sw1', 'connects_to'], ['esx02', 'sw2', 'connects_to'], ['ap3f', 'sw1', 'connects_to'], ['aplon', 'sw2', 'connects_to'],
  ['mon', 'esx01', 'monitors'], ['mon', 'lb', 'monitors'], ['mon', 'erpdb', 'monitors'], ['entra', 'addc1', 'depends_on'],
  ['ltolivia', 'vpn1', 'connects_to'], ['ltrahul', 'vpn1', 'connects_to'],
];

const SERVICES = [
  { key: 'portal', name: 'Customer Portal', description: 'Customer-facing web portal for orders, invoices and support.', type: 'customer_facing', crit: 'critical', owner: 'marcus', lead: 'daniel', contact: 'ethan', sla: 99.9, avail: 99.84, cost: 420000, assets: [['portal', 'primary', 1], ['web1', 'compute', 2], ['web2', 'compute', 2], ['lb', 'network', 2], ['erpdb', 'database', 3], ['entra', 'identity', 3]] },
  { key: 'remote', name: 'Remote Access (VPN)', description: 'Secure remote access for employees working outside the office.', type: 'internal', crit: 'high', owner: 'marcus', lead: 'daniel', contact: 'priya', sla: 99.5, avail: 99.71, cost: 85000, assets: [['vpn1', 'primary', 1], ['vpn2', 'failover', 1], ['fw1', 'network', 2], ['fw2', 'network', 2], ['entra', 'identity', 2]] },
  { key: 'email', name: 'Corporate Email & Collaboration', description: 'Email, calendar, Teams and file sharing.', type: 'internal', crit: 'critical', owner: 'priya', lead: 'demoagent', contact: 'priya', sla: 99.9, avail: 99.95, cost: 310000, assets: [['m365', 'primary', 1], ['entra', 'identity', 2], ['mailrelay', 'relay', 3], ['intranet', 'portal', 3]] },
];

export async function seedCmdb(client, { users, now, tickets }) {
  const typeIds = {};
  for (const t of TYPES) {
    typeIds[t.name] = uid(`cmdb:type:${t.name}`);
    await upsert(client, 'cmdb_asset_types', { id: typeIds[t.name], tenant_id: TENANT_ID, name: t.name, category: t.category, icon: t.icon, color: t.color, attributes_schema: J({}), is_active: true });
  }
  const typeByName = Object.fromEntries(TYPES.map((t) => [t.name, t]));
  const assetId = {}; const ciId = {};
  for (const [i, a] of ASSETS.entries()) {
    const type = typeByName[a.type];
    assetId[a.key] = uid(`cmdb:asset:${a.key}`);
    ciId[a.key] = uid(`cmdb:ci:${a.key}`);
    const ownerId = users[a.user ?? a.owner];
    const created = new Date(now - (88 - i * 2) * DAY);
    const warrantyDays = a.warranty ?? 365 + i * 10;
    await upsert(client, 'cmdb_assets', {
      id: assetId[a.key], tenant_id: TENANT_ID, asset_type_id: typeIds[a.type], name: a.name,
      description: `${a.type} - ${a.location}`, category: type.category, subcategory: a.type, environment: a.env, status: 'active', criticality: a.crit,
      attributes: J({ seeded: true }), technical_specs: J(a.specs), location: a.location, department: a.type === 'Laptop' ? null : 'IT Operations',
      owner_user_id: ownerId, technical_contact: users[a.owner] ?? users.daniel, business_contact: users.priya,
      cloud_provider: a.cloud || null, cloud_region: a.region || null,
      procurement_date: new Date(now - (700 + i * 9) * DAY).toISOString().slice(0, 10), warranty_expiry: new Date(now + warrantyDays * DAY).toISOString().slice(0, 10),
      purchase_cost: a.cost ?? (a.type === 'Laptop' ? 1650 : null), currency: 'EUR', security_zone: a.type === 'Network Device' ? 'dmz' : 'internal',
      vulnerability_score: (i * 7) % 30, uptime_percentage: a.type === 'Laptop' ? null : 99.5 + ((i * 13) % 50) / 100, monitoring_enabled: a.type !== 'Laptop',
      last_scanned: new Date(now - (i % 6) * 3600_000), backup_frequency: a.type === 'Database' ? 'hourly' : (a.type === 'Virtual Machine' ? 'daily' : null),
      last_backup: a.type === 'Database' || a.type === 'Virtual Machine' ? new Date(now - 6 * 3600_000) : null,
      configuration_drift: a.key === 'fw2', pending_changes: a.key === 'fw2' ? 2 : 0,
      tags: J(['demo', a.env]), labels: J({}), created_at: created, updated_at: new Date(now - (i % 20) * DAY), created_by: users.admin, updated_by: users.admin,
    }, { conflict: ['tenant_id', 'name'] });
    // legacy store used by the CI list / statistics
    await upsert(client, 'configuration_items', {
      id: ciId[a.key], tenant_id: TENANT_ID, name: a.name, type: type.ci, environment: a.env, status: 'active',
      properties: J({ ...a.specs, location: a.location, criticality: a.crit, owner: ownerId }), discovered_at: created, created_at: created, updated_at: new Date(now - (i % 20) * DAY),
    });
  }
  // the unique (tenant_id,name) upsert keeps the first id if an asset existed: re-read ids
  const rows = (await client.query('SELECT id, name FROM cmdb_assets WHERE tenant_id = $1', [TENANT_ID])).rows;
  const byName = Object.fromEntries(rows.map((r) => [r.name, r.id]));
  for (const a of ASSETS) assetId[a.key] = byName[a.name];

  let rels = 0;
  for (const [s, t, type] of RELS) {
    await upsert(client, 'cmdb_asset_relationships', { id: uid(`cmdb:rel:${s}:${t}:${type}`), tenant_id: TENANT_ID, source_asset_id: assetId[s], target_asset_id: assetId[t], relationship_type: type, description: null, strength: 3, metadata: J({}), created_by: users.admin }, { conflict: ['source_asset_id', 'target_asset_id', 'relationship_type'] });
    await upsert(client, 'ci_relationships', { id: uid(`cmdb:cirel:${s}:${t}:${type}`), source_id: ciId[s], target_id: ciId[t], relationship_type: type }, { conflict: ['source_id', 'target_id', 'relationship_type'] });
    rels++;
  }

  for (const s of SERVICES) {
    const id = uid(`cmdb:service:${s.key}`);
    await upsert(client, 'cmdb_business_services', {
      id, tenant_id: TENANT_ID, name: s.name, description: s.description, service_type: s.type, status: 'active', criticality: s.crit,
      service_owner: users[s.owner], technical_lead: users[s.lead], business_contact: users[s.contact], cost_center: 'IT-1000', annual_cost: s.cost,
      sla_target: s.sla, current_availability: s.avail, tags: J(['demo']), created_by: users.admin,
    });
    for (const [a, role, level] of s.assets) {
      await upsert(client, 'cmdb_service_assets', { id: uid(`cmdb:svcasset:${s.key}:${a}`), tenant_id: TENANT_ID, business_service_id: id, asset_id: assetId[a], role, criticality: s.crit, dependency_level: level, created_by: users.admin }, { conflict: ['business_service_id', 'asset_id'] });
    }
  }

  // change history
  const changes = [
    ['fw2', 'configuration', 'firmware', '11.0.4', '11.1.2', 'manual', 'Security patch for CVE-2026-0227', 'low', 21],
    ['vpn1', 'update', 'certificate', 'expires 2026-11-01', 'expires 2027-11-01', 'manual', 'Renewed certificate after VPN incident (TICK-1171)', 'medium', 25],
    ['esx01', 'configuration', 'ram_gb', '384', '512', 'manual', 'Memory upgrade for consolidation project', 'low', 63],
    ['erpdb', 'update', 'version', 'PostgreSQL 14', 'PostgreSQL 15', 'manual', 'Planned major upgrade', 'high', 49],
    ['web1', 'update', 'release', '2026.10.9', '2026.11.3', 'automated', 'Portal release train', 'medium', 8],
    ['ap3f', 'configuration', 'channel_plan', '2.4GHz auto', '5GHz band steering', 'manual', 'Capacity fix for floor 3 (Wi-Fi tickets)', 'low', 17],
    ['lb', 'update', 'tls_certificate', 'expires in 7 days', 'renewed (1 year)', 'manual', 'Certificate renewal', 'medium', 33],
    ['san01', 'update', 'firmware', 'ONTAP 9.13', 'ONTAP 9.14', 'manual', 'Fix snapshot timeouts (backup failures)', 'high', 12],
  ];
  for (const [i, [key, type, field, oldV, newV, source, reason, impact, ageDays]] of changes.entries()) {
    await upsert(client, 'cmdb_change_history', { id: uid(`cmdb:change:${i}`), tenant_id: TENANT_ID, asset_id: assetId[key], change_type: type, field_name: field, old_value: oldV, new_value: newV, change_source: source, change_reason: reason, impact_assessment: impact, approved_by: users.marcus, created_at: new Date(now - ageDays * DAY), created_by: users.daniel });
  }

  // tickets <-> assets
  const TPL_TO_ASSET = { 'vpn-drop': 'vpn1', 'vpn-connect': 'vpn1', 'vpn-split': 'vpn2', printer: 'print', backup: 'san01', 'db-lag': 'crmdb', cert: 'lb', fileshare: 'fs01', 'disk': 'fs01', sap: 'sap', 'crm-slow': 'sfdc', 'ci-fail': 'build', 'portal-down': 'web1', payroll: 'workday', 'wifi-slow': 'ap3f', 'outlook-sync': 'm365', 'teams-meeting': 'm365', 'shared-mailbox': 'm365', 'pw-reset': 'entra', 'mfa-new-phone': 'entra', 'susp-login': 'entra', phishing: 'm365' };
  const STORY_ASSETS = { 'TICK-1171': ['vpn1', 'vpn2', 'fw1'], 'TICK-1175': ['web1', 'lb', 'portal'], 'TICK-1176': ['portal'], 'TICK-1177': ['workday'], 'TICK-1178': ['sap', 'erpdb'], 'TICK-1180': ['erpdb', 'san01'] };
  const laptopOf = { olivia: 'ltolivia', rahul: 'ltrahul', grace: 'ltgrace', lucas: 'ltlucas', nora: 'ltnora' };
  let links = 0;
  const link = async (ticketId, key, rel, impact) => {
    await upsert(client, 'cmdb_ticket_relationships', { id: uid(`cmdb:tix:${ticketId}:${key}:${rel}`), tenant_id: TENANT_ID, ticket_id: ticketId, asset_id: assetId[key], relationship_type: rel, impact_level: impact, notes: null, created_at: new Date(now - 3600_000), created_by: users.priya }, { conflict: ['ticket_id', 'asset_id', 'relationship_type'] });
    await upsert(client, 'ticket_ci_links', { id: uid(`cmdb:ticilink:${ticketId}:${key}`), ticket_id: ticketId, configuration_item_id: ciId[key], link_type: rel === 'affected' ? 'affects' : 'related', linked_by: users.priya, metadata: J({}) }, { conflict: ['ticket_id', 'configuration_item_id'] });
    links++;
  };
  for (const [tid, info] of Object.entries(tickets.byId)) {
    const story = STORY_ASSETS[tid];
    if (story) { for (const k of story) await link(tid, k, 'affected', k === story[0] ? 'high' : 'medium'); continue; }
    const key = TPL_TO_ASSET[info.tplId] || (['laptop-boot', 'battery', 'slow-pc'].includes(info.tplId) && info.requester?.key ? laptopOf[info.requester.key] : null);
    if (key && assetId[key]) await link(tid, key, 'affected', info.prio === 'critical' ? 'high' : 'medium');
  }
  return `${TYPES.length} types, ${ASSETS.length} assets/CIs, ${rels} relationships, ${SERVICES.length} business services, ${links} ticket links`;
}
