# FlowTicket API Documentation
## Complete Developer Guide

Welcome to the FlowTicket API documentation! This guide provides comprehensive information for integrating with FlowTicket's 27 microservices.

## 📚 Table of Contents

- [Quick Start](#quick-start)
- [Authentication](#authentication)
- [Rate Limiting](#rate-limiting)
- [Core Services](#core-services)
- [Webhooks](#webhooks)
- [Code Examples](#code-examples)
- [Error Handling](#error-handling)
- [API Reference](#api-reference)

---

## 🚀 Quick Start

### Base URLs

```
Development:  http://localhost:3080/api
Staging:      https://staging-api.flowticket.com
Production:   https://api.flowticket.com
```

### Authentication

All API requests require two headers:

```bash
Authorization: Bearer <jwt_token>
x-tenant-id: <your_tenant_id>
```

### Get Started in 3 Steps

**1. Obtain API Credentials**
```bash
curl -X POST https://api.flowticket.com/api/auth/login \
  -H "Content-Type: application/json" \
  -H "x-tenant-id: your-tenant-id" \
  -d '{
    "email": "your-email@example.com",
    "password": "your-password"
  }'
```

**Response:**
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expiresIn": 3600,
  "user": {
    "id": 123,
    "email": "your-email@example.com",
    "name": "John Doe",
    "role": "agent"
  }
}
```

**2. Make Your First API Call**
```bash
curl -X GET https://api.flowticket.com/api/tickets \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "x-tenant-id: your-tenant-id"
```

**3. Handle the Response**
```json
{
  "tickets": [
    {
      "id": 1,
      "title": "Login page not loading",
      "status": "open",
      "priority": "high",
      "createdAt": "2025-10-01T10:00:00Z"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 156,
    "totalPages": 8
  }
}
```

---

## 🔐 Authentication

FlowTicket uses **JWT (JSON Web Tokens)** for authentication with **refresh token rotation** for enhanced security.

### Token Lifecycle

```
1. Login → Receive access token (1 hour) + refresh token (7 days)
2. Use access token for API requests
3. When access token expires → Use refresh token to get new tokens
4. Repeat until refresh token expires → Re-login required
```

### Login

**Endpoint:** `POST /api/auth/login`

**Request:**
```json
{
  "email": "user@example.com",
  "password": "SecurePass123!"
}
```

**Response:**
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expiresIn": 3600,
  "user": {
    "id": 123,
    "email": "user@example.com",
    "name": "John Doe",
    "role": "agent",
    "tenantId": "tenant-abc"
  }
}
```

### Refresh Token

**Endpoint:** `POST /api/auth/refresh`

**Request:**
```json
{
  "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
}
```

**Response:**
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expiresIn": 3600
}
```

### Logout

**Endpoint:** `POST /api/auth/logout`

Invalidates current session and tokens.

**Response:**
```json
{
  "message": "Logged out successfully"
}
```

---

## ⚡ Rate Limiting

FlowTicket implements per-tenant rate limiting to ensure fair usage and system stability.

### Default Limits

| Endpoint Category | Requests/Minute | Burst Size |
|-------------------|-----------------|------------|
| **Authentication** | 60 | 20 |
| **Tickets** | 100 | 30 |
| **Knowledge Base** | 100 | 30 |
| **Analytics** | 60 | 15 |
| **AI Services** | 60 | 10 |
| **Webhooks** | 100 | 30 |

### Rate Limit Headers

Every response includes rate limit information:

```http
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 87
X-RateLimit-Reset: 1696161600
```

### Exceeding Limits

**Response (429 Too Many Requests):**
```json
{
  "error": "Rate Limit Exceeded",
  "message": "Too many requests. Please try again later.",
  "retryAfter": 60
}
```

### Best Practices

1. **Respect `Retry-After` header** when receiving 429 responses
2. **Implement exponential backoff** for retry logic
3. **Cache responses** when appropriate
4. **Use webhooks** instead of polling for real-time updates
5. **Batch requests** when fetching multiple resources

---

## 🎯 Core Services

### Ticket Service (Port 3002)

Complete ticket lifecycle management.

#### Create Ticket

**Endpoint:** `POST /api/tickets`

**Request:**
```json
{
  "title": "Cannot access dashboard",
  "description": "I'm getting a 404 error when trying to access the dashboard after the latest update.",
  "priority": "high",
  "category": "technical-issue",
  "tags": ["dashboard", "404", "urgent"]
}
```

**Response (201 Created):**
```json
{
  "id": 456,
  "title": "Cannot access dashboard",
  "description": "I'm getting a 404 error...",
  "status": "open",
  "priority": "high",
  "category": "technical-issue",
  "tags": ["dashboard", "404", "urgent"],
  "assigneeId": null,
  "creatorId": 123,
  "tenantId": "tenant-abc",
  "createdAt": "2025-10-01T14:30:00Z",
  "updatedAt": "2025-10-01T14:30:00Z"
}
```

#### List Tickets

**Endpoint:** `GET /api/tickets`

**Query Parameters:**
- `page` (integer, default: 1) - Page number
- `limit` (integer, default: 20, max: 100) - Items per page
- `status` (string) - Filter by status: `open`, `in-progress`, `pending`, `resolved`, `closed`
- `priority` (string) - Filter by priority: `low`, `medium`, `high`, `urgent`
- `category` (string) - Filter by category
- `search` (string) - Full-text search query
- `assigneeId` (integer) - Filter by assigned agent
- `creatorId` (integer) - Filter by creator
- `sortBy` (string, default: `createdAt`) - Sort field
- `sortOrder` (string, default: `desc`) - Sort order: `asc`, `desc`

**Example:**
```bash
GET /api/tickets?status=open&priority=high&page=1&limit=20&sortBy=createdAt&sortOrder=desc
```

**Response:**
```json
{
  "tickets": [
    {
      "id": 456,
      "title": "Cannot access dashboard",
      "status": "open",
      "priority": "high",
      "assignee": {
        "id": 789,
        "name": "Agent Smith",
        "email": "agent@example.com"
      },
      "creator": {
        "id": 123,
        "name": "John Doe",
        "email": "john@example.com"
      },
      "createdAt": "2025-10-01T14:30:00Z",
      "updatedAt": "2025-10-01T14:30:00Z"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 156,
    "totalPages": 8
  }
}
```

#### Update Ticket

**Endpoint:** `PATCH /api/tickets/:id`

**Request:**
```json
{
  "status": "in-progress",
  "priority": "urgent",
  "assigneeId": 789
}
```

**Response (200 OK):**
```json
{
  "id": 456,
  "status": "in-progress",
  "priority": "urgent",
  "assigneeId": 789,
  "updatedAt": "2025-10-01T15:00:00Z"
}
```

#### Add Comment

**Endpoint:** `POST /api/tickets/:id/comments`

**Request:**
```json
{
  "content": "I've investigated this issue and found that the dashboard route was accidentally removed in the latest deployment. Will fix ASAP.",
  "internal": false
}
```

**Response (201 Created):**
```json
{
  "id": 789,
  "ticketId": 456,
  "content": "I've investigated this issue...",
  "internal": false,
  "authorId": 789,
  "author": {
    "id": 789,
    "name": "Agent Smith",
    "email": "agent@example.com"
  },
  "createdAt": "2025-10-01T15:15:00Z"
}
```

### Knowledge Base Service (Port 3008)

Self-service documentation and articles.

#### Search Articles

**Endpoint:** `GET /api/knowledge-base/search`

**Query Parameters:**
- `q` (string, required) - Search query
- `category` (string) - Filter by category
- `limit` (integer, default: 10, max: 50) - Number of results
- `includeUnpublished` (boolean, default: false) - Include draft articles (admin only)

**Example:**
```bash
GET /api/knowledge-base/search?q=password%20reset&category=troubleshooting&limit=5
```

**Response:**
```json
{
  "articles": [
    {
      "id": 12,
      "title": "How to Reset Your Password",
      "excerpt": "Step-by-step guide to reset your password if you've forgotten it or need to change it for security reasons...",
      "category": "troubleshooting",
      "score": 0.95,
      "url": "/knowledge-base/articles/12"
    },
    {
      "id": 34,
      "title": "Password Security Best Practices",
      "excerpt": "Learn how to create strong passwords and keep your account secure...",
      "category": "security",
      "score": 0.78,
      "url": "/knowledge-base/articles/34"
    }
  ],
  "total": 2,
  "query": "password reset"
}
```

#### Get Article

**Endpoint:** `GET /api/knowledge-base/articles/:id`

**Response:**
```json
{
  "id": 12,
  "title": "How to Reset Your Password",
  "content": "# How to Reset Your Password\n\n## Step 1: Navigate to Login Page\n\n...",
  "category": "troubleshooting",
  "tags": ["password", "reset", "account"],
  "author": {
    "id": 456,
    "name": "Support Team",
    "email": "support@example.com"
  },
  "views": 1234,
  "helpful": 95,
  "notHelpful": 5,
  "status": "published",
  "createdAt": "2025-09-15T10:00:00Z",
  "updatedAt": "2025-09-20T14:30:00Z"
}
```

#### Semantic Search (Pinecone)

**Endpoint:** `GET /api/knowledge-base/semantic-search`

Uses AI-powered semantic search to find relevant articles even with different wording.

**Query Parameters:**
- `q` (string, required) - Natural language query
- `limit` (integer, default: 5, max: 20) - Number of results
- `minScore` (float, default: 0.7) - Minimum similarity score (0-1)

**Example:**
```bash
GET /api/knowledge-base/semantic-search?q=I%20forgot%20my%20login%20credentials&limit=5
```

**Response:**
```json
{
  "articles": [
    {
      "id": 12,
      "title": "How to Reset Your Password",
      "excerpt": "Step-by-step guide...",
      "score": 0.92,
      "relevance": "high"
    },
    {
      "id": 45,
      "title": "Recovering Your Account",
      "excerpt": "If you can't access your account...",
      "score": 0.85,
      "relevance": "high"
    }
  ],
  "total": 2,
  "processingTime": 156
}
```

### AI Assistant Service (Port 3017)

Intelligent chatbot and ticket assistance.

#### Chat Completion

**Endpoint:** `POST /api/ai/chat`

**Request:**
```json
{
  "message": "How do I reset my password?",
  "context": [
    {
      "role": "user",
      "content": "I'm having trouble logging in"
    },
    {
      "role": "assistant",
      "content": "I can help you with that. Are you getting an error message?"
    }
  ]
}
```

**Response:**
```json
{
  "response": "To reset your password, follow these steps:\n\n1. Click 'Forgot Password' on the login page\n2. Enter your email address\n3. Check your email for a reset link\n4. Click the link and create a new password\n\nIf you need further assistance, I can create a support ticket for you.",
  "articles": [
    {
      "id": 12,
      "title": "How to Reset Your Password",
      "score": 0.92
    }
  ],
  "usage": {
    "promptTokens": 150,
    "completionTokens": 85,
    "totalTokens": 235,
    "cost": 0.007050
  }
}
```

#### Classify Ticket

**Endpoint:** `POST /api/ai/classify-ticket`

Automatically categorize and prioritize tickets using machine learning.

**Request:**
```json
{
  "title": "Dashboard showing error 500",
  "description": "When I try to access the analytics dashboard, I get a server error 500. This started happening this morning after the system update."
}
```

**Response:**
```json
{
  "category": "technical-issue",
  "categoryConfidence": 0.94,
  "priority": "high",
  "priorityConfidence": 0.89,
  "suggestedAssignee": {
    "id": 789,
    "name": "Agent Smith",
    "expertise": ["backend", "analytics"]
  },
  "estimatedResolutionTime": 180,
  "relatedArticles": [
    {
      "id": 67,
      "title": "Troubleshooting Server Errors",
      "relevance": 0.87
    }
  ],
  "usage": {
    "totalTokens": 45,
    "cost": 0.000045
  }
}
```

### Analytics Service (Port 3003)

Real-time metrics and insights.

#### Dashboard Overview

**Endpoint:** `GET /api/analytics/overview`

**Query Parameters:**
- `range` (string, default: `7d`) - Time range: `24h`, `7d`, `30d`, `90d`, `1y`

**Response:**
```json
{
  "totalTickets": 1567,
  "openTickets": 234,
  "resolvedTickets": 1245,
  "avgResolutionTime": 186,
  "slaCompliance": 94.5,
  "customerSatisfaction": 4.6,
  "trendsComparedToLastPeriod": {
    "totalTickets": "+12%",
    "avgResolutionTime": "-8%",
    "slaCompliance": "+2%"
  },
  "topCategories": [
    { "category": "technical-issue", "count": 567 },
    { "category": "billing", "count": 234 },
    { "category": "feature-request", "count": 189 }
  ],
  "agentPerformance": {
    "topAgents": [
      {
        "id": 789,
        "name": "Agent Smith",
        "resolved": 145,
        "avgResolutionTime": 95,
        "satisfaction": 4.8
      }
    ]
  }
}
```

---

## 🔔 Webhooks

FlowTicket can send real-time notifications to your application via webhooks.

### Setup

**1. Configure Webhook URL**

Navigate to Settings → Integrations → Webhooks and add your endpoint:

```
https://your-app.com/webhooks/flowticket
```

**2. Select Events**

Choose which events to receive:
- `ticket.created`
- `ticket.updated`
- `ticket.resolved`
- `ticket.closed`
- `comment.created`
- `user.created`

**3. Verify Webhook Signature**

All webhook requests include a signature header:

```http
X-FlowTicket-Signature: sha256=abc123...
```

**Verification (Node.js):**
```javascript
const crypto = require('crypto');

function verifyWebhookSignature(payload, signature, secret) {
  const hmac = crypto.createHmac('sha256', secret);
  const digest = 'sha256=' + hmac.update(JSON.stringify(payload)).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(digest));
}
```

### Webhook Payloads

#### ticket.created

```json
{
  "event": "ticket.created",
  "timestamp": "2025-10-01T14:30:00Z",
  "data": {
    "ticket": {
      "id": 456,
      "title": "Cannot access dashboard",
      "status": "open",
      "priority": "high",
      "creator": {
        "id": 123,
        "name": "John Doe",
        "email": "john@example.com"
      },
      "createdAt": "2025-10-01T14:30:00Z"
    }
  },
  "tenantId": "tenant-abc"
}
```

#### ticket.updated

```json
{
  "event": "ticket.updated",
  "timestamp": "2025-10-01T15:00:00Z",
  "data": {
    "ticket": {
      "id": 456,
      "status": "in-progress",
      "assigneeId": 789
    },
    "changes": {
      "status": { "from": "open", "to": "in-progress" },
      "assigneeId": { "from": null, "to": 789 }
    }
  },
  "tenantId": "tenant-abc"
}
```

#### comment.created

```json
{
  "event": "comment.created",
  "timestamp": "2025-10-01T15:15:00Z",
  "data": {
    "comment": {
      "id": 789,
      "ticketId": 456,
      "content": "I've investigated this issue...",
      "author": {
        "id": 789,
        "name": "Agent Smith"
      },
      "createdAt": "2025-10-01T15:15:00Z"
    }
  },
  "tenantId": "tenant-abc"
}
```

### Retry Logic

If webhook delivery fails, FlowTicket will retry with exponential backoff:

| Attempt | Delay | Total Time |
|---------|-------|------------|
| 1 | Immediate | 0s |
| 2 | 1 minute | 1m |
| 3 | 5 minutes | 6m |
| 4 | 15 minutes | 21m |
| 5 | 1 hour | 1h 21m |
| 6 | 6 hours | 7h 21m |

After 6 failed attempts, the webhook is marked as failed and requires manual retry.

---

## 💻 Code Examples

### Node.js

```javascript
const axios = require('axios');

// Initialize client
class FlowTicketClient {
  constructor(apiKey, tenantId, baseUrl = 'https://api.flowticket.com') {
    this.apiKey = apiKey;
    this.tenantId = tenantId;
    this.baseUrl = baseUrl;
    this.accessToken = null;
  }

  async login(email, password) {
    const response = await axios.post(`${this.baseUrl}/api/auth/login`, {
      email,
      password
    }, {
      headers: {
        'x-tenant-id': this.tenantId,
        'Content-Type': 'application/json'
      }
    });

    this.accessToken = response.data.token;
    return response.data;
  }

  async createTicket(ticketData) {
    const response = await axios.post(`${this.baseUrl}/api/tickets`, ticketData, {
      headers: {
        'Authorization': `Bearer ${this.accessToken}`,
        'x-tenant-id': this.tenantId,
        'Content-Type': 'application/json'
      }
    });

    return response.data;
  }

  async getTickets(filters = {}) {
    const params = new URLSearchParams(filters);
    const response = await axios.get(`${this.baseUrl}/api/tickets?${params}`, {
      headers: {
        'Authorization': `Bearer ${this.accessToken}`,
        'x-tenant-id': this.tenantId
      }
    });

    return response.data;
  }
}

// Usage
const client = new FlowTicketClient('your-api-key', 'your-tenant-id');

(async () => {
  // Login
  await client.login('user@example.com', 'password');

  // Create ticket
  const ticket = await client.createTicket({
    title: 'API Integration Test',
    description: 'Testing the FlowTicket API',
    priority: 'medium'
  });

  console.log('Created ticket:', ticket.id);

  // List tickets
  const tickets = await client.getTickets({
    status: 'open',
    limit: 10
  });

  console.log('Open tickets:', tickets.tickets.length);
})();
```

### Python

```python
import requests
from typing import Optional, Dict, Any

class FlowTicketClient:
    def __init__(self, tenant_id: str, base_url: str = 'https://api.flowticket.com'):
        self.tenant_id = tenant_id
        self.base_url = base_url
        self.access_token: Optional[str] = None

    def login(self, email: str, password: str) -> Dict[str, Any]:
        response = requests.post(
            f'{self.base_url}/api/auth/login',
            json={'email': email, 'password': password},
            headers={'x-tenant-id': self.tenant_id}
        )
        response.raise_for_status()
        
        data = response.json()
        self.access_token = data['token']
        return data

    def create_ticket(self, ticket_data: Dict[str, Any]) -> Dict[str, Any]:
        response = requests.post(
            f'{self.base_url}/api/tickets',
            json=ticket_data,
            headers={
                'Authorization': f'Bearer {self.access_token}',
                'x-tenant-id': self.tenant_id
            }
        )
        response.raise_for_status()
        return response.json()

    def get_tickets(self, **filters) -> Dict[str, Any]:
        response = requests.get(
            f'{self.base_url}/api/tickets',
            params=filters,
            headers={
                'Authorization': f'Bearer {self.access_token}',
                'x-tenant-id': self.tenant_id
            }
        )
        response.raise_for_status()
        return response.json()

# Usage
client = FlowTicketClient(tenant_id='your-tenant-id')

# Login
client.login('user@example.com', 'password')

# Create ticket
ticket = client.create_ticket({
    'title': 'API Integration Test',
    'description': 'Testing the FlowTicket API',
    'priority': 'medium'
})

print(f'Created ticket: {ticket["id"]}')

# List tickets
tickets = client.get_tickets(status='open', limit=10)
print(f'Open tickets: {len(tickets["tickets"])}')
```

### cURL

```bash
# Login
TOKEN=$(curl -s -X POST https://api.flowticket.com/api/auth/login \
  -H "Content-Type: application/json" \
  -H "x-tenant-id: your-tenant-id" \
  -d '{"email":"user@example.com","password":"password"}' \
  | jq -r '.token')

# Create ticket
curl -X POST https://api.flowticket.com/api/tickets \
  -H "Authorization: Bearer $TOKEN" \
  -H "x-tenant-id: your-tenant-id" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "API Integration Test",
    "description": "Testing the FlowTicket API",
    "priority": "medium"
  }'

# List tickets
curl -X GET "https://api.flowticket.com/api/tickets?status=open&limit=10" \
  -H "Authorization: Bearer $TOKEN" \
  -H "x-tenant-id: your-tenant-id"

# Search knowledge base
curl -X GET "https://api.flowticket.com/api/knowledge-base/search?q=password%20reset" \
  -H "Authorization: Bearer $TOKEN" \
  -H "x-tenant-id: your-tenant-id"
```

---

## ⚠️ Error Handling

FlowTicket uses standard HTTP status codes and returns detailed error messages.

### Status Codes

| Code | Description |
|------|-------------|
| 200 | OK - Request successful |
| 201 | Created - Resource created successfully |
| 204 | No Content - Request successful, no data returned |
| 400 | Bad Request - Invalid request data |
| 401 | Unauthorized - Missing or invalid authentication |
| 403 | Forbidden - Insufficient permissions |
| 404 | Not Found - Resource not found |
| 409 | Conflict - Resource already exists |
| 422 | Unprocessable Entity - Validation error |
| 429 | Too Many Requests - Rate limit exceeded |
| 500 | Internal Server Error - Server error |
| 503 | Service Unavailable - Service temporarily unavailable |

### Error Response Format

```json
{
  "error": "Validation Error",
  "message": "Invalid request data",
  "details": [
    {
      "field": "email",
      "message": "Email is required"
    },
    {
      "field": "password",
      "message": "Password must be at least 8 characters"
    }
  ],
  "timestamp": "2025-10-01T14:30:00Z",
  "path": "/api/auth/login"
}
```

### Retry Strategy

```javascript
async function makeRequestWithRetry(fn, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      // Don't retry on 4xx errors (except 429)
      if (error.response && error.response.status < 500 && error.response.status !== 429) {
        throw error;
      }

      // Last attempt, throw error
      if (attempt === maxRetries) {
        throw error;
      }

      // Calculate exponential backoff
      const delay = Math.min(1000 * Math.pow(2, attempt - 1), 30000);
      
      // Add jitter
      const jitter = Math.random() * 1000;
      
      console.log(`Retry attempt ${attempt}/${maxRetries} after ${delay + jitter}ms`);
      await new Promise(resolve => setTimeout(resolve, delay + jitter));
    }
  }
}

// Usage
const ticket = await makeRequestWithRetry(() => 
  client.createTicket({ title: 'Test', description: 'Test ticket' })
);
```

---

## 📖 API Reference

### Complete Service Documentation

- **Authentication Service** - [View Spec](./api/authentication-service-openapi.yaml)
- **Ticket Service** - [View Spec](./api/ticket-service-openapi.yaml)
- **Knowledge Base Service** - [View Spec](./api/knowledge-base-service-openapi.yaml)
- **AI Assistant Service** - [View Spec](./api/ai-assistant-service-openapi.yaml)
- **Analytics Service** - [View Spec](./api/analytics-service-openapi.yaml)

[View all 27 service specifications →](./api/)

### Interactive API Explorer

Try our interactive API explorer at:
- **Development**: http://localhost:3080/api-docs
- **Production**: https://docs.flowticket.com/api-explorer

### Postman Collection

Import our Postman collection for easy testing:

```bash
# Download collection
curl -o flowticket-api.json https://docs.flowticket.com/postman/flowticket-api.json

# Import into Postman
# File → Import → Upload flowticket-api.json
```

---

## 🤝 Support

Need help? We're here for you!

- **Documentation**: https://docs.flowticket.com
- **API Status**: https://status.flowticket.com
- **Support Email**: api-support@flowticket.com
- **Developer Forum**: https://community.flowticket.com
- **GitHub**: https://github.com/flowticket/api-examples

### API Changelog

Stay updated with API changes:
- **Changelog**: https://docs.flowticket.com/changelog
- **Breaking Changes**: https://docs.flowticket.com/breaking-changes
- **Deprecation Policy**: We provide 6 months notice for breaking changes

---

**Built with ❤️ by the FlowTicket Team**

*Last updated: October 1, 2025*
