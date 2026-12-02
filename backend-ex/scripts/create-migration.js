#!/usr/bin/env node
/**
 * Create the next numbered migration file.
 *   npm run migration:create add_ticket_labels   ->  database/migrations/092_add_ticket_labels.sql
 * Numbers 000-091 are taken by the historical set; new files continue from the highest existing prefix.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATIONS_DIR } from './run-migrations.js';

const raw = process.argv.slice(2).join('_').trim();
if (!raw) {
  console.error('Usage: npm run migration:create <short_description>');
  process.exit(1);
}
const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const highest = fs
  .readdirSync(MIGRATIONS_DIR)
  .map((f) => /^(\d+)/.exec(f))
  .filter(Boolean)
  .reduce((max, m) => Math.max(max, parseInt(m[1], 10)), 0);
const name = `${String(highest + 1).padStart(3, '0')}_${slug}.sql`;
const file = path.join(MIGRATIONS_DIR, name);
fs.writeFileSync(
  file,
  `-- ${name}\n--\n-- Write idempotent SQL (CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, CREATE INDEX IF NOT EXISTS).\n-- tickets.id is VARCHAR(50), not UUID: foreign keys to it must use VARCHAR(50).\n-- No demo data here (use scripts/seed-data.js). Validate without a database: npm run migrate -- --lint\n\n`
);
console.log(`created database/migrations/${name}`);
