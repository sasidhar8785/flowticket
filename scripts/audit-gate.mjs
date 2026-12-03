#!/usr/bin/env node
/**
 * Dependency audit gate:  node scripts/audit-gate.mjs
 *
 * Runs `npm audit --omit=dev` in every directory of the repository that has a package-lock.json (the web app, the backend and
 * every microservice with its own lockfile) and fails when a HIGH or CRITICAL advisory is found that is not listed in
 * .github/audit-allowlist.json. Every allow-list entry needs a reason and is documented in SECURITY.md.
 *
 * The registry sometimes answers with HTTP 429 when many lockfiles are audited in a row, so a failed request is retried with a
 * growing pause; an audit that never succeeds fails the gate (it never passes silently).
 * The full result is written to audit-report.json.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const allowlistPath = path.join(root, '.github', 'audit-allowlist.json');
const BLOCKING = new Set(['high', 'critical']);
const RETRIES = 5;

const allowlist = fs.existsSync(allowlistPath) ? JSON.parse(fs.readFileSync(allowlistPath, 'utf8')) : [];
for (const entry of allowlist) {
  if (!entry.ghsa || !entry.reason) throw new Error(`${allowlistPath}: every entry needs "ghsa" and "reason"`);
}
const allowed = new Set(allowlist.map((e) => e.ghsa.toUpperCase()));

function lockfileDirs(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) lockfileDirs(full, found);
    else if (entry.name === 'package-lock.json') found.push(dir);
  }
  return found;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function audit(dir) {
  let last = '';
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    const run = spawnSync('npm', ['audit', '--omit=dev', '--json'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    try {
      const report = JSON.parse(run.stdout);
      if (!report.error) return report;
      last = `${report.error.code || ''} ${report.error.summary || ''}`.trim();
    } catch {
      last = (run.stderr || run.stdout || 'no output').trim().split('\n')[0];
    }
    sleep(attempt * 4000);
  }
  throw new Error(`could not audit ${path.relative(root, dir) || '.'}: ${last}`);
}

const results = [];
const failures = [];
const errors = [];

for (const dir of lockfileDirs(root).sort()) {
  const label = path.relative(root, dir) || '.';
  let report;
  try {
    report = audit(dir);
  } catch (error) {
    errors.push(error.message);
    console.log(`  ?  ${label}: ${error.message}`);
    continue;
  }
  const found = [];
  for (const [name, vuln] of Object.entries(report.vulnerabilities || {})) {
    for (const via of vuln.via || []) {
      if (typeof via === 'string') continue; // a package that only depends on a vulnerable one: the advisory itself is listed under that package
      if (!BLOCKING.has(via.severity)) continue;
      const ghsa = (String(via.url || '').match(/GHSA-[a-z0-9-]+/i) || [''])[0].toUpperCase();
      found.push({ package: name, severity: via.severity, title: via.title, ghsa, url: via.url, allowed: allowed.has(ghsa) });
    }
  }
  results.push({ directory: label, blocking: found, counts: report.metadata?.vulnerabilities });
  const blocked = found.filter((f) => !f.allowed);
  console.log(`  ${blocked.length ? 'x' : 'ok'}  ${label}: ${found.length} high/critical (${found.length - blocked.length} allow-listed)`);
  for (const f of blocked) failures.push(`${label}: ${f.severity} ${f.package}: ${f.title} ${f.url || ''}`);
}

fs.writeFileSync(path.join(root, 'audit-report.json'), JSON.stringify({ allowlist, results }, null, 2));

console.log(`\n${results.length} lockfile(s) audited.`);
if (failures.length) {
  console.error(`\nHigh or critical advisories that are not allow-listed:\n  ${failures.join('\n  ')}`);
}
if (errors.length) {
  console.error(`\nAudits that could not be completed:\n  ${errors.join('\n  ')}`);
}
process.exit(failures.length || errors.length ? 1 : 0);
