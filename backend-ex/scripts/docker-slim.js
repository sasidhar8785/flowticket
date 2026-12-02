#!/usr/bin/env node
/**
 * Image-size reduction, run once by the Dockerfile after `npm ci` / install-services.js. Not used outside Docker.
 *
 *  1. Removes packages that a service declares but never imports (see UNUSED).
 *  2. De-duplicates: when a service has its own copy of a package whose name AND version equal the copy in the
 *     root node_modules, the service copy is deleted. Node then resolves it from /app/node_modules, which is the
 *     very same code (aws-sdk v2 alone existed three times, about 100 MB each).
 */
import fs from 'node:fs';
import path from 'node:path';
import { BACKEND_ROOT } from './lib/env.js';

// service folder -> directories (relative to its node_modules) that are never imported by its source
const UNUSED = {
  // TensorFlow.js (about 700 MB with its native binaries) is a declared dependency, but no source file imports it.
  'ai-enhanced-service': ['@tensorflow'],
};

const rootModules = path.join(BACKEND_ROOT, 'node_modules');
const servicesDir = path.join(BACKEND_ROOT, 'microservices');

const readVersion = (dir) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version; } catch { return null; }
};
const sizeOf = (dir) => {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += sizeOf(p);
    else if (e.isFile()) total += fs.statSync(p).size;
  }
  return total;
};

let saved = 0;
const remove = (dir, why) => {
  const size = sizeOf(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  saved += size;
  console.log(`  - ${path.relative(BACKEND_ROOT, dir)} (${(size / 1048576).toFixed(1)} MB, ${why})`);
};

for (const svc of fs.readdirSync(servicesDir, { withFileTypes: true }).filter((e) => e.isDirectory())) {
  const modules = path.join(servicesDir, svc.name, 'node_modules');
  if (!fs.existsSync(modules)) continue;

  for (const rel of UNUSED[svc.name] || []) {
    const dir = path.join(modules, rel);
    if (fs.existsSync(dir)) remove(dir, 'declared but never imported');
  }

  for (const entry of fs.readdirSync(modules, { withFileTypes: true })) {
    if (entry.name === '.bin' || entry.name.startsWith('.')) continue;
    const candidates = entry.name.startsWith('@')
      ? fs.readdirSync(path.join(modules, entry.name)).map((n) => `${entry.name}/${n}`)
      : [entry.name];
    for (const name of candidates) {
      const own = path.join(modules, name);
      const shared = path.join(rootModules, name);
      if (!fs.existsSync(own) || !fs.existsSync(shared)) continue;
      const v = readVersion(own);
      if (v && v === readVersion(shared)) remove(own, `same ${v} as root`);
    }
  }
}
console.log(`docker-slim: removed ${(saved / 1048576).toFixed(0)} MB`);
