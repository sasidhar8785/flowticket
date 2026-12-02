# Flow Ticket Verse - API Documentation

> 📚 **Complete API Reference** - Comprehensive documentation for all Flow Ticket Verse APIs

## 🔗 Base URLs

| Environment | URL | Purpose |
|-------------|-----|---------|
| **Development** | `http://localhost:3080` | API Gateway |
| **Analytics** | `http://localhost:3003` | Analytics Pro Service |
| **Users** | `http://localhost:3004` | User Management |
| **Tickets** | `http://localhost:3002` | Ticket Management |
| **Tenants** | `http://localhost:3005` | Tenant Management |

## 🔐 Authentication

### JWT Authentication
```bash
# Login to get token
curl -X POST http://localhost:3080/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email": "admin@demo.com", "password": "password"}'

# Use token in requests
curl -H "Authorization: Bearer YOUR_JWT_TOKEN" \
     -H "x-tenant-id: 10000000-0000-0000-0000-000000000001" \
     http://localhost:3003/pro/dashboard
```

### Temporary Development Bypass
```bash
# For development, you can bypass auth by providing tenant ID directly
curl -X GET "http://localhost:3003/pro/dashboard?tenantId=10000000-0000-0000-0000-000000000001"
```

## 📊 Analytics Pro API

### Dashboard Metrics
```http
GET /pro/dashboard?tenantId={uuid}&period={period}
```

**Parameters:**
- `tenantId` (required): UUID of the tenant
- `period` (optional): `7d`, `30d`, `90d` (default: `30d`)

**Response:**
```json
{
  "success": true,
  "data": {
    "totalTickets": 11,
    "resolvedTickets": 1,
    "resolutionRate": 9,
    "avgResolutionTime": 50.4,
    "slaCompliance": 100,
    "activeUsers": 4,
    "period": "30d",
    "lastUpdated": "2025-08-19T17:28:20.116Z"
  },
  "meta": {
    "cached": true,
    "responseTime": 29,
    "tenantId": "10000000-0000-0000-0000-000000000001"
  }
}
```

### Trend Analysis
```http
GET /pro/trends?tenantId={uuid}&period={period}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "ticketTrends": [
      {"date": "2025-08-19", "created": 2, "resolved": 1},
      {"date": "2025-08-18", "created": 3, "resolved": 0}
    ],
    "resolutionTrends": [
      {"date": "2025-08-19", "avgHours": 48.2},
      {"date": "2025-08-18", "avgHours": 52.1}
    ],
    "period": "30d"
  }
}
```

### Ticket Analytics
```http
GET /pro/tickets?tenantId={uuid}&period={period}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "priorityDistribution": [
      {"priority": "medium", "count": 5},
      {"priority": "high", "count": 4},
      {"priority": "low", "count": 1},
      {"priority": "critical", "count": 1}
    ],
    "statusDistribution": [
      {"status": "open", "count": 7},
      {"status": "in_progress", "count": 2},
      {"status": "waiting", "count": 1},
      {"status": "resolved", "count": 1}
    ],
    "categoryDistribution": [
      {"category": "Technical", "count": 7},
      {"category": "General", "count": 3}
    ],
    "resolutionTimeByPriority": [
      {"priority": "low", "avgHours": 50.4, "count": 1}
    ]
  }
}
```

### SLA Metrics
```http
GET /pro/sla?tenantId={uuid}&period={period}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "complianceByPriority": [
      {
        "priority": "critical",
        "total": 1,
        "met": 1,
        "breached": 0,
        "compliance": 100
      }
    ],
    "trends": [
      {
        "date": "2025-08-19",
        "total": 2,
        "met": 2,
        "breached": 0,
        "compliance": 100
      }
    ]
  }
}
```

### User Productivity
```http
GET /pro/productivity?tenantId={uuid}&period={period}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "users": [
      {
        "userId": "user-123",
        "userName": "John Doe",
        "ticketsHandled": 5,
        "ticketsResolved": 3,
        "resolutionRate": 60,
        "avgResolutionHours": 24.5,
        "slaCompliance": 80
      }
    ],
    "totalUsers": 4
  }
}
```

## 🔧 Cache Management API

### Cache Status
```http
GET /cache/status
```

**Response:**
```json
{
  "success": true,
  "data": {
    "tenantId": "10000000-0000-0000-0000-000000000001",
    "performance": [
      {
        "metricType": "dashboard_kpis",
        "totalRequests": 10,
        "cacheHits": 8,
        "cacheMisses": 2,
        "hitRate": 80,
        "avgResponseTime": 19
      }
    ],
    "cacheEntries": [],
    "summary": {
      "totalCacheEntries": 15,
      "expiredEntries": 0,
      "overallHitRate": 85
    }
  }
}
```

### Cache Refresh
```http
POST /cache/refresh
Content-Type: application/json

{
  "tenantId": "10000000-0000-0000-0000-000000000001",
  "force": true
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "success": true,
    "metricsRefreshed": 15,
    "executionTime": 107
  },
  "message": "Cache refreshed for tenant 10000000-0000-0000-0000-000000000001"
}
```

### Cache Invalidation
```http
DELETE /cache/invalidate?tenantId={uuid}
```

**Response:**
```json
{
  "success": true,
  "message": "Cache invalidated for tenant",
  "entriesCleared": 15
}
```

## 🎫 Ticket Management API

### Get Tickets
```http
GET /tickets?tenantId={uuid}&page={page}&limit={limit}&status={status}&priority={priority}
```

**Parameters:**
- `tenantId` (required): UUID of the tenant
- `page` (optional): Page number (default: 1)
- `limit` (optional): Items per page (default: 20, max: 100)
- `status` (optional): Filter by status (`open`, `in_progress`, `waiting`, `resolved`)
- `priority` (optional): Filter by priority (`low`, `medium`, `high`, `critical`)

### Create Ticket
```http
POST /tickets
Content-Type: application/json
x-tenant-id: {uuid}

{
  "title": "System Performance Issue",
  "description": "Users experiencing slow response times",
  "priority": "high",
  "category": "Technical",
  "assignedTo": "user-123",
  "createdBy": "user-456"
}
```

### Update Ticket
```http
PUT /tickets/{ticketId}
Content-Type: application/json
x-tenant-id: {uuid}

{
  "status": "in_progress",
  "priority": "critical",
  "assignedTo": "user-789"
}
```

## 👥 User Management API

### Get Users
```http
GET /users?tenantId={uuid}&role={role}&active={boolean}
```

### Create User
```http
POST /users
Content-Type: application/json
x-tenant-id: {uuid}

{
  "firstName": "John",
  "lastName": "Doe",
  "email": "john.doe@company.com",
  "role": "agent",
  "department": "Support",
  "active": true
}
```

## 🏢 Tenant Management API

### Get Tenants
```http
GET /tenants
Authorization: Bearer {admin_token}
```

### Create Tenant
```http
POST /tenants
Content-Type: application/json
Authorization: Bearer {admin_token}

{
  "name": "Acme Corporation",
  "subdomain": "acme",
  "plan": "enterprise",
  "adminEmail": "admin@acme.com"
}
```

## ⚡ Health Check Endpoints

### Service Health
```http
GET /health
```

**Response:**
```json
{
  "status": "healthy",
  "timestamp": "2025-08-19T17:30:00.000Z",
  "uptime": 3600,
  "version": "1.0.0"
}
```

### Deep Health Check
```http
GET /health/deep
```

**Response:**
```json
{
  "status": "healthy",
  "services": {
    "database": "connected",
    "redis": "connected",
    "cache": "operational"
  },
  "performance": {
    "avgResponseTime": 25,
    "cacheHitRate": 85
  }
}
```

## 🔍 Error Handling

### Standard Error Response
```json
{
  "success": false,
  "error": "Validation failed",
  "details": {
    "field": "tenantId",
    "message": "Invalid UUID format"
  },
  "timestamp": "2025-08-19T17:30:00.000Z"
}
```

### Common HTTP Status Codes
| Code | Meaning | Description |
|------|---------|-------------|
| `200` | OK | Request successful |
| `201` | Created | Resource created successfully |
| `400` | Bad Request | Invalid request parameters |
| `401` | Unauthorized | Missing or invalid authentication |
| `403` | Forbidden | Insufficient permissions |
| `404` | Not Found | Resource not found |
| `429` | Too Many Requests | Rate limit exceeded |
| `500` | Internal Server Error | Server error |

## 🛠️ Development Tools

### Testing with cURL
```bash
# Test all Analytics Pro endpoints
./scripts/test-analytics.sh

# Test specific endpoint
curl -X GET "http://localhost:3003/pro/dashboard?tenantId=10000000-0000-0000-0000-000000000001&period=30d" | jq
```

### Postman Collection
Import the Postman collection for easy API testing:
```bash
# Available at: ./docs/postman/flow-ticket-verse.json
```

### OpenAPI Specification
```bash
# API specification available at:
GET /api-docs
# or
GET /swagger.json
```

## 🎯 Rate Limiting

### Default Limits
| Endpoint Type | Limit | Window |
|---------------|-------|--------|
| **Analytics** | 100 requests | 1 minute |
| **Cache Management** | 10 requests | 1 minute |
| **CRUD Operations** | 200 requests | 1 minute |
| **Authentication** | 20 requests | 5 minutes |

### Rate Limit Headers
```http
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 95
X-RateLimit-Reset: 1692454800
```

## 📝 Changelog

### Version 1.0.0 (Current)
- ✅ Analytics Pro with enterprise caching
- ✅ Multi-tenant architecture
- ✅ Real-time dashboard metrics
- ✅ SLA monitoring and compliance
- ✅ User productivity tracking
- ✅ Performance optimization (80%+ improvement)

---

## 🤝 Support

- **Issues**: [GitHub Issues](https://github.com/sasidhar8785/flowticket/issues)
- **Documentation**: [Developer Guide](../DEVELOPMENT.md)
- **Community**: [GitHub Discussions](https://github.com/sasidhar8785/flowticket/discussions)

---

**📚 This API documentation is automatically updated with each release.**
