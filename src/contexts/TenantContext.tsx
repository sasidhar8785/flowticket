import React, { createContext, useContext, useState, useEffect } from 'react';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/hooks/use-toast';
import { useAuth } from './AuthContext';

interface Tenant {
  id: string;
  name: string;
  domain: string;
  logo_url?: string;
  is_active: boolean;
  settings?: any;
  created_at: string;
  updated_at: string;
}

interface TenantContextType {
  currentTenant: Tenant | null;
  availableTenants: Tenant[];
  switchTenant: (tenantId: string) => Promise<void>;
  loading: boolean;
  error: string | null;
  refreshTenants: () => Promise<void>;
}

const TenantContext = createContext<TenantContextType | undefined>(undefined);

export function TenantProvider({ children }: { children: React.ReactNode }) {
  const [currentTenant, setCurrentTenant] = useState<Tenant | null>(null);
  const [availableTenants, setAvailableTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { user } = useAuth();

  // Initialize tenant context when user is authenticated
  useEffect(() => {
    if (user) {
      initializeTenant();
    } else {
      // Clear tenant data when user logs out
      setCurrentTenant(null);
      setAvailableTenants([]);
      setError(null);
      setLoading(false);
    }
  }, [user]);

  const getUserTenantFromJWT = (): string | null => {
    try {
      const token = localStorage.getItem('flowticket_auth_token');
      if (!token) return null;
      
      const payload = JSON.parse(atob(token.split('.')[1]));
      return payload.tenantId || null;
    } catch {
      return null;
    }
  };

  const mapTenant = (tenant: any): Tenant => ({
    id: tenant.id,
    name: tenant.name,
    domain: tenant.domain,
    logo_url: tenant.logo_url,
    is_active: tenant.is_active ?? true,
    settings: tenant.settings,
    created_at: tenant.created_at,
    updated_at: tenant.updated_at
  });

  // Global admins can switch between every tenant (GET /api/tenant/all); everybody else only has
  // their own tenant (GET /api/tenant, which the service resolves from the token).
  const fetchAvailableTenants = async (): Promise<Tenant[]> => {
    if (user?.role === 'global_admin') {
      // request() unwraps {success, data}; the result is the tenant array
      const response = await apiClient.getTenants();
      const apiTenants = Array.isArray(response) ? response : (response?.data ?? []);
      return apiTenants.map(mapTenant);
    }

    const own = await apiClient.request('/api/tenant');
    return own ? [mapTenant(own)] : [];
  };

  const initializeTenant = async () => {
    try {
      setLoading(true);
      setError(null);
      
      // Get stored tenant ID or use tenant from JWT
      const storedTenantId = localStorage.getItem('currentTenantId');
      const userTenantId = getUserTenantFromJWT();
      
      
      // Fetch available tenants
      const tenants = await fetchAvailableTenants();
      setAvailableTenants(tenants);
      
      // PRIORITY: Stored tenant ID takes precedence over JWT tenant
      let targetTenantId = storedTenantId || userTenantId;
      
      // Ensure user has access to the target tenant
      const hasAccess = tenants.some(t => t.id === targetTenantId);
      
      if (!hasAccess && tenants.length > 0) {
        targetTenantId = tenants[0].id;
        // Also update localStorage to avoid future mismatches
        localStorage.setItem('currentTenantId', targetTenantId);
      }
      
      if (targetTenantId && tenants.length > 0) {
        // Find the tenant object and set it directly without calling switchTenant
        // This avoids any potential issues with the switchTenant function during init
        const tenant = tenants.find(t => t.id === targetTenantId);
        if (tenant) {
          setCurrentTenant(tenant);
          apiClient.setTenantContext(targetTenantId);
        }
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to initialize tenant';
      setError(errorMessage);
      console.error('Tenant initialization error:', err);
      
      // Show user-friendly error message
      toast({
        title: "Tenant Setup Error",
        description: errorMessage,
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  const switchTenant = async (tenantId: string, reload: boolean = true) => {
    try {
      setError(null);
      
      
      // First check if we have availableTenants, if not, fetch them
      let tenantsToCheck = availableTenants;
      if (tenantsToCheck.length === 0) {
        tenantsToCheck = await fetchAvailableTenants();
        setAvailableTenants(tenantsToCheck);
      }
      
      const tenant = tenantsToCheck.find(t => t.id === tenantId);
      if (!tenant) {
        console.error('🏢 switchTenant - Tenant not found:', tenantId, 'Available:', tenantsToCheck.map(t => t.id));
        throw new Error(`Tenant not found or access denied: ${tenantId}`);
      }
      
      
      // Update current tenant state
      setCurrentTenant(tenant);
      
      // IMPORTANT: Save to localStorage using synchronous operation
      localStorage.setItem('currentTenantId', tenantId);
      
      // Double-check the save worked
      const verifyId = localStorage.getItem('currentTenantId');
      
      if (verifyId !== tenantId) {
        console.error('🏢 switchTenant - localStorage save FAILED! Expected:', tenantId, 'Got:', verifyId);
      }
      
      // Update API client tenant context properly
      apiClient.setTenantContext(tenantId);
      
      // Show toast notification
      toast({
        title: "Tenant switched",
        description: `Now viewing data for ${tenant.name}`,
      });
      
      // Trigger a page reload to refresh all data with the new tenant context
      if (reload) {
        // Use longer delay to ensure localStorage is flushed
        setTimeout(() => {
          window.location.reload();
        }, 200);
      }
      
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to switch tenant';
      setError(errorMessage);
      toast({
        title: "Error",
        description: errorMessage,
        variant: "destructive"
      });
    }
  };

  const refreshTenants = async () => {
    try {
      const tenants = await fetchAvailableTenants();
      setAvailableTenants(tenants);
    } catch (err) {
      console.error('Error refreshing tenants:', err);
    }
  };

  const value: TenantContextType = {
    currentTenant,
    availableTenants,
    switchTenant,
    loading,
    error,
    refreshTenants
  };

  return (
    <TenantContext.Provider value={value}>
      {children}
    </TenantContext.Provider>
  );
}

export const useTenant = () => {
  const context = useContext(TenantContext);
  if (!context) {
    throw new Error('useTenant must be used within TenantProvider');
  }
  return context;
};
