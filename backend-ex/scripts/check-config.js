#!/usr/bin/env node
/**
 * Consistency check (no database needed): service registry, PM2 config, docker-compose.yml and
 * the gateway must agree on ports, entry files and env var names.   npm run check:config
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND_ROOT, registry } from './lib/env.js';

const require = createRequire(import.meta.url);
// Verify the built-in defaults, not whatever a developer has in .env / the shell.
process.env.FLOWTICKET_IGNORE_ENV_FILE = '1';
for (const s of registry.SERVICES) for (const n of s.portEnv) delete process.env[n];
const errors = [];
const fail = (m) => errors.push(m);

// 1. entry files exist and parse as unique ports
const ports = new Map();
for (const s of registry.SERVICES) {
  if (!fs.existsSync(path.join(BACKEND_ROOT, s.entry))) fail(`registry: ${s.name} entry missing: ${s.entry}`);
  if (ports.has(s.port)) fail(`registry: port ${s.port} used by both ${ports.get(s.port)} and ${s.name}`);
  ports.set(s.port, s.name);
}

// 2. PM2 config derives from the registry
const pm2 = require('../ecosystem.config.cjs');
for (const s of registry.SERVICES) {
  const app = pm2.apps.find((a) => a.name === s.name);
  if (!app) { fail(`ecosystem.config.cjs: missing app ${s.name}`); continue; }
  if (Number(app.env.PORT) !== s.port) fail(`ecosystem.config.cjs: ${s.name} PORT ${app.env.PORT} != ${s.port}`);
}

// 3. docker-compose.yml: every registry service present with matching port
const compose = fs.readFileSync(path.join(BACKEND_ROOT, 'docker-compose.yml'), 'utf8');
for (const s of registry.SERVICES) {
  const block = new RegExp(`^  ${s.name}:\\s*\\n([\\s\\S]*?)(?=^  [a-z0-9-]+:\\s*$|^volumes:|^networks:)`, 'm').exec(compose);
  if (!block) { fail(`docker-compose.yml: service ${s.name} missing`); continue; }
  if (!new RegExp(`['"]?\\$\\{[A-Z_]*PORT[A-Z_]*:-${s.port}\\}:${s.port}['"]?|['"]?${s.port}:${s.port}['"]?`).test(block[1])) fail(`docker-compose.yml: ${s.name} does not publish port ${s.port}`);
  if (!block[1].includes(s.entry)) fail(`docker-compose.yml: ${s.name} command does not run ${s.entry}`);
}

// 4. gateway has no hard-coded service URLs left
const gateway = fs.readFileSync(path.join(BACKEND_ROOT, 'api-gateway-direct.js'), 'utf8');
const registryPorts = new Set(registry.SERVICES.map((s) => String(s.port)));
const literal = (gateway.match(/http:\/\/localhost:(\d+)/g) || []).filter((u) => registryPorts.has(u.split(':').pop()));
if (literal.length) fail(`api-gateway-direct.js: ${literal.length} hard-coded http://localhost:30xx URL(s); use serviceUrl() from shared/service-registry.cjs`);

// 5. every env var the registry/launchers rely on is documented in .env.example
const example = fs.readFileSync(path.join(BACKEND_ROOT, '.env.example'), 'utf8');
for (const name of ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'REDIS_HOST', 'REDIS_PORT', 'REDIS_PASSWORD', 'JWT_SECRET', 'NODE_ENV', 'SERVICE_DISCOVERY']) {
  if (!new RegExp(`^#?\\s*${name}=`, 'm').test(example)) fail(`.env.example: ${name} is not documented`);
}

if (errors.length) {
  console.error(errors.map((e) => `  - ${e}`).join('\n'));
  console.error(`\n${errors.length} configuration problem(s).`);
  process.exit(1);
}
console.log(`config OK: ${registry.SERVICES.length} services consistent across registry, PM2, docker-compose and gateway.`);
