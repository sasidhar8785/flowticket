
// This file has been replaced with the new API client
// All functionality has been migrated to src/lib/api-client.ts

import { apiClient, getCurrentTenantId, setTenantContext } from '@/lib/api-client';

// Export legacy compatibility functions
export { apiClient as supabase, getCurrentTenantId, setTenantContext };

// For backward compatibility during migration
export const createClient = () => apiClient;
