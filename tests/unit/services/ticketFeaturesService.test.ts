import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import { csatApi, CsatLinkError, cannedResponsesApi } from '@/services/ticketFeaturesService';
import { apiClient } from '@/lib/api-client';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('public CSAT calls', () => {
  const fetchMock = vi.fn();
  beforeEach(() => { vi.stubGlobal('fetch', fetchMock); fetchMock.mockReset(); });
  afterEach(() => vi.unstubAllGlobals());

  it('sends the token without credentials or a tenant header', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { success: true, data: { ticketId: 'TICK-1', ticketTitle: 'VPN', eligible: true, alreadyRated: false, rating: null } }));
    const request = await csatApi.getRequest('a.b');
    expect(request.ticketTitle).toBe('VPN');
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/api/csat/respond?token=a.b');
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization|x-tenant-id/i);
  });

  it('posts the rating and omits an empty comment', async () => {
    fetchMock.mockResolvedValueOnce(json(201, { success: true, data: { ticketId: 'TICK-1', rating: 'good' } }));
    await csatApi.submit('tok', 'good', '');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: 'tok', rating: 'good' });
  });

  it('maps server error codes to CsatLinkError', async () => {
    fetchMock.mockResolvedValueOnce(json(410, { success: false, error: 'This feedback link has expired.', code: 'LINK_EXPIRED' }));
    await expect(csatApi.getRequest('x')).rejects.toMatchObject({ name: 'CsatLinkError', code: 'LINK_EXPIRED', status: 410 });
    fetchMock.mockResolvedValueOnce(json(409, { success: false, error: 'already', code: 'ALREADY_RATED' }));
    const err = await csatApi.submit('x', 'bad').catch((e) => e);
    expect(err).toBeInstanceOf(CsatLinkError);
    expect(err.code).toBe('ALREADY_RATED');
  });

  it('survives a non-JSON failure', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 502 }));
    await expect(csatApi.getRequest('x')).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/try again/i) });
  });
});

describe('canned response render', () => {
  it('returns the rendered text', async () => {
    const spy = vi.spyOn(apiClient, 'request').mockResolvedValueOnce({ text: 'Hi Dana' });
    await expect(cannedResponsesApi.render('r1', 'TICK-1')).resolves.toBe('Hi Dana');
    expect(spy.mock.calls[0][0]).toBe('/api/canned-responses/r1/render');
    expect(JSON.parse(String(spy.mock.calls[0][1]?.body))).toEqual({ ticketId: 'TICK-1' });
    spy.mockRestore();
  });
});
