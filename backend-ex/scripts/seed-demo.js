/**
 * Demo dataset for the "FlowTicket Demo" tenant. Called by `npm run seed -- --demo` (scripts/seed-data.js).
 * Re-runnable: ids are deterministic and every section upserts, timestamps are re-anchored to "now".
 */
import pg from 'pg';
import { loadEnv, pgConfig } from './lib/env.js';
import { TENANT_ID, GLOBEX_TENANT_ID, rng, section, DEMO_PASSWORD_DEFAULT } from './demo/lib.js';
import { seedPeople } from './demo/people.js';
import { seedSlaPolicies } from './demo/sla.js';
import { seedTickets, purgeSeededTickets } from './demo/tickets.js';
import { seedKnowledgeBase } from './demo/kb.js';
import { seedAttachments } from './demo/attachments.js';
import { seedCmdb } from './demo/cmdb.js';
import { seedWorkflows } from './demo/workflows.js';
import { seedBoards, seedCanned, seedNotifications, seedNotificationHistory, seedAudit, seedSecurity, seedAssignments } from './demo/ops.js';
import { seedDashboards, seedReports, seedSavedSearches, seedUsage, seedGlobex } from './demo/reporting.js';

export async function seedDemo({ log = console.log } = {}) {
  const env = loadEnv();
  const nodeEnv = (env.NODE_ENV || '').toLowerCase();
  if (nodeEnv === 'production' || !(nodeEnv === 'development' || nodeEnv === 'test' || env.ALLOW_DEMO_SEED === 'true')) {
    throw new Error(`Refusing to seed demo data: NODE_ENV is "${env.NODE_ENV || '(unset)'}" (development/test only).`);
  }
  const password = env.SEED_DEMO_PASSWORD || DEMO_PASSWORD_DEFAULT;
  const rounds = parseInt(env.BCRYPT_ROUNDS || '10', 10);
  const client = new pg.Client({ ...pgConfig(env), connectionTimeoutMillis: 5000 });
  await client.connect();
  const summary = {};
  try {
    const flag = await client.query("SELECT current_setting('flowticket.environment', true) AS env");
    if (flag.rows[0].env === 'production') throw new Error('Refusing to seed demo data: this database is flagged flowticket.environment = production.');
    const exists = (await client.query('SELECT 1 FROM tenants WHERE id = $1', [TENANT_ID])).rows[0];
    if (!exists) throw new Error('Demo tenant not found - run the base seed first (npm run seed).');
    const now = Date.now();
    const rnd = rng();
    await client.query('BEGIN');
    const purged = await purgeSeededTickets(client);
    if (purged) log(`  (replacing ${purged} tickets from a previous demo run)`);
    // Bulk loading: skip row triggers (ticket event notifications, status-history/updated_at triggers) - this script
    // writes the history itself. Restored automatically at COMMIT/ROLLBACK.
    await client.query('SET LOCAL session_replication_role = replica');

    const { users, teams } = await seedPeople(client, { password, rounds });
    log(`  ok   people: ${Object.keys(users).length} users, ${Object.keys(teams).length} teams`);
    const { policies, holidayDates } = await seedSlaPolicies(client, { users, now });
    log(`  ok   sla: ${policies.length} policies, ${holidayDates.length} holidays`);
    const ctx = { users, teams, rnd, now, policies, holidayDates, log };
    const t = await seedTickets(client, ctx);
    log(`  ok   tickets: ${JSON.stringify(t.counts)}`);
    ctx.tickets = t;
    ctx.password = password; ctx.rounds = rounds;
    const run = (name, fn) => section(client, log, name, () => fn(client, ctx));
    await run('knowledge base', seedKnowledgeBase);
    await run('attachments', seedAttachments);
    await run('cmdb', seedCmdb);
    await run('workflows', seedWorkflows);
    await run('boards', seedBoards);
    await run('canned responses', seedCanned);
    await run('notifications', seedNotifications);
    await run('notification history', seedNotificationHistory);
    await run('audit log', seedAudit);
    await run('security center', seedSecurity);
    await run('agent assignments', seedAssignments);
    await run('dashboards', seedDashboards);
    await run('reports', seedReports);
    await run('saved searches', seedSavedSearches);
    await run('tenant usage', seedUsage);
    await run('second tenant (Globex)', seedGlobex);

    // derived caches (analytics, report aggregates) would still show the pre-seed numbers until they expire
    for (const tbl of ['analytics_cache', 'reports_analytics_cache']) {
      await client.query(`DELETE FROM ${tbl} WHERE tenant_id = ANY($1::uuid[])`, [[TENANT_ID, GLOBEX_TENANT_ID]]).catch(() => {});
    }

    await client.query('COMMIT');
    return { users, ...summary };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await client.end().catch(() => {});
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = loadEnv();
  const nodeEnv = (env.NODE_ENV || '').toLowerCase();
  if (nodeEnv === 'production' || !(nodeEnv === 'development' || nodeEnv === 'test' || env.ALLOW_DEMO_SEED === 'true')) {
    console.error('Refusing to seed demo data outside development/test.'); process.exit(1);
  }
  seedDemo().then(() => console.log('done')).catch((e) => { console.error(e); process.exit(1); });
}
