/**
 * Fire-and-forget bridge from the services that own tickets to the integration-engine.
 *
 * emitIntegrationEvent() tells the engine that something happened to a ticket; the engine looks up which of the tenant's
 * integrations (Slack, Teams, PagerDuty, Splunk ...) subscribed to the event and delivers it. It never throws and never
 * delays the caller: when the engine is down or SERVICE_KEY is not configured the event is simply not delivered.
 *
 * Authentication: shared SERVICE_KEY (X-Service-Key) + X-Tenant-Id, like the other service-to-service calls.
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const registry = require('./service-registry.cjs');

const EVENTS = new Set(['created', 'assigned', 'status_changed', 'commented']);

/**
 * @param {{tenantId: string, event: 'created'|'assigned'|'status_changed'|'commented', ticketId: string,
 *          previousStatus?: string|null, comment?: {content?: string, is_internal?: boolean, author_name?: string}|null}} payload
 */
export function emitIntegrationEvent(payload, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  try {
    const key = env.SERVICE_KEY;
    if (!key || key.length < 32 || !payload?.tenantId || !payload?.ticketId || !EVENTS.has(payload.event)) return;
    const body = {
      event: `ticket.${payload.event}`,
      ticketId: String(payload.ticketId),
      previousStatus: payload.previousStatus || null,
      comment: payload.comment
        ? { content: String(payload.comment.content ?? '').slice(0, 2000), is_internal: payload.comment.is_internal === true, author_name: payload.comment.author_name || null }
        : null
    };
    fetchImpl(`${registry.serviceUrl('integration', env)}/internal/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Service-Key': key, 'X-Tenant-Id': String(payload.tenantId) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    }).catch(() => {});
  } catch {
    // Integrations are best effort by design.
  }
}
