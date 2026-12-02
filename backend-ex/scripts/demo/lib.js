/**
 * Shared helpers for the demo dataset (npm run seed -- --demo).
 * Everything is deterministic: a fixed PRNG seed and md5-derived UUIDs, so re-running the seed overwrites the same
 * rows instead of adding new ones (timestamps are re-anchored to "now" on every run).
 */
import crypto from 'node:crypto';

export const TENANT_ID = '10000000-0000-0000-0000-000000000001';
export const GLOBEX_TENANT_ID = '10000000-0000-0000-0000-000000000002';
export const DEMO_PASSWORD_DEFAULT = 'Demo-6db2c469-Flow9';

/** Deterministic UUID for a logical key, e.g. uid('kb:article:vpn-setup'). */
export function uid(key) {
  const h = crypto.createHash('md5').update(`flowticket-demo:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function rng(seed = 20260101) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
    /** weights: { key: weight } -> key */
    weighted(weights) {
      const entries = Object.entries(weights);
      const total = entries.reduce((s, [, w]) => s + w, 0);
      let x = next() * total;
      for (const [k, w] of entries) { x -= w; if (x <= 0) return k; }
      return entries[entries.length - 1][0];
    },
    /** lognormal with the given median */
    logn(median, sigma = 0.6) {
      const u1 = Math.max(next(), 1e-9); const u2 = next();
      return median * Math.exp(sigma * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2));
    },
    shuffle(arr) {
      const a = [...arr];
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
      return a;
    },
  };
}

/** Marks a value to be stored as jsonb (arrays would otherwise become Postgres arrays). */
export class Json { constructor(v) { this.v = v; } }
export const J = (v) => new Json(v);

const q = (s) => `"${s}"`;
const encode = (v) => {
  if (v instanceof Json) return JSON.stringify(v.v);
  if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) return JSON.stringify(v);
  return v;
};

/**
 * INSERT ... ON CONFLICT (conflict) DO UPDATE SET <all other columns>. Plain objects are sent as json automatically.
 * Returns the row (all columns).
 */
export async function upsert(client, table, row, { conflict = 'id', doNothing = false } = {}) {
  const cols = Object.keys(row);
  const vals = cols.map((c) => encode(row[c]));
  const conflictCols = Array.isArray(conflict) ? conflict : [conflict];
  const updates = cols.filter((c) => !conflictCols.includes(c));
  const onConflict = doNothing || updates.length === 0
    ? 'DO NOTHING'
    : `DO UPDATE SET ${updates.map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(', ')}`;
  const sql = `INSERT INTO ${table} (${cols.map(q).join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
               ON CONFLICT (${conflictCols.map(q).join(', ')}) ${onConflict} RETURNING *`;
  const res = await client.query(sql, vals);
  return res.rows[0];
}

/** Plain insert returning the row. */
export async function insert(client, table, row) {
  const cols = Object.keys(row);
  const vals = cols.map((c) => encode(row[c]));
  const res = await client.query(`INSERT INTO ${table} (${cols.map(q).join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, vals);
  return res.rows[0];
}

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const MIN = 60_000;

/** Does this table exist? (some optional features have no schema in older databases) */
export async function hasTable(client, name) {
  const r = await client.query('SELECT to_regclass($1) AS t', [`public.${name}`]);
  return Boolean(r.rows[0].t);
}

/**
 * Make sure a tenant's category list (tenant_settings.ticket_categories, what the ticket forms offer) contains the categories the
 * demo tickets use. Existing entries and their order stay; missing ones are appended (compared without regard to letter case),
 * so running the seed again changes nothing.
 */
export async function ensureTicketCategories(client, tenantId, categories) {
  const first = new Map();
  for (const c of categories.filter(Boolean)) if (!first.has(String(c).trim().toLowerCase())) first.set(String(c).trim().toLowerCase(), String(c).trim());
  const wanted = [...first.values()];
  if (wanted.length === 0) return [];
  await client.query('INSERT INTO tenant_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING', [tenantId]);
  const r = await client.query(
    `UPDATE tenant_settings ts
        SET ticket_categories = COALESCE(ts.ticket_categories, '{}') || ARRAY(
              SELECT n.c FROM unnest($2::text[]) WITH ORDINALITY AS n(c, ord)
               WHERE NOT EXISTS (SELECT 1 FROM unnest(COALESCE(ts.ticket_categories, '{}')) e WHERE lower(e) = lower(n.c))
               ORDER BY n.ord),
            updated_at = NOW()
      WHERE ts.tenant_id = $1
      RETURNING ts.ticket_categories`,
    [tenantId, wanted]
  );
  return r.rows[0]?.ticket_categories ?? [];
}

/** Run one section; a failure is logged and the next section still runs (each section is its own savepoint). */
export async function section(client, log, name, fn) {
  await client.query('SAVEPOINT demo_section');
  try {
    const out = await fn();
    await client.query('RELEASE SAVEPOINT demo_section');
    log(`  ok   ${name}${out ? `: ${out}` : ''}`);
    return out;
  } catch (e) {
    await client.query('ROLLBACK TO SAVEPOINT demo_section');
    log(`  FAIL ${name}: ${e.message}${e.detail ? ` (${e.detail})` : ''}`);
    return null;
  }
}
