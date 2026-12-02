/**
 * useFeatureGate Hook
 * 
 * React hook for checking feature access in the frontend.
 * Integrates with the backend feature gating system.
 */

import React, { useState, useEffect, useCallback, useMemo, createContext, useContext, ReactNode } from 'react';
import { FEATURES, PLANS, FEATURE_METADATA, isFeatureInPlan, getMinimumPlanForFeature } from '@/lib/feature-flags';
import type { FeatureName, PlanId } from '@/lib/feature-flags';
import { useAuth } from '@/contexts/AuthContext';
import { apiClient } from '@/lib/api-client';

// ============================================================================
// TYPES
// ============================================================================

interface FeatureAccessResult {
  hasAccess: boolean;
  loading: boolean;
  error: string | null;
  minimumPlan: PlanId | null;
  currentPlan: PlanId | null;
  upgradeRequired: boolean;
}

interface TenantFeatures {
  planId: PlanId;
  features: FeatureName[];
  featureOverrides: Partial<Record<FeatureName, boolean>>;
  limits: {
    max_users: number;
    max_tickets_per_month: number;
    max_storage_gb: number;
    max_api_calls_per_month: number;
  };
  usage: {
    users: number;
    tickets_this_month: number;
    storage_gb: number;
    api_calls_this_month: number;
  };
  loaded: boolean;
}

interface FeatureGateContextType {
  tenantFeatures: TenantFeatures | null;
  loading: boolean;
  error: string | null;
  checkFeature: (feature: FeatureName) => boolean;
  checkAnyFeature: (features: FeatureName[]) => boolean;
  checkAllFeatures: (features: FeatureName[]) => boolean;
  isLimitReached: (limitType: 'users' | 'tickets' | 'storage' | 'api_calls') => boolean;
  refreshFeatures: () => Promise<void>;
}

// ============================================================================
// CONTEXT
// ============================================================================

const FeatureGateContext = createContext<FeatureGateContextType | null>(null);

// ============================================================================
// DEFAULT VALUES
// ============================================================================

const DEFAULT_FEATURES: FeatureName[] = [
  FEATURES.TICKET_MANAGEMENT,
  FEATURES.BASIC_REPORTING,
  FEATURES.EMAIL_SUPPORT
];

const DEFAULT_LIMITS = {
  max_users: 3,
  max_tickets_per_month: 100,
  max_storage_gb: 1,
  max_api_calls_per_month: 1000
};

const DEFAULT_USAGE = {
  users: 0,
  tickets_this_month: 0,
  storage_gb: 0,
  api_calls_this_month: 0
};

// ============================================================================
// PROVIDER COMPONENT
// ============================================================================

interface FeatureGateProviderProps {
  children: ReactNode;
}

export function FeatureGateProvider({ children }: FeatureGateProviderProps) {
  const { user } = useAuth();
  const [tenantFeatures, setTenantFeatures] = useState<TenantFeatures | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchFeatures = useCallback(async () => {
    if (!user) {
      setTenantFeatures(null);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError(null);

      // Fetch tenant subscription info from backend (includes plan, features, limits, usage)
      const response = await apiClient.request<{
        success: boolean;
        data?: {
          planId: string;
          features: string[];
          overrides?: Record<string, boolean>;
          limits?: typeof DEFAULT_LIMITS;
          usage?: typeof DEFAULT_USAGE;
        };
      }>('/api/tenant/subscription-info', { method: 'GET' });
      
      if (response?.data) {
        const data = response.data;
        setTenantFeatures({
          planId: (data.planId as PlanId) || 'free',
          features: (data.features as FeatureName[]) || DEFAULT_FEATURES,
          featureOverrides: (data.overrides as Partial<Record<FeatureName, boolean>>) || {},
          limits: data.limits || DEFAULT_LIMITS,
          usage: data.usage || DEFAULT_USAGE,
          loaded: true
        });
      } else {
        // Default to free plan if no subscription
        setTenantFeatures({
          planId: 'free',
          features: DEFAULT_FEATURES,
          featureOverrides: {},
          limits: DEFAULT_LIMITS,
          usage: DEFAULT_USAGE,
          loaded: true
        });
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load feature configuration';
      console.error('Failed to fetch tenant features:', err);
      setError(errorMessage);
      
      // Default to free plan on error
      setTenantFeatures({
        planId: 'free',
        features: DEFAULT_FEATURES,
        featureOverrides: {},
        limits: DEFAULT_LIMITS,
        usage: DEFAULT_USAGE,
        loaded: true
      });
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchFeatures();
  }, [fetchFeatures]);

  const checkFeature = useCallback((feature: FeatureName): boolean => {
    if (!tenantFeatures?.loaded) return false;
    
    // Check for explicit override first
    if (tenantFeatures.featureOverrides[feature] !== undefined) {
      return tenantFeatures.featureOverrides[feature] as boolean;
    }
    
    // Check if feature is in plan
    return tenantFeatures.features.includes(feature);
  }, [tenantFeatures]);

  const checkAnyFeature = useCallback((features: FeatureName[]): boolean => {
    return features.some(f => checkFeature(f));
  }, [checkFeature]);

  const checkAllFeatures = useCallback((features: FeatureName[]): boolean => {
    return features.every(f => checkFeature(f));
  }, [checkFeature]);

  const isLimitReached = useCallback((limitType: 'users' | 'tickets' | 'storage' | 'api_calls'): boolean => {
    if (!tenantFeatures?.loaded) return false;

    const limitMap = {
      users: { limit: tenantFeatures.limits.max_users, usage: tenantFeatures.usage.users },
      tickets: { limit: tenantFeatures.limits.max_tickets_per_month, usage: tenantFeatures.usage.tickets_this_month },
      storage: { limit: tenantFeatures.limits.max_storage_gb, usage: tenantFeatures.usage.storage_gb },
      api_calls: { limit: tenantFeatures.limits.max_api_calls_per_month, usage: tenantFeatures.usage.api_calls_this_month }
    };

    const { limit, usage } = limitMap[limitType];
    
    // -1 means unlimited
    if (limit === -1) return false;
    
    return usage >= limit;
  }, [tenantFeatures]);

  const value = useMemo(() => ({
    tenantFeatures,
    loading,
    error,
    checkFeature,
    checkAnyFeature,
    checkAllFeatures,
    isLimitReached,
    refreshFeatures: fetchFeatures
  }), [tenantFeatures, loading, error, checkFeature, checkAnyFeature, checkAllFeatures, isLimitReached, fetchFeatures]);

  return (
    <FeatureGateContext.Provider value={value}>
      {children}
    </FeatureGateContext.Provider>
  );
}

// ============================================================================
// HOOK
// ============================================================================

/**
 * Hook to access feature gate context
 */
export function useFeatureGateContext(): FeatureGateContextType {
  const context = useContext(FeatureGateContext);
  if (!context) {
    throw new Error('useFeatureGateContext must be used within a FeatureGateProvider');
  }
  return context;
}

/**
 * Hook to check if a specific feature is available
 */
export function useFeatureGate(featureName: FeatureName): FeatureAccessResult {
  const { tenantFeatures, loading, error, checkFeature } = useFeatureGateContext();

  const result = useMemo(() => {
    const hasAccess = checkFeature(featureName);
    const minimumPlan = getMinimumPlanForFeature(featureName);
    
    return {
      hasAccess,
      loading,
      error,
      minimumPlan,
      currentPlan: tenantFeatures?.planId || null,
      upgradeRequired: !hasAccess && !!tenantFeatures?.loaded
    };
  }, [checkFeature, featureName, loading, error, tenantFeatures]);

  return result;
}

/**
 * Hook to check multiple features (OR logic)
 */
export function useAnyFeature(features: FeatureName[]): FeatureAccessResult {
  const { tenantFeatures, loading, error, checkAnyFeature } = useFeatureGateContext();

  const result = useMemo(() => {
    const hasAccess = checkAnyFeature(features);
    
    // Find the minimum plan that includes any of these features
    const plans: PlanId[] = ['free', 'basic', 'professional', 'enterprise'];
    let minimumPlan: PlanId = 'enterprise';
    for (const plan of plans) {
      if (features.some(f => isFeatureInPlan(f, plan))) {
        minimumPlan = plan;
        break;
      }
    }
    
    return {
      hasAccess,
      loading,
      error,
      minimumPlan,
      currentPlan: tenantFeatures?.planId || null,
      upgradeRequired: !hasAccess && !!tenantFeatures?.loaded
    };
  }, [checkAnyFeature, features, loading, error, tenantFeatures]);

  return result;
}

/**
 * Hook to check multiple features (AND logic)
 */
export function useAllFeatures(features: FeatureName[]): FeatureAccessResult {
  const { tenantFeatures, loading, error, checkAllFeatures } = useFeatureGateContext();

  const result = useMemo(() => {
    const hasAccess = checkAllFeatures(features);
    
    // Find the minimum plan that includes ALL features
    const plans: PlanId[] = ['free', 'basic', 'professional', 'enterprise'];
    let minimumPlan: PlanId = 'enterprise';
    for (const plan of plans) {
      if (features.every(f => isFeatureInPlan(f, plan))) {
        minimumPlan = plan;
        break;
      }
    }
    
    return {
      hasAccess,
      loading,
      error,
      minimumPlan,
      currentPlan: tenantFeatures?.planId || null,
      upgradeRequired: !hasAccess && !!tenantFeatures?.loaded
    };
  }, [checkAllFeatures, features, loading, error, tenantFeatures]);

  return result;
}

/**
 * Hook to check usage limits
 */
export function useUsageLimit(limitType: 'users' | 'tickets' | 'storage' | 'api_calls'): {
  limitReached: boolean;
  current: number;
  limit: number;
  percentage: number;
  unlimited: boolean;
} {
  const { tenantFeatures, isLimitReached } = useFeatureGateContext();

  return useMemo(() => {
    if (!tenantFeatures?.loaded) {
      return {
        limitReached: false,
        current: 0,
        limit: 0,
        percentage: 0,
        unlimited: false
      };
    }

    const limitMap = {
      users: { limit: tenantFeatures.limits.max_users, usage: tenantFeatures.usage.users },
      tickets: { limit: tenantFeatures.limits.max_tickets_per_month, usage: tenantFeatures.usage.tickets_this_month },
      storage: { limit: tenantFeatures.limits.max_storage_gb, usage: tenantFeatures.usage.storage_gb },
      api_calls: { limit: tenantFeatures.limits.max_api_calls_per_month, usage: tenantFeatures.usage.api_calls_this_month }
    };

    const { limit, usage } = limitMap[limitType];
    const unlimited = limit === -1;
    
    return {
      limitReached: isLimitReached(limitType),
      current: usage,
      limit: limit,
      percentage: unlimited ? 0 : Math.round((usage / limit) * 100),
      unlimited
    };
  }, [tenantFeatures, limitType, isLimitReached]);
}

// ============================================================================
// EXPORTS
// ============================================================================

export { FEATURES, PLANS, FEATURE_METADATA };
export type { FeatureName, PlanId };
