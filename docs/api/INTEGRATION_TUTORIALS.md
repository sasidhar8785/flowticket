# FlowTicket API Integration Tutorials

Complete code examples for integrating with FlowTicket in multiple programming languages.

## Table of Contents

- [Node.js Integration](#nodejs-integration)
- [Error Handling](#error-handling)
- [Authentication Management](#authentication-management)
- [Advanced Patterns](#advanced-patterns)

---

## Node.js Integration

### Installation

```bash
npm install axios
```

### Basic Setup

```javascript
// flowticket-client.js
const axios = require('axios');

class FlowTicketClient {
  constructor(config) {
    this.baseUrl = config.baseUrl || 'https://api.flowticket.com';
    this.tenantId = config.tenantId;
    this.email = config.email;
    this.password = config.password;
    
    this.accessToken = null;
    this.refreshToken = null;
    this.tokenExpiresAt = null;
    
    // Create axios instance with defaults
    this.client = axios.create({
      baseURL: this.baseUrl,
      headers: {
        'x-tenant-id': this.tenantId,
        'Content-Type': 'application/json'
      }
    });
    
    // Add request interceptor for auth
    this.client.interceptors.request.use(
      async (config) => {
        // Skip auth for login endpoint
        if (config.url.includes('/auth/login')) {
          return config;
        }
        
        // Refresh token if expired
        if (this.isTokenExpired()) {
          await this.refreshAccessToken();
        }
        
        // Add access token
        if (this.accessToken) {
          config.headers.Authorization = `Bearer ${this.accessToken}`;
        }
        
        return config;
      },
      (error) => Promise.reject(error)
    );
    
    // Add response interceptor for error handling
    this.client.interceptors.response.use(
      (response) => response,
      async (error) => {
        const originalRequest = error.config;
        
        // Retry on 401 (token expired)
        if (error.response?.status === 401 && !originalRequest._retry) {
          originalRequest._retry = true;
          
          try {
            await this.refreshAccessToken();
            originalRequest.headers.Authorization = `Bearer ${this.accessToken}`;
            return this.client(originalRequest);
          } catch (refreshError) {
            // Refresh failed, re-login
            await this.login();
            originalRequest.headers.Authorization = `Bearer ${this.accessToken}`;
            return this.client(originalRequest);
          }
        }
        
        // Retry on 429 (rate limit) with exponential backoff
        if (error.response?.status === 429 && !originalRequest._retryCount) {
          originalRequest._retryCount = 0;
        }
        
        if (error.response?.status === 429 && originalRequest._retryCount < 3) {
          originalRequest._retryCount++;
          
          const retryAfter = error.response.headers['retry-after'] || 
                            error.response.data.retryAfter || 
                            Math.pow(2, originalRequest._retryCount) * 1000;
          
          await this.sleep(retryAfter);
          return this.client(originalRequest);
        }
        
        return Promise.reject(error);
      }
    );
  }
  
  isTokenExpired() {
    if (!this.tokenExpiresAt) return true;
    // Refresh 5 minutes before expiry
    return Date.now() >= this.tokenExpiresAt - 300000;
  }
  
  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
  
  async login() {
    const response = await this.client.post('/api/auth/login', {
      email: this.email,
      password: this.password
    });
    
    this.accessToken = response.data.token;
    this.refreshToken = response.data.refreshToken;
    this.tokenExpiresAt = Date.now() + (response.data.expiresIn * 1000);
    
    return response.data;
  }
  
  async refreshAccessToken() {
    if (!this.refreshToken) {
      throw new Error('No refresh token available');
    }
    
    const response = await this.client.post('/api/auth/refresh', {
      refreshToken: this.refreshToken
    });
    
    this.accessToken = response.data.token;
    this.refreshToken = response.data.refreshToken;
    this.tokenExpiresAt = Date.now() + (response.data.expiresIn * 1000);
    
    return response.data;
  }
  
  async logout() {
    await this.client.post('/api/auth/logout');
    this.accessToken = null;
    this.refreshToken = null;
    this.tokenExpiresAt = null;
  }
  
  // Ticket methods
  async createTicket(ticketData) {
    const response = await this.client.post('/api/tickets', ticketData);
    return response.data;
  }
  
  async getTickets(filters = {}) {
    const response = await this.client.get('/api/tickets', { params: filters });
    return response.data;
  }
  
  async getTicket(ticketId) {
    const response = await this.client.get(`/api/tickets/${ticketId}`);
    return response.data;
  }
  
  async updateTicket(ticketId, updates) {
    const response = await this.client.patch(`/api/tickets/${ticketId}`, updates);
    return response.data;
  }
  
  async deleteTicket(ticketId) {
    await this.client.delete(`/api/tickets/${ticketId}`);
  }
  
  async addComment(ticketId, content, internal = false) {
    const response = await this.client.post(`/api/tickets/${ticketId}/comments`, {
      content,
      internal
    });
    return response.data;
  }
  
  // Knowledge Base methods
  async searchArticles(query, options = {}) {
    const response = await this.client.get('/api/knowledge-base/search', {
      params: { q: query, ...options }
    });
    return response.data;
  }
  
  async getArticle(articleId) {
    const response = await this.client.get(`/api/knowledge-base/articles/${articleId}`);
    return response.data;
  }
  
  async semanticSearch(query, options = {}) {
    const response = await this.client.get('/api/knowledge-base/semantic-search', {
      params: { q: query, ...options }
    });
    return response.data;
  }
  
  // AI Assistant methods
  async chat(message, context = []) {
    const response = await this.client.post('/api/ai/chat', {
      message,
      context
    });
    return response.data;
  }
  
  async classifyTicket(title, description) {
    const response = await this.client.post('/api/ai/classify-ticket', {
      title,
      description
    });
    return response.data;
  }
  
  // Analytics methods
  async getOverview(range = '7d') {
    const response = await this.client.get('/api/analytics/overview', {
      params: { range }
    });
    return response.data;
  }
  
  async getTicketAnalytics(filters = {}) {
    const response = await this.client.get('/api/analytics/tickets', {
      params: filters
    });
    return response.data;
  }
}

module.exports = FlowTicketClient;
```

### Usage Examples

```javascript
const FlowTicketClient = require('./flowticket-client');

async function main() {
  // Initialize client
  const client = new FlowTicketClient({
    baseUrl: 'https://api.flowticket.com',
    tenantId: 'your-tenant-id',
    email: 'user@example.com',
    password: 'your-password'
  });
  
  try {
    // Login (automatic)
    await client.login();
    console.log('✅ Logged in successfully');
    
    // Create a ticket
    const ticket = await client.createTicket({
      title: 'Dashboard not loading',
      description: 'When I try to access the analytics dashboard, I get a blank page.',
      priority: 'high',
      category: 'technical-issue',
      tags: ['dashboard', 'analytics']
    });
    console.log(`✅ Created ticket #${ticket.id}`);
    
    // Add a comment
    const comment = await client.addComment(
      ticket.id,
      'I've checked the console and see a 500 error. Screenshot attached.',
      false
    );
    console.log(`✅ Added comment #${comment.id}`);
    
    // Update ticket status
    await client.updateTicket(ticket.id, {
      status: 'in-progress',
      priority: 'urgent'
    });
    console.log('✅ Updated ticket status');
    
    // Search knowledge base
    const articles = await client.searchArticles('dashboard error', {
      category: 'troubleshooting',
      limit: 5
    });
    console.log(`✅ Found ${articles.articles.length} relevant articles`);
    
    // Use AI classification
    const classification = await client.classifyTicket(
      'Cannot login to my account',
      'I forgot my password and the reset link is not working'
    );
    console.log(`✅ AI classification: ${classification.category} (${classification.priority})`);
    
    // Get analytics overview
    const overview = await client.getOverview('30d');
    console.log(`✅ Total tickets (30d): ${overview.totalTickets}`);
    console.log(`   SLA compliance: ${overview.slaCompliance}%`);
    
    // List all open tickets
    const openTickets = await client.getTickets({
      status: 'open',
      sortBy: 'createdAt',
      sortOrder: 'desc',
      limit: 50
    });
    console.log(`✅ Open tickets: ${openTickets.tickets.length}`);
    
    // Logout
    await client.logout();
    console.log('✅ Logged out successfully');
    
  } catch (error) {
    console.error('❌ Error:', error.message);
    
    if (error.response) {
      console.error('   Status:', error.response.status);
      console.error('   Data:', error.response.data);
    }
  }
}

main();
```

---

## Error Handling

### Comprehensive Error Handler

```javascript
class FlowTicketError extends Error {
  constructor(message, statusCode, details) {
    super(message);
    this.name = 'FlowTicketError';
    this.statusCode = statusCode;
    this.details = details;
  }
  
  static fromResponse(error) {
    if (!error.response) {
      return new FlowTicketError('Network error', 0, { originalError: error.message });
    }
    
    const { status, data } = error.response;
    const message = data.message || data.error || 'Unknown error';
    const details = data.details || {};
    
    return new FlowTicketError(message, status, details);
  }
  
  isAuthError() {
    return this.statusCode === 401 || this.statusCode === 403;
  }
  
  isValidationError() {
    return this.statusCode === 422;
  }
  
  isRateLimitError() {
    return this.statusCode === 429;
  }
  
  isServerError() {
    return this.statusCode >= 500;
  }
}

// Usage
try {
  await client.createTicket(ticketData);
} catch (error) {
  const flowError = FlowTicketError.fromResponse(error);
  
  if (flowError.isValidationError()) {
    console.error('Validation failed:');
    flowError.details.forEach(detail => {
      console.error(`  - ${detail.field}: ${detail.message}`);
    });
  } else if (flowError.isRateLimitError()) {
    const retryAfter = flowError.details.retryAfter || 60;
    console.error(`Rate limit exceeded. Retry after ${retryAfter} seconds.`);
  } else if (flowError.isServerError()) {
    console.error('Server error. Please try again later.');
  } else {
    console.error(`Error: ${flowError.message}`);
  }
}
```

### Retry Logic with Exponential Backoff

```javascript
async function retryWithBackoff(fn, options = {}) {
  const {
    maxRetries = 3,
    initialDelay = 1000,
    maxDelay = 30000,
    factor = 2,
    jitter = true
  } = options;
  
  let lastError;
  
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      
      const flowError = FlowTicketError.fromResponse(error);
      
      // Don't retry on client errors (except rate limit)
      if (flowError.statusCode >= 400 && 
          flowError.statusCode < 500 && 
          flowError.statusCode !== 429) {
        throw flowError;
      }
      
      // Last attempt, throw error
      if (attempt === maxRetries) {
        throw flowError;
      }
      
      // Calculate delay
      let delay = Math.min(initialDelay * Math.pow(factor, attempt), maxDelay);
      
      // Add jitter
      if (jitter) {
        delay = delay * (0.5 + Math.random() * 0.5);
      }
      
      console.log(`Retry attempt ${attempt + 1}/${maxRetries} after ${Math.round(delay)}ms`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  
  throw lastError;
}

// Usage
const ticket = await retryWithBackoff(() => 
  client.createTicket({
    title: 'Test ticket',
    description: 'This will be created with retry logic'
  }),
  {
    maxRetries: 5,
    initialDelay: 1000,
    maxDelay: 30000,
    factor: 2,
    jitter: true
  }
);
```

---

## Authentication Management

### Token Storage

```javascript
const fs = require('fs').promises;
const path = require('path');

class TokenManager {
  constructor(tokenPath = './.flowticket-tokens.json') {
    this.tokenPath = tokenPath;
  }
  
  async save(tokens) {
    await fs.writeFile(
      this.tokenPath,
      JSON.stringify(tokens, null, 2),
      { mode: 0o600 } // Secure file permissions
    );
  }
  
  async load() {
    try {
      const data = await fs.readFile(this.tokenPath, 'utf8');
      return JSON.parse(data);
    } catch (error) {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }
  
  async clear() {
    try {
      await fs.unlink(this.tokenPath);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
  }
}

// Integrate with FlowTicketClient
class PersistentFlowTicketClient extends FlowTicketClient {
  constructor(config) {
    super(config);
    this.tokenManager = new TokenManager(config.tokenPath);
  }
  
  async login() {
    // Try to load saved tokens
    const savedTokens = await this.tokenManager.load();
    
    if (savedTokens && !this.isTokenExpired(savedTokens.tokenExpiresAt)) {
      this.accessToken = savedTokens.accessToken;
      this.refreshToken = savedTokens.refreshToken;
      this.tokenExpiresAt = savedTokens.tokenExpiresAt;
      console.log('✅ Loaded saved tokens');
      return;
    }
    
    // Perform fresh login
    const result = await super.login();
    
    // Save tokens
    await this.tokenManager.save({
      accessToken: this.accessToken,
      refreshToken: this.refreshToken,
      tokenExpiresAt: this.tokenExpiresAt
    });
    
    return result;
  }
  
  async refreshAccessToken() {
    const result = await super.refreshAccessToken();
    
    // Save new tokens
    await this.tokenManager.save({
      accessToken: this.accessToken,
      refreshToken: this.refreshToken,
      tokenExpiresAt: this.tokenExpiresAt
    });
    
    return result;
  }
  
  async logout() {
    await super.logout();
    await this.tokenManager.clear();
  }
}
```

---

## Advanced Patterns

### Webhook Server (Express)

```javascript
const express = require('express');
const crypto = require('crypto');

const app = express();
app.use(express.json());

// Webhook secret (get from FlowTicket settings)
const WEBHOOK_SECRET = process.env.FLOWTICKET_WEBHOOK_SECRET;

function verifyWebhookSignature(payload, signature) {
  const hmac = crypto.createHmac('sha256', WEBHOOK_SECRET);
  const digest = 'sha256=' + hmac.update(JSON.stringify(payload)).digest('hex');
  
  return crypto.timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(digest)
  );
}

app.post('/webhooks/flowticket', (req, res) => {
  const signature = req.headers['x-flowticket-signature'];
  
  // Verify signature
  if (!verifyWebhookSignature(req.body, signature)) {
    return res.status(401).json({ error: 'Invalid signature' });
  }
  
  const { event, data, timestamp } = req.body;
  
  console.log(`Received webhook: ${event} at ${timestamp}`);
  
  // Handle different event types
  switch (event) {
    case 'ticket.created':
      handleTicketCreated(data.ticket);
      break;
      
    case 'ticket.updated':
      handleTicketUpdated(data.ticket, data.changes);
      break;
      
    case 'ticket.resolved':
      handleTicketResolved(data.ticket);
      break;
      
    case 'comment.created':
      handleCommentCreated(data.comment);
      break;
      
    default:
      console.log(`Unknown event type: ${event}`);
  }
  
  // Always respond quickly (200 OK)
  res.status(200).json({ received: true });
});

async function handleTicketCreated(ticket) {
  console.log(`New ticket #${ticket.id}: ${ticket.title}`);
  
  // Auto-classify with AI
  const classification = await client.classifyTicket(ticket.title, ticket.description);
  
  // Update ticket with classification
  await client.updateTicket(ticket.id, {
    category: classification.category,
    priority: classification.priority
  });
  
  // Assign to suggested agent
  if (classification.suggestedAssignee) {
    await client.updateTicket(ticket.id, {
      assigneeId: classification.suggestedAssignee.id
    });
  }
}

async function handleTicketUpdated(ticket, changes) {
  console.log(`Ticket #${ticket.id} updated`);
  
  // Check if status changed to resolved
  if (changes.status?.to === 'resolved') {
    // Send satisfaction survey
    await sendSatisfactionSurvey(ticket);
  }
}

app.listen(3000, () => {
  console.log('Webhook server listening on port 3000');
});
```

### Bulk Operations

```javascript
async function bulkCreateTickets(ticketsData, concurrency = 5) {
  const results = [];
  const errors = [];
  
  // Process in batches to respect rate limits
  for (let i = 0; i < ticketsData.length; i += concurrency) {
    const batch = ticketsData.slice(i, i + concurrency);
    
    const batchResults = await Promise.allSettled(
      batch.map(data => client.createTicket(data))
    );
    
    batchResults.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        results.push(result.value);
      } else {
        errors.push({
          ticket: batch[index],
          error: result.reason
        });
      }
    });
    
    // Rate limit buffer
    if (i + concurrency < ticketsData.length) {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  
  return { results, errors };
}

// Usage
const ticketsToCreate = [
  { title: 'Ticket 1', description: 'Description 1', priority: 'low' },
  { title: 'Ticket 2', description: 'Description 2', priority: 'medium' },
  { title: 'Ticket 3', description: 'Description 3', priority: 'high' },
  // ... 100 more tickets
];

const { results, errors } = await bulkCreateTickets(ticketsToCreate, 10);
console.log(`✅ Created ${results.length} tickets`);
console.log(`❌ Failed ${errors.length} tickets`);
```

### Pagination Helper

```javascript
async function* fetchAllTickets(filters = {}) {
  let page = 1;
  let hasMore = true;
  
  while (hasMore) {
    const response = await client.getTickets({
      ...filters,
      page,
      limit: 100
    });
    
    yield* response.tickets;
    
    hasMore = page < response.pagination.totalPages;
    page++;
  }
}

// Usage: iterate through all tickets
for await (const ticket of fetchAllTickets({ status: 'open' })) {
  console.log(`Processing ticket #${ticket.id}`);
  // Process ticket...
}
```

### Caching Layer

```javascript
const NodeCache = require('node-cache');

class CachedFlowTicketClient extends FlowTicketClient {
  constructor(config) {
    super(config);
    this.cache = new NodeCache({
      stdTTL: 300, // 5 minutes default TTL
      checkperiod: 60
    });
  }
  
  async getTicket(ticketId, useCache = true) {
    const cacheKey = `ticket:${ticketId}`;
    
    if (useCache) {
      const cached = this.cache.get(cacheKey);
      if (cached) {
        console.log(`✅ Cache hit: ticket ${ticketId}`);
        return cached;
      }
    }
    
    const ticket = await super.getTicket(ticketId);
    this.cache.set(cacheKey, ticket);
    
    return ticket;
  }
  
  async updateTicket(ticketId, updates) {
    const result = await super.updateTicket(ticketId, updates);
    
    // Invalidate cache
    this.cache.del(`ticket:${ticketId}`);
    
    return result;
  }
}
```

---

## TypeScript Support

```typescript
// types.ts
export interface FlowTicketConfig {
  baseUrl?: string;
  tenantId: string;
  email: string;
  password: string;
}

export interface Ticket {
  id: number;
  title: string;
  description: string;
  status: 'open' | 'in-progress' | 'pending' | 'resolved' | 'closed';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  category: string;
  tags: string[];
  assigneeId: number | null;
  creatorId: number;
  tenantId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTicketData {
  title: string;
  description: string;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  category?: string;
  tags?: string[];
}

export interface TicketFilters {
  page?: number;
  limit?: number;
  status?: string;
  priority?: string;
  category?: string;
  search?: string;
  assigneeId?: number;
  creatorId?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface PaginatedResponse<T> {
  items: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
```

---

**Next Steps:**
- See [Python Integration Tutorial](./PYTHON_INTEGRATION_TUTORIAL.md)
- See [Webhook Documentation](./WEBHOOKS.md)
- See [Rate Limiting Guide](./RATE_LIMITING.md)

**Support:**
- API Reference: https://docs.flowticket.com/api
- Community: https://community.flowticket.com
- Email: api-support@flowticket.com
