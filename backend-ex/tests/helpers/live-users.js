import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import { BACKEND_ROOT, loadEnv, pgConfig } from '../../scripts/lib/env.js';
import { API_GATEWAY_URL } from './live-stack.js';

/**
 * Live-stack fixtures: real tenants / users created straight in the database, then signed in through the gateway,
 * because services only accept tokens that belong to a real session of a real user (a self-signed JWT is rejected).
 *
 *   const tenant = await createTenant();
 *   const admin  = await createSession({ tenantId: tenant.id, role: 'tenant_admin' });   // { token, user, tenantId, email }
 *   ...
 *   await cleanupFixtures();                                                              // afterAll
 */
const created = { tenants: [], users: [] };
let client;
const password = `Live-${crypto.randomBytes(6).toString('hex')}-Pw1`;

// tests/setup.js points process.env at the unit-test defaults; the running stack uses backend-ex/.env, so read the
// database settings from that file (TEST_LIVE_DB_* variables win).
function liveDbEnv() {
  const file = path.join(BACKEND_ROOT, '.env');
  const fromFile = fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : loadEnv();
  const env = { ...fromFile };
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'DATABASE_URL']) {
    if (process.env[`TEST_LIVE_${key}`]) env[key] = process.env[`TEST_LIVE_${key}`];
  }
  return env;
}

async function db() {
  if (!client) {
    client = new pg.Client({ ...pgConfig(liveDbEnv()), connectionTimeoutMillis: 5000 });
    await client.connect();
  }
  return client;
}

export async function createTenant(name = 'Live test tenant') {
  const c = await db();
  const suffix = crypto.randomBytes(4).toString('hex');
  const r = await c.query('INSERT INTO tenants (name, domain, is_active) VALUES ($1, $2, true) RETURNING id', [`${name} ${suffix}`, `live-${suffix}.local`]);
  created.tenants.push(r.rows[0].id);
  return { id: r.rows[0].id };
}

export async function createSession({ tenantId, role = 'agent' }) {
  const c = await db();
  const email = `live-${role}-${crypto.randomBytes(4).toString('hex')}@live.flowticket.local`;
  const u = await c.query(
    'INSERT INTO users (email, name, password_hash, is_active, email_verified) VALUES ($1, $2, $3, true, true) RETURNING id',
    [email, `Live ${role}`, await bcrypt.hash(password, 4)]
  );
  created.users.push(u.rows[0].id);
  await c.query('INSERT INTO tenant_memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, $3, true)', [u.rows[0].id, tenantId, role]);
  const res = await fetch(`${API_GATEWAY_URL}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password })
  });
  const body = await res.json();
  if (!res.ok || !body?.data?.accessToken) throw new Error(`live login failed for ${email}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return { token: body.data.accessToken, user: body.data.user, tenantId, email };
}

export async function cleanupFixtures() {
  if (!client) return;
  try {
    for (const id of created.tenants) await client.query('DELETE FROM tenants WHERE id = $1', [id]);
    for (const id of created.users) await client.query('DELETE FROM users WHERE id = $1', [id]);
  } catch { /* leftovers are harmless: *@live.flowticket.local */ }
  await client.end().catch(() => {});
  client = null;
}
