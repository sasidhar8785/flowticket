import { apiClient } from '@/lib/api-client';
import { parseFile, toCsv } from '@/lib/tabular';
// Dynamic Custom Fields Service - Enterprise Phase 7 Implementation
// Advanced custom fields with external data sources, templates, JSON import/export and API integration

export interface DataSource {
  id: string;
  name: string;
  type: 'api' | 'database' | 'file' | 'webhook';
  description?: string;
  configuration: DataSourceConfig;
  isActive: boolean;
  lastSync?: string;
  syncStatus: 'idle' | 'syncing' | 'success' | 'error';
  syncErrors?: string[];
  /** Backend auth_config that the form cannot represent (custom headers ...); sent back unchanged. */
  rawAuthConfig?: Record<string, unknown>;
  dataCount: number;
  cacheMode?: 'cache' | 'realtime';
  cacheTtlHours?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DataSourceConfig {
  // API Configuration
  url?: string; // Updated from apiUrl to match backend
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  headers?: Record<string, string>;
  requestBody?: any;
  data_path?: string; // Updated from responseDataPath to match backend
  query_params?: Record<string, string>;
  /** Field of each record used as the option value / label (guessed when empty). */
  value_field?: string;
  label_field?: string;
  
  // Enhanced Authentication Options
  auth_type?: 'none' | 'bearer' | 'basic' | 'apikey' | 'oauth2' | 'jwt' | 'digest';
  enhanced_auth_config?: {
    // Bearer Token
    bearer?: {
      token: string;
      header_name?: string;
      token_prefix?: string;
    };
    // Basic Auth
    basic?: {
      username: string;
      password: string;
    };
    // API Key
    apikey?: {
      key: string;
      value: string;
      location: 'header' | 'query';
    };
    // OAuth2
    oauth2?: {
      client_id: string;
      client_secret: string;
      auth_url: string;
      token_url: string;
      scope?: string;
    };
    // JWT
    jwt?: {
      token: string;
      header_prefix?: string;
      location?: 'header' | 'query';
    };
  };

  // SSL Configuration
  ssl_config?: {
    verify_ssl?: boolean;
    ssl_cert_path?: string;
    ssl_key_path?: string;
    ca_cert_path?: string;
    require_ssl?: boolean;
    ssl_mode?: string;
  };

  // Database source: one read-only SELECT against an external PostgreSQL. The connection string is write-only: the server
  // keeps it encrypted and only returns `connection_preview` (without the password).
  db_config?: {
    connection_string?: string;
    connection_preview?: string;
    has_connection?: boolean;
    query?: string;
  };

  // File source: a CSV or JSON file uploaded into the option cache.
  file_config?: {
    format?: 'csv' | 'json';
    filename?: string;
    size?: number;
    rows?: number;
    uploaded_at?: string;
    truncated?: boolean;
  };

  // Webhook source: a signed push endpoint per source (read-only here; the secret is shown once when created or rotated).
  webhook_config?: {
    endpoint?: string;
    secret_preview?: string | null;
    rotated_at?: string | null;
    last_delivery_at?: string | null;
    delivery_count?: number;
  };

  // Cache Configuration
  cache_mode?: boolean;
  cache_ttl_hours?: number;
  
  // Legacy fields (for backward compatibility)
  apiUrl?: string;
  apiMethod?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  responseDataPath?: string;
  authentication?: {
    type: 'none' | 'bearer' | 'basic' | 'apikey' | 'oauth2' | 'jwt' | 'digest';
    // Bearer Token
    token?: string;
    // Basic Auth
    username?: string;
    password?: string;
    // API Key
    apiKey?: string;
    apiKeyHeader?: string; // Header name for API key (e.g., 'X-API-Key', 'Authorization')
    apiKeyLocation?: 'header' | 'query' | 'body'; // Where to place API key
    apiKeyParam?: string; // Query param name if location is 'query'
    // OAuth2
    oauth2?: {
      clientId?: string;
      clientSecret?: string;
      accessToken?: string;
      refreshToken?: string;
      tokenUrl?: string;
      scope?: string;
    };
    // JWT
    jwt?: {
      secret?: string;
      algorithm?: string;
      issuer?: string;
      audience?: string;
    };
  };
  
  // Database Configuration
  database?: {
    type?: 'postgres' | 'mysql' | 'mssql' | 'oracle' | 'sqlite';
    host?: string;
    port?: number;
    database?: string;
    schema?: string;
    table?: string;
    username?: string;
    password?: string;
    connectionString?: string;
    query?: string;
    valueField?: string;
    labelField?: string;
    ssl?: {
      enabled?: boolean;
      rejectUnauthorized?: boolean;
      ca?: string;
      cert?: string;
      key?: string;
    };
  };
  
  // File Configuration (Excel, CSV, JSON)
  file?: {
    type?: 'excel' | 'csv' | 'json' | 'xml';
    url?: string;
    uploadedFile?: string; // File path for uploaded files
    mapping?: {
      valueColumn?: string;
      labelColumn?: string;
      descriptionColumn?: string;
      categoryColumn?: string;
      sheetName?: string; // For Excel files
      skipRows?: number;
      delimiter?: string; // For CSV files
      encoding?: string;
    };
    // File access authentication
    fileAuth?: {
      type?: 'none' | 'basic' | 'bearer' | 'sharepoint' | 'google_drive';
      credentials?: any;
    };
  };
  
  // Webhook Configuration
  webhook?: {
    url?: string;
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    secret?: string; // Webhook secret for validation
    signatureHeader?: string; // Header containing signature
  };
  
  // SSL/TLS Configuration
  ssl?: {
    enabled?: boolean;
    verifyPeer?: boolean;
    verifyHost?: boolean;
    caFile?: string;
    certFile?: string;
    keyFile?: string;
    allowSelfSigned?: boolean;
  };
  
  // Legacy fields (for backward compatibility)
  fileUrl?: string;
  fileMapping?: {
    valueColumn: string;
    labelColumn?: string;
    descriptionColumn?: string;
    categoryColumn?: string;
    sheetName?: string;
    skipRows?: number;
  };
  connectionString?: string;
  query?: string;
  
  // Sync Configuration
  syncInterval?: number; // minutes
  autoSync?: boolean;
  cacheData?: boolean;
  cacheDuration?: number; // minutes
  cacheMode?: 'cache' | 'realtime';
  cacheTtlHours?: number;
  
  // Data Processing
  dataTransform?: {
    valueField: string;
    labelField?: string;
    descriptionField?: string;
    categoryField?: string;
    filters?: Array<{
      field: string;
      operator: 'equals' | 'contains' | 'not_equals';
      value: any;
    }>;
    sorting?: {
      field: string;
      direction: 'asc' | 'desc';
    };
  };
}

export interface DynamicCustomField {
  id: string;
  name: string;
  fieldKey: string;
  fieldType: 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'checkbox' | 'date' | 'datetime' | 'email' | 'url' | 'file' | 'dynamic_select' | 'searchable_select' | 'cascading_select';
  category: string;
  description?: string;
  isRequired: boolean;
  isUnique?: boolean;
  /** Off = hidden from ticket forms and ticket pages; stored values are kept. */
  isActive?: boolean;
  /** Only staff see and fill in the field; customers never receive it. */
  staffOnly?: boolean;
  defaultValue?: unknown;
  displayOrder: number;
  
  // Static options (for non-dynamic fields)
  staticOptions?: string[];
  
  // Dynamic data source
  dataSourceId?: string;
  dataSource?: DataSource;
  
  // Field validation
  validation?: {
    minLength?: number;
    maxLength?: number;
    pattern?: string;
    min?: number;
    max?: number;
    allowedExtensions?: string[]; // for file fields
    maxFileSize?: number; // MB
  };
  
  // Display configuration
  display?: {
    placeholder?: string;
    helpText?: string;
    conditionalDisplay?: {
      dependsOn: string; // field ID
      showWhen: any; // value to match
    };
    width?: 'full' | 'half' | 'quarter';
    searchable?: boolean;
    multiColumn?: boolean;
  };
  
  // Business logic
  businessRules?: {
    autoPopulate?: {
      dependsOn: string[];
      rule: string; // JavaScript expression
    };
    calculation?: {
      dependsOn: string[];
      formula: string;
    };
  };
  
  tenantId: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface FieldTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  fields: Omit<DynamicCustomField, 'id' | 'tenantId' | 'createdAt' | 'updatedAt' | 'createdBy'>[];
  isGlobal: boolean;
  industry?: string;
  /** How many of the template's fields already exist for this tenant (applying skips those). */
  alreadyApplied: number;
}

export interface TemplateApplyResult {
  created: DynamicCustomField[];
  skipped: Array<{ name: string; reason: string }>;
}

export interface FieldImportResult {
  success: boolean;
  dryRun: boolean;
  fieldsCreated: number;
  fieldsUpdated: number;
  skipped: Array<{ name: string; reason: string }>;
  errors: string[];
}

export interface DataSourceTest {
  success: boolean;
  recordCount: number;
  sampleData: Array<{
    value: any;
    label: string;
    description?: string;
    category?: string;
  }>;
  errors?: string[];
  performance: {
    responseTime: number;
    dataSize: number;
  };
}

export interface FieldUsageAnalytics {
  fieldId: string;
  fieldName: string;
  usageCount: number;
  completionRate: number; // % of tickets with this field filled
  uniqueValues: number;
  mostCommonValues: Array<{
    value: any;
    count: number;
    percentage: number;
  }>;
}


// ---------------------------------------------------------------------------------------------------------------------
// The backend stores a data source flat (url, method, auth_config { type, credentials }, query_params, ...); the form
// edits the nested DataSource/DataSourceConfig shape. Only REST API data sources have a runtime (test, sync, options).
// ---------------------------------------------------------------------------------------------------------------------

type Json = Record<string, any>;

export function authToBackend(config: DataSourceConfig): { auth_config: Json; extraQuery: Record<string, string> } {
  const e = config.enhanced_auth_config || {};
  const none = { auth_config: { type: 'none', credentials: {} }, extraQuery: {} };
  switch (config.auth_type || 'none') {
    case 'none':
      return none;
    case 'bearer': {
      const b = e.bearer;
      if (!b?.token) return none;
      const header = b.header_name || 'Authorization';
      const prefix = b.token_prefix ?? 'Bearer';
      if (header === 'Authorization' && prefix === 'Bearer') return { auth_config: { type: 'bearer', credentials: { token: b.token } }, extraQuery: {} };
      return { auth_config: { type: 'custom', credentials: { customHeaders: { [header]: `${prefix} ${b.token}`.trim() } } }, extraQuery: {} };
    }
    case 'basic':
      return e.basic?.username ? { auth_config: { type: 'basic', credentials: { username: e.basic.username, password: e.basic.password || '' } }, extraQuery: {} } : none;
    case 'apikey': {
      const k = e.apikey;
      if (!k?.key || !k.value) return none;
      return k.location === 'query'
        ? { auth_config: { type: 'none', credentials: {} }, extraQuery: { [k.key]: k.value } }
        : { auth_config: { type: 'api_key', credentials: { apiKey: k.value, apiKeyHeader: k.key } }, extraQuery: {} };
    }
    case 'jwt':
      return e.jwt?.token ? { auth_config: { type: 'bearer', credentials: { token: e.jwt.token } }, extraQuery: {} } : none;
    case 'oauth2': {
      const o = e.oauth2;
      return o?.client_id
        ? { auth_config: { type: 'oauth2', credentials: { clientId: o.client_id, clientSecret: o.client_secret, tokenUrl: o.token_url, scope: o.scope } }, extraQuery: {} }
        : none;
    }
    default:
      throw new Error('This authentication type is not supported for data sources');
  }
}

/** Flat body accepted by the backend (create, update and the unsaved-config test). */
export function dataSourceConfigToBackend(config: DataSourceConfig): Json {
  const { auth_config, extraQuery } = authToBackend(config);
  const query = { ...(config.query_params || {}), ...extraQuery };
  const cacheMs = config.cache_mode && config.cache_ttl_hours ? config.cache_ttl_hours * 3_600_000 : undefined;
  return {
    url: config.url,
    method: config.method || 'GET',
    auth_config,
    headers: config.headers && Object.keys(config.headers).length ? config.headers : undefined,
    query_params: Object.keys(query).length ? query : undefined,
    request_body: config.requestBody || undefined,
    data_path: config.data_path || undefined,
    value_field: config.value_field || undefined,
    label_field: config.label_field || undefined,
    cache_duration_ms: cacheMs
  };
}

/** Capabilities of the server for the non-API source types (drivers that are installed, file formats, key configured). */
export interface DataSourceCapabilities {
  databaseDrivers: string[];
  fileFormats: Array<'csv' | 'json'>;
  encryptionConfigured: boolean;
  maxRecords: number;
  maxFileBytes: number;
  dbTimeoutMs: number;
  hookPathPrefix: string;
}

export function dataSourceToBackend(ds: Partial<DataSource>): Json {
  const config = ds.configuration || {};
  if (ds.type === 'database' || ds.type === 'file' || ds.type === 'webhook') {
    const hours = config.cache_mode && config.cache_ttl_hours ? config.cache_ttl_hours : undefined;
    return {
      name: ds.name,
      description: ds.description,
      source_type: ds.type,
      value_field: config.value_field || undefined,
      label_field: config.label_field || undefined,
      data_path: config.data_path || undefined,
      ...(ds.type === 'database' && {
        db_config: { connection_string: config.db_config?.connection_string || undefined, query: config.db_config?.query },
        cache_duration_ms: hours ? hours * 3_600_000 : 300_000
      }),
      ...(ds.type === 'file' && { file_config: { format: config.file_config?.format } })
    };
  }
  const body = dataSourceConfigToBackend(config);
  // An auth type the form cannot show (custom headers) comes back as "none": keep what is stored.
  if (ds.rawAuthConfig && (config.auth_type || 'none') === 'none') body.auth_config = ds.rawAuthConfig;
  return { name: ds.name, description: ds.description, source_type: 'api', ...body };
}

export function dataSourceFromBackend(row: Json): DataSource {
  const auth = (row.auth_config || {}) as Json;
  const c = (auth.credentials || {}) as Json;
  const configuration: DataSourceConfig = {
    url: row.url,
    method: row.method || 'GET',
    headers: row.headers || undefined,
    requestBody: row.request_body || undefined,
    data_path: row.data_path || undefined,
    query_params: row.query_params || undefined,
    value_field: row.value_field || undefined,
    label_field: row.label_field || undefined,
    auth_type: 'none'
  };
  let mapped = true;
  switch (auth.type) {
    case 'bearer':
      configuration.auth_type = 'bearer';
      configuration.enhanced_auth_config = { bearer: { token: c.token } };
      break;
    case 'api_key':
      configuration.auth_type = 'apikey';
      configuration.enhanced_auth_config = { apikey: { key: c.apiKeyHeader || 'X-API-Key', value: c.apiKey, location: 'header' } };
      break;
    case 'basic':
      configuration.auth_type = 'basic';
      configuration.enhanced_auth_config = { basic: { username: c.username, password: c.password } };
      break;
    case 'oauth2':
      configuration.auth_type = 'oauth2';
      configuration.enhanced_auth_config = { oauth2: { client_id: c.clientId, client_secret: c.clientSecret, auth_url: '', token_url: c.tokenUrl, scope: c.scope } };
      break;
    case 'none':
    case undefined:
      break;
    default:
      mapped = false;
  }
  const hours = row.cache_duration_ms >= 3_600_000 ? Math.round(row.cache_duration_ms / 3_600_000) : undefined;
  const status = ['idle', 'syncing', 'success', 'error'].includes(row.sync_status) ? row.sync_status : 'idle';
  const type: DataSource['type'] = ['database', 'file', 'webhook'].includes(row.source_type) ? row.source_type : 'api';
  if (type !== 'api') {
    configuration.url = undefined;
    configuration.method = undefined;
    configuration.db_config = type === 'database' ? row.db_config : undefined;
    configuration.file_config = type === 'file' ? row.file_config : undefined;
    configuration.webhook_config = type === 'webhook' ? row.webhook_config : undefined;
  }
  return {
    id: row.id,
    name: row.name,
    type,
    description: row.description || undefined,
    configuration: { ...configuration, ...(hours ? { cache_mode: true, cache_ttl_hours: hours } : {}) },
    rawAuthConfig: !mapped ? auth : undefined,
    isActive: true,
    lastSync: row.last_sync_at || undefined,
    syncStatus: status,
    dataCount: row.cached_record_count || 0,
    cacheMode: hours ? 'cache' : 'realtime',
    cacheTtlHours: hours,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function backendError(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => ({}));
  return new Error(body?.error || body?.message || fallback);
}

export class DynamicCustomFieldsService {
  // Path prefix only: the shared API client adds the base URL from VITE_API_BASE_URL
  private baseUrl = '/api';

  // Data Source Management
  private authHeaders(tenantId: string, json = true): Record<string, string> {
    return {
      'Authorization': `Bearer ${localStorage.getItem('token')}`,
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      'X-Tenant-ID': tenantId
    };
  }

  async getDataSources(tenantId: string): Promise<DataSource[]> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources`, { headers: this.authHeaders(tenantId) });
    if (!response.ok) throw await backendError(response, `Failed to fetch data sources (${response.status})`);
    const data = await response.json();
    const rows: Json[] = Array.isArray(data) ? data : data.data || [];
    return rows.map(dataSourceFromBackend);
  }

  async createDataSource(tenantId: string, dataSource: Omit<DataSource, 'id' | 'createdAt' | 'updatedAt' | 'syncStatus' | 'dataCount'>): Promise<DataSource & { webhookSecret?: string }> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources`, {
      method: 'POST',
      headers: this.authHeaders(tenantId),
      body: JSON.stringify(dataSourceToBackend(dataSource))
    });
    if (!response.ok) throw await backendError(response, 'Failed to create data source');
    const created = (await response.json()).data;
    // a webhook source's signing secret is returned only here (and when rotated)
    return { ...dataSourceFromBackend(created), ...(created.webhook_secret ? { webhookSecret: created.webhook_secret as string } : {}) };
  }

  async updateDataSource(tenantId: string, dataSourceId: string, updates: Partial<DataSource>): Promise<DataSource> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources/${dataSourceId}`, {
      method: 'PUT',
      headers: this.authHeaders(tenantId),
      body: JSON.stringify(dataSourceToBackend(updates))
    });
    if (!response.ok) throw await backendError(response, 'Failed to update data source');
    return dataSourceFromBackend((await response.json()).data);
  }

  async deleteDataSource(tenantId: string, dataSourceId: string): Promise<void> {
    try {
      const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources/${dataSourceId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to delete data source');
      }
    } catch (error) {
      console.error('Error deleting data source:', error);
      throw error;
    }
  }

  /** What the server can do for database / file / webhook sources (installed drivers, file formats, encryption key). */
  async getDataSourceCapabilities(tenantId: string): Promise<DataSourceCapabilities> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources/capabilities`, { headers: this.authHeaders(tenantId) });
    if (!response.ok) throw await backendError(response, 'Failed to load data source capabilities');
    return (await response.json()).data;
  }

  /** Upload a CSV / JSON file into a file source (replaces its options). */
  async uploadDataSourceFile(tenantId: string, dataSourceId: string, picked: File): Promise<{ success: boolean; recordCount: number; errors?: string[] }> {
    let file = picked;
    if (/\.(xlsx|xlsm)$/i.test(picked.name)) {
      // The server reads CSV and JSON only; an Excel workbook is converted here, in the browser (first sheet with data).
      const parsed = await parseFile(picked);
      const sheet = parsed.sheets[0];
      file = new File([toCsv(sheet.columns, sheet.rows)], picked.name.replace(/\.[^.]+$/, '') + '.csv', { type: 'text/csv' });
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources/${dataSourceId}/file`, {
      method: 'POST',
      headers: this.authHeaders(tenantId),
      body: JSON.stringify({ filename: file.name, content_base64: btoa(binary) })
    });
    if (!response.ok) throw await backendError(response, 'Failed to upload the file');
    return (await response.json()).data;
  }

  /** New signing secret for a webhook source; returned once. */
  async rotateWebhookSecret(tenantId: string, dataSourceId: string): Promise<string> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources/${dataSourceId}/webhook/rotate`, { method: 'POST', headers: this.authHeaders(tenantId) });
    if (!response.ok) throw await backendError(response, 'Failed to rotate the secret');
    return (await response.json()).data.secret;
  }

  /** Test a database source (unsaved form, or a saved source whose connection string is not re-entered) or read the options of a saved file / webhook source. */
  async testTypedDataSource(tenantId: string, source: Partial<DataSource>): Promise<DataSourceTest> {
    const fail = (message: string): DataSourceTest => ({ success: false, recordCount: 0, sampleData: [], errors: [message], performance: { responseTime: 0, dataSize: 0 } });
    try {
      if (source.type === 'database') {
        const body = { ...dataSourceToBackend(source), id: source.id };
        const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources/test`, { method: 'POST', headers: this.authHeaders(tenantId), body: JSON.stringify(body) });
        if (!response.ok) return fail((await backendError(response, 'Failed to test the data source')).message);
        return (await response.json()).data;
      }
      if (!source.id) return fail(source.type === 'file' ? 'Save the data source and upload a file first' : 'Save the data source first, then push data to it');
      const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources/${source.id}/test`, { method: 'POST', headers: this.authHeaders(tenantId) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.success === false) return fail(body.error || 'Failed to read the data source');
      return { success: true, recordCount: body.totalRecords ?? 0, sampleData: body.data ?? [], performance: { responseTime: body.responseTime ?? 0, dataSize: 0 } };
    } catch (error) {
      return fail(error instanceof Error ? error.message : 'Failed to test the data source');
    }
  }

  /** Test an unsaved configuration (the server fetches it; private and internal addresses are refused). */
  async testDataSource(tenantId: string, configuration: DataSourceConfig): Promise<DataSourceTest> {
    const fail = (message: string): DataSourceTest => ({ success: false, recordCount: 0, sampleData: [], errors: [message], performance: { responseTime: 0, dataSize: 0 } });
    try {
      const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources/test`, {
        method: 'POST',
        headers: this.authHeaders(tenantId),
        body: JSON.stringify(dataSourceConfigToBackend(configuration))
      });
      if (!response.ok) return fail((await backendError(response, 'Failed to test data source')).message);
      return (await response.json()).data;
    } catch (error) {
      return fail(error instanceof Error ? error.message : 'Failed to test data source');
    }
  }

  /** Fetch the data source now and refresh the cached options that fields built on it read. */
  async syncDataSource(tenantId: string, dataSourceId: string): Promise<{success: boolean, recordCount: number, errors?: string[]}> {
    try {
      const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/data-sources/${dataSourceId}/sync`, {
        method: 'POST',
        headers: this.authHeaders(tenantId)
      });
      if (!response.ok) throw await backendError(response, 'Failed to sync data source');
      return (await response.json()).data;
    } catch (error) {
      return { success: false, recordCount: 0, errors: [error instanceof Error ? error.message : 'Failed to sync data source'] };
    }
  }

  // Dynamic Custom Fields Management
  async getDynamicCustomFields(tenantId: string, category?: string): Promise<DynamicCustomField[]> {
    try {
      const queryParams = new URLSearchParams();
      if (category) queryParams.append('category', category);


      const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/dynamic?${queryParams}`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });


      if (!response.ok) {
        const errorText = await response.text();
        console.error('Dynamic fields API Error Response:', errorText);
        throw new Error(`Failed to fetch dynamic custom fields: ${response.status} ${errorText}`);
      }

      const data = await response.json();
      // API returns array directly, not wrapped in data property
      return Array.isArray(data) ? data : (data.data || []);
    } catch (error) {
      console.error('Error fetching dynamic custom fields:', error);
      throw new Error('Custom fields could not be loaded. Please try again.');
    }
  }

  async createDynamicCustomField(tenantId: string, field: Omit<DynamicCustomField, 'id' | 'tenantId' | 'createdAt' | 'updatedAt' | 'createdBy'>): Promise<DynamicCustomField> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/dynamic`, {
      method: 'POST',
      headers: this.authHeaders(tenantId),
      body: JSON.stringify(field)
    });
    if (!response.ok) throw await backendError(response, 'The field could not be created');
    return (await response.json()).data;
  }

  async updateDynamicCustomField(tenantId: string, fieldId: string, updates: Partial<DynamicCustomField>): Promise<DynamicCustomField> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/dynamic/${fieldId}`, {
      method: 'PUT',
      headers: this.authHeaders(tenantId),
      body: JSON.stringify(updates)
    });
    if (!response.ok) throw await backendError(response, 'The field could not be saved');
    return (await response.json()).data;
  }

  /** Save a new order: `ids` lists every field id in the order they should appear. */
  async reorderDynamicCustomFields(tenantId: string, ids: string[]): Promise<void> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/dynamic/reorder`, {
      method: 'PUT',
      headers: this.authHeaders(tenantId),
      body: JSON.stringify({ ids })
    });
    if (!response.ok) throw await backendError(response, 'The new order could not be saved');
  }

  /** Deletes the field and every value tickets hold for it. Resolves with how many values were removed. */
  async deleteDynamicCustomField(tenantId: string, fieldId: string): Promise<{ valuesRemoved: number }> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/dynamic/${fieldId}`, {
      method: 'DELETE',
      headers: this.authHeaders(tenantId, false)
    });
    if (!response.ok) throw await backendError(response, 'The field could not be deleted');
    const body = await response.json().catch(() => ({}));
    return { valuesRemoved: Number(body?.data?.valuesRemoved ?? 0) };
  }

  // Field Data Management
  async getFieldData(tenantId: string, fieldId: string, searchTerm?: string, limit = 100): Promise<Array<{
    value: any;
    label: string;
    description?: string;
    category?: string;
  }>> {
    try {
      const queryParams = new URLSearchParams();
      if (searchTerm) queryParams.append('search', searchTerm);
      queryParams.append('limit', limit.toString());

      const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/dynamic/${fieldId}/data?${queryParams}`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch field data');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching field data:', error);
      throw error;
    }
  }

  async validateFieldValue(tenantId: string, fieldId: string, value: any): Promise<{isValid: boolean, error?: string}> {
    try {
      const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/dynamic/${fieldId}/validate`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        },
        body: JSON.stringify({ value })
      });

      if (!response.ok) {
        throw new Error('Failed to validate field value');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error validating field value:', error);
      return { isValid: false, error: error.message };
    }
  }

  // Field Templates
  async getFieldTemplates(tenantId: string, category?: string): Promise<FieldTemplate[]> {
    const queryParams = new URLSearchParams();
    if (category) queryParams.append('category', category);

    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/templates?${queryParams}`, {
      headers: {
        'Authorization': `Bearer ${localStorage.getItem('token')}`,
        'Content-Type': 'application/json',
        'X-Tenant-ID': tenantId
      }
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Failed to fetch field templates: ${response.status} ${errorText}`);
    }

    const data = await response.json();
    return Array.isArray(data) ? data : (data.data || []);
  }

  async applyFieldTemplate(tenantId: string, templateId: string, categoryOverride?: string): Promise<TemplateApplyResult> {
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/templates/${encodeURIComponent(templateId)}/apply`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${localStorage.getItem('token')}`,
        'Content-Type': 'application/json',
        'X-Tenant-ID': tenantId
      },
      body: JSON.stringify({ categoryOverride })
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error || 'Failed to apply field template');
    return { created: body.data || [], skipped: body.skipped || [] };
  }

  // Analytics and Usage
  async getFieldUsageAnalytics(tenantId: string, fieldId?: string): Promise<FieldUsageAnalytics[]> {
    try {
      const queryParams = new URLSearchParams();
      if (fieldId) queryParams.append('fieldId', fieldId);

      const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/analytics?${queryParams}`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch field analytics');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching field analytics:', error);
      throw error;
    }
  }

  // JSON Import/Export (portable field definitions, no tenant ids or data source links)
  async importFieldsJson(
    tenantId: string,
    document: { fields: unknown[] } | unknown[],
    options: { mode?: 'skip' | 'update'; dryRun?: boolean } = {}
  ): Promise<FieldImportResult> {
    const fields = Array.isArray(document) ? document : document.fields;
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/import/json`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${localStorage.getItem('token')}`,
        'Content-Type': 'application/json',
        'X-Tenant-ID': tenantId
      },
      body: JSON.stringify({ fields, mode: options.mode, dryRun: options.dryRun })
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error || 'Failed to import fields');
    return body.data;
  }

  async exportFieldsJson(tenantId: string, category?: string): Promise<Blob> {
    const queryParams = new URLSearchParams();
    if (category) queryParams.append('category', category);
    const query = queryParams.toString();
    const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/export/json${query ? `?${query}` : ''}`, {
      headers: {
        'Authorization': `Bearer ${localStorage.getItem('token')}`,
        'X-Tenant-ID': tenantId
      }
    });
    if (!response.ok) throw new Error('Failed to export fields');
    return new Blob([await response.text()], { type: 'application/json' });
  }

  // Field Name Uniqueness Validation
  async validateFieldName(tenantId: string, name: string, category: string, excludeId?: string): Promise<{isUnique: boolean, suggestion?: string}> {
    try {
      const queryParams = new URLSearchParams();
      queryParams.append('name', name);
      queryParams.append('category', category);
      if (excludeId) queryParams.append('excludeId', excludeId);

      const response = await apiClient.fetchRaw(`${this.baseUrl}/custom-fields/validate-name?${queryParams}`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to validate field name');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error validating field name:', error);
      throw error;
    }
  }
}

export const dynamicCustomFieldsService = new DynamicCustomFieldsService();
