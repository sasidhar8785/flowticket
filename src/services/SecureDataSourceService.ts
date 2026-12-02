import { apiClient } from '@/lib/api-client';
import { ApiAuthConfig, SecureDataSource, DataSourceTestResult } from '@/types/dataSourceTypes';

class SecureDataSourceService {
  private readonly BASE_URL = '';

  /**
   * Build authenticated headers based on auth configuration
   */
  private buildAuthHeaders(authConfig: ApiAuthConfig): Record<string, string> {
    const headers: Record<string, string> = {};

    switch (authConfig.type) {
      case 'bearer':
        if (authConfig.credentials.token) {
          headers['Authorization'] = `Bearer ${authConfig.credentials.token}`;
        }
        break;

      case 'api_key':
        if (authConfig.credentials.apiKey) {
          const headerName = authConfig.credentials.apiKeyHeader || 'X-API-Key';
          headers[headerName] = authConfig.credentials.apiKey;
        }
        break;

      case 'basic':
        if (authConfig.credentials.username && authConfig.credentials.password) {
          const credentials = btoa(`${authConfig.credentials.username}:${authConfig.credentials.password}`);
          headers['Authorization'] = `Basic ${credentials}`;
        }
        break;

      case 'custom':
        if (authConfig.credentials.customHeaders) {
          Object.assign(headers, authConfig.credentials.customHeaders);
        }
        break;

      case 'oauth2':
        // OAuth2 tokens should be obtained first and then used as bearer
        if (authConfig.credentials.token) {
          headers['Authorization'] = `Bearer ${authConfig.credentials.token}`;
        }
        break;
    }

    return headers;
  }

  /**
   * Get OAuth2 token for client credentials flow
   */
  async getOAuth2Token(authConfig: ApiAuthConfig): Promise<string | null> {
    if (authConfig.type !== 'oauth2' || !authConfig.credentials.tokenUrl) {
      return null;
    }

    try {
      const { clientId, clientSecret, scope, tokenUrl } = authConfig.credentials;
      
      const body = new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId || '',
        client_secret: clientSecret || '',
        ...(scope && { scope })
      });

      const response = await fetch(tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      });

      if (response.ok) {
        const data = await response.json();
        return data.access_token;
      }
    } catch (error) {
      console.error('OAuth2 token request failed:', error);
    }

    return null;
  }

  /**
   * Test a data source connection with secure authentication
   */
  async testDataSource(dataSource: SecureDataSource): Promise<DataSourceTestResult> {
    const startTime = Date.now();

    try {
      // Handle OAuth2 token acquisition
      if (dataSource.authConfig.type === 'oauth2') {
        const token = await this.getOAuth2Token(dataSource.authConfig);
        if (token) {
          dataSource.authConfig.credentials.token = token;
        } else {
          return {
            success: false,
            error: 'Failed to obtain OAuth2 token',
            responseTime: Date.now() - startTime
          };
        }
      }

      // Build request headers
      const authHeaders = this.buildAuthHeaders(dataSource.authConfig);
      const headers = {
        'Content-Type': 'application/json',
        ...authHeaders,
        ...dataSource.headers
      };

      // Build URL with query parameters
      const url = new URL(dataSource.url);
      if (dataSource.queryParams) {
        Object.entries(dataSource.queryParams).forEach(([key, value]) => {
          url.searchParams.append(key, value);
        });
      }

      // Make the request
      const requestOptions: RequestInit = {
        method: dataSource.method,
        headers,
        ...(dataSource.requestBody && { body: JSON.stringify(dataSource.requestBody) })
      };

      const response = await fetch(url.toString(), requestOptions);
      const responseTime = Date.now() - startTime;

      if (!response.ok) {
        return {
          success: false,
          statusCode: response.status,
          error: `HTTP ${response.status}: ${response.statusText}`,
          responseTime
        };
      }

      // Parse response based on expected format
      let responseData;
      switch (dataSource.expectedResponseFormat || 'json') {
        case 'json':
          responseData = await response.json();
          break;
        case 'xml':
          responseData = await response.text();
          // TODO: Add XML parsing logic
          break;
        case 'csv':
          responseData = await response.text();
          // TODO: Add CSV parsing logic
          break;
        default:
          responseData = await response.json();
      }

      // Extract data using JSONPath if specified
      let extractedData = responseData;
      if (dataSource.dataPath && typeof responseData === 'object') {
        extractedData = this.extractDataByPath(responseData, dataSource.dataPath);
      }

      // Transform data for options if field mappings are provided
      let transformedData = extractedData;
      if (Array.isArray(extractedData) && (dataSource.valueField || dataSource.labelField)) {
        transformedData = extractedData.map(item => ({
          value: dataSource.valueField ? item[dataSource.valueField] : item,
          label: dataSource.labelField ? item[dataSource.labelField] : item
        }));
      }

      return {
        success: true,
        statusCode: response.status,
        data: Array.isArray(transformedData) ? transformedData : [transformedData],
        responseTime,
        sampleData: Array.isArray(transformedData) ? transformedData[0] : transformedData,
        totalRecords: Array.isArray(transformedData) ? transformedData.length : 1
      };

    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
        responseTime: Date.now() - startTime
      };
    }
  }

  /**
   * Extract data using simple JSONPath (supports basic dot notation)
   */
  private extractDataByPath(data: any, path: string): any {
    const parts = path.split('.');
    let current = data;

    for (const part of parts) {
      if (current && typeof current === 'object' && part in current) {
        current = current[part];
      } else {
        return null;
      }
    }

    return current;
  }

  /**
   * Fetch data from a configured data source
   */
  async fetchDataSourceOptions(dataSource: SecureDataSource): Promise<string[]> {
    const result = await this.testDataSource(dataSource);
    
    if (result.success && result.data) {
      return result.data.map(item => 
        typeof item === 'object' && item.label ? item.label : String(item)
      );
    }

    throw new Error(result.error || 'Failed to fetch data source options');
  }

  /**
   * Save a data source configuration securely (backend integration needed)
   */
  async saveDataSource(dataSource: Omit<SecureDataSource, 'id' | 'created_at' | 'updated_at'>): Promise<SecureDataSource> {
    const token = localStorage.getItem('flowticket_auth_token');
    const tenantId = localStorage.getItem('currentTenantId');

    const response = await apiClient.fetchRaw('/api/custom-fields/data-sources', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'X-Tenant-ID': tenantId || '',
      },
      body: JSON.stringify(dataSource),
    });

    if (!response.ok) {
      throw new Error(`Failed to save data source: ${response.statusText}`);
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Get all data sources for the current tenant
   */
  async getDataSources(): Promise<SecureDataSource[]> {
    const token = localStorage.getItem('flowticket_auth_token');
    const tenantId = localStorage.getItem('currentTenantId');

    const response = await apiClient.fetchRaw('/api/custom-fields/data-sources', {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'X-Tenant-ID': tenantId || '',
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch data sources: ${response.statusText}`);
    }

    const result = await response.json();
    return result.data || [];
  }

  /**
   * Delete a data source
   */
  async deleteDataSource(dataSourceId: string): Promise<void> {
    const token = localStorage.getItem('flowticket_auth_token');
    const tenantId = localStorage.getItem('currentTenantId');

    const response = await apiClient.fetchRaw(`/api/custom-fields/data-sources/${dataSourceId}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${token}`,
        'X-Tenant-ID': tenantId || '',
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to delete data source: ${response.statusText}`);
    }
  }

  /**
   * Validate data source configuration
   */
  validateDataSourceConfig(dataSource: SecureDataSource): { valid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Basic validation
    if (!dataSource.name?.trim()) {
      errors.push('Data source name is required');
    }

    if (!dataSource.url?.trim()) {
      errors.push('URL is required');
    } else {
      try {
        new URL(dataSource.url);
      } catch {
        errors.push('Invalid URL format');
      }
    }

    // Auth validation
    switch (dataSource.authConfig.type) {
      case 'bearer':
        if (!dataSource.authConfig.credentials.token?.trim()) {
          errors.push('Bearer token is required');
        }
        break;

      case 'api_key':
        if (!dataSource.authConfig.credentials.apiKey?.trim()) {
          errors.push('API key is required');
        }
        break;

      case 'basic':
        if (!dataSource.authConfig.credentials.username?.trim() || 
            !dataSource.authConfig.credentials.password?.trim()) {
          errors.push('Username and password are required for basic auth');
        }
        break;

      case 'oauth2':
        if (!dataSource.authConfig.credentials.clientId?.trim() || 
            !dataSource.authConfig.credentials.clientSecret?.trim() ||
            !dataSource.authConfig.credentials.tokenUrl?.trim()) {
          errors.push('Client ID, Client Secret, and Token URL are required for OAuth2');
        }
        break;
    }

    return {
      valid: errors.length === 0,
      errors
    };
  }
}

export const secureDataSourceService = new SecureDataSourceService();
export default secureDataSourceService;
