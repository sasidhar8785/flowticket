import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';

const state = vi.hoisted(() => ({ role: 'tenant_admin', tenantId: 't1', getTenantSettings: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: state.role }, tenantId: state.tenantId }) }));
vi.mock('@/services/TenantService', () => ({ tenantService: { getTenantSettings: state.getTenantSettings } }));

import { SetupGate } from './SetupGate';

const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <SetupGate>
      <Routes>
        <Route path="/dashboard" element={<div>dashboard</div>} />
        <Route path="/onboarding" element={<div>wizard</div>} />
      </Routes>
    </SetupGate>
  </MemoryRouter>,
);

beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); state.role = 'tenant_admin'; });

describe('SetupGate', () => {
  it('sends an administrator of a pending organization to the setup wizard', async () => {
    state.getTenantSettings.mockResolvedValue({ settings: { setup: 'pending' } });
    renderAt('/dashboard');
    expect(await screen.findByText('wizard')).toBeTruthy();
  });

  it.each(['done', 'skipped', undefined])('leaves the app alone when setup is %s', async (setup) => {
    state.getTenantSettings.mockResolvedValue({ settings: { setup } });
    renderAt('/dashboard');
    await waitFor(() => expect(state.getTenantSettings).toHaveBeenCalled());
    expect(screen.getByText('dashboard')).toBeTruthy();
  });

  it('never checks for people who are not administrators', async () => {
    state.role = 'agent';
    renderAt('/dashboard');
    expect(screen.getByText('dashboard')).toBeTruthy();
    expect(state.getTenantSettings).not.toHaveBeenCalled();
  });

  it('checks once per session, so leaving the wizard by the menu is not undone', async () => {
    state.getTenantSettings.mockResolvedValue({ settings: { setup: 'pending' } });
    const first = renderAt('/dashboard');
    await screen.findByText('wizard');
    first.unmount();
    renderAt('/dashboard');
    expect(screen.getByText('dashboard')).toBeTruthy();
    expect(state.getTenantSettings).toHaveBeenCalledTimes(1);
  });

  it('does not block the app when the settings cannot be read', async () => {
    state.getTenantSettings.mockRejectedValue(new Error('down'));
    renderAt('/dashboard');
    await waitFor(() => expect(state.getTenantSettings).toHaveBeenCalled());
    expect(screen.getByText('dashboard')).toBeTruthy();
  });
});
