// Single sign-on helpers: which providers the server offers, where to send the browser (Google, or the organization's
// OpenID Connect provider), how to read the result the sso-service puts in the URL fragment of <app>/auth/callback,
// and the tenant administrator API for the OpenID Connect settings.
//
//   success       #token=<access>&refresh=<refresh>
//   two-step      #mfa_required=1&mfa_token=<challenge>
//   enrol 2FA     #mfa_enrollment_required=1&enrollment_token=<limited token>   (the organization requires two-step)
//   failure       /login?error=<code>   (query string, no secrets)  or  #error=<code>
import { API_BASE_URL, apiClient } from '@/lib/api-client';

export interface SsoProviders {
  google: boolean;
  /** At least one organization has OpenID Connect single sign-on enabled: show "Sign in with SSO". */
  oidc: boolean;
}

export type SsoCallbackResult =
  | { kind: 'session'; accessToken: string; refreshToken: string | null }
  | { kind: 'mfa'; mfaToken: string }
  | { kind: 'enroll'; enrollmentToken: string }
  | { kind: 'error'; message: string }
  | { kind: 'invalid' };

const ERROR_MESSAGES: Record<string, string> = {
  google_auth_failed: "Google sign-in didn't complete. The account may not have access to this workspace, or sign-in was cancelled.",
  token_generation_failed: "We couldn't finish signing you in. Try again.",
  access_denied: 'Sign-in was cancelled.',
  sso_failed: "Single sign-on didn't complete. Try again, or ask your administrator to check the connection.",
  sso_not_configured: "Single sign-on isn't set up for that email address.",
  sso_email_unverified: "Your identity provider hasn't verified your email address, so we can't sign you in.",
  sso_no_email: "Your identity provider didn't share an email address. Ask your administrator to allow the email scope.",
  sso_domain_not_allowed: "Your email domain isn't allowed to sign in to this workspace.",
  sso_no_account: "You don't have an account in this workspace yet. Ask an administrator to invite you.",
  sso_no_access: "Your account doesn't have access to this workspace. Ask an administrator to invite you.",
  sso_identity_conflict: 'This account is already linked to a different identity. Ask an administrator for help.',
  sso_admin_password_only: 'Platform administrators sign in with their password.',
  sso_user_limit: "This workspace has reached its user limit, so a new account can't be created.",
  sso_ip_not_allowed: "Sign-in isn't allowed from this network address. Ask your administrator.",
};

export const GENERIC_SSO_ERROR = "Single sign-on didn't complete. Try again.";

/** Friendly text for an error code from the sso-service (unknown codes get a generic message, never echoed). */
export function ssoErrorMessage(code: string | null | undefined): string {
  return (code && ERROR_MESSAGES[code]) || GENERIC_SSO_ERROR;
}

/** Parses `window.location.hash` (with or without the leading "#"). Pure: does not touch the address bar. */
export function parseSsoFragment(hash: string): SsoCallbackResult {
  const params = new URLSearchParams(hash.replace(/^#/, ''));

  const error = params.get('error');
  if (error) return { kind: 'error', message: ssoErrorMessage(error) };

  const mfaToken = params.get('mfa_token');
  if (params.get('mfa_required') === '1' && mfaToken) return { kind: 'mfa', mfaToken };

  const enrollmentToken = params.get('enrollment_token');
  if (params.get('mfa_enrollment_required') === '1' && enrollmentToken) return { kind: 'enroll', enrollmentToken };

  const accessToken = params.get('token') || params.get('access_token');
  if (accessToken) {
    return { kind: 'session', accessToken, refreshToken: params.get('refresh') || params.get('refresh_token') || null };
  }
  return { kind: 'invalid' };
}

/** Browser navigation target that starts the Google round trip (served by the API gateway). */
export function googleSignInUrl(): string {
  return `${API_BASE_URL}/auth/google`;
}

/** Browser navigation target that starts the organization's OpenID Connect round trip for a work email address. */
export function oidcSignInUrl(emailOrDomain: string): string {
  const value = emailOrDomain.trim();
  return `${API_BASE_URL}/auth/oidc/start?${value.includes('@') ? 'email' : 'domain'}=${encodeURIComponent(value)}`;
}

/** True when single sign-on is set up for this work email address (or domain). Any failure means "no". */
export async function hasOidcSignIn(emailOrDomain: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const value = emailOrDomain.trim();
    const response = await fetch(
      `${API_BASE_URL}/auth/oidc/discover?${value.includes('@') ? 'email' : 'domain'}=${encodeURIComponent(value)}`,
      { signal, headers: { Accept: 'application/json' } },
    );
    if (!response.ok) return false;
    const body = await response.json();
    return body?.data?.available === true;
  } catch {
    return false;
  }
}

/** Which SSO buttons to show. Any failure means "none": the login screen must work without it. */
export async function fetchSsoProviders(signal?: AbortSignal): Promise<SsoProviders> {
  try {
    const response = await fetch(`${API_BASE_URL}/auth/sso/providers`, { signal, headers: { Accept: 'application/json' } });
    if (!response.ok) return { google: false, oidc: false };
    const body = await response.json();
    return { google: body?.google === true, oidc: body?.oidc === true };
  } catch {
    return { google: false, oidc: false };
  }
}

// ---------------------------------------------------------------------------
// Tenant administrator API: /api/sso/oidc/* (sso-service). The client secret is write-only.
// ---------------------------------------------------------------------------

export type OidcPreset = 'generic' | 'azure' | 'okta' | 'keycloak' | 'auth0' | 'google';

export interface OidcConfig {
  configured: boolean;
  enabled: boolean;
  provider_preset?: OidcPreset;
  issuer?: string;
  client_id?: string;
  has_client_secret?: boolean;
  scopes?: string;
  allowed_domains?: string[];
  default_role?: 'viewer' | 'agent';
  auto_provision?: boolean;
  require_verified_email?: boolean;
  /** The URL to register as the redirect / callback URL at the identity provider. */
  redirect_uri: string;
  /** false when the server has no SSO_ENCRYPTION_KEY / INTEGRATION_ENCRYPTION_KEY: settings cannot be saved. */
  encryption_configured: boolean;
  protocols: { oidc: boolean; saml: boolean };
}

export interface OidcConfigInput {
  enabled: boolean;
  provider_preset: OidcPreset;
  issuer?: string;
  /** Entra ID only: directory (tenant) id or verified domain; the issuer is derived from it. */
  azure_tenant_id?: string;
  client_id: string;
  /** Leave empty to keep the stored secret. */
  client_secret?: string;
  scopes?: string;
  allowed_domains: string[];
  default_role: 'viewer' | 'agent';
  auto_provision: boolean;
  require_verified_email: boolean;
}

export type OidcTestResult =
  | { ok: true; issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; signing_algorithms: string[]; pkce: boolean }
  | { ok: false; code?: string; message: string };

const tenantHeader = (tenantId?: string): Record<string, string> => (tenantId ? { 'x-tenant-id': tenantId } : {});

export const getOidcConfig = (tenantId?: string) =>
  apiClient.request<OidcConfig>('/api/sso/oidc/config', { headers: tenantHeader(tenantId) });

export const saveOidcConfig = (input: OidcConfigInput, tenantId?: string) =>
  apiClient.request<OidcConfig>('/api/sso/oidc/config', {
    method: 'PUT',
    headers: tenantHeader(tenantId),
    body: JSON.stringify(input),
  });

export const deleteOidcConfig = (tenantId?: string) =>
  apiClient.request('/api/sso/oidc/config', { method: 'DELETE', headers: tenantHeader(tenantId) });

/** Discovery check only (no secret needed): is the issuer reachable and compliant? */
export const testOidcConnection = (input: Pick<OidcConfigInput, 'provider_preset' | 'issuer' | 'azure_tenant_id'>, tenantId?: string) =>
  apiClient.request<OidcTestResult>('/api/sso/oidc/test', {
    method: 'POST',
    headers: tenantHeader(tenantId),
    body: JSON.stringify(input),
  });
