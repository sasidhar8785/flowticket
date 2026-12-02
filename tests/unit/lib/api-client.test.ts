import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import { toast } from '@/hooks/use-toast';
import { apiClient } from '@/lib/api-client';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const TENANT = '11111111-1111-1111-1111-111111111111';

describe('apiClient contract', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    localStorage.clear();
    localStorage.setItem('flowticket_auth_token', 'real.jwt.token');
    localStorage.setItem('currentTenantId', TENANT);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('turns a dropped connection into a plain sentence instead of "Failed to fetch"', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(apiClient.request('/api/tickets')).rejects.toThrow(/could not reach the server/i);
  });

  it('lets a caller cancel without rewriting the error', async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await expect(apiClient.request('/api/tickets', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('attaches status and body to server errors and never leaves a bare "HTTP 500"', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 500));
    const err: any = await apiClient.request('/api/tickets').catch((e) => e);
    expect(err.status).toBe(500);
    expect(err.message).toMatch(/server/i);
    expect(err.message).not.toMatch(/^HTTP/);
  });

  it('unwraps the {success, data} envelope', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: { tickets: [], pagination: {} } }));
    await expect(apiClient.request('/api/tickets')).resolves.toEqual({ tickets: [], pagination: {} });
  });

  it('keeps `response.success` working for object payloads without polluting JSON', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: { id: 'p1' } }));
    const policy: any = await apiClient.request('/api/sla/policies', { method: 'POST', body: '{}' });
    expect(policy.success).toBe(true);
    expect(JSON.stringify(policy)).toBe('{"id":"p1"}');
  });

  it('hands back the whole envelope when data is null (e.g. deletes)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: null, message: 'deleted' }));
    await expect(apiClient.request('/api/tickets/T-1', { method: 'DELETE' })).resolves.toMatchObject({ success: true, message: 'deleted' });
  });

  it('reads string error bodies ({error: "text"}) as the Error message', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: false, error: 'Ticket not found' }, 404));
    await expect(apiClient.request('/api/tickets/nope')).rejects.toThrow('Ticket not found');
  });

  it('does not show a global toast on failures (callers own their feedback)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: false, error: 'Boom' }, 500));
    await expect(apiClient.request('/api/tickets')).rejects.toThrow('Boom');
    expect(toast).not.toHaveBeenCalled();
  });

  it('sends auth + tenant headers and never lets callers override Authorization', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: [] }));
    await apiClient.request('/api/users', { headers: { Authorization: 'Bearer stale', 'x-tenant-id': '' } });

    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers.Authorization).toBe('Bearer real.jwt.token');
    expect(headers['x-tenant-id']).toBe(TENANT);
  });

  it('lets a non-empty x-tenant-id override (global admin acting on another tenant)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: [] }));
    await apiClient.request('/api/tenant/members', { headers: { 'X-Tenant-ID': '22222222-2222-2222-2222-222222222222' } });

    expect(fetchMock.mock.calls[0][1].headers['x-tenant-id']).toBe('22222222-2222-2222-2222-222222222222');
  });

  it('falls back to the tenant claim of the token when no tenant was selected', async () => {
    const payload = btoa(JSON.stringify({ tenantId: TENANT })).replace(/=+$/, '');
    localStorage.removeItem('currentTenantId');
    localStorage.setItem('flowticket_auth_token', `h.${payload}.s`);
    expect(apiClient.getCurrentTenantId()).toBe(TENANT);
  });

  it('updates tickets with PUT (ticket-service has no PATCH /tickets/:id)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: { id: 'T-1' } }));
    await apiClient.updateTicket('T-1', { status: 'closed' });
    expect(fetchMock.mock.calls[0][1].method).toBe('PUT');
  });

  it('does not send a JSON content type for FormData uploads', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, data: {} }));
    const form = new FormData();
    form.append('files', new Blob(['x']), 'x.txt');
    await apiClient.request('/api/files/upload', { method: 'POST', body: form });
    expect(fetchMock.mock.calls[0][1].headers['Content-Type']).toBeUndefined();
  });
});
