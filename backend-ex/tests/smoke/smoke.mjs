#!/usr/bin/env node
/**
 * FlowTicket API smoke test: drives a RUNNING stack through the gateway with real HTTP calls.
 *
 *   docker compose up -d --wait postgres redis      # or your own Postgres / Redis
 *   npm run migrate -- --strict && npm run seed
 *   npm run dev:all                                 # other terminal
 *   npm run smoke                                   # this script
 *
 * Options (environment variables):
 *   SMOKE_BASE_URL         gateway URL                                   (default http://localhost:3080)
 *   SMOKE_ADMIN_EMAIL      tenant admin to use                           (default admin@demo.flowticket.local)
 *   SMOKE_ADMIN_PASSWORD   its password. Also read from SEED_ADMIN_PASSWORD. When neither is set the script
 *                          creates its own throw-away tenant + users directly in the database (see below).
 *   SMOKE_ONLY             comma separated group names to run, e.g. "tickets,kb"   (also: --only=tickets,kb)
 *   SMOKE_CLEANUP=1        delete the fixture tenants / users the run created when it finishes (also: --cleanup)
 *   SMOKE_DEV_LOG          dev-all log containing the development password-reset link (default logs/dev-all.log)
 *
 * What it needs besides HTTP: a database connection (same DB_* / DATABASE_URL settings as the migrations) for
 * a few FIXTURES only - the global admin and the second tenant's user cannot be created through the API on
 * purpose (sign-up is closed once a user exists). Everything under test is exercised through the API.
 * Refuses to run when NODE_ENV=production.
 *
 * Exit code 0 = every step passed (skips are reported, not failures).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import { BACKEND_ROOT, loadEnv, pgConfig } from '../../scripts/lib/env.js';

const env = loadEnv();
if ((env.NODE_ENV || '').toLowerCase() === 'production') {
  console.error('Refusing to run the smoke test with NODE_ENV=production (it creates fixture users and data).');
  process.exit(2);
}

const BASE = (process.env.SMOKE_BASE_URL || `http://localhost:${env.API_GATEWAY_PORT || 3080}`).replace(/\/+$/, '');
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const ONLY = (arg('only') || process.env.SMOKE_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const CLEANUP = process.argv.includes('--cleanup') || process.env.SMOKE_CLEANUP === '1';
const DEV_LOG = process.env.SMOKE_DEV_LOG || path.join(BACKEND_ROOT, 'logs', 'dev-all.log');
const RUN = crypto.randomBytes(3).toString('hex');
const PASSWORD = `Smoke-${crypto.randomBytes(6).toString('hex')}-Pw1`;

// ---------------------------------------------------------------------------------------------------------
// tiny test harness
// ---------------------------------------------------------------------------------------------------------
const results = [];
let currentGroup = '';
const groupFailed = new Set();
const ctx = {}; // shared state between groups

class Skip extends Error {}
const skip = (why) => { throw new Skip(why); };

function assert(cond, message, detail) {
  if (!cond) {
    const extra = detail === undefined ? '' : `\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 700);
    throw new Error(`${message}${extra}`);
  }
}

async function step(name, fn) {
  const group = currentGroup;
  if (ONLY.length && !ONLY.includes(group) && group !== 'setup' && group !== 'auth') return;
  const t0 = Date.now();
  try {
    await fn();
    results.push({ group, name, status: 'PASS', ms: Date.now() - t0 });
  } catch (e) {
    if (e instanceof Skip) results.push({ group, name, status: 'SKIP', ms: Date.now() - t0, note: e.message });
    else { results.push({ group, name, status: 'FAIL', ms: Date.now() - t0, note: e.message }); groupFailed.add(group); }
  }
}
const group = (name) => { currentGroup = name; };

async function http(method, urlPath, { token, body, headers = {}, form, raw = false, tenant } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (tenant) h['x-tenant-id'] = tenant;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(`${BASE}${urlPath}`, { method, headers: h, body: payload, signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  let json = null;
  if (!raw) { try { json = JSON.parse(text); } catch { /* not JSON */ } }
  return { status: res.status, json, text, headers: res.headers };
}
/** unwrap the usual { success, data } envelope */
const data = (r) => (r.json && r.json.data !== undefined ? r.json.data : r.json);
const ok = (r, expected, what) => {
  const exp = Array.isArray(expected) ? expected : [expected];
  assert(exp.includes(r.status), `${what}: expected HTTP ${exp.join('/')} got ${r.status}`, r.json ?? r.text.slice(0, 300));
  return r;
};

// ---------------------------------------------------------------------------------------------------------
// database fixtures
// ---------------------------------------------------------------------------------------------------------
const db = new pg.Client({ ...pgConfig(env), connectionTimeoutMillis: 5000 });
const created = { users: [], tenants: [] };

async function fixtureTenant(name, domain) {
  const r = await db.query('INSERT INTO tenants (name, domain, is_active) VALUES ($1, $2, true) RETURNING id', [name, domain]);
  await db.query('INSERT INTO tenant_settings (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING', [r.rows[0].id]);
  created.tenants.push(r.rows[0].id);
  return r.rows[0].id;
}
async function fixtureUser({ email, name, tenantId, role }) {
  const hash = await bcrypt.hash(PASSWORD, 4);
  const u = await db.query(
    'INSERT INTO users (email, name, password_hash, is_active, email_verified) VALUES ($1, $2, $3, true, true) RETURNING id',
    [email, name, hash]
  );
  if (tenantId) {
    await db.query('INSERT INTO tenant_memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, $3, true)', [u.rows[0].id, tenantId, role]);
  }
  created.users.push(u.rows[0].id);
  return u.rows[0].id;
}

async function login(email, password) {
  const r = await http('POST', '/api/auth/login', { body: { email, password } });
  ok(r, 200, `login ${email}`);
  const d = data(r);
  assert(d?.accessToken && d?.refreshToken && d?.user, 'login response has accessToken, refreshToken, user', r.json);
  return { token: d.accessToken, refresh: d.refreshToken, user: d.user, tenantId: d.user.tenantId };
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const uuid = () => crypto.randomUUID();

// =========================================================================================================
async function main() {
  console.log(`FlowTicket smoke test -> ${BASE}   (run ${RUN})\n`);

  // -------------------------------------------------------------------------------------------------------
  group('setup');
  await step('gateway /health answers', async () => {
    const r = await http('GET', '/health');
    ok(r, 200, 'gateway health');
  });
  await step('database reachable (fixtures)', async () => { await db.connect(); ctx.dbOk = true; });
  if (!ctx.dbOk) return;

  await step('every service /health is OK', async () => {
    const reg = (await import('../../shared/service-registry.cjs')).default;
    const bad = [];
    for (const s of reg.SERVICES) {
      const port = reg.servicePort ? reg.servicePort(s.key, env) : s.port;
      try { const r = await fetch(`http://localhost:${port}/health`, { signal: AbortSignal.timeout(3000) }); if (r.status !== 200) bad.push(`${s.name}:${r.status}`); }
      catch { bad.push(`${s.name}:down`); }
    }
    assert(bad.length === 0, `unhealthy services: ${bad.join(', ')}`);
  });

  // -------------------------------------------------------------------------------------------------------
  group('auth');
  const usersBefore = Number((await db.query('SELECT COUNT(*)::int AS n FROM users')).rows[0].n);
  ctx.bootstrap = null;
  await step(usersBefore === 0 ? 'sign-up: first user bootstraps a global admin (SIGNUP_MODE=first_user_bootstrap)' : 'sign-up is closed once users exist (403 SIGNUP_DISABLED)', async () => {
    const body = { name: 'Smoke Founder', email: `founder-${RUN}@smoke.flowticket.local`, password: PASSWORD, company: `Smoke Org ${RUN}` };
    const r = await http('POST', '/api/auth/register', { body });
    if (usersBefore === 0) {
      ok(r, 201, 'bootstrap sign-up');
      const s = await login(body.email, PASSWORD);
      assert(s.user.role === 'global_admin', 'first user is global_admin', s.user);
      ctx.bootstrap = { ...s, email: body.email };
      // and now it is closed
      const again = await http('POST', '/api/auth/register', { body: { ...body, email: `second-${RUN}@smoke.flowticket.local` } });
      ok(again, 403, 'second sign-up after bootstrap');
    } else {
      const mode = (env.SIGNUP_MODE || 'first_user_bootstrap');
      if (mode === 'open') { ok(r, 201, 'open sign-up'); return; }
      ok(r, 403, 'sign-up with existing users');
      assert(r.json?.code === 'SIGNUP_DISABLED', 'error code is SIGNUP_DISABLED', r.json);
    }
  });
  await step('bootstrap admin can use the product straight away (profile, ticket create/delete)', async () => {
    if (!ctx.bootstrap) skip('only meaningful on an empty database');
    const me = data(ok(await http('GET', '/api/users/me', { token: ctx.bootstrap.token }), 200, 'me'));
    assert(me.email === ctx.bootstrap.email, 'profile of the founder', me);
    const t = data(ok(await http('POST', '/api/tickets', { token: ctx.bootstrap.token, body: { title: 'First ticket', description: 'bootstrap', category: 'General' } }), 201, 'create ticket'));
    ok(await http('DELETE', `/api/tickets/${t.id}`, { token: ctx.bootstrap.token }), 200, 'delete ticket');
  });
  await step('sign-up validation rejects weak password / missing fields', async () => {
    if (usersBefore > 0 && (env.SIGNUP_MODE || 'first_user_bootstrap') !== 'open') skip('sign-up is closed in this mode');
    const r = await http('POST', '/api/auth/register', { body: { name: 'x', email: 'not-an-email', password: 'short', company: 'c' } });
    ok(r, 400, 'invalid sign-up');
  });

  // tenant A + its admin
  const seeded = process.env.SMOKE_ADMIN_PASSWORD || process.env.SEED_ADMIN_PASSWORD;
  const adminEmail = process.env.SMOKE_ADMIN_EMAIL || 'admin@demo.flowticket.local';
  await step(seeded ? 'login as the seeded demo tenant admin' : 'create fixture tenant A + admin, login', async () => {
    if (seeded) {
      ctx.A = await login(adminEmail, seeded);
    } else {
      const tid = await fixtureTenant(`Smoke Tenant A ${RUN}`, `smoke-a-${RUN}.local`);
      await fixtureUser({ email: `admin-a-${RUN}@smoke.flowticket.local`, name: 'Smoke Admin A', tenantId: tid, role: 'tenant_admin' });
      ctx.A = await login(`admin-a-${RUN}@smoke.flowticket.local`, PASSWORD);
    }
    assert(['tenant_admin', 'global_admin'].includes(ctx.A.user.role), 'admin has an admin role', ctx.A.user);
  });
  await step('login: wrong password -> 401 with a generic message', async () => {
    const r = await http('POST', '/api/auth/login', { body: { email: ctx.A.user.email, password: 'definitely-wrong-password' } });
    ok(r, 401, 'wrong password');
    const unknown = await http('POST', '/api/auth/login', { body: { email: `nobody-${RUN}@smoke.flowticket.local`, password: 'definitely-wrong-password' } });
    ok(unknown, 401, 'unknown user');
    assert(r.json?.error === unknown.json?.error, 'same error text for wrong password and unknown user (no account enumeration)', [r.json, unknown.json]);
  });
  await step('login: protected route without a token -> 401', async () => {
    const r = await http('GET', '/api/tickets', { tenant: ctx.A.tenantId });
    ok(r, [401, 403], 'no token');
  });

  // global admin
  await step('global admin available (bootstrap account or fixture)', async () => {
    if (ctx.bootstrap) { ctx.G = ctx.bootstrap; return; }
    const tid = await fixtureTenant(`Smoke Platform ${RUN}`, `smoke-platform-${RUN}.local`);
    await fixtureUser({ email: `global-${RUN}@smoke.flowticket.local`, name: 'Smoke Global Admin', tenantId: tid, role: 'global_admin' });
    ctx.G = await login(`global-${RUN}@smoke.flowticket.local`, PASSWORD);
    assert(ctx.G.user.role === 'global_admin', 'role is global_admin', ctx.G.user);
  });
  await step('global admin puts tenant A on the enterprise plan (PUT /tenant/subscription upsert)', async () => {
    const r = await http('PUT', '/api/tenant/subscription', { token: ctx.G.token, tenant: ctx.A.tenantId, body: { plan_id: 'enterprise' } });
    ok(r, 200, 'set plan');
    assert(data(r)?.plan_id === 'enterprise', 'subscription row now says enterprise', r.json);
    const denied = await http('PUT', '/api/tenant/subscription', { token: ctx.A.token, body: { plan_id: 'enterprise' } });
    ok(denied, 403, 'tenant admin may not change plan');
  });

  await step('GET /users/me returns the profile', async () => {
    const r = ok(await http('GET', '/api/users/me', { token: ctx.A.token }), 200, 'users/me');
    assert(data(r)?.email === ctx.A.user.email, 'email matches', r.json);
    assert(!JSON.stringify(r.json).includes('password_hash'), 'no password hash leaks', r.json);
  });
  await step('GET /auth/verify validates the access token', async () => {
    const r = ok(await http('GET', '/api/auth/verify', { token: ctx.A.token }), 200, 'verify');
    assert(r.json?.valid === true, 'valid: true', r.json);
  });

  await step('refresh rotates the refresh token; a replay outside the 10 s grace window kills the session', async () => {
    const s = await login(ctx.A.user.email, seeded || PASSWORD);
    const r = ok(await http('POST', '/api/auth/refresh', { body: { refreshToken: s.refresh } }), 200, 'refresh');
    const d = data(r);
    assert(d.accessToken && d.refreshToken && d.refreshToken !== s.refresh, 'new token pair issued', Object.keys(d));
    ok(await http('POST', '/api/auth/refresh', { body: { refreshToken: 'nope' } }), 401, 'bogus refresh token');
    // an immediate replay is tolerated (parallel tabs); after the grace window it is treated as theft
    await new Promise((res) => setTimeout(res, 10500));
    ok(await http('POST', '/api/auth/refresh', { body: { refreshToken: s.refresh } }), 401, 'refresh token replay after grace');
    const family = await http('POST', '/api/auth/refresh', { body: { refreshToken: d.refreshToken } });
    ok(family, 401, 'the whole session is revoked after a replay');
  });
  await step('logout revokes the access token and the session refresh token (services cache a validation for up to 10 s)', async () => {
    const s = await login(ctx.A.user.email, seeded || PASSWORD);
    ok(await http('GET', '/api/users/me', { token: s.token }), 200, 'token works before logout');
    ok(await http('POST', '/api/auth/logout', { token: s.token }), 200, 'logout');
    let status = 200;
    const t0 = Date.now();
    while (status === 200 && Date.now() - t0 < 13000) {
      status = (await http('GET', '/api/users/me', { token: s.token })).status;
      if (status === 200) await new Promise((res) => setTimeout(res, 500));
    }
    assert(status === 401, `revoked access token is rejected (still ${status} after ${Date.now() - t0} ms)`);
    ok(await http('POST', '/api/auth/refresh', { body: { refreshToken: s.refresh } }), 401, 'refresh after logout');
  });

  await step('forgot-password answers identically for known and unknown e-mail', async () => {
    const email = `reset-${RUN}@smoke.flowticket.local`;
    await fixtureUser({ email, name: 'Smoke Reset', tenantId: ctx.A.tenantId, role: 'agent' });
    ctx.resetEmail = email;
    const known = await http('POST', '/api/auth/forgot-password', { body: { email } });
    const unknown = await http('POST', '/api/auth/forgot-password', { body: { email: `ghost-${RUN}@smoke.flowticket.local` } });
    ok(known, 202, 'forgot (known)');
    ok(unknown, 202, 'forgot (unknown)');
    assert(JSON.stringify(known.json) === JSON.stringify(unknown.json), 'identical bodies', [known.json, unknown.json]);
  });
  await step('reset-password with the emailed (dev-logged) link works once, then the old password is dead', async () => {
    let token = null;
    for (let i = 0; i < 20 && !token; i++) {
      try {
        const log = fs.readFileSync(DEV_LOG, 'utf8');
        const m = [...log.matchAll(new RegExp(`password reset link for ${ctx.resetEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: \\S+#token=([A-Za-z0-9_-]+)`, 'g'))].pop();
        if (m) token = m[1];
      } catch { /* log not there */ }
      if (!token) await new Promise((r) => setTimeout(r, 250));
    }
    if (!token) {
      // no dev log available (stack not started with npm run dev:all): plant a token, same as the e-mail would carry
      token = crypto.randomBytes(32).toString('base64url');
      const uid = (await db.query('SELECT id FROM users WHERE email = $1', [ctx.resetEmail])).rows[0].id;
      await db.query("INSERT INTO auth_password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '10 minutes')", [uid, crypto.createHash('sha256').update(token).digest('hex')]);
      ctx.resetViaFixture = true;
    }
    const newPw = `${PASSWORD}-new`;
    ok(await http('POST', '/api/auth/reset-password', { body: { token, password: 'short' } }), 400, 'weak new password');
    ok(await http('POST', '/api/auth/reset-password', { body: { token, password: newPw } }), 200, 'reset');
    ok(await http('POST', '/api/auth/reset-password', { body: { token, password: `${newPw}2` } }), 400, 'token is single-use');
    ok(await http('POST', '/api/auth/login', { body: { email: ctx.resetEmail, password: PASSWORD } }), 401, 'old password');
    await login(ctx.resetEmail, newPw);
  });

  // tenant B (+ user) - created through the API by the global admin
  await step('global admin creates tenant B (POST /tenant) and B\'s admin joins it', async () => {
    const bEmail = `admin-b-${RUN}@smoke.flowticket.local`;
    await fixtureUser({ email: bEmail, name: 'Smoke Admin B', tenantId: null, role: null });
    const r = ok(await http('POST', '/api/tenant', { token: ctx.G.token, body: { name: `Smoke Tenant B ${RUN}`, domain: `smoke-b-${RUN}.local`, admin_email: bEmail } }), 201, 'create tenant');
    ctx.tenantB = data(r).id;
    created.tenants.push(ctx.tenantB);
    const dup = await http('POST', '/api/tenant', { token: ctx.G.token, body: { name: 'dup', domain: `smoke-b-${RUN}.local` } });
    ok(dup, 409, 'duplicate domain');
    const denied = await http('POST', '/api/tenant', { token: ctx.A.token, body: { name: 'nope', domain: `nope-${RUN}.local` } });
    if (ctx.A.user.role !== 'global_admin') ok(denied, 403, 'tenant admin may not create tenants');
    ctx.B = await login(bEmail, PASSWORD);
    assert(ctx.B.tenantId === ctx.tenantB, 'B logs in to tenant B', ctx.B.user);
    const all = ok(await http('GET', '/api/tenant/all', { token: ctx.G.token }), 200, 'tenant/all');
    const ids = JSON.stringify(all.json);
    assert(ids.includes(ctx.tenantB), 'global admin sees tenant B in the tenant list');
  });

  // -------------------------------------------------------------------------------------------------------
  group('tickets');
  const TA = { token: () => ctx.A.token };
  await step('create ticket (and reject an invalid one)', async () => {
    const r = ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title: `Smoke ticket ${RUN}`, description: 'created by the smoke test', category: 'General', priority: 'high' } }), 201, 'create');
    ctx.ticket = data(r);
    assert(ctx.ticket.id && ctx.ticket.status === 'open' && ctx.ticket.priority === 'high', 'ticket persisted with defaults', ctx.ticket);
    assert(ctx.ticket.tenant_id === ctx.A.tenantId, 'ticket belongs to the caller\'s tenant');
    ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title: 'no description' } }), 400, 'missing fields');
    ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title: 't', description: 'd', category: 'c', priority: 'urgent!!' } }), 400, 'bad priority');
  });
  await step('list tickets (paginated) contains it; GET by id', async () => {
    const r = ok(await http('GET', '/api/tickets?limit=100', { token: ctx.A.token }), 200, 'list');
    const d = data(r);
    assert(Array.isArray(d.tickets) && d.pagination?.total >= 1, 'tickets + pagination', Object.keys(d));
    assert(d.tickets.some((t) => t.id === ctx.ticket.id), 'new ticket is listed');
    const one = ok(await http('GET', `/api/tickets/${ctx.ticket.id}`, { token: ctx.A.token }), 200, 'get');
    assert(data(one).title === ctx.ticket.title, 'title matches');
    ok(await http('GET', '/api/tickets/TICK-DOES-NOT-EXIST', { token: ctx.A.token }), 404, 'unknown ticket');
  });
  await step('update ticket (status -> resolved stamps resolved_at; re-open clears it)', async () => {
    const r = ok(await http('PUT', `/api/tickets/${ctx.ticket.id}`, { token: ctx.A.token, body: { title: `Smoke ticket ${RUN} (edited)`, status: 'resolved' } }), 200, 'update');
    assert(data(r).status === 'resolved' && data(r).title.endsWith('(edited)'), 'fields changed', data(r));
    const row = (await db.query('SELECT resolved_at FROM tickets WHERE id = $1', [ctx.ticket.id])).rows[0];
    assert(row.resolved_at, 'resolved_at is set when resolved');
    ok(await http('PUT', `/api/tickets/${ctx.ticket.id}`, { token: ctx.A.token, body: { status: 'open' } }), 200, 're-open');
    const row2 = (await db.query('SELECT resolved_at FROM tickets WHERE id = $1', [ctx.ticket.id])).rows[0];
    assert(!row2.resolved_at, 'resolved_at cleared when re-opened');
    ok(await http('PUT', `/api/tickets/${ctx.ticket.id}`, { token: ctx.A.token, body: { status: 'bogus' } }), 400, 'invalid status');
    ok(await http('PUT', `/api/tickets/${ctx.ticket.id}`, { token: ctx.A.token, body: { priority: 'urgent!!' } }), 400, 'invalid priority');
  });
  await step('assignee must belong to the tenant (no cross-tenant assignment / leak)', async () => {
    const foreign = ctx.B.user.id;
    ok(await http('PUT', `/api/tickets/${ctx.ticket.id}`, { token: ctx.A.token, body: { assignee_id: foreign } }), 400, 'assign to another tenant\'s user');
    ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title: 'x', description: 'y', category: 'General', assignee_id: foreign } }), 400, 'create with foreign assignee');
    ok(await http('PUT', '/api/tickets/bulk/update', { token: ctx.A.token, body: { ticketIds: [ctx.ticket.id], updates: { assigned_to: foreign } } }), 400, 'bulk assign foreign');
    const own = ok(await http('PUT', `/api/tickets/${ctx.ticket.id}`, { token: ctx.A.token, body: { assignee_id: ctx.A.user.id } }), 200, 'assign to self');
    assert(data(own).assigned_to === ctx.A.user.id, 'own tenant member accepted', data(own));
    ok(await http('PUT', `/api/tickets/${ctx.ticket.id}`, { token: ctx.A.token, body: { assignee_id: null } }), 200, 'unassign');
  });
  await step('comments: add + list (author, UTC timestamps)', async () => {
    const before = Date.now();
    const add = ok(await http('POST', `/api/tickets/${ctx.ticket.id}/comments`, { token: ctx.A.token, body: { content: 'first comment' } }), 201, 'add comment');
    const list = ok(await http('GET', `/api/tickets/${ctx.ticket.id}/comments`, { token: ctx.A.token }), 200, 'list comments');
    const c = data(list).find((x) => x.content === 'first comment');
    assert(c && c.author_email === ctx.A.user.email, 'comment listed with author', data(list));
    const created = Date.parse(c.created_at);
    assert(Math.abs(created - before) < 120000, `comment timestamp is correct regardless of server time zone (got ${c.created_at}, now ${new Date().toISOString()})`);
    ok(await http('POST', `/api/tickets/${ctx.ticket.id}/comments`, { token: ctx.A.token, body: { content: '' } }), 400, 'empty comment');
    void add;
  });
  await step('bulk update / bulk comment / CSV export / bulk delete', async () => {
    const mk = async (title) => data(ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title, description: 'bulk', category: 'General' } }), 201, 'create bulk ticket')).id;
    const ids = [await mk(`bulk 1 ${RUN}`), await mk(`=HYPERLINK("http://evil") ${RUN}`), await mk(`bulk 3 ${RUN}`)];
    const upd = ok(await http('PUT', '/api/tickets/bulk/update', { token: ctx.A.token, body: { ticketIds: ids, updates: { status: 'in_progress', priority: 'critical' } } }), 200, 'bulk update');
    assert(data(upd).updatedCount === 3, 'three tickets updated', data(upd));
    const check = data(ok(await http('GET', `/api/tickets/${ids[0]}`, { token: ctx.A.token }), 200, 'get'));
    assert(check.status === 'in_progress' && check.priority === 'critical', 'bulk update really changed the ticket', check);
    ok(await http('PUT', '/api/tickets/bulk/update', { token: ctx.A.token, body: { ticketIds: ids, updates: { status: 'nonsense' } } }), 400, 'bulk invalid status');
    const com = ok(await http('POST', '/api/tickets/bulk/comment', { token: ctx.A.token, body: { ticketIds: ids, comment: 'bulk comment' } }), 200, 'bulk comment');
    assert(data(com).commentedCount === 3, 'three tickets commented', data(com));
    const csv = ok(await http('POST', '/api/tickets/bulk/export', { token: ctx.A.token, body: { ticketIds: ids }, raw: true }), 200, 'export');
    assert((csv.headers.get('content-type') || '').includes('text/csv'), 'content-type text/csv', csv.headers.get('content-type'));
    const lines = csv.text.trim().split('\n');
    assert(lines[0].startsWith('ID,Title'), 'CSV header row', lines[0]);
    assert(lines.length === 4, `header + 3 rows (got ${lines.length})`, csv.text.slice(0, 400));
    assert(ids.every((id) => csv.text.includes(`"${id}"`)), 'every ticket id is exported');
    assert(csv.text.includes(`"'=HYPERLINK`), 'formula-looking cells are neutralised', csv.text.slice(0, 500));
    assert(/"\d{4}-\d{2}-\d{2}T/.test(csv.text), 'timestamps are ISO 8601, not a locale string', lines[1]);
    const del = ok(await http('DELETE', '/api/tickets/bulk/delete', { token: ctx.A.token, body: { ticketIds: ids.slice(0, 2) } }), 200, 'bulk delete');
    assert(data(del).deletedCount === 2, 'two deleted', data(del));
    ok(await http('GET', `/api/tickets/${ids[0]}`, { token: ctx.A.token }), 404, 'deleted ticket is gone');
    ctx.keepTicket = ids[2];
  });
  await step('delete single ticket', async () => {
    const id = data(ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title: `to delete ${RUN}`, description: 'x', category: 'General' } }), 201, 'create')).id;
    ok(await http('DELETE', `/api/tickets/${id}`, { token: ctx.A.token }), 200, 'delete');
    ok(await http('GET', `/api/tickets/${id}`, { token: ctx.A.token }), 404, 'gone');
    ok(await http('DELETE', `/api/tickets/${id}`, { token: ctx.A.token }), 404, 'delete twice');
  });

  // -------------------------------------------------------------------------------------------------------
  group('boards');
  await step('boards: create, default columns, add column', async () => {
    const r = ok(await http('POST', '/api/boards', { token: ctx.A.token, body: { name: `Smoke board ${RUN}`, description: 'kanban' } }), 201, 'create board');
    ctx.board = data(r);
    const g = data(ok(await http('GET', `/api/boards/${ctx.board.id}`, { token: ctx.A.token }), 200, 'get board'));
    assert(Array.isArray(g.columns) && g.columns.length >= 3, 'board comes with default columns', g.columns?.map((c) => c.name));
    ctx.cols = g.columns;
    const col = ok(await http('POST', `/api/boards/${ctx.board.id}/columns`, { token: ctx.A.token, body: { name: 'Smoke column', mapped_status: 'open' } }), 201, 'add column');
    assert(data(col).name === 'Smoke column', 'column created', data(col));
    const list = data(ok(await http('GET', '/api/boards', { token: ctx.A.token }), 200, 'list boards'));
    assert(list.some((b) => b.id === ctx.board.id), 'board is listed');
  });
  await step('cards: create, show on board, move between columns, edit, delete', async () => {
    const [c1, c2] = ctx.cols;
    const card = data(ok(await http('POST', `/api/boards/${ctx.board.id}/columns/${c1.id}/cards`, { token: ctx.A.token, body: { title: 'Smoke card', description: 'card' } }), 201, 'create card'));
    let b = data(ok(await http('GET', `/api/boards/${ctx.board.id}`, { token: ctx.A.token }), 200, 'board'));
    const where = (id) => b.columns.find((c) => c.cards.some((x) => x.id === id))?.id;
    assert(where(card.id) === c1.id, 'new card is rendered in its column on the board', b.columns.map((c) => [c.name, c.cards.length]));
    ok(await http('PATCH', `/api/boards/${ctx.board.id}/cards/${card.id}/move`, { token: ctx.A.token, body: { column_id: c2.id, position: 0 } }), 200, 'move card (frontend payload)');
    b = data(ok(await http('GET', `/api/boards/${ctx.board.id}`, { token: ctx.A.token }), 200, 'board'));
    assert(where(card.id) === c2.id, 'card moved to the target column');
    const upd = ok(await http('PUT', `/api/boards/cards/${card.id}`, { token: ctx.A.token, body: { title: 'Smoke card (edited)' } }), 200, 'edit card');
    assert(data(upd).title === 'Smoke card (edited)', 'card edited');
    ok(await http('DELETE', `/api/boards/cards/${card.id}`, { token: ctx.A.token }), 200, 'delete card');
    b = data(ok(await http('GET', `/api/boards/${ctx.board.id}`, { token: ctx.A.token }), 200, 'board'));
    assert(!where(card.id), 'card is gone');
  });
  await step('ticket cards: dragging a ticket to a column changes its status', async () => {
    const boards = data(ok(await http('GET', '/api/boards', { token: ctx.A.token }), 200, 'list'));
    const tb = boards.find((b) => b.name === 'Tickets Board');
    if (!tb) skip('no "Tickets Board" yet (created lazily with the first ticket)');
    const full = data(ok(await http('GET', `/api/boards/${tb.id}`, { token: ctx.A.token }), 200, 'tickets board'));
    const col = full.columns.find((c) => c.mappedStatus === 'in_progress');
    assert(col, 'Tickets Board has an in_progress column', full.columns.map((c) => c.mappedStatus));
    const t = data(ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title: `kanban ${RUN}`, description: 'x', category: 'General' } }), 201, 'create'));
    ok(await http('PATCH', `/api/boards/${tb.id}/cards/${t.id}/move`, { token: ctx.A.token, body: { column_id: col.id, position: 0 } }), 200, 'move ticket card');
    const after = data(ok(await http('GET', `/api/tickets/${t.id}`, { token: ctx.A.token }), 200, 'get ticket'));
    assert(after.status === 'in_progress', 'ticket status follows its column', after.status);
    ok(await http('DELETE', `/api/tickets/${t.id}`, { token: ctx.A.token }), 200, 'cleanup ticket');
  });
  await step('boards: rename + delete', async () => {
    const r = ok(await http('PUT', `/api/boards/${ctx.board.id}`, { token: ctx.A.token, body: { name: `Smoke board ${RUN} v2` } }), 200, 'rename');
    assert(data(r).name.endsWith('v2'), 'renamed');
    ok(await http('DELETE', `/api/boards/${ctx.board.id}`, { token: ctx.A.token }), 200, 'delete board');
    ok(await http('GET', `/api/boards/${ctx.board.id}`, { token: ctx.A.token }), 404, 'board gone');
  });

  // -------------------------------------------------------------------------------------------------------
  group('kb');
  await step('knowledge base: create, get, list, update', async () => {
    const r = ok(await http('POST', '/api/kb/articles', { token: ctx.A.token, body: { title: `Smoke VPN guide ${RUN}`, content: `How to reset the zebracorn client ${RUN}`, tags: ['vpn'], status: 'published' } }), 201, 'create article');
    ctx.kb = data(r);
    ok(await http('GET', `/api/kb/articles/${ctx.kb.id}`, { token: ctx.A.token }), 200, 'get article');
    const list = data(ok(await http('GET', '/api/kb/articles', { token: ctx.A.token }), 200, 'list articles'));
    assert((list.articles || list).some((a) => a.id === ctx.kb.id), 'article is listed');
    const upd = ok(await http('PUT', `/api/kb/articles/${ctx.kb.id}`, { token: ctx.A.token, body: { title: `Smoke VPN guide ${RUN} v2`, content: `Updated zebracorn content ${RUN}` } }), 200, 'update');
    assert(data(upd).title.endsWith('v2'), 'updated');
    ok(await http('POST', '/api/kb/articles', { token: ctx.A.token, body: { title: 'no content' } }), 400, 'missing content');
  });
  await step('knowledge base: search finds the article', async () => {
    const r = ok(await http('GET', `/api/kb/search?q=zebracorn`, { token: ctx.A.token }), 200, 'kb search');
    const hits = data(r).articles || data(r);
    assert(hits.some((a) => a.id === ctx.kb.id), 'search hit', hits);
    const none = data(ok(await http('GET', `/api/kb/search?q=nothing-matches-${uuid()}`, { token: ctx.A.token }), 200, 'kb search miss'));
    assert((none.articles || none).length === 0, 'no hits for gibberish');
  });
  await step('knowledge base: delete', async () => {
    const id = data(ok(await http('POST', '/api/kb/articles', { token: ctx.A.token, body: { title: `to delete ${RUN}`, content: 'x', status: 'draft' } }), 201, 'create')).id;
    ok(await http('DELETE', `/api/kb/articles/${id}`, { token: ctx.A.token }), 200, 'delete');
    ok(await http('GET', `/api/kb/articles/${id}`, { token: ctx.A.token }), 404, 'gone');
  });

  // -------------------------------------------------------------------------------------------------------
  group('sla');
  await step('SLA policies: create (documented defaults), list, get, update, delete', async () => {
    const r = ok(await http('POST', '/api/sla/policies', { token: ctx.A.token, body: { name: `Smoke SLA ${RUN}`, priority: 'high', first_response_time: 30, response_time: 60, resolution_time: 480 } }), 201, 'create');
    const p = data(r);
    assert(Array.isArray(p.business_days) && p.business_days.includes('monday'), 'business_days default stored as weekday names', p.business_days);
    const list = data(ok(await http('GET', '/api/sla/policies', { token: ctx.A.token }), 200, 'list'));
    assert(list.some((x) => x.id === p.id), 'listed');
    ok(await http('GET', `/api/sla/policies/${p.id}`, { token: ctx.A.token }), 200, 'get');
    const u = ok(await http('PUT', `/api/sla/policies/${p.id}`, { token: ctx.A.token, body: { name: `Smoke SLA ${RUN} v2`, resolution_time: 600 } }), 200, 'update');
    assert(data(u).resolution_time === 600, 'updated', data(u));
    ok(await http('POST', '/api/sla/policies', { token: ctx.A.token, body: { name: '', first_response_time: -1 } }), 400, 'invalid policy');
    ok(await http('DELETE', `/api/sla/policies/${p.id}`, { token: ctx.A.token }), 200, 'delete');
    ok(await http('GET', `/api/sla/policies/${p.id}`, { token: ctx.A.token }), 404, 'gone');
    ok(await http('GET', '/api/sla/dashboard', { token: ctx.A.token }), 200, 'dashboard');
  });

  // -------------------------------------------------------------------------------------------------------
  group('custom-fields');
  await step('custom fields: definition CRUD + values on a ticket', async () => {
    const r = ok(await http('POST', '/api/custom-fields/definitions', { token: ctx.A.token, body: { name: `Region ${RUN}`, field_type: 'select', options: ['EU', 'US'], required: false } }), 201, 'create definition');
    const def = data(r);
    assert(Array.isArray(def.options) && def.options.length === 2, 'options stored as JSON array', def.options);
    ok(await http('POST', '/api/custom-fields/definitions', { token: ctx.A.token, body: { name: 'bad', field_type: 'hologram' } }), 400, 'invalid type');
    const list = data(ok(await http('GET', '/api/custom-fields/definitions', { token: ctx.A.token }), 200, 'list'));
    assert(list.some((d) => d.id === def.id), 'listed');
    const u = ok(await http('PUT', `/api/custom-fields/definitions/${def.id}`, { token: ctx.A.token, body: { name: `Region ${RUN} v2`, options: ['EU', 'US', 'APAC'] } }), 200, 'update');
    assert(data(u).options.length === 3, 'options updated', data(u));
    ok(await http('POST', `/api/tickets/${ctx.keepTicket}/custom-fields`, { token: ctx.A.token, body: { fieldValues: [{ fieldId: def.id, value: 'EU' }] } }), 200, 'save values');
    const vals = data(ok(await http('GET', `/api/tickets/${ctx.keepTicket}/custom-fields`, { token: ctx.A.token }), 200, 'get values'));
    assert(vals.some((v) => v.field_id === def.id && v.value === 'EU'), 'value round-trips', vals);
    ok(await http('DELETE', `/api/custom-fields/definitions/${def.id}`, { token: ctx.A.token }), 200, 'delete definition');
  });

  // -------------------------------------------------------------------------------------------------------
  group('cmdb');
  await step('CMDB assets (v2): create without an asset type, get, list, update, delete', async () => {
    const r = ok(await http('POST', '/api/cmdb/v2/assets', { token: ctx.A.token, body: { name: `web-${RUN}`, category: 'server', environment: 'production', attributes: { os: 'linux' } } }), 201, 'create asset');
    const a = data(r);
    assert(a.id && a.asset_type_id, 'asset has an id and a resolved asset type', a);
    const g = data(ok(await http('GET', `/api/cmdb/v2/assets/${a.id}`, { token: ctx.A.token }), 200, 'get'));
    assert((g.asset || g).name === `web-${RUN}`, 'asset readable', g);
    const list = data(ok(await http('GET', '/api/cmdb/v2/assets', { token: ctx.A.token }), 200, 'list'));
    assert((list.assets || list).some((x) => x.id === a.id), 'asset listed');
    const u = ok(await http('PUT', `/api/cmdb/v2/assets/${a.id}`, { token: ctx.A.token, body: { name: `web-${RUN}b`, status: 'maintenance' } }), 200, 'update');
    assert(data(u).status === 'maintenance', 'updated', data(u));
    ok(await http('POST', '/api/cmdb/v2/assets', { token: ctx.A.token, body: { description: 'no name' } }), 400, 'validation');
    ok(await http('DELETE', `/api/cmdb/v2/assets/${a.id}`, { token: ctx.A.token }), 200, 'delete');
    ok(await http('GET', `/api/cmdb/v2/assets/${a.id}`, { token: ctx.A.token }), 404, 'gone');
  });
  await step('CMDB configuration items: create, get, update, relationship, delete', async () => {
    const mk = async (name) => (await http('POST', '/api/configuration-items', { token: ctx.A.token, body: { name, type: 'server', status: 'active', properties: { a: 1 } } })).json;
    const ci1 = await mk(`ci1-${RUN}`);
    const ci2 = await mk(`ci2-${RUN}`);
    assert(ci1?.id && ci2?.id, 'two CIs created', [ci1, ci2]);
    const u = ok(await http('PUT', `/api/configuration-items/${ci1.id}`, { token: ctx.A.token, body: { status: 'maintenance' } }), 200, 'update CI');
    assert(u.json.status === 'maintenance', 'CI updated', u.json);
    const rel = ok(await http('POST', '/api/relationships', { token: ctx.A.token, body: { source_id: ci1.id, target_id: ci2.id, relationship_type: 'depends_on' } }), 201, 'relationship');
    const rels = ok(await http('GET', `/api/configuration-items/${ci1.id}/relationships`, { token: ctx.A.token }), 200, 'relationships');
    assert(JSON.stringify(rels.json).includes(ci2.id), 'relationship is returned');
    ok(await http('GET', '/api/cmdb/statistics', { token: ctx.A.token }), 200, 'statistics');
    ok(await http('DELETE', `/api/configuration-items/${ci1.id}`, { token: ctx.A.token }), 400, 'a CI with relationships cannot be deleted');
    ok(await http('DELETE', `/api/relationships/${rel.json.id}`, { token: ctx.A.token }), 200, 'delete relationship');
    ok(await http('DELETE', `/api/configuration-items/${ci1.id}`, { token: ctx.A.token }), 200, 'delete CI 1');
    ok(await http('DELETE', `/api/configuration-items/${ci2.id}`, { token: ctx.A.token }), 200, 'delete CI 2');
    ok(await http('GET', `/api/configuration-items/${ci1.id}`, { token: ctx.A.token }), 404, 'CI gone');
  });

  // -------------------------------------------------------------------------------------------------------
  group('reports');
  await step('reports: save + run, list, execute, update', async () => {
    const r = ok(await http('POST', '/api/reports/custom', { token: ctx.A.token, body: { reportName: `Smoke report ${RUN}`, description: 'd', columns: ['id', 'title', 'status', 'priority'], filters: {}, sortBy: 'created_at', sortOrder: 'DESC', limit: 50 } }), 200, 'create+run');
    ctx.report = data(r).report_id;
    assert(ctx.report && Array.isArray(data(r).results) && data(r).total_records >= 1, 'report saved and ran', data(r));
    const saved = data(ok(await http('GET', '/api/reports/saved', { token: ctx.A.token }), 200, 'saved list'));
    assert(saved.reports.some((x) => x.id === ctx.report), 'saved report listed');
    const ex = ok(await http('POST', `/api/reports/saved/${ctx.report}/execute`, { token: ctx.A.token, body: {} }), 200, 'execute');
    assert(Array.isArray(data(ex).results), 'execute returns rows', data(ex));
    const u = ok(await http('PUT', `/api/reports/saved/${ctx.report}`, { token: ctx.A.token, body: { name: `Smoke report ${RUN} v2` } }), 200, 'update');
    assert(data(u).name.endsWith('v2'), 'renamed');
    ok(await http('POST', '/api/reports/custom', { token: ctx.A.token, body: { columns: ['id'] } }), 400, 'report needs a name');
    ok(await http('GET', '/api/reports/dashboard', { token: ctx.A.token }), 200, 'reports dashboard');
  });
  await step('reports: share link -> PUBLIC shared report works without a token, revocable', async () => {
    const s = ok(await http('POST', `/api/reports/saved/${ctx.report}/share`, { token: ctx.A.token, body: { share_type: 'link', permissions: 'view', expires_in_days: 7 } }), 200, 'share');
    const share = data(s).shares[0];
    assert(share.access_token && share.id, 'share link issued', data(s));
    const pub = ok(await http('GET', `/api/reports/shared/${share.access_token}`), 200, 'public shared report (no auth)');
    assert(data(pub).name || data(pub).report_name, 'public report metadata', pub.json);
    const run = ok(await http('POST', `/api/reports/shared/${share.access_token}/execute`, { body: {} }), 200, 'public execute');
    assert(Array.isArray(data(run).results), 'public execute returns rows', data(run));
    const shares = data(ok(await http('GET', `/api/reports/saved/${ctx.report}/shares`, { token: ctx.A.token }), 200, 'list shares'));
    assert(shares.shares.length >= 1, 'share listed');
    ok(await http('GET', '/api/reports/shared/not-a-real-token'), [404, 403, 410], 'unknown token');
    ok(await http('DELETE', `/api/reports/saved/${ctx.report}/shares/${share.id}`, { token: ctx.A.token }), 200, 'revoke');
    ok(await http('GET', `/api/reports/shared/${share.access_token}`), [404, 403, 410], 'revoked link no longer works');
  });
  await step('reports: CSV export has quoted cells and a safe file name', async () => {
    const csv = ok(await http('GET', `/api/reports/export/${ctx.report}?format=csv`, { token: ctx.A.token, raw: true }), 200, 'export csv');
    assert((csv.headers.get('content-type') || '').includes('text/csv'), 'text/csv', csv.headers.get('content-type'));
    assert(/filename="[A-Za-z0-9._-]+\.csv"/.test(csv.headers.get('content-disposition') || ''), 'sanitised filename', csv.headers.get('content-disposition'));
    assert(csv.text.split('\n')[0].includes('id') && csv.text.includes('"'), 'header + quoted rows', csv.text.slice(0, 200));
  });
  await step('reports: delete', async () => {
    ok(await http('DELETE', `/api/reports/saved/${ctx.report}`, { token: ctx.A.token }), 200, 'delete');
    ok(await http('GET', `/api/reports/saved/${ctx.report}`, { token: ctx.A.token }), 404, 'gone');
  });

  // -------------------------------------------------------------------------------------------------------
  group('dashboards');
  await step('dashboards: create, get, update, favorite, clone, delete', async () => {
    const d = data(ok(await http('POST', '/api/dashboards', { token: ctx.A.token, body: { name: `Smoke dash ${RUN}`, panels: [{ id: 'p1', type: 'stat', title: 'Tickets' }], tags: ['a', 'b'], time_range: '30d' } }), 201, 'create'));
    assert(Array.isArray(d.panels) && d.tags.length === 2, 'panels + tags persisted', d);
    ok(await http('GET', `/api/dashboards/${d.id}`, { token: ctx.A.token }), 200, 'get');
    const list = data(ok(await http('GET', '/api/dashboards', { token: ctx.A.token }), 200, 'list'));
    assert(list.some((x) => x.id === d.id), 'listed');
    const u = data(ok(await http('PUT', `/api/dashboards/${d.id}`, { token: ctx.A.token, body: { name: `Smoke dash ${RUN} v2`, panels: [] } }), 200, 'update'));
    assert(u.name.endsWith('v2'), 'updated');
    const fav = ok(await http('POST', `/api/dashboards/${d.id}/favorite`, { token: ctx.A.token, body: {} }), 200, 'favorite');
    assert(fav.json.is_favorite === true, 'favorited', fav.json);
    const clone = data(ok(await http('POST', `/api/dashboards/${d.id}/clone`, { token: ctx.A.token, body: {} }), 201, 'clone'));
    ok(await http('POST', '/api/dashboards', { token: ctx.A.token, body: { name: '  ' } }), 400, 'name required');
    ok(await http('DELETE', `/api/dashboards/${clone.id}`, { token: ctx.A.token }), 200, 'delete clone');
    ok(await http('DELETE', `/api/dashboards/${d.id}`, { token: ctx.A.token }), 200, 'delete');
    ok(await http('GET', `/api/dashboards/${d.id}`, { token: ctx.A.token }), 404, 'gone');
    ok(await http('GET', '/api/dashboards/templates/list', { token: ctx.A.token }), 200, 'templates');
  });

  // -------------------------------------------------------------------------------------------------------
  group('search');
  await step('global search finds tickets / knowledge base through the gateway (Meilisearch or PostgreSQL fallback)', async () => {
    const r = ok(await http('GET', `/api/search?q=${encodeURIComponent(`Smoke ticket ${RUN}`)}&entityType=tickets`, { token: ctx.A.token }), 200, 'search tickets');
    assert(r.json.results.some((x) => x.id === ctx.ticket.id), 'ticket found by title', r.json);
    const kb = ok(await http('GET', '/api/search?q=zebracorn&entityType=knowledge_base', { token: ctx.A.token }), 200, 'search kb');
    assert(kb.json.results.some((x) => x.id === ctx.kb.id), 'article found by content', kb.json);
    const all = ok(await http('GET', `/api/search?q=${RUN}&entityType=all`, { token: ctx.A.token }), 200, 'search all');
    assert(all.json.total >= 2, 'cross-entity search', all.json.total);
    ok(await http('GET', '/api/search?q=x', { token: ctx.A.token }), 400, 'entityType is required');
  });

  // -------------------------------------------------------------------------------------------------------
  group('tenant');
  const inviteToken = (r) => /#token=([A-Za-z0-9_-]+)/.exec(r.json?.data?.delivery?.invite_link || '')?.[1];
  await step('members: invite -> accept (existing + new account), list, change role, remove, validation', async () => {
    const email = `member-${RUN}@smoke.flowticket.local`;
    // an existing account that belongs to another tenant (B) - it is invited into tenant A
    const uid = await fixtureUser({ email, name: 'Smoke Member', tenantId: ctx.tenantB, role: 'viewer' });
    const inv = await http('POST', '/api/tenant/invite', { token: ctx.A.token, body: { email, role: 'agent' } });
    ok(inv, [200, 201], 'invite existing');
    assert(inv.json.data.existing_user === true, 'invitation knows the account exists', inv.json);
    const tok = inviteToken(inv);
    if (tok) {
      // invitation flow: the invitee accepts through the public auth endpoints (dev: no mail server, so the link is returned)
      const info = ok(await http('POST', '/api/auth/invite/info', { body: { token: tok } }), 200, 'invite info');
      assert(info.json.data.account_exists === true && info.json.data.role === 'agent', 'invite info', info.json);
      ok(await http('POST', '/api/auth/invite/accept', { body: { token: tok } }), 401, 'existing account must sign in to accept');
      const invitee = await login(email, PASSWORD);
      ok(await http('POST', '/api/auth/invite/accept', { token: invitee.token, body: { token: tok } }), 200, 'accept while signed in');
      ok(await http('POST', '/api/auth/invite/accept', { token: invitee.token, body: { token: tok } }), 400, 'invitation is single use');
    }
    ok(await http('POST', '/api/tenant/invite', { token: ctx.A.token, body: { email, role: 'agent' } }), 409, 'already a member');
    const newEmail = `new-${RUN}@smoke.flowticket.local`;
    const unk = await http('POST', '/api/tenant/invite', { token: ctx.A.token, body: { email: newEmail, role: 'viewer' } });
    ok(unk, [200, 201], 'invite unknown');
    assert(unk.json.data.existing_user === false, 'unknown e-mail gets an invitation record', unk.json);
    const newTok = inviteToken(unk);
    if (newTok) {
      ok(await http('POST', '/api/auth/invite/accept', { body: { token: newTok, name: 'Smoke Newcomer', password: 'short' } }), 400, 'weak password rejected');
      const acc = ok(await http('POST', '/api/auth/invite/accept', { body: { token: newTok, name: 'Smoke Newcomer', password: PASSWORD } }), 201, 'accept as new account');
      assert(acc.json.data.created_account === true, 'account created from the invitation', acc.json);
      const nu = await login(newEmail, PASSWORD);
      assert(nu.user.role === 'viewer' && nu.tenantId === ctx.A.tenantId, 'new user is a viewer of the inviting tenant', nu.user);
      ok(await http('GET', '/api/users', { token: nu.token }), 403, 'viewer cannot list users');
    }
    ok(await http('POST', '/api/tenant/invite', { token: ctx.A.token, body: { email: `x-${RUN}@smoke.flowticket.local`, role: 'god' } }), 400, 'invalid role');
    ok(await http('POST', '/api/tenant/invite', { token: ctx.A.token, body: { email: `y-${RUN}@smoke.flowticket.local`, role: 'global_admin' } }), 400, 'global_admin cannot be granted');
    const members = data(ok(await http('GET', '/api/tenant/members', { token: ctx.A.token }), 200, 'members'));
    if (!tok) assert(members.members.some((m) => m.id === uid && m.role === 'agent'), 'member listed as agent', members);
    const memberRow = members.members.find((m) => m.id === uid);
    assert(!tok || memberRow?.role === 'agent', 'accepted invitee is listed as agent', members);
    ok(await http('PUT', `/api/tenant/members/${uid}/role`, { token: ctx.A.token, body: { role: 'viewer' } }), 200, 'role change');
    const m2 = data(ok(await http('GET', '/api/tenant/members', { token: ctx.A.token }), 200, 'members'));
    assert(m2.members.find((m) => m.id === uid)?.role === 'viewer', 'role is now viewer');
    ok(await http('GET', '/api/tenant/invitations', { token: ctx.A.token }), 200, 'invitations');
    ok(await http('DELETE', `/api/tenant/members/${uid}`, { token: ctx.A.token }), 200, 'remove member');
    const m3 = data(ok(await http('GET', '/api/tenant/members', { token: ctx.A.token }), 200, 'members'));
    assert(!m3.members.some((m) => m.id === uid), 'member removed');
    // a viewer cannot administer
    const viewerEmail = `viewer-${RUN}@smoke.flowticket.local`;
    await fixtureUser({ email: viewerEmail, name: 'Smoke Viewer', tenantId: ctx.A.tenantId, role: 'viewer' });
    const v = await login(viewerEmail, PASSWORD);
    ok(await http('POST', '/api/tenant/invite', { token: v.token, body: { email: `z-${RUN}@smoke.flowticket.local` } }), 403, 'viewer cannot invite');
    ok(await http('GET', '/api/users', { token: v.token }), 403, 'viewer cannot list users');
  });
  await step('tenant security settings: GET defaults, PUT, GET reflects, validation', async () => {
    ok(await http('GET', '/api/tenant/security', { token: ctx.A.token }), 200, 'get');
    const put = ok(await http('PUT', '/api/tenant/security', { token: ctx.A.token, body: { two_factor_required: false, session_timeout_minutes: 240, audit_log_retention_days: 60 } }), 200, 'put');
    void put;
    const g = data(ok(await http('GET', '/api/tenant/security', { token: ctx.A.token }), 200, 'get again'));
    assert(g.session_timeout_minutes === 240 && g.audit_log_retention_days === 60 && g.is_default === false, 'settings persisted', g);
    ok(await http('PUT', '/api/tenant/security', { token: ctx.A.token, body: { session_timeout_minutes: 'forever' } }), 400, 'invalid value');
  });
  await step('audit logs: {logs,total} with the tenant changes above recorded', async () => {
    const r = data(ok(await http('GET', '/api/audit-logs', { token: ctx.A.token }), 200, 'audit logs'));
    assert(Array.isArray(r.logs) && typeof r.total === 'number', 'shape { logs, total }', Object.keys(r));
    assert(r.total >= 1 && r.logs.length >= 1, 'at least one entry (the security-settings update)', r.total);
    assert(r.logs.every((l) => l.tenant_id === ctx.A.tenantId), 'only this tenant\'s entries');
  });
  await step('tenant usage / features / subscription endpoints answer', async () => {
    for (const p of ['/api/tenant', '/api/tenant/usage', '/api/tenant/features', '/api/tenant/subscription', '/api/tenant/stats']) {
      ok(await http('GET', p, { token: ctx.A.token }), 200, p);
    }
  });

  // -------------------------------------------------------------------------------------------------------
  group('notifications');
  await step('notifications: list, preferences GET/PUT, history, admin dashboard, rules, templates, analytics', async () => {
    const l = ok(await http('GET', '/api/notifications', { token: ctx.A.token }), 200, 'list');
    assert(Array.isArray(data(l).notifications), 'notifications array', l.json);
    ok(await http('GET', '/api/user/notifications/preferences', { token: ctx.A.token }), 200, 'preferences (before any save)');
    ok(await http('PUT', '/api/user/notifications/preferences', { token: ctx.A.token, body: { email_enabled: false, in_app_enabled: true } }), 200, 'save preferences');
    const p = data(ok(await http('GET', '/api/user/notifications/preferences', { token: ctx.A.token }), 200, 'preferences'));
    assert((p.preferences || p).email_enabled === false, 'preference persisted', p);
    ok(await http('GET', '/api/user/notifications/history', { token: ctx.A.token }), 200, 'history');
    ok(await http('GET', '/api/admin/notifications/dashboard', { token: ctx.A.token }), 200, 'admin dashboard');
    ok(await http('GET', '/api/rules', { token: ctx.A.token }), 200, 'rules');
    const tpl = data(ok(await http('GET', '/api/templates', { token: ctx.A.token }), 200, 'templates'));
    assert(tpl.templates !== undefined || Array.isArray(tpl), 'templates answer', tpl);
    ok(await http('GET', '/api/analytics/overview', { token: ctx.A.token }), 200, 'notification analytics');
  });

  await step('notifications: assigning a ticket notifies the assignee (in-app), who can read + dismiss it', async () => {
    const email = `notify-${RUN}@smoke.flowticket.local`;
    await fixtureUser({ email, name: 'Smoke Notified', tenantId: ctx.A.tenantId, role: 'agent' });
    const agent = await login(email, PASSWORD);
    const t = data(ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title: `notify ${RUN}`, description: 'x', category: 'General', priority: 'high', assignee_id: agent.user.id } }), 201, 'create assigned ticket'));
    let found = null;
    for (let i = 0; i < 20 && !found; i++) {
      const l = data(ok(await http('GET', '/api/notifications', { token: agent.token }), 200, 'agent notifications'));
      found = l.notifications.find((n) => n.source_entity_id === t.id);
      if (!found) await new Promise((r) => setTimeout(r, 250));
    }
    assert(found, 'assignee received a notification for the ticket');
    assert(found.notification_type && !/undefined|null/.test(`${found.title} ${found.message}`), 'notification text is well formed', found);
    ok(await http('PUT', `/api/notifications/${found.id}/read`, { token: agent.token, body: {} }), 200, 'mark read');
    const after = data(ok(await http('GET', '/api/notifications', { token: agent.token }), 200, 'list'));
    assert(after.notifications.find((n) => n.id === found.id)?.is_read === true && after.unread_count === 0, 'read state persisted', after);
    ok(await http('PUT', `/api/notifications/${found.id}/dismiss`, { token: agent.token, body: {} }), 200, 'dismiss');
    const other = data(ok(await http('GET', '/api/notifications', { token: ctx.A.token }), 200, 'admin notifications'));
    assert(!other.notifications.some((n) => n.id === found.id), 'other users do not see it');
    ok(await http('PUT', `/api/notifications/${found.id}/read`, { token: ctx.B.token, body: { userId: agent.user.id, tenantId: ctx.A.tenantId } }), [403, 404], 'tenant B cannot touch it');
    ok(await http('DELETE', `/api/tickets/${t.id}`, { token: ctx.A.token }), 200, 'cleanup ticket');
  });

  // -------------------------------------------------------------------------------------------------------
  group('integrations');
  await step('integrations: list reports not_configured/unavailable, status, test says not_configured', async () => {
    const l = ok(await http('GET', '/api/integrations', { token: ctx.A.token }), 200, 'list');
    assert(l.json.data.length >= 5, 'providers listed', l.json.data.map((i) => i.id));
    assert(l.json.data.every((i) => ['not_configured', 'unavailable'].includes(i.status)), 'nothing is connected on a fresh install', l.json.data.map((i) => [i.id, i.status]));
    const t = await http('POST', '/api/integrations/slack/test', { token: ctx.A.token, body: {} });
    ok(t, [404, 503], 'test slack');
    assert(t.json.status === 'not_configured', 'status: not_configured', t.json);
    const st = ok(await http('GET', '/api/integrations/slack/stats', { token: ctx.A.token }), 200, 'stats');
    assert(Array.isArray(data(st)), 'stats array', st.json);
    ok(await http('POST', '/api/integrations/nope/test', { token: ctx.A.token, body: {} }), [400, 404], 'unknown provider');
  });

  // -------------------------------------------------------------------------------------------------------
  group('files');
  await step('files: upload to a ticket, list, download identical bytes, delete', async () => {
    const content = `hello smoke ${RUN}\n`;
    const form = new FormData();
    form.append('files', new Blob([content], { type: 'text/plain' }), 'smoke.txt');
    form.append('ticketId', ctx.keepTicket);
    const up = ok(await http('POST', '/api/files/upload', { token: ctx.A.token, form }), 200, 'upload');
    assert(up.json.success === true && up.json.files?.length === 1, 'one file stored', up.json);
    const f = up.json.files[0];
    const list = ok(await http('GET', `/api/files/ticket/${ctx.keepTicket}`, { token: ctx.A.token }), 200, 'list for ticket');
    assert(list.json.files.some((x) => x.id === f.id), 'file listed on the ticket');
    const dl = ok(await http('GET', `/api/files/${f.id}/download`, { token: ctx.A.token, raw: true }), 200, 'download');
    assert(dl.text === content, 'downloaded bytes equal uploaded bytes', dl.text);
    ctx.file = f;
    const bad = new FormData();
    bad.append('files', new Blob(['MZ'], { type: 'application/x-msdownload' }), 'evil.exe');
    const rej = await http('POST', '/api/files/upload', { token: ctx.A.token, form: bad });
    assert(rej.status >= 400 || rej.json?.success === false, 'executable upload is rejected', rej.json);
    ok(await http('POST', '/api/files/upload', { token: ctx.A.token, form: new FormData() }), 400, 'no file');
    ok(await http('DELETE', `/api/files/${f.id}`, { token: ctx.A.token }), 200, 'delete');
    ok(await http('GET', `/api/files/${f.id}/download`, { token: ctx.A.token, raw: true }), 404, 'deleted file is gone');
  });

  // -------------------------------------------------------------------------------------------------------
  group('workflows');
  await step('workflow: create, execute -> ticket status/priority/assignee/comment really change', async () => {
    const agent = (await db.query("SELECT u.id FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = $1 AND m.role IN ('agent','tenant_admin') AND u.is_active ORDER BY u.created_at LIMIT 1", [ctx.A.tenantId])).rows[0].id;
    const node = (id, i, config) => ({ id, type: 'action', position: { x: i * 120, y: 0 }, data: { config: { actionType: config.t, config: config.c } } });
    const def = {
      triggerType: 'manual',
      nodes: [
        { id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { config: { triggerType: 'manual' } } },
        node('a1', 1, { t: 'set_status', c: { status: 'in_progress' } }),
        node('a2', 2, { t: 'set_priority', c: { priority: 'critical' } }),
        node('a3', 3, { t: 'assign', c: { assigneeId: agent } }),
        node('a4', 4, { t: 'add_comment', c: { comment: `workflow ran ${RUN}` } })
      ],
      edges: [['t', 'a1'], ['a1', 'a2'], ['a2', 'a3'], ['a3', 'a4']].map(([s, t], i) => ({ id: `e${i}`, source: s, target: t }))
    };
    const wf = data(ok(await http('POST', '/api/workflows', { token: ctx.A.token, body: { name: `Smoke WF ${RUN}`, description: 'smoke', status: 'active', tags: ['smoke'], definition: def } }), 201, 'create workflow'));
    ctx.wf = wf;
    const t = data(ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title: `wf target ${RUN}`, description: 'x', category: 'General', priority: 'low' } }), 201, 'create ticket'));
    const run = ok(await http('POST', `/api/workflows/${wf.id}/execute`, { token: ctx.A.token, body: { context: { ticket: { id: t.id } } } }), 200, 'execute');
    assert(data(run).success === true && data(run).executionId, 'execution reported success', data(run));
    const after = data(ok(await http('GET', `/api/tickets/${t.id}`, { token: ctx.A.token }), 200, 'ticket'));
    assert(after.status === 'in_progress', 'status action applied', after.status);
    assert(after.priority === 'critical', 'priority action applied', after.priority);
    assert(after.assigned_to === agent, 'assign action applied', after.assigned_to);
    const comments = data(ok(await http('GET', `/api/tickets/${t.id}/comments`, { token: ctx.A.token }), 200, 'comments'));
    assert(comments.some((c) => c.content === `workflow ran ${RUN}`), 'comment action applied');
    const hist = ok(await http('GET', `/api/workflows/${wf.id}/executions`, { token: ctx.A.token }), 200, 'execution history');
    assert(JSON.stringify(hist.json).includes(data(run).executionId), 'execution is in the history');
    ok(await http('POST', `/api/workflows/${wf.id}/execute`, { token: ctx.A.token, body: { context: { ticket: { id: 'TICK-NOT-MINE' } } } }), [400, 404, 500], 'execute against a missing ticket fails');
    ctx.wfTicket = t.id;
  });
  await step('workflow: unknown action fails (and is recorded as failed)', async () => {
    const def = { triggerType: 'manual', nodes: [
      { id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { config: { triggerType: 'manual' } } },
      { id: 'a1', type: 'action', position: { x: 100, y: 0 }, data: { config: { actionType: 'do_magic', config: {} } } }
    ], edges: [{ id: 'e0', source: 't', target: 'a1' }] };
    const wf = data(ok(await http('POST', '/api/workflows', { token: ctx.A.token, body: { name: `Smoke bad WF ${RUN}`, status: 'active', definition: def } }), 201, 'create'));
    const run = await http('POST', `/api/workflows/${wf.id}/execute`, { token: ctx.A.token, body: { context: { ticket: { id: ctx.wfTicket } } } });
    assert(run.status >= 400, `unknown action must fail (HTTP ${run.status})`, run.json);
    assert(/unknown action/i.test(JSON.stringify(run.json)), 'error names the problem', run.json);
    ok(await http('DELETE', `/api/workflows/${wf.id}`, { token: ctx.A.token }), 200, 'delete bad workflow');
  });
  await step('workflow: list / get / update / delete + triggers & templates answer', async () => {
    const list = data(ok(await http('GET', '/api/workflows', { token: ctx.A.token }), 200, 'list'));
    assert((list.workflows || list).some((w) => w.id === ctx.wf.id), 'listed');
    ok(await http('GET', `/api/workflows/${ctx.wf.id}`, { token: ctx.A.token }), 200, 'get');
    ok(await http('PUT', `/api/workflows/${ctx.wf.id}`, { token: ctx.A.token, body: { name: `Smoke WF ${RUN} v2`, description: 'edited' } }), 200, 'update');
    ok(await http('GET', '/api/workflow-templates', { token: ctx.A.token }), 200, 'templates');
    ok(await http('DELETE', `/api/workflows/${ctx.wf.id}`, { token: ctx.A.token }), 200, 'delete');
    ok(await http('DELETE', `/api/tickets/${ctx.wfTicket}`, { token: ctx.A.token }), 200, 'cleanup ticket');
  });

  // -------------------------------------------------------------------------------------------------------
  group('analytics');
  await step('analytics dashboard / advanced analytics answer', async () => {
    const d = data(ok(await http('GET', '/api/analytics/dashboard', { token: ctx.A.token }), 200, 'analytics dashboard'));
    assert(Array.isArray(d.byStatus) && Array.isArray(d.byPriority), 'byStatus/byPriority', d);
    const adv = data(ok(await http('GET', '/api/analytics/dashboard?range=7d', { token: ctx.A.token }), 200, 'advanced dashboard (?range=)'));
    assert(adv.tickets && adv.sla && adv.performance && Array.isArray(adv.trends), 'advanced dashboard shape', Object.keys(adv));
    const chart = data(ok(await http('POST', '/api/analytics/chart', { token: ctx.A.token, body: { chart_type: 'line', metrics: ['tickets'], time_range: '30d' } }), 200, 'chart'));
    assert(Array.isArray(chart.data.datasets), 'chart datasets', chart);
    ok(await http('POST', '/api/analytics/chart', { token: ctx.A.token, body: { chart_type: 'line', metrics: ['nonsense'] } }), 400, 'unknown metric');
    const an = data(ok(await http('GET', '/api/analytics/anomalies?metric=tickets', { token: ctx.A.token }), 200, 'anomalies'));
    assert(Array.isArray(an.anomalies), 'anomalies array', an);
    ok(await http('POST', '/api/analytics/report', { token: ctx.A.token, body: { report_type: 'sla', time_range: {} } }), 200, 'sla report');
    ok(await http('POST', '/api/analytics/report', { token: ctx.A.token, body: { report_type: 'financial', time_range: {} } }), 501, 'unimplemented report type is a clean 501');
  });
  await step('ops center (IOC): health score + dashboard + anomalies', async () => {
    const h = data(ok(await http('GET', '/api/ops/health-score', { token: ctx.A.token }), 200, 'health score'));
    assert(typeof h.overall === 'number', 'overall score', h);
    ok(await http('GET', '/api/ops/dashboard', { token: ctx.A.token }), 200, 'ops dashboard');
    ok(await http('GET', '/api/ops/anomalies', { token: ctx.A.token }), 200, 'anomalies');
  });
  await step('security center (zero-trust): events + dashboard (admin only)', async () => {
    const ev = ok(await http('GET', '/api/security/events', { token: ctx.A.token }), 200, 'events');
    assert(Array.isArray(ev.json.events) && typeof ev.json.count === 'number', 'events + count', ev.json);
    const dash = ok(await http('GET', '/api/security/dashboard', { token: ctx.A.token }), 200, 'dashboard');
    assert(dash.json.dashboard?.security_score !== undefined, 'security score present', dash.json);
    const viewerEmail = `viewer2-${RUN}@smoke.flowticket.local`;
    await fixtureUser({ email: viewerEmail, name: 'Smoke Viewer 2', tenantId: ctx.A.tenantId, role: 'viewer' });
    const v = await login(viewerEmail, PASSWORD);
    ok(await http('GET', '/api/security/events', { token: v.token }), [401, 403], 'viewer cannot read security events');
  });

  // -------------------------------------------------------------------------------------------------------
  group('isolation');
  await step('tenant B cannot read tenant A\'s ticket / comments / bulk data', async () => {
    const tk = data(ok(await http('POST', '/api/tickets', { token: ctx.A.token, body: { title: `A-private ${RUN}`, description: 'secret', category: 'General' } }), 201, 'A creates ticket'));
    ctx.aTicket = tk.id;
    ok(await http('POST', `/api/tickets/${tk.id}/comments`, { token: ctx.A.token, body: { content: 'A secret comment' } }), 201, 'A comments');
    ok(await http('GET', `/api/tickets/${tk.id}`, { token: ctx.B.token }), 404, 'B GET ticket');
    ok(await http('GET', `/api/tickets/${tk.id}/comments`, { token: ctx.B.token }), [404, 403, 200], 'B GET comments');
    const comments = await http('GET', `/api/tickets/${tk.id}/comments`, { token: ctx.B.token });
    assert(!JSON.stringify(comments.json).includes('A secret comment'), 'B cannot read A\'s comments', comments.json);
    ok(await http('PUT', `/api/tickets/${tk.id}`, { token: ctx.B.token, body: { title: 'hacked' } }), 404, 'B PUT ticket');
    ok(await http('POST', `/api/tickets/${tk.id}/comments`, { token: ctx.B.token, body: { content: 'intrusion' } }), [404, 403], 'B comment on A ticket');
    ok(await http('DELETE', `/api/tickets/${tk.id}`, { token: ctx.B.token }), 404, 'B DELETE ticket');
    const bulk = ok(await http('PUT', '/api/tickets/bulk/update', { token: ctx.B.token, body: { ticketIds: [tk.id], updates: { status: 'closed' } } }), [200, 404], 'B bulk update');
    void bulk;
    const bExport = await http('POST', '/api/tickets/bulk/export', { token: ctx.B.token, body: { ticketIds: [tk.id] }, raw: true });
    assert(bExport.status === 404 || !bExport.text.includes('A-private'), 'B cannot export A\'s ticket', bExport.text.slice(0, 200));
    const bList = data(ok(await http('GET', '/api/tickets?limit=100', { token: ctx.B.token }), 200, 'B list'));
    assert(!bList.tickets.some((t) => t.id === tk.id), 'A\'s ticket is not in B\'s list');
    const spoof = data(ok(await http('GET', '/api/tickets?limit=100', { token: ctx.B.token, tenant: ctx.A.tenantId }), [200, 400, 403], 'B with spoofed x-tenant-id'));
    assert(!JSON.stringify(spoof).includes(tk.id), 'a spoofed x-tenant-id header does not expose A\'s tickets');
    const still = data(ok(await http('GET', `/api/tickets/${tk.id}`, { token: ctx.A.token }), 200, 'A still sees it'));
    assert(still.title === `A-private ${RUN}` && still.status === 'open', 'A\'s ticket untouched by B\'s attempts', still);
  });
  await step('tenant B cannot read tenant A\'s users / members / knowledge base', async () => {
    ok(await http('GET', `/api/users/${ctx.A.user.id}`, { token: ctx.B.token }), [403, 404], 'B GET A\'s user');
    const users = data(ok(await http('GET', '/api/users', { token: ctx.B.token }), 200, 'B list users'));
    assert(!JSON.stringify(users).includes(ctx.A.user.email), 'A\'s users are not in B\'s user list');
    const mem = data(ok(await http('GET', '/api/tenant/members', { token: ctx.B.token }), 200, 'B members'));
    assert(!JSON.stringify(mem).includes(ctx.A.user.email), 'A\'s members are not in B\'s member list');
    ok(await http('PUT', `/api/tenant/members/${ctx.A.user.id}/role`, { token: ctx.B.token, body: { role: 'viewer' } }), [403, 404], 'B changes A\'s member role');
    ok(await http('DELETE', `/api/tenant/members/${ctx.A.user.id}`, { token: ctx.B.token }), [403, 404], 'B removes A\'s member');
    const kb = data(ok(await http('POST', '/api/kb/articles', { token: ctx.A.token, body: { title: `A-kb ${RUN}`, content: 'confidential', status: 'published' } }), 201, 'A kb'));
    ok(await http('GET', `/api/kb/articles/${kb.id}`, { token: ctx.B.token }), 404, 'B GET A\'s article');
    ok(await http('PUT', `/api/kb/articles/${kb.id}`, { token: ctx.B.token, body: { title: 'x', content: 'y' } }), 404, 'B PUT A\'s article');
    ok(await http('DELETE', `/api/kb/articles/${kb.id}`, { token: ctx.B.token }), 404, 'B DELETE A\'s article');
    const bkb = data(ok(await http('GET', '/api/kb/articles', { token: ctx.B.token }), 200, 'B list kb'));
    assert(!JSON.stringify(bkb).includes(kb.id), 'A\'s article not in B\'s list');
    const s = await http('GET', `/api/kb/search?q=confidential`, { token: ctx.B.token });
    assert(!JSON.stringify(s.json).includes(kb.id), 'A\'s article not in B\'s KB search');
    ok(await http('DELETE', `/api/kb/articles/${kb.id}`, { token: ctx.A.token }), 200, 'cleanup');
  });
  await step('tenant B cannot reach A\'s boards / SLA / assets / reports / dashboards / workflows / files / search', async () => {
    const board = data(ok(await http('POST', '/api/boards', { token: ctx.A.token, body: { name: `A-board ${RUN}` } }), 201, 'A board'));
    ok(await http('GET', `/api/boards/${board.id}`, { token: ctx.B.token }), 404, 'B GET A board');
    ok(await http('DELETE', `/api/boards/${board.id}`, { token: ctx.B.token }), 404, 'B DELETE A board');
    ok(await http('DELETE', `/api/boards/${board.id}`, { token: ctx.A.token }), 200, 'cleanup board');

    const sla = data(ok(await http('POST', '/api/sla/policies', { token: ctx.A.token, body: { name: `A-sla ${RUN}`, first_response_time: 10, response_time: 20, resolution_time: 30 } }), 201, 'A sla'));
    ok(await http('GET', `/api/sla/policies/${sla.id}`, { token: ctx.B.token }), 404, 'B GET A sla');
    ok(await http('PUT', `/api/sla/policies/${sla.id}`, { token: ctx.B.token, body: { name: 'hax' } }), 404, 'B PUT A sla');
    ok(await http('DELETE', `/api/sla/policies/${sla.id}`, { token: ctx.B.token }), 404, 'B DELETE A sla');
    ok(await http('DELETE', `/api/sla/policies/${sla.id}`, { token: ctx.A.token }), 200, 'cleanup sla');

    const asset = data(ok(await http('POST', '/api/cmdb/v2/assets', { token: ctx.A.token, body: { name: `A-asset ${RUN}`, category: 'server' } }), 201, 'A asset'));
    ok(await http('GET', `/api/cmdb/v2/assets/${asset.id}`, { token: ctx.B.token }), 404, 'B GET A asset');
    ok(await http('DELETE', `/api/cmdb/v2/assets/${asset.id}`, { token: ctx.B.token }), 404, 'B DELETE A asset');
    ok(await http('DELETE', `/api/cmdb/v2/assets/${asset.id}`, { token: ctx.A.token }), 200, 'cleanup asset');

    const rep = data(ok(await http('POST', '/api/reports/custom', { token: ctx.A.token, body: { reportName: `A-report ${RUN}`, columns: ['id', 'title'] } }), 200, 'A report')).report_id;
    ok(await http('GET', `/api/reports/saved/${rep}`, { token: ctx.B.token }), 404, 'B GET A report');
    ok(await http('POST', `/api/reports/saved/${rep}/execute`, { token: ctx.B.token, body: {} }), 404, 'B execute A report');
    ok(await http('POST', `/api/reports/saved/${rep}/share`, { token: ctx.B.token, body: { share_type: 'link' } }), 404, 'B share A report');
    ok(await http('DELETE', `/api/reports/saved/${rep}`, { token: ctx.B.token }), 404, 'B DELETE A report');
    ok(await http('DELETE', `/api/reports/saved/${rep}`, { token: ctx.A.token }), 200, 'cleanup report');

    const dash = data(ok(await http('POST', '/api/dashboards', { token: ctx.A.token, body: { name: `A-dash ${RUN}` } }), 201, 'A dash'));
    ok(await http('GET', `/api/dashboards/${dash.id}`, { token: ctx.B.token }), 404, 'B GET A dash');
    ok(await http('DELETE', `/api/dashboards/${dash.id}`, { token: ctx.B.token }), 404, 'B DELETE A dash');
    ok(await http('DELETE', `/api/dashboards/${dash.id}`, { token: ctx.A.token }), 200, 'cleanup dash');

    const def = { nodes: [{ id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { config: { triggerType: 'manual' } } }], edges: [] };
    const wf = data(ok(await http('POST', '/api/workflows', { token: ctx.A.token, body: { name: `A-wf ${RUN}`, status: 'draft', definition: def } }), 201, 'A wf'));
    ok(await http('GET', `/api/workflows/${wf.id}`, { token: ctx.B.token }), 404, 'B GET A wf');
    const bRun = await http('POST', `/api/workflows/${wf.id}/execute`, { token: ctx.B.token, body: {} });
    assert(bRun.status >= 400, 'B cannot execute A\'s workflow', bRun.json);
    const bWfAgainstA = await http('POST', `/api/workflows/${wf.id}/execute`, { token: ctx.B.token, body: { context: { ticket: { id: ctx.aTicket } } } });
    assert(bWfAgainstA.status >= 400, 'B cannot run a workflow against A\'s ticket', bWfAgainstA.json);
    ok(await http('DELETE', `/api/workflows/${wf.id}`, { token: ctx.B.token }), 404, 'B DELETE A wf');
    ok(await http('DELETE', `/api/workflows/${wf.id}`, { token: ctx.A.token }), 200, 'cleanup wf');

    const form = new FormData();
    form.append('files', new Blob(['private'], { type: 'text/plain' }), 'private.txt');
    form.append('ticketId', ctx.aTicket);
    const up = ok(await http('POST', '/api/files/upload', { token: ctx.A.token, form }), 200, 'A upload').json.files[0];
    ok(await http('GET', `/api/files/${up.id}/download`, { token: ctx.B.token, raw: true }), [403, 404], 'B download A file');
    ok(await http('DELETE', `/api/files/${up.id}`, { token: ctx.B.token }), [403, 404], 'B delete A file');
    const bFiles = await http('GET', `/api/files/ticket/${ctx.aTicket}`, { token: ctx.B.token });
    assert(!JSON.stringify(bFiles.json).includes(up.id), 'B cannot list A\'s ticket files', bFiles.json);
    ok(await http('DELETE', `/api/files/${up.id}`, { token: ctx.A.token }), 200, 'cleanup file');

    const s = ok(await http('GET', `/api/search?q=${encodeURIComponent(`A-private ${RUN}`)}&entityType=all`, { token: ctx.B.token }), 200, 'B search');
    assert(!JSON.stringify(s.json).includes(ctx.aTicket), 'A\'s ticket is not searchable by B', s.json);
    const aud = data(ok(await http('GET', '/api/audit-logs', { token: ctx.B.token }), 200, 'B audit logs'));
    assert(aud.logs.every((l) => l.tenant_id === ctx.tenantB), 'B only sees its own audit entries');
    ok(await http('DELETE', `/api/tickets/${ctx.aTicket}`, { token: ctx.A.token }), 200, 'cleanup ticket');
  });
  await step('tenant B (tenant admin) cannot use platform-admin endpoints', async () => {
    ok(await http('GET', '/api/tenant/all', { token: ctx.B.token }), [403, 401], 'B list all tenants');
    ok(await http('POST', '/api/tenant', { token: ctx.B.token, body: { name: 'x', domain: `x-${RUN}.local` } }), 403, 'B create tenant');
    ok(await http('PUT', '/api/tenant/subscription', { token: ctx.B.token, body: { plan_id: 'enterprise' } }), 403, 'B change plan');
    const spoof = await http('GET', '/api/tenant', { token: ctx.B.token, tenant: ctx.A.tenantId });
    assert(spoof.status === 403 || !JSON.stringify(spoof.json).includes(ctx.A.tenantId), 'x-tenant-id header cannot switch a normal user to another tenant', spoof.json);
    const own = ok(await http('GET', '/api/tenant', { token: ctx.B.token, tenant: ctx.tenantB }), 200, 'B reads its own tenant');
    assert(JSON.stringify(own.json).includes(ctx.tenantB), 'B gets its own tenant', own.json);
  });

  await step('final: every service is still healthy after the run', async () => {
    const reg = (await import('../../shared/service-registry.cjs')).default;
    const bad = [];
    for (const s of reg.SERVICES) {
      const port = reg.servicePort ? reg.servicePort(s.key, env) : s.port;
      try { const r = await fetch(`http://localhost:${port}/health`, { signal: AbortSignal.timeout(3000) }); if (r.status !== 200) bad.push(`${s.name}:${r.status}`); }
      catch { bad.push(`${s.name}:down`); }
    }
    assert(bad.length === 0, `services unhealthy after the run: ${bad.join(', ')}`);
  });
}

// ---------------------------------------------------------------------------------------------------------
async function cleanup() {
  if (!CLEANUP) {
    if (created.users.length || created.tenants.length) {
      console.log(`\nFixtures left in the database: ${created.users.length} users, ${created.tenants.length} tenants (smoke-*@smoke.flowticket.local). Re-run with --cleanup to remove them.`);
    }
    return;
  }
  try {
    for (const tid of created.tenants) await db.query('DELETE FROM tenants WHERE id = $1', [tid]);
    for (const uid of created.users) await db.query('DELETE FROM users WHERE id = $1', [uid]);
    console.log(`\nCleanup: removed ${created.users.length} fixture users and ${created.tenants.length} fixture tenants.`);
  } catch (e) {
    console.log(`\nCleanup incomplete (${e.message}); remove rows with e-mail like '%@smoke.flowticket.local' manually.`);
  }
}

function report() {
  const w = Math.max(...results.map((r) => r.group.length), 5);
  console.log('');
  for (const r of results) {
    const mark = r.status === 'PASS' ? 'PASS' : r.status === 'SKIP' ? 'skip' : 'FAIL';
    console.log(`${mark}  ${r.group.padEnd(w)}  ${r.name}  (${r.ms} ms)`);
    if (r.status !== 'PASS' && r.note) console.log(`      ${r.note.split('\n').join('\n      ')}`);
  }
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  const sk = results.filter((r) => r.status === 'SKIP').length;
  console.log(`\n${pass} passed, ${fail} failed, ${sk} skipped  (${results.length} steps)`);
  return fail;
}

let exitCode = 1;
try {
  await main();
} catch (e) {
  console.error('\nSmoke test aborted:', e);
}
const failures = report();
await cleanup();
await db.end().catch(() => {});
exitCode = failures === 0 && results.length > 0 ? 0 : 1;
process.exit(exitCode);
