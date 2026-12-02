/**
 * Minimal PostgreSQL script helpers (no dependencies):
 *  - splitStatements(): split a .sql file into statements, respecting '...' strings,
 *    "..." identifiers, -- and nested slash-star comments, and $tag$ ... $tag$ bodies.
 *  - isTransactionControl(): BEGIN / COMMIT / ROLLBACK / END (the runner owns transactions).
 *  - lintMigrations(): static checks that catch the mistakes we cannot find without a database
 *    (invalid IF NOT EXISTS placement, unbalanced parentheses/quotes, use-before-create).
 */

export function splitStatements(sql) {
  const statements = [];
  let current = '';
  let i = 0;
  const n = sql.length;

  const flush = () => {
    const text = current.trim();
    if (text && !/^;+$/.test(text)) statements.push(text);
    current = '';
  };

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    // line comment
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      current += sql.slice(i, stop);
      i = stop;
      continue;
    }
    // block comment (nested)
    if (ch === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql[j] === '/' && sql[j + 1] === '*') { depth++; j += 2; }
        else if (sql[j] === '*' && sql[j + 1] === '/') { depth--; j += 2; }
        else j++;
      }
      current += sql.slice(i, j);
      i = j;
      continue;
    }
    // single-quoted string ('' escapes)
    if (ch === "'") {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") { j++; break; }
        else j++;
      }
      current += sql.slice(i, j);
      i = j;
      continue;
    }
    // quoted identifier
    if (ch === '"') {
      let j = i + 1;
      while (j < n && sql[j] !== '"') j++;
      current += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    // dollar quoting
    if (ch === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 64));
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end === -1 ? n : end + tag.length;
        current += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (ch === ';') {
      current += ch;
      flush();
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  flush();
  return statements;
}

/** Strip leading comments/whitespace so we can look at the first keyword. */
export function stripLeadingComments(stmt) {
  let s = stmt;
  for (;;) {
    const t = s.replace(/^\s+/, '');
    if (t.startsWith('--')) { const e = t.indexOf('\n'); s = e === -1 ? '' : t.slice(e + 1); continue; }
    if (t.startsWith('/*')) { const e = t.indexOf('*/'); s = e === -1 ? '' : t.slice(e + 2); continue; }
    return t;
  }
}

export function isTransactionControl(stmt) {
  return /^(begin|start\s+transaction|commit|end|rollback)\b/i.test(stripLeadingComments(stmt).replace(/;\s*$/, '').trim());
}

/** Remove comments and string literal contents so structural regexes are reliable. */
export function maskSql(stmt) {
  return stmt
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)?\$[\s\S]*?\$\1\$/g, ' $$ $$ ')
    .replace(/'(?:[^']|'')*'/g, "''");
}

const IDENT = '(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)';
const QUALIFIED = `(?:${IDENT}\\.)?(${IDENT})`;
const unq = (s) => s.replace(/^"|"$/g, '').toLowerCase();


function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let cur = '';
  let inQuote = false;
  for (const ch of text) {
    if (ch === "'") inQuote = !inQuote;
    if (!inQuote) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

/** Body between the first "(" after `fromIdx` and its matching ")". */
function parenBody(text, fromIdx) {
  const open = text.indexOf('(', fromIdx);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') { depth--; if (depth === 0) return text.slice(open + 1, i); }
  }
  return null;
}

function typeGroup(raw) {
  const t = (raw || '').toLowerCase().replace(/\(.*$/, '').replace(/[",]/g, '');
  if (t === 'uuid') return 'uuid';
  if (['varchar', 'character', 'char', 'text', 'citext', 'bpchar'].includes(t)) return 'text';
  if (['int', 'integer', 'int4', 'serial', 'smallint', 'int2', 'smallserial'].includes(t)) return 'int';
  if (['bigint', 'int8', 'bigserial'].includes(t)) return 'bigint';
  return null; // unknown / not comparable (enums, domains, ...)
}

const CONSTRAINT_WORDS = new Set(['primary', 'foreign', 'unique', 'check', 'constraint', 'exclude', 'like']);

/**
 * Static lint over an ordered list of {name, sql}. Returns [{file, level, message}].
 * Not a parser - it only reports things that are certainly or very likely wrong.
 */
export function lintMigrations(files) {
  const issues = [];
  const tables = new Set();   // tables created so far (migration order)
  const views = new Set();
  const columns = new Map(); // table -> Set(columns) (best effort, from CREATE TABLE / ADD COLUMN)
  const colTypes = new Map(); // table -> Map(column -> type group)
  const add = (file, level, message) => issues.push({ file, level, message });

  for (const { name, sql } of files) {
    const stmts = splitStatements(sql);

    // Pre-scan: tables created anywhere in this file (statement order inside a file is what matters at runtime,
    // but forward references inside one file are a common bug, so check per statement below).
    for (const stmt of stmts) {
      const masked = maskSql(stmt);
      const head = stripLeadingComments(masked).replace(/\s+/g, ' ');

      // unbalanced parentheses / quotes
      const opens = (masked.match(/\(/g) || []).length;
      const closes = (masked.match(/\)/g) || []).length;
      if (opens !== closes) add(name, 'error', `unbalanced parentheses in: ${head.slice(0, 90)}...`);
      if ((masked.match(/'/g) || []).length % 2 !== 0) add(name, 'error', `unbalanced quote in: ${head.slice(0, 90)}...`);

      // invalid PostgreSQL syntax we have actually seen in this repo
      if (/\bADD\s+CONSTRAINT\s+IF\s+NOT\s+EXISTS\b/i.test(head)) add(name, 'error', 'ADD CONSTRAINT IF NOT EXISTS is not valid PostgreSQL (use a DO block)');
      if (/^CREATE\s+POLICY\s+IF\s+NOT\s+EXISTS\b/i.test(head)) add(name, 'error', 'CREATE POLICY IF NOT EXISTS is not valid PostgreSQL (DROP POLICY IF EXISTS first)');
      if (/^CREATE\s+TRIGGER\s+IF\s+NOT\s+EXISTS\b/i.test(head)) add(name, 'error', 'CREATE TRIGGER IF NOT EXISTS is not valid PostgreSQL (DROP TRIGGER IF EXISTS first)');
      if (/^CREATE\s+TYPE\s+IF\s+NOT\s+EXISTS\b/i.test(head)) add(name, 'error', 'CREATE TYPE IF NOT EXISTS is not valid PostgreSQL (use a DO block)');
      if (/^CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(head)) add(name, 'error', 'CREATE INDEX CONCURRENTLY cannot run inside the migration transaction');
      // psql-only meta commands (\echo, \i, \c ...) - the runner talks to the server through the wire protocol, not psql
      if (/(^|\n)[ \t]*\\[A-Za-z!?]/.test(stripLeadingComments(masked)) || /(^|\n)[ \t]*\\[A-Za-z!?]/.test(masked)) {
        add(name, 'error', `psql meta-command (backslash command) is not valid SQL: ${head.slice(0, 90)}...`);
      }
      // MySQL-isms that PostgreSQL rejects
      if (/^CREATE\s+(?:UNLOGGED\s+)?TABLE\b/i.test(head)) {
        const tableBody = parenBody(masked, masked.search(/\(/));
        for (const part of tableBody ? splitTopLevel(tableBody) : []) {
          if (/^\s*(?:UNIQUE\s+)?(?:INDEX|KEY)\s+\S*\s*\(/i.test(part)) add(name, 'error', `inline INDEX/KEY inside CREATE TABLE is MySQL syntax (use CREATE INDEX): ${part.trim().slice(0, 70)}`);
        }
      }
      if (/\bAUTO_INCREMENT\b|\bENGINE\s*=|\bUNSIGNED\b|`/i.test(masked)) add(name, 'error', `MySQL syntax (AUTO_INCREMENT/ENGINE/UNSIGNED/backticks): ${head.slice(0, 90)}...`);
      if (/\bADD\s+INDEX\b/i.test(head) || /\bALTER\s+TABLE\b[^;]*\bMODIFY\s+COLUMN\b/i.test(head)) add(name, 'error', `MySQL-only ALTER TABLE syntax: ${head.slice(0, 90)}...`);
      // timestamps without a zone are parsed in the Node process time zone, but NOW() writes the database zone:
      // API responses shift by the UTC offset on servers that are not in UTC (see 250_timestamptz_columns.sql)
      if (parseInt(name, 10) > 250 && /\bTIMESTAMP\b(?!\s+WITH\s+TIME\s+ZONE)/i.test(masked)) {
        add(name, 'error', `use TIMESTAMPTZ (timestamp with time zone), not a naive TIMESTAMP: ${head.slice(0, 80)}...`);
      }
      if (/^DROP\s+(TABLE|SCHEMA|DATABASE)\b(?!\s+IF\s+EXISTS)/i.test(head) || /^DROP\s+TABLE\s+IF\s+EXISTS\b/i.test(head) || /^TRUNCATE\b/i.test(head)) {
        add(name, 'warn', `destructive statement in a migration: ${head.slice(0, 80)}`);
      }

      // tables / views defined
      let m = new RegExp(`^CREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${QUALIFIED}`, 'i').exec(head);
      const created = m ? unq(m[1]) : null;
      const mv = new RegExp(`^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:MATERIALIZED\\s+)?VIEW\\s+${QUALIFIED}`, 'i').exec(head);

      // references to tables that do not exist yet (FK targets, ALTER/INDEX targets)
      const refs = [];
      for (const r of masked.matchAll(new RegExp(`\\bREFERENCES\\s+${QUALIFIED}`, 'gi'))) refs.push(unq(r[1]));
      m = new RegExp(`^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${QUALIFIED}`, 'i').exec(head);
      if (m && !/^ALTER\s+TABLE\s+IF\s+EXISTS/i.test(head)) refs.push(unq(m[1]));
      m = new RegExp(`^(?:INSERT\\s+INTO|COMMENT\\s+ON\\s+TABLE)\\s+${QUALIFIED}`, 'i').exec(head);
      if (m) refs.push(unq(m[1]));
      m = new RegExp(`^CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s+ON\\s+(?:ONLY\\s+)?${QUALIFIED}`, 'i').exec(head);
      if (m) refs.push(unq(m[1]));
      for (const t of new Set(refs)) {
        if (t === created) continue;
        if (!tables.has(t) && !views.has(t)) add(name, 'error', `references table "${t}" before it is created: ${head.slice(0, 80)}...`);
      }


      // ---- column model + column-level checks (best effort) ----
      if (created && !columns.has(created)) {
        const cm = new RegExp(`^CREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${QUALIFIED}\\s*\\(`, 'i').exec(head);
        const body = cm ? parenBody(masked, masked.search(/\(/)) : null;
        if (body !== null) {
          const set = new Set();
          const types = new Map();
          const parts = splitTopLevel(body);
          for (const part of parts) {
            const toks = part.trim().split(/\s+/);
            const word = toks[0]?.replace(/"/g, '').toLowerCase();
            if (word && !CONSTRAINT_WORDS.has(word)) { set.add(word); types.set(word, typeGroup(toks[1])); }
          }
          columns.set(created, set);
          colTypes.set(created, types);
          // foreign key type compatibility (uuid vs varchar vs int ...)
          const fkChecks = [];
          for (const part of parts) {
            const toks = part.trim().split(/\s+/);
            const word = toks[0]?.replace(/"/g, '').toLowerCase();
            const inline = new RegExp(`REFERENCES\\s+${QUALIFIED}\\s*\\(\\s*(${IDENT})\\s*\\)`, 'i').exec(part);
            if (inline && word && !CONSTRAINT_WORDS.has(word)) fkChecks.push([word, unq(inline[1]), unq(inline[2])]);
            const tl = new RegExp(`FOREIGN\\s+KEY\\s*\\(\\s*(${IDENT})\\s*\\)\\s*REFERENCES\\s+${QUALIFIED}\\s*\\(\\s*(${IDENT})\\s*\\)`, 'i').exec(part);
            if (tl) fkChecks.push([unq(tl[1]), unq(tl[2]), unq(tl[3])]);
          }
          for (const [localCol, refTable, refCol] of fkChecks) {
            const a = types.get(localCol);
            const b = colTypes.get(refTable)?.get(refCol);
            if (a && b && a !== b) add(name, 'error', `foreign key ${created}.${localCol} (${a}) -> ${refTable}.${refCol} (${b}) has incompatible types`);
          }
        }
      }
      const alterScan = /^(DO|CREATE\s+(OR\s+REPLACE\s+)?FUNCTION)\b/i.test(head) ? stmt.replace(/--[^\n]*/g, ' ') : masked;
      for (const a of alterScan.matchAll(new RegExp(`ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${QUALIFIED}([\\s\\S]*)`, 'gi'))) {
        const t = unq(a[1]);
        for (const c of a[2].matchAll(new RegExp(`ADD\\s+COLUMN\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})`, 'gi'))) {
          if (!columns.has(t)) columns.set(t, new Set());
          columns.get(t).add(unq(c[1]));
        }
        for (const c of a[2].matchAll(new RegExp(`RENAME\\s+COLUMN\\s+${IDENT}\\s+TO\\s+(${IDENT})`, 'gi'))) {
          if (!columns.has(t)) columns.set(t, new Set());
          columns.get(t).add(unq(c[1]));
        }
      }
      const ix = new RegExp(`^CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s+ON\\s+(?:ONLY\\s+)?${QUALIFIED}\\s*(?:USING\\s+\\w+\\s*)?\\(`, 'i').exec(head);
      if (ix && columns.has(unq(ix[1]))) {
        const t = unq(ix[1]);
        const body = parenBody(masked, masked.search(/\bON\b/i));
        const colsInIndex = body ? splitTopLevel(body) : [];
        for (const part of colsInIndex) {
          const first = part.trim().split(/\s+/)[0] || '';
          if (/^[A-Za-z_"][A-Za-z0-9_"]*$/.test(first) && !/\(/.test(part.trim().split(/\s+/)[0])) {
            const c = unq(first);
            if (!columns.get(t).has(c) && !['asc', 'desc'].includes(c)) {
              add(name, 'error', `index on ${t} uses unknown column "${c}": ${head.slice(0, 80)}...`);
            }
          }
        }
      }
      if (created) tables.add(created);
      if (mv) views.add(unq(mv[1]));
      // tables created dynamically inside DO blocks / functions
      if (/^(DO|CREATE\s+(OR\s+REPLACE\s+)?FUNCTION)\b/i.test(head)) {
        const raw = stmt.replace(/--[^\n]*/g, ' ');
        for (const r of raw.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${QUALIFIED}`, 'gi'))) tables.add(unq(r[1]));
      }
    }
  }
  return issues;
}
