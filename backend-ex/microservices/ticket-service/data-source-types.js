/**
 * Database, File and Webhook data sources of custom fields (REST API sources live in data-source-fetch.js).
 *
 *   database   a read-only SELECT against an external PostgreSQL (MySQL only when the mysql2 driver is installed).
 *              The connection string is stored encrypted (shared/secret-box.js, tenant id as authenticated data) and never
 *              returned. The host passes the SSRF guard (and is pinned to the checked address), the statement must be ONE
 *              SELECT / WITH ... SELECT (no comments, no data-changing keywords), it runs inside a READ ONLY transaction
 *              with a statement timeout, wrapped in a LIMIT so a huge table cannot flood the cache.
 *   file       a CSV or JSON file uploaded in the admin UI (JSON body with the file as base64), parsed into the option cache.
 *              Excel (.xlsx) needs the xlsx package, which only reports-service ships, so it is not offered here.
 *   webhook    a push endpoint per source: POST /api/custom-field-hooks/:id signed with the source's secret
 *              (X-Webhook-Timestamp / X-Webhook-Signature, shared/webhook-signature.js) replaces the cached options.
 *
 * Environment (optional): DATA_SOURCE_DB_TIMEOUT_MS (8000), DATA_SOURCE_MAX_RECORDS (5000), DATA_SOURCE_FILE_MAX_BYTES (5 MiB),
 * DATA_SOURCE_HOOK_MAX_BYTES (2 MiB), DATA_SOURCE_HOOKS_PER_MINUTE (30).
 */

import crypto from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import { createRequire } from 'node:module';
import pg from 'pg';
import rateLimit from 'express-rate-limit';
import { seal, open, isSecretBoxConfigured } from '../../shared/secret-box.js';
import { assertSafeUrl, isBlockedAddress, SsrfError } from '../../shared/ssrf-guard.js';
import { verifyWebhookSignature } from '../../shared/webhook-signature.js';
import { successResponse } from '../shared/utils.js';
import { TENANT_ADMIN_ROLES } from '../shared/auth.js';
import { DataSourceError, toOptions } from './data-source-fetch.js';

const require = createRequire(import.meta.url);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SOURCE_TYPES = ['api', 'database', 'file', 'webhook'];
export const HOOK_PATH_PREFIX = '/api/custom-field-hooks';

const limits = (env = process.env) => ({
  dbTimeoutMs: parseInt(env.DATA_SOURCE_DB_TIMEOUT_MS, 10) || 8000,
  maxRecords: parseInt(env.DATA_SOURCE_MAX_RECORDS, 10) || 5000,
  maxFileBytes: parseInt(env.DATA_SOURCE_FILE_MAX_BYTES, 10) || 5 * 1024 * 1024,
  maxHookBytes: parseInt(env.DATA_SOURCE_HOOK_MAX_BYTES, 10) || 2 * 1024 * 1024
});

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// ---------------------------------------------------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------------------------------------------------

function mysqlInstalled() {
  try {
    require.resolve('mysql2');
    return true;
  } catch {
    return false;
  }
}

/** What this server can do: only drivers that are installed are offered. */
export function sourceCapabilities(env = process.env) {
  const l = limits(env);
  return {
    sourceTypes: SOURCE_TYPES,
    databaseDrivers: ['postgres', ...(mysqlInstalled() ? ['mysql'] : [])],
    fileFormats: ['csv', 'json'],
    encryptionConfigured: isSecretBoxConfigured(env),
    maxRecords: l.maxRecords,
    maxFileBytes: l.maxFileBytes,
    dbTimeoutMs: l.dbTimeoutMs,
    hookPathPrefix: HOOK_PATH_PREFIX
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------------------------------------------------

/** Parses postgres://user:pass@host:5432/db?sslmode=require. Only the sslmode parameter is accepted. */
export function parseConnectionString(raw) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw new DataSourceError('The connection string is not valid. Use postgres://user:password@host:5432/database');
  }
  const scheme = url.protocol.replace(':', '');
  const driver = scheme === 'postgres' || scheme === 'postgresql' ? 'postgres' : scheme === 'mysql' ? 'mysql' : null;
  if (!driver) throw new DataSourceError('The connection string must start with postgres:// or mysql://');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!host) throw new DataSourceError('The connection string has no host');
  if (!database) throw new DataSourceError('The connection string has no database name');
  const sslmode = url.searchParams.get('sslmode') || 'require';
  for (const key of url.searchParams.keys()) {
    if (key !== 'sslmode') throw new DataSourceError(`The connection string option "${key.slice(0, 30)}" is not supported (only sslmode)`);
  }
  if (!['disable', 'require', 'verify-full'].includes(sslmode)) throw new DataSourceError('sslmode must be disable, require or verify-full');
  const port = url.port ? parseInt(url.port, 10) : driver === 'mysql' ? 3306 : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new DataSourceError('The port is not valid');
  return {
    driver, host, port, database, sslmode,
    user: decodeURIComponent(url.username || ''),
    password: decodeURIComponent(url.password || '')
  };
}

/** The connection string without its password, for display. */
export function connectionPreview(parsed) {
  const scheme = parsed.driver === 'mysql' ? 'mysql' : 'postgres';
  return `${scheme}://${parsed.user ? `${parsed.user}@` : ''}${parsed.host}:${parsed.port}/${parsed.database}${parsed.sslmode !== 'require' ? `?sslmode=${parsed.sslmode}` : ''}`;
}

const FORBIDDEN_SQL_WORDS = new Set([
  'insert', 'update', 'delete', 'drop', 'alter', 'create', 'truncate', 'grant', 'revoke', 'copy', 'call', 'do', 'execute',
  'merge', 'vacuum', 'analyze', 'lock', 'set', 'reset', 'listen', 'notify', 'unlisten', 'begin', 'commit', 'rollback',
  'savepoint', 'prepare', 'deallocate', 'declare', 'into', 'refresh', 'reindex', 'cluster', 'comment', 'security', 'discard'
]);
const FORBIDDEN_SQL_FUNCTIONS = /^(pg_read|pg_ls|pg_stat_file|pg_terminate|pg_cancel|pg_reload|pg_sleep|pg_advisory|lo_|dblink|set_config|current_setting|query_to_xml|pg_logical|pg_create|pg_drop|pg_switch|pg_promote)/i;

/**
 * Checks that `sql` is a single read-only statement and returns it without a trailing semicolon.
 * This is a defence in depth: the statement additionally runs in a READ ONLY transaction on the remote server.
 * @throws DataSourceError
 */
export function validateSelectStatement(sql) {
  const text = String(sql ?? '').trim();
  if (!text) throw new DataSourceError('Enter the SELECT statement that returns the options');
  if (text.length > 4000) throw new DataSourceError('The statement is too long (4000 characters at most)');
  if (/--|\/\*|\*\//.test(text.replace(/'(?:[^']|'')*'/g, "''"))) throw new DataSourceError('Comments are not allowed in the statement');
  if (/\$[A-Za-z_]*\$/.test(text.replace(/'(?:[^']|'')*'/g, "''"))) throw new DataSourceError('Dollar-quoted text is not allowed in the statement');
  if (/\bE'/i.test(text)) throw new DataSourceError('Escape strings (E\'...\') are not allowed in the statement');

  // Blank out string literals and quoted identifiers so words inside them are not mistaken for keywords.
  let scrubbed = '';
  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= text.length) throw new DataSourceError('The statement has an unclosed quote');
        if (text[j] === ch && text[j + 1] === ch) j += 2;
        else if (text[j] === ch) break;
        else j += 1;
      }
      scrubbed += ch === '"' ? ' ident ' : " '' ";
      i = j + 1;
    } else {
      scrubbed += ch;
      i += 1;
    }
  }

  const semicolons = scrubbed.split(';').length - 1;
  if (semicolons > 1 || (semicolons === 1 && !scrubbed.trimEnd().endsWith(';'))) {
    throw new DataSourceError('Only a single statement is allowed');
  }
  const body = scrubbed.replace(/;\s*$/, '').trim();
  const words = body.toLowerCase().match(/[a-z_][a-z0-9_]*/g) || [];
  if (!['select', 'with'].includes(words[0])) throw new DataSourceError('The statement must start with SELECT (or WITH ... SELECT)');
  for (const word of words) {
    if (FORBIDDEN_SQL_WORDS.has(word)) throw new DataSourceError(`"${word.toUpperCase()}" is not allowed: data sources are read-only`);
    if (FORBIDDEN_SQL_FUNCTIONS.test(word)) throw new DataSourceError(`The function "${word}" is not allowed in a data source statement`);
  }
  return text.replace(/;\s*$/, '');
}

/** Host check: SSRF guard, then the address that was checked is the one that is connected to (no DNS rebinding). */
export async function resolveSafeHost(host, env = process.env) {
  const allowPrivate = env.OUTBOUND_ALLOW_PRIVATE_HOSTS === 'true';
  const literal = net.isIP(host) === 6 ? `[${host}]` : host;
  try {
    await assertSafeUrl(`https://${literal}`, { allowHttp: false, allowPrivate });
    if (net.isIP(host)) return host;
    const addresses = await dns.promises.lookup(host, { all: true });
    if (!allowPrivate && addresses.some((a) => isBlockedAddress(a.address))) throw new SsrfError('Target address is not allowed');
    return (addresses.find((a) => a.family === 4) || addresses[0]).address;
  } catch (error) {
    if (error instanceof SsrfError) throw new DataSourceError(error.message === 'URL must use https' ? 'Target address is not allowed' : error.message);
    throw new DataSourceError('The database host could not be resolved');
  }
}

function pgFailure(error) {
  const code = error?.code;
  if (error instanceof DataSourceError) return error;
  if (code === '28P01' || code === '28000') return new DataSourceError('The database refused the user name or password');
  if (code === '3D000') return new DataSourceError('That database does not exist on the server');
  if (code === '42P01') return new DataSourceError('The statement refers to a table that does not exist');
  if (code === '42501') return new DataSourceError('The database user is not allowed to read that data');
  if (code === '25006') return new DataSourceError('The statement tried to change data. Data sources are read-only');
  if (code === '57014') return new DataSourceError('The query took too long and was stopped');
  if (['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ETIMEDOUT', 'ECONNRESET'].includes(code) || /timeout/i.test(error?.message || '')) {
    return new DataSourceError(`The database could not be reached (${code || 'timeout'})`, { status: 502 });
  }
  if (/SSL|ssl/.test(error?.message || '')) return new DataSourceError('The secure connection to the database failed. Check the sslmode of the connection string');
  if (typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)) return new DataSourceError(`The query failed: ${String(error.message).slice(0, 200)}`);
  return new DataSourceError('The database query failed', { status: 502 });
}

/**
 * Runs the statement and returns options.
 * @param {{connectionString: string, query: string, valueField?: string, labelField?: string}} config
 * @param {{env?: object, createClient?: Function, resolveHost?: Function}} deps injectable for tests
 */
export async function fetchDatabaseOptions(config, deps = {}) {
  const env = deps.env || process.env;
  const { dbTimeoutMs, maxRecords } = limits(env);
  const started = Date.now();
  const conn = parseConnectionString(config.connectionString);
  if (conn.driver === 'mysql') {
    if (!mysqlInstalled()) throw new DataSourceError('MySQL is not available on this server (the mysql2 driver is not installed). Use PostgreSQL.');
    throw new DataSourceError('MySQL sources are not enabled on this server');
  }
  const statement = validateSelectStatement(config.query);
  const address = await (deps.resolveHost || resolveSafeHost)(conn.host, env);

  const client = (deps.createClient || ((o) => new pg.Client(o)))({
    host: address,
    port: conn.port,
    user: conn.user,
    password: conn.password,
    database: conn.database,
    ssl: conn.sslmode === 'disable' ? false : { servername: net.isIP(conn.host) ? undefined : conn.host, rejectUnauthorized: conn.sslmode === 'verify-full' },
    connectionTimeoutMillis: dbTimeoutMs,
    statement_timeout: dbTimeoutMs,
    query_timeout: dbTimeoutMs + 1000,
    application_name: 'flowticket-data-source'
  });
  client.on?.('error', () => {});
  let rows;
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${Math.floor(dbTimeoutMs)}`);
    const result = await client.query(`SELECT * FROM (${statement}) AS data_source_rows LIMIT ${maxRecords + 1}`);
    rows = result.rows;
    await client.query('ROLLBACK');
  } catch (error) {
    throw pgFailure(error);
  } finally {
    try {
      await client.end();
    } catch {
      /* already closed */
    }
  }
  const truncated = rows.length > maxRecords;
  const records = truncated ? rows.slice(0, maxRecords) : rows;
  const { options, valueField, labelField } = toOptions(records, { valueField: config.valueField, labelField: config.labelField, maxRecords });
  if (options.length === 0 && records.length > 0) {
    throw new DataSourceError('The rows have no usable value column. Select a column named "value", or set the value column of the data source.');
  }
  return {
    options, recordCount: options.length, valueField, labelField, truncated, statusCode: null,
    responseTime: Date.now() - started, dataSize: Buffer.byteLength(JSON.stringify(options)), totalRecords: records.length
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Files and pushed payloads
// ---------------------------------------------------------------------------------------------------------------------

/** RFC 4180 CSV parser (quotes, doubled quotes, CRLF, BOM); the delimiter is detected from the header line. */
export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] || '';
  const delimiter = [',', ';', '\t', '|'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (quoted) throw new DataSourceError('The CSV file has an unclosed quote');
  row.push(cell);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

function getPath(data, path) {
  if (!path) return data;
  let current = data;
  for (const part of String(path).split('.')) {
    if (current && typeof current === 'object' && Object.hasOwn(current, part)) current = current[part];
    else return undefined;
  }
  return current;
}

/** Turns an uploaded file (csv | json) into options. */
export function optionsFromFile(buffer, format, { valueField = null, labelField = null, dataPath = null, maxRecords = 5000 } = {}) {
  let records;
  if (format === 'csv') {
    const rows = parseCsv(buffer.toString('utf8'));
    if (rows.length === 0) throw new DataSourceError('The CSV file is empty');
    const [header, ...body] = rows;
    if (header.length === 1 && !valueField) {
      records = body.map((r) => r[0]).filter((v) => v !== '' && v !== undefined);
      if (!/^(value|label|name|id|code)$/i.test(header[0])) records.unshift(header[0]); // a single column without a header row
    } else {
      const names = header.map((h) => h.trim());
      records = body.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? ''])));
    }
  } else if (format === 'json') {
    let parsed;
    try {
      parsed = JSON.parse(buffer.toString('utf8'));
    } catch {
      throw new DataSourceError('The file is not valid JSON');
    }
    const extracted = getPath(parsed, dataPath);
    if (extracted === undefined) throw new DataSourceError(`Nothing found at "${dataPath}" in the JSON file`);
    records = Array.isArray(extracted) ? extracted : Array.isArray(extracted?.options) ? extracted.options : [extracted];
  } else {
    throw new DataSourceError('Upload a CSV or JSON file');
  }
  const { options, valueField: vf, labelField: lf } = toOptions(records, { valueField, labelField, maxRecords });
  if (options.length === 0) throw new DataSourceError(records.length ? 'No usable value column was found. Set the value field of the data source.' : 'The file has no rows');
  return { options, recordCount: options.length, valueField: vf, labelField: lf, truncated: records.length > maxRecords };
}

/** Body of a webhook push -> options. Accepts an array, or { options | data | records | items: [...] }. */
export function optionsFromPush(body, { valueField = null, labelField = null, dataPath = null, maxRecords = 5000 } = {}) {
  let extracted = body;
  if (dataPath) extracted = getPath(body, dataPath);
  else if (!Array.isArray(body) && body && typeof body === 'object') {
    extracted = ['options', 'data', 'records', 'items'].map((k) => body[k]).find(Array.isArray);
  }
  if (!Array.isArray(extracted)) throw new DataSourceError(dataPath ? `Nothing found at "${dataPath}" in the pushed JSON` : 'Send a JSON array, or an object with an "options" array');
  const { options, valueField: vf, labelField: lf } = toOptions(extracted, { valueField, labelField, maxRecords });
  if (options.length === 0 && extracted.length > 0) throw new DataSourceError('The pushed records have no usable value field');
  return { options, recordCount: options.length, valueField: vf, labelField: lf, truncated: extracted.length > maxRecords };
}

// ---------------------------------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------------------------------

/** A data source row as the admin UI may see it: no sealed secrets, plus the webhook endpoint. */
export function publicSourceRow(row) {
  const { db_config: db, file_config: file, webhook_config: hook, ...rest } = row;
  const out = { ...rest };
  if (row.source_type === 'database') {
    const c = asObject(db);
    out.db_config = { driver: c.driver || 'postgres', connection_preview: c.connection_preview || '', query: c.query || '', has_connection: !!c.connection_sealed };
  } else if (row.source_type === 'file') {
    out.file_config = asObject(file);
  } else if (row.source_type === 'webhook') {
    const c = asObject(hook);
    out.webhook_config = {
      endpoint: `${HOOK_PATH_PREFIX}/${row.id}`,
      secret_preview: c.secret_preview || null,
      rotated_at: c.rotated_at || null,
      last_delivery_at: c.last_delivery_at || null,
      delivery_count: c.delivery_count || 0
    };
  }
  return out;
}

const newWebhookSecret = () => `whsec_${crypto.randomBytes(24).toString('base64url')}`;

function sealedWebhookConfig(secret, tenantId, previous = {}) {
  return {
    ...previous,
    secret_sealed: seal(secret, String(tenantId)),
    secret_preview: `${secret.slice(0, 10)}…`,
    rotated_at: new Date().toISOString(),
    delivery_count: previous.delivery_count || 0,
    last_delivery_at: previous.last_delivery_at || null
  };
}

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function commonFields(body) {
  const name = text(body.name, 255);
  if (!name) return { error: 'Name is required' };
  return {
    value: {
      name,
      description: text(body.description, 2000) || null,
      value_field: text(body.value_field, 100) || null,
      label_field: text(body.label_field, 100) || null,
      data_path: text(body.data_path, 255) || null
    }
  };
}

/**
 * Creates a database / file / webhook source. Returns { row, webhookSecret? }; throws DataSourceError for bad input.
 */
export async function createTypedSource(pool, tenantId, body, env = process.env) {
  const type = body.source_type;
  const common = commonFields(body);
  if (common.error) throw new DataSourceError(common.error);
  const c = common.value;
  const id = crypto.randomUUID();
  let url;
  let dbConfig = {};
  let fileConfig = {};
  let webhookConfig = {};
  let webhookSecret = null;
  let cacheMs = 300_000;

  if (type === 'database') {
    const cfg = asObject(body.db_config);
    if (!isSecretBoxConfigured(env)) throw new DataSourceError('Database sources need INTEGRATION_ENCRYPTION_KEY to be set on the server, to store the connection string encrypted', { status: 503 });
    const parsed = parseConnectionString(cfg.connection_string);
    await resolveSafeHost(parsed.host, env); // refuse private / internal hosts at save time too
    const query = validateSelectStatement(cfg.query);
    dbConfig = { driver: parsed.driver, connection_sealed: seal(cfg.connection_string.trim(), String(tenantId)), connection_preview: connectionPreview(parsed), query };
    url = connectionPreview(parsed);
    const ttl = parseInt(body.cache_duration_ms, 10);
    if (Number.isFinite(ttl) && ttl >= 0) cacheMs = ttl;
  } else if (type === 'file') {
    url = 'upload:pending';
    fileConfig = { format: ['csv', 'json'].includes(body.file_config?.format) ? body.file_config.format : null };
  } else if (type === 'webhook') {
    if (!isSecretBoxConfigured(env)) throw new DataSourceError('Webhook sources need INTEGRATION_ENCRYPTION_KEY to be set on the server, to store the signing secret encrypted', { status: 503 });
    webhookSecret = newWebhookSecret();
    webhookConfig = sealedWebhookConfig(webhookSecret, tenantId);
    url = `${HOOK_PATH_PREFIX}/${id}`;
  } else {
    throw new DataSourceError('Unsupported source type');
  }

  const r = await pool.query(
    `INSERT INTO custom_field_data_sources
       (id, tenant_id, name, description, source_type, url, method, auth_config, db_config, file_config, webhook_config,
        data_path, value_field, label_field, cache_duration_ms, sync_status)
     VALUES ($1, $2, $3, $4, $5, $6, 'GET', '{"type":"none","credentials":{}}'::jsonb, $7, $8, $9, $10, $11, $12, $13, 'idle')
     RETURNING *`,
    [id, tenantId, c.name, c.description, type, url, JSON.stringify(dbConfig), JSON.stringify(fileConfig), JSON.stringify(webhookConfig),
      c.data_path, c.value_field, c.label_field, cacheMs]
  );
  return { row: r.rows[0], webhookSecret };
}

/** Updates a database / file / webhook source (the type itself cannot change). */
export async function updateTypedSource(pool, tenantId, existing, body, env = process.env) {
  const c = commonFields({ ...existing, ...body, name: body.name ?? existing.name });
  if (c.error) throw new DataSourceError(c.error);
  const sets = { ...c.value };
  if (body.value_field === undefined) sets.value_field = existing.value_field;
  if (body.label_field === undefined) sets.label_field = existing.label_field;
  if (body.data_path === undefined) sets.data_path = existing.data_path;
  if (body.description === undefined) sets.description = existing.description;

  if (existing.source_type === 'database') {
    const cfg = asObject(body.db_config);
    const stored = asObject(existing.db_config);
    const next = { ...stored };
    if (cfg.connection_string) {
      if (!isSecretBoxConfigured(env)) throw new DataSourceError('INTEGRATION_ENCRYPTION_KEY is not set on the server', { status: 503 });
      const parsed = parseConnectionString(cfg.connection_string);
      await resolveSafeHost(parsed.host, env);
      next.driver = parsed.driver;
      next.connection_sealed = seal(cfg.connection_string.trim(), String(tenantId));
      next.connection_preview = connectionPreview(parsed);
      sets.url = next.connection_preview;
    }
    if (cfg.query !== undefined) next.query = validateSelectStatement(cfg.query);
    sets.db_config = JSON.stringify(next);
    const ttl = parseInt(body.cache_duration_ms, 10);
    if (Number.isFinite(ttl) && ttl >= 0) sets.cache_duration_ms = ttl;
  }
  if (existing.source_type === 'file' && body.file_config?.format && ['csv', 'json'].includes(body.file_config.format)) {
    sets.file_config = JSON.stringify({ ...asObject(existing.file_config), format: body.file_config.format });
  }

  const entries = Object.entries(sets);
  const assignments = entries.map(([k], i) => `${k} = $${i + 1}`).join(', ');
  const r = await pool.query(
    `UPDATE custom_field_data_sources SET ${assignments}, updated_at = NOW() WHERE id = $${entries.length + 1} AND tenant_id = $${entries.length + 2} RETURNING *`,
    [...entries.map(([, v]) => v), existing.id, tenantId]
  );
  return r.rows[0];
}

async function replaceOptionsCache(pool, row, tenantId, result, { expires = null } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM data_source_cache WHERE data_source_id = $1 AND tenant_id = $2', [row.id, String(tenantId)]);
    await client.query(
      `INSERT INTO data_source_cache (data_source_id, tenant_id, cache_key, value_field, label_field, raw_data, cached_at, expires_at)
       VALUES ($1, $2, 'options', 'value', 'label', $3, NOW(), $4)`,
      [row.id, String(tenantId), JSON.stringify(result.options), expires]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** The connection string of a stored database source (decrypted). */
export function storedConnectionString(row) {
  const sealed = asObject(row.db_config).connection_sealed;
  if (!sealed) throw new DataSourceError('This data source has no connection string yet');
  try {
    return open(sealed, String(row.tenant_id));
  } catch {
    throw new DataSourceError('The stored connection string cannot be decrypted (was the encryption key changed?). Enter it again.');
  }
}

/** Database source row -> options (used by sync, test and the lazy refresh of field options). */
export function fetchStoredDatabaseOptions(row, deps = {}) {
  return fetchDatabaseOptions({
    connectionString: storedConnectionString(row),
    query: asObject(row.db_config).query,
    valueField: row.value_field,
    labelField: row.label_field
  }, deps);
}

// ---------------------------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------------------------

export function registerDataSourceTypeRoutes(app, { pool, authenticateToken, getRequestTenantId, env = process.env }) {
  const requireAdmin = (req, res, next) =>
    TENANT_ADMIN_ROLES.includes(req.user?.role) ? next() : res.status(403).json({ success: false, error: 'Admin access required' });
  const l = () => limits(env);

  const loadRow = async (req, res) => {
    if (!UUID_RE.test(req.params.id)) { res.status(404).json({ success: false, error: 'Data source not found' }); return null; }
    const r = await pool.query('SELECT * FROM custom_field_data_sources WHERE id = $1 AND tenant_id = $2', [req.params.id, getRequestTenantId(req)]);
    if (!r.rows[0]) { res.status(404).json({ success: false, error: 'Data source not found' }); return null; }
    return r.rows[0];
  };

  const uploadLimiter = rateLimit({
    windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => `dsu:${req.user?.tenantId || 'anon'}`,
    message: { success: false, error: 'Too many uploads, try again in a minute' }
  });

  app.get('/custom-fields/data-sources/capabilities', authenticateToken, requireAdmin, (req, res) => {
    res.json(successResponse(sourceCapabilities(env)));
  });

  // Upload a CSV / JSON file: { filename, content_base64, format? }. Replaces the cached options of the source.
  app.post('/custom-fields/data-sources/:id/file', authenticateToken, requireAdmin, uploadLimiter, async (req, res) => {
    try {
      const row = await loadRow(req, res);
      if (!row) return;
      if (row.source_type !== 'file') return res.status(400).json({ success: false, error: 'This data source is not a file source' });
      const { filename, content_base64: content } = req.body || {};
      if (typeof content !== 'string' || !content) return res.status(400).json({ success: false, error: 'Choose a file to upload' });
      const buffer = Buffer.from(content, 'base64');
      if (buffer.length === 0) return res.status(400).json({ success: false, error: 'The file is empty' });
      if (buffer.length > l().maxFileBytes) return res.status(413).json({ success: false, error: `The file is too large (${Math.round(l().maxFileBytes / 1048576)} MB at most)` });
      const name = text(filename, 200) || 'upload';
      const ext = name.toLowerCase().split('.').pop();
      const format = req.body.format || (ext === 'json' ? 'json' : ext === 'csv' || ext === 'txt' ? 'csv' : ext === 'xlsx' || ext === 'xls' ? 'xlsx' : null);
      if (format === 'xlsx') return res.status(400).json({ success: false, error: 'Excel files are not supported here. Save the sheet as CSV and upload that.' });
      try {
        const result = optionsFromFile(buffer, format, { valueField: row.value_field, labelField: row.label_field, dataPath: row.data_path, maxRecords: l().maxRecords });
        await replaceOptionsCache(pool, row, getRequestTenantId(req), result);
        const cfg = { ...asObject(row.file_config), format, filename: name, size: buffer.length, uploaded_at: new Date().toISOString(), rows: result.recordCount, truncated: result.truncated };
        const updated = await pool.query(
          `UPDATE custom_field_data_sources SET file_config = $3, url = $4, last_sync_at = NOW(), sync_status = 'success', cached_record_count = $5, updated_at = NOW()
            WHERE id = $1 AND tenant_id = $2 RETURNING *`,
          [row.id, row.tenant_id, JSON.stringify(cfg), `upload:${name}`.slice(0, 250), result.recordCount]
        );
        res.json(successResponse({ success: true, recordCount: result.recordCount, sampleData: result.options.slice(0, 10), truncated: result.truncated, source: publicSourceRow(updated.rows[0]) }, `Loaded ${result.recordCount} options`));
      } catch (error) {
        if (!(error instanceof DataSourceError)) throw error;
        res.json(successResponse({ success: false, recordCount: 0, errors: [error.message] }));
      }
    } catch (error) {
      console.error('data source file upload failed:', error);
      res.status(500).json({ success: false, error: 'Failed to load the file' });
    }
  });

  // Rotate the webhook signing secret (shown once)
  app.post('/custom-fields/data-sources/:id/webhook/rotate', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const row = await loadRow(req, res);
      if (!row) return;
      if (row.source_type !== 'webhook') return res.status(400).json({ success: false, error: 'This data source is not a webhook source' });
      if (!isSecretBoxConfigured(env)) return res.status(503).json({ success: false, error: 'INTEGRATION_ENCRYPTION_KEY is not set on the server' });
      const secret = newWebhookSecret();
      const cfg = sealedWebhookConfig(secret, row.tenant_id, asObject(row.webhook_config));
      const updated = await pool.query('UPDATE custom_field_data_sources SET webhook_config = $3, updated_at = NOW() WHERE id = $1 AND tenant_id = $2 RETURNING *', [row.id, row.tenant_id, JSON.stringify(cfg)]);
      res.json(successResponse({ secret, source: publicSourceRow(updated.rows[0]) }, 'Signing secret rotated. Copy it now: it is shown once.'));
    } catch (error) {
      console.error('webhook secret rotation failed:', error);
      res.status(500).json({ success: false, error: 'Failed to rotate the secret' });
    }
  });

  // Public push endpoint (reached as POST /api/custom-field-hooks/:id through the gateway, which strips every header but the
  // signature ones): the HMAC of the exact body is the credential.
  const hookLimiter = rateLimit({
    windowMs: 60_000, limit: parseInt(env.DATA_SOURCE_HOOKS_PER_MINUTE, 10) || 30, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => `dsh:${req.params.id}`,
    message: { success: false, code: 'RATE_LIMITED', error: 'Too many pushes, try again in a minute' }
  });
  app.post('/hooks/data-sources/:id', hookLimiter, async (req, res) => {
    const invalid = () => res.status(401).json({ success: false, code: 'INVALID_SIGNATURE', error: 'Invalid webhook signature' });
    try {
      if (!UUID_RE.test(req.params.id)) return invalid();
      const raw = req.rawBody;
      if (!raw || raw.length === 0) return res.status(400).json({ success: false, error: 'Send a JSON body' });
      if (raw.length > l().maxHookBytes) return res.status(413).json({ success: false, code: 'PAYLOAD_TOO_LARGE', error: 'Payload too large' });
      const found = await pool.query(`SELECT * FROM custom_field_data_sources WHERE id = $1 AND source_type = 'webhook'`, [req.params.id]);
      const row = found.rows[0];
      const sealed = asObject(row?.webhook_config).secret_sealed;
      if (!row || !sealed) return invalid();
      let secret;
      try {
        secret = open(sealed, String(row.tenant_id), env);
      } catch {
        return invalid();
      }
      const verdict = verifyWebhookSignature({
        rawBody: raw.toString('utf8'), signature: req.headers['x-webhook-signature'], timestamp: req.headers['x-webhook-timestamp'], secret
      });
      if (!verdict.valid) return invalid();

      let body;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return res.status(400).json({ success: false, error: 'The body is not valid JSON' });
      }
      let result;
      try {
        result = optionsFromPush(body, { valueField: row.value_field, labelField: row.label_field, dataPath: row.data_path, maxRecords: l().maxRecords });
      } catch (error) {
        if (error instanceof DataSourceError) {
          await pool.query(`UPDATE custom_field_data_sources SET sync_status = 'error', updated_at = NOW() WHERE id = $1`, [row.id]).catch(() => {});
          return res.status(422).json({ success: false, error: error.message });
        }
        throw error;
      }
      await replaceOptionsCache(pool, row, row.tenant_id, result);
      const cfg = { ...asObject(row.webhook_config), last_delivery_at: new Date().toISOString(), delivery_count: (asObject(row.webhook_config).delivery_count || 0) + 1 };
      await pool.query(
        `UPDATE custom_field_data_sources SET webhook_config = $2, last_sync_at = NOW(), sync_status = 'success', cached_record_count = $3, updated_at = NOW() WHERE id = $1`,
        [row.id, JSON.stringify(cfg), result.recordCount]
      );
      res.json({ success: true, recordCount: result.recordCount, truncated: result.truncated });
    } catch (error) {
      console.error('data source webhook failed:', error.message);
      res.status(500).json({ success: false, error: 'Failed to process the push' });
    }
  });
}
