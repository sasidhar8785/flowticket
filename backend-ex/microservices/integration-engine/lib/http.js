/**
 * Outbound HTTP for integrations: timeouts, bounded retries, SSRF guard for user-supplied URLs,
 * and error objects that never contain request headers (which carry vendor credentials).
 */

import axios from 'axios';
import { assertSafeUrl, ssrfSafeAxiosOptions, SsrfError } from '../../../shared/ssrf-guard.js';
import { ProviderError } from './provider-kit.js';

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
// Network errors raised before a request could have reached the vendor: always safe to retry.
const SAFE_NETWORK_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
// Errors that may have happened after the vendor saw the request: only retried for idempotent methods.
const AMBIGUOUS_NETWORK_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE']);

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function vendorMessage(error) {
  const data = error.response?.data;
  if (typeof data === 'string') return data.slice(0, 200);
  return (
    data?.message || data?.error?.message || data?.error_description || (typeof data?.error === 'string' ? data.error : null) || error.message
  );
}

export function createContext({ axiosImpl = axios, timeoutMs, maxRetries, sleep = sleepMs, env = process.env } = {}) {
  const timeout = timeoutMs ?? (parseInt(env.INTEGRATION_HTTP_TIMEOUT_MS, 10) || 10000);
  const retries = maxRetries ?? (Number.isInteger(parseInt(env.INTEGRATION_HTTP_MAX_RETRIES, 10)) ? parseInt(env.INTEGRATION_HTTP_MAX_RETRIES, 10) : 2);

  async function send(config, extra = {}) {
    const { path, ...rest } = config; // `path` is a provider-internal helper field
    const method = (rest.method || 'GET').toUpperCase();
    const idempotent = method === 'GET' || method === 'HEAD';
    const request = {
      timeout,
      validateStatus: (status) => status >= 200 && status < 300,
      maxContentLength: 5 * 1024 * 1024,
      maxRedirects: 0, // vendor APIs do not redirect; never forward credentials to another host
      ...extra,
      ...rest,
      method
    };
    if (request.data && typeof request.data === 'object' && !(request.data instanceof URLSearchParams) && !Buffer.isBuffer(request.data)) {
      request.headers = { 'Content-Type': 'application/json', ...request.headers };
    }

    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await axiosImpl.request(request);
      } catch (error) {
        lastError = error;
        const status = error.response?.status;
        const code = error.code;
        const retryable =
          (status && RETRYABLE_STATUS.has(status) && (idempotent || status === 429)) ||
          (!status && (SAFE_NETWORK_CODES.has(code) || (idempotent && AMBIGUOUS_NETWORK_CODES.has(code))));
        if (!retryable || attempt === retries) break;
        const retryAfter = Number(error.response?.headers?.['retry-after']);
        const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 10000) : 500 * 2 ** attempt;
        await sleep(delay);
      }
    }

    if (lastError instanceof SsrfError || lastError?.cause instanceof SsrfError || lastError?.code === 'SSRF_BLOCKED') {
      throw new ProviderError('Target address is not allowed', 400);
    }
    const status = lastError.response?.status;
    if (status) throw new ProviderError(`Vendor responded with HTTP ${status}: ${vendorMessage(lastError)}`, 502);
    if (lastError.code === 'ECONNABORTED' || lastError.code === 'ETIMEDOUT') throw new ProviderError(`Vendor did not respond within ${timeout}ms`, 504);
    throw new ProviderError(`Could not reach vendor: ${lastError.code || lastError.message}`, 502);
  }

  return {
    request: (config) => send(config),
    userUrlRequest: async (config) => {
      try {
        await assertSafeUrl(config.url);
      } catch (error) {
        if (error instanceof SsrfError) throw new ProviderError(error.message, 400);
        throw error;
      }
      return send(config, ssrfSafeAxiosOptions());
    },
    assertUrl: async (url) => {
      try {
        return await assertSafeUrl(url);
      } catch (error) {
        if (error instanceof SsrfError) throw new ProviderError(error.message, 400);
        throw error;
      }
    }
  };
}
