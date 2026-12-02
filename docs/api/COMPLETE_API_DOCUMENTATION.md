# 📖 Flow Ticket Verse - Complete API Documentation

## 🌟 Overview
Flow Ticket Verse is an enterprise-grade ticketing system with 30 microservices, multi-tenant architecture, and advanced AI capabilities. This documentation covers all APIs, endpoints, and integration patterns.

**Base URL:** `http://localhost:3080` (API Gateway)  
**Authentication:** JWT Bearer tokens  
**Multi-Tenant:** All requests require `x-tenant-id` header  

---

## 🔐 Authentication & Security

### Authentication Service (Port: 3001)
Handles JWT authentication, user sessions, and security tokens.

#### POST `/api/auth/login`
Authenticate user and obtain JWT token.

**Request:**
```json
{
  "email": "user@company.com",
  "password": "password123"
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "refresh_token_here",
    "user": {
      "id": "uuid",
      "email": "user@company.com",
      "role": "admin",
      "tenantId": "tenant_uuid"
    }
  }
}
```

#### POST `/api/auth/refresh`
Refresh expired JWT token using refresh token.

#### POST `/api/auth/logout`
Invalidate current session and tokens.

#### GET `/api/auth/me`
Get current user information.

---

## 🎫 Ticket Management

### Ticket Service (Port: 3002)
Core ticket CRUD operations with advanced workflow management.

#### GET `/api/tickets`
Retrieve tickets with filtering and pagination.

**Query Parameters:**
- `page`: Page number (default: 1)
- `limit`: Items per page (default: 10)
- `status`: Filter by status
- `priority`: Filter by priority
- `assignee_id`: Filter by assignee
- `created_after`: ISO date string
- `search`: Text search in title/description

**Response:**
```json
{
  "success": true,
  "data": {
    "tickets": [
      {
        "id": "uuid",
        "title": "System Performance Issue",
        "description": "Database queries are slow",
        "status": "open",
        "priority": "high",
        "created_at": "2025-01-01T00:00:00Z",
        "updated_at": "2025-01-01T00:00:00Z",
        "assignee_id": "uuid",
        "reporter_id": "uuid",
        "tenant_id": "uuid",
        "custom_fields": {},
        "attachments": []
      }
    ],
    "pagination": {
      "current_page": 1,
      "total_pages": 5,
      "total_items": 47,
      "has_next": true,
      "has_previous": false
    }
  }
}
```

#### POST `/api/tickets`
Create a new ticket.

**Request:**
```json
{
  "title": "New Issue Title",
  "description": "Detailed description",
  "priority": "medium",
  "assignee_id": "uuid",
  "category": "technical",
  "custom_fields": {
    "department": "IT",
    "urgency_level": 3
  }
}
```

#### GET `/api/tickets/:id`
Retrieve specific ticket by ID.

#### PUT `/api/tickets/:id`
Update existing ticket.

#### DELETE `/api/tickets/:id`
Delete ticket (soft delete with audit trail).

#### POST `/api/tickets/:id/comments`
Add comment to ticket.

#### GET `/api/tickets/:id/history`
Retrieve ticket activity history.

---

## 👥 User Management

### User Service (Port: 3004)
User profiles, teams, roles, and permissions management.

#### GET `/api/users`
List users with role-based filtering.

#### POST `/api/users`
Create new user account.

**Request:**
```json
{
  "email": "newuser@company.com",
  "first_name": "John",
  "last_name": "Doe",
  "role": "agent",
  "department": "Support",
  "permissions": ["ticket.read", "ticket.write"]
}
```

#### GET `/api/users/:id`
Get user profile details.

#### PUT `/api/users/:id`
Update user information.

#### GET `/api/users/:id/tickets`
Get tickets assigned to user.

#### POST `/api/users/:id/teams`
Add user to team.

---

## 🏢 Multi-Tenant Management

### Tenant Service (Port: 3005)
Multi-tenant isolation, configuration, and management.

#### GET `/api/tenants`
List tenants (global admin only).

#### POST `/api/tenants`
Create new tenant.

**Request:**
```json
{
  "name": "Acme Corporation",
  "domain": "acme.com",
  "plan": "enterprise",
  "settings": {
    "max_users": 500,
    "custom_branding": true,
    "sla_enabled": true
  }
}
```

#### GET `/api/tenants/:id`
Get tenant configuration.

#### PUT `/api/tenants/:id/settings`
Update tenant settings.

#### GET `/api/tenants/:id/usage`
Get tenant usage statistics.

---

## 🤖 AI-Powered Features

### AI Assistant Service (Port: 3017)
Intelligent ticket analysis, auto-classification, and responses.

#### POST `/api/ai/analyze-ticket`
Analyze ticket content using AI.

**Request:**
```json
{
  "ticket_id": "uuid",
  "content": "User reports system is slow",
  "analysis_type": "classification"
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "classification": {
      "category": "performance",
      "priority": "high",
      "urgency": "medium",
      "confidence": 0.89
    },
    "sentiment": {
      "score": -0.3,
      "label": "negative",
      "confidence": 0.76
    },
    "suggested_actions": [
      "Check system performance metrics",
      "Review database queries",
      "Assign to infrastructure team"
    ],
    "auto_response": "We've received your performance report. Our team will investigate immediately."
  }
}
```

#### POST `/api/ai/generate-response`
Generate AI-powered response suggestions.

#### GET `/api/ai/insights`
Get AI insights and recommendations.

---

## 📊 Analytics & Reporting

### Analytics Service (Port: 3003)
Real-time metrics, custom reports, and business intelligence.

#### GET `/api/analytics/dashboard`
Get dashboard metrics.

**Response:**
```json
{
  "success": true,
  "data": {
    "metrics": {
      "total_tickets": 1247,
      "open_tickets": 89,
      "avg_resolution_time": 4.2,
      "customer_satisfaction": 4.7,
      "agent_productivity": 85.3
    },
    "charts": {
      "tickets_by_status": {},
      "resolution_trends": {},
      "priority_distribution": {}
    }
  }
}
```

#### GET `/api/analytics/reports/:type`
Generate specific report type.

**Available Reports:**
- `ticket-volume`: Ticket volume analysis
- `performance`: Agent performance metrics  
- `satisfaction`: Customer satisfaction trends
- `sla`: SLA compliance reports

#### POST `/api/analytics/custom-report`
Create custom report with filters.

---

## 🔧 Configuration Management

### Configuration Service (Port: 3011)
System settings, workflow rules, and business logic configuration.

#### GET `/api/config/workflows`
List workflow configurations.

#### POST `/api/config/workflows`
Create new workflow.

**Request:**
```json
{
  "name": "High Priority Auto-Assignment",
  "trigger": {
    "event": "ticket_created",
    "conditions": [
      {
        "field": "priority",
        "operator": "equals",
        "value": "high"
      }
    ]
  },
  "actions": [
    {
      "type": "assign",
      "target": "senior_agent_pool"
    },
    {
      "type": "notify",
      "channels": ["email", "slack"]
    }
  ]
}
```

#### GET `/api/config/custom-fields`
Get custom field definitions.

#### POST `/api/config/custom-fields`
Create custom field.

---

## 🗃️ CMDB (Configuration Management Database)

### CMDB Service (Port: 3012)
IT asset management and configuration tracking.

#### GET `/api/cmdb/items`
List configuration items.

**Response:**
```json
{
  "success": true,
  "data": {
    "items": [
      {
        "id": "uuid",
        "name": "DB-SERVER-01",
        "type": "server",
        "status": "active",
        "location": "Data Center A",
        "attributes": {
          "cpu": "Intel Xeon 8 cores",
          "memory": "32GB",
          "storage": "1TB SSD"
        },
        "relationships": [
          {
            "type": "depends_on",
            "target_id": "uuid",
            "name": "Network Switch 01"
          }
        ]
      }
    ]
  }
}
```

#### POST `/api/cmdb/items`
Create configuration item.

#### GET `/api/cmdb/items/:id/relationships`
Get item relationships.

#### POST `/api/cmdb/items/:id/audit`
Record audit event.

---

## 🔔 Notification System

### Notification Service (Port: 3009)
Multi-channel notifications (Email, Slack, Teams, SMS).

#### POST `/api/notifications/send`
Send notification through multiple channels.

**Request:**
```json
{
  "type": "ticket_assigned",
  "recipients": ["user@company.com"],
  "channels": ["email", "slack"],
  "data": {
    "ticket_id": "uuid",
    "assignee": "John Doe",
    "priority": "high"
  },
  "template": "ticket_assignment"
}
```

#### GET `/api/notifications/templates`
List notification templates.

#### POST `/api/notifications/templates`
Create custom notification template.

---

## 📁 File Management

### Files Service (Port: 3010)
File uploads, attachments, and document management.

#### POST `/api/files/upload`
Upload file attachment.

**Request:** Multipart form data
- `file`: File to upload (max 10MB)
- `ticket_id`: Associated ticket ID
- `description`: File description

**Response:**
```json
{
  "success": true,
  "data": {
    "file_id": "uuid",
    "filename": "screenshot.png",
    "size": 1024768,
    "mime_type": "image/png",
    "url": "/api/files/download/uuid",
    "thumbnail_url": "/api/files/thumbnail/uuid"
  }
}
```

#### GET `/api/files/download/:id`
Download file by ID.

#### DELETE `/api/files/:id`
Delete file attachment.

---

## 📚 Knowledge Base

### Knowledge Base Service (Port: 3008)
Article management, search, and self-service content.

#### GET `/api/kb/articles`
Search knowledge base articles.

**Query Parameters:**
- `q`: Search query
- `category`: Filter by category
- `published`: Filter published/draft articles

#### POST `/api/kb/articles`
Create new article.

**Request:**
```json
{
  "title": "How to Reset Password",
  "content": "Step-by-step guide...",
  "category": "authentication",
  "tags": ["password", "reset", "security"],
  "status": "published"
}
```

#### GET `/api/kb/articles/:id`
Get article content.

#### PUT `/api/kb/articles/:id`
Update article.

---

## ⚡ Performance Optimization

### Performance Service (Port: 3034)
System performance monitoring and optimization.

#### GET `/api/performance/test`
Test system performance metrics.

**Response:**
```json
{
  "success": true,
  "data": {
    "total_response_time_ms": "10.88",
    "database": {
      "connection_status": "healthy",
      "avg_query_time": "2.3ms"
    },
    "cache": {
      "status": "healthy",
      "hit_ratio": "94.2%"
    },
    "performance_features": {
      "clustering": "active",
      "compression_enabled": true,
      "redis_connected": true
    }
  }
}
```

#### POST `/api/performance/optimize-database`
Trigger database optimization.

#### GET `/api/performance/metrics`
Get system performance metrics.

---

## 🔒 Security Hardening

### Security Service (Port: 3033)
Advanced security monitoring and threat detection.

#### GET `/api/security/threats`
List detected security threats.

#### POST `/api/security/scan`
Trigger security scan.

#### GET `/api/security/compliance`
Get compliance status report.

---

## 📋 Workflow Engine

### Workflow Service (Port: 3006)
Automated workflow management and business process automation.

#### GET `/api/workflows`
List workflow definitions.

#### POST `/api/workflows/execute`
Execute workflow manually.

#### GET `/api/workflows/:id/instances`
Get workflow execution history.

---

## 🔍 Search Service

### Search Service (Port: 3024)
Advanced search across all entities.

#### GET `/api/search`
Global search across tickets, users, articles.

**Query Parameters:**
- `q`: Search query
- `type`: Entity type (tickets, users, articles)
- `filters`: JSON object with filters

---

## 📊 SLA Management

### SLA Service (Port: 3022)
Service Level Agreement monitoring and enforcement.

#### GET `/api/sla/policies`
List SLA policies.

#### POST `/api/sla/policies`
Create SLA policy.

#### GET `/api/sla/violations`
Get SLA violations report.

---

## 🌐 API Gateway Features

### Rate Limiting
- **Default:** 1000 requests/minute per IP
- **Authenticated:** 5000 requests/minute per user
- **Headers:** `X-RateLimit-Limit`, `X-RateLimit-Remaining`

### CORS Configuration
```
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS
Access-Control-Allow-Headers: Content-Type, Authorization, x-tenant-id
```

### Security Headers
```
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
X-XSS-Protection: 1; mode=block
Strict-Transport-Security: max-age=31536000
```

---

## 📱 WebSocket API

### WebSocket Service (Port: 3023)
Real-time updates and live notifications.

**Connection:** `ws://localhost:3023`

**Events:**
- `ticket_created`: New ticket created
- `ticket_updated`: Ticket status changed
- `comment_added`: New comment added
- `assignment_changed`: Ticket reassigned

**Message Format:**
```json
{
  "event": "ticket_updated",
  "data": {
    "ticket_id": "uuid",
    "changes": {
      "status": "in_progress"
    },
    "timestamp": "2025-01-01T00:00:00Z"
  }
}
```

---

## 🚀 Health Monitoring

All services expose health endpoints:

#### GET `/health`
Service health status.

**Response:**
```json
{
  "service": "ticket-service",
  "status": "healthy",
  "timestamp": "2025-01-01T00:00:00Z",
  "version": "1.0.0",
  "dependencies": {
    "database": "healthy",
    "redis": "healthy"
  }
}
```

---

## 🔧 Error Handling

### Standard Error Response
```json
{
  "success": false,
  "error": "Validation failed",
  "code": "VALIDATION_ERROR",
  "details": {
    "field": "email",
    "message": "Invalid email format"
  },
  "timestamp": "2025-01-01T00:00:00Z"
}
```

### HTTP Status Codes
- `200`: Success
- `201`: Created
- `400`: Bad Request
- `401`: Unauthorized
- `403`: Forbidden
- `404`: Not Found
- `422`: Validation Error
- `429`: Rate Limited
- `500`: Internal Server Error

---

## 📦 SDK & Integration Examples

### JavaScript/Node.js
```javascript
import FlowTicketAPI from 'flow-ticket-sdk';

const api = new FlowTicketAPI({
  baseURL: 'http://localhost:3080',
  token: 'your_jwt_token',
  tenantId: 'your_tenant_id'
});

// Create ticket
const ticket = await api.tickets.create({
  title: 'API Integration Issue',
  description: 'Need help with API integration',
  priority: 'medium'
});

// Get analytics
const metrics = await api.analytics.getDashboard();
```

### Python
```python
from flow_ticket_sdk import FlowTicketAPI

api = FlowTicketAPI(
    base_url='http://localhost:3080',
    token='your_jwt_token',
    tenant_id='your_tenant_id'
)

# Create ticket
ticket = api.tickets.create({
    'title': 'Python Integration',
    'description': 'Testing Python SDK',
    'priority': 'low'
})

# Search knowledge base
articles = api.knowledge_base.search('password reset')
```

---

## 🧪 Testing & Examples

### Postman Collection
Import our comprehensive Postman collection with pre-configured requests and environment variables.

### cURL Examples
```bash
# Login
curl -X POST http://localhost:3080/api/auth/login \
  -H "Content-Type: application/json" \
  -H "x-tenant-id: your-tenant" \
  -d '{"email":"user@company.com","password":"password"}'

# Create ticket
curl -X POST http://localhost:3080/api/tickets \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "x-tenant-id: your-tenant" \
  -d '{"title":"Test Ticket","description":"API test"}'

# Get analytics
curl -X GET http://localhost:3080/api/analytics/dashboard \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "x-tenant-id: your-tenant"
```

---

## 📞 Support & Resources

- **API Support:** api-support@flowticketverse.com
- **Documentation:** [docs.flowticketverse.com](http://docs.flowticketverse.com)
- **Status Page:** [status.flowticketverse.com](http://status.flowticketverse.com)
- **GitHub:** [github.com/flowticketverse/api](http://github.com/flowticketverse/api)

---

**Last Updated:** October 1, 2025  
**API Version:** v1.0  
**Documentation Version:** 1.0.0