import { useTenant as useBaseTenant } from '@/contexts/TenantContext';

// Re-export the base useTenant hook
export const useTenant = useBaseTenant;

// Helper hook to get the effective tenant ID for the current user
export function useEffectiveTenant() {
  const { currentTenant } = useTenant();
  
  // For any user (global admin or regular), return the currently selected/assigned tenant
  return {
    tenantId: currentTenant?.id || null,
    tenantName: currentTenant?.name || null,
    tenant: currentTenant
  };
}
