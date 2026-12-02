#!/usr/bin/env node
/**
 * Start the whole backend (gateway + all microservices) as local child processes.
 * This is the supported zero-install way to run the stack; PM2 (ecosystem.config.cjs)
 * is the optional production-style alternative.
 *
 *   npm run dev:all                          # everything
 *   npm run dev:all -- --only auth,ticket,gateway
 *   npm run dev:all -- --core                # gateway + auth/user/tenant/ticket/analytics/workflow/notification/files/configuration
 *   npm run dev:all -- --skip search,ioc
 *   FLOWTICKET_DISABLE_SERVICES=ioc,performance npm run dev:all     # same as --skip (keys or service names)
 *
 * Requires Postgres (and optionally Redis) to be up: `docker compose up -d postgres redis`,
 * then `npm run migrate && npm run seed` once. Ctrl+C stops everything.
 *
 * Production / all-in-one container mode (`--production`, used by scripts/allinone-start.js):
 *   - a crashed service is restarted with exponential backoff (1s, 2s, 4s ... capped at 30s; the counter
 *     resets once a process stayed up for 60s)
 *   - SIGTERM/SIGINT are forwarded to every child, then SIGKILL after FLOWTICKET_STOP_TIMEOUT_MS (default 10s)
 *   - if the gateway crashes GATEWAY_MAX_CRASHES times (default 5) within 2 minutes, the supervisor gives up
 *     and exits 1 so the container orchestrator restarts the whole container
 *   - every child gets a default heap cap (FLOWTICKET_SERVICE_HEAP_MB, default 256) unless the registry sets one
 *   - no colours, no logs/dev-all.log; one "name | line" per output line on stdout/stderr
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BACKEND_ROOT, registry, serviceEnv, loadEnv } from './lib/env.js';

const CORE = ['gateway', 'auth', 'user', 'tenant', 'ticket', 'analytics', 'workflow', 'notification', 'files', 'configuration'];

const PRODUCTION = process.argv.includes('--production');
const csv = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

function list(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? null : (process.argv[i + 1] || '').split(',').filter(Boolean);
}

let selected = registry.SERVICES;
const only = list('--only');
const skip = [...(list('--skip') || []), ...csv(process.env.FLOWTICKET_DISABLE_SERVICES)];
if (process.argv.includes('--core')) selected = selected.filter((s) => CORE.includes(s.key));
if (only) selected = only.map((k) => registry.getService(k));
if (skip.length) {
  const skipSet = new Set(skip.map((k) => registry.getService(k).key));
  if (skipSet.has('gateway')) {
    console.error('[dev-all] The API gateway cannot be disabled.');
    process.exit(1);
  }
  selected = selected.filter((s) => !skipSet.has(s.key));
}
// Gateway last so upstreams are listening first.
selected = [...selected.filter((s) => s.key !== 'gateway'), ...selected.filter((s) => s.key === 'gateway')];

const env = loadEnv();
if (!env.__ENV_FILE_FOUND && !PRODUCTION) {
  console.warn('[dev-all] No backend-ex/.env found - using the local-development defaults from .env.example (cp .env.example .env to customise).\n');
}

// Two services on one port is the classic "EADDRINUSE" start-up failure (usually a stale <NAME>_PORT in .env).
{
  const seen = new Map();
  for (const svc of selected) {
    const port = registry.servicePort(svc.key, env);
    if (seen.has(port)) {
      console.error(`[dev-all] Port conflict: ${seen.get(port)} and ${svc.name} would both listen on ${port}. Check ${svc.portEnv.join('/') || 'PORT'} and other *_PORT settings in backend-ex/.env.`);
      process.exit(1);
    }
    seen.set(port, svc.name);
  }
}

// Everything the services print is also written (without colours) to logs/dev-all.log, truncated on each start.
// `npm run smoke` reads the development-only password-reset link from there.
let logFile = null;
if (!PRODUCTION) try {
  fs.mkdirSync(path.join(BACKEND_ROOT, 'logs'), { recursive: true });
  logFile = fs.createWriteStream(path.join(BACKEND_ROOT, 'logs', 'dev-all.log'), { flags: 'w' });
  logFile.on('error', () => { logFile = null; });
} catch { /* logging to a file is a convenience only */ }
const ANSI = /\x1b\[[0-9;]*m/g;

const colors = [36, 33, 35, 32, 34, 31, 96, 93, 95, 92, 94, 91];
const children = new Map();
let shuttingDown = false;

function prefixLines(prefix, stream, out) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString();
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = `${prefix} ${buf.slice(0, idx)}\n`;
      out.write(line);
      logFile?.write(line.replace(ANSI, ''));
      buf = buf.slice(idx + 1);
    }
  });
  stream.on('end', () => { if (buf) { out.write(`${prefix} ${buf}\n`); logFile?.write(`${prefix} ${buf}\n`.replace(ANSI, '')); } });
}

const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 30000;
const STABLE_AFTER_MS = 60000;
const GATEWAY_MAX_CRASHES = parseInt(process.env.GATEWAY_MAX_CRASHES || '5', 10);
const GATEWAY_CRASH_WINDOW_MS = 120000;
const DEFAULT_HEAP_MB = parseInt(process.env.FLOWTICKET_SERVICE_HEAP_MB || '256', 10);
const restarts = new Map(); // svc.name -> { delay }
const gatewayCrashes = [];

function start(svc, idx) {
  const color = colors[idx % colors.length];
  const label = svc.name.padEnd(30);
  const prefix = PRODUCTION ? `${label}|` : `\x1b[${color}m${label}\x1b[0m|`;
  const heapMb = svc.heapMb || (PRODUCTION && DEFAULT_HEAP_MB > 0 ? DEFAULT_HEAP_MB : null);
  const nodeArgs = heapMb ? [`--max-old-space-size=${heapMb}`] : [];
  const startedAt = Date.now();
  const child = spawn(process.execPath, [...nodeArgs, path.join(BACKEND_ROOT, svc.entry)], {
    cwd: BACKEND_ROOT,
    env: serviceEnv(svc, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.set(svc.name, child);
  prefixLines(prefix, child.stdout, process.stdout);
  prefixLines(prefix, child.stderr, process.stderr);
  child.on('error', (err) => console.error(`${prefix} failed to spawn: ${err.message}`));
  child.on('exit', (code, signal) => {
    children.delete(svc.name);
    if (!shuttingDown && PRODUCTION) {
      const now = Date.now();
      const state = restarts.get(svc.name) || { delay: BACKOFF_MIN_MS };
      if (now - startedAt > STABLE_AFTER_MS) state.delay = BACKOFF_MIN_MS;
      if (svc.key === 'gateway') {
        gatewayCrashes.push(now);
        while (gatewayCrashes.length && now - gatewayCrashes[0] > GATEWAY_CRASH_WINDOW_MS) gatewayCrashes.shift();
        if (gatewayCrashes.length >= GATEWAY_MAX_CRASHES) {
          console.error(`[supervisor] gateway crashed ${gatewayCrashes.length} times in ${GATEWAY_CRASH_WINDOW_MS / 1000}s - giving up (exit 1)`);
          fatal(1);
          return;
        }
      }
      console.error(`${prefix} exited (${signal || `code ${code}`}) - restarting in ${Math.round(state.delay / 1000)}s`);
      const delay = state.delay;
      state.delay = Math.min(state.delay * 2, BACKOFF_MAX_MS);
      restarts.set(svc.name, state);
      setTimeout(() => !shuttingDown && start(svc, idx), delay);
      return;
    }
    if (!shuttingDown) {
      console.error(`${prefix} exited (${signal || `code ${code}`}) - not restarting; fix the error above and re-run, or start it alone with "npm run dev:service -- ${svc.name}"`);
    }
    if (children.size === 0 && !shuttingDown) process.exit(0);
  });
}

const STOP_TIMEOUT_MS = parseInt(process.env.FLOWTICKET_STOP_TIMEOUT_MS || '10000', 10);

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${PRODUCTION ? '[supervisor]' : '\n[dev-all]'} stopping services...`);
  if (children.size === 0) process.exit(exitCode);
  for (const child of children.values()) child.kill('SIGTERM');
  const poll = setInterval(() => { if (children.size === 0) process.exit(exitCode); }, 100);
  poll.unref?.();
  setTimeout(() => { for (const child of children.values()) child.kill('SIGKILL'); process.exit(exitCode); }, PRODUCTION ? STOP_TIMEOUT_MS : 5000).unref();
}
function fatal(code) { shutdown(code); }
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const STAGGER_MS = PRODUCTION ? parseInt(process.env.FLOWTICKET_START_STAGGER_MS || '250', 10) : 150;
console.log(`[${PRODUCTION ? 'supervisor' : 'dev-all'}] starting ${selected.length} services${PRODUCTION ? '' : ' (Ctrl+C to stop)'}: ${selected.map((s) => s.key).join(', ')}\n`);
selected.forEach((svc, i) => setTimeout(() => !shuttingDown && start(svc, i), i * STAGGER_MS));
setTimeout(() => {
  if (shuttingDown) return;
  const gw = registry.servicePort('gateway', env);
  console.log(`\n[${PRODUCTION ? 'supervisor' : 'dev-all'}] gateway: http://localhost:${gw}   health: http://localhost:${gw}/health\n`);
}, selected.length * STAGGER_MS + 500);
