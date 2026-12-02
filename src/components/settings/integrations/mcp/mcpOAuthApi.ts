import { apiClient } from '@/lib/api-client';

/**
 * Client of the MCP OAuth endpoints (/api/mcp-oauth/*, served by mcp-service through the gateway): the consent page, the
 * "connected with OAuth" list and revoking. They use the signed-in person's own session. Docs: docs/guides/MCP_SERVER.md
 */

export interface ConsentScope {
  id: string;
  label: string;
  text: string;
  /** Changes data (creates, updates, starts workflows) rather than only reading. */
  writes: boolean;
}

export interface ConsentDetails {
  /** Anti-forgery value the decision must send back; a new one is issued every time the page loads. */
  csrf: string;
  expiresAt: string;
  blocked: boolean;
  client: { id: string; name: string; uri: string | null; redirectHost: string; redirectUri: string };
  user: { name: string | null; email: string | null; role: string | null };
  organization: string | null;
  resource: string;
  /** What the person can allow (requested by the app and permitted for their role). */
  scopes: ConsentScope[];
  /** Requested by the app but not available to this person's role. */
  unavailable: { id: string; label: string }[];
}

export interface OAuthInfo {
  serverUrl: string;
  issuer: string;
  https: boolean;
  /** localhost: web connectors cannot reach it. */
  local: boolean;
  accessTokenSeconds: number;
}

export interface OAuthConnection {
  id: string;
  client: { id: string; name: string; redirectHosts: string[] };
  user: { id: string; name: string | null; email: string | null; role: string | null };
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

export interface OAuthClient {
  id: string;
  name: string;
  redirectHosts: string[];
  registeredAt: string;
  activeConnections: number;
  lastUsedAt: string | null;
  blocked: boolean;
}

const base = '/api/mcp-oauth';

export const getOAuthInfo = () => apiClient.request<OAuthInfo>(`${base}/info`, { method: 'GET' });
export const getConsent = (request: string) => apiClient.request<ConsentDetails>(`${base}/requests/${encodeURIComponent(request)}`, { method: 'GET' });
export const sendDecision = (request: string, body: { csrf: string; decision: 'approve' | 'deny'; scopes?: string[] }) =>
  apiClient.request<{ redirect: string; approved: boolean }>(`${base}/requests/${encodeURIComponent(request)}/decision`, { method: 'POST', body: JSON.stringify(body) });

/** `all`: administrators see every connection of the organization; otherwise only your own. */
export const listOAuthConnections = async (all = false) =>
  (await apiClient.request<OAuthConnection[]>(`${base}/connections${all ? '?scope=tenant' : ''}`, { method: 'GET' })) || [];
export const revokeOAuthConnection = (id: string) => apiClient.request(`${base}/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listOAuthClients = async () => (await apiClient.request<OAuthClient[]>(`${base}/clients`, { method: 'GET' })) || [];
export const blockOAuthClient = (id: string) => apiClient.request<{ revokedConnections: number }>(`${base}/clients/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const allowOAuthClient = (id: string) => apiClient.request(`${base}/clients/${encodeURIComponent(id)}/allow`, { method: 'POST', body: JSON.stringify({}) });

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The server only ever answers with the redirect URI the app registered. Check the same rule here before navigating
 * (https, or http on this computer for desktop tools) so a bad answer can never send the browser somewhere else.
 */
export function isSafeRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  } catch {
    return false;
  }
}

/** The consent request id from the page address (?request=...), or '' when it is missing or malformed. */
export const requestIdFrom = (search: string): string => {
  const id = new URLSearchParams(search).get('request') || '';
  return /^[A-Za-z0-9_-]{43}$/.test(id) ? id : '';
};
