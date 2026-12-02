import { describe } from 'vitest';
import { pool } from '../setup.js';

/**
 * Database-backed integration tests need a reachable, migrated Postgres:
 *
 *   docker compose up -d postgres && npm run migrate      # then: npm test
 *
 * `describeDb` is `describe` when the database is usable and `describe.skip` otherwise,
 * so `npm test` passes (with a visible notice) on machines without Postgres instead of
 * erroring or hanging.
 */
async function probeDatabase() {
  try {
    await pool.query('SELECT 1');
  } catch (error) {
    return `cannot connect to postgres at ${process.env.DB_HOST}:${process.env.DB_PORT} (${error.code || error.message})`;
  }
  try {
    await pool.query('SELECT 1 FROM tenants LIMIT 1');
  } catch (error) {
    return `database reachable but not migrated (${error.message}); run "npm run migrate"`;
  }
  return null;
}

const skipReason = await probeDatabase();

export const dbAvailable = skipReason === null;
export const describeDb = dbAvailable ? describe : describe.skip;

if (!dbAvailable) {
  console.warn(`\n[tests] Database integration tests SKIPPED: ${skipReason}\n`);
}
