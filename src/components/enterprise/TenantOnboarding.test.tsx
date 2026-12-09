import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';

const t = vi.hoisted(() => ({
  getTenant: vi.fn(), getTenantSettings: vi.fn(), updateTenant: vi.fn(), updateTenantSettings: vi.fn(),
}));
vi.mock('@/services/TenantService', () => ({ tenantService: t }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ tenantId: 't1', user: { role: 'tenant_admin' } }) }));
vi.mock('@/lib/api-client', () => ({ apiClient: { request: vi.fn() } }));
vi.mock('@/services/userService', () => ({ UserService: {} }));
// The three embedded settings forms have their own tests; here only that the wizard shows them in order.
vi.mock('@/components/settings/EmailSettings', () => ({ default: () => <div>email form</div> }));
vi.mock('@/components/settings/AiSettings', () => ({ default: () => <div>ai form</div> }));
vi.mock('@/components/settings/IntegrationsSettings', () => ({ default: () => <div>integrations form</div> }));

import { TenantOnboarding } from './TenantOnboarding';

const open = () => render(
  <MemoryRouter initialEntries={['/onboarding']}>
    <Routes>
      <Route path="/onboarding" element={<TenantOnboarding />} />
      <Route path="/dashboard" element={<div>dashboard page</div>} />
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.clearAllMocks();
  t.getTenant.mockResolvedValue({ name: 'Acme', domain: 'acme' });
  t.getTenantSettings.mockResolvedValue({ settings: { support_email: 'help@acme.test', setup: 'pending' } });
  t.updateTenant.mockResolvedValue({});
  t.updateTenantSettings.mockResolvedValue({});
});

const goToStep = async (user: ReturnType<typeof userEvent.setup>, title: string) => {
  await user.click(await screen.findByRole('button', { name: new RegExp(title) }));
};

describe('First-run setup wizard', () => {
  it('walks through e-mail, AI and connectors using the real settings forms', async () => {
    const user = userEvent.setup();
    open();
    await goToStep(user, 'E-mail');
    expect(await screen.findByText('email form')).toBeTruthy();
    await goToStep(user, 'AI assistant');
    expect(await screen.findByText('ai form')).toBeTruthy();
    await goToStep(user, 'Connect your tools');
    expect(await screen.findByText('integrations form')).toBeTruthy();
  });

  it('ends with Finish setup, which saves the settings, marks setup done and opens the dashboard', async () => {
    const user = userEvent.setup();
    open();
    await goToStep(user, 'Invite your team');
    await user.click(await screen.findByRole('button', { name: /Finish setup/ }));
    await screen.findByText('dashboard page');
    expect(t.updateTenant).toHaveBeenCalledWith('t1', { name: 'Acme', domain: 'acme' });
    expect(t.updateTenantSettings).toHaveBeenLastCalledWith('t1', { setup: 'done' });
  });

  it('Skip for now records that setup was skipped and does not save the form', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /Skip for now/ }));
    await screen.findByText('dashboard page');
    expect(t.updateTenant).not.toHaveBeenCalled();
    expect(t.updateTenantSettings).toHaveBeenCalledWith('t1', { setup: 'skipped' });
  });

  it('does not mark setup done when the required company details are missing', async () => {
    t.getTenant.mockResolvedValue({ name: '', domain: '' });
    const user = userEvent.setup();
    open();
    await goToStep(user, 'Invite your team');
    await user.click(await screen.findByRole('button', { name: /Finish setup/ }));
    await waitFor(() => expect(screen.queryByText('dashboard page')).toBeNull());
    expect(t.updateTenantSettings).not.toHaveBeenCalledWith('t1', { setup: 'done' });
  });
});
