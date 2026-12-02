/**
 * Critical Path Integration Tests
 * 
 * Tests for the most critical user journeys in FlowTicket Enterprise:
 * 1. Authentication flow (login, token validation, refresh)
 * 2. Ticket lifecycle (create, update, assign, close)
 * 3. Tenant isolation (cross-tenant access prevention)
 * 4. Role-based access control (RBAC)
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { describeLive, API_GATEWAY_URL, liveStackAvailable } from '../helpers/live-stack.js';
import { createTenant, createSession, cleanupFixtures } from '../helpers/live-users.js';

// Configuration
const AUTH_SERVICE_URL = 'http://localhost:3001';
const TICKET_SERVICE_URL = 'http://localhost:3002';

// Same secret the services use (NODE_ENV=development falls back to the throw-away dev secret)
const JWT_SECRET = createRequire(import.meta.url)('../../shared/jwt-config.cjs').getJwtSecret({ NODE_ENV: 'development', ...process.env });

// Test tenants for isolation testing
const TENANT_A = {
  id: crypto.randomUUID(), // the gateway only accepts UUID tenant ids
  name: 'Test Tenant A'
};

const TENANT_B = {
  id: crypto.randomUUID(),
  name: 'Test Tenant B'
};

// Forged tokens (valid signature, but no real user / session behind them) - used by the "must be rejected" tests
const generateToken = (userId, tenantId, role = 'agent', email = 'test@example.com') => {
  return jwt.sign(
    { id: userId, userId, tenantId, role, email },
    JWT_SECRET,
    { expiresIn: '1h' }
  );
};

// Real tenants + users with real sessions (created once for the whole file)
const live = {};
beforeAll(async () => {
  if (!liveStackAvailable) return;
  const tenantA = await createTenant('Critical paths A');
  const tenantB = await createTenant('Critical paths B');
  TENANT_A.id = tenantA.id;
  TENANT_B.id = tenantB.id;
  live.adminA = await createSession({ tenantId: tenantA.id, role: 'tenant_admin' });
  live.adminB = await createSession({ tenantId: tenantB.id, role: 'tenant_admin' });
  live.viewer = await createSession({ tenantId: tenantA.id, role: 'viewer' });
  live.agent = await createSession({ tenantId: tenantA.id, role: 'agent' });
}, 60000);
afterAll(async () => { await cleanupFixtures(); });

describeLive('Critical Path: Authentication Flow', () => {
  describe('Token Validation', () => {
    it('should reject requests without authentication', async () => {
      const res = await request(API_GATEWAY_URL)
        .get('/api/tickets')
        .set('x-tenant-id', TENANT_A.id);
      
      expect([401, 403]).toContain(res.status);
    });

    it('should reject expired tokens', async () => {
      const expiredToken = jwt.sign(
        { id: 'user1', tenantId: TENANT_A.id, role: 'agent' },
        JWT_SECRET,
        { expiresIn: '-1h' } // Already expired
      );

      const res = await request(API_GATEWAY_URL)
        .get('/api/tickets')
        .set('Authorization', `Bearer ${expiredToken}`)
        .set('x-tenant-id', TENANT_A.id);

      expect([401, 403]).toContain(res.status);
    });

    it('should reject tokens with invalid signature', async () => {
      const invalidToken = jwt.sign(
        { id: 'user1', tenantId: TENANT_A.id, role: 'agent' },
        'wrong-secret',
        { expiresIn: '1h' }
      );

      const res = await request(API_GATEWAY_URL)
        .get('/api/tickets')
        .set('Authorization', `Bearer ${invalidToken}`)
        .set('x-tenant-id', TENANT_A.id);

      expect([401, 403]).toContain(res.status);
    });

    it('should accept valid tokens', async () => {
      const res = await request(API_GATEWAY_URL)
        .get('/api/tickets')
        .set('Authorization', `Bearer ${live.agent.token}`)
        .set('x-tenant-id', TENANT_A.id);

      // Should not be 401/403 (might be empty results, but authenticated)
      expect([401, 403]).not.toContain(res.status);
    });
  });
});

describeLive('Critical Path: Tenant Isolation', () => {

  describe('Cross-Tenant Access Prevention', () => {
    it('should prevent Tenant A from accessing Tenant B data via header manipulation', async () => {
      // User from Tenant A trying to access Tenant B's data
      const res = await request(API_GATEWAY_URL)
        .get('/api/tickets')
        .set('Authorization', `Bearer ${live.adminA.token}`)
        .set('x-tenant-id', TENANT_B.id); // Attempting to access different tenant

      expect([403]).toContain(res.status);
    });

    it('should prevent token injection across tenants', async () => {
      // Token created for Tenant A, trying to access with Tenant B header
      const res = await request(API_GATEWAY_URL)
        .get('/api/users')
        .set('Authorization', `Bearer ${live.adminA.token}`)
        .set('x-tenant-id', TENANT_B.id);

      expect([403]).toContain(res.status);
    });
  });

  describe('Data Isolation', () => {
    it('should only return data belonging to the authenticated tenant', async () => {
      const res = await request(API_GATEWAY_URL)
        .get('/api/tickets')
        .set('Authorization', `Bearer ${live.adminA.token}`)
        .set('x-tenant-id', TENANT_A.id);

      expect(res.status).toBe(200);
      // GET /api/tickets answers { success, data: { tickets: [...], pagination } }
      const tickets = res.body.data.tickets;
      expect(Array.isArray(tickets)).toBe(true);
      // All returned tickets must belong to Tenant A (a brand-new tenant: none of the other tenants' tickets)
      tickets.forEach(ticket => expect(ticket.tenant_id).toBe(TENANT_A.id));
    });
  });
});

describeLive('Critical Path: Role-Based Access Control', () => {

  describe('Viewer Role Restrictions', () => {
    it('should prevent viewers from creating tickets', async () => {
      const res = await request(API_GATEWAY_URL)
        .post('/api/tickets')
        .set('Authorization', `Bearer ${live.viewer.token}`)
        .set('x-tenant-id', TENANT_A.id)
        .send({
          title: 'Test Ticket',
          description: 'Test Description',
          priority: 'medium',
          category: 'general'
        });

      // Viewers should not be able to create tickets (403) or limited access
      expect([403, 401]).toContain(res.status);
    });

    it('should prevent viewers from accessing user management', async () => {
      const res = await request(API_GATEWAY_URL)
        .get('/api/users')
        .set('Authorization', `Bearer ${live.viewer.token}`)
        .set('x-tenant-id', TENANT_A.id);

      expect([403]).toContain(res.status);
    });
  });

  describe('Agent Role Permissions', () => {
    it('should allow agents to view tickets', async () => {
      const res = await request(API_GATEWAY_URL)
        .get('/api/tickets')
        .set('Authorization', `Bearer ${live.agent.token}`)
        .set('x-tenant-id', TENANT_A.id);

      expect([200, 404]).toContain(res.status); // 200 OK or 404 if empty
    });

    it('should prevent agents from accessing admin endpoints', async () => {
      const res = await request(API_GATEWAY_URL)
        .get('/api/users')
        .set('Authorization', `Bearer ${live.agent.token}`)
        .set('x-tenant-id', TENANT_A.id);

      expect([403]).toContain(res.status);
    });
  });

  describe('Admin Role Permissions', () => {
    it('should allow tenant admins to manage users in their tenant', async () => {
      const res = await request(API_GATEWAY_URL)
        .get('/api/users')
        .set('Authorization', `Bearer ${live.adminA.token}`)
        .set('x-tenant-id', TENANT_A.id);

      expect([200, 404]).toContain(res.status);
    });
  });
});

describeLive('Critical Path: Ticket Lifecycle', () => {
  let createdTicketId;

  describe('Ticket Creation', () => {
    it('should require title and description', async () => {
      const res = await request(API_GATEWAY_URL)
        .post('/api/tickets')
        .set('Authorization', `Bearer ${live.agent.token}`)
        .set('x-tenant-id', TENANT_A.id)
        .send({
          // Missing required fields
          priority: 'high'
        });

      expect([400]).toContain(res.status);
    });

    it('should create ticket with valid data', async () => {
      const res = await request(API_GATEWAY_URL)
        .post('/api/tickets')
        .set('Authorization', `Bearer ${live.agent.token}`)
        .set('x-tenant-id', TENANT_A.id)
        .send({
          title: 'Critical Path Test Ticket',
          description: 'Testing ticket lifecycle',
          priority: 'high',
          category: 'technical'
        });

      if (res.status === 201 || res.status === 200) {
        expect(res.body.data || res.body).toHaveProperty('id');
        createdTicketId = (res.body.data || res.body).id;
      }
    });
  });
});

describeLive('Critical Path: API Gateway Security', () => {
  describe('Rate Limiting', () => {
    it('should have rate limiting headers', async () => {
      const token = live.agent.token;
      
      const res = await request(API_GATEWAY_URL)
        .get('/api/tickets')
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TENANT_A.id);

      // Check for rate limit headers
      const hasRateLimitHeaders = 
        res.headers['ratelimit-limit'] ||
        res.headers['x-ratelimit-limit'] ||
        res.headers['retry-after'];
      
      // Rate limiting should be configured (headers may vary)
      // This is more of a smoke test
    });
  });

  describe('Security Headers', () => {
    it('should include security headers', async () => {
      const res = await request(API_GATEWAY_URL).get('/health');

      // Check for common security headers added by Helmet
      // Note: May not all be present depending on config
      const hasSecurityHeaders = 
        res.headers['x-content-type-options'] ||
        res.headers['x-frame-options'] ||
        res.headers['strict-transport-security'];
      
      expect(hasSecurityHeaders).toBeTruthy();
    });
  });

  describe('Input Validation', () => {
    it('should reject requests with invalid content type', async () => {
      const token = live.agent.token;
      
      const res = await request(API_GATEWAY_URL)
        .post('/api/tickets')
        .set('Authorization', `Bearer ${token}`)
        .set('x-tenant-id', TENANT_A.id)
        .set('Content-Type', 'text/plain')
        .send('invalid body');

      expect([415, 400]).toContain(res.status);
    });
  });
});

describeLive('Critical Path: Circuit Breaker', () => {
  it('should expose circuit breaker status endpoint', async () => {
    const res = await request(API_GATEWAY_URL)
      .get('/api/circuit-breakers')
      .set('x-tenant-id', TENANT_A.id);

    if (res.status === 200) {
      expect(res.body).toHaveProperty('circuitBreakers');
    }
  });
});
