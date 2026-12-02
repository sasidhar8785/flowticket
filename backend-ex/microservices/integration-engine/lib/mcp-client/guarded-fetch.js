/**
 * Network policy and a `fetch` for the MCP client: every request of the MCP SDK (initialize, tool calls, the SSE stream,
 * session teardown) goes through this function, so the SSRF guard applies to ALL of them, not just to the URL the admin typed.
 *
 *   - the URL is validated first (scheme, embedded credentials, loopback / private / link-local / cloud metadata ranges);
 *   - the socket's DNS lookup is validated again at connect time (anti DNS-rebinding);
 *   - redirects are never followed here: a 3xx response is handed back and the SDK only follows same-origin ones, each of
 *     them through this function again;
 *   - the response body is capped (MCP_CLIENT_MAX_RESPONSE_BYTES) and the wait for response headers is bounded.
 *
 * Environment:
 *   MCP_CLIENT_ALLOW_PRIVATE_HOSTS=true  allow private / loopback / internal hosts (self-hosted, internal MCP servers).
 *                                        Also allows plain http://. Never enable on shared hosting.
 *   MCP_CLIENT_ALLOW_HTTP=true           allow plain http:// to public hosts (default: https only).
 * These flags only affect the MCP client; they do not change the webhook / integration SSRF settings.
 */
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { assertSafeUrl, safeLookup, SsrfError } from '../../../../shared/ssrf-guard.js';

export const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const DEFAULT_HEADERS_TIMEOUT_MS = 15_000;

export class ResponseTooLargeError extends Error {
  constructor(limit) {
    super(`The MCP server's response is larger than the ${limit} byte limit`);
    this.name = 'ResponseTooLargeError';
    this.code = 'MCP_RESPONSE_TOO_LARGE';
  }
}

/** What the environment allows for MCP server addresses. */
export function networkPolicy(env = process.env) {
  const allowPrivate = env.MCP_CLIENT_ALLOW_PRIVATE_HOSTS === 'true';
  return { allowPrivate, allowHttp: allowPrivate || env.MCP_CLIENT_ALLOW_HTTP === 'true' };
}

/** Resolve with the parsed URL or throw SsrfError. */
export function assertMcpUrl(rawUrl, env = process.env) {
  const { allowPrivate, allowHttp } = networkPolicy(env);
  return assertSafeUrl(rawUrl, { allowPrivate, allowHttp });
}

const intFrom = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const abortError = (signal) => {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error('The request was aborted');
  err.name = 'AbortError';
  return err;
};

/**
 * @param {{env?: object, maxResponseBytes?: number, headersTimeoutMs?: number}} [opts]
 * @returns {typeof fetch}
 */
export function createGuardedFetch({ env = process.env, maxResponseBytes, headersTimeoutMs } = {}) {
  const maxBytes = maxResponseBytes ?? intFrom(env.MCP_CLIENT_MAX_RESPONSE_BYTES, DEFAULT_MAX_RESPONSE_BYTES);
  const headerWait = headersTimeoutMs ?? intFrom(env.MCP_CLIENT_CONNECT_TIMEOUT_MS, DEFAULT_HEADERS_TIMEOUT_MS);
  const { allowPrivate } = networkPolicy(env);

  return async function guardedFetch(input, init = {}) {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const url = await assertMcpUrl(rawUrl, env);
    const signal = init.signal;
    if (signal?.aborted) throw abortError(signal);

    const lib = url.protocol === 'https:' ? https : http;
    const agent = new lib.Agent(allowPrivate ? { keepAlive: false } : { keepAlive: false, lookup: safeLookup });
    const headers = {};
    new Headers(init.headers || {}).forEach((value, key) => { headers[key] = value; });
    if (!headers['accept-encoding']) headers['accept-encoding'] = 'identity';
    let payload = init.body;
    if (payload !== undefined && payload !== null && typeof payload !== 'string' && !(payload instanceof Uint8Array)) payload = String(payload);
    if (payload !== undefined && payload !== null) headers['content-length'] = String(Buffer.byteLength(payload));

    return new Promise((resolve, reject) => {
      let settled = false;
      let waitTimer;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(waitTimer);
        signal?.removeEventListener('abort', onAbort);
        fn(value);
      };
      const req = lib.request(url, { method: (init.method || 'GET').toUpperCase(), headers, agent }, (res) => {
        clearTimeout(waitTimer);
        let received = 0;
        const source = Readable.toWeb(res);
        const limited = source.pipeThrough(new TransformStream({
          transform(chunk, controller) {
            received += chunk.byteLength;
            if (received > maxBytes) {
              controller.error(new ResponseTooLargeError(maxBytes));
              res.destroy();
              return;
            }
            controller.enqueue(chunk);
          }
        }));
        const noBody = [101, 204, 205, 304].includes(res.statusCode);
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) value.forEach((v) => responseHeaders.append(key, v));
          else if (value !== undefined) responseHeaders.set(key, String(value));
        }
        if (noBody) res.resume();
        finish(resolve, new Response(noBody ? null : limited, { status: res.statusCode, statusText: res.statusMessage, headers: responseHeaders }));
      });
      const onAbort = () => { req.destroy(); finish(reject, abortError(signal)); };
      signal?.addEventListener('abort', onAbort, { once: true });
      waitTimer = setTimeout(() => {
        req.destroy();
        finish(reject, Object.assign(new Error(`The MCP server did not respond within ${Math.round(headerWait / 1000)}s`), { code: 'ETIMEDOUT' }));
      }, headerWait);
      req.on('error', (error) => { agent.destroy(); finish(reject, error); });
      req.on('close', () => agent.destroy());
      if (payload !== undefined && payload !== null) req.write(payload);
      req.end();
    });
  };
}

export { SsrfError };
