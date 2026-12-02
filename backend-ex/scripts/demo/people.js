/** Users, memberships and teams for the demo tenant. */
import bcrypt from 'bcryptjs';
import { TENANT_ID, upsert, uid } from './lib.js';

const DOMAIN = 'demo.flowticket.local';

export const TEAM_DEFS = [
  { key: 'sd', name: 'Service Desk', specialization: 'general', description: 'First-line support: accounts, laptops, software and day-to-day requests.', manager: 'priya' },
  { key: 'infra', name: 'Infrastructure & Network', specialization: 'infrastructure', description: 'Servers, networks, VPN, storage, backups and platform incidents.', manager: 'marcus' },
  { key: 'sec', name: 'Security & Identity', specialization: 'security', description: 'Identity and access management, MFA, phishing response and security incidents.', manager: 'marcus' },
];

// role: tenant_admin | agent | viewer. `existing` users already exist (created by the base seed): only profile fields change.
export const PEOPLE = [
  { key: 'admin', email: `admin@${DOMAIN}`, name: 'Demo Admin', role: 'global_admin', existing: true },
  { key: 'priya', email: `priya.raman@${DOMAIN}`, name: 'Priya Raman', role: 'tenant_admin', team: 'sd', skills: 'service management,reporting,escalations' },
  { key: 'marcus', email: `marcus.webb@${DOMAIN}`, name: 'Marcus Webb', role: 'tenant_admin', team: 'infra', skills: 'infrastructure,security,vendor management' },
  { key: 'demoagent', email: `agent@${DOMAIN}`, name: 'Demo Agent', role: 'agent', existing: true, team: 'sd', skills: 'windows,laptops,printers,microsoft 365', cap: 1.0 },
  { key: 'tom', email: `tom.nguyen@${DOMAIN}`, name: 'Tom Nguyen', role: 'agent', team: 'sd', skills: 'macos,mobile,onboarding,microsoft 365', cap: 1.0 },
  { key: 'sofia', email: `sofia.alvarez@${DOMAIN}`, name: 'Sofia Alvarez', role: 'agent', team: 'sd', skills: 'software,sap,salesforce,training', cap: 0.8 },
  { key: 'daniel', email: `daniel.okafor@${DOMAIN}`, name: 'Daniel Okafor', role: 'agent', team: 'infra', skills: 'networking,vpn,linux,databases,backups', cap: 1.0 },
  { key: 'mei', email: `mei.lin@${DOMAIN}`, name: 'Mei Lin', role: 'agent', team: 'sec', skills: 'iam,mfa,phishing,siem,compliance', cap: 1.0 },
  { key: 'olivia', email: `olivia.bennett@${DOMAIN}`, name: 'Olivia Bennett', role: 'viewer', dept: 'Finance', vip: true },
  { key: 'rahul', email: `rahul.mehta@${DOMAIN}`, name: 'Rahul Mehta', role: 'viewer', dept: 'Engineering' },
  { key: 'grace', email: `grace.turner@${DOMAIN}`, name: 'Grace Turner', role: 'viewer', dept: 'Human Resources' },
  { key: 'lucas', email: `lucas.meyer@${DOMAIN}`, name: 'Lucas Meyer', role: 'viewer', dept: 'Sales' },
  { key: 'nora', email: `nora.haddad@${DOMAIN}`, name: 'Nora Haddad', role: 'viewer', dept: 'Marketing' },
  { key: 'ethan', email: `ethan.cole@${DOMAIN}`, name: 'Ethan Cole', role: 'viewer', dept: 'Operations' },
];

export const staffKeys = ['demoagent', 'tom', 'sofia', 'daniel', 'mei'];
export const customerKeys = ['olivia', 'rahul', 'grace', 'lucas', 'nora', 'ethan'];

export async function seedPeople(client, { password, rounds }) {
  const hash = await bcrypt.hash(password, rounds);
  const teams = {};
  for (const t of TEAM_DEFS) {
    const id = uid(`team:${t.key}`);
    await upsert(client, 'teams', { id, tenant_id: TENANT_ID, name: t.name, description: t.description, specialization: t.specialization });
    teams[t.key] = id;
  }
  const users = {};
  for (const p of PEOPLE) {
    const found = (await client.query('SELECT id FROM users WHERE LOWER(email) = $1', [p.email])).rows[0];
    let id = found?.id;
    if (!id) {
      id = uid(`user:${p.key}`);
      await client.query(
        `INSERT INTO users (id, email, name, password_hash, is_active, email_verified, last_login, created_at)
         VALUES ($1, $2, $3, $4, true, true, NOW() - (random() * interval '2 days'), NOW() - interval '100 days')`,
        [id, p.email, p.name, hash]
      );
    } else if (!p.existing) {
      // Re-run: keep the user, refresh profile + (demo-only) password so documented credentials always work.
      await client.query('UPDATE users SET name = $2, password_hash = $3, is_active = true WHERE id = $1', [id, p.name, hash]);
    }
    users[p.key] = id;
    if (p.role !== 'global_admin') {
      await client.query(
        `INSERT INTO tenant_memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, $3, true)
         ON CONFLICT (user_id, tenant_id) DO UPDATE SET role = EXCLUDED.role, is_active = true`,
        [id, TENANT_ID, p.role]
      );
    }
    if (p.team || p.skills) {
      await client.query('UPDATE users SET team_id = $2, skills = $3, workload_capacity = $4 WHERE id = $1',
        [id, p.team ? teams[p.team] : null, p.skills || null, p.cap ?? 1.0]);
    }
  }
  for (const t of TEAM_DEFS) await client.query('UPDATE teams SET manager_id = $2 WHERE id = $1', [teams[t.key], users[t.manager]]);
  return { users, teams };
}
