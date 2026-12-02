import { apiClient } from '@/lib/api-client';
import { getErrorMessage, NETWORK_ERROR_MESSAGE } from '@/lib/form-errors';

/**
 * Public (unauthenticated) auth calls used by the password reset pages.
 * They deliberately bypass apiClient.request(): that helper attaches stored tokens, shows a global
 * error toast and redirects to the login page on 401, none of which fits a public form.
 */
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;

async function postPublic(path: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number; message?: string }> {
  try {
    const response = await fetch(`${apiClient.getBaseUrl()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, message: response.ok ? undefined : getErrorMessage({ ...data, status: response.status }, '') || undefined };
  } catch {
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

export const requestPasswordReset = (email: string) => postPublic('/api/auth/forgot-password', { email });

export const submitPasswordReset = (token: string, password: string) =>
  postPublic('/api/auth/reset-password', { token, password });

/** Facts about an invitation, from POST /api/auth/invite/info (public, token in the body). */
export interface InviteInfo {
  tenant_name: string;
  email: string;
  role: string;
  expires_at: string;
  account_exists: boolean;
}

export interface InviteInfoResult {
  ok: boolean;
  status: number;
  info?: InviteInfo;
  message?: string;
}

export async function fetchInviteInfo(token: string): Promise<InviteInfoResult> {
  try {
    const response = await fetch(`${apiClient.getBaseUrl()}/api/auth/invite/info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data?.data) return { ok: true, status: response.status, info: data.data as InviteInfo };
    return { ok: false, status: response.status, message: getErrorMessage(data, 'This invitation is invalid or has expired.') };
  } catch {
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}

export interface AcceptInviteResult {
  ok: boolean;
  status: number;
  code?: string;
  message?: string;
  createdAccount?: boolean;
}

/**
 * Accepts an invitation. A new person sends name + password (public call). An existing account is accepted with
 * its own session: pass `signedIn: true` to send the stored access token (and refresh it when needed).
 */
export async function acceptInvite(args: { token: string; name?: string; password?: string; signedIn?: boolean }): Promise<AcceptInviteResult> {
  const body = JSON.stringify({ token: args.token, name: args.name, password: args.password });
  try {
    const response = args.signedIn
      ? await apiClient.fetchRaw('/api/auth/invite/accept', { method: 'POST', body })
      : await fetch(`${apiClient.getBaseUrl()}/api/auth/invite/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const data = await response.json().catch(() => ({}));
    return {
      ok: response.ok,
      status: response.status,
      code: data?.code,
      message: response.ok ? undefined : getErrorMessage({ ...data, status: response.status }, ''),
      createdAccount: data?.data?.created_account,
    };
  } catch {
    return { ok: false, status: 0, message: NETWORK_ERROR_MESSAGE };
  }
}
