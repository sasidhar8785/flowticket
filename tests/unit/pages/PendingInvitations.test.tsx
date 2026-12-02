import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/lib/api-client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));
const toastMock = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ toast: (...args: unknown[]) => toastMock(...args) }));

import { PendingInvitations } from '@/components/users/PendingInvitations';
import { apiClient } from '@/lib/api-client';

const invite = (over = {}) => ({
  id: 'inv-1', email: 'nia@example.com', role: 'agent', invited_at: '2030-01-01T00:00:00Z', expires_at: '2030-01-08T00:00:00Z', expired: false, invited_by_name: 'Dana', ...over,
});

describe('PendingInvitations', () => {
  beforeEach(() => {
    vi.mocked(apiClient.get).mockReset();
    vi.mocked(apiClient.post).mockReset();
    vi.mocked(apiClient.delete).mockReset();
    toastMock.mockReset();
  });

  it('renders nothing when there are no pending invitations', async () => {
    vi.mocked(apiClient.get).mockResolvedValue([]);
    const { container } = render(<PendingInvitations />);
    await waitFor(() => expect(apiClient.get).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toBe(''));
  });

  it('shows a retry state when loading fails', async () => {
    vi.mocked(apiClient.get).mockRejectedValue(new Error('boom'));
    render(<PendingInvitations />);
    expect(await screen.findByText(/couldn't load pending invitations/)).toBeTruthy();
    vi.mocked(apiClient.get).mockResolvedValue([invite()]);
    await userEvent.setup().click(screen.getAllByRole('button', { name: 'Try again' })[0]);
    expect(await screen.findByText('nia@example.com')).toBeTruthy();
  });

  it('flags expired invitations and lists role and inviter', async () => {
    vi.mocked(apiClient.get).mockResolvedValue([invite({ expired: true })]);
    render(<PendingInvitations />);
    expect(await screen.findByText('Expired')).toBeTruthy();
    expect(screen.getByText('Agent')).toBeTruthy();
    expect(screen.getByText(/by Dana/)).toBeTruthy();
  });

  it('resend: "email isn\'t set up" opens the copy-link dialog with the link', async () => {
    vi.mocked(apiClient.get).mockResolvedValue([invite()]);
    vi.mocked(apiClient.post).mockResolvedValue({
      delivery: { status: 'email_not_configured', email_sent: false, invite_link: 'https://help.example.test/accept-invite#token=abc' },
    });
    render(<PendingInvitations />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Resend invitation to nia@example.com' }));
    expect(await screen.findByText("Email isn't set up — copy this link and send it yourself.")).toBeTruthy();
    expect((screen.getByLabelText('Link for nia@example.com') as HTMLInputElement).value).toBe('https://help.example.test/accept-invite#token=abc');
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
    expect(apiClient.post).toHaveBeenCalledWith('/api/tenant/invitations/inv-1/resend');
  });

  it('resend: a delivered email only shows a toast', async () => {
    vi.mocked(apiClient.get).mockResolvedValue([invite()]);
    vi.mocked(apiClient.post).mockResolvedValue({ delivery: { status: 'sent', email_sent: true } });
    render(<PendingInvitations />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Resend invitation to nia@example.com' }));
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Invitation sent again' })));
    expect(screen.queryByText("Email isn't set up — copy this link and send it yourself.")).toBeNull();
  });

  it('revoke asks for confirmation, then removes the row', async () => {
    vi.mocked(apiClient.get).mockResolvedValue([invite()]);
    vi.mocked(apiClient.delete).mockResolvedValue({ success: true });
    render(<PendingInvitations />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Revoke invitation for nia@example.com' }));
    expect(apiClient.delete).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Revoke invitation' }));
    await waitFor(() => expect(apiClient.delete).toHaveBeenCalledWith('/api/tenant/invitations/inv-1'));
    await waitFor(() => expect(screen.queryByText('nia@example.com')).toBeNull());
  });
});
