import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { pool } from '../setup.js';
import { describeDb } from '../helpers/db.js';

const TEST_TENANT_ID = '10000000-0000-0000-0000-000000000001';

describeDb('Ticket Service Integration Tests', () => {
  let testTicketId;
  let testUserId;

  beforeAll(async () => {
    // Create test user
    const userResult = await pool.query(
      'INSERT INTO users (tenant_id, email, name, role) VALUES ($1, $2, $3, $4) RETURNING id',
      [TEST_TENANT_ID, 'ticket-test@example.com', 'Ticket Test User', 'agent']
    );
    testUserId = userResult.rows[0].id;
  });

  afterAll(async () => {
    // Clean up test data
    await pool.query('DELETE FROM tickets WHERE tenant_id = $1 AND title LIKE $2', [TEST_TENANT_ID, 'TEST:%']);
    await pool.query('DELETE FROM users WHERE email = $1', ['ticket-test@example.com']);
  });

  describe('Ticket Creation', () => {
    it('should create a new ticket with required fields', async () => {
      const result = await pool.query(
        `INSERT INTO tickets (tenant_id, title, description, status, priority, created_by, assigned_to)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, title, status, priority`,
        [TEST_TENANT_ID, 'TEST: New ticket', 'Test description', 'open', 'medium', testUserId, testUserId]
      );

      expect(result.rows.length).toBe(1);
      expect(result.rows[0].title).toBe('TEST: New ticket');
      expect(result.rows[0].status).toBe('open');
      expect(result.rows[0].priority).toBe('medium');
      
      testTicketId = result.rows[0].id;
    });

    it('should require tenant_id for ticket creation', async () => {
      try {
        await pool.query(
          'INSERT INTO tickets (title, description, status, created_by) VALUES ($1, $2, $3, $4)',
          ['TEST: Missing tenant', 'Description', 'open', testUserId]
        );
        expect.fail('Should have thrown not-null constraint error');
      } catch (error) {
        expect(error.code).toBe('23502'); // PostgreSQL not-null violation
      }
    });
  });

  describe('Ticket Queries with Tenant Isolation', () => {
    it('should retrieve tickets only from the correct tenant', async () => {
      const result = await pool.query(
        'SELECT id, title, tenant_id FROM tickets WHERE tenant_id = $1 AND id = $2',
        [TEST_TENANT_ID, testTicketId]
      );

      expect(result.rows.length).toBe(1);
      expect(result.rows[0].tenant_id).toBe(TEST_TENANT_ID);
    });

    it('should not retrieve tickets from different tenant', async () => {
      const differentTenantId = '20000000-0000-0000-0000-000000000002';
      const result = await pool.query(
        'SELECT id FROM tickets WHERE tenant_id = $1 AND id = $2',
        [differentTenantId, testTicketId]
      );

      expect(result.rows.length).toBe(0);
    });

    it('should filter tickets by status', async () => {
      const result = await pool.query(
        'SELECT id, status FROM tickets WHERE tenant_id = $1 AND status = $2',
        [TEST_TENANT_ID, 'open']
      );

      expect(result.rows.length).toBeGreaterThan(0);
      result.rows.forEach(ticket => {
        expect(ticket.status).toBe('open');
      });
    });
  });

  describe('Ticket Updates', () => {
    it('should update ticket status', async () => {
      const result = await pool.query(
        'UPDATE tickets SET status = $1 WHERE id = $2 AND tenant_id = $3 RETURNING id, status',
        ['in_progress', testTicketId, TEST_TENANT_ID]
      );

      expect(result.rows.length).toBe(1);
      expect(result.rows[0].status).toBe('in_progress');
    });

    it('should update ticket priority', async () => {
      const result = await pool.query(
        'UPDATE tickets SET priority = $1 WHERE id = $2 AND tenant_id = $3 RETURNING id, priority',
        ['high', testTicketId, TEST_TENANT_ID]
      );

      expect(result.rows.length).toBe(1);
      expect(result.rows[0].priority).toBe('high');
    });

    it('should not update tickets from different tenant', async () => {
      const differentTenantId = '20000000-0000-0000-0000-000000000002';
      const result = await pool.query(
        'UPDATE tickets SET status = $1 WHERE id = $2 AND tenant_id = $3 RETURNING id',
        ['closed', testTicketId, differentTenantId]
      );

      expect(result.rows.length).toBe(0);
    });
  });

  describe('Ticket Statistics', () => {
    it('should count tickets by status', async () => {
      const result = await pool.query(
        'SELECT status, COUNT(*) as count FROM tickets WHERE tenant_id = $1 GROUP BY status',
        [TEST_TENANT_ID]
      );

      expect(result.rows.length).toBeGreaterThan(0);
      result.rows.forEach(row => {
        expect(row.count).toBeGreaterThan(0);
      });
    });

    it('should count tickets by priority', async () => {
      const result = await pool.query(
        'SELECT priority, COUNT(*) as count FROM tickets WHERE tenant_id = $1 GROUP BY priority',
        [TEST_TENANT_ID]
      );

      expect(result.rows.length).toBeGreaterThan(0);
    });
  });
});
