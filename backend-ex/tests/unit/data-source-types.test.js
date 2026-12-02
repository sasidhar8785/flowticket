import { describe, it, expect, vi } from 'vitest';
import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';
process.env.INTEGRATION_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
const {
  validateSelectStatement, parseConnectionString, connectionPreview, parseCsv, optionsFromFile, optionsFromPush,
  fetchDatabaseOptions, publicSourceRow, sourceCapabilities
} = await import('../../microservices/ticket-service/data-source-types.js');
const { signWebhookBody, verifyWebhookSignature } = await import('../../shared/webhook-signature.js');

describe('database source: the statement must be one read-only SELECT', () => {
  it.each([
    'SELECT id AS value, name AS label FROM departments',
    'select 1;',
    "WITH x AS (SELECT 1 AS value) SELECT * FROM x",
    "SELECT 'a; b' AS value",
    "SELECT 'drop table x' AS value"
  ])('accepts %s', (sql) => {
    expect(validateSelectStatement(sql)).toBe(sql.replace(/;\s*$/, ''));
  });

  it.each([
    ['', /Enter the SELECT/],
    ['SELECT 1; SELECT 2', /single statement/],
    ['UPDATE users SET name = 1', /must start with SELECT/],
    ['WITH d AS (DELETE FROM users RETURNING id) SELECT * FROM d', /DELETE/],
    ['SELECT * INTO t FROM users', /INTO/],
    ['SELECT 1 -- x', /Comments/],
    ['SELECT /* x */ 1', /Comments/],
    ['SELECT pg_sleep(5)', /pg_sleep/],
    ['SELECT pg_read_file(\'/etc/passwd\')', /pg_read_file/],
    ['SELECT $$x$$', /Dollar-quoted/],
    ["SELECT E'\\\\x'", /Escape strings/],
    ["SELECT 'unclosed", /unclosed quote/],
    ['SELECT 1 FOR UPDATE', /UPDATE/]
  ])('refuses %j', (sql, message) => {
    expect(() => validateSelectStatement(sql)).toThrow(message);
  });
});

describe('database source: connection strings', () => {
  it('parses a PostgreSQL URL and hides the password in the preview', () => {
    const c = parseConnectionString('postgres://reader:s3cret@db.example.com:6543/shop?sslmode=verify-full');
    expect(c).toMatchObject({ driver: 'postgres', host: 'db.example.com', port: 6543, database: 'shop', user: 'reader', password: 's3cret', sslmode: 'verify-full' });
    expect(connectionPreview(c)).toBe('postgres://reader@db.example.com:6543/shop?sslmode=verify-full');
    expect(connectionPreview(c)).not.toContain('s3cret');
  });
  it('requires TLS by default and refuses unknown options (no host= / options= tricks)', () => {
    expect(parseConnectionString('postgresql://u:p@h/db').sslmode).toBe('require');
    expect(() => parseConnectionString('postgres://u:p@h/db?host=/tmp')).toThrow(/not supported/);
    expect(() => parseConnectionString('postgres://u:p@h/db?options=-c%20x')).toThrow(/not supported/);
    expect(() => parseConnectionString('http://h/db')).toThrow(/postgres:\/\//);
    expect(() => parseConnectionString('postgres://u:p@h')).toThrow(/database name/);
    expect(() => parseConnectionString('nonsense')).toThrow();
  });
  it('only offers drivers that are installed (mysql2 is not)', () => {
    expect(sourceCapabilities().databaseDrivers).toEqual(['postgres']);
  });
});

describe('database source: fetch', () => {
  const fakeClient = (rows, calls = []) => ({
    on: () => {},
    connect: vi.fn(async () => calls.push('connect')),
    query: vi.fn(async (sql) => { calls.push(sql); return { rows: /LIMIT/.test(sql) ? rows : [] }; }),
    end: vi.fn(async () => calls.push('end'))
  });

  it('refuses private hosts before connecting', async () => {
    const createClient = vi.fn();
    await expect(fetchDatabaseOptions({ connectionString: 'postgres://u:p@10.0.0.5/db', query: 'select 1 as value' }, { createClient })).rejects.toThrow(/not allowed/);
    await expect(fetchDatabaseOptions({ connectionString: 'postgres://u:p@localhost/db', query: 'select 1 as value' }, { createClient })).rejects.toThrow(/Internal hostnames|not allowed/);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('runs inside a READ ONLY transaction, capped by LIMIT, and maps rows to options', async () => {
    const calls = [];
    const client = fakeClient([{ id: 1, name: 'Sales' }, { id: 2, name: 'IT' }], calls);
    const createClient = vi.fn(() => client);
    const result = await fetchDatabaseOptions(
      { connectionString: 'postgres://u:p@db.example.com/db?sslmode=disable', query: 'SELECT id, name FROM d;', valueField: 'id', labelField: 'name' },
      { createClient, resolveHost: async () => '93.184.216.34', env: { ...process.env, DATA_SOURCE_MAX_RECORDS: '10' } }
    );
    expect(result.options).toEqual([{ value: 1, label: 'Sales' }, { value: 2, label: 'IT' }]);
    expect(calls[1]).toBe('BEGIN READ ONLY');
    expect(calls.some((c) => /SELECT \* FROM \(SELECT id, name FROM d\) AS data_source_rows LIMIT 11/.test(c))).toBe(true);
    expect(calls.at(-1)).toBe('end');
    expect(createClient.mock.calls[0][0]).toMatchObject({ host: '93.184.216.34', ssl: false, database: 'db' });
  });

  it('reports truncation at the row cap', async () => {
    const rows = Array.from({ length: 4 }, (_, i) => ({ value: i }));
    const result = await fetchDatabaseOptions(
      { connectionString: 'postgres://u:p@db.example.com/db?sslmode=disable', query: 'select value from t' },
      { createClient: () => fakeClient(rows), resolveHost: async () => '93.184.216.34', env: { ...process.env, DATA_SOURCE_MAX_RECORDS: '3' } }
    );
    expect(result.truncated).toBe(true);
    expect(result.options).toHaveLength(3);
  });

  it('turns driver errors into short messages without secrets', async () => {
    const client = fakeClient([]);
    client.connect = vi.fn(async () => { throw Object.assign(new Error('password authentication failed for user "u" with p'), { code: '28P01' }); });
    await expect(fetchDatabaseOptions(
      { connectionString: 'postgres://u:p@db.example.com/db?sslmode=disable', query: 'select 1 as value' },
      { createClient: () => client, resolveHost: async () => '93.184.216.34' }
    )).rejects.toThrow('The database refused the user name or password');
  });
});

describe('file source', () => {
  it('parses CSV with quotes, semicolons and a BOM', () => {
    expect(parseCsv('﻿code;title\r\nA;"Alpha; first"\r\nB;"He said ""hi"""\r\n')).toEqual([['code', 'title'], ['A', 'Alpha; first'], ['B', 'He said "hi"']]);
  });
  it('maps CSV columns and JSON records to options', () => {
    const csv = optionsFromFile(Buffer.from('code,title\nA,Alpha\nB,Beta\n'), 'csv', { valueField: 'code', labelField: 'title' });
    expect(csv.options).toEqual([{ value: 'A', label: 'Alpha' }, { value: 'B', label: 'Beta' }]);
    const json = optionsFromFile(Buffer.from(JSON.stringify({ data: { items: [{ id: 1, name: 'x' }] } })), 'json', { dataPath: 'data.items' });
    expect(json.options).toEqual([{ value: 1, label: 'x' }]);
    const plain = optionsFromFile(Buffer.from('["a","b"]'), 'json');
    expect(plain.options.map((o) => o.value)).toEqual(['a', 'b']);
  });
  it('reports bad files', () => {
    expect(() => optionsFromFile(Buffer.from('{nope'), 'json')).toThrow(/not valid JSON/);
    expect(() => optionsFromFile(Buffer.from(''), 'csv')).toThrow();
    expect(() => optionsFromFile(Buffer.from('x'), 'xlsx')).toThrow(/CSV or JSON/);
  });
  it('caps the number of options', () => {
    const csv = `value\n${Array.from({ length: 50 }, (_, i) => i).join('\n')}`;
    const r = optionsFromFile(Buffer.from(csv), 'csv', { maxRecords: 10 });
    expect(r.options).toHaveLength(10);
    expect(r.truncated).toBe(true);
  });
});

describe('webhook source', () => {
  it('accepts arrays and { options } bodies', () => {
    expect(optionsFromPush([{ value: 'a', label: 'A' }]).options).toEqual([{ value: 'a', label: 'A' }]);
    expect(optionsFromPush({ options: ['x', 'y'] }).options).toHaveLength(2);
    expect(optionsFromPush({ payload: { items: [{ id: 1, name: 'n' }] } }, { dataPath: 'payload.items', valueField: 'id', labelField: 'name' }).options).toEqual([{ value: 1, label: 'n' }]);
    expect(() => optionsFromPush({ hello: 'world' })).toThrow(/JSON array/);
  });
  it('uses the shared HMAC scheme and rejects a tampered body or an old timestamp', () => {
    const secret = 'whsec_test';
    const body = '[{"value":"a"}]';
    const { timestamp, signature } = signWebhookBody(body, secret);
    expect(verifyWebhookSignature({ rawBody: body, signature, timestamp, secret }).valid).toBe(true);
    expect(verifyWebhookSignature({ rawBody: body + ' ', signature, timestamp, secret }).valid).toBe(false);
    const old = signWebhookBody(body, secret, Math.floor(Date.now() / 1000) - 3600);
    expect(verifyWebhookSignature({ rawBody: body, ...old, secret }).valid).toBe(false);
  });
});

describe('what the admin UI may see', () => {
  it('never exposes the sealed connection string or the sealed webhook secret', () => {
    const db = publicSourceRow({ id: 'i', source_type: 'database', db_config: { driver: 'postgres', connection_sealed: 'v1:aa:bb:cc', connection_preview: 'postgres://u@h:5432/d', query: 'select 1' } });
    expect(JSON.stringify(db)).not.toContain('v1:aa');
    expect(db.db_config).toMatchObject({ has_connection: true, connection_preview: 'postgres://u@h:5432/d' });
    const hook = publicSourceRow({ id: 'abc', source_type: 'webhook', webhook_config: { secret_sealed: 'v1:zz', secret_preview: 'whsec_1234…', delivery_count: 2 } });
    expect(JSON.stringify(hook)).not.toContain('v1:zz');
    expect(hook.webhook_config.endpoint).toBe('/api/custom-field-hooks/abc');
  });
});
