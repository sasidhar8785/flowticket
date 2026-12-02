import { describe, it, expect, vi } from 'vitest';
import { emitIntegrationEvent } from '../../shared/integration-events.js';

const env = { SERVICE_KEY: 'k'.repeat(40), INTEGRATION_ENGINE_URL: 'http://engine.test:3018' };

describe('emitIntegrationEvent', () => {
  it('posts the event to the integration-engine with the service key and tenant header', () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    emitIntegrationEvent({ tenantId: 't1', event: 'commented', ticketId: 'TICK-1', comment: { content: 'hi', is_internal: true, extra: 'dropped' } }, { env, fetchImpl });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toMatch(/\/internal\/events$/);
    expect(init.headers).toMatchObject({ 'X-Service-Key': env.SERVICE_KEY, 'X-Tenant-Id': 't1' });
    expect(JSON.parse(init.body)).toEqual({ event: 'ticket.commented', ticketId: 'TICK-1', previousStatus: null, comment: { content: 'hi', is_internal: true, author_name: null } });
  });

  it('is a silent no-op without a service key, for unknown events, and when the engine is down', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('down'));
    emitIntegrationEvent({ tenantId: 't1', event: 'created', ticketId: 'T' }, { env: {}, fetchImpl });
    emitIntegrationEvent({ tenantId: 't1', event: 'weird', ticketId: 'T' }, { env, fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(() => emitIntegrationEvent({ tenantId: 't1', event: 'created', ticketId: 'T' }, { env, fetchImpl })).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });
});
