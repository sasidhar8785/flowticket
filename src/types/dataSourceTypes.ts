import { CustomField } from './customFields';

export interface ApiAuthConfig {
  type: 'bearer' | 'api_key' | 'basic' | 'oauth2' | 'custom';
  credentials: {
    // Bearer Token
    token?: string;
    
    // API Key
    apiKey?: string;
    apiKeyHeader?: string; // Default: 'X-API-Key'
    
    // Basic Auth
    username?: string;
    password?: string;
    
    // OAuth2
    clientId?: string;
    clientSecret?: string;
    tokenUrl?: string;
    scope?: string;
    
    // Custom Headers
    customHeaders?: Record<string, string>;
  };
}

export interface SecureDataSource {
  id?: string;
  name: string;
  description?: string;
  sourceType: 'api' | 'database'; // Added source type field
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  authConfig: ApiAuthConfig;
  
  // Request Configuration
  headers?: Record<string, string>;
  queryParams?: Record<string, string>;
  requestBody?: any;
  
  // Response Configuration
  dataPath?: string; // JSONPath to extract data from response
  optionsField?: string; // Field name that contains the options array
  valueField?: string; // Field name for option values
  labelField?: string; // Field name for option labels
  
  // Caching
  cacheDurationMs?: number;
  
  // Validation
  validateResponse?: boolean;
  expectedResponseFormat?: 'json' | 'xml' | 'csv';
  
  // Security
  tenant_id: string;
  created_at?: string;
  updated_at?: string;
}

export interface DataSourceTestResult {
  success: boolean;
  statusCode?: number;
  data?: any[];
  error?: string;
  responseTime?: number;
  sampleData?: any;
  totalRecords?: number;
}

export interface CustomFieldWithDataSource extends CustomField {
  dataSource?: SecureDataSource;
  dynamicOptions?: boolean;
}
