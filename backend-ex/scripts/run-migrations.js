#!/usr/bin/env node
/**
 * FlowTicket migration runner - the one supported way to create/upgrade the database schema.
 *
 *   npm run migrate                 apply every pending migration in order
 *   npm run migrate:status          show applied / pending migrations
 *   node scripts/run-migrations.js --lint      static checks only (no database needed; used by CI)
 *   node scripts/run-migrations.js --dry-run   list what would be applied
 *   node scripts/run-migrations.js --strict    stop at the first failing migration (default: keep going, see below)
 *
 * Migrations live in backend-ex/database/migrations/*.sql and run in filename order
 * (plain string sort; use the NNN_ prefix - `npm run migration:create name` does this for you).
 * Applied files are recorded in `migration_history` (filename + sha256). Each file runs inside
 * ONE transaction: it either applies completely or not at all.
 *
 * Safety net for hand-edited / pre-existing databases: statements that fail with an
 * "already exists" error (duplicate table/column/object/function/constraint) are rolled back to a
 * savepoint and skipped with a note, so a non-idempotent historical migration cannot wedge a
 * database that already has part of the schema. Every other error aborts the file and the run,
 * printing the failing statement.
 *
 * Failure policy: 000_base_schema.sql is mandatory - if it fails the run stops. For every later file a
 * failure rolls that file back, is reported loudly in the summary and the run CONTINUES, so one broken
 * optional module cannot block the core schema. Failed files are not recorded, so fixing them and
 * re-running "npm run migrate" retries only those. Use --strict (CI) to fail fast with exit code 1.
 *
 * Forward-only: there are no down-migrations. To undo a change, add a new migration.
 *
 * Connection: DATABASE_URL, or DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD (from backend-ex/.env
 * or the environment). Defaults match docker-compose.yml (localhost:5434, flowticket/flowticket123).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { BACKEND_ROOT, loadEnv, pgConfig, describePg } from './lib/env.js';
import { splitStatements, isTransactionControl, lintMigrations } from './lib/sql.js';

export const MIGRATIONS_DIR = path.join(BACKEND_ROOT, 'database', 'migrations');
const LEGACY_DIR = path.join(BACKEND_ROOT, 'migrations');
const LOCK_KEY = 727_001; // arbitrary constant for pg_advisory_lock

// SQLSTATEs treated as "already applied" for a single statement.
const ALREADY_EXISTS = new Set([
  '42P07', // duplicate_table (also relation/index/view/sequence)
  '42710', // duplicate_object (type, constraint, trigger, policy, role...)
  '42701', // duplicate_column
  '42723', // duplicate_function
  '42P06', // duplicate_schema
  '42P16', // invalid_table_definition (e.g. multiple primary keys)
  '42P17', // invalid_object_definition (e.g. duplicate constraint name variants)
]);

export function listMigrationFiles(dir = MIGRATIONS_DIR) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.sql'))
    .map((e) => e.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => {
      const sql = fs.readFileSync(path.join(dir, name), 'utf8');
      return { name, sql, checksum: crypto.createHash('sha256').update(sql).digest('hex') };
    });
}

function legacyWarning() {
  if (!fs.existsSync(LEGACY_DIR)) return;
  const stray = fs.readdirSync(LEGACY_DIR).filter((f) => f.endsWith('.sql'));
  if (stray.length) {
    console.warn(`WARNING: ${stray.length} .sql file(s) in backend-ex/migrations/ are NOT applied (${stray.join(', ')}).`);
    console.warn('         Move them into backend-ex/database/migrations/ with a numeric prefix.\n');
  }
}

async function connect(env) {
  const cfg = pgConfig(env);
  const client = new pg.Client({ ...cfg, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
  } catch (error) {
    console.error(`Cannot connect to PostgreSQL at ${describePg(cfg)}: ${error.code || ''} ${error.message}`);
    console.error('  - Start the database:   docker compose up -d postgres      (or npm run compose:up)');
    console.error('  - Or point backend-ex/.env (DATABASE_URL / DB_*) at your own Postgres, then re-run.');
    if (!env.__ENV_FILE_FOUND) console.error('  - No backend-ex/.env found; using defaults. Create one with: cp .env.example .env');
    process.exit(2);
  }
  return client;
}

async function ensureTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS migration_history (
      filename   TEXT PRIMARY KEY,
      checksum   TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      notes      TEXT
    )`);
}

async function applyFile(client, file) {
  const statements = splitStatements(file.sql).filter((s) => !isTransactionControl(s));
  const skipped = [];
  await client.query('BEGIN');
  try {
    for (let idx = 0; idx < statements.length; idx++) {
      const stmt = statements[idx];
      await client.query('SAVEPOINT stmt');
      try {
        await client.query(stmt);
        await client.query('RELEASE SAVEPOINT stmt');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT stmt');
        if (ALREADY_EXISTS.has(error.code)) {
          skipped.push(`#${idx + 1}: ${error.message}`);
          continue;
        }
        error.failedStatement = stmt;
        error.statementIndex = idx + 1;
        throw error;
      }
    }
    const notes = skipped.length ? `${skipped.length} statement(s) skipped (already exists)` : null;
    await client.query(
      'INSERT INTO migration_history (filename, checksum, notes) VALUES ($1, $2, $3)',
      [file.name, file.checksum, notes]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
  return skipped;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const files = listMigrationFiles();

  if (args.has('--lint')) {
    const issues = lintMigrations(files);
    for (const i of issues) console.log(`${i.level.toUpperCase().padEnd(5)} ${i.file}: ${i.message}`);
    const errors = issues.filter((i) => i.level === 'error').length;
    console.log(`\nlinted ${files.length} migration files: ${errors} error(s), ${issues.length - errors} warning(s)`);
    process.exit(errors ? 1 : 0);
  }

  legacyWarning();
  const env = loadEnv();
  const nodeEnv = env.NODE_ENV || 'development';
  const client = await connect(env);
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await ensureTable(client);
    const applied = new Map((await client.query('SELECT filename, checksum, applied_at, notes FROM migration_history')).rows.map((r) => [r.filename, r]));

    if (args.has('--status')) {
      for (const f of files) {
        const row = applied.get(f.name);
        const state = !row ? 'pending ' : row.checksum !== f.checksum ? 'CHANGED ' : 'applied ';
        console.log(`${state} ${f.name}${row?.notes ? `   (${row.notes})` : ''}`);
      }
      const orphan = [...applied.keys()].filter((n) => !files.some((f) => f.name === n));
      for (const n of orphan) console.log(`missing  ${n}   (recorded in DB but file no longer exists)`);
      return;
    }

    const pending = files.filter((f) => !applied.has(f.name));
    const changed = files.filter((f) => applied.has(f.name) && applied.get(f.name).checksum !== f.checksum);
    for (const f of changed) {
      console.warn(`WARNING: ${f.name} was modified after being applied (checksum differs). It is NOT re-run; add a new migration instead.`);
    }
    if (!pending.length) {
      console.log(`Database is up to date (${files.length} migrations applied).`);
      return;
    }
    if (args.has('--dry-run')) {
      console.log(`Would apply ${pending.length} migration(s):`);
      for (const f of pending) console.log(`  ${f.name}`);
      return;
    }

    console.log(`Applying ${pending.length} migration(s) to ${describePg(pgConfig(env))} (NODE_ENV=${nodeEnv})`);
    const strict = args.has('--strict');
    const failures = [];
    for (const f of pending) {
      process.stdout.write(`  ${f.name} ... `);
      const t0 = Date.now();
      try {
        const skipped = await applyFile(client, f);
        console.log(`ok (${Date.now() - t0} ms)${skipped.length ? `, ${skipped.length} already-existing statement(s) skipped` : ''}`);
        if (args.has('--verbose')) for (const sk of skipped) console.log(`      skipped ${sk}`);
      } catch (error) {
        console.log('FAILED');
        failures.push({ file: f.name, error });
        if (strict || f.name.startsWith('000_')) throw error;
      }
    }
    if (failures.length) {
      console.error(`\n${failures.length} migration(s) FAILED and were rolled back (the rest were applied):`);
      for (const { file, error } of failures) {
        console.error(`\n  ${file}: ${error.message}${error.code ? ` [SQLSTATE ${error.code}]` : ''}`);
        if (error.statementIndex) console.error(`    statement #${error.statementIndex}: ${String(error.failedStatement).replace(/\s+/g, ' ').slice(0, 200)}`);
      }
      console.error('\nThe features backed by those files will not work until they are fixed; re-run "npm run migrate" to retry just those.');
      process.exitCode = args.has('--strict') ? 1 : 0;
      return;
    }
    console.log('Done.');
  } catch (error) {
    console.error(`\nMigration failed: ${error.message}`);
    if (error.code) console.error(`  SQLSTATE: ${error.code}`);
    if (error.statementIndex) console.error(`  Statement #${error.statementIndex}:\n${String(error.failedStatement).split('\n').slice(0, 15).map((l) => '    ' + l).join('\n')}`);
    console.error('\nThe failing file was rolled back; earlier files stay applied. Fix the SQL and re-run "npm run migrate".');
    process.exitCode = 1;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    await client.end().catch(() => {});
  }
}

// Only run when executed directly (so tests / check-config can import helpers).
if (process.argv[1]?.endsWith('run-migrations.js')) {
  main();
}
