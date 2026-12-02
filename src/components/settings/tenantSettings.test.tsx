import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { AiSettings as AiData, AiUsage, EmailSettings as EmailData } from '@/services/tenantSettingsService';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const api = vi.hoisted(() => ({
  ai: { get: vi.fn(), save: vi.fn(), removeKey: vi.fn(), test: vi.fn(), usage: vi.fn() },
  email: { get: vi.fn(), save: vi.fn(), remove: vi.fn(), test: vi.fn() },
}));
vi.mock('@/services/tenantSettingsService', async (orig) => ({ ...(await orig<typeof import('@/services/tenantSettingsService')>()), aiSettingsApi: api.ai, emailSettingsApi: api.email }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { email: 'admin@acme.test', role: 'tenant_admin' } }) }));
vi.mock('@/hooks/useUnsavedChangesWarning', () => ({ useUnsavedChangesWarning: () => ({ showPrompt: false, confirmNavigation: vi.fn(), cancelNavigation: vi.fn() }) }));
// recharts needs layout; the chart is not what these tests are about
vi.mock('recharts', () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { ResponsiveContainer: Box, BarChart: Box, Bar: () => null, CartesianGrid: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null };
});

import AiSettings from './AiSettings';
import EmailSettings from './EmailSettings';

const providers: AiData['providers'] = [
  { id: 'anthropic', label: 'Anthropic (Claude)', defaultModel: 'claude-sonnet-5-5', models: ['claude-sonnet-5-5'], needsKey: true, needsBaseUrl: false },
  { id: 'openai', label: 'OpenAI', defaultModel: 'gpt-4o-mini', models: ['gpt-4o-mini'], needsKey: true, needsBaseUrl: false },
  { id: 'openai_compatible', label: 'OpenAI-compatible server', defaultModel: '', models: [], needsKey: false, needsBaseUrl: true },
];
const ai = (over: Partial<AiData> = {}): AiData => ({
  provider: null, model: null, baseUrl: null, keySet: false, keyUpdatedAt: null, maxRequestsPerHour: 100, monthlyTokenCap: null,
  active: { source: 'rules', label: 'Built-in rule-based assistant', provider: null, model: null, reason: 'not_configured' },
  sharedKey: { available: false, allowed: true }, encryptionAvailable: true, privateHostsAllowed: false, providers,
  limits: { hourly: { used: 0, limit: 100 }, monthly: { tokens: 0, cap: null } }, ...over,
});
const usage: AiUsage = {
  days: 7, totals: { requests: 3, inputTokens: 300, outputTokens: 90, errors: 0 },
  features: [{ feature: 'summary', requests: 3, inputTokens: 300, outputTokens: 90, errors: 0 }],
  daily: [{ date: '2026-12-02', requests: 3, tokens: 390 }], bySource: { tenant: { requests: 3, tokens: 390 } },
  limits: { hourly: { used: 3, limit: 100 }, monthly: { tokens: 390, cap: null } },
};
const email = (over: Partial<EmailData['settings']> = {}, active: Partial<EmailData['active']> = {}): EmailData => ({
  settings: { configured: false, provider: null, fromName: null, fromAddress: null, replyTo: null, smtp: null, sendgrid: null, lastTest: null, updatedAt: null, encryptionAvailable: true, privateHostsAllowed: false, ...over },
  active: { source: 'none', label: 'Not set up', provider: null, from: null, ...active },
  server: { available: false, provider: null },
});

const renderPage = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);
beforeEach(() => { vi.clearAllMocks(); api.ai.usage.mockResolvedValue(usage); });

describe('Settings > AI assistant', () => {
  it('shows which source is active and never asks for the key again once it is saved', async () => {
    api.ai.get.mockResolvedValue(ai({ provider: 'openai', model: 'gpt-4o-mini', keySet: true, active: { source: 'tenant', label: 'Using your key', provider: 'openai', model: 'gpt-4o-mini', reason: null } }));
    renderPage(<AiSettings />);
    expect((await screen.findByTestId('ai-active-label')).textContent).toContain('Using your key');
    expect((screen.getByLabelText(/API key/) as HTMLInputElement).value).toBe('');
    expect(screen.getByLabelText(/API key/).getAttribute('placeholder')).toContain('A key is saved');
    expect(await screen.findByText('Ticket summaries')).toBeTruthy();
  });

  it('names the shared server key and the rule-based assistant', async () => {
    api.ai.get.mockResolvedValue(ai({ active: { source: 'shared', label: 'Using the shared server key', provider: 'openai', model: 'm', reason: null } }));
    const { unmount } = renderPage(<AiSettings />);
    expect((await screen.findByTestId('ai-active-label')).textContent).toContain('Using the shared server key');
    unmount();
    api.ai.get.mockResolvedValue(ai());
    renderPage(<AiSettings />);
    expect(await screen.findByText('Built-in rule-based assistant')).toBeTruthy();
  });

  it('sends the key once with the settings and clears the field', async () => {
    const user = userEvent.setup();
    api.ai.get.mockResolvedValue(ai({ provider: 'openai', model: 'gpt-4o-mini', keySet: true }));
    api.ai.save.mockResolvedValue(ai({ provider: 'openai', model: 'gpt-4o-mini', keySet: true }));
    renderPage(<AiSettings />);
    const key = await screen.findByLabelText(/API key/);
    await user.type(key, 'sk-new-key-123456');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.ai.save).toHaveBeenCalledTimes(1));
    expect(api.ai.save.mock.calls[0][0]).toMatchObject({ provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-new-key-123456', maxRequestsPerHour: 100 });
    await waitFor(() => expect((screen.getByLabelText(/API key/) as HTMLInputElement).value).toBe(''));
  });

  it('shows the real result of a connection test', async () => {
    const user = userEvent.setup();
    api.ai.get.mockResolvedValue(ai({ provider: 'openai', model: 'gpt-4o-mini', keySet: true, active: { source: 'tenant', label: 'Using your key', provider: 'openai', model: 'gpt-4o-mini', reason: null } }));
    api.ai.test.mockResolvedValue({ ok: false, source: 'tenant', label: 'Using your key', error: 'The provider answered HTTP 401: Incorrect API key' });
    renderPage(<AiSettings />);
    await user.click(await screen.findByRole('button', { name: 'Test connection' }));
    expect((await screen.findByRole('alert')).textContent).toContain('HTTP 401');
  });

  it('explains a missing server encryption key instead of failing silently', async () => {
    api.ai.get.mockResolvedValue(ai({ encryptionAvailable: false }));
    renderPage(<AiSettings />);
    expect(await screen.findByText(/INTEGRATION_ENCRYPTION_KEY/)).toBeTruthy();
  });
});

describe('Settings > Email', () => {
  it('shows "Not set up" and disables the test until email works', async () => {
    api.email.get.mockResolvedValue(email());
    renderPage(<EmailSettings />);
    expect((await screen.findByTestId('email-active-label')).textContent).toContain('Not set up');
    expect((screen.getByRole('button', { name: 'Send test email' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows "Using the shared server" and offers a test', async () => {
    api.email.get.mockResolvedValue(email({}, { source: 'server', label: 'Using the shared server', provider: 'smtp', from: 'noreply@op.test' }));
    renderPage(<EmailSettings />);
    expect((await screen.findByTestId('email-active-label')).textContent).toContain('Using the shared server');
    expect((screen.getByRole('button', { name: 'Send test email' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('saves SMTP settings with the password in the request only, then shows the delivered result', async () => {
    const user = userEvent.setup();
    const saved = email({ configured: true, provider: 'smtp', fromAddress: 'help@acme.test', smtp: { host: 'smtp.acme.test', port: 587, security: 'starttls', user: 'mailer', passwordSet: true } }, { source: 'tenant', label: 'Using your server', provider: 'smtp', from: 'help@acme.test' });
    api.email.get.mockResolvedValueOnce(email());
    api.email.save.mockResolvedValue(saved);
    api.email.get.mockResolvedValue(saved);
    api.email.test.mockResolvedValue({ ok: true, source: 'tenant', label: 'Using your server', to: 'admin@acme.test', provider: 'smtp' });
    renderPage(<EmailSettings />);
    await user.type(await screen.findByLabelText('Server'), 'smtp.acme.test');
    await user.type(screen.getByLabelText(/User name/), 'mailer');
    await user.type(screen.getByLabelText('Password'), 'pw-secret-1');
    await user.type(screen.getByLabelText('From address'), 'help@acme.test');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.email.save).toHaveBeenCalledTimes(1));
    expect(api.email.save.mock.calls[0][0]).toMatchObject({ provider: 'smtp', smtpHost: 'smtp.acme.test', smtpUser: 'mailer', smtpPassword: 'pw-secret-1', fromAddress: 'help@acme.test' });
    await waitFor(() => expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe(''));
    await user.click(await screen.findByRole('button', { name: 'Send test email' }));
    expect(await screen.findByText(/Test email sent to admin@acme.test/)).toBeTruthy();
  });

  it('shows the real error of a failed test and of a refused host', async () => {
    const user = userEvent.setup();
    const saved = email({ configured: true, provider: 'smtp', fromAddress: 'help@acme.test', smtp: { host: 'smtp.acme.test', port: 587, security: 'starttls', user: null, passwordSet: false } }, { source: 'tenant', label: 'Using your server', provider: 'smtp', from: 'help@acme.test' });
    api.email.get.mockResolvedValue(saved);
    api.email.test.mockResolvedValue({ ok: false, source: 'tenant', label: 'Using your server', error: 'connect ECONNREFUSED 203.0.113.9:587' });
    renderPage(<EmailSettings />);
    await user.click(await screen.findByRole('button', { name: 'Send test email' }));
    expect((await screen.findByRole('alert')).textContent).toContain('ECONNREFUSED');
    api.email.save.mockRejectedValue(new Error('This mail server address is not allowed: Target address is not allowed.'));
    await user.type(screen.getByLabelText('From address'), '2');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/This mail server address is not allowed/)).toBeTruthy();
  });
});
