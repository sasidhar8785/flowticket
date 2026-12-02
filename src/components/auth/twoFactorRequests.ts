import { apiClient } from '@/lib/api-client';

/**
 * Two-step verification (TOTP) calls of the auth-service. All of them need a signed-in session except the
 * sign-in step, which is apiClient.verifyTwoFactorLogin(). Failed codes surface as thrown Errors whose message
 * is safe to show to the user.
 */
export interface TwoFactorStatus {
  /** false when the server has no TWO_FACTOR_ENCRYPTION_KEY: 2FA cannot be turned on there */
  available: boolean;
  enabled: boolean;
  pending: boolean;
  backup_codes_remaining: number;
}

export interface TwoFactorSetup {
  otpauth_uri: string;
  /** base32 secret for manual entry */
  secret: string;
  issuer: string;
  account: string | null;
}

export const getTwoFactorStatus = () => apiClient.request<TwoFactorStatus>('/api/auth/2fa/status');

export const startTwoFactorSetup = () =>
  apiClient.request<TwoFactorSetup>('/api/auth/2fa/setup', { method: 'POST' });

/** Confirms the first code; the returned backup codes are shown exactly once. */
export const confirmTwoFactorSetup = (code: string) =>
  apiClient.request<{ enabled: boolean; backup_codes: string[] }>('/api/auth/2fa/verify', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });

/** `code` is a current 6-digit code or an unused backup code. */
export const disableTwoFactor = (password: string, code: string) =>
  apiClient.request<{ enabled: boolean }>('/api/auth/2fa/disable', {
    method: 'POST',
    body: JSON.stringify({ password, code }),
  });

// ---------------------------------------------------------------------------
// Forced enrollment: the organization requires two-step verification and the user has none yet. Sign-in then
// returns a limited `enrollment_token` instead of a session; it only works for the two calls below (the server
// rejects it everywhere else), so they bypass apiClient (which would attach a stored token and refresh/redirect on 401).
// ---------------------------------------------------------------------------
export interface EnrollmentSession {
  user: { id: string; email: string; name?: string; role: string; tenantId: string };
  accessToken: string;
  refreshToken: string;
}

async function enrollmentRequest<T>(path: string, token: string, body?: Record<string, unknown>): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiClient.getBaseUrl()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body ?? {}),
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof data?.error === 'string' ? data.error : data?.message;
    throw new Error(response.status === 401
      ? 'This setup link has expired. Sign in again to start over.'
      : message || 'Something went wrong. Try again.');
  }
  return (data?.data ?? data) as T;
}

export const startEnrollmentSetup = (enrollmentToken: string) =>
  enrollmentRequest<TwoFactorSetup>('/api/auth/2fa/setup', enrollmentToken);

/** Confirms the first code: turns two-step on, returns the backup codes (shown once) and the signed-in session. */
export const confirmEnrollment = (enrollmentToken: string, code: string) =>
  enrollmentRequest<{ enabled: boolean; backup_codes: string[]; session: EnrollmentSession }>(
    '/api/auth/2fa/verify',
    enrollmentToken,
    { code },
  );
