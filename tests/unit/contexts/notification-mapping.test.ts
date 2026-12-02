import { describe, it, expect, vi } from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useWebSocket', () => ({ useWebSocket: () => ({ isConnected: false, lastMessage: null, sendUserActivity: vi.fn(), onlineUsers: [] }) }));
vi.mock('@/lib/api-client', () => ({ apiClient: { get: vi.fn(), put: vi.fn() } }));

import { fromServerNotification } from '@/contexts/NotificationContext';

const row = (over = {}) => ({
  id: 'n1', title: 'TICK-5 was assigned to you', message: 'Dana assigned "Printer" to you.', notification_type: 'ticket_assigned',
  priority: 2, action_url: '/tickets/TICK-5', source_entity_type: 'ticket', source_entity_id: 'TICK-5', is_read: false, created_at: '2030-01-01T00:00:00Z', ...over,
});

describe('stored notifications in the notification panel', () => {
  it.each(['ticket_created', 'ticket_assigned', 'comment_added', 'ticket_status_changed'])('keeps the %s type and opens the ticket', (type) => {
    const n = fromServerNotification(row({ notification_type: type }));
    expect(n).toMatchObject({ type, ticketId: 'TICK-5', persisted: true, read: false, priority: 'high' });
  });

  it('falls back to the action URL for the ticket and to "system" for unknown types', () => {
    const n = fromServerNotification(row({ source_entity_type: null, source_entity_id: null, notification_type: 'something_else', priority: 4, is_read: true }));
    expect(n).toMatchObject({ type: 'system', ticketId: 'TICK-5', priority: 'low', read: true });
  });
});
