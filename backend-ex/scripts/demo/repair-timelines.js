#!/usr/bin/env node
/**
 * One-off repair for demo databases seeded before the timeline fix in tickets.js (snapBusiness could date a comment,
 * activity or status change BEFORE the ticket was created, which also produced first responses before creation) and
 * for databases where a bulk update touched `updated_at` of finished tickets.
 *
 *   node scripts/demo/repair-timelines.js           # fixes the demo tenant (development / test only)
 *
 * Idempotent: only rows that are still wrong are changed. Row triggers are skipped for the session so `updated_at`
 * is not bumped by the repair itself. After running it, sla-service re-evaluates first responses on its next pass
 * (it does so at start-up and every 5 minutes), so `first_response_at` and `sla_metrics` follow.
 */
import pg from 'pg';
import { loadEnv, pgConfig } from '../lib/env.js';
import { TENANT_ID } from './lib.js';

const env = loadEnv();
const nodeEnv = (env.NODE_ENV || '').toLowerCase();
if (nodeEnv === 'production' || !(nodeEnv === 'development' || nodeEnv === 'test' || env.ALLOW_DEMO_SEED === 'true')) {
  console.error(`Refusing to repair demo data: NODE_ENV is "${env.NODE_ENV || '(unset)'}" (development/test only).`);
  process.exit(2);
}

const client = new pg.Client({ ...pgConfig(env), connectionTimeoutMillis: 5000 });
await client.connect();
try {
  await client.query('BEGIN');
  await client.query('SET LOCAL session_replication_role = replica');

  // A deterministic spread (20-139 minutes after creation) that never passes the resolution (or "now").
  const spread = (idCol) => `LEAST(
      t.created_at + (20 + (abs(hashtext(${idCol}::text)) % 120)) * interval '1 minute',
      GREATEST(COALESCE(t.resolved_at, NOW()) - interval '1 minute', t.created_at + interval '1 minute'))`;

  const comments = await client.query(
    `UPDATE comments c SET created_at = ${spread('c.id')}, updated_at = ${spread('c.id')}
       FROM tickets t WHERE t.id = c.ticket_id AND t.tenant_id = $1 AND c.created_at < t.created_at`, [TENANT_ID]);
  const activities = await client.query(
    `UPDATE ticket_activities c SET created_at = ${spread('c.id')}
       FROM tickets t WHERE t.id = c.ticket_id AND t.tenant_id = $1 AND c.created_at < t.created_at`, [TENANT_ID]);
  const history = await client.query(
    `UPDATE ticket_status_history c SET changed_at = ${spread('c.id')}
       FROM tickets t WHERE t.id = c.ticket_id AND t.tenant_id = $1 AND c.changed_at < t.created_at`, [TENANT_ID]);

  // A finished ticket was last touched when its newest comment / activity / status change happened (never before it was resolved).
  const touched = await client.query(
    `UPDATE tickets t SET updated_at = GREATEST(t.resolved_at, COALESCE(x.last_at, t.resolved_at))
       FROM (SELECT t2.id,
                    GREATEST((SELECT MAX(created_at) FROM comments WHERE ticket_id = t2.id),
                             (SELECT MAX(created_at) FROM ticket_activities WHERE ticket_id = t2.id),
                             (SELECT MAX(changed_at) FROM ticket_status_history WHERE ticket_id = t2.id)) AS last_at
               FROM tickets t2) x
      WHERE x.id = t.id AND t.tenant_id = $1 AND t.status::text IN ('resolved', 'closed') AND t.resolved_at IS NOT NULL
        AND t.updated_at > GREATEST(t.resolved_at, COALESCE(x.last_at, t.resolved_at)) + interval '1 hour'`, [TENANT_ID]);

  await client.query('COMMIT');
  console.log(`repaired: ${comments.rowCount} comments, ${activities.rowCount} activities, ${history.rowCount} status changes dated before their ticket; ${touched.rowCount} finished tickets with a later updated_at`);
} catch (e) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('repair failed:', e.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
