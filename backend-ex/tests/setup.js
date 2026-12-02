import { afterAll } from 'vitest';
import pg from 'pg';

const { Pool } = pg;

// Test environment. Override with TEST_DB_* / TEST_REDIS_URL; defaults match docker-compose.yml.
process.env.NODE_ENV = 'test';
process.env.DB_HOST = process.env.TEST_DB_HOST || 'localhost';
process.env.DB_PORT = process.env.TEST_DB_PORT || '5434';
process.env.DB_NAME = process.env.TEST_DB_NAME || 'flowticket';
process.env.DB_USER = process.env.TEST_DB_USER || 'flowticket';
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || 'flowticket123';
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6380';
process.env.JWT_SECRET = 'test-jwt-secret-key-for-testing-only';

export const pool = new Pool({
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT, 10),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 1500,
});
// A pool emits 'error' for idle clients; never let that crash the test worker.
pool.on('error', () => {});

export const testTenant = {
  id: '10000000-0000-0000-0000-000000000001',
  name: 'Test Tenant',
  subdomain: 'test',
};

export const testUser = {
  id: 'test-user-id',
  email: 'test@example.com',
  role: 'admin',
  tenantId: testTenant.id,
};

afterAll(async () => {
  try {
    await pool.end();
  } catch {
    /* pool already closed by another suite in this worker */
  }
});
