# Custom Fields with Data Sources - User Guide

## Overview

Custom Fields with Data Sources is a powerful enterprise feature that allows you to create dynamic dropdown fields that populate their options from external APIs, databases, or other data sources. This enables real-time integration with your existing systems and ensures data consistency across your organization.

## Key Benefits

- **Real-time Data**: Field options are fetched live from your data sources
- **Enterprise Security**: Support for multiple authentication methods
- **Seamless Integration**: Connect to existing APIs, databases, and systems
- **Automatic Updates**: Field options update automatically when source data changes
- **Multi-environment Support**: Configure different sources for development, staging, and production

## How It Works

### 1. Data Source Configuration
Configure secure connections to external systems that will provide the field options:

```
External API/Database → Secure Authentication → FlowTicket → Dynamic Field Options
```

### 2. Field Creation
Create custom fields that are linked to your configured data sources:

```
Custom Field → Data Source → API Call → Populated Options → User Selection
```

### 3. Runtime Behavior
When users interact with the field, options are fetched in real-time:

```
User opens dropdown → API request with authentication → Fresh data retrieved → Options displayed
```

## Supported Data Sources

### 1. REST APIs
Connect to any RESTful API endpoint that returns structured data.

**Example Use Cases:**
- Customer databases
- Product catalogs
- User directories
- Inventory systems

**Configuration:**
- API URL
- HTTP Method (GET, POST, etc.)
- Authentication credentials
- Response data path

### 2. Database Connections
Direct integration with enterprise databases.

**Supported Databases:**
- PostgreSQL
- MySQL
- SQL Server
- Oracle

### 3. File Sources
Import data from file-based sources.

**Supported Formats:**
- CSV files
- Excel spreadsheets
- JSON files

## Authentication Methods

### 1. Bearer Token Authentication
Use JWT or other bearer tokens for API access.

```json
{
  "type": "bearer",
  "credentials": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

### 2. API Key Authentication
Standard API key-based authentication with custom headers.

```json
{
  "type": "api_key",
  "credentials": {
    "apiKey": "your-api-key",
    "apiKeyHeader": "X-API-Key"
  }
}
```

### 3. Basic Authentication
Username and password authentication.

```json
{
  "type": "basic",
  "credentials": {
    "username": "your-username",
    "password": "your-password"
  }
}
```

### 4. OAuth2 Authentication
Enterprise OAuth2 flow authentication.

```json
{
  "type": "oauth2",
  "credentials": {
    "clientId": "your-client-id",
    "clientSecret": "your-client-secret",
    "tokenUrl": "https://auth.example.com/oauth/token",
    "scope": "read write"
  }
}
```

### 5. Custom Headers
Flexible custom header authentication for proprietary systems.

```json
{
  "type": "custom",
  "credentials": {
    "customHeaders": {
      "Authorization": "Custom auth-token",
      "X-Custom-Header": "custom-value"
    }
  }
}
```

## Step-by-Step Setup Guide

### Step 1: Create a Data Source

1. Navigate to **Settings** → **Custom Fields**
2. Click on the **"Enhanced Fields"** tab
3. Click **"Add Data Source"**
4. Fill in the basic information:
   - **Name**: A descriptive name for your data source
   - **Type**: Select the type of data source (API, Database, File)
   - **Description**: Brief description of what this source provides
   - **API URL**: The endpoint URL for your data source

### Step 2: Configure Authentication

1. Switch to the **"Authentication"** tab
2. Select your authentication method
3. Enter the required credentials:
   - For API Key: Enter your API key and header name
   - For Bearer Token: Enter your JWT or bearer token
   - For Basic Auth: Enter username and password
   - For OAuth2: Enter client credentials and token URL
   - For Custom: Define custom headers in JSON format

### Step 3: Set Advanced Options

1. Switch to the **"Advanced"** tab
2. Configure additional settings:
   - **Response Format**: JSON, XML, or CSV
   - **Cache Duration**: How long to cache responses (in milliseconds)
   - **Data Path**: JSON path to extract options from response

### Step 4: Test Connection

1. Click **"Test Connection"** to verify your configuration
2. Review the test results and connection time
3. Fix any configuration issues if the test fails

### Step 5: Save Data Source

1. Click **"Save Data Source"** to store your configuration
2. Your data source is now available for use in custom fields

### Step 6: Create Custom Field

1. Click **"Add Field"** in the custom fields section
2. Set field type to **"Dropdown"** or **"Multi-select"**
3. In the field configuration, select your data source
4. Configure how the field should display the data
5. Save your custom field

## Data Mapping and Response Handling

### JSON Response Example

If your API returns:
```json
{
  "data": {
    "customers": [
      {"id": 1, "name": "Acme Corp", "type": "Enterprise"},
      {"id": 2, "name": "TechStart Inc", "type": "Startup"}
    ]
  }
}
```

Configure data path as: `data.customers`

The system will extract the array and use it for field options.

### Option Display Configuration

You can configure how options are displayed:
- **Label Field**: Which field to show as the option label (e.g., "name")
- **Value Field**: Which field to use as the option value (e.g., "id")
- **Additional Info**: Show additional fields as tooltips or descriptions

## Security Best Practices

### 1. Credential Management
- Store API keys and tokens securely
- Use environment-specific credentials
- Rotate credentials regularly
- Never expose credentials in client-side code

### 2. Network Security
- Use HTTPS endpoints only
- Implement IP whitelisting when possible
- Use VPN connections for internal APIs
- Monitor API access logs

### 3. Data Privacy
- Ensure compliance with data protection regulations
- Implement data retention policies
- Use data masking for sensitive information
- Regular security audits

## Performance Optimization

### 1. Caching Strategy
- Configure appropriate cache durations
- Use shorter cache times for frequently changing data
- Use longer cache times for static reference data
- Monitor cache hit rates

### 2. API Efficiency
- Use pagination for large datasets
- Implement request throttling
- Optimize API queries
- Monitor response times

### 3. Error Handling
- Implement retry mechanisms
- Provide fallback options
- Log errors for debugging
- User-friendly error messages

## Troubleshooting

### Common Issues

#### Authentication Failures
- **Symptom**: Connection test fails with 401/403 errors
- **Solutions**:
  - Verify API key/token is correct and active
  - Check if credentials have expired
  - Ensure proper header names and formats
  - Verify API permissions

#### Network Connectivity
- **Symptom**: Connection timeouts or network errors
- **Solutions**:
  - Check firewall settings
  - Verify DNS resolution
  - Test endpoint accessibility
  - Check proxy configurations

#### Data Format Issues
- **Symptom**: No options appear in dropdown
- **Solutions**:
  - Verify response format matches expected structure
  - Check data path configuration
  - Ensure API returns array of options
  - Review field mapping configuration

#### Performance Issues
- **Symptom**: Slow field loading
- **Solutions**:
  - Optimize API response size
  - Increase cache duration
  - Implement data pagination
  - Use local data sources when possible

### Debug Mode

Enable debug mode to troubleshoot issues:
1. Add `?debug=true` to your URL
2. Open browser developer tools
3. Check console for detailed error messages
4. Review network requests and responses

## API Reference

### Data Source API Endpoints

#### Create Data Source
```http
POST /api/custom-fields/data-sources
Content-Type: application/json
Authorization: Bearer <token>

{
  "name": "Customer Database",
  "description": "External customer database",
  "sourceType": "api",
  "url": "https://api.example.com/customers",
  "method": "GET",
  "authConfig": {
    "type": "api_key",
    "credentials": {
      "apiKey": "your-api-key",
      "apiKeyHeader": "X-API-Key"
    }
  }
}
```

#### Test Data Source
```http
POST /api/custom-fields/data-sources/test
Content-Type: application/json
Authorization: Bearer <token>

{
  "url": "https://api.example.com/customers",
  "method": "GET",
  "authConfig": { ... }
}
```

#### Get Data Source Options
```http
GET /api/custom-fields/data-sources/{id}/options
Authorization: Bearer <token>
```

## Examples

### Example 1: Customer Database Integration

**Scenario**: Populate a "Customer" field with data from your CRM system.

**Data Source Configuration**:
- **Name**: "CRM Customers"
- **URL**: "https://crm.company.com/api/customers"
- **Authentication**: API Key
- **Response Path**: "data.customers"

**Expected Response**:
```json
{
  "data": {
    "customers": [
      {"id": "cust_001", "name": "Acme Corp", "tier": "Enterprise"},
      {"id": "cust_002", "name": "TechStart Inc", "tier": "Startup"}
    ]
  }
}
```

### Example 2: Product Catalog Integration

**Scenario**: Create a "Product" field that shows current inventory.

**Data Source Configuration**:
- **Name**: "Product Inventory"
- **URL**: "https://inventory.company.com/api/products/active"
- **Authentication**: Bearer Token
- **Cache Duration**: 60000ms (1 minute)

**Expected Response**:
```json
[
  {"sku": "PROD-001", "name": "Enterprise License", "category": "Software"},
  {"sku": "PROD-002", "name": "Support Package", "category": "Service"}
]
```

### Example 3: User Directory Integration

**Scenario**: Populate an "Assigned To" field with company employees.

**Data Source Configuration**:
- **Name**: "Employee Directory"
- **URL**: "https://hr.company.com/api/employees"
- **Authentication**: OAuth2
- **Response Path**: "employees"

**Expected Response**:
```json
{
  "employees": [
    {"id": "emp_001", "name": "John Doe", "department": "Engineering"},
    {"id": "emp_002", "name": "Jane Smith", "department": "Support"}
  ]
}
```

## Support and Resources

### Getting Help
- **Documentation**: This guide and API documentation
- **Support Portal**: Submit tickets for technical issues
- **Community Forum**: Ask questions and share solutions
- **Training Materials**: Video tutorials and best practices

### Best Practices
- Start with test data sources before production
- Implement proper error handling
- Monitor data source performance
- Regular security reviews
- Document your integrations

### Updates and Maintenance
- Keep credentials up to date
- Monitor API changes from external providers
- Review and optimize cache settings
- Regular connectivity testing
- Performance monitoring

---

*This guide covers the essential aspects of using Custom Fields with Data Sources. For advanced configurations or specific integration requirements, please consult the API documentation or contact support.*

## Server-side testing, sync and security

Only **REST/JSON API** data sources have a runtime. The ticket service fetches them (never the browser), in
`backend-ex/microservices/ticket-service/data-source-fetch.js`:

| Endpoint (tenant admin) | Purpose |
| --- | --- |
| `POST /api/custom-fields/data-sources/test` | Test an unsaved configuration (flat body: `url`, `method`, `headers`, `query_params`, `request_body`, `data_path`, `auth_config`, `value_field`, `label_field`). Always answers 200 with `{ success, recordCount, sampleData, errors?, performance }` |
| `POST /api/custom-fields/data-sources/:id/test` | Test a saved data source |
| `POST /api/custom-fields/data-sources/:id/sync` | Fetch it and replace its cached options (`data_source_cache`); updates `last_sync_at`, `sync_status`, `cached_record_count`. A failed sync keeps the previous cache and marks the source as `error` |

Dynamic fields read the cached options (`GET /api/custom-fields/dynamic/:id/data`); when the cache is missing or expired they refresh it from the
data source on the fly. Without `value_field`/`label_field` the option value is taken from `value`, `id`, `key`, `code` or `name`, the label from
`label`, `name`, `title` or `text`.

Every outbound request goes through `shared/ssrf-guard.js`: https only, no embedded credentials, loopback / private / link-local (cloud metadata) /
reserved addresses are refused both up front and at connect time (DNS rebinding), redirects are not followed. In addition: 10 s timeout and overall
deadline, 5 MiB response cap, 5,000 records, no `Host` / `Content-Length` / hop-by-hop headers, at most 20 tests or syncs per minute per tenant.
Self-hosted setups that must reach internal APIs can opt in with `OUTBOUND_ALLOW_HTTP=true` and `OUTBOUND_ALLOW_PRIVATE_HOSTS=true`. Tunables:
`DATA_SOURCE_TIMEOUT_MS`, `DATA_SOURCE_MAX_BYTES`, `DATA_SOURCE_MAX_RECORDS`, `DATA_SOURCE_CALLS_PER_MINUTE`.
