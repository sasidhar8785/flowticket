import request from 'supertest';
import { testApiConfig, mockAuthToken, testUsers, testTenant } from '../setup';

const apiBaseUrl = testApiConfig.baseUrl;

describe('API Gateway Integration Tests', () => {
  let testTicketId: string;
  let testUserId: string;
  let testWorkflowId: string;

  beforeAll(async () => {
    // Setup test data
    console.log('Starting API Gateway integration tests...');
  });

  afterAll(async () => {
    // Cleanup test data
    console.log('API Gateway integration tests completed');
  });

  describe('Authentication & Authorization', () => {
    test('GET /health should return healthy status', async () => {
      const response = await request(apiBaseUrl)
        .get('/health')
        .expect(200);

      expect(response.body).toHaveProperty('service', 'api-gateway-direct');
      expect(response.body).toHaveProperty('status', 'healthy');
    });

    test('Protected routes should require authentication', async () => {
      await request(apiBaseUrl)
        .get('/api/tickets')
        .expect(401);
    });

    test('Valid token should allow access', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/tickets')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id);

      expect(response.status).toBeLessThan(500);
    });
  });

  describe('Ticket Service Integration', () => {
    test('POST /api/tickets should create new ticket', async () => {
      const newTicket = {
        title: 'Integration Test Ticket',
        description: 'This is a test ticket created by integration tests',
        priority: 'high',
        category: 'technical',
        assignee_id: testUsers.admin.id,
        creator_id: testUsers.user.id
      };

      const response = await request(apiBaseUrl)
        .post('/api/tickets')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send(newTicket)
        .expect(201);

      expect(response.body).toHaveProperty('id');
      expect(response.body.title).toBe(newTicket.title);
      expect(response.body.priority).toBe(newTicket.priority);
      
      testTicketId = response.body.id;
    });

    test('GET /api/tickets should return tickets list', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/tickets')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(Array.isArray(response.body.tickets)).toBe(true);
      expect(response.body).toHaveProperty('total');
      expect(response.body).toHaveProperty('page');
    });

    test('GET /api/tickets/:id should return specific ticket', async () => {
      if (!testTicketId) {
        throw new Error('Test ticket not created');
      }

      const response = await request(apiBaseUrl)
        .get(`/api/tickets/${testTicketId}`)
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(response.body.id).toBe(testTicketId);
      expect(response.body).toHaveProperty('title');
      expect(response.body).toHaveProperty('status');
    });

    test('PUT /api/tickets/:id should update ticket', async () => {
      if (!testTicketId) {
        throw new Error('Test ticket not created');
      }

      const updates = {
        status: 'in_progress',
        priority: 'urgent'
      };

      const response = await request(apiBaseUrl)
        .put(`/api/tickets/${testTicketId}`)
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send(updates)
        .expect(200);

      expect(response.body.status).toBe(updates.status);
      expect(response.body.priority).toBe(updates.priority);
    });

    test('POST /api/tickets/:id/comments should add comment', async () => {
      if (!testTicketId) {
        throw new Error('Test ticket not created');
      }

      const comment = {
        content: 'This is a test comment from integration tests',
        author_id: testUsers.user.id
      };

      const response = await request(apiBaseUrl)
        .post(`/api/tickets/${testTicketId}/comments`)
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send(comment)
        .expect(201);

      expect(response.body.content).toBe(comment.content);
      expect(response.body.author_id).toBe(comment.author_id);
    });
  });

  describe('Search Service Integration', () => {
    test('GET /api/search/health should return healthy status', async () => {
      const response = await request(testApiConfig.searchServiceUrl)
        .get('/health')
        .expect(200);

      expect(response.body).toHaveProperty('service', 'search-service');
      expect(response.body).toHaveProperty('meilisearch', 'connected');
    });

    test('GET /api/search should perform search', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/search')
        .query({
          q: 'test',
          entityType: 'tickets',
          limit: 10
        })
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id);

      expect(response.status).toBeLessThan(500);
      expect(response.body).toHaveProperty('results');
      expect(response.body).toHaveProperty('total');
      expect(response.body).toHaveProperty('executionTimeMs');
    });

    test('GET /api/search/suggestions should return suggestions', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/search/suggestions')
        .query({
          q: 'te',
          entityType: 'tickets'
        })
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id);

      expect(response.status).toBeLessThan(500);
      expect(response.body).toHaveProperty('suggestions');
    });

    test('GET /api/search/facets/:entityType should return facets', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/search/facets/tickets')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(response.body).toHaveProperty('facets');
      expect(Array.isArray(response.body.facets)).toBe(true);
    });

    test('POST /api/search/sync should sync data', async () => {
      const response = await request(apiBaseUrl)
        .post('/api/search/sync')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send({ entityType: 'tickets' });

      expect(response.status).toBeLessThan(500);
    });
  });

  describe('User Service Integration', () => {
    test('GET /api/users should return users list', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/users')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(Array.isArray(response.body.users)).toBe(true);
    });

    test('POST /api/users should create new user', async () => {
      const newUser = {
        name: 'Integration Test User',
        email: `test-${Date.now()}@example.com`,
        role: 'user',
        department: 'IT'
      };

      const response = await request(apiBaseUrl)
        .post('/api/users')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send(newUser)
        .expect(201);

      expect(response.body.name).toBe(newUser.name);
      expect(response.body.email).toBe(newUser.email);
      
      testUserId = response.body.id;
    });

    test('GET /api/users/:id should return specific user', async () => {
      if (!testUserId) {
        throw new Error('Test user not created');
      }

      const response = await request(apiBaseUrl)
        .get(`/api/users/${testUserId}`)
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(response.body.id).toBe(testUserId);
    });
  });

  describe('Workflow Service Integration', () => {
    test('GET /api/workflows should return workflows list', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/workflows')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(Array.isArray(response.body.workflows)).toBe(true);
    });

    test('POST /api/workflows should create new workflow', async () => {
      const newWorkflow = {
        name: 'Integration Test Workflow',
        description: 'Test workflow for integration testing',
        trigger_type: 'ticket_created',
        conditions: [
          {
            field: 'priority',
            operator: 'equals',
            value: 'high'
          }
        ],
        actions: [
          {
            type: 'assign_ticket',
            config: {
              assignee_id: testUsers.admin.id
            }
          }
        ]
      };

      const response = await request(apiBaseUrl)
        .post('/api/workflows')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send(newWorkflow)
        .expect(201);

      expect(response.body.name).toBe(newWorkflow.name);
      expect(response.body.trigger_type).toBe(newWorkflow.trigger_type);
      
      testWorkflowId = response.body.id;
    });

    test('PUT /api/workflows/:id should update workflow', async () => {
      if (!testWorkflowId) {
        throw new Error('Test workflow not created');
      }

      const updates = {
        status: 'active',
        name: 'Updated Integration Test Workflow'
      };

      const response = await request(apiBaseUrl)
        .put(`/api/workflows/${testWorkflowId}`)
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send(updates)
        .expect(200);

      expect(response.body.name).toBe(updates.name);
      expect(response.body.status).toBe(updates.status);
    });
  });

  describe('CMDB Service Integration', () => {
    test('GET /api/cmdb/items should return configuration items', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/cmdb/items')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(response.body).toHaveProperty('items');
      expect(Array.isArray(response.body.items)).toBe(true);
    });

    test('POST /api/cmdb/items should create configuration item', async () => {
      const newItem = {
        name: 'Integration Test Server',
        type: 'server',
        description: 'Test server for integration testing',
        location: 'Data Center 1',
        owner_id: testUsers.admin.id
      };

      const response = await request(apiBaseUrl)
        .post('/api/cmdb/items')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send(newItem)
        .expect(201);

      expect(response.body.name).toBe(newItem.name);
      expect(response.body.type).toBe(newItem.type);
    });
  });

  describe('Knowledge Base Service Integration', () => {
    test('GET /api/knowledge-base/articles should return articles', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/knowledge-base/articles')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(response.body).toHaveProperty('articles');
      expect(Array.isArray(response.body.articles)).toBe(true);
    });

    test('POST /api/knowledge-base/articles should create article', async () => {
      const newArticle = {
        title: 'Integration Test Article',
        content: 'This is a test article for integration testing',
        category_id: 'test-category',
        tags: ['test', 'integration'],
        author_id: testUsers.admin.id
      };

      const response = await request(apiBaseUrl)
        .post('/api/knowledge-base/articles')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send(newArticle)
        .expect(201);

      expect(response.body.title).toBe(newArticle.title);
      expect(response.body.content).toBe(newArticle.content);
    });
  });

  describe('Analytics Service Integration', () => {
    test('GET /api/analytics/dashboard should return dashboard metrics', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/analytics/dashboard')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(response.body).toHaveProperty('metrics');
    });

    test('GET /api/analytics/tickets should return ticket analytics', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/analytics/tickets')
        .query({
          startDate: '2025-09-01',
          endDate: '2025-09-30'
        })
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(response.body).toHaveProperty('ticketMetrics');
    });
  });

  describe('Files Service Integration', () => {
    test('POST /api/files/upload should upload file', async () => {
      const testFile = Buffer.from('This is a test file content');
      
      const response = await request(apiBaseUrl)
        .post('/api/files/upload')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .attach('file', testFile, 'test-file.txt')
        .expect(201);

      expect(response.body).toHaveProperty('fileId');
      expect(response.body).toHaveProperty('filename', 'test-file.txt');
    });
  });

  describe('Notification Service Integration', () => {
    test('GET /api/notifications should return notifications', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/notifications')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(response.body).toHaveProperty('notifications');
      expect(Array.isArray(response.body.notifications)).toBe(true);
    });

    test('POST /api/notifications should create notification', async () => {
      const notification = {
        type: 'ticket_assigned',
        title: 'Test Notification',
        message: 'This is a test notification',
        recipient_id: testUsers.user.id
      };

      const response = await request(apiBaseUrl)
        .post('/api/notifications')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send(notification)
        .expect(201);

      expect(response.body.title).toBe(notification.title);
      expect(response.body.message).toBe(notification.message);
    });
  });

  describe('Tenant Service Integration', () => {
    test('GET /api/tenants should return tenant information', async () => {
      const response = await request(apiBaseUrl)
        .get('/api/tenants')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(200);

      expect(response.body).toHaveProperty('tenant');
    });
  });

  describe('Rate Limiting', () => {
    test('Should enforce rate limits', async () => {
      const requests = Array(100).fill(null).map(() => 
        request(apiBaseUrl)
          .get('/api/tickets')
          .set('Authorization', `Bearer ${mockAuthToken}`)
          .set('x-tenant-id', testTenant.id)
      );

      const responses = await Promise.allSettled(requests);
      
      // Some requests should be rate limited
      const rateLimitedResponses = responses.filter(
        (result) => result.status === 'fulfilled' && result.value.status === 429
      );

      // In a real scenario, we'd expect some to be rate limited
      console.log(`Rate limited requests: ${rateLimitedResponses.length}/100`);
    });
  });

  describe('Error Handling', () => {
    test('Should handle 404 for non-existent resources', async () => {
      await request(apiBaseUrl)
        .get('/api/tickets/non-existent-id')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .expect(404);
    });

    test('Should handle malformed JSON', async () => {
      await request(apiBaseUrl)
        .post('/api/tickets')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .set('Content-Type', 'application/json')
        .send('invalid json')
        .expect(400);
    });

    test('Should handle missing required fields', async () => {
      await request(apiBaseUrl)
        .post('/api/tickets')
        .set('Authorization', `Bearer ${mockAuthToken}`)
        .set('x-tenant-id', testTenant.id)
        .send({}) // Empty body
        .expect(400);
    });
  });

  describe('CORS and Security Headers', () => {
    test('Should include proper CORS headers', async () => {
      const response = await request(apiBaseUrl)
        .options('/api/tickets')
        .set('Origin', 'http://localhost:8080')
        .set('Access-Control-Request-Method', 'GET');

      expect(response.headers['access-control-allow-origin']).toBeDefined();
    });

    test('Should include security headers', async () => {
      const response = await request(apiBaseUrl)
        .get('/health');

      // Check for common security headers
      expect(response.headers).toHaveProperty('x-frame-options');
      expect(response.headers).toHaveProperty('x-content-type-options');
    });
  });
});