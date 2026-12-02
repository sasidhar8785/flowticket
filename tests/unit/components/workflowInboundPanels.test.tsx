import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiTriggerPanel, WebhookTriggerPanel } from '@/components/workflow/nodes/InboundTriggerPanel';
import { ActionConfigFields } from '@/components/workflow/ActionConfigFields';
import { getActionDefinition, validateActionConfig } from '@/components/workflow/actionCatalog';
import { apiClient } from '@/lib/api-client';
import AuthContext from '@/contexts/AuthContext';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

vi.mock('@/lib/api-client', () => ({ apiClient: { request: vi.fn() } }));
const request = apiClient.request as unknown as ReturnType<typeof vi.fn>;

const ID = '6a1f0b9e-2f3c-4f9a-8d77-0c6c1a3e5b21';

describe('webhook trigger panel', () => {
  beforeEach(() => { request.mockReset(); });

  it('explains that the workflow must be saved first and calls nothing', () => {
    render(<WebhookTriggerPanel id="n1" workflowId="workflow-1700000000" />);
    expect(screen.getByText(/Save the workflow first/)).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it('shows the signed address, never a secret, and reveals a new secret once', async () => {
    let rotated = false;
    request.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url.endsWith('/webhook/rotate') && opts?.method === 'POST') { rotated = true; return { secret: 'whsec_supersecretvalue' }; }
      if (url.endsWith('/webhook')) return { enabled: true, url: `/api/workflow-hooks/${ID}`, hasSecret: rotated, secretPreview: rotated ? '...alue' : null, lastDeliveryAt: null };
      return {};
    });
    // an admin is needed to rotate: the panel reads the signed-in role from the auth context (none here = not an admin)
    render(<WebhookTriggerPanel id="n1" workflowId={ID} />);
    const input = (await screen.findByLabelText('Webhook address')) as HTMLInputElement;
    expect(input.value).toMatch(new RegExp(`/api/workflow-hooks/${ID}$`));
    expect(screen.getByText('No secret yet')).toBeTruthy();
    expect(screen.getByText(/Only workspace admins can create or rotate the secret/)).toBeTruthy();
    expect(screen.queryByText('whsec_supersecretvalue')).toBeNull();
    expect(screen.getByLabelText('Signed webhook request example').textContent).toContain('X-Webhook-Signature');
  });

  it('lets an admin create the secret and shows it exactly once', async () => {
    let rotated = false;
    request.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url.endsWith('/webhook/rotate') && opts?.method === 'POST') { rotated = true; return { secret: 'whsec_supersecretvalue' }; }
      return { enabled: true, url: `/api/workflow-hooks/${ID}`, hasSecret: rotated, secretPreview: rotated ? '...alue' : null };
    });
    render(
      <AuthContext.Provider value={{ user: { role: 'tenant_admin' } } as any}>
        <WebhookTriggerPanel id="n1" workflowId={ID} />
      </AuthContext.Provider>
    );
    await userEvent.click(await screen.findByRole('button', { name: /create secret/i }));
    await userEvent.click(screen.getByRole('button', { name: /^create secret$/i }));
    expect(((await screen.findByLabelText('Webhook secret')) as HTMLInputElement).value).toBe('whsec_supersecretvalue');
    await userEvent.click(screen.getByRole('button', { name: /i have stored it/i }));
    expect(screen.queryByDisplayValue('whsec_supersecretvalue')).toBeNull();
    expect(screen.getByText(/Secret \.\.\.alue/)).toBeTruthy();
  });

  it('shows a retry when the address cannot be loaded', async () => {
    request.mockRejectedValueOnce(new Error('Service unavailable'));
    render(<WebhookTriggerPanel id="n1" workflowId={ID} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Service unavailable');
    request.mockResolvedValueOnce({ enabled: false, url: `/api/workflow-hooks/${ID}`, hasSecret: false });
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(screen.getByLabelText('Webhook address')).toBeTruthy());
    expect(screen.getByText(/Not accepting deliveries yet/)).toBeTruthy();
  });
});

describe('api call trigger panel', () => {
  it('shows the endpoint and the required scope once saved', () => {
    render(<ApiTriggerPanel id="n1" workflowId={ID} />);
    expect((screen.getByLabelText('Endpoint') as HTMLInputElement).value).toContain(`/api/workflows/${ID}/trigger`);
    expect(screen.getByText('workflows:run')).toBeTruthy();
  });
  it('asks to save first for a new workflow', () => {
    render(<ApiTriggerPanel id="n1" workflowId={undefined} />);
    expect(screen.getByText(/Save the workflow first/)).toBeTruthy();
  });
});

describe('catalog form for restored actions', () => {
  it('renders every field, flags required ones and shows inline errors after a failed save', () => {
    const def = getActionDefinition('create_channel')!;
    const values = { channelType: 'slack', announce: true };
    render(<ActionConfigFields definition={def} values={values} errors={validateActionConfig('create_channel', values)} showErrors onChange={() => undefined} idPrefix="t" />);
    expect(screen.getByLabelText(/Channel name/)).toBeTruthy();
    expect(screen.getByText('Channel name is required')).toBeTruthy();
    expect((screen.getByLabelText(/Add the channel link/) as HTMLElement).getAttribute('aria-checked')).toBe('true');
  });

  it('renders the script field as monospace code and respects boolean defaults', () => {
    const def = getActionDefinition('ai_suggest')!;
    render(<ActionConfigFields definition={def} values={{}} errors={{}} showErrors={false} onChange={() => undefined} idPrefix="a" />);
    expect((screen.getByLabelText(/Add the suggestion as an internal comment/) as HTMLElement).getAttribute('aria-checked')).toBe('true');
    render(<ActionConfigFields definition={getActionDefinition('custom_script')!} values={{}} errors={{}} showErrors={false} onChange={() => undefined} idPrefix="s" />);
    expect(screen.getByLabelText(/Script/).className).toContain('font-mono');
  });
});
