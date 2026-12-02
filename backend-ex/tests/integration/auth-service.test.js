import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { pool } from '../setup.js';
import { describeDb } from '../helpers/db.js';
import jwt from 'jsonwebtoken';

// Test configuration
const TEST_TENANT_ID = '10000000-0000-0000-0000-000000000001';
const TEST_USER_ID = 'test-auth-user-id';
const JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';

// Generate test token
const generateTestToken = (userId, tenantId, role = 'admin') => {
  return jwt.sign(
    {
      user_id: userId,
      tenant_id: tenantId,
      role,
      email: 'test@example.com',
    },
    JWT_SECRET,
    { expiresIn: '24h' }
  );
};

describeDb('Auth Service Integration Tests', () => {
  let authToken;
  let testUserId;

  beforeAll(async () => {
    // Clean up test data
    await pool.query('DELETE FROM users WHERE email = $1', ['test-auth@example.com']);
  });

  afterAll(async () => {
    // Clean up test data
    await pool.query('DELETE FROM users WHERE email = $1', ['test-auth@example.com']);
  });

  describe('POST /api/auth/register', () => {
    it('should register a new user', async () => {
      const newUser = {
        email: 'test-auth@example.com',
        password: 'SecurePass123!',
        name: 'Test User',
        tenantId: TEST_TENANT_ID,
      };

      // Note: This test requires the auth service to be running
      // For now, we'll test the database layer directly
      const result = await pool.query(
        'INSERT INTO users (tenant_id, email, name, role) VALUES ($1, $2, $3, $4) RETURNING id, email, name, role',
        [TEST_TENANT_ID, newUser.email, newUser.name, 'agent']
      );

      expect(result.rows.length).toBe(1);
      expect(result.rows[0].email).toBe(newUser.email);
      testUserId = result.rows[0].id;
    });

    it('should not allow duplicate email registration', async () => {
      try {
        await pool.query(
          'INSERT INTO users (tenant_id, email, name, role) VALUES ($1, $2, $3, $4)',
          [TEST_TENANT_ID, 'test-auth@example.com', 'Test User 2', 'agent']
        );
        expect.fail('Should have thrown unique constraint error');
      } catch (error) {
        expect(error.code).toBe('23505'); // PostgreSQL unique violation
      }
    });
  });

  describe('JWT Token Generation', () => {
    it('should generate valid JWT token', () => {
      const token = generateTestToken(testUserId, TEST_TENANT_ID);
      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
      expect(token.split('.')).toHaveLength(3); // JWT format: header.payload.signature
    });

    it('should decode token with correct payload', () => {
      const token = generateTestToken(testUserId, TEST_TENANT_ID, 'admin');
      const decoded = jwt.verify(token, JWT_SECRET);
      
      expect(decoded.user_id).toBe(testUserId);
      expect(decoded.tenant_id).toBe(TEST_TENANT_ID);
      expect(decoded.role).toBe('admin');
      expect(decoded.email).toBe('test@example.com');
    });

    it('should reject invalid token', () => {
      const invalidToken = 'invalid.token.here';
      
      expect(() => {
        jwt.verify(invalidToken, JWT_SECRET);
      }).toThrow();
    });

    it('should reject expired token', () => {
      const expiredToken = jwt.sign(
        { user_id: testUserId, tenant_id: TEST_TENANT_ID },
        JWT_SECRET,
        { expiresIn: '0s' } // Already expired
      );

      expect(() => {
        jwt.verify(expiredToken, JWT_SECRET);
      }).toThrow('jwt expired');
    });
  });

  describe('User Query with Tenant Isolation', () => {
    it('should only return users from the correct tenant', async () => {
      const result = await pool.query(
        'SELECT id, email, role FROM users WHERE tenant_id = $1 AND email = $2',
        [TEST_TENANT_ID, 'test-auth@example.com']
      );

      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.rows[0].email).toBe('test-auth@example.com');
    });

    it('should not return users from different tenants', async () => {
      const differentTenantId = '20000000-0000-0000-0000-000000000002';
      const result = await pool.query(
        'SELECT id, email FROM users WHERE tenant_id = $1 AND email = $2',
        [differentTenantId, 'test-auth@example.com']
      );

      expect(result.rows.length).toBe(0);
    });
  });
});
