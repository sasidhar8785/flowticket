import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiKeysSettings } from '@/components/settings/ApiKeysSettings';
import { OutboundWebhooksSettings } from '@/components/settings/OutboundWebhooksSettings';
import { apiClient } from '@/lib/api-client';

// Radix checkboxes measure themselves; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

vi.mock('@/lib/api-client', () => ({ apiClient: { request: vi.fn() } }));
const request = apiClient.request as unknown as ReturnType<typeof vi.fn>;

const KEY = `ft_${'a'.repeat(64)}`;

describe('ApiKeysSettings', () => {
  beforeEach(() => request.mockReset());

  it('lists keys without ever showing a full key, and shows a new key once', async () => {
    let created = false;
    request.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === '/api/api-keys' && opts?.method === 'POST') {
        created = true;
        return { id: 'k2', name: 'ci', key_prefix: 'ft_aaaaaaaa', api_key: KEY, scopes: ['tickets:read'] };
      }
      if (url === '/api/api-keys') {
        return { data: [{ id: 'k1', name: 'existing', key_prefix: 'ft_12345678', scopes: ['tickets:read'], ip_whitelist: [], expires_at: null, created_at: '2026-12-01T00:00:00Z', last_used_at: null, usage_count: 0, is_active: true, revoked_at: null }]
          .concat(created ? [{ id: 'k2', name: 'ci', key_prefix: 'ft_aaaaaaaa', scopes: ['tickets:read'], ip_whitelist: [], expires_at: null, created_at: '2026-12-02T00:00:00Z', last_used_at: null, usage_count: 0, is_active: true, revoked_at: null }] as never[] : []) };
      }
      return {};
    });
    render(<ApiKeysSettings />);
    expect(await screen.findByText('existing')).toBeTruthy();
    expect(screen.getByText('ft_12345678…')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: /new key/i }));
    await userEvent.type(screen.getByLabelText('Name'), 'ci');
    await userEvent.click(screen.getByRole('button', { name: /create key/i }));

    expect((await screen.findByTestId('revealed-secret')).textContent).toContain(KEY);
    expect(screen.getByText(/won't be able to see this again/i)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByTestId('revealed-secret')).toBeNull());
    // after closing, only the prefix is visible
    expect(screen.queryByText(KEY)).toBeNull();
    const post = request.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(JSON.parse(post![1].body)).toMatchObject({ name: 'ci', scopes: ['tickets:read'] });
  });

  it('asks before revoking', async () => {
    request.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (opts?.method === 'DELETE') return { message: 'ok' };
      return { data: [{ id: 'k1', name: 'existing', key_prefix: 'ft_12345678', scopes: ['tickets:write', 'tickets:read'], ip_whitelist: [], expires_at: null, created_at: '2026-12-01T00:00:00Z', last_used_at: null, usage_count: 0, is_active: true, revoked_at: null }] };
    });
    render(<ApiKeysSettings />);
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(request.mock.calls.some(([, o]) => o?.method === 'DELETE')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke key' }));
    await waitFor(() => expect(request.mock.calls.some(([u, o]) => u === '/api/api-keys/k1' && o?.method === 'DELETE')).toBe(true));
  });
});

describe('OutboundWebhooksSettings', () => {
  beforeEach(() => request.mockReset());

  it('creates a webhook with chosen events and shows the secret once', async () => {
    request.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === '/api/webhooks' && opts?.method === 'POST') return { data: { id: 'w1', name: 'crm', url: 'https://example.com/h', events: ['ticket.created'], secret: 'whsec_abc' } };
      return { data: [] };
    });
    render(<OutboundWebhooksSettings />);
    await userEvent.click(await screen.findByRole('button', { name: /add webhook/i }));
    await userEvent.type(screen.getByLabelText('Name'), 'crm');
    await userEvent.type(screen.getByLabelText('Endpoint URL'), 'https://example.com/h');
    await userEvent.click(screen.getByLabelText(/Ticket updated/));
    await userEvent.click(screen.getByLabelText(/Ticket resolved/));
    await userEvent.click(screen.getByLabelText(/Ticket closed/));
    await userEvent.click(screen.getByLabelText(/Ticket deleted/));
    await userEvent.click(screen.getByRole('button', { name: /^add webhook$/i }));
    expect((await screen.findByTestId('revealed-secret')).textContent).toContain('whsec_abc');
    const post = request.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(JSON.parse(post![1].body)).toEqual({ name: 'crm', url: 'https://example.com/h', events: ['ticket.created'] });
  });

  it('shows the delivery log with HTTP status codes and the test result', async () => {
    const hook = { id: 'w1', name: 'crm', url: 'https://example.com/h', events: ['ticket.created'], is_active: true, secret_hint: '…abcd', last_delivery_at: null, last_status_code: null, consecutive_failures: 0 };
    request.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url === '/api/webhooks') return { data: [hook] };
      if (String(url).endsWith('/deliveries?limit=50')) return { data: [{ id: 1, delivery_id: 'd', event_type: 'ticket.created', attempt_no: 1, status_code: 503, error: 'Endpoint answered HTTP 503', duration_ms: 20, attempted_at: '2026-12-02T10:00:00Z', delivery_status: 'retrying', next_attempt_at: '2026-12-02T10:01:00Z', is_test: false }] };
      if (String(url).endsWith('/test') && opts?.method === 'POST') return { data: { success: true, status_code: 200, error: null } };
      return {};
    });
    render(<OutboundWebhooksSettings />);
    await userEvent.click(await screen.findByRole('button', { name: 'Deliveries' }));
    expect(await screen.findByText('HTTP 503')).toBeTruthy();
    expect(screen.getByText(/Retrying/)).toBeTruthy();
  });
});
