#!/usr/bin/env node
/**
 * Run ONE service in the foreground with backend-ex/.env loaded and the right port.
 *
 *   npm run dev:service -- ticket-service       (name or key; see shared/service-registry.cjs)
 *   npm run dev:service -- --list
 *
 * Equivalent to `PORT=3002 node --env-file=.env microservices/ticket-service/server.js`
 * for every service, without having to remember the entry file or port variable.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { BACKEND_ROOT, registry, serviceEnv, loadEnv } from './lib/env.js';

const arg = process.argv[2];
if (!arg || arg === '--help' || arg === '-h' || arg === '--list') {
  console.log('Usage: npm run dev:service -- <service-name>\n');
  for (const s of registry.SERVICES) console.log(`  ${s.name.padEnd(36)} :${s.port}   ${s.entry}`);
  process.exit(arg ? 0 : 1);
}

const svc = registry.getService(arg);
const env = loadEnv();
if (!env.__ENV_FILE_FOUND) {
  console.warn('[run-service] No backend-ex/.env found - using the local-development defaults from .env.example (cp .env.example .env to customise).');
}
const nodeArgs = svc.heapMb ? [`--max-old-space-size=${svc.heapMb}`] : [];
const child = spawn(process.execPath, [...nodeArgs, path.join(BACKEND_ROOT, svc.entry)], {
  cwd: BACKEND_ROOT,
  env: serviceEnv(svc, env),
  stdio: 'inherit',
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
