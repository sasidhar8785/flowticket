import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Dashboard from '@/pages/Dashboard';

// Mock API client (the dashboard calls apiClient.request)
vi.mock('@/lib/api-client', () => ({
  apiClient: {
    request: vi.fn().mockResolvedValue({}),
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

// Mock auth context
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'test-user-id',
      email: 'test@example.com',
      role: 'admin',
      tenantId: '10000000-0000-0000-0000-000000000001',
    },
    isAuthenticated: true,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

// Mock tenant selection (the real hook requires TenantProvider)
vi.mock('@/hooks/useTenant', () => ({
  useEffectiveTenant: () => ({
    tenantId: '10000000-0000-0000-0000-000000000001',
    tenantName: 'Test Tenant',
    tenant: { id: '10000000-0000-0000-0000-000000000001', name: 'Test Tenant' },
  }),
}));

// APM page tracking is a no-op in tests
vi.mock('@/lib/elastic-apm-rum', () => ({
  usePageTracking: vi.fn(),
}));

vi.mock('@/services/dashboardService', () => ({
  DashboardService: {},
}));

vi.mock('@/services/intelligentOpsService', () => ({
  intelligentOpsService: {
    getHealthScore: vi.fn().mockResolvedValue(null),
    getDashboardData: vi.fn().mockResolvedValue(null),
  },
}));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false },
    mutations: { retry: false },
  },
});

const renderWithProviders = (component: React.ReactElement) => {
  return render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        {component}
      </BrowserRouter>
    </QueryClientProvider>
  );
};

describe('Dashboard Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the dashboard heading', async () => {
    renderWithProviders(<Dashboard />);
    expect(await screen.findByText(/dashboard/i)).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Dashboard | FlowTicket'));
  });

  it('requests dashboard stats for the current tenant', async () => {
    const { apiClient } = await import('@/lib/api-client');
    renderWithProviders(<Dashboard />);
    await waitFor(() =>
      expect(apiClient.request).toHaveBeenCalledWith('/api/dashboard/stats?range=30d')
    );
  });
});
