import { describe, it, expect, vi } from 'vitest';
import { toFeedEvent, createTicketFeed } from '../../microservices/websocket-service/ticketFeed.js';

const TENANT = '10000000-0000-0000-0000-000000000001';

describe('live ticket feed (websocket-service)', () => {
  it('turns database notifications into room events without titles or descriptions', () => {
    const created = toFeedEvent({ op: 'created', ticket_id: 'TICK-1', tenant_id: TENANT });
    expect(created).toMatchObject({ tenantId: TENANT, event: 'ticket_created', data: { ticketId: 'TICK-1', changedFields: [] } });
    const updated = toFeedEvent({ op: 'updated', ticket_id: 'TICK-1', tenant_id: TENANT, changed_fields: ['status'], changes: { status: { from: 'open', to: 'waiting' } } });
    expect(updated.event).toBe('ticket_updated');
    expect(updated.data.changedFields).toEqual(['status']);
    expect(JSON.stringify(updated.data)).not.toContain('waiting');
    expect(toFeedEvent({ op: 'deleted', ticket_id: 'TICK-1', tenant_id: TENANT, ticket: { title: 'secret' } }).event).toBe('ticket_deleted');
  });

  it('ignores payloads that are not usable', () => {
    expect(toFeedEvent(null)).toBeNull();
    expect(toFeedEvent({ op: 'archived', ticket_id: 'T', tenant_id: TENANT })).toBeNull();
    expect(toFeedEvent({ op: 'updated', tenant_id: TENANT })).toBeNull();
    expect(toFeedEvent({ op: 'updated', ticket_id: 'T', tenant_id: 'not-a-uuid' })).toBeNull();
  });

  it('sends one event per ticket and change within the window, to the tenant room only', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const feed = createTicketFeed({ io: { to }, tenantRoom: (id) => `tenant:${id}`, poolOptions: {}, flushMs: 100 });
    const note = JSON.stringify({ op: 'updated', ticket_id: 'TICK-1', tenant_id: TENANT, changed_fields: ['status'] });
    feed.handle(note);
    feed.handle(note);
    feed.handle(JSON.stringify({ op: 'updated', ticket_id: 'TICK-2', tenant_id: TENANT, changed_fields: ['title'] }));
    feed.handle('not json');
    expect(to).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(to).toHaveBeenCalledTimes(2);
    expect(to).toHaveBeenCalledWith(`tenant:${TENANT}`);
    expect(emit).toHaveBeenCalledWith('ticket_updated', expect.objectContaining({ ticketId: 'TICK-1' }));
    vi.useRealTimers();
  });
});
