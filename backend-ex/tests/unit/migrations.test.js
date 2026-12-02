import { describe, it, expect } from 'vitest';
import { listMigrationFiles } from '../../scripts/run-migrations.js';
import { splitStatements, lintMigrations, isTransactionControl } from '../../scripts/lib/sql.js';

// DB-free checks over the real migration set (CI runs these without Postgres).
describe('migration set', () => {
  const files = listMigrationFiles();

  it('is ordered and every file has a numeric prefix', () => {
    const names = files.map((f) => f.name);
    expect(names).toEqual([...names].sort());
    for (const n of names) expect(n).toMatch(/^\d{3}[a-z]?[-_]/);
    expect(names[0]).toBe('000_base_schema.sql');
  });

  it('passes the static lint (no invalid syntax, use-before-create, FK type mismatches or destructive statements)', () => {
    const issues = lintMigrations(files).filter((i) => i.level === 'error' || i.level === 'warn');
    expect(issues.map((i) => `${i.file}: ${i.message}`)).toEqual([]);
  });

  it('contains no hard-coded demo tenants/users (use scripts/seed-data.js)', () => {
    for (const f of files) {
      if (f.name === '003_notification_system.sql' || f.name === '004_notification_system_update.sql') continue; // system templates use the all-zero tenant id
      expect(f.sql, f.name).not.toMatch(/10000000-0000-0000-0000-000000000001/);
    }
  });
});

describe('sql helpers', () => {
  it('splits on semicolons but not inside strings, comments or dollar-quoted bodies', () => {
    const sql = `
      -- a; comment
      CREATE TABLE a (x text DEFAULT 'a;b');
      DO $$ BEGIN PERFORM 1; PERFORM 2; END $$;
      CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql;
      /* block; comment */ SELECT 1;
    `;
    const stmts = splitStatements(sql);
    expect(stmts).toHaveLength(4);
    expect(stmts[1]).toContain('PERFORM 2;');
  });

  it('recognises transaction control statements', () => {
    expect(isTransactionControl('BEGIN;')).toBe(true);
    expect(isTransactionControl('  COMMIT')).toBe(true);
    expect(isTransactionControl('SELECT 1;')).toBe(false);
  });

  it('flags the invalid constructs we have shipped before', () => {
    const issues = lintMigrations([{ name: 't.sql', sql: 'CREATE TABLE x (id int);\nALTER TABLE x ADD CONSTRAINT IF NOT EXISTS c CHECK (id > 0);\nCREATE POLICY IF NOT EXISTS p ON x USING (true);' }]);
    expect(issues.filter((i) => i.level === 'error')).toHaveLength(2);
  });

  it('flags psql meta-commands, MySQL inline INDEX and INSERT before CREATE TABLE', () => {
    const errs = (sql) => lintMigrations([{ name: 't.sql', sql }]).filter((i) => i.level === 'error').map((i) => i.message);
    expect(errs("SELECT 1;\n\\echo 'done'\nSELECT 2;").join('\n')).toMatch(/psql meta-command/);
    expect(errs('CREATE TABLE a (id int, INDEX idx_a (id));').join('\n')).toMatch(/inline INDEX/);
    expect(errs("INSERT INTO later (x) VALUES (1);\nCREATE TABLE later (x int);").join('\n')).toMatch(/before it is created/);
    expect(errs('CREATE TABLE ok (id int);\nINSERT INTO ok (id) VALUES (1);\n-- \\echo in a comment is fine')).toEqual([]);
  });

  it('requires TIMESTAMPTZ in migrations numbered after 250_timestamptz_columns.sql', () => {
    const lint = (name, sql) => lintMigrations([{ name, sql }]).filter((i) => i.level === 'error').map((i) => i.message);
    expect(lint('251_a.sql', 'CREATE TABLE t (at TIMESTAMP DEFAULT NOW());').join()).toMatch(/TIMESTAMPTZ/);
    expect(lint('251_b.sql', 'CREATE TABLE t (a TIMESTAMPTZ, b TIMESTAMP WITH TIME ZONE);')).toEqual([]);
    expect(lint('120_c.sql', 'CREATE TABLE t (at TIMESTAMP);')).toEqual([]); // historical files are converted by 250
  });
});
