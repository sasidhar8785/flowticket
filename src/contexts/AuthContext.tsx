import React, { createContext, useContext, useEffect, useState } from 'react';
import { apiClient } from '@/lib/api-client';
import { setDatePreferences, type DateFormatPreference } from '@/lib/datetime';

interface User {
  id: string;
  email: string;
  name: string;
  first_name: string;
  last_name: string;
  role: string;
  tenant_id: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  // Profile fields (user-service /users/me); empty until the user fills them in
  phone?: string;
  department?: string;
  job_title?: string;
  timezone?: string;
  language?: string;
  date_format?: DateFormatPreference | '';
  avatar_url?: string | null;
  avatar_updated_at?: string | null;
  /** True once the profile (not just the token claims) has been loaded, so the date preferences are known. */
  profile_loaded?: boolean;
}

// Build the UI user from the token claims returned by /api/auth/verify (userId, email, role, tenantId)
// or the login payload (id, email, name, role, tenantId), optionally enriched with /api/users/me.
const buildUser = (claims: any, profile?: any): User => {
  const fullName: string = profile?.name || claims?.name || (claims?.email ? String(claims.email).split('@')[0] : '');
  const [first = '', ...rest] = fullName.split(' ');
  return {
    id: claims?.userId || claims?.id || profile?.id || '',
    email: claims?.email || profile?.email || '',
    name: fullName,
    first_name: profile?.first_name ?? first,
    last_name: profile?.last_name ?? rest.join(' '),
    role: profile?.role || claims?.role || '',
    tenant_id: claims?.tenantId || claims?.tenant_id || profile?.tenantid || '',
    is_active: profile?.is_active ?? true,
    created_at: profile?.created_at || '',
    updated_at: profile?.updated_at || profile?.created_at || '',
    phone: profile?.phone || '',
    department: profile?.department || '',
    job_title: profile?.job_title || '',
    timezone: profile?.timezone || '',
    language: profile?.language || '',
    date_format: profile?.date_format || '',
    avatar_url: profile?.avatar_url || null,
    avatar_updated_at: profile?.avatar_updated_at || null,
    profile_loaded: !!profile,
  };
};

interface AuthContextType {
  user: User | null;
  loading: boolean;
  tenantId: string | null;
  login: (email: string, password: string) => Promise<{ user: User | null; error: string | null }>;
  register: (userData: any) => Promise<{ user: User | null; error: string | null }>;
  logout: () => Promise<void>;
  // Re-fetch the signed-in user's profile (/api/users/me) so name changes show up app-wide.
  // Rejects when the profile cannot be loaded; the current user is left untouched in that case.
  refreshUser: () => Promise<void>;
  setTenantContext: (tenantId: string | null) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [tenantId, setTenantId] = useState<string | null>(null);

  useEffect(() => {
    // Initialize auth state
    initializeAuth();
  }, []);

  // Dates everywhere follow the profile's time zone / language / date format (src/lib/datetime.ts).
  useEffect(() => {
    if (user?.profile_loaded) {
      setDatePreferences({
        timeZone: user.timezone || null,
        language: user.language || null,
        dateFormat: user.date_format || null,
      });
    } else if (!user) {
      setDatePreferences(null);
    }
  }, [user]);

  // Keep tabs in sync: signing out (or a failed refresh) in one tab signs out all of them.
  useEffect(() => {
    const tokenKey = import.meta.env.VITE_JWT_STORAGE_KEY || 'flowticket_auth_token';
    const onStorage = (event: StorageEvent) => {
      if (event.key === tokenKey && !event.newValue) {
        setUser(null);
        setTenantId(null);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const initializeAuth = async () => {
    try {
      setLoading(true);

      if (!apiClient.hasToken()) {
        setUser(null);
        setTenantId(null);
        return;
      }

      // Validate the stored token with the auth service and load the user's identity from it.
      // (request() refreshes an expired access token once before giving up.)
      const claims = await apiClient.getProfile();
      let profile: any = undefined;
      try {
        profile = await apiClient.request('/api/users/me');
      } catch {
        // Display name is optional - the token claims are enough to continue
      }
      const authUser = buildUser(claims, profile);
      setUser(authUser);

      // Only global admins may work in a tenant other than their own; everyone else is pinned to
      // the tenant of their token (the services reject any other x-tenant-id with 403).
      const storedTenantId = localStorage.getItem('currentTenantId');
      const currentTenantId =
        authUser.role === 'global_admin' && storedTenantId ? storedTenantId : authUser.tenant_id;

      if (currentTenantId) {
        apiClient.setTenantContext(currentTenantId);
      }
      setTenantId(currentTenantId || null);
    } catch (error) {
      console.error('Auth initialization failed:', error);
      apiClient.clearSession();
      setUser(null);
      setTenantId(null);
    } finally {
      setLoading(false);
    }
  };

  const login = async (email: string, password: string) => {
    try {
      setLoading(true);
      const data = await apiClient.login(email, password);
      if (data?.mfa_required) {
        // The sign-in form owns the second step; this entry point cannot ask for a code.
        return { user: null, error: 'Two-step verification is turned on for this account. Use the sign-in page to enter your code.' };
      }
      let loginProfile: any = undefined;
      try {
        loginProfile = await apiClient.request('/api/users/me');
      } catch {
        // optional: the sign-in payload is enough to continue
      }
      const authUser = buildUser(data?.user, loginProfile);

      setUser(authUser);

      // On fresh login, use the user's default tenant (not stored selection)
      if (authUser.tenant_id) {
        apiClient.setTenantContext(authUser.tenant_id);
        setTenantId(authUser.tenant_id);
      }

      return { user: authUser, error: null };
    } catch (error: any) {
      console.error('Login failed:', error);
      return { user: null, error: error.message || 'Login failed' };
    } finally {
      setLoading(false);
    }
  };

  const register = async (userData: any) => {
    try {
      setLoading(true);
      const data = await apiClient.register(userData);
      
      // Don't auto-login after registration, require email verification
      return { user: data?.user ?? null, error: null };
    } catch (error: any) {
      console.error('Registration failed:', error);
      return { user: null, error: error.message || 'Registration failed' };
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    try {
      await apiClient.logout();
    } catch (error) {
      console.error('Logout error:', error);
    } finally {
      setUser(null);
      setTenantId(null);
      // Redirect to landing page
      window.location.href = '/';
    }
  };

  const refreshUser = async () => {
    const profile = await apiClient.request('/api/users/me');
    setUser((current) =>
      current
        ? buildUser(
            { userId: current.id, email: current.email, role: current.role, tenantId: current.tenant_id },
            profile
          )
        : current
    );
  };

  const setTenantContext = (newTenantId: string | null) => {
    apiClient.setTenantContext(newTenantId);
    setTenantId(newTenantId);
  };

  const value = {
    user,
    loading,
    tenantId,
    login,
    register,
    logout,
    refreshUser,
    setTenantContext,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

export default AuthContext;
