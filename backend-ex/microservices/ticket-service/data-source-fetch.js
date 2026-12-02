/**
 * Server-side fetching for custom field data sources (REST/JSON APIs that provide the selectable options of a field).
 *
 * Every outbound request made on behalf of a tenant goes through here, because the URL is tenant-controlled:
 *   - assertSafeUrl()          scheme / credentials / blocked address ranges (loopback, private, link-local, metadata)
 *   - ssrfSafeAxiosOptions()   connect-time address re-check (DNS rebinding) and NO redirects
 *   - timeout (socket idle) + an overall deadline, response size cap, record cap
 *   - request header allow-checks (no Host / Content-Length / hop-by-hop headers)
 * Errors are returned as short messages; response bodies and request headers (credentials) are never echoed back.
 *
 * Environment (all optional): DATA_SOURCE_TIMEOUT_MS (10000), DATA_SOURCE_MAX_BYTES (5 MiB), DATA_SOURCE_MAX_RECORDS (5000),
 * plus the shared OUTBOUND_ALLOW_HTTP / OUTBOUND_ALLOW_PRIVATE_HOSTS switches of shared/ssrf-guard.js.
 */

import axios from 'axios';
import { assertSafeUrl, ssrfSafeAxiosOptions, SsrfError } from '../../shared/ssrf-guard.js';

const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'expect', 'keep-alive']);
const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,100}$/;

export class DataSourceError extends Error {
  constructor(message, { statusCode = null, status = 400 } = {}) {
    super(message);
    this.name = 'DataSourceError';
    this.statusCode = statusCode; // HTTP status answered by the remote API, if any
    this.status = status; // HTTP status for OUR response
  }
}

const limits = (env = process.env) => ({
  timeoutMs: parseInt(env.DATA_SOURCE_TIMEOUT_MS, 10) || 10_000,
  maxBytes: parseInt(env.DATA_SOURCE_MAX_BYTES, 10) || 5 * 1024 * 1024,
  maxRecords: parseInt(env.DATA_SOURCE_MAX_RECORDS, 10) || 5000
});

// ---------------------------------------------------------------------------------------------------------------------
// Spec: the normalised request description. Built from a stored row or from an unsaved (flat) form body.
// ---------------------------------------------------------------------------------------------------------------------

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/**
 * @param {object} source flat data source fields: url, method, headers, query_params, request_body, data_path,
 *                        auth_config { type, credentials }, value_field, label_field, options_field
 */
export function buildSpec(source) {
  const method = String(source.method || 'GET').toUpperCase();
  if (!['GET', 'POST'].includes(method)) throw new DataSourceError('method must be GET or POST');
  if (typeof source.url !== 'string' || !source.url.trim()) throw new DataSourceError('url is required');
  if (source.source_type && source.source_type !== 'api') {
    throw new DataSourceError('Only REST API data sources are fetched over HTTP');
  }
  return {
    url: source.url.trim(),
    method,
    headers: asObject(source.headers),
    query: asObject(source.query_params),
    body: source.request_body ?? null,
    dataPath: source.data_path || source.options_field || null,
    valueField: source.value_field || null,
    labelField: source.label_field || null,
    auth: asObject(source.auth_config)
  };
}

function checkedHeaders(headers) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME_RE.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase()) || name.toLowerCase().startsWith('proxy-')) {
      throw new DataSourceError(`Header "${String(name).slice(0, 40)}" is not allowed`);
    }
    if (typeof value !== 'string' && typeof value !== 'number') throw new DataSourceError(`Header "${name}" must be text`);
    if (/[\r\n]/.test(String(value))) throw new DataSourceError(`Header "${name}" contains a line break`);
    out[name] = String(value);
  }
  return out;
}

/** Authentication headers from auth_config ({ type, credentials }). OAuth2 needs a token: see fetchOAuthToken(). */
export function authHeaders(auth, token = null) {
  const c = asObject(auth.credentials);
  const headers = {};
  switch (auth.type) {
    case 'bearer':
      if (c.token) headers.Authorization = `Bearer ${c.token}`;
      break;
    case 'api_key':
      if (c.apiKey) headers[c.apiKeyHeader || 'X-API-Key'] = c.apiKey;
      break;
    case 'basic':
      if (c.username && c.password) headers.Authorization = `Basic ${Buffer.from(`${c.username}:${c.password}`).toString('base64')}`;
      break;
    case 'custom':
      Object.assign(headers, asObject(c.customHeaders));
      break;
    case 'oauth2': {
      const t = token || c.token;
      if (t) headers.Authorization = `Bearer ${t}`;
      break;
    }
    default:
      break;
  }
  return headers;
}

// ---------------------------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------------------------

function translateError(error, what) {
  if (error instanceof DataSourceError) return error;
  if (error instanceof SsrfError || error?.cause instanceof SsrfError || error?.code === 'SSRF_BLOCKED') {
    return new DataSourceError(error instanceof SsrfError ? error.message : 'Target address is not allowed');
  }
  if (error?.code === 'ERR_CANCELED' || error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') return new DataSourceError(`${what} did not answer in time`, { status: 504 });
  if (/maxContentLength|maxBodyLength/i.test(error?.message || '')) return new DataSourceError(`${what} response is too large`);
  return new DataSourceError(`${what} could not be reached (${error?.code || 'network error'})`, { status: 502 });
}

async function send({ http, env, config, what, signal }) {
  const { timeoutMs, maxBytes } = limits(env);
  try {
    await assertSafeUrl(config.url);
    return await http.request({
      ...ssrfSafeAxiosOptions(),
      timeout: timeoutMs,
      signal: signal || AbortSignal.timeout(timeoutMs * 2),
      maxContentLength: maxBytes,
      maxBodyLength: 1024 * 1024,
      maxRedirects: 0,
      validateStatus: () => true,
      ...config
    });
  } catch (error) {
    throw translateError(error, what);
  }
}

/** OAuth2 client-credentials token (guarded like every other outbound call). */
export async function fetchOAuthToken(auth, { http = axios, env = process.env } = {}) {
  const c = asObject(auth.credentials);
  if (!c.tokenUrl || !c.clientId || !c.clientSecret) throw new DataSourceError('OAuth2 needs token URL, client id and client secret');
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret, ...(c.scope && { scope: c.scope }) });
  const res = await send({
    http, env, what: 'OAuth2 token endpoint',
    config: { url: c.tokenUrl, method: 'POST', data: body.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' } }
  });
  if (res.status < 200 || res.status >= 300 || typeof res.data?.access_token !== 'string') {
    throw new DataSourceError(`OAuth2 token request failed (HTTP ${res.status})`, { statusCode: res.status });
  }
  return res.data.access_token;
}

// ---------------------------------------------------------------------------------------------------------------------
// Records -> options
// ---------------------------------------------------------------------------------------------------------------------

function getPath(data, path) {
  if (!path) return data;
  let current = data;
  for (const part of String(path).split('.')) {
    if (current && typeof current === 'object' && Object.hasOwn(current, part)) current = current[part];
    else return undefined;
  }
  return current;
}

const VALUE_GUESS = ['value', 'id', 'key', 'code', 'name'];
const LABEL_GUESS = ['label', 'name', 'title', 'text', 'description'];

/** Turn the records of an API answer into [{ value, label }]; also reports the field names used. */
export function toOptions(records, { valueField = null, labelField = null, maxRecords = 5000 } = {}) {
  const first = records.find((r) => r && typeof r === 'object');
  const pick = (explicit, guesses) => explicit || (first ? guesses.find((g) => Object.hasOwn(first, g)) : null);
  const vf = pick(valueField, VALUE_GUESS);
  const lf = pick(labelField, LABEL_GUESS) || vf;
  const options = [];
  for (const record of records) {
    if (options.length >= maxRecords) break;
    if (record === null || record === undefined) continue;
    if (typeof record !== 'object') {
      options.push({ value: record, label: String(record) });
      continue;
    }
    if (!vf || record[vf] === undefined || record[vf] === null) continue;
    const value = record[vf];
    if (typeof value === 'object') continue;
    const label = record[lf];
    options.push({ value, label: label === undefined || label === null || typeof label === 'object' ? String(value) : String(label) });
  }
  return { options, valueField: vf, labelField: lf };
}

/**
 * Fetch a data source and return its options.
 * @returns {Promise<{options, recordCount, valueField, labelField, statusCode, responseTime, dataSize}>}
 * @throws DataSourceError
 */
export async function fetchDataSource(spec, { http = axios, env = process.env } = {}) {
  const started = Date.now();
  const { maxRecords } = limits(env);

  let token = null;
  if (spec.auth.type === 'oauth2' && !asObject(spec.auth.credentials).token) token = await fetchOAuthToken(spec.auth, { http, env });

  const headers = checkedHeaders({ Accept: 'application/json', ...(spec.body != null ? { 'Content-Type': 'application/json' } : {}), ...spec.headers, ...authHeaders(spec.auth, token) });
  const res = await send({
    http, env, what: 'The data source',
    config: {
      url: spec.url, method: spec.method, headers, params: spec.query,
      ...(spec.method === 'POST' && spec.body != null ? { data: spec.body } : {})
    }
  });
  const responseTime = Date.now() - started;

  if (res.status < 200 || res.status >= 300) throw new DataSourceError(`The data source answered HTTP ${res.status}`, { statusCode: res.status, status: 502 });
  if (res.data === null || typeof res.data !== 'object') throw new DataSourceError('The data source did not return JSON', { statusCode: res.status, status: 502 });

  const extracted = getPath(res.data, spec.dataPath);
  if (extracted === undefined) throw new DataSourceError(`Nothing found at data path "${spec.dataPath}" in the response`, { statusCode: res.status, status: 502 });
  const records = Array.isArray(extracted) ? extracted : [extracted];
  const { options, valueField, labelField } = toOptions(records, { valueField: spec.valueField, labelField: spec.labelField, maxRecords });
  if (options.length === 0 && records.length > 0) {
    throw new DataSourceError('The records have no usable value field. Set the value field of the data source.', { statusCode: res.status });
  }
  return {
    options, recordCount: options.length, valueField, labelField, statusCode: res.status, responseTime,
    dataSize: Buffer.byteLength(JSON.stringify(res.data)), totalRecords: records.length
  };
}
