#!/usr/bin/env node
/**
 * Entry point of the all-in-one container (see ../Dockerfile and the root docker-compose.yml):
 *
 *   1. checks the secrets the services insist on in production and fails with ONE readable message
 *   2. waits for PostgreSQL to accept connections
 *   3. applies the database migrations (run-migrations.js --strict: stop at the first failing file)
 *   4. hands over to the supervisor (dev-all.js --production): gateway + every enabled service in this container
 *
 * Skip services you do not need with FLOWTICKET_DISABLE_SERVICES=ioc,performance (keys or names, see
 * shared/service-registry.cjs). The gateway cannot be disabled.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';
import { BACKEND_ROOT, loadEnv, pgConfig, describePg } from './lib/env.js';

const env = loadEnv();
const log = (msg) => console.log(`[allinone] ${msg}`);

// ---- 1. secrets ------------------------------------------------------------------------------------------
const REQUIRED = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'SERVICE_KEY', 'SESSION_SECRET', 'INTEGRATION_ENCRYPTION_KEY', 'TWO_FACTOR_ENCRYPTION_KEY', 'DB_PASSWORD'];
const missing = REQUIRED.filter((k) => !env[k]);
const short = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'SERVICE_KEY', 'SESSION_SECRET'].filter((k) => env[k] && env[k].length < 32);
if (missing.length || short.length) {
  if (missing.length) console.error(`[allinone] Missing required settings: ${missing.join(', ')}`);
  if (short.length) console.error(`[allinone] Too short (need at least 32 characters): ${short.join(', ')}`);
  console.error('[allinone] Run ./install.sh (it generates all of them into .env), or set them yourself: openssl rand -hex 32');
  process.exit(1);
}

// ---- 2. database -----------------------------------------------------------------------------------------
const cfg = pgConfig(env);
const deadline = Date.now() + parseInt(env.FLOWTICKET_DB_WAIT_SECONDS || '120', 10) * 1000;
log(`waiting for PostgreSQL at ${describePg(cfg)} ...`);
for (let attempt = 1; ; attempt += 1) {
  const client = new pg.Client({ ...cfg, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    await client.query('SELECT 1');
    await client.end();
    break;
  } catch (error) {
    try { await client.end(); } catch { /* ignore */ }
    if (Date.now() > deadline) {
      console.error(`[allinone] PostgreSQL did not become ready in time: ${error.message}`);
      process.exit(1);
    }
    if (attempt === 1 || attempt % 5 === 0) log(`PostgreSQL not ready yet (${error.message}); retrying`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}
log('PostgreSQL is ready');

// ---- 3. migrations ---------------------------------------------------------------------------------------
log('running database migrations');
const migrate = spawnSync(process.execPath, [path.join(BACKEND_ROOT, 'scripts', 'run-migrations.js'), '--strict'], {
  cwd: BACKEND_ROOT,
  stdio: 'inherit',
  env: process.env,
});
if (migrate.status !== 0) {
  console.error(`[allinone] migrations failed (exit ${migrate.status}); not starting services. Fix the error above and restart the container.`);
  process.exit(migrate.status || 1);
}

// ---- 4. supervisor ---------------------------------------------------------------------------------------
process.argv.push('--production');
await import('./dev-all.js');
