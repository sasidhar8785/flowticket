import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TicketComments } from '@/components/tickets/TicketComments';

const service = vi.hoisted(() => ({
  getComments: vi.fn(),
  addComment: vi.fn(),
  updateComment: vi.fn(),
  deleteComment: vi.fn(),
}));

vi.mock('@/services/ticketService', () => ({ TicketService: service }));
vi.mock('@/lib/api-client', () => ({ apiClient: { fetchRaw: vi.fn(), requestBlob: vi.fn() } }));
// The canned-response picker has its own tests and needs AuthContext; stub it here.
vi.mock('@/components/tickets/CannedResponsePicker', () => ({ CannedResponsePicker: () => null, default: () => null }));

const comment = (over: Record<string, unknown> = {}) => ({
  id: 1, ticket_id: 'T-1', user_id: 'agent-1', content: 'Hello', author: 'Ann Agent', author_role: 'agent',
  is_internal: false, created_at: '2026-12-01T10:00:00Z', attachments: [], ...over,
});

const agent = { id: 'agent-1', role: 'agent' };
const customer = { id: 'cust-1', role: 'viewer' };
const admin = { id: 'admin-1', role: 'tenant_admin' };

beforeEach(() => {
  Object.values(service).forEach((fn) => fn.mockReset());
  service.getComments.mockResolvedValue([]);
});

describe('TicketComments composer', () => {
  it('staff get Reply and Internal note tabs; customers get a plain reply box', async () => {
    const { unmount } = render(<TicketComments ticketId="T-1" user={agent} />);
    expect(await screen.findByRole('tab', { name: 'Reply' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Internal note/ })).toBeTruthy();
    unmount();

    render(<TicketComments ticketId="T-1" user={customer} />);
    expect(await screen.findByLabelText('Reply')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Internal note/ })).toBeNull();
    expect(screen.getByPlaceholderText('Write a message to the support team')).toBeTruthy();
  });

  it('sends a public reply by default and an internal note from the other tab', async () => {
    service.addComment.mockResolvedValue(comment({ id: 9 }));
    const user = userEvent.setup();
    render(<TicketComments ticketId="T-1" user={agent} />);

    await user.type(await screen.findByLabelText('Reply'), 'We are on it');
    await user.click(screen.getByRole('button', { name: /Send reply/ }));
    await waitFor(() => expect(service.addComment).toHaveBeenCalledWith('T-1', 'We are on it', { isInternal: false }));

    await user.click(screen.getByRole('tab', { name: /Internal note/ }));
    expect(screen.getByText('Only your team can see internal notes.')).toBeTruthy();
    await user.type(screen.getByLabelText('Internal note'), 'Vendor is down');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(service.addComment).toHaveBeenLastCalledWith('T-1', 'Vendor is down', { isInternal: true }));
  });

  it('keeps Send disabled for empty text', async () => {
    render(<TicketComments ticketId="T-1" user={customer} />);
    expect((await screen.findByRole('button', { name: /Send reply/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('TicketComments thread', () => {
  it('shows internal notes with a lock label and distinct styling', async () => {
    service.getComments.mockResolvedValue([
      comment({ id: 1, content: 'Public answer' }),
      comment({ id: 2, content: 'Secret plan', is_internal: true }),
    ]);
    render(<TicketComments ticketId="T-1" user={agent} />);
    const note = (await screen.findByText('Secret plan')).closest('li') as HTMLElement;
    expect(note.getAttribute('data-internal')).toBe('true');
    expect(note.className).toContain('bg-amber-500/10');
    expect(within(note).getByText('Internal note')).toBeTruthy();
    const reply = screen.getByText('Public answer').closest('li') as HTMLElement;
    expect(reply.hasAttribute('data-internal')).toBe(false);
    expect(within(reply).queryByText('Internal note')).toBeNull();
  });

  it('offers edit and delete only to the author and to admins', async () => {
    service.getComments.mockResolvedValue([comment({ id: 1, user_id: 'agent-1' }), comment({ id: 2, user_id: 'cust-1', author: 'Cora', content: 'Mine' })]);

    const asCustomer = render(<TicketComments ticketId="T-1" user={customer} />);
    await screen.findByText('Mine');
    expect(screen.getAllByRole('button', { name: /Actions for the comment/ })).toHaveLength(1);
    asCustomer.unmount();

    const asAdmin = render(<TicketComments ticketId="T-1" user={admin} />);
    await screen.findByText('Mine');
    expect(screen.getAllByRole('button', { name: /Actions for the comment/ })).toHaveLength(2);
    asAdmin.unmount();

    render(<TicketComments ticketId="T-1" user={{ id: 'other-agent', role: 'agent' }} />);
    await screen.findByText('Mine');
    expect(screen.queryByRole('button', { name: /Actions for the comment/ })).toBeNull();
  });

  it('asks for confirmation (red button) before deleting', async () => {
    service.getComments.mockResolvedValue([comment({ id: 5, user_id: 'agent-1' })]);
    service.deleteComment.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<TicketComments ticketId="T-1" user={agent} />);

    await user.click(await screen.findByRole('button', { name: /Actions for the comment/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Delete/ }));
    expect(service.deleteComment).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('button', { name: 'Delete' });
    expect(confirm.className).toContain('bg-destructive');
    await user.click(confirm);
    await waitFor(() => expect(service.deleteComment).toHaveBeenCalledWith('T-1', 5));
    await waitFor(() => expect(screen.queryByText('Hello')).toBeNull());
  });

  it('edits a comment inline', async () => {
    service.getComments.mockResolvedValue([comment({ id: 5, user_id: 'agent-1' })]);
    service.updateComment.mockResolvedValue(comment({ id: 5, content: 'Hello again', edited_at: '2026-12-01T11:00:00Z' }));
    const user = userEvent.setup();
    render(<TicketComments ticketId="T-1" user={agent} />);

    await user.click(await screen.findByRole('button', { name: /Actions for the comment/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Edit/ }));
    const box = screen.getByLabelText('Edit comment');
    await user.clear(box);
    await user.type(box, 'Hello again');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(service.updateComment).toHaveBeenCalledWith('T-1', 5, 'Hello again'));
    expect(await screen.findByText('(edited)')).toBeTruthy();
  });

  it('shows loading, error and empty states', async () => {
    service.getComments.mockRejectedValueOnce(new Error('boom'));
    const user = userEvent.setup();
    render(<TicketComments ticketId="T-1" user={agent} />);
    expect(screen.getByRole('status').textContent).toContain('Loading the conversation');
    expect((await screen.findByRole('alert')).textContent).toContain("We couldn't load the conversation. boom");
    service.getComments.mockResolvedValueOnce([]);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No messages yet')).toBeTruthy();
  });

  it('marks comments that arrived by e-mail', async () => {
    service.getComments.mockResolvedValue([comment({ id: 3, source: 'email', author: 'Pat Outsider' })]);
    render(<TicketComments ticketId="T-1" user={agent} />);
    expect(await screen.findByText('via email')).toBeTruthy();
  });
});
