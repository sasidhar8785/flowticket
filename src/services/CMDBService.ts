import { apiClient } from '@/lib/api-client';

interface CMDBAsset {
  id: string;
  name: string;
  type: string;
  status: string;
  environment?: string;
  properties?: any;
  created_at?: string;
  updated_at?: string;
}

interface CMDBRelationship {
  id: string;
  source_id: string;
  target_id: string;
  relationship_type: string;
  created_at?: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  entity_name?: string;
  user_id: string;
  user_name?: string;
  changes?: Record<string, { old: any; new: any }>;
  timestamp: string;
  ip_address?: string;
  user_agent?: string;
}

interface CMDBDiscoveryStatus {
  isRunning: boolean;
  lastRun?: string;
  nextRun?: string;
  progress?: number;
}

export interface BusinessServiceSummary {
  id: string;
  name: string;
  description?: string | null;
  service_type: string;
  status: string;
  criticality: string;
  sla_target?: string | null;
  current_availability?: string | null;
  cost_center?: string | null;
  asset_count?: number;
  ticket_count?: number;
}

export interface BusinessServiceDetail {
  service: BusinessServiceSummary;
  assets: Array<{ id: string; name: string; category?: string | null; environment?: string | null; status?: string | null; criticality?: string | null; role?: string | null; dependency_level?: number | null }>;
  tickets: Array<{ id: string; title: string; status: string; priority: string; created_at: string; asset_name?: string | null; impact_level?: string | null }>;
}

class CMDBService {
  // Dashboard and Statistics
  async getStatistics(): Promise<any> {
    try {
      const response = await apiClient.request('/api/cmdb/statistics', {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error fetching CMDB statistics:', error);
      throw error;
    }
  }

  // Asset Management (V2 APIs)
  async getAssets(params: {
    type?: string;
    environment?: string;
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  } = {}): Promise<CMDBAsset[]> {
    try {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) {
          searchParams.append(key, String(value));
        }
      });

      const endpoint = `/api/cmdb/v2/assets?${searchParams.toString()}`;
      const response = await apiClient.request(endpoint, {
        method: 'GET'
      });
      
      return response.data?.assets || response.assets || [];
    } catch (error) {
      console.error('Error fetching assets:', error);
      throw error;
    }
  }

  async getAsset(id: string): Promise<CMDBAsset> {
    try {
      const response = await apiClient.request(`/api/cmdb/v2/assets/${id}`, {
        method: 'GET'
      });
      
      return response.data?.asset || response.asset || response;
    } catch (error) {
      console.error('Error fetching asset:', error);
      throw error;
    }
  }

  async createAsset(asset: Partial<CMDBAsset>): Promise<CMDBAsset> {
    try {
      const response = await apiClient.request('/api/cmdb/v2/assets', {
        method: 'POST',
        body: JSON.stringify(asset)
      });
      
      return response.data?.asset || response.asset || response;
    } catch (error) {
      console.error('Error creating asset:', error);
      throw error;
    }
  }

  async updateAsset(id: string, asset: Partial<CMDBAsset>): Promise<CMDBAsset> {
    try {
      const response = await apiClient.request(`/api/cmdb/v2/assets/${id}`, {
        method: 'PUT',
        body: JSON.stringify(asset)
      });
      
      return response.data?.asset || response.asset || response;
    } catch (error) {
      console.error('Error updating asset:', error);
      throw error;
    }
  }

  async deleteAsset(id: string): Promise<void> {
    try {
      await apiClient.request(`/api/cmdb/v2/assets/${id}`, {
        method: 'DELETE'
      });
    } catch (error) {
      console.error('Error deleting asset:', error);
      throw error;
    }
  }

  // Configuration Items Management
  async getConfigurationItems(params: {
    type?: string;
    environment?: string;
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
    sort_by?: string;
    sort_order?: string;
  } = {}): Promise<any> {
    try {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) {
          searchParams.append(key, String(value));
        }
      });

      const endpoint = `/api/configuration-items?${searchParams.toString()}`;
      const response = await apiClient.request(endpoint, {
        method: 'GET'
      });
      
      return response;
    } catch (error) {
      console.error('Error fetching configuration items:', error);
      throw error;
    }
  }

  async getConfigurationItem(id: string): Promise<any> {
    try {
      const response = await apiClient.request(`/api/configuration-items/${id}`, {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error fetching configuration item:', error);
      throw error;
    }
  }

  async createConfigurationItem(item: {
    name: string;
    type: string;
    environment?: string;
    status?: string;
    properties?: any;
  }): Promise<any> {
    try {
      const response = await apiClient.request('/api/configuration-items', {
        method: 'POST',
        body: JSON.stringify(item)
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error creating configuration item:', error);
      throw error;
    }
  }

  async updateConfigurationItem(id: string, item: {
    name?: string;
    type?: string;
    environment?: string;
    status?: string;
    properties?: any;
  }): Promise<any> {
    try {
      const response = await apiClient.request(`/api/configuration-items/${id}`, {
        method: 'PUT',
        body: JSON.stringify(item)
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error updating configuration item:', error);
      throw error;
    }
  }

  async deleteConfigurationItem(id: string): Promise<any> {
    try {
      const response = await apiClient.request(`/api/configuration-items/${id}`, {
        method: 'DELETE'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error deleting configuration item:', error);
      throw error;
    }
  }

  // Relationships Management
  async getRelationships(params: {
    source_id?: string;
    target_id?: string;
    relationship_type?: string;
    page?: number;
    limit?: number;
  } = {}): Promise<any> {
    try {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) {
          searchParams.append(key, String(value));
        }
      });

      const endpoint = `/api/cmdb/relationships?${searchParams.toString()}`;
      const response = await apiClient.request(endpoint, {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error fetching relationships:', error);
      throw error;
    }
  }

  async getConfigurationItemRelationships(id: string): Promise<any> {
    try {
      const response = await apiClient.request(`/api/configuration-items/${id}/relationships`, {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error fetching configuration item relationships:', error);
      throw error;
    }
  }

  async createRelationship(relationship: {
    source_id: string;
    target_id: string;
    relationship_type: string;
  }): Promise<any> {
    try {
      const response = await apiClient.request('/api/cmdb/relationships', {
        method: 'POST',
        body: JSON.stringify(relationship)
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error creating relationship:', error);
      throw error;
    }
  }

  async deleteRelationship(id: string): Promise<any> {
    try {
      const response = await apiClient.request(`/api/cmdb/relationships/${id}`, {
        method: 'DELETE'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error deleting relationship:', error);
      throw error;
    }
  }

  // Discovery Management
  async getDiscoveryStatus(): Promise<CMDBDiscoveryStatus> {
    try {
      const response = await apiClient.request('/api/cmdb/discovery/status', {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error fetching discovery status:', error);
      throw error;
    }
  }

  async stopDiscovery(): Promise<void> {
    try {
      await apiClient.request('/api/cmdb/discovery/stop', {
        method: 'POST'
      });
    } catch (error) {
      console.error('Error stopping discovery:', error);
      throw error;
    }
  }

  // Audit Log Management
  async getAuditLogs(params: {
    action?: string;
    user_id?: string;
    asset_id?: string;
    start_date?: string;
    end_date?: string;
    page?: number;
    limit?: number;
  } = {}): Promise<any> {
    try {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) {
          searchParams.append(key, String(value));
        }
      });

      const endpoint = `/api/cmdb/audit-logs?${searchParams.toString()}`;
      const response = await apiClient.request(endpoint, {
        method: 'GET'
      });
      
      return response;
    } catch (error) {
      console.error('Error fetching audit logs:', error);
      throw error;
    }
  }

  // Search and Export
  async searchAssets(params: {
    query: string;
    type?: string;
    environment?: string;
    limit?: number;
  }): Promise<any> {
    try {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) {
          searchParams.append(key, String(value));
        }
      });

      const endpoint = `/api/cmdb/search?${searchParams.toString()}`;
      const response = await apiClient.request(endpoint, {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error searching assets:', error);
      throw error;
    }
  }

  async exportAssets(params: {
    format?: string;
    type?: string;
    environment?: string;
  } = {}): Promise<any> {
    try {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) {
          searchParams.append(key, String(value));
        }
      });

      const endpoint = `/api/cmdb/export?${searchParams.toString()}`;
      const response = await apiClient.request(endpoint, {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error exporting assets:', error);
      throw error;
    }
  }

  // Settings Management
  async getSettings(): Promise<any> {
    try {
      const response = await apiClient.request('/api/cmdb/settings', {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error fetching CMDB settings:', error);
      throw error;
    }
  }

  async updateSettings(settings: any): Promise<any> {
    try {
      const response = await apiClient.request('/api/cmdb/settings', {
        method: 'PUT',
        body: JSON.stringify(settings)
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error updating CMDB settings:', error);
      throw error;
    }
  }

  // Cloud Provider Management
  async getCloudProviders(): Promise<any> {
    try {
      const response = await apiClient.request('/api/cmdb/cloud-providers', {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error fetching cloud providers:', error);
      throw error;
    }
  }

  async updateCloudProvider(provider: string, config: {
    enabled?: boolean;
    name?: string;
    credentials?: any;
    settings?: any;
  }): Promise<any> {
    try {
      const response = await apiClient.request(`/api/cmdb/cloud-providers/${provider}`, {
        method: 'PUT',
        body: JSON.stringify(config)
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error updating cloud provider:', error);
      throw error;
    }
  }

  async createCloudProvider(provider: any): Promise<any> {
    try {
      const response = await apiClient.request('/api/cmdb/cloud-providers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(provider)
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error creating cloud provider:', error);
      throw error;
    }
  }

  // Discovery Job Management
  async getDiscoveryJobs(): Promise<any> {
    try {
      const response = await apiClient.request('/api/cmdb/discovery/jobs', {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error fetching discovery jobs:', error);
      throw error;
    }
  }

  async startCloudDiscovery(providerId: string): Promise<any> {
    try {
      const response = await apiClient.request(`/api/cmdb/discovery/start/${providerId}`, {
        method: 'POST'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error starting cloud discovery:', error);
      throw error;
    }
  }

  // CI Types
  async getCITypes(): Promise<any> {
    try {
      const response = await apiClient.request('/api/cmdb/types', {
        method: 'GET'
      });
      
      return response.data?.data || response.data || response;
    } catch (error) {
      console.error('Error fetching CI types:', error);
      throw error;
    }
  }

  // Cloud connections: test credentials, remove a provider
  async testCloudConnection(payload: { provider_id?: string; type?: string; credentials?: Record<string, unknown> }): Promise<{ ok: boolean; message: string }> {
    return apiClient.post('/api/cmdb/cloud-providers/test', payload);
  }

  async deleteCloudProvider(id: string): Promise<void> {
    await apiClient.delete(`/api/cmdb/cloud-providers/${encodeURIComponent(id)}`);
  }

  // Business services
  async getBusinessServices(): Promise<BusinessServiceSummary[]> {
    const res: any = await apiClient.get('/api/cmdb/business-services');
    return Array.isArray(res) ? res : res?.data || [];
  }

  async getBusinessService(id: string): Promise<BusinessServiceDetail> {
    return apiClient.get(`/api/cmdb/business-services/${encodeURIComponent(id)}`);
  }

  async saveBusinessService(input: Partial<BusinessServiceSummary>, id?: string): Promise<BusinessServiceSummary> {
    return id
      ? apiClient.put(`/api/cmdb/business-services/${encodeURIComponent(id)}`, input)
      : apiClient.post('/api/cmdb/business-services', input);
  }

  async deleteBusinessService(id: string): Promise<void> {
    await apiClient.delete(`/api/cmdb/business-services/${encodeURIComponent(id)}`);
  }

  async linkBusinessServiceAsset(id: string, body: { asset_id: string; role?: string; dependency_level?: number }): Promise<void> {
    await apiClient.post(`/api/cmdb/business-services/${encodeURIComponent(id)}/assets`, body);
  }

  async unlinkBusinessServiceAsset(id: string, assetId: string): Promise<void> {
    await apiClient.delete(`/api/cmdb/business-services/${encodeURIComponent(id)}/assets/${encodeURIComponent(assetId)}`);
  }
}

export const cmdbService = new CMDBService();
export default cmdbService;
