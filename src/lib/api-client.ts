// API Client for FlowTicket Enterprise Backend - Microservices Architecture
// Note: Elastic APM RUM automatically instruments fetch() calls
// No manual span tracking needed - it handles distributed tracing automatically

import { NETWORK_ERROR_MESSAGE, TIMEOUT_ERROR_MESSAGE, isNetworkError, statusMessage } from '@/lib/form-errors';

// Base URL of the API gateway. Always comes from VITE_API_BASE_URL (see .env.example).
// Leave it empty to use same-origin relative URLs, e.g. behind a reverse proxy or the Vite dev proxy.
// When the variable is not defined at all we fall back to the local gateway in production builds and
// to relative URLs (Vite dev proxy) in development.
const rawBaseUrl = import.meta.env.VITE_API_BASE_URL as string | undefined;
export const API_BASE_URL: string = (
  rawBaseUrl !== undefined ? rawBaseUrl : (import.meta.env.PROD ? 'http://localhost:3080' : '')
).replace(/\/+$/, '');
// The gateway itself aborts upstream calls after 30s, so never time out earlier than that.
const API_TIMEOUT = Math.max(parseInt(import.meta.env.VITE_API_TIMEOUT || '30000') || 30000, 30000);

// Storage keys
const TOKEN_KEY = import.meta.env.VITE_JWT_STORAGE_KEY || 'flowticket_auth_token';
const REFRESH_TOKEN_KEY = import.meta.env.VITE_REFRESH_TOKEN_KEY || 'flowticket_refresh_token';
const TENANT_KEY = 'currentTenantId';

class ApiClient {
  private baseURL: string;
  private timeout: number;
  public defaults: {
    headers: {
      common: Record<string, string>;
    };
  };

  constructor() {
    this.baseURL = API_BASE_URL;
    this.timeout = API_TIMEOUT;
    this.defaults = {
      headers: {
        common: {}
      }
    };
  }

  // Get stored token
  private getToken(): string | null {
    return localStorage.getItem(TOKEN_KEY);
  }

  // Get stored refresh token  
  private getRefreshToken(): string | null {
    return localStorage.getItem(REFRESH_TOKEN_KEY);
  }

  // Store tokens
  private setTokens(accessToken: string, refreshToken?: string): void {
    localStorage.setItem(TOKEN_KEY, accessToken);
    if (refreshToken) {
      localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    }
  }

  // Clear tokens (but preserve tenant selection)
  private clearTokens(): void {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    // NOTE: Do NOT clear tenant - user's tenant selection should persist across re-logins
    // localStorage.removeItem(TENANT_KEY);
  }

  // True when an access token is stored (does not validate it)
  hasToken(): boolean {
    return !!this.getToken();
  }

  // Drop stored tokens (keeps the tenant selection, see clearTokens)
  clearSession(): void {
    this.clearTokens();
  }

  // Get current tenant ID: explicit selection first, then the tenant claim of the stored JWT
  getCurrentTenantId(): string | null {
    const storedTenantId = localStorage.getItem(TENANT_KEY);
    if (storedTenantId) return storedTenantId;

    const token = this.getToken();
    if (token) {
      try {
        const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (payload && typeof payload.tenantId === 'string') return payload.tenantId;
      } catch {
        // malformed token - treat as "no tenant"
      }
    }
    return null;
  }

  // Absolute base URL used by every request (also useful for components that must call fetch directly)
  getBaseUrl(): string {
    return this.baseURL;
  }

  // Auth + tenant headers for callers that cannot use request() (multipart uploads, blob downloads)
  getAuthHeaders(): Record<string, string> {
    const token = this.getToken();
    const tenantId = this.getCurrentTenantId();
    return {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(tenantId && { 'x-tenant-id': tenantId }),
    };
  }

  // Set current tenant ID
  setTenantContext(tenantId: string | null): void {
    
    // Set a flag to indicate we're switching tenants
    (window as any).isTenantSwitching = true;
    (window as any).tenantSwitchTime = Date.now();
    
    if (tenantId) {
      localStorage.setItem(TENANT_KEY, tenantId);
    }
    // NOTE: Do NOT remove tenant from localStorage when null is passed
    // This preserves the user's tenant selection across sessions
    // The tenant will only be cleared on explicit user action (logout with intent to clear)
    
    // Clear the flag after a short delay
    setTimeout(() => {
      (window as any).isTenantSwitching = false;
      (window as any).tenantSwitchTime = null;
    }, 2000);
  }

  // Build request headers (auth, tenant, JSON content type unless the body is FormData).
  // The client owns the Authorization header (a caller-supplied, possibly stale token must never override
  // a refreshed one) and ignores empty header values; a non-empty x-tenant-id from the caller wins, which
  // is how a global admin acts on another tenant. Header names are case-insensitive, so normalise them.
  private buildHeaders(options: RequestInit, tokenOverride?: string | null): Record<string, string> {
    const token = tokenOverride ?? this.getToken();
    const tenantId = this.getCurrentTenantId();
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;

    const extra: Record<string, string> = {};
    const provided: Record<string, string> =
      typeof Headers !== 'undefined' && options.headers instanceof Headers
        ? Object.fromEntries(options.headers.entries())
        : Array.isArray(options.headers)
          ? Object.fromEntries(options.headers)
          : ((options.headers ?? {}) as Record<string, string>);
    Object.entries(provided).forEach(([key, value]) => {
      const name = key.toLowerCase();
      if (name === 'authorization' || value === '' || value === undefined || value === null) return;
      extra[name] = value;
    });

    return {
      // A caller-supplied content-type replaces the default (two spellings in one object would be sent as the
      // single value "application/json, application/json", which servers do not parse as JSON).
      ...(!isFormData && !('content-type' in extra) && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(tenantId && { 'x-tenant-id': tenantId }),
      ...this.defaults.headers.common,
      ...extra,
    };
  }

  // Perform the fetch (with timeout) and transparently refresh an expired access token once.
  // Returns the raw Response so callers can decide how to read the body (JSON, blob, ...).
  private async fetchWithAuth(endpoint: string, options: RequestInit = {}): Promise<Response> {
    const url = `${this.baseURL}${endpoint}`;
    const token = this.getToken();

    const doFetch = async (tokenOverride?: string | null) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeout);
      try {
        return await fetch(url, {
          ...options,
          headers: this.buildHeaders(options, tokenOverride),
          signal: options.signal ?? controller.signal,
        });
      } catch (error) {
        // A dropped connection or timeout must reach every form as a sentence, not "Failed to fetch"
        if ((error as Error)?.name === 'AbortError' && options.signal?.aborted) throw error; // the caller cancelled
        if ((error as Error)?.name === 'AbortError') throw Object.assign(new Error(TIMEOUT_ERROR_MESSAGE), { name: 'TimeoutError', cause: error });
        if (isNetworkError(error)) throw Object.assign(new Error(NETWORK_ERROR_MESSAGE), { name: 'NetworkError', cause: error });
        throw error;
      } finally {
        clearTimeout(timer);
      }
    };

    const response = await doFetch();

    // Handle 401 - try to refresh token (never for the auth endpoints themselves)
    if (response.status === 401 && token &&
        !endpoint.startsWith('/api/auth/login') && !endpoint.startsWith('/api/auth/refresh') &&
        !endpoint.startsWith('/api/auth/2fa/login')) {
      const refreshed = await this.refreshToken();
      if (refreshed) {
        return doFetch(this.getToken());
      }

      // Don't redirect if we're in the middle of tenant switching
      if ((window as any).isTenantSwitching) {
        console.warn('API CLIENT: Token refresh failed during tenant switching - NOT clearing tokens or redirecting');
        throw new Error('Authentication failed during tenant switch');
      }
      console.warn('API CLIENT: Token refresh failed - clearing tokens and redirecting to login');
      this.clearTokens();
      window.location.href = '/login';
      throw new Error('Authentication failed');
    }

    return response;
  }

  // Make HTTP request (public method). Resolves with the unwrapped `data` payload of the
  // backend envelope {success, data}, or the raw JSON body when there is no such envelope.
  async request<T = any>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    try {
      const response = await this.fetchWithAuth(endpoint, options);
      return await this.handleResponse<T>(response);
    } catch (error) {
      if (import.meta.env.DEV) console.error('API Request failed:', endpoint, error);
      throw error;
    }
  }

  // Like fetch(), but with the shared base URL, auth + tenant headers, timeout and token refresh.
  // Returns the raw Response for callers that need to inspect status codes or non-JSON bodies themselves.
  async fetchRaw(endpoint: string, options: RequestInit = {}): Promise<Response> {
    return this.fetchWithAuth(endpoint, options);
  }

  // Make a request and return the response body as a Blob (CSV/PDF exports, file downloads)
  async requestBlob(endpoint: string, options: RequestInit = {}): Promise<Blob> {
    const response = await this.fetchWithAuth(endpoint, options);
    if (!response.ok) {
      throw await this.buildHttpError(response);
    }
    return response.blob();
  }

  // Extract a human readable message from an error response.
  // Backends return either {error: 'text'}, {error: {message}}, {message: 'text'} or a list of field problems.
  private async buildHttpError(response: Response): Promise<Error> {
    const body = await response.json().catch(() => ({}));
    const err = body?.error;
    const detail = Array.isArray(body?.details) ? body.details[0] : undefined;
    const message =
      (typeof err === 'string' ? err : err?.message) ||
      body?.message ||
      (typeof detail === 'string' ? detail : detail?.message) ||
      statusMessage(response.status) ||
      `HTTP ${response.status}`;
    // status/body let forms show field-level messages and pick a plain-language fallback (see lib/form-errors)
    return Object.assign(new Error(message), { status: response.status, body });
  }

  // Handle API response
  private async handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
      // No global toast here: callers own their feedback (inline error, retry state or their own toast),
      // otherwise every failure would be reported twice.
      throw await this.buildHttpError(response);
    }

    // 204 No Content / empty bodies
    const text = await response.text();
    if (!text) {
      return undefined as T;
    }
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      return text as unknown as T;
    }

    // Handle backend response format: {success: true, data: {...}}
    if (data && data.success && data.data !== undefined) {
      // {success: true, data: null, message} (e.g. deletes): hand back the whole envelope so callers can
      // still read `.success` / `.message`.
      if (data.data === null) {
        return data;
      }
      // Many call sites were written against the raw envelope and test `response.success` after an
      // unwrapped request(). Expose a hidden (non-enumerable) `success` flag on object payloads so those
      // checks keep working; it is invisible to JSON.stringify, spread and Object.keys.
      if (typeof data.data === 'object' && Object.isExtensible(data.data) && !('success' in data.data)) {
        Object.defineProperty(data.data, 'success', { value: true, enumerable: false });
      }
      return data.data;
    }

    // Handle auth verify format: {success: true, valid: true, user: {...}}
    if (data && data.success && data.user) {
      return data.user;
    }

    // Fallback to direct data
    return data;
  }

  // Refresh access token
  private async refreshToken(): Promise<boolean> {
    const refreshToken = this.getRefreshToken();
    if (!refreshToken) return false;

    try {
      const response = await fetch(`${this.baseURL}/api/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.getCurrentTenantId() && { 'x-tenant-id': this.getCurrentTenantId() as string }),
        },
        body: JSON.stringify({ refreshToken: refreshToken }),
      });

      if (response.ok) {
        const data = await response.json();
        // Auth service format: {success, data: {accessToken, refreshToken}}
        if (data.data && data.data.accessToken) {
          this.setTokens(data.data.accessToken, data.data.refreshToken);
          return true;
        }
        if (data.tokens?.access_token) {
          this.setTokens(data.tokens.access_token, data.tokens.refresh_token);
          return true;
        }
      }
      return false;
    } catch (error) {
      console.error('Token refresh failed:', error);
      return false;
    }
  }

  // Auth methods
  // Resolves with the auth-service payload {user: {id,email,name,role,tenantId}, accessToken, refreshToken}.
  // When the account has two-step verification turned on, no session is created: it resolves with
  // {mfa_required: true, mfa_token} instead and the caller must finish with verifyTwoFactorLogin().
  async login(email: string, password: string): Promise<any> {
    const data = await this.request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    return this.storeLoginSession(data);
  }

  // Second step of sign-in: exchange the mfa_token from login() plus a 6-digit code (or a backup code) for a session.
  async verifyTwoFactorLogin(mfaToken: string, code: string): Promise<any> {
    const data = await this.request('/api/auth/2fa/login', {
      method: 'POST',
      body: JSON.stringify({ mfa_token: mfaToken, code }),
    });
    return this.storeLoginSession(data);
  }

  // Finish a Google sign-in: the sso-service hands the browser the same auth-service session tokens a password
  // login would return, so they are stored exactly like it (no tenant claim in the payload -> a stale selection
  // is dropped and the tenant is derived from the token).
  completeSsoLogin(accessToken: string, refreshToken?: string | null): void {
    this.storeLoginSession({ accessToken, refreshToken: refreshToken || undefined });
  }

  // Store the tokens of a completed sign-in (request() already unwrapped {success, data}).
  private storeLoginSession(data: any): any {
    if (data?.mfa_required) {
      return data;
    }
    if (data?.accessToken) {
      this.setTokens(data.accessToken, data.refreshToken);
      // A fresh login always starts in the user's own tenant. A stale selection left over from a
      // previous session would be rejected (403) by the services for non-global users.
      if (data.user?.tenantId) {
        localStorage.setItem(TENANT_KEY, data.user.tenantId);
      } else {
        localStorage.removeItem(TENANT_KEY);
      }
    } else if (data?.data?.accessToken) {
      this.setTokens(data.data.accessToken, data.data.refreshToken);
    } else if (data?.tokens) {
      this.setTokens(data.tokens.access_token, data.tokens.refresh_token);
    }

    return data;
  }

  async register(userData: any): Promise<any> {
    return this.request('/api/auth/register', {
      method: 'POST', 
      body: JSON.stringify(userData),
    });
  }

  async logout(): Promise<void> {
    try {
      await this.request('/api/auth/logout', { method: 'POST' });
    } finally {
      this.clearTokens();
    }
  }

  // Resolves with the decoded token claims returned by /api/auth/verify:
  // {userId, email, role, tenantId, effectiveTenantId, ...}
  async getProfile(): Promise<any> {
    return this.request('/api/auth/verify');
  }

  // Ticket methods
  async getTickets(filters: any = {}): Promise<any> {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        params.append(key, String(value));
      }
    });
    
    const query = params.toString();
    return this.request(`/api/tickets${query ? `?${query}` : ''}`);
  }

  async getTicket(id: string): Promise<any> {
    return this.request(`/api/tickets/${id}`);
  }

  async createTicket(ticketData: any): Promise<any> {
    return this.request('/api/tickets', {
      method: 'POST',
      body: JSON.stringify(ticketData),
    });
  }

  // ticket-service exposes PUT /tickets/:id (partial updates are accepted)
  async updateTicket(id: string, updates: any): Promise<any> {
    return this.request(`/api/tickets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  }

  async deleteTicket(id: string): Promise<any> {
    return this.request(`/api/tickets/${id}`, {
      method: 'DELETE',
    });
  }

  // User methods
  // Resolves with {users: [...], pagination: {...}} (admin roles only)
  async getUsers(params: Record<string, any> = {}): Promise<any> {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') query.append(k, String(v));
    });
    return this.request(`/api/users${query.toString() ? `?${query.toString()}` : ''}`);
  }

  async updateUser(id: string, updates: any): Promise<any> {
    return this.request(`/api/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  }

  // Tenant methods
  async getTenants(): Promise<any> {
    return this.request('/api/tenant/all');
  }

  // NOTE: tenant-service has no "create tenant" endpoint yet (new tenants are created through the
  // signup/approval flow). Kept so existing callers fail with a clear backend 404 instead of a TypeError.
  async createTenant(tenantData: any): Promise<any> {
    return this.request('/api/tenant', {
      method: 'POST',
      body: JSON.stringify(tenantData),
    });
  }

  // tenant-service exposes PUT /tenant for the *current* tenant (selected via x-tenant-id)
  async updateTenant(_id: string, updates: any): Promise<any> {
    return this.request('/api/tenant', {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  }

  // Health check (served by the gateway itself, outside of /api)
  async healthCheck(): Promise<any> {
    return this.request('/health');
  }

  // HTTP method convenience wrappers
  async get<T = any>(endpoint: string, options?: { params?: Record<string, any> }): Promise<T> {
    let url = endpoint;
    if (options?.params && Object.keys(options.params).length > 0) {
      const queryParams = new URLSearchParams();
      Object.entries(options.params).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          queryParams.append(key, String(value));
        }
      });
      const queryString = queryParams.toString();
      if (queryString) {
        url += (url.includes('?') ? '&' : '?') + queryString;
      }
    }
    return this.request<T>(url, { method: 'GET' });
  }

  async post<T = any>(endpoint: string, data?: any): Promise<T> {
    return this.request<T>(endpoint, { 
      method: 'POST',
      body: data ? JSON.stringify(data) : undefined
    });
  }

  async put<T = any>(endpoint: string, data?: any): Promise<T> {
    return this.request<T>(endpoint, { 
      method: 'PUT',
      body: data ? JSON.stringify(data) : undefined
    });
  }

  async patch<T = any>(endpoint: string, data?: any): Promise<T> {
    return this.request<T>(endpoint, { 
      method: 'PATCH',
      body: data ? JSON.stringify(data) : undefined
    });
  }

  async delete<T = any>(endpoint: string): Promise<T> {
    return this.request<T>(endpoint, { method: 'DELETE' });
  }
}

// Create singleton instance
export const apiClient = new ApiClient();

// Compatibility functions for Supabase migration
export const supabase = {
  auth: {
    signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
      try {
        const data = await apiClient.login(email, password);
        return { data: { user: data.user, session: data.session }, error: null };
      } catch (error: any) {
        return { data: { user: null, session: null }, error: { message: error.message } };
      }
    },
    signUp: async ({ email, password, options }: any) => {
      try {
        const data = await apiClient.register({ email, password, ...options.data });
        return { data: { user: data.user, session: null }, error: null };
      } catch (error: any) {
        return { data: { user: null, session: null }, error: { message: error.message } };
      }
    },
    signOut: async () => {
      try {
        await apiClient.logout();
        return { error: null };
      } catch (error: any) {
        return { error: { message: error.message } };
      }
    },
    getSession: async () => {
      const token = localStorage.getItem(TOKEN_KEY);
      if (token) {
        try {
          const user = await apiClient.getProfile();
          return { data: { session: { access_token: token }, user }, error: null };
        } catch (error) {
          return { data: { session: null, user: null }, error: null };
        }
      }
      return { data: { session: null, user: null }, error: null };
    },
    onAuthStateChange: (callback: (...args: any[]) => void) => {
      // Simple implementation - could be enhanced with event listeners
      return () => {}; // unsubscribe function
    }
  },
  from: (table: string) => ({
    select: (columns?: string) => ({
      eq: (column: string, value: any) => ({
        single: async () => {
          // This would need to be implemented based on the table and query
          return { data: null, error: null };
        }
      }),
      order: (column: string, options?: any) => ({
        limit: (count: number) => ({
          // Implementation needed
        })
      })
    }),
    insert: (data: any) => ({
      select: (columns?: string) => ({
        single: async () => {
          // Implementation needed based on table
          return { data: null, error: null };
        }
      })
    }),
    update: (data: any) => ({
      eq: (column: string, value: any) => ({
        // Implementation needed
      })
    }),
    delete: () => ({
      eq: (column: string, value: any) => ({
        // Implementation needed
      })
    })
  })
};

// Helper functions
export const getCurrentTenantId = () => apiClient.getCurrentTenantId();
export const setTenantContext = (tenantId: string | null) => apiClient.setTenantContext(tenantId);

export default apiClient;
