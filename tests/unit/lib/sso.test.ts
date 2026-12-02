import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import { apiClient } from '@/lib/api-client';
import { fetchSsoProviders, parseSsoFragment, ssoErrorMessage, GENERIC_SSO_ERROR } from '@/lib/sso';

describe('parseSsoFragment', () => {
  it('reads the session tokens the sso-service puts in the fragment', () => {
    expect(parseSsoFragment('#token=access.jwt&refresh=refresh-1')).toEqual({
      kind: 'session',
      accessToken: 'access.jwt',
      refreshToken: 'refresh-1',
    });
  });

  it('accepts the access_token / refresh_token spelling and a missing refresh token', () => {
    expect(parseSsoFragment('access_token=a&refresh_token=r')).toEqual({ kind: 'session', accessToken: 'a', refreshToken: 'r' });
    expect(parseSsoFragment('#token=a')).toEqual({ kind: 'session', accessToken: 'a', refreshToken: null });
  });

  it('detects the two-step verification hand-off', () => {
    expect(parseSsoFragment('#mfa_required=1&mfa_token=challenge')).toEqual({ kind: 'mfa', mfaToken: 'challenge' });
  });

  it('does not treat mfa_required without a token as a session or a challenge', () => {
    expect(parseSsoFragment('#mfa_required=1')).toEqual({ kind: 'invalid' });
  });

  it('turns an error code into a friendly message and never echoes unknown codes', () => {
    const known = parseSsoFragment('#error=google_auth_failed');
    expect(known.kind).toBe('error');
    expect(ssoErrorMessage('google_auth_failed')).not.toBe(GENERIC_SSO_ERROR);
    expect(parseSsoFragment('#error=<script>alert(1)</script>')).toEqual({ kind: 'error', message: GENERIC_SSO_ERROR });
  });

  it('reports empty or unrelated fragments as invalid', () => {
    expect(parseSsoFragment('')).toEqual({ kind: 'invalid' });
    expect(parseSsoFragment('#')).toEqual({ kind: 'invalid' });
    expect(parseSsoFragment('#foo=bar')).toEqual({ kind: 'invalid' });
  });
});

describe('apiClient.completeSsoLogin', () => {
  beforeEach(() => localStorage.clear());

  it('stores the tokens under the same keys as a password login and drops a stale tenant selection', () => {
    localStorage.setItem('currentTenantId', 'stale-tenant');
    apiClient.completeSsoLogin('access.jwt', 'refresh-1');
    expect(localStorage.getItem('flowticket_auth_token')).toBe('access.jwt');
    expect(localStorage.getItem('flowticket_refresh_token')).toBe('refresh-1');
    expect(localStorage.getItem('currentTenantId')).toBeNull();
    expect(apiClient.hasToken()).toBe(true);
  });

  it('keeps an existing refresh token untouched when none is supplied', () => {
    localStorage.setItem('flowticket_refresh_token', 'old');
    apiClient.completeSsoLogin('access.jwt', null);
    expect(localStorage.getItem('flowticket_refresh_token')).toBe('old');
  });
});

describe('fetchSsoProviders', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('returns a provider as enabled only for an explicit true', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ google: true })));
    await expect(fetchSsoProviders()).resolves.toEqual({ google: true, oidc: false });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ google: 'yes', oidc: true })));
    await expect(fetchSsoProviders()).resolves.toEqual({ google: false, oidc: true });
  });

  it('fails quietly to hidden on HTTP errors and network failures', async () => {
    fetchMock.mockResolvedValueOnce(new Response('nope', { status: 501 }));
    await expect(fetchSsoProviders()).resolves.toEqual({ google: false, oidc: false });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(fetchSsoProviders()).resolves.toEqual({ google: false, oidc: false });
  });
});
