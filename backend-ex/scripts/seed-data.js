#!/usr/bin/env node
/**
 * Dev seed: creates a demo tenant, a tenant admin and an agent, plus a few sample tickets,
 * and PRINTS the credentials it created.
 *
 *   npm run migrate && npm run seed
 *
 * - Safe to re-run: existing rows are left alone (passwords of existing users are NOT changed
 *   unless you pass --reset-passwords).
 * - Passwords are random per run (printed once). Pin them with SEED_ADMIN_PASSWORD /
 *   SEED_AGENT_PASSWORD (min 12 chars) if you want stable dev credentials.
 * - REFUSES to run when NODE_ENV is anything other than development/test, or when the database
 *   is flagged as production (ALTER DATABASE ... SET flowticket.environment = 'production').
 *   Override only for a throw-away database with ALLOW_DEMO_SEED=true.
 *
 * Demo dataset:  npm run seed -- --demo
 *   Runs the base seed above, then fills the "FlowTicket Demo" tenant with a realistic IT service desk (users, ~180
 *   tickets, SLAs, knowledge base, CMDB, workflows, boards, reports, ...) - see scripts/seed-demo.js. Re-runnable
 *   (deterministic ids, upserts). New demo users get the password SEED_DEMO_PASSWORD (default Demo-6db2c469-Flow9);
 *   the two base accounts keep whatever password they have. Also creates a second tenant "Globex".
 *
 * Larger demo datasets live in database/seed/ (see database/seed/README.md).
 */
import crypto from 'node:crypto';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import { loadEnv, pgConfig, describePg } from './lib/env.js';

const env = loadEnv();
const nodeEnv = (env.NODE_ENV || '').toLowerCase();
const allowed = nodeEnv === 'development' || nodeEnv === 'test' || env.ALLOW_DEMO_SEED === 'true';
if (nodeEnv === 'production' || !allowed) {
  console.error(`Refusing to seed: NODE_ENV is "${env.NODE_ENV || '(unset)'}".`);
  console.error('The seed creates demo accounts and is for local development only.');
  console.error('Run with NODE_ENV=development (the default in .env.example), or ALLOW_DEMO_SEED=true for a throw-away database.');
  process.exit(1);
}

const DEMO_TENANT = {
  id: '10000000-0000-0000-0000-000000000001',
  name: 'FlowTicket Demo',
  domain: 'demo.flowticket.local',
};
const USERS = [
  { key: 'ADMIN', email: 'admin@demo.flowticket.local', name: 'Demo Admin', role: 'tenant_admin', passwordEnv: 'SEED_ADMIN_PASSWORD' },
  { key: 'AGENT', email: 'agent@demo.flowticket.local', name: 'Demo Agent', role: 'agent', passwordEnv: 'SEED_AGENT_PASSWORD' },
];
const SAMPLE_TICKETS = [
  { id: 'TICK-0001', title: 'Welcome to FlowTicket', description: 'Sample ticket created by npm run seed.', status: 'open', priority: 'medium', category: 'General' },
  { id: 'TICK-0002', title: 'Printer on floor 2 is offline', description: 'Sample incident for exploring workflows and SLAs.', status: 'in_progress', priority: 'high', category: 'Technical' },
  { id: 'TICK-0003', title: 'Request: access to the reporting dashboard', description: 'Sample service request.', status: 'open', priority: 'low', category: 'General' },
];

function randomPassword() {
  // 18 chars, URL-safe, satisfies typical complexity rules (upper, lower, digit) by construction.
  const raw = crypto.randomBytes(18).toString('base64url').slice(0, 15);
  return `${raw}A1x`;
}

const resetPasswords = process.argv.includes('--reset-passwords');
const withDemo = process.argv.includes('--demo');
const rounds = parseInt(env.BCRYPT_ROUNDS || '10', 10);
const cfg = pgConfig(env);
const client = new pg.Client({ ...cfg, connectionTimeoutMillis: 5000 });

try {
  await client.connect();
} catch (error) {
  console.error(`Cannot connect to PostgreSQL at ${describePg(cfg)}: ${error.code || ''} ${error.message}`);
  console.error('Start it with "docker compose up -d postgres" (or npm run compose:up) and run "npm run migrate" first.');
  process.exit(2);
}

const created = [];
try {
  const prodFlag = await client.query("SELECT current_setting('flowticket.environment', true) AS env");
  if (prodFlag.rows[0].env === 'production') {
    console.error('Refusing to seed: this database is flagged flowticket.environment = production.');
    process.exit(1);
  }
  const hasSchema = await client.query("SELECT to_regclass('public.tenants') AS t, to_regclass('public.users') AS u, to_regclass('public.tenant_memberships') AS m");
  if (!hasSchema.rows[0].t || !hasSchema.rows[0].u || !hasSchema.rows[0].m) {
    console.error('The schema is not installed. Run "npm run migrate" first.');
    process.exit(1);
  }

  await client.query('BEGIN');

  // Tenant
  let tenantId;
  const existingTenant = await client.query('SELECT id FROM tenants WHERE domain = $1 OR id = $2 LIMIT 1', [DEMO_TENANT.domain, DEMO_TENANT.id]);
  if (existingTenant.rows[0]) {
    tenantId = existingTenant.rows[0].id;
  } else {
    await client.query('INSERT INTO tenants (id, name, domain, is_active) VALUES ($1, $2, $3, true)', [DEMO_TENANT.id, DEMO_TENANT.name, DEMO_TENANT.domain]);
    tenantId = DEMO_TENANT.id;
  }
  await client.query(
    `INSERT INTO tenant_settings (tenant_id, support_email)
     VALUES ($1, $2) ON CONFLICT (tenant_id) DO NOTHING`,
    [tenantId, `support@${DEMO_TENANT.domain}`]
  );

  // Plan: without a subscription row a tenant runs on the "free" plan (2 users, 25 tickets/month, no ops center /
  // zero-trust / SLA / CMDB ...). Give the demo tenant the enterprise plan so every feature can be tried locally.
  const hasPlans = await client.query("SELECT to_regclass('public.subscription_plans') AS p, to_regclass('public.tenant_subscriptions') AS s");
  if (hasPlans.rows[0].p && hasPlans.rows[0].s) {
    const plan = await client.query("SELECT id, name, price_monthly FROM subscription_plans WHERE id = 'enterprise'");
    const sub = await client.query("SELECT 1 FROM tenant_subscriptions WHERE tenant_id = $1 AND status = 'active' LIMIT 1", [tenantId]);
    if (plan.rows[0] && !sub.rows[0]) {
      await client.query(
        `INSERT INTO tenant_subscriptions (tenant_id, plan_id, plan_name, price_per_month, status)
         VALUES ($1, $2, $3, $4, 'active')`,
        [tenantId, plan.rows[0].id, plan.rows[0].name, plan.rows[0].price_monthly]
      );
    }
  }

  // Users + memberships
  const userIds = {};
  for (const u of USERS) {
    const existing = await client.query('SELECT id FROM users WHERE LOWER(email) = $1', [u.email]);
    let password = null;
    if (existing.rows[0]) {
      userIds[u.key] = existing.rows[0].id;
      if (resetPasswords) {
        password = env[u.passwordEnv] || randomPassword();
        await client.query('UPDATE users SET password_hash = $1, is_active = true WHERE id = $2', [await bcrypt.hash(password, rounds), existing.rows[0].id]);
        created.push({ ...u, password, note: 'password reset' });
      } else {
        created.push({ ...u, password: null, note: 'already existed - password unchanged (use --reset-passwords to set a new one)' });
      }
    } else {
      password = env[u.passwordEnv] || randomPassword();
      if (password.length < 12) throw new Error(`${u.passwordEnv} must be at least 12 characters`);
      const inserted = await client.query(
        `INSERT INTO users (email, name, password_hash, is_active, email_verified)
         VALUES ($1, $2, $3, true, true) RETURNING id`,
        [u.email, u.name, await bcrypt.hash(password, rounds)]
      );
      userIds[u.key] = inserted.rows[0].id;
      created.push({ ...u, password, note: 'created' });
    }
    await client.query(
      `INSERT INTO tenant_memberships (user_id, tenant_id, role, is_active)
       VALUES ($1, $2, $3, true)
       ON CONFLICT (user_id, tenant_id) DO UPDATE SET role = CASE WHEN tenant_memberships.role = 'global_admin' THEN tenant_memberships.role ELSE EXCLUDED.role END, is_active = true`,
      [userIds[u.key], tenantId, u.role]
    );
  }

  // Sample tickets (skipped if the ids already exist)
  for (const t of SAMPLE_TICKETS) {
    await client.query(
      `INSERT INTO tickets (id, title, description, status, priority, category, created_by, assigned_to, tenant_id)
       VALUES ($1, $2, $3, $4::ticket_status, $5::ticket_priority, $6, $7, $8, $9)
       ON CONFLICT (id) DO NOTHING`,
      [t.id, t.title, t.description, t.status, t.priority, t.category, userIds.ADMIN, userIds.AGENT, tenantId]
    );
  }

  await client.query('COMMIT');

  const gateway = `http://localhost:${env.API_GATEWAY_PORT || 3080}`;
  console.log('\nSeed complete.\n');
  console.log(`Tenant   : ${DEMO_TENANT.name}  (id ${tenantId}, domain ${DEMO_TENANT.domain})`);
  console.log('Accounts :');
  for (const u of created) {
    console.log(`  ${u.role.padEnd(13)} ${u.email}`);
    console.log(`  ${''.padEnd(13)} password: ${u.password ?? '(unchanged)'}   [${u.note}]`);
  }
  console.log(`\nLog in:  curl -s -X POST ${gateway}/api/auth/login -H 'Content-Type: application/json' \\`);
  console.log(`           -d '{"email":"${USERS[0].email}","password":"<password above>"}'`);
  console.log('Passwords are shown only now - store them if you need them (re-run with --reset-passwords to set new ones).\n');

  if (withDemo) {
    await client.end().catch(() => {});
    console.log('Loading the demo dataset ...');
    const { seedDemo } = await import('./seed-demo.js');
    await seedDemo({ log: console.log });
    console.log('\nDemo dataset loaded. New demo users share the password SEED_DEMO_PASSWORD (default "Demo-6db2c469-Flow9").');
  }
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  console.error(`Seed failed: ${error.message}`);
  if (error.detail) console.error(`  ${error.detail}`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
