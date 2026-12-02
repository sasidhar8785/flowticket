/**
 * Calls the FlowTicket services on behalf of the caller. This is the ONLY way tools reach data, so every role check,
 * ticket ownership rule (customers see their own tickets), internal-note rule and tenant filter of the services
 * applies unchanged; nothing is queried from the database here.
 *
 * The caller's own verified token is forwarded (the same token the gateway made for an API key, or the user's token),
 * together with its tenant. Tool arguments are XSS-sanitised exactly like gateway input (the gateway's /api chain does not
 * see these calls).
 */
import { createRequire } from 'node:module';
import { sanitizeValue } from '../../../shared/input-sanitizer.js';

const registry = createRequire(import.meta.url)('../../../shared/service-registry.cjs');

/** A failure a tool reports to the assistant as readable text (isError result), never as a protocol error. */
export class ToolError extends Error {
  constructor(message, { status = null } = {}) {
    super(message);
    this.name = 'ToolError';
    this.status = status;
  }
}

const serverMessage = (body) => {
  if (!body || typeof body !== 'object') return '';
  const m = body.error || body.message || (body.errors && JSON.stringify(body.errors)) || '';
  return typeof m === 'string' ? m : JSON.stringify(m);
};

/** Maps a failed service answer to a sentence an assistant can act on. */
export function explainFailure(status, body, what) {
  const detail = serverMessage(body);
  const suffix = detail ? ` (${detail})` : '';
  if (status === 401) return `FlowTicket rejected the credentials while ${what}. The key may have expired or been revoked${suffix}.`;
  if (status === 403) return `You are not allowed to do that: ${what}${suffix || '. The role of the person this connection acts as does not permit it'}.`;
  if (status === 404) return `Not found: ${what}${suffix}. Check the id; people can only see what their role allows.`;
  if (status === 400 || status === 409 || status === 422) return `FlowTicket refused the request while ${what}${suffix || '.'}`;
  if (status === 429) return `FlowTicket is rate limiting this connection; wait a moment and retry${suffix}.`;
  return `FlowTicket could not complete the request while ${what} (HTTP ${status})${suffix}.`;
}

export function createBackend(principal, { fetchImpl = globalThis.fetch, resolveUrl = registry.serviceUrl, timeoutMs = 20000 } = {}) {
  async function call(service, method, path, { query, body, what = 'calling FlowTicket' } = {}) {
    const url = new URL(`${resolveUrl(service)}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(sanitizeValue(query))) {
        if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
      }
    }
    const headers = {
      Authorization: `Bearer ${principal.token}`,
      'x-tenant-id': principal.tenantId,
      Accept: 'application/json',
    };
    const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(sanitizeValue(body));
    }
    let res;
    try {
      res = await fetchImpl(url, init);
    } catch (error) {
      throw new ToolError(`FlowTicket is not reachable right now (${error.name === 'TimeoutError' ? 'timed out' : error.message}) while ${what}.`);
    }
    let data = null;
    const text = await res.text();
    if (text) {
      try { data = JSON.parse(text); } catch { data = { message: text.slice(0, 200) }; }
    }
    if (!res.ok) throw new ToolError(explainFailure(res.status, data, what), { status: res.status });
    return data;
  }
  return { call, get: (s, p, o) => call(s, 'GET', p, o), post: (s, p, o) => call(s, 'POST', p, o), put: (s, p, o) => call(s, 'PUT', p, o) };
}
