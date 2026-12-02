import { describe, expect, it } from 'vitest';
import { describeActivity } from '@/lib/ticket-activity';
import type { TicketActivity } from '@/services/ticketService';

const bulk = (changes: Record<string, unknown>) =>
  ({ id: '1', type: 'ticket_updated', createdAt: '2026-01-01T00:00:00Z', actor: { id: 'a', name: 'Ann', email: null }, source: 'user', workflow: null, changes }) as unknown as TicketActivity;

describe('bulk update history', () => {
  const id = '84246417-826b-4c1f-9a3e-0d2f6a1b7c55';

  it('shows the person, not their id', () => {
    const text = describeActivity(bulk({ assignee_id: id, status: 'resolved' }), (u) => (u === id ? 'Sam Second' : undefined)).title;
    expect(text).toBe('Updated in bulk: assignee to Sam Second, status to Resolved');
  });

  it('never prints a raw id when the person is unknown', () => {
    const text = describeActivity(bulk({ assignee_id: id })).title;
    expect(text).toBe('Updated in bulk: assignee to a team member');
    expect(text).not.toContain(id);
  });

  it('says nobody for a cleared assignee', () => {
    expect(describeActivity(bulk({ assignee_id: null })).title).toBe('Updated in bulk: assignee to nobody');
  });
});
