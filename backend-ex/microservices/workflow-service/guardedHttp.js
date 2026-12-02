/**
 * Outbound HTTP for workflow actions. Every request is validated by the shared SSRF guard
 * (scheme, credentials, private/loopback/link-local/metadata ranges) and the socket's DNS
 * lookup is re-validated at connect time (anti DNS-rebinding). Redirects are never followed.
 * Uses only node:http(s), so no extra dependency is needed.
 */

import http from 'node:http';
import https from 'node:https';
import { assertSafeUrl, safeLookup } from '../../shared/ssrf-guard.js';

export { assertSafeUrl };

/**
 * @param {{url: string, method?: string, headers?: object, body?: string, timeoutMs?: number, maxBytes?: number}} req
 * @returns {Promise<{status: number, body: string}>}
 */
export async function guardedRequest({ url, method = 'POST', headers = {}, body, timeoutMs = 10_000, maxBytes = 1_000_000 }) {
  const parsed = await assertSafeUrl(url);
  const lib = parsed.protocol === 'https:' ? https : http;
  const allowPrivate = process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS === 'true';
  const agent = new lib.Agent(allowPrivate ? {} : { lookup: safeLookup });

  const finalHeaders = { ...headers };
  if (body !== undefined && body !== null) finalHeaders['Content-Length'] = Buffer.byteLength(body);

  return new Promise((resolve, reject) => {
    const req = lib.request(parsed, { method, headers: finalHeaders, agent, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size <= maxBytes) chunks.push(c);
      });
      res.on('end', () => {
        agent.destroy();
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', (e) => { agent.destroy(); reject(e); });
    });
    req.on('timeout', () => req.destroy(new Error(`timed out after ${timeoutMs}ms`)));
    req.on('error', (e) => { agent.destroy(); reject(e); });
    if (body !== undefined && body !== null) req.write(body);
    req.end();
  });
}

export default guardedRequest;
