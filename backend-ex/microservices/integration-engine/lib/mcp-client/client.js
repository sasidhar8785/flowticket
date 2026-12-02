/**
 * MCP client runtime: connect to ONE remote MCP server for the duration of one operation (list tools / call a tool).
 *
 * Uses the official TypeScript SDK. Transports:
 *   http  Streamable HTTP (current spec)
 *   sse   legacy HTTP+SSE (older servers)
 *   auto  Streamable HTTP first, then SSE when the server does not speak it (HTTP 400/404/405 or a failed handshake).
 *         Authentication failures (401/403), SSRF refusals and timeouts are never retried on the other transport.
 * stdio (running a local command) is intentionally NOT supported: it would let a tenant admin execute arbitrary commands on
 * the FlowTicket server.
 *
 * Every network request of the SDK goes through guarded-fetch.js (SSRF guard, response size cap). Connecting and calling
 * have their own timeouts. Errors are turned into plain-language McpClientError objects with all secrets masked.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { createGuardedFetch, SsrfError, ResponseTooLargeError } from './guarded-fetch.js';
import { redactSecrets } from './redact.js';
import { sanitizeTool, MAX_TOOLS } from '../../../../shared/mcp-tool-schema.js';

export const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
export const DEFAULT_CALL_TIMEOUT_MS = 30_000;
export const MAX_CALL_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_RESULT_CHARS = 100_000;
const CLIENT_INFO = { name: 'flowticket-mcp-client', version: '1.0.0' };

export class McpClientError extends Error {
  constructor(message, { statusCode = 502, code = 'MCP_ERROR' } = {}) {
    super(message);
    this.name = 'McpClientError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const intFrom = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Headers that carry the stored credential. */
export function authHeaders(server, secret) {
  if (server.authType === 'bearer' && secret) return { Authorization: `Bearer ${secret}` };
  if (server.authType === 'header' && secret && server.authHeaderName) return { [server.authHeaderName]: secret };
  return {};
}

/** HTTP status carried by an SDK error (StreamableHTTPError / SseError); JSON-RPC codes such as -32001 are not HTTP statuses. */
function httpStatusOf(error) {
  const code = error?.code;
  return typeof code === 'number' && code >= 100 && code <= 599 ? code : null;
}

const JSONRPC_REQUEST_TIMEOUT = -32001;

/** Plain-language error for anything the SDK, the network or the guard throws. */
export function toMcpError(error, secrets = [], { timeoutMs } = {}) {
  if (error instanceof McpClientError) return error;
  const clean = (text) => redactSecrets(text, ...secrets).slice(0, 500);
  if (error instanceof SsrfError || error?.code === 'SSRF_BLOCKED' || error?.cause instanceof SsrfError) {
    return new McpClientError(`This address is not allowed: ${clean(error.message || error.cause?.message)}. Private and local addresses need MCP_CLIENT_ALLOW_PRIVATE_HOSTS=true on the server.`, { statusCode: 400, code: 'SSRF_BLOCKED' });
  }
  if (error instanceof ResponseTooLargeError || error?.cause instanceof ResponseTooLargeError) {
    return new McpClientError(clean(error.message), { statusCode: 502, code: 'RESPONSE_TOO_LARGE' });
  }
  const status = httpStatusOf(error);
  if (status === 401 || status === 403) return new McpClientError(`The MCP server rejected the credentials (HTTP ${status}). Check the token or header in the server settings.`, { statusCode: 502, code: 'AUTH_REJECTED' });
  if (status) return new McpClientError(`The MCP server answered HTTP ${status}: ${clean(error.message)}`, { statusCode: 502, code: 'HTTP_ERROR' });
  const name = error?.name;
  const message = String(error?.message || error);
  if (name === 'AbortError' || name === 'TimeoutError' || error?.code === ETIMEDOUT_CODE || error?.code === JSONRPC_REQUEST_TIMEOUT || /timed out|did not respond|Request timed out/i.test(message)) {
    return new McpClientError(`The MCP server did not answer in time${timeoutMs ? ` (${Math.round(timeoutMs / 1000)}s limit)` : ''}.`, { statusCode: 504, code: 'TIMEOUT' });
  }
  const netCode = error?.code || error?.cause?.code;
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN'].includes(netCode)) {
    return new McpClientError(`Could not reach the MCP server (${netCode}).`, { statusCode: 502, code: 'UNREACHABLE' });
  }
  return new McpClientError(`The MCP server could not be used: ${clean(message)}`, { statusCode: 502, code: 'MCP_ERROR' });
}
const ETIMEDOUT_CODE = 'ETIMEDOUT';

function shouldFallBack(error) {
  if (error instanceof SsrfError || error?.cause instanceof SsrfError) return false;
  if (error instanceof ResponseTooLargeError) return false;
  const status = httpStatusOf(error);
  if (status === 401 || status === 403) return false;
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || error?.code === ETIMEDOUT_CODE || error?.code === JSONRPC_REQUEST_TIMEOUT) return false;
  return true;
}

/**
 * @param {{env?: object, fetchImpl?: typeof fetch, createClient?: Function}} [deps]
 *   createClient is a test seam: ({ kind, url, headers, fetchImpl }) -> { client, transport }
 */
export function createMcpRuntime({ env = process.env, fetchImpl, createClient } = {}) {
  const guardedFetch = fetchImpl || createGuardedFetch({ env });
  const connectTimeoutMs = intFrom(env.MCP_CLIENT_CONNECT_TIMEOUT_MS, DEFAULT_CONNECT_TIMEOUT_MS);
  const defaultCallTimeoutMs = Math.min(intFrom(env.MCP_CLIENT_CALL_TIMEOUT_MS, DEFAULT_CALL_TIMEOUT_MS), MAX_CALL_TIMEOUT_MS);
  const maxResultChars = intFrom(env.MCP_CLIENT_MAX_RESULT_CHARS, DEFAULT_MAX_RESULT_CHARS);

  const build = createClient || (({ kind, url, headers }) => {
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    const requestInit = { headers };
    const transport = kind === 'sse'
      ? new SSEClientTransport(new URL(url), { requestInit, fetch: guardedFetch })
      : new StreamableHTTPClientTransport(new URL(url), { requestInit, fetch: guardedFetch });
    return { client, transport };
  });

  async function open(kind, { url, headers, signal }) {
    const { client, transport } = build({ kind, url, headers, fetchImpl: guardedFetch });
    try {
      await client.connect(transport, { timeout: connectTimeoutMs, signal });
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
    return { client, transport, kind };
  }

  async function close(conn) {
    if (conn.kind === 'http' && typeof conn.transport?.terminateSession === 'function') await conn.transport.terminateSession().catch(() => {});
    await conn.client.close().catch(() => {});
  }

  /**
   * Run `fn(client)` against the server.
   * @param {{url: string, transport: 'auto'|'http'|'sse', authType: string, authHeaderName?: string}} server
   * @param {string|null} secret decrypted credential
   */
  async function withConnection(server, secret, fn, { signal, timeoutMs } = {}) {
    const headers = authHeaders(server, secret);
    const secrets = [secret];
    const order = server.transport === 'sse' ? ['sse'] : server.transport === 'http' ? ['http'] : ['http', 'sse'];
    let conn;
    let firstError;
    for (const kind of order) {
      try {
        conn = await open(kind, { url: server.url, headers, signal });
        break;
      } catch (error) {
        firstError ??= error;
        if (!(order.length > 1 && kind === 'http' && shouldFallBack(error))) throw toMcpError(error, secrets, { timeoutMs: connectTimeoutMs });
      }
    }
    if (!conn) throw toMcpError(firstError, secrets, { timeoutMs: connectTimeoutMs });
    try {
      return await fn(conn.client, { transport: conn.kind });
    } catch (error) {
      throw toMcpError(error, secrets, { timeoutMs });
    } finally {
      await close(conn);
    }
  }

  /** Connect, list every tool (paged), return { tools, serverInfo, transport }. */
  async function listTools(server, secret, { signal } = {}) {
    return withConnection(server, secret, async (client, { transport }) => {
      const tools = [];
      let cursor;
      for (let page = 0; page < 20 && tools.length < MAX_TOOLS; page++) {
        const res = await client.listTools(cursor ? { cursor } : {}, { timeout: defaultCallTimeoutMs, signal });
        for (const raw of res.tools || []) {
          const tool = sanitizeTool(raw);
          if (tool && tools.length < MAX_TOOLS) tools.push(tool);
        }
        cursor = res.nextCursor;
        if (!cursor) break;
      }
      const info = client.getServerVersion?.();
      return {
        tools,
        transport,
        serverInfo: info ? { name: String(info.name || '').slice(0, 200), version: String(info.version || '').slice(0, 100) } : null
      };
    }, { signal, timeoutMs: defaultCallTimeoutMs });
  }

  /**
   * Call one tool. Resolves with a normalised result; a tool that reports isError still resolves (isError: true) so the
   * caller can decide what that means.
   */
  async function callTool(server, secret, toolName, args, { signal, timeoutMs } = {}) {
    const limit = Math.min(timeoutMs || defaultCallTimeoutMs, MAX_CALL_TIMEOUT_MS);
    return withConnection(server, secret, async (client, { transport }) => {
      const res = await client.callTool({ name: toolName, arguments: args }, undefined, { timeout: limit, maxTotalTimeout: limit, signal });
      return { ...normalizeResult(res, maxResultChars), transport };
    }, { signal, timeoutMs: limit });
  }

  return { listTools, callTool, withConnection, limits: { connectTimeoutMs, defaultCallTimeoutMs, maxResultChars } };
}

/** Text of a tool result: text parts joined; other part types are summarised, never embedded. */
export function normalizeResult(res, maxChars = DEFAULT_MAX_RESULT_CHARS) {
  const parts = Array.isArray(res?.content) ? res.content : [];
  const lines = [];
  for (const part of parts) {
    if (part?.type === 'text' && typeof part.text === 'string') lines.push(part.text);
    else if (part?.type === 'image') lines.push(`[image ${part.mimeType || ''}, ${Math.round((part.data?.length || 0) * 0.75)} bytes not shown]`);
    else if (part?.type === 'audio') lines.push(`[audio ${part.mimeType || ''} not shown]`);
    else if (part?.type === 'resource') lines.push(typeof part.resource?.text === 'string' ? part.resource.text : `[resource ${part.resource?.uri || ''}]`);
    else if (part?.type === 'resource_link') lines.push(`[link ${part.name || ''} ${part.uri || ''}]`);
  }
  let text = lines.join('\n');
  if (!text && res?.structuredContent !== undefined) text = JSON.stringify(res.structuredContent, null, 2);
  const truncated = text.length > maxChars;
  if (truncated) text = `${text.slice(0, maxChars)}\n[truncated: the result is longer than ${maxChars} characters]`;
  let structured = res?.structuredContent;
  if (structured !== undefined) {
    const size = JSON.stringify(structured).length;
    if (size > maxChars) structured = undefined;
  }
  return { isError: res?.isError === true, text, structuredContent: structured, truncated };
}
