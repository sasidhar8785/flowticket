/**
 * Service-to-service client used by the inbound pipeline: ticket-service (internal inbound routes) and files-service
 * (attachment upload). Authenticated with the shared SERVICE_KEY (X-Service-Key); the tenant always comes from the
 * inbound channel the request arrived on, never from the sender.
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const registry = require('../../../../shared/service-registry.cjs');

export class TicketClientError extends Error {
  constructor(message, { status = 502, code = 'UPSTREAM_ERROR', retryable = false } = {}) {
    super(message);
    this.name = 'TicketClientError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export function createTicketClient({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const ticketUrl = () => registry.serviceUrl('ticket', env);
  const filesUrl = () => registry.serviceUrl('files', env);

  const headers = (extra = {}) => ({ 'X-Service-Key': env.SERVICE_KEY || '', ...extra });

  async function call(url, init, what) {
    if (!env.SERVICE_KEY || env.SERVICE_KEY.length < 32) {
      throw new TicketClientError('SERVICE_KEY is not configured (min 32 characters)', { status: 503, code: 'SERVICE_KEY_MISSING', retryable: true });
    }
    let response;
    try {
      response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new TicketClientError(`${what} is unreachable: ${error.message}`, { status: 503, code: 'UPSTREAM_UNREACHABLE', retryable: true });
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const retryable = response.status >= 500 || response.status === 429 && body?.code !== 'LIMIT_REACHED';
      throw new TicketClientError(body?.error || `${what} responded HTTP ${response.status}`, {
        status: response.status,
        code: body?.code || 'UPSTREAM_ERROR',
        retryable
      });
    }
    return body;
  }

  const json = (method, path, payload) =>
    call(`${ticketUrl()}${path}`, { method, headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload) }, 'ticket-service');

  return {
    /** { member, ticket } for a sender e-mail and/or ticket id. */
    lookup: (payload) => json('POST', '/internal/inbound/lookup', payload).then((r) => r.data),
    /** Create (or, with external.id, create-or-update) a ticket. -> { action, ticket } */
    upsertTicket: (payload) => json('POST', '/internal/inbound/tickets', payload).then((r) => r.data),
    addComment: (ticketId, payload) => json('POST', `/internal/inbound/tickets/${encodeURIComponent(ticketId)}/comments`, payload).then((r) => r.data),

    /**
     * Store attachments through files-service. Attachments it refuses (type / size / quota) are reported in `skipped`
     * instead of failing the whole message.
     */
    async uploadAttachments({ tenantId, userId, ticketId, attachments }) {
      const uploaded = [];
      const skipped = [];
      for (const attachment of attachments) {
        try {
          const form = new FormData();
          form.append('tenantId', tenantId);
          form.append('userId', userId);
          form.append('ticketId', ticketId);
          form.append('files', new Blob([attachment.content], { type: attachment.contentType }), attachment.filename);
          const body = await call(`${filesUrl()}/internal/upload`, { method: 'POST', headers: headers(), body: form }, 'files-service');
          if (body?.files?.length) uploaded.push({ filename: attachment.filename, id: body.files[0].id });
          else skipped.push({ filename: attachment.filename, reason: body?.errors?.[0]?.error || 'rejected' });
        } catch (error) {
          skipped.push({ filename: attachment.filename, reason: error.message });
        }
      }
      return { uploaded, skipped };
    }
  };
}
