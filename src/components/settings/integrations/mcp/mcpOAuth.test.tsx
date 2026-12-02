import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { isSafeRedirect, requestIdFrom, type ConsentDetails, type OAuthConnection } from './mcpOAuthApi';

// Radix switches measure themselves; jsdom has no ResizeObserver
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const api = vi.hoisted(() => ({
  getConsent: vi.fn(),
  sendDecision: vi.fn(),
  getOAuthInfo: vi.fn(),
  listOAuthConnections: vi.fn(),
  listOAuthClients: vi.fn(),
  revokeOAuthConnection: vi.fn(),
  blockOAuthClient: vi.fn(),
  allowOAuthClient: vi.fn(),
}));
vi.mock('./mcpOAuthApi', async (orig) => ({ ...(await orig<typeof import('./mcpOAuthApi')>()), ...api }));
const auth = vi.hoisted(() => ({ user: { id: 'u1', role: 'agent' } as { id: string; role: string } | null, loading: false }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));

const REQUEST = 'A'.repeat(43);

const details = (over: Partial<ConsentDetails> = {}): ConsentDetails => ({
  csrf: 'csrf-1',
  expiresAt: '2026-12-02T10:10:00Z',
  blocked: false,
  client: { id: 'ftc_1', name: 'Claude', uri: null, redirectHost: 'claude.ai', redirectUri: 'https://claude.ai/api/mcp/auth_callback' },
  user: { name: 'Alex Agent', email: 'alex@example.test', role: 'agent' },
  organization: 'Acme',
  resource: 'https://help.example.test/mcp',
  scopes: [
    { id: 'tickets:read', label: 'Read tickets', text: 'Search and open tickets.', writes: false },
    { id: 'tickets:write', label: 'Create and update tickets', text: 'Open tickets and reply.', writes: true },
    { id: 'kb:read', label: 'Search the knowledge base', text: 'Find articles.', writes: false },
  ],
  unavailable: [],
  ...over,
});

describe('redirect safety and request ids', () => {
  it('only follows https, or http on this computer', () => {
    for (const ok of ['https://claude.ai/cb?code=x', 'http://127.0.0.1:5000/cb', 'http://localhost:3000/cb', 'http://[::1]:1/cb']) expect(isSafeRedirect(ok), ok).toBe(true);
    for (const bad of ['http://evil.example/cb', 'javascript:alert(1)', 'data:text/html,x', 'https://user:pw@claude.ai/cb', '/relative', 'myapp://cb', '']) expect(isSafeRedirect(bad), bad).toBe(false);
  });
  it('reads a well formed request id from the address', () => {
    expect(requestIdFrom(`?request=${REQUEST}`)).toBe(REQUEST);
    expect(requestIdFrom('?request=short')).toBe('');
    expect(requestIdFrom('')).toBe('');
    expect(requestIdFrom(`?request=${REQUEST}%3Cscript%3E`)).toBe('');
  });
});

describe('the consent page', () => {
  const assign = vi.fn();
  const original = window.location;
  beforeEach(() => {
    Object.values(api).forEach((f) => f.mockReset());
    assign.mockReset();
    auth.user = { id: 'u1', role: 'agent' };
    auth.loading = false;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, assign, href: 'http://localhost/connect-assistant' } });
  });
  afterEach(() => { Object.defineProperty(window, 'location', { configurable: true, value: original }); });

  const open = async (path = `/connect-assistant?request=${REQUEST}`) => {
    const { default: Route_ } = await import('@/pages/ConnectAssistant');
    return render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/connect-assistant" element={<Route_ />} />
          <Route path="/login" element={<div>Login page</div>} />
        </Routes>
      </MemoryRouter>
    );
  };

  it('says who asks, where it returns to and what it may do, in plain words', async () => {
    api.getConsent.mockResolvedValue(details());
    await open();
    expect(await screen.findByRole('heading', { name: 'Allow Claude to use FlowTicket?' })).toBeTruthy();
    expect(screen.getByTestId('redirect-host').textContent).toBe('claude.ai');
    expect(screen.getByText(/Alex Agent/)).toBeTruthy();
    expect(screen.getByText('Acme')).toBeTruthy();
    expect(screen.getByText('It will be able to')).toBeTruthy();
    expect(screen.getByLabelText('Read tickets')).toBeTruthy();
    expect(screen.getByText('Can make changes')).toBeTruthy(); // the write ability is marked
    expect(screen.getByText(/name is not verified/)).toBeTruthy();
    expect(api.getConsent).toHaveBeenCalledWith(REQUEST);
  });

  it('Allow sends exactly the chosen abilities with the anti-forgery value and follows the answer', async () => {
    api.getConsent.mockResolvedValue(details());
    api.sendDecision.mockResolvedValue({ redirect: 'https://claude.ai/api/mcp/auth_callback?code=abc&state=s', approved: true });
    const user = userEvent.setup();
    await open();
    await user.click(await screen.findByLabelText('Create and update tickets')); // turn the write ability off
    await user.click(screen.getByRole('button', { name: 'Allow access' }));
    await waitFor(() => expect(api.sendDecision).toHaveBeenCalled());
    expect(api.sendDecision).toHaveBeenCalledWith(REQUEST, { csrf: 'csrf-1', decision: 'approve', scopes: ['tickets:read', 'kb:read'] });
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://claude.ai/api/mcp/auth_callback?code=abc&state=s'));
    expect(await screen.findByText('Returning to claude.ai')).toBeTruthy();
  });

  it('Deny is a separate button and sends deny', async () => {
    api.getConsent.mockResolvedValue(details());
    api.sendDecision.mockResolvedValue({ redirect: 'https://claude.ai/api/mcp/auth_callback?error=access_denied', approved: false });
    const user = userEvent.setup();
    await open();
    const deny = await screen.findByRole('button', { name: 'Deny' });
    const allow = screen.getByRole('button', { name: 'Allow access' });
    expect(deny.className).not.toBe(allow.className);
    expect(allow.className).toMatch(/bg-primary/);
    expect(deny.className).toMatch(/border/);
    await user.click(deny);
    await waitFor(() => expect(api.sendDecision).toHaveBeenCalledWith(REQUEST, { csrf: 'csrf-1', decision: 'deny', scopes: undefined }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
  });

  it('cannot allow with nothing turned on', async () => {
    api.getConsent.mockResolvedValue(details({ scopes: details().scopes.slice(0, 1) }));
    const user = userEvent.setup();
    await open();
    await user.click(await screen.findByLabelText('Read tickets'));
    expect((screen.getByRole('button', { name: 'Allow access' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Turn on at least one ability/)).toBeTruthy();
  });

  it('explains to a customer what is not available to them', async () => {
    api.getConsent.mockResolvedValue(details({
      user: { name: 'Olivia Customer', email: 'olivia@example.test', role: 'viewer' },
      scopes: [{ id: 'tickets:read', label: 'Read tickets', text: 'x', writes: false }],
      unavailable: [{ id: 'tickets:write', label: 'Create and update tickets' }, { id: 'metrics:read', label: 'Read support metrics' }],
    }));
    await open();
    const note = await screen.findByTestId('unavailable');
    expect(note.textContent).toMatch(/create and update tickets, read support metrics/);
    expect(note.textContent).toMatch(/Customer accounts can only read/);
    expect(screen.queryByLabelText('Create and update tickets')).toBeNull();
  });

  it('a blocked app can only be denied', async () => {
    api.getConsent.mockResolvedValue(details({ blocked: true }));
    await open();
    expect(await screen.findByText('This app is blocked')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow access' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
  });

  it('refuses to follow a return address that is not https or local', async () => {
    api.getConsent.mockResolvedValue(details());
    api.sendDecision.mockResolvedValue({ redirect: 'http://evil.example/cb?code=1', approved: true });
    const user = userEvent.setup();
    await open();
    await user.click(await screen.findByRole('button', { name: 'Allow access' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/unexpected return address/);
    expect(assign).not.toHaveBeenCalled();
  });

  it('shows the server error and lets the person try again', async () => {
    api.getConsent.mockResolvedValue(details());
    api.sendDecision.mockRejectedValue(new Error('The page is out of date. Reload it and try again.'));
    const user = userEvent.setup();
    await open();
    await user.click(await screen.findByRole('button', { name: 'Allow access' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/out of date/);
    expect((screen.getByRole('button', { name: 'Allow access' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('explains an expired request instead of showing the form', async () => {
    api.getConsent.mockRejectedValue(new Error('This sign-in request has expired or was already used. Go back to the assistant and connect again.'));
    await open();
    expect((await screen.findByRole('alert')).textContent).toMatch(/has expired/);
    expect(screen.queryByRole('button', { name: 'Allow access' })).toBeNull();
  });

  it('a link without a valid request id does not call the server', async () => {
    await open('/connect-assistant?request=nope');
    expect(await screen.findByText('This link is not complete')).toBeTruthy();
    expect(api.getConsent).not.toHaveBeenCalled();
  });

  it('sends people who are not signed in to the normal sign-in page and keeps the request', async () => {
    auth.user = null;
    const { default: Route_ } = await import('@/pages/ConnectAssistant');
    let loginSearch = '';
    render(
      <MemoryRouter initialEntries={[`/connect-assistant?request=${REQUEST}`]}>
        <Routes>
          <Route path="/connect-assistant" element={<Route_ />} />
          <Route path="/login" element={<LoginProbe onSearch={(s) => { loginSearch = s; }} />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText('Login page')).toBeTruthy();
    expect(new URLSearchParams(loginSearch).get('next')).toBe(`/connect-assistant?request=${REQUEST}`);
    expect(api.getConsent).not.toHaveBeenCalled();
  });
});

import { useLocation } from 'react-router';
function LoginProbe({ onSearch }: { onSearch: (s: string) => void }) {
  const { search } = useLocation();
  onSearch(search);
  return <div>Login page</div>;
}

describe('connections', () => {
  const connection = (over: Partial<OAuthConnection> = {}): OAuthConnection => ({
    id: 'g1',
    client: { id: 'ftc_1', name: 'Claude', redirectHosts: ['claude.ai'] },
    user: { id: 'u1', name: 'Alex Agent', email: 'alex@example.test', role: 'agent' },
    scopes: ['tickets:read', 'tickets:write', 'kb:read'],
    createdAt: '2026-12-01T09:00:00Z',
    lastUsedAt: new Date().toISOString(),
    ...over,
  });

  beforeEach(() => {
    Object.values(api).forEach((f) => f.mockReset());
    api.listOAuthClients.mockResolvedValue([]);
  });

  it('lists who connected which assistant, what it may do and when it last worked', async () => {
    api.listOAuthConnections.mockResolvedValue([connection()]);
    const { McpConnections } = await import('./McpConnections');
    render(<McpConnections mode="organization" />);
    expect(await screen.findByText('Claude')).toBeTruthy();
    expect(screen.getByText('claude.ai')).toBeTruthy();
    expect(screen.getByText('Alex Agent (agent)')).toBeTruthy();
    expect(screen.getByText('Create and update tickets')).toBeTruthy();
    expect(screen.queryByText('Read tickets')).toBeNull(); // implied by the write ability
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(api.listOAuthConnections).toHaveBeenCalledWith(true);
  });

  it('a person only asks for their own connections and does not see the app list', async () => {
    api.listOAuthConnections.mockResolvedValue([connection()]);
    const { McpConnections } = await import('./McpConnections');
    render(<McpConnections mode="mine" />);
    await screen.findByText('Claude');
    expect(api.listOAuthConnections).toHaveBeenCalledWith(false);
    expect(api.listOAuthClients).not.toHaveBeenCalled();
    expect(screen.queryByText('Signed in as')).toBeNull();
  });

  it('disconnects after a confirmation and reloads', async () => {
    api.listOAuthConnections.mockResolvedValueOnce([connection()]).mockResolvedValue([]);
    api.revokeOAuthConnection.mockResolvedValue(undefined);
    const user = userEvent.setup();
    const { McpConnections } = await import('./McpConnections');
    render(<McpConnections mode="organization" />);
    await user.click(await screen.findByRole('button', { name: /Disconnect Claude \(Alex Agent\)/ }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(api.revokeOAuthConnection).toHaveBeenCalledWith('g1'));
    expect(await screen.findByText('No assistants signed in yet')).toBeTruthy();
  });

  it('administrators block an app for the organization and allow it again', async () => {
    api.listOAuthConnections.mockResolvedValue([connection()]);
    api.listOAuthClients.mockResolvedValueOnce([{ id: 'ftc_1', name: 'Claude', redirectHosts: ['claude.ai'], registeredAt: '2026-12-01T09:00:00Z', activeConnections: 1, lastUsedAt: null, blocked: false }])
      .mockResolvedValue([{ id: 'ftc_1', name: 'Claude', redirectHosts: ['claude.ai'], registeredAt: '2026-12-01T09:00:00Z', activeConnections: 0, lastUsedAt: null, blocked: true }]);
    api.blockOAuthClient.mockResolvedValue({ revokedConnections: 1 });
    api.allowOAuthClient.mockResolvedValue(undefined);
    const user = userEvent.setup();
    const { McpConnections } = await import('./McpConnections');
    render(<McpConnections mode="organization" />);
    await user.click(await screen.findByRole('button', { name: 'Block Claude' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Block app' }));
    await waitFor(() => expect(api.blockOAuthClient).toHaveBeenCalledWith('ftc_1'));
    await user.click(await screen.findByRole('button', { name: 'Allow Claude again' }));
    await waitFor(() => expect(api.allowOAuthClient).toHaveBeenCalledWith('ftc_1'));
  });

  it('says so when they cannot be loaded', async () => {
    api.listOAuthConnections.mockRejectedValue(new Error('Only administrators can see every connection.'));
    const { McpConnections } = await import('./McpConnections');
    render(<McpConnections mode="organization" />);
    expect(await screen.findByText('Connections could not be loaded')).toBeTruthy();
  });
});
