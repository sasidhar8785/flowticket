# Secure API Integration for Custom Fields Data Sources

## Overview

FlowTicket Enterprise now supports secure integration with third-party APIs for dynamic custom field options. This feature allows administrators to configure secure connections to external systems without exposing credentials or compromising security.

## Supported Authentication Methods

### 1. Bearer Token Authentication
```json
{
  "type": "bearer",
  "credentials": {
    "token": "your-bearer-token-here"
  }
}
```
**Use Case**: JWT tokens, personal access tokens, API tokens
**Security**: Token is encrypted at rest and transmitted securely

### 2. API Key Authentication
```json
{
  "type": "api_key",
  "credentials": {
    "apiKey": "your-api-key-here",
    "apiKeyHeader": "X-API-Key"  // Optional, defaults to X-API-Key
  }
}
```
**Use Case**: Traditional API key authentication
**Security**: Keys are encrypted and can be configured for any header name

### 3. Basic Authentication
```json
{
  "type": "basic",
  "credentials": {
    "username": "your-username",
    "password": "your-password"
  }
}
```
**Use Case**: Legacy systems requiring username/password
**Security**: Credentials are base64 encoded and encrypted at rest

### 4. OAuth2 Client Credentials
```json
{
  "type": "oauth2",
  "credentials": {
    "clientId": "your-client-id",
    "clientSecret": "your-client-secret",
    "tokenUrl": "https://api.example.com/oauth/token",
    "scope": "read:users"  // Optional
  }
}
```
**Use Case**: Modern OAuth2-enabled APIs
**Security**: Follows OAuth2 client credentials flow, tokens are cached securely

### 5. Custom Headers
```json
{
  "type": "custom",
  "credentials": {
    "customHeaders": {
      "X-Custom-Auth": "token",
      "X-Client-ID": "12345",
      "X-Signature": "sha256-hash"
    }
  }
}
```
**Use Case**: APIs with custom authentication schemes
**Security**: Flexible header configuration for any authentication method

## API Endpoints

### Data Sources Management

#### GET /api/custom-fields/data-sources
Get all configured data sources for the current tenant.

#### POST /api/custom-fields/data-sources
Create a new secure data source configuration.

**Request Body:**
```json
{
  "name": "User Directory API",
  "description": "Company LDAP user directory",
  "url": "https://api.company.com/users",
  "method": "GET",
  "auth_config": {
    "type": "bearer",
    "credentials": {
      "token": "secure-token"
    }
  },
  "data_path": "data.users",
  "value_field": "id",
  "label_field": "displayName",
  "expected_response_format": "json"
}
```

#### PUT /api/custom-fields/data-sources/:id
Update an existing data source configuration.

#### DELETE /api/custom-fields/data-sources/:id
Delete a data source configuration.

#### POST /api/custom-fields/data-sources/:id/test
Test a data source connection and retrieve sample data.

**Response:**
```json
{
  "success": true,
  "statusCode": 200,
  "data": [...],
  "responseTime": 150,
  "sampleData": {...},
  "totalRecords": 100
}
```

## Configuration Options

### Response Processing
- **Data Path**: JSONPath to extract data from nested responses (e.g., `data.users`)
- **Value Field**: Field name to use as option values (e.g., `id`)
- **Label Field**: Field name to use as option labels (e.g., `name`)
- **Response Format**: Supported formats: JSON, XML, CSV

### Request Configuration
- **HTTP Method**: GET, POST, PUT, DELETE
- **Query Parameters**: URL query parameters
- **Request Headers**: Additional headers
- **Request Body**: For POST/PUT requests

### Caching & Performance
- **Cache Duration**: Cache API responses (default: 5 minutes)
- **Response Validation**: Validate response format
- **Connection Timeout**: Configurable timeout values

## Security Features

### 🔐 Credential Encryption
- All authentication credentials are encrypted at rest
- Credentials are never logged or exposed in responses
- Database stores encrypted credential blobs

### 🛡️ Tenant Isolation
- Data sources are strictly isolated by tenant
- Cross-tenant access is prevented at the database level
- All operations are scoped to the authenticated tenant

### 🔒 Secure Communication
- All external API calls use HTTPS
- Certificate validation is enforced
- Request/response data is sanitized

### 🎭 Token Management
- OAuth2 tokens are automatically refreshed
- Bearer tokens support expiration handling
- Failed authentication triggers secure cleanup

## Example Use Cases

### 1. Employee Directory Integration
```json
{
  "name": "Active Directory Users",
  "url": "https://graph.microsoft.com/v1.0/users",
  "auth_config": {
    "type": "oauth2",
    "credentials": {
      "clientId": "app-id",
      "clientSecret": "app-secret",
      "tokenUrl": "https://login.microsoftonline.com/tenant/oauth2/v2.0/token",
      "scope": "https://graph.microsoft.com/.default"
    }
  },
  "data_path": "value",
  "value_field": "id",
  "label_field": "displayName"
}
```

### 2. Asset Management System
```json
{
  "name": "IT Assets API",
  "url": "https://assets.company.com/api/v1/assets",
  "auth_config": {
    "type": "api_key",
    "credentials": {
      "apiKey": "secure-api-key",
      "apiKeyHeader": "X-Assets-API-Key"
    }
  },
  "data_path": "assets",
  "value_field": "asset_id",
  "label_field": "asset_name"
}
```

### 3. Customer Database
```json
{
  "name": "CRM Customers",
  "url": "https://crm.company.com/api/customers",
  "auth_config": {
    "type": "bearer",
    "credentials": {
      "token": "crm-integration-token"
    }
  },
  "data_path": "customers",
  "value_field": "customer_id",
  "label_field": "company_name"
}
```

## Frontend Integration

### React Component Usage
```tsx
import SecureDataSourceManager from '@/components/customFields/SecureDataSourceManager';

// In your custom field configuration
<SecureDataSourceManager 
  onDataSourceSelect={(dataSource) => {
    // Handle data source selection
    setSelectedDataSource(dataSource);
  }}
/>
```

### Service Usage
```typescript
import { secureDataSourceService } from '@/services/SecureDataSourceService';

// Test a data source
const result = await secureDataSourceService.testDataSource(dataSource);

// Fetch options for a custom field
const options = await secureDataSourceService.fetchDataSourceOptions(dataSource);
```

## Best Practices

### 🔑 Authentication
1. Use OAuth2 when available for maximum security
2. Rotate API keys regularly
3. Use least-privilege access tokens
4. Never hardcode credentials in configuration

### 🚀 Performance
1. Configure appropriate cache durations
2. Use pagination for large datasets
3. Implement request timeouts
4. Monitor API rate limits

### 🔍 Monitoring
1. Test data sources regularly
2. Monitor response times
3. Set up alerts for authentication failures
4. Log API usage for auditing

### 🛡️ Security
1. Validate SSL certificates
2. Use encrypted storage for credentials
3. Implement proper error handling
4. Regular security audits

## Database Schema

```sql
CREATE TABLE custom_field_data_sources (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  url TEXT NOT NULL,
  method VARCHAR(10) NOT NULL DEFAULT 'GET',
  auth_config JSONB NOT NULL,  -- Encrypted credentials
  headers JSONB,
  query_params JSONB,
  request_body JSONB,
  data_path VARCHAR(255),
  options_field VARCHAR(100),
  value_field VARCHAR(100),
  label_field VARCHAR(100),
  cache_duration_ms INTEGER DEFAULT 300000,
  validate_response BOOLEAN DEFAULT true,
  expected_response_format VARCHAR(10) DEFAULT 'json',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);
```

## Error Handling

### Common Error Scenarios
1. **Authentication Failure**: Invalid credentials or expired tokens
2. **Network Timeout**: API endpoint unreachable
3. **Rate Limiting**: API quota exceeded
4. **Invalid Response**: Malformed or unexpected response format
5. **Access Denied**: Insufficient permissions

### Error Response Format
```json
{
  "success": false,
  "error": "Authentication failed",
  "statusCode": 401,
  "responseTime": 1200
}
```

## Compliance & Audit

### Data Protection
- GDPR compliant credential handling
- Data retention policies
- Right to erasure support

### Audit Trail
- All data source operations are logged
- Credential access is tracked
- Test connections are monitored

### Compliance Features
- SOC 2 Type II compatible
- HIPAA-ready security controls
- ISO 27001 aligned practices

This secure API integration system provides enterprise-grade security while maintaining ease of use for administrators configuring dynamic custom field data sources.
