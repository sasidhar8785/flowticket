#!/usr/bin/env node
/**
 * Install dependencies of microservices that ship their own package.json (some pin
 * their own versions). Runs `npm ci` where a package-lock.json exists, otherwise `npm install`.
 * Services without a package.json use backend-ex/node_modules (installed by `npm ci` here).
 *
 *   npm run install:services            install only services whose node_modules are missing
 *   npm run install:services -- --force reinstall all
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { BACKEND_ROOT } from './lib/env.js';

const force = process.argv.includes('--force');
const base = path.join(BACKEND_ROOT, 'microservices');
let failed = 0;
for (const dir of fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory())) {
  const cwd = path.join(base, dir.name);
  if (!fs.existsSync(path.join(cwd, 'package.json'))) continue;
  if (!force && fs.existsSync(path.join(cwd, 'node_modules'))) { console.log(`skip     ${dir.name} (node_modules present)`); continue; }
  const cmd = fs.existsSync(path.join(cwd, 'package-lock.json')) ? ['ci'] : ['install'];
  console.log(`install  ${dir.name} (npm ${cmd[0]})`);
  const res = spawnSync('npm', [...cmd, '--omit=dev', '--no-audit', '--no-fund'], { cwd, stdio: 'inherit' });
  if (res.status !== 0) { failed++; console.error(`FAILED   ${dir.name}`); }
}
process.exit(failed ? 1 : 0);
