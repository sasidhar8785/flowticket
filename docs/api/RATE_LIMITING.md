# FlowTicket Rate Limiting Guide

Complete guide to understanding and working with FlowTicket's rate limiting system.

## Table of Contents

- [Overview](#overview)
- [Rate Limits](#rate-limits)
- [Headers](#headers)
- [Handling Rate Limits](#handling-rate-limits)
- [Best Practices](#best-practices)
- [Enterprise Plans](#enterprise-plans)

---

## Overview

FlowTicket implements **per-tenant rate limiting** to ensure fair usage and system stability. Rate limits prevent abuse while allowing legitimate high-volume usage.

### Key Concepts

- **Per-Tenant** - Limits apply per tenant, not per user
- **Sliding Window** - Uses sliding window algorithm for accuracy
- **Burst Allowance** - Short bursts allowed within limits
- **Automatic Retry** - Clients should implement exponential backoff

---

## Rate Limits

### Default Limits (All Plans)

| Endpoint Category | Requests/Minute | Burst Size | Rate Limit Period |
|-------------------|-----------------|------------|-------------------|
| **Authentication** | 60 | 20 | 60 seconds |
| **Tickets (Read)** | 100 | 30 | 60 seconds |
| **Tickets (Write)** | 100 | 30 | 60 seconds |
| **Knowledge Base** | 100 | 30 | 60 seconds |
| **Analytics** | 60 | 15 | 60 seconds |
| **AI Services** | 60 | 10 | 60 seconds |
| **Webhooks** | 100 | 30 | 60 seconds |
| **Files Upload** | 30 | 10 | 60 seconds |
| **Search** | 120 | 40 | 60 seconds |
| **Reports** | 30 | 10 | 60 seconds |

### Endpoint-Specific Limits

#### Authentication Endpoints

| Endpoint | Method | Limit | Reason |
|----------|--------|-------|--------|
| `/api/auth/login` | POST | 10/min | Prevent brute force |
| `/api/auth/refresh` | POST | 60/min | Token refresh |
| `/api/auth/logout` | POST | 60/min | Standard rate |

#### AI Endpoints

| Endpoint | Method | Limit | Reason |
|----------|--------|-------|--------|
| `/api/ai/chat` | POST | 30/min | High compute cost |
| `/api/ai/classify-ticket` | POST | 60/min | ML inference |
| `/api/knowledge-base/semantic-search` | GET | 60/min | Pinecone API cost |

#### File Upload Endpoints

| Endpoint | Method | Limit | Reason |
|----------|--------|-------|--------|
| `/api/files/upload` | POST | 30/min | Bandwidth limit |
| `/api/files/:id/download` | GET | 100/min | Standard rate |

---

## Headers

Every API response includes rate limit information in headers:

### Response Headers

```http
HTTP/1.1 200 OK
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 87
X-RateLimit-Reset: 1696161600
X-RateLimit-Resource: tickets
```

#### Header Descriptions

| Header | Type | Description |
|--------|------|-------------|
| `X-RateLimit-Limit` | integer | Maximum requests allowed in period |
| `X-RateLimit-Remaining` | integer | Requests remaining in current period |
| `X-RateLimit-Reset` | integer | Unix timestamp when limit resets |
| `X-RateLimit-Resource` | string | Resource category (tickets, ai, analytics) |

### Rate Limit Exceeded Response

When rate limit is exceeded, you'll receive a `429 Too Many Requests` response:

```http
HTTP/1.1 429 Too Many Requests
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1696161600
X-RateLimit-Resource: tickets
Retry-After: 45

{
  "error": "Rate Limit Exceeded",
  "message": "Too many requests. Please try again later.",
  "retryAfter": 45,
  "limit": 100,
  "remaining": 0,
  "resetAt": "2025-10-01T15:00:00Z"
}
```

---

## Handling Rate Limits

### Check Headers Before Making Requests

```javascript
const axios = require('axios');

class RateLimitAwareClient {
  constructor(client) {
    this.client = client;
    this.rateLimits = {};
  }
  
  updateRateLimitInfo(resource, headers) {
    this.rateLimits[resource] = {
      limit: parseInt(headers['x-ratelimit-limit']),
      remaining: parseInt(headers['x-ratelimit-remaining']),
      reset: parseInt(headers['x-ratelimit-reset'])
    };
  }
  
  async request(config) {
    const resource = this.getResourceFromUrl(config.url);
    
    // Check if we're close to rate limit
    if (this.rateLimits[resource]) {
      const { remaining, reset } = this.rateLimits[resource];
      
      if (remaining <= 5) {
        const now = Math.floor(Date.now() / 1000);
        const waitTime = Math.max(0, reset - now);
        
        if (waitTime > 0) {
          console.log(`Rate limit low (${remaining} remaining). Waiting ${waitTime}s...`);
          await this.sleep(waitTime * 1000);
        }
      }
    }
    
    try {
      const response = await this.client.request(config);
      this.updateRateLimitInfo(resource, response.headers);
      return response;
    } catch (error) {
      if (error.response?.status === 429) {
        const retryAfter = error.response.data.retryAfter || 60;
        console.log(`Rate limit exceeded. Retrying after ${retryAfter}s...`);
        await this.sleep(retryAfter * 1000);
        return this.request(config);  // Retry
      }
      throw error;
    }
  }
  
  getResourceFromUrl(url) {
    if (url.includes('/tickets')) return 'tickets';
    if (url.includes('/ai')) return 'ai';
    if (url.includes('/analytics')) return 'analytics';
    if (url.includes('/knowledge-base')) return 'knowledge-base';
    return 'default';
  }
  
  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Usage
const client = new RateLimitAwareClient(axios);

const response = await client.request({
  method: 'GET',
  url: 'https://api.flowticket.com/api/tickets'
});
```

### Exponential Backoff

```javascript
async function requestWithBackoff(fn, maxRetries = 3) {
  let retries = 0;
  
  while (retries <= maxRetries) {
    try {
      return await fn();
    } catch (error) {
      if (error.response?.status !== 429) {
        throw error;  // Not a rate limit error
      }
      
      if (retries === maxRetries) {
        throw error;  // Max retries reached
      }
      
      // Get retry delay
      const retryAfter = error.response.headers['retry-after'] || 
                        error.response.data.retryAfter ||
                        Math.pow(2, retries) * 1000;
      
      console.log(`Rate limit hit. Retry ${retries + 1}/${maxRetries} after ${retryAfter}s`);
      await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
      
      retries++;
    }
  }
}

// Usage
const tickets = await requestWithBackoff(() => 
  axios.get('https://api.flowticket.com/api/tickets')
);
```

### Python Implementation

```python
import time
import requests
from typing import Optional, Dict, Any

class RateLimitHandler:
    def __init__(self):
        self.rate_limits: Dict[str, Dict[str, int]] = {}
    
    def update_rate_limit(self, resource: str, headers: Dict[str, str]):
        """Update rate limit info from response headers"""
        self.rate_limits[resource] = {
            'limit': int(headers.get('X-RateLimit-Limit', 100)),
            'remaining': int(headers.get('X-RateLimit-Remaining', 100)),
            'reset': int(headers.get('X-RateLimit-Reset', 0))
        }
    
    def should_wait(self, resource: str) -> Optional[int]:
        """Check if we should wait before making request"""
        if resource not in self.rate_limits:
            return None
        
        info = self.rate_limits[resource]
        
        # If low on remaining requests
        if info['remaining'] <= 5:
            now = int(time.time())
            wait_time = max(0, info['reset'] - now)
            
            if wait_time > 0:
                return wait_time
        
        return None
    
    def request_with_retry(
        self,
        fn,
        resource: str,
        max_retries: int = 3
    ) -> Any:
        """Make request with automatic retry on rate limit"""
        
        # Check if we should wait
        wait_time = self.should_wait(resource)
        if wait_time:
            print(f'Rate limit low. Waiting {wait_time}s...')
            time.sleep(wait_time)
        
        retries = 0
        
        while retries <= max_retries:
            try:
                response = fn()
                self.update_rate_limit(resource, response.headers)
                return response
                
            except requests.exceptions.HTTPError as e:
                if e.response.status_code != 429:
                    raise  # Not a rate limit error
                
                if retries == max_retries:
                    raise  # Max retries reached
                
                # Get retry delay
                retry_after = int(e.response.headers.get('Retry-After', 60))
                print(f'Rate limit exceeded. Retry {retries + 1}/{max_retries} after {retry_after}s')
                time.sleep(retry_after)
                
                retries += 1
        
        return None

# Usage
handler = RateLimitHandler()

response = handler.request_with_retry(
    lambda: requests.get('https://api.flowticket.com/api/tickets'),
    resource='tickets',
    max_retries=3
)
```

---

## Best Practices

### 1. Cache Responses

Reduce API calls by caching responses:

```javascript
const NodeCache = require('node-cache');
const cache = new NodeCache({ stdTTL: 300 });  // 5 min TTL

async function getTicket(ticketId) {
  const cacheKey = `ticket:${ticketId}`;
  
  // Check cache first
  const cached = cache.get(cacheKey);
  if (cached) {
    console.log('✅ Cache hit');
    return cached;
  }
  
  // Fetch from API
  const ticket = await client.getTicket(ticketId);
  cache.set(cacheKey, ticket);
  
  return ticket;
}
```

### 2. Use Webhooks Instead of Polling

Instead of polling for updates:

```javascript
// ❌ Bad: Polling every 10 seconds
setInterval(async () => {
  const tickets = await client.getTickets({ status: 'open' });
  // Process tickets...
}, 10000);  // 6 requests/min just for polling!
```

Use webhooks:

```javascript
// ✅ Good: Receive updates via webhooks
app.post('/webhooks/flowticket', (req, res) => {
  const { event, data } = req.body;
  
  if (event === 'ticket.updated') {
    processTicket(data.ticket);
  }
  
  res.status(200).json({ received: true });
});
```

### 3. Batch Operations

Instead of multiple individual requests:

```javascript
// ❌ Bad: 100 individual requests
for (const ticketId of ticketIds) {
  await client.updateTicket(ticketId, { status: 'resolved' });
}
```

Use bulk endpoints:

```javascript
// ✅ Good: Single batch request
await client.bulkUpdateTickets(ticketIds, { status: 'resolved' });
```

### 4. Respect Rate Limit Headers

```javascript
// Monitor rate limit headers
axios.interceptors.response.use(
  (response) => {
    const remaining = response.headers['x-ratelimit-remaining'];
    const limit = response.headers['x-ratelimit-limit'];
    
    const percentageUsed = ((limit - remaining) / limit) * 100;
    
    if (percentageUsed > 80) {
      console.warn(`⚠️ Rate limit usage: ${percentageUsed.toFixed(1)}%`);
    }
    
    return response;
  },
  (error) => {
    return Promise.reject(error);
  }
);
```

### 5. Implement Request Queuing

```javascript
const Queue = require('bull');

const apiQueue = new Queue('api-requests', {
  redis: { host: 'localhost', port: 6379 }
});

// Configure queue to respect rate limits
apiQueue.process(async (job) => {
  const { method, endpoint, data } = job.data;
  
  return await client.request({
    method,
    url: endpoint,
    data
  });
});

// Add rate limiting
apiQueue.on('completed', () => {
  // Wait 600ms between requests (100 req/min = 1 req/600ms)
  setTimeout(() => {}, 600);
});

// Usage
apiQueue.add({
  method: 'POST',
  endpoint: '/api/tickets',
  data: { title: 'Test', description: 'Test ticket' }
});
```

### 6. Monitor Usage

```javascript
class RateLimitMonitor {
  constructor() {
    this.metrics = {
      totalRequests: 0,
      rateLimitHits: 0,
      avgRemaining: []
    };
  }
  
  recordRequest(headers) {
    this.metrics.totalRequests++;
    
    const remaining = parseInt(headers['x-ratelimit-remaining']);
    if (remaining !== undefined) {
      this.metrics.avgRemaining.push(remaining);
    }
  }
  
  recordRateLimitHit() {
    this.metrics.rateLimitHits++;
  }
  
  getStats() {
    const avg = this.metrics.avgRemaining.reduce((a, b) => a + b, 0) / 
                this.metrics.avgRemaining.length;
    
    return {
      totalRequests: this.metrics.totalRequests,
      rateLimitHits: this.metrics.rateLimitHits,
      rateLimitHitRate: (this.metrics.rateLimitHits / this.metrics.totalRequests * 100).toFixed(2) + '%',
      avgRemainingRequests: Math.round(avg)
    };
  }
}

const monitor = new RateLimitMonitor();

// Log stats every hour
setInterval(() => {
  console.log('Rate Limit Stats:', monitor.getStats());
}, 3600000);
```

---

## Enterprise Plans

### Increased Limits

Enterprise plans offer higher rate limits:

| Plan | Multiplier | Example (Tickets) |
|------|-----------|-------------------|
| **Free** | 1x | 100 req/min |
| **Pro** | 2x | 200 req/min |
| **Business** | 5x | 500 req/min |
| **Enterprise** | 10x+ | 1,000+ req/min |

### Custom Limits

Enterprise customers can request custom rate limits for specific use cases:

- **High-volume integrations** - Up to 10,000 req/min
- **Real-time analytics** - Unlimited read access
- **Batch processing** - Dedicated batch endpoints
- **AI services** - Increased AI API limits

Contact sales@flowticket.com for custom rate limits.

### Dedicated Infrastructure

Enterprise plans include:
- **Dedicated API servers** - No shared rate limits
- **Priority support** - 24/7 support for rate limit issues
- **Custom SLA** - 99.99% uptime guarantee
- **Monitoring dashboard** - Real-time usage analytics

---

## Troubleshooting

### Common Issues

#### Issue: Hitting Rate Limits Frequently

**Solutions:**
1. Implement caching to reduce duplicate requests
2. Use webhooks instead of polling
3. Batch operations when possible
4. Upgrade to higher tier plan
5. Request custom rate limits (Enterprise)

#### Issue: Rate Limit Headers Missing

**Cause:** Using old API version

**Solution:** Update to latest API version (v1):
```javascript
axios.defaults.headers.common['X-API-Version'] = 'v1';
```

#### Issue: Inconsistent Rate Limits

**Cause:** Multiple services using same tenant

**Solution:** 
- Coordinate rate limit usage across services
- Implement centralized rate limit tracking
- Use separate tenants for different services

#### Issue: Burst Traffic Causes 429s

**Solution:**
- Implement request queue with rate limiting
- Use exponential backoff
- Spread requests over time

---

## Rate Limit Testing

### Test Your Implementation

```javascript
// Intentionally hit rate limit to test handling
async function testRateLimitHandling() {
  console.log('Testing rate limit handling...');
  
  const requests = [];
  
  // Send 150 requests (exceeds 100/min limit)
  for (let i = 0; i < 150; i++) {
    requests.push(
      client.getTickets({ limit: 1 })
        .then(() => console.log(`✅ Request ${i + 1} succeeded`))
        .catch((error) => {
          if (error.response?.status === 429) {
            console.log(`⚠️ Request ${i + 1} rate limited`);
          } else {
            console.log(`❌ Request ${i + 1} failed: ${error.message}`);
          }
        })
    );
  }
  
  await Promise.allSettled(requests);
  console.log('Test complete');
}

// Run test
testRateLimitHandling();
```

### Monitor Rate Limit Usage

```bash
# Check current rate limit status
curl -H "Authorization: Bearer $TOKEN" \
     -H "x-tenant-id: $TENANT_ID" \
     https://api.flowticket.com/api/rate-limits/status

# Response:
{
  "tickets": {
    "limit": 100,
    "remaining": 87,
    "resetAt": "2025-10-01T15:00:00Z",
    "percentUsed": 13
  },
  "ai": {
    "limit": 60,
    "remaining": 45,
    "resetAt": "2025-10-01T15:00:00Z",
    "percentUsed": 25
  }
}
```

---

## API Endpoints

### Get Rate Limit Status

**GET** `/api/rate-limits/status`

Get current rate limit status for all resources.

**Response:**
```json
{
  "resources": {
    "tickets": {
      "limit": 100,
      "remaining": 87,
      "resetAt": "2025-10-01T15:00:00Z",
      "percentUsed": 13
    },
    "ai": {
      "limit": 60,
      "remaining": 45,
      "resetAt": "2025-10-01T15:00:00Z",
      "percentUsed": 25
    }
  },
  "tenant": {
    "id": "tenant-abc",
    "plan": "pro",
    "limits": {
      "multiplier": 2
    }
  }
}
```

---

## Support

### Rate Limit Issues

If you experience rate limit issues:

1. **Check dashboard** - https://app.flowticket.com/settings/api
2. **Review usage** - Analyze which endpoints hit limits
3. **Optimize code** - Implement caching, webhooks, batching
4. **Upgrade plan** - Consider higher tier for increased limits
5. **Contact support** - api-support@flowticket.com

### Request Limit Increase

Enterprise customers can request custom limits:

**Email:** enterprise-sales@flowticket.com

**Include:**
- Current plan and tenant ID
- Use case description
- Expected request volume
- Peak usage patterns
- Business justification

---

**Related Documentation:**
- [API Developer Guide](./API_DEVELOPER_GUIDE.md)
- [Integration Tutorials](./INTEGRATION_TUTORIALS.md)
- [Webhooks Guide](./WEBHOOKS.md)
- [Best Practices](./BEST_PRACTICES.md)

**Support:**
- API Status: https://status.flowticket.com
- Documentation: https://docs.flowticket.com
- Community: https://community.flowticket.com
- Email: api-support@flowticket.com
