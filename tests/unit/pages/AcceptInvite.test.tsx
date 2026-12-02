import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    getBaseUrl: () => 'http://api.test',
    hasToken: vi.fn(() => false),
    clearSession: vi.fn(),
    fetchRaw: vi.fn(),
  },
}));

import AcceptInvite from '@/pages/AcceptInvite';
import { apiClient } from '@/lib/api-client';

const TOKEN = 'a'.repeat(43);
const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const info = (overrides = {}) => ({
  success: true,
  data: { tenant_name: 'Acme Support', email: 'nia@example.com', role: 'agent', expires_at: '2030-01-01T00:00:00Z', account_exists: false, ...overrides },
});

const Where = () => {
  const location = useLocation();
  return <output data-testid="where">{location.pathname + location.search}</output>;
};

const renderPage = () =>
  render(
    <MemoryRouter>
      <AcceptInvite />
      <Where />
    </MemoryRouter>
  );

describe('AcceptInvite page', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    sessionStorage.clear();
    (apiClient.hasToken as ReturnType<typeof vi.fn>).mockReturnValue(false);
    window.location.hash = `#token=${TOKEN}`;
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.location.hash = '';
  });

  it('shows an invalid-link state when there is no token', async () => {
    window.location.hash = '';
    renderPage();
    expect(await screen.findByText("This invitation isn't valid")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows an invalid-link state for an expired or used invitation', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(404, { success: false, error: 'invalid' }));
    renderPage();
    expect(await screen.findByText("This invitation isn't valid")).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/expired, was already used, or was revoked/);
  });

  it('sends the token in the request body (never in the URL) and shows tenant, email and role', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, info()));
    renderPage();
    expect(await screen.findByText('Join Acme Support')).toBeTruthy();
    expect(screen.getByText(/invited as an agent with nia@example.com/)).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://api.test/api/auth/invite/info');
    expect(url).not.toContain(TOKEN);
    expect(JSON.parse(init.body)).toEqual({ token: TOKEN });
  });

  it('validates the new account form before calling the server', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, info()));
    renderPage();
    await screen.findByText('Join Acme Support');
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Your name'), 'Nia');
    await user.type(screen.getByLabelText('Password'), 'short');
    await user.type(screen.getByLabelText('Confirm password'), 'short');
    await user.click(screen.getByRole('button', { name: 'Create account and join' }));
    // Inline, next to the field, and linked to it for assistive technology
    expect(await screen.findByText(/meets every requirement/)).toBeTruthy();
    expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBe('true');
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the info lookup

    await user.clear(screen.getByLabelText('Password'));
    await user.clear(screen.getByLabelText('Confirm password'));
    await user.type(screen.getByLabelText('Password'), 'Correct-horse-9');
    await user.type(screen.getByLabelText('Confirm password'), 'Different-horse-9');
    await user.click(screen.getByRole('button', { name: 'Create account and join' }));
    expect(await screen.findByText(/do not match/)).toBeTruthy();
    expect(screen.getByLabelText('Confirm password').getAttribute('aria-invalid')).toBe('true');
  });

  it('creates the account, then points to sign in', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, info()))
      .mockResolvedValueOnce(jsonResponse(201, { success: true, data: { created_account: true } }));
    renderPage();
    await screen.findByText('Join Acme Support');
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Your name'), 'Nia');
    await user.type(screen.getByLabelText('Password'), 'Correct-horse-9');
    await user.type(screen.getByLabelText('Confirm password'), 'Correct-horse-9');
    await user.click(screen.getByRole('button', { name: 'Create account and join' }));
    expect(await screen.findByText('Your account is ready')).toBeTruthy();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token: TOKEN, name: 'Nia', password: 'Correct-horse-9' });
    expect(screen.getByRole('button', { name: 'Continue to sign in' })).toBeTruthy();
  });

  it('existing account without a session asks to sign in first and does not call accept', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, info({ account_exists: true })));
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Join Acme Support' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Sign in with that account/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('existing account with a session accepts through the authenticated client', async () => {
    (apiClient.hasToken as ReturnType<typeof vi.fn>).mockReturnValue(true);
    fetchMock.mockResolvedValueOnce(jsonResponse(200, info({ account_exists: true })));
    (apiClient.fetchRaw as ReturnType<typeof vi.fn>).mockResolvedValueOnce(jsonResponse(200, { success: true, data: { created_account: false } }));
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Join Acme Support' }));
    await waitFor(() => expect(screen.getByText("You've joined Acme Support")).toBeTruthy());
    expect(apiClient.fetchRaw).toHaveBeenCalledWith('/api/auth/invite/accept', expect.objectContaining({ method: 'POST' }));
  });

  it('sign in first: stashes the token, goes to /login?next=/accept-invite and does not call accept', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, info({ account_exists: true })));
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Join Acme Support' }));
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/login?next=%2Faccept-invite'));
    expect(JSON.parse(sessionStorage.getItem('flowticket-pending-invite') || '{}').value).toBe(TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('after signing in the page continues with the stashed token and clears it', async () => {
    window.location.hash = '';
    sessionStorage.setItem('flowticket-pending-invite', JSON.stringify({ value: TOKEN, at: Date.now() }));
    fetchMock.mockResolvedValueOnce(jsonResponse(200, info({ account_exists: true })));
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Join Acme Support' })).toBeTruthy();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: TOKEN });
    expect(sessionStorage.getItem('flowticket-pending-invite')).toBeNull();
  });
});
