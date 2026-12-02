import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { buildSnippets, KEY_PLACEHOLDER } from './snippets';
import { isAssistantKey, keyStatus, scopeLabel, timeAgo, visibleScopes, MCP_KEY_DESCRIPTION, SCOPE_OPTIONS } from './mcpServerApi';

// Radix checkboxes measure themselves; jsdom has no ResizeObserver
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

// Radix checkboxes are buttons with role=checkbox
const isChecked = (el: HTMLElement) => el.getAttribute('data-state') === 'checked' || (el as HTMLInputElement).checked === true;

const URL_ = 'https://help.example.test/mcp';

describe('connection snippets', () => {
  it('cover Claude Code, Claude Desktop, Cursor and VS Code', () => {
    expect(buildSnippets(URL_).map((s) => s.label)).toEqual(['Claude Code', 'Claude Desktop', 'Cursor', 'VS Code']);
  });

  it('put the URL and the key in unchanged, and a placeholder when there is no key', () => {
    const withKey = buildSnippets(URL_, 'ft_abc123');
    for (const s of withKey) {
      expect(s.code, s.label).toContain(URL_);
    }
    expect(withKey.find((s) => s.id === 'claude-code')!.code).toBe(
      `claude mcp add --transport http flowticket ${URL_} --header "Authorization: Bearer ft_abc123"`
    );
    for (const s of buildSnippets(URL_)) expect(s.code, s.label).not.toBe('');
    expect(buildSnippets(URL_).find((s) => s.id === 'cursor')!.code).toContain(`Bearer ${KEY_PLACEHOLDER}`);
  });

  it('produce valid JSON for the file based clients', () => {
    for (const id of ['claude-desktop', 'cursor', 'vscode'] as const) {
      const parsed = JSON.parse(buildSnippets(URL_, 'ft_k').find((s) => s.id === id)!.code);
      expect(parsed).toBeTypeOf('object');
    }
    const cursor = JSON.parse(buildSnippets(URL_, 'ft_k').find((s) => s.id === 'cursor')!.code);
    expect(cursor.mcpServers.flowticket).toEqual({ url: URL_, headers: { Authorization: 'Bearer ft_k' } });
    const vscode = JSON.parse(buildSnippets(URL_, 'ft_k').find((s) => s.id === 'vscode')!.code);
    expect(vscode.servers.flowticket.type).toBe('http');
    expect(vscode.inputs[0]).toMatchObject({ id: 'flowticket-key', password: true });
    expect(JSON.stringify(vscode)).not.toContain('ft_k'); // VS Code asks for the key instead of storing it
    const desktop = JSON.parse(buildSnippets(URL_, 'ft_k').find((s) => s.id === 'claude-desktop')!.code);
    expect(desktop.mcpServers.flowticket.args).toContain(URL_);
    expect(desktop.mcpServers.flowticket.env.FLOWTICKET_AUTH).toBe('Bearer ft_k');
  });
});

describe('assistant key helpers', () => {
  it('recognises keys made for assistants', () => {
    expect(isAssistantKey({ description: MCP_KEY_DESCRIPTION, scopes: ['tickets:read'] })).toBe(true);
    expect(isAssistantKey({ description: null, scopes: ['kb:read'] })).toBe(true);
    expect(isAssistantKey({ description: 'CI', scopes: ['tickets:read', 'tickets:write'] })).toBe(false);
  });

  it('defaults to read-only access', () => {
    expect(SCOPE_OPTIONS.filter((s) => s.defaultOn).map((s) => s.id)).toEqual(['tickets:read', 'kb:read']);
    expect(scopeLabel('workflows:run')).toBe('Run workflows');
    expect(visibleScopes(['tickets:read', 'tickets:write'])).toEqual(['tickets:write']);
  });

  it('reports status and last use honestly', () => {
    const now = Date.parse('2026-12-02T10:00:00Z');
    const base = { is_active: true, revoked_at: null, expires_at: null, last_used_at: null };
    expect(keyStatus(base, now)).toBe('unused');
    expect(keyStatus({ ...base, last_used_at: '2026-12-02T09:50:00Z' }, now)).toBe('active');
    expect(keyStatus({ ...base, last_used_at: '2026-12-01T09:50:00Z' }, now)).toBe('idle');
    expect(keyStatus({ ...base, is_active: false }, now)).toBe('revoked');
    expect(keyStatus({ ...base, expires_at: '2026-12-01T00:00:00Z' }, now)).toBe('expired');
    expect(timeAgo(null, now)).toBe('Never');
    expect(timeAgo('2026-12-02T09:55:00Z', now)).toBe('5 minutes ago');
    expect(timeAgo('2026-12-02T08:00:00Z', now)).toBe('2 hours ago');
    expect(timeAgo('2026-12-02T09:59:50Z', now)).toBe('Just now');
  });
});

const api = vi.hoisted(() => ({
  listAssistantKeys: vi.fn(),
  listMembers: vi.fn(),
  createAssistantKey: vi.fn(),
  revokeKey: vi.fn(),
  probeServer: vi.fn(),
}));
vi.mock('./mcpServerApi', async (orig) => ({ ...(await orig<typeof import('./mcpServerApi')>()), ...api, mcpServerUrl: () => 'https://help.example.test/mcp' }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'tenant_admin' } }) }));
// OAuth endpoints: nothing signed in yet, the server publishes its own address
const oauth = vi.hoisted(() => ({
  getOAuthInfo: vi.fn(),
  listOAuthConnections: vi.fn(),
  listOAuthClients: vi.fn(),
  revokeOAuthConnection: vi.fn(),
  blockOAuthClient: vi.fn(),
  allowOAuthClient: vi.fn(),
}));
vi.mock('./mcpOAuthApi', async (orig) => ({ ...(await orig<typeof import('./mcpOAuthApi')>()), ...oauth }));

describe('McpServerSettings', () => {
  beforeEach(() => {
    Object.values(api).forEach((f) => f.mockReset());
    Object.values(oauth).forEach((f) => f.mockReset());
    oauth.getOAuthInfo.mockResolvedValue({ serverUrl: 'https://help.example.test/mcp', issuer: 'https://help.example.test', https: true, local: false, accessTokenSeconds: 3600 });
    oauth.listOAuthConnections.mockResolvedValue([]);
    oauth.listOAuthClients.mockResolvedValue([]);
    api.probeServer.mockResolvedValue('running');
    api.listAssistantKeys.mockResolvedValue([
      { id: 'k1', name: 'Claude Desktop (Sam)', description: MCP_KEY_DESCRIPTION, key_prefix: 'ft_1a2b3c4d', scopes: ['tickets:read', 'kb:read'], expires_at: null, created_at: '2026-12-01T00:00:00Z', last_used_at: new Date().toISOString(), usage_count: 7, is_active: true, revoked_at: null, acts_as_name: null },
    ]);
    api.listMembers.mockResolvedValue([{ id: 'u1', name: 'Olivia Bennett', email: 'olivia@example.test', role: 'viewer' }]);
  });

  it('shows the server URL, its status, the connected keys and the setup snippets', async () => {
    const { default: McpServerSettings } = await import('./McpServerSettings');
    render(<MemoryRouter><McpServerSettings /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: /AI assistants \(MCP\)/ })).toBeTruthy();
    expect((screen.getByLabelText('Server URL') as HTMLInputElement).value).toBe('https://help.example.test/mcp');
    expect(await screen.findByText('Server is running')).toBeTruthy();
    expect(await screen.findByText('Claude Desktop (Sam)')).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy(); // used a moment ago
    expect(screen.getByRole('tab', { name: 'Claude Code' })).toBeTruthy();
    expect(screen.getByLabelText('Claude Code setup').textContent).toContain('claude mcp add --transport http flowticket https://help.example.test/mcp');
  });

  it('creates a read-only key by default and shows the setup with the new key filled in', async () => {
    api.createAssistantKey.mockResolvedValue({ id: 'k2', api_key: 'ft_' + 'a'.repeat(64) });
    const user = userEvent.setup();
    const { default: McpServerSettings } = await import('./McpServerSettings');
    render(<MemoryRouter><McpServerSettings /></MemoryRouter>);
    await user.click(await screen.findByRole('button', { name: /Connect an assistant/ }));
    await user.type(screen.getByLabelText('Name'), 'Cursor (team)');
    expect(isChecked(screen.getByLabelText(/^Read tickets/))).toBe(true);
    expect(isChecked(screen.getByLabelText(/^Create and update tickets/))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Create key' }));
    await waitFor(() => expect(api.createAssistantKey).toHaveBeenCalled());
    expect(api.createAssistantKey.mock.calls[0][0]).toMatchObject({ name: 'Cursor (team)', scopes: ['tickets:read', 'kb:read'], actsAsUserId: null });
    expect(await screen.findByText("Your assistant's key")).toBeTruthy();
    expect(screen.getAllByLabelText('Claude Code setup').some((el) => el.textContent?.includes('ft_' + 'a'.repeat(64)))).toBe(true);
  });

  it('hides staff-only access when the key acts as a customer', async () => {
    const user = userEvent.setup();
    const { default: McpServerSettings } = await import('./McpServerSettings');
    render(<MemoryRouter><McpServerSettings /></MemoryRouter>);
    await user.click(await screen.findByRole('button', { name: /Connect an assistant/ }));
    expect(screen.getByLabelText(/^Run workflows/)).toBeTruthy();
    await user.selectOptions(await screen.findByLabelText('Acts as'), 'u1');
    await waitFor(() => expect(screen.queryByLabelText(/^Run workflows/)).toBeNull());
    expect(screen.queryByLabelText(/^Look up people/)).toBeNull();
    expect(screen.getByLabelText(/^Create and update tickets/)).toBeTruthy();
  });

  it('says so when the server does not answer', async () => {
    api.probeServer.mockResolvedValue('unreachable');
    const { default: McpServerSettings } = await import('./McpServerSettings');
    render(<MemoryRouter><McpServerSettings /></MemoryRouter>);
    expect((await screen.findByRole('alert')).textContent).toMatch(/did not answer/);
  });
});
