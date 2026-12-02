/**
 * Agent Assignment Service
 * 
 * Manages agent assignments to zones, regions, devices, and locations.
 * Features:
 * - Manual and API-based assignment management
 * - Intelligent conflict detection and resolution
 * - External API for third-party integrations
 * - Complete audit trail
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import crypto from 'crypto';
import { createRequire } from 'module';
import { createCentralAuthMiddleware } from '../../shared/central-auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import pkg from 'pg';
import { createErrorHandler } from '../../shared/validate.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';
const { Pool } = pkg;

// Import simple metrics
const require = createRequire(import.meta.url);
const { rateLimitUserKey } = require('../../shared/service-rate-limit.cjs');
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

const app = express();
const PORT = process.env.PORT || 3042;

// Database connection
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT) || 5434,
  database: process.env.DB_NAME || 'flowticket',
  user: process.env.DB_USER || 'flowticket',
  password: process.env.DB_PASSWORD || 'flowticket123',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});
require('../../shared/business-metrics.cjs').instrumentPool(pool); // pool size and query timing for Prometheus

// Middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", "ws:", "wss:"]
    }
  },
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));

app.use(cors({
  origin: ['http://localhost:8080', 'http://localhost:8081', 'http://localhost:5173'],
  credentials: true
}));

app.use(express.json({ limit: '2mb' }));
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'agent-assignment-service');
app.use(metricsMiddleware);

// Rate limiting for external API
const externalApiLimiter = rateLimit({
  // Per signed-in user, not per IP: behind the gateway every user shares one address
  keyGenerator: rateLimitUserKey,
  validate: false,
  windowMs: 60 * 1000, // 1 minute
  max: 100,
  message: { success: false, error: 'Rate limit exceeded. Please try again later.' }
});

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ASSIGNMENT: ${req.method} ${req.path} - IP: ${req.ip}`);
  next();
});

// =====================================================
// Authentication Middleware
// =====================================================

// User tokens are verified locally and the tenant comes from the VERIFIED token. (This used to ask the auth service
// to verify the token and then trusted the raw x-tenant-id header, so any user could read another tenant's data.)
// Only a global_admin may switch tenants with x-tenant-id; everybody else sending a foreign tenant gets a 403.
const authenticateToken = createCentralAuthMiddleware('agent-assignment-service');

// External API Key Authentication
async function authenticateApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  
  if (!apiKey) {
    return res.status(401).json({ success: false, error: 'API key required' });
  }
  
  try {
    const keyPrefix = apiKey.substring(0, 8);
    const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
    
    const result = await pool.query(`
      SELECT ak.*, t.name as tenant_name
      FROM assignment_api_keys ak
      JOIN tenants t ON ak.tenant_id = t.id
      WHERE ak.key_prefix = $1 
        AND ak.key_hash = $2 
        AND ak.is_active = true
        AND (ak.expires_at IS NULL OR ak.expires_at > NOW())
    `, [keyPrefix, keyHash]);
    
    if (result.rows.length === 0) {
      return res.status(401).json({ success: false, error: 'Invalid or expired API key' });
    }
    
    const apiKeyRecord = result.rows[0];
    
    // Update usage stats
    await pool.query(`
      UPDATE assignment_api_keys 
      SET last_used_at = NOW(), usage_count = usage_count + 1
      WHERE id = $1
    `, [apiKeyRecord.id]);
    
    req.apiKey = apiKeyRecord;
    req.tenantId = apiKeyRecord.tenant_id;
    req.isExternalApi = true;
    next();
  } catch (error) {
    console.error('API key verification failed:', error);
    return res.status(401).json({ success: false, error: 'API key verification failed' });
  }
}

// Combined auth - accepts either JWT or API Key
async function authenticateAny(req, res, next) {
  if (req.headers['x-api-key']) {
    return authenticateApiKey(req, res, next);
  }
  return authenticateToken(req, res, next);
}

// Role check middleware
function requireRole(...roles) {
  return (req, res, next) => {
    if (req.isExternalApi) {
      // API keys have specific permissions
      return next();
    }
    if (!roles.includes(req.user?.role)) {
      return res.status(403).json({ 
        success: false, 
        error: `Access denied. Required roles: ${roles.join(', ')}` 
      });
    }
    next();
  };
}

// =====================================================
// Audit Logging Helper
// =====================================================

async function createAuditLog(params) {
  const {
    tenantId, action, description, actorId, actorEmail, actorRole,
    actorIp, actorUserAgent, targetType, targetId, previousState,
    newState, changes, requestId, apiKeyId, source, metadata
  } = params;
  
  try {
    await pool.query(`
      INSERT INTO assignment_audit_logs (
        tenant_id, action, action_description, actor_id, actor_email,
        actor_role, actor_ip_address, actor_user_agent, target_type,
        target_id, previous_state, new_state, changes, request_id,
        api_key_id, source, metadata
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::inet, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
    `, [
      tenantId, action, description, actorId, actorEmail, actorRole,
      actorIp, actorUserAgent, targetType, targetId,
      previousState ? JSON.stringify(previousState) : null,
      newState ? JSON.stringify(newState) : null,
      changes ? JSON.stringify(changes) : null,
      requestId, apiKeyId, source,
      metadata ? JSON.stringify(metadata) : '{}'
    ]);
  } catch (error) {
    console.error('Failed to create audit log:', error);
    // Don't throw - audit logging shouldn't break the main operation
  }
}

// =====================================================
// Conflict Detection Helper
// =====================================================

async function detectConflicts(tenantId, agentId, assignmentType, targetId) {
  const result = await pool.query(`
    SELECT aa.*, u.name as agent_name, u.email as agent_email
    FROM agent_assignments aa
    JOIN users u ON aa.agent_id = u.id
    WHERE aa.tenant_id = $1
      AND aa.assignment_type = $2
      AND aa.target_id = $3
      AND aa.agent_id != $4
      AND aa.is_active = true
      AND (aa.valid_until IS NULL OR aa.valid_until > NOW())
  `, [tenantId, assignmentType, targetId, agentId]);
  
  return result.rows;
}

// =====================================================
// Health Check
// =====================================================

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md). Requests with an assignment API key
// authenticate through authenticateApiKey and only reach the routes that accept one (the others need a Bearer token).
app.use(servicePermissions.guardFor('agent-assignment-service', {
  authenticate: authenticateAny,
  trusted: (req) => req.isExternalApi === true,
}));

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ 
      status: 'healthy', 
      service: 'agent-assignment-service',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ status: 'unhealthy', error: error.message });
  }
});

// =====================================================
// ASSIGNMENT ENDPOINTS
// =====================================================

// Get all assignments for tenant
app.get('/assignments', authenticateAny, async (req, res) => {
  try {
    const { 
      agent_id, assignment_type, target_id, 
      is_active = 'true', page = 1, limit = 50 
    } = req.query;
    
    const offset = (parseInt(page) - 1) * parseInt(limit);
    
    let query = `
      SELECT aa.*, 
        u.name as agent_name, 
        u.email as agent_email,
        creator.name as created_by_name,
        at.target_name as target_display_name,
        at.metadata as target_metadata
      FROM agent_assignments aa
      JOIN users u ON aa.agent_id = u.id
      LEFT JOIN users creator ON aa.created_by = creator.id
      LEFT JOIN assignment_targets at ON aa.target_id = at.target_id 
        AND aa.assignment_type = at.target_type 
        AND aa.tenant_id = at.tenant_id
      WHERE aa.tenant_id = $1
    `;
    
    const params = [req.tenantId];
    let paramIndex = 2;
    
    if (agent_id) {
      query += ` AND aa.agent_id = $${paramIndex++}`;
      params.push(agent_id);
    }
    if (assignment_type) {
      query += ` AND aa.assignment_type = $${paramIndex++}`;
      params.push(assignment_type);
    }
    if (target_id) {
      query += ` AND aa.target_id = $${paramIndex++}`;
      params.push(target_id);
    }
    if (is_active !== 'all') {
      query += ` AND aa.is_active = $${paramIndex++}`;
      params.push(is_active === 'true');
    }
    
    query += ` ORDER BY aa.created_at DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
    params.push(parseInt(limit), offset);
    
    const result = await pool.query(query, params);
    
    // Get total count
    const countResult = await pool.query(`
      SELECT COUNT(*) FROM agent_assignments WHERE tenant_id = $1 AND is_active = true
    `, [req.tenantId]);
    
    res.json({
      success: true,
      data: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(countResult.rows[0].count),
        totalPages: Math.ceil(countResult.rows[0].count / parseInt(limit))
      }
    });
  } catch (error) {
    console.error('Error fetching assignments:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get assignment by ID
app.get('/assignments/:id', authenticateAny, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT aa.*, 
        u.name as agent_name, 
        u.email as agent_email,
        creator.name as created_by_name
      FROM agent_assignments aa
      JOIN users u ON aa.agent_id = u.id
      LEFT JOIN users creator ON aa.created_by = creator.id
      WHERE aa.id = $1 AND aa.tenant_id = $2
    `, [req.params.id, req.tenantId]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Assignment not found' });
    }
    
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error('Error fetching assignment:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Create new assignment (with conflict detection)
app.post('/assignments', authenticateAny, async (req, res) => {
  const client = await pool.connect();
  
  try {
    const {
      agent_id, assignment_type, target_id, target_name,
      priority = 1, is_primary = false, valid_from, valid_until,
      notes, tags, custom_fields, force_override = false,
      external_reference_id
    } = req.body;
    
    // Validate required fields
    if (!agent_id || !assignment_type || !target_id) {
      return res.status(400).json({ 
        success: false, 
        error: 'agent_id, assignment_type, and target_id are required' 
      });
    }
    
    await client.query('BEGIN');
    
    // Check for conflicts
    const conflicts = await detectConflicts(req.tenantId, agent_id, assignment_type, target_id);
    
    if (conflicts.length > 0 && !force_override) {
      // Create conflict records
      const conflictRecords = [];
      
      for (const existing of conflicts) {
        const conflictResult = await client.query(`
          INSERT INTO assignment_conflicts (
            tenant_id, new_agent_id, existing_assignment_id, existing_agent_id,
            assignment_type, target_id, target_name, status, priority_comparison
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)
          RETURNING *
        `, [
          req.tenantId, agent_id, existing.id, existing.agent_id,
          assignment_type, target_id, target_name || existing.target_name,
          JSON.stringify({
            new_priority: priority,
            existing_priority: existing.priority,
            recommendation: priority > existing.priority ? 'approve_remap' : 'review_required'
          })
        ]);
        
        conflictRecords.push({
          conflict_id: conflictResult.rows[0].id,
          existing_agent: {
            id: existing.agent_id,
            name: existing.agent_name,
            email: existing.agent_email
          },
          existing_assignment_id: existing.id,
          existing_priority: existing.priority,
          assigned_since: existing.created_at
        });
        
        // Audit the conflict detection
        await createAuditLog({
          tenantId: req.tenantId,
          action: 'conflict_detected',
          description: `Conflict detected: ${target_id} already assigned to ${existing.agent_email}`,
          actorId: req.user?.userId || req.user?.id,
          actorEmail: req.user?.email,
          actorRole: req.user?.role,
          actorIp: req.ip,
          targetType: 'conflict',
          targetId: conflictResult.rows[0].id,
          newState: conflictResult.rows[0],
          source: req.isExternalApi ? 'api' : 'web',
          apiKeyId: req.apiKey?.id
        });
      }
      
      await client.query('COMMIT');
      
      return res.status(409).json({
        success: false,
        error: 'Assignment conflicts detected',
        conflicts: conflictRecords,
        message: `Target "${target_id}" is already assigned to ${conflicts.length} other agent(s). Please resolve conflicts before proceeding.`,
        resolution_options: [
          { action: 'approve_remap', description: 'Remove existing assignments and assign to new agent' },
          { action: 'cancel', description: 'Cancel this assignment request' },
          { action: 'force_override', description: 'Create assignment anyway (not recommended)' }
        ]
      });
    }
    
    // If force_override or no conflicts, create the assignment
    const result = await client.query(`
      INSERT INTO agent_assignments (
        tenant_id, agent_id, assignment_type, target_id, target_name,
        priority, is_primary, valid_from, valid_until, notes, tags,
        custom_fields, source, external_reference_id, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
      RETURNING *
    `, [
      req.tenantId, agent_id, assignment_type, target_id, target_name,
      priority, is_primary, valid_from || new Date(), valid_until,
      notes, tags || [], custom_fields || {},
      req.isExternalApi ? 'api' : 'manual',
      external_reference_id,
      req.user?.userId || req.user?.id
    ]);
    
    const assignment = result.rows[0];
    
    // Audit the creation
    await createAuditLog({
      tenantId: req.tenantId,
      action: 'assignment_created',
      description: `Assignment created: Agent ${agent_id} assigned to ${assignment_type}/${target_id}`,
      actorId: req.user?.userId || req.user?.id,
      actorEmail: req.user?.email,
      actorRole: req.user?.role,
      actorIp: req.ip,
      targetType: 'assignment',
      targetId: assignment.id,
      newState: assignment,
      source: req.isExternalApi ? 'api' : 'web',
      apiKeyId: req.apiKey?.id,
      metadata: { force_override }
    });
    
    await client.query('COMMIT');
    
    res.status(201).json({ 
      success: true, 
      data: assignment,
      message: 'Assignment created successfully'
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error creating assignment:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

// Update assignment
app.put('/assignments/:id', authenticateAny, async (req, res) => {
  const client = await pool.connect();
  
  try {
    const { id } = req.params;
    const {
      priority, is_primary, is_active, valid_from, valid_until,
      notes, tags, custom_fields
    } = req.body;
    
    await client.query('BEGIN');
    
    // Get current state
    const currentResult = await client.query(`
      SELECT * FROM agent_assignments WHERE id = $1 AND tenant_id = $2
    `, [id, req.tenantId]);
    
    if (currentResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: 'Assignment not found' });
    }
    
    const previousState = currentResult.rows[0];
    
    // Update
    const result = await client.query(`
      UPDATE agent_assignments SET
        priority = COALESCE($1, priority),
        is_primary = COALESCE($2, is_primary),
        is_active = COALESCE($3, is_active),
        valid_from = COALESCE($4, valid_from),
        valid_until = COALESCE($5, valid_until),
        notes = COALESCE($6, notes),
        tags = COALESCE($7, tags),
        custom_fields = COALESCE($8, custom_fields),
        updated_by = $9,
        updated_at = NOW()
      WHERE id = $10 AND tenant_id = $11
      RETURNING *
    `, [
      priority, is_primary, is_active, valid_from, valid_until,
      notes, tags, custom_fields,
      req.user?.userId || req.user?.id,
      id, req.tenantId
    ]);
    
    const newState = result.rows[0];
    
    // Calculate changes
    const changes = {};
    Object.keys(req.body).forEach(key => {
      if (previousState[key] !== newState[key]) {
        changes[key] = { from: previousState[key], to: newState[key] };
      }
    });
    
    // Audit
    await createAuditLog({
      tenantId: req.tenantId,
      action: 'assignment_updated',
      description: `Assignment ${id} updated`,
      actorId: req.user?.userId || req.user?.id,
      actorEmail: req.user?.email,
      actorRole: req.user?.role,
      actorIp: req.ip,
      targetType: 'assignment',
      targetId: id,
      previousState,
      newState,
      changes,
      source: req.isExternalApi ? 'api' : 'web',
      apiKeyId: req.apiKey?.id
    });
    
    await client.query('COMMIT');
    
    res.json({ success: true, data: newState });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error updating assignment:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

// Delete assignment
app.delete('/assignments/:id', authenticateAny, async (req, res) => {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    // Get current state
    const currentResult = await client.query(`
      SELECT * FROM agent_assignments WHERE id = $1 AND tenant_id = $2
    `, [req.params.id, req.tenantId]);
    
    if (currentResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: 'Assignment not found' });
    }
    
    const previousState = currentResult.rows[0];
    
    // Soft delete
    await client.query(`
      UPDATE agent_assignments SET is_active = false, updated_at = NOW(), updated_by = $1
      WHERE id = $2 AND tenant_id = $3
    `, [req.user?.userId || req.user?.id, req.params.id, req.tenantId]);
    
    // Audit
    await createAuditLog({
      tenantId: req.tenantId,
      action: 'assignment_deleted',
      description: `Assignment ${req.params.id} deleted`,
      actorId: req.user?.userId || req.user?.id,
      actorEmail: req.user?.email,
      actorRole: req.user?.role,
      actorIp: req.ip,
      targetType: 'assignment',
      targetId: req.params.id,
      previousState,
      source: req.isExternalApi ? 'api' : 'web',
      apiKeyId: req.apiKey?.id
    });
    
    await client.query('COMMIT');
    
    res.json({ success: true, message: 'Assignment deleted successfully' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error deleting assignment:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

// =====================================================
// CONFLICT RESOLUTION ENDPOINTS
// =====================================================

// Get all pending conflicts
app.get('/conflicts', authenticateAny, async (req, res) => {
  try {
    const { status = 'pending', page = 1, limit = 50 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    
    const result = await pool.query(`
      SELECT ac.*,
        new_user.name as new_agent_name,
        new_user.email as new_agent_email,
        existing_user.name as existing_agent_name,
        existing_user.email as existing_agent_email,
        resolver.name as resolved_by_name
      FROM assignment_conflicts ac
      JOIN users new_user ON ac.new_agent_id = new_user.id
      JOIN users existing_user ON ac.existing_agent_id = existing_user.id
      LEFT JOIN users resolver ON ac.resolved_by = resolver.id
      WHERE ac.tenant_id = $1
        AND ($2 = 'all' OR ac.status = $2::conflict_status)
      ORDER BY ac.created_at DESC
      LIMIT $3 OFFSET $4
    `, [req.tenantId, status, parseInt(limit), offset]);
    
    const countResult = await pool.query(`
      SELECT COUNT(*) FROM assignment_conflicts 
      WHERE tenant_id = $1 AND ($2 = 'all' OR status = $2::conflict_status)
    `, [req.tenantId, status]);
    
    res.json({
      success: true,
      data: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(countResult.rows[0].count)
      }
    });
  } catch (error) {
    console.error('Error fetching conflicts:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Resolve a conflict
app.post('/conflicts/:id/resolve', authenticateAny, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  const client = await pool.connect();
  
  try {
    const { id } = req.params;
    const { action, notes } = req.body; // action: 'approve_remap', 'reject', 'keep_both'
    
    if (!['approve_remap', 'reject', 'keep_both'].includes(action)) {
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid action. Must be: approve_remap, reject, or keep_both' 
      });
    }
    
    await client.query('BEGIN');
    
    // Get conflict details
    const conflictResult = await client.query(`
      SELECT * FROM assignment_conflicts WHERE id = $1 AND tenant_id = $2
    `, [id, req.tenantId]);
    
    if (conflictResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: 'Conflict not found' });
    }
    
    const conflict = conflictResult.rows[0];
    
    if (conflict.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, error: 'Conflict already resolved' });
    }
    
    let newAssignmentId = null;
    
    if (action === 'approve_remap') {
      // Deactivate existing assignment
      await client.query(`
        UPDATE agent_assignments SET is_active = false, updated_at = NOW(), updated_by = $1
        WHERE id = $2 AND tenant_id = $3
      `, [req.user?.userId || req.user?.id, conflict.existing_assignment_id, req.tenantId]);
      
      // Create new assignment for the new agent
      const newAssignment = await client.query(`
        INSERT INTO agent_assignments (
          tenant_id, agent_id, assignment_type, target_id, target_name,
          source, created_by, notes
        ) VALUES ($1, $2, $3, $4, $5, 'conflict_resolution', $6, $7)
        RETURNING *
      `, [
        req.tenantId, conflict.new_agent_id, conflict.assignment_type,
        conflict.target_id, conflict.target_name,
        req.user?.userId || req.user?.id,
        `Created from conflict resolution. Previous owner: ${conflict.existing_agent_id}`
      ]);
      
      newAssignmentId = newAssignment.rows[0].id;
      
      // Update conflict record to reference the new assignment
      await client.query(`
        UPDATE assignment_conflicts SET new_assignment_id = $1 WHERE id = $2
      `, [newAssignmentId, id]);
    }
    
    // Update conflict status
    const updatedConflict = await client.query(`
      UPDATE assignment_conflicts SET
        status = $1,
        resolution_action = $2,
        resolution_notes = $3,
        resolved_at = NOW(),
        resolved_by = $4
      WHERE id = $5
      RETURNING *
    `, [
      action === 'approve_remap' ? 'approved' : (action === 'reject' ? 'rejected' : 'approved'),
      action,
      notes,
      req.user?.userId || req.user?.id,
      id
    ]);
    
    // Audit
    await createAuditLog({
      tenantId: req.tenantId,
      action: action === 'approve_remap' ? 'conflict_approved' : 'conflict_rejected',
      description: `Conflict ${id} resolved with action: ${action}`,
      actorId: req.user?.userId || req.user?.id,
      actorEmail: req.user?.email,
      actorRole: req.user?.role,
      actorIp: req.ip,
      targetType: 'conflict',
      targetId: id,
      previousState: conflict,
      newState: updatedConflict.rows[0],
      changes: { action, notes },
      source: req.isExternalApi ? 'api' : 'web'
    });
    
    await client.query('COMMIT');
    
    res.json({
      success: true,
      data: updatedConflict.rows[0],
      new_assignment_id: newAssignmentId,
      message: `Conflict resolved successfully with action: ${action}`
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error resolving conflict:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

// Bulk resolve conflicts
app.post('/conflicts/bulk-resolve', authenticateAny, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  const client = await pool.connect();
  
  try {
    const { conflict_ids, action, notes } = req.body;
    
    if (!Array.isArray(conflict_ids) || conflict_ids.length === 0) {
      return res.status(400).json({ success: false, error: 'conflict_ids array required' });
    }
    
    await client.query('BEGIN');
    
    const results = {
      resolved: [],
      failed: []
    };
    
    for (const conflictId of conflict_ids) {
      try {
        // Similar logic as single resolve but in batch
        const conflictResult = await client.query(`
          SELECT * FROM assignment_conflicts 
          WHERE id = $1 AND tenant_id = $2 AND status = 'pending'
        `, [conflictId, req.tenantId]);
        
        if (conflictResult.rows.length === 0) {
          results.failed.push({ id: conflictId, reason: 'Not found or already resolved' });
          continue;
        }
        
        const conflict = conflictResult.rows[0];
        
        if (action === 'approve_remap') {
          await client.query(`
            UPDATE agent_assignments SET is_active = false, updated_by = $1
            WHERE id = $2 AND tenant_id = $3
          `, [req.user?.userId, conflict.existing_assignment_id, req.tenantId]);
          
          await client.query(`
            INSERT INTO agent_assignments (
              tenant_id, agent_id, assignment_type, target_id, target_name,
              source, created_by
            ) VALUES ($1, $2, $3, $4, $5, 'conflict_resolution', $6)
          `, [
            req.tenantId, conflict.new_agent_id, conflict.assignment_type,
            conflict.target_id, conflict.target_name, req.user?.userId
          ]);
        }
        
        await client.query(`
          UPDATE assignment_conflicts SET
            status = $1,
            resolution_action = $2,
            resolution_notes = $3,
            resolved_at = NOW(),
            resolved_by = $4
          WHERE id = $5
        `, [
          action === 'approve_remap' ? 'approved' : 'rejected',
          action, notes, req.user?.userId, conflictId
        ]);
        
        results.resolved.push(conflictId);
      } catch (error) {
        results.failed.push({ id: conflictId, reason: error.message });
      }
    }
    
    await client.query('COMMIT');
    
    res.json({
      success: true,
      results,
      message: `Resolved ${results.resolved.length} conflicts, ${results.failed.length} failed`
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error bulk resolving conflicts:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

// =====================================================
// EXTERNAL API ENDPOINTS (for third-party integrations)
// =====================================================

// Bulk import assignments
app.post('/external/bulk-import', externalApiLimiter, authenticateApiKey, async (req, res) => {
  const client = await pool.connect();
  
  try {
    const { assignments, options = {} } = req.body;
    const { skip_conflicts = false, auto_resolve_by_priority = false } = options;
    
    if (!Array.isArray(assignments) || assignments.length === 0) {
      return res.status(400).json({ success: false, error: 'assignments array required' });
    }
    
    if (assignments.length > 1000) {
      return res.status(400).json({ success: false, error: 'Maximum 1000 assignments per request' });
    }
    
    await client.query('BEGIN');
    
    // Create bulk import record
    const importResult = await client.query(`
      INSERT INTO assignment_bulk_imports (
        tenant_id, total_records, status, source, api_key_id, started_at, created_by
      ) VALUES ($1, $2, 'processing', 'api', $3, NOW(), NULL)
      RETURNING *
    `, [req.tenantId, assignments.length, req.apiKey.id]);
    
    const importId = importResult.rows[0].id;
    
    // Audit bulk import start
    await createAuditLog({
      tenantId: req.tenantId,
      action: 'bulk_import_started',
      description: `Bulk import started with ${assignments.length} assignments`,
      actorEmail: req.apiKey.key_name,
      targetType: 'bulk_import',
      targetId: importId,
      source: 'api',
      apiKeyId: req.apiKey.id
    });
    
    const results = {
      successful: [],
      failed: [],
      conflicts: []
    };
    
    for (let i = 0; i < assignments.length; i++) {
      const assignment = assignments[i];
      
      try {
        // Validate required fields
        if (!assignment.agent_id || !assignment.assignment_type || !assignment.target_id) {
          results.failed.push({
            index: i,
            assignment,
            error: 'Missing required fields: agent_id, assignment_type, target_id'
          });
          continue;
        }
        
        // Check for conflicts
        const conflicts = await detectConflicts(
          req.tenantId, 
          assignment.agent_id, 
          assignment.assignment_type, 
          assignment.target_id
        );
        
        if (conflicts.length > 0) {
          if (skip_conflicts) {
            results.conflicts.push({
              index: i,
              assignment,
              existing_assignments: conflicts.map(c => ({
                agent_id: c.agent_id,
                agent_name: c.agent_name,
                assigned_since: c.created_at
              }))
            });
            continue;
          }
          
          if (auto_resolve_by_priority && assignment.priority > Math.max(...conflicts.map(c => c.priority))) {
            // Auto-resolve: deactivate lower priority assignments
            for (const existing of conflicts) {
              await client.query(`
                UPDATE agent_assignments SET is_active = false WHERE id = $1
              `, [existing.id]);
            }
          } else {
            // Create conflict records
            for (const existing of conflicts) {
              await client.query(`
                INSERT INTO assignment_conflicts (
                  tenant_id, new_agent_id, existing_assignment_id, existing_agent_id,
                  assignment_type, target_id, target_name, status
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
              `, [
                req.tenantId, assignment.agent_id, existing.id, existing.agent_id,
                assignment.assignment_type, assignment.target_id, assignment.target_name
              ]);
            }
            
            results.conflicts.push({
              index: i,
              assignment,
              existing_assignments: conflicts.map(c => ({
                agent_id: c.agent_id,
                agent_name: c.agent_name
              }))
            });
            continue;
          }
        }
        
        // Create assignment
        const newAssignment = await client.query(`
          INSERT INTO agent_assignments (
            tenant_id, agent_id, assignment_type, target_id, target_name,
            priority, is_primary, valid_from, valid_until, notes, tags,
            source, external_reference_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'api', $12)
          RETURNING id
        `, [
          req.tenantId, assignment.agent_id, assignment.assignment_type,
          assignment.target_id, assignment.target_name,
          assignment.priority || 1, assignment.is_primary || false,
          assignment.valid_from, assignment.valid_until,
          assignment.notes, assignment.tags || [],
          assignment.external_reference_id
        ]);
        
        results.successful.push({
          index: i,
          assignment_id: newAssignment.rows[0].id,
          target_id: assignment.target_id
        });
        
      } catch (error) {
        results.failed.push({
          index: i,
          assignment,
          error: error.message
        });
      }
    }
    
    // Update bulk import record
    await client.query(`
      UPDATE assignment_bulk_imports SET
        status = 'completed',
        processed_records = $1,
        successful_records = $2,
        failed_records = $3,
        conflict_records = $4,
        results = $5,
        conflicts = $6,
        completed_at = NOW()
      WHERE id = $7
    `, [
      assignments.length,
      results.successful.length,
      results.failed.length,
      results.conflicts.length,
      JSON.stringify(results.successful),
      JSON.stringify(results.conflicts),
      importId
    ]);
    
    // Audit bulk import completion
    await createAuditLog({
      tenantId: req.tenantId,
      action: 'bulk_import_completed',
      description: `Bulk import completed: ${results.successful.length} successful, ${results.failed.length} failed, ${results.conflicts.length} conflicts`,
      targetType: 'bulk_import',
      targetId: importId,
      source: 'api',
      apiKeyId: req.apiKey.id,
      metadata: {
        total: assignments.length,
        successful: results.successful.length,
        failed: results.failed.length,
        conflicts: results.conflicts.length
      }
    });
    
    await client.query('COMMIT');
    
    res.json({
      success: true,
      import_id: importId,
      summary: {
        total: assignments.length,
        successful: results.successful.length,
        failed: results.failed.length,
        conflicts: results.conflicts.length
      },
      results
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error in bulk import:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

// Get agent's allowed targets (for ticket creation validation)
app.get('/external/agent/:agentId/targets', authenticateApiKey, async (req, res) => {
  try {
    const { agentId } = req.params;
    const { assignment_type } = req.query;
    
    let query = `
      SELECT assignment_type, target_id, target_name, priority, is_primary,
        valid_from, valid_until, custom_fields
      FROM agent_assignments
      WHERE tenant_id = $1 AND agent_id = $2 AND is_active = true
        AND (valid_until IS NULL OR valid_until > NOW())
    `;
    
    const params = [req.tenantId, agentId];
    
    if (assignment_type) {
      query += ` AND assignment_type = $3`;
      params.push(assignment_type);
    }
    
    query += ` ORDER BY priority DESC, is_primary DESC`;
    
    const result = await pool.query(query, params);
    
    res.json({
      success: true,
      agent_id: agentId,
      assignments: result.rows,
      count: result.rows.length
    });
  } catch (error) {
    console.error('Error fetching agent targets:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// =====================================================
// INTERNAL TICKET INTEGRATION APIs (JWT Auth)
// =====================================================

// Validate if agent can be assigned to a target (internal - JWT auth)
app.post('/validate-access', authenticateToken, async (req, res) => {
  try {
    const { agent_id, assignment_type, target_id } = req.body;
    
    if (!agent_id || !assignment_type || !target_id) {
      return res.status(400).json({ 
        success: false, 
        has_access: false,
        message: 'agent_id, assignment_type, and target_id are required' 
      });
    }
    
    const result = await pool.query(`
      SELECT aa.*, u.name as agent_name, u.email as agent_email
      FROM agent_assignments aa
      LEFT JOIN users u ON aa.agent_id = u.id
      WHERE aa.tenant_id = $1 
        AND aa.agent_id = $2 
        AND aa.assignment_type = $3 
        AND aa.target_id = $4
        AND aa.is_active = true
        AND (aa.valid_until IS NULL OR aa.valid_until > NOW())
    `, [req.tenantId, agent_id, assignment_type, target_id]);
    
    const hasAccess = result.rows.length > 0;
    
    res.json({
      success: true,
      has_access: hasAccess,
      assignment: hasAccess ? result.rows[0] : null,
      message: hasAccess 
        ? `Agent is authorized for ${assignment_type}/${target_id}` 
        : `Agent is NOT authorized for ${assignment_type}/${target_id}`
    });
  } catch (error) {
    console.error('Error validating access:', error);
    res.status(500).json({ 
      success: false, 
      has_access: false, 
      message: error.message 
    });
  }
});

// Get all agents eligible for a specific target (for ticket assignment dropdown)
app.get('/eligible-agents/:assignmentType/:targetId', authenticateToken, async (req, res) => {
  try {
    const { assignmentType, targetId } = req.params;
    
    const result = await pool.query(`
      SELECT aa.agent_id, aa.priority, aa.is_primary,
             u.name as agent_name, u.email as agent_email
      FROM agent_assignments aa
      LEFT JOIN users u ON aa.agent_id = u.id
      WHERE aa.tenant_id = $1 
        AND aa.assignment_type = $2 
        AND aa.target_id = $3
        AND aa.is_active = true
        AND (aa.valid_until IS NULL OR aa.valid_until > NOW())
      ORDER BY aa.is_primary DESC, aa.priority ASC
    `, [req.tenantId, assignmentType, targetId]);
    
    res.json({
      success: true,
      eligible_agents: result.rows,
      count: result.rows.length,
      assignment_type: assignmentType,
      target_id: targetId
    });
  } catch (error) {
    console.error('Error fetching eligible agents:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Validate if agent can handle a ticket (checks multiple assignment types)
app.post('/validate-ticket-assignment', authenticateToken, async (req, res) => {
  try {
    const { agent_id, zone_id, region_id, device_id, location_id, department } = req.body;
    
    if (!agent_id) {
      return res.status(400).json({ 
        success: false, 
        can_handle: false,
        message: 'agent_id is required' 
      });
    }
    
    // Build checks for each provided assignment type
    const checks = [];
    if (zone_id) checks.push({ type: 'zone', id: zone_id });
    if (region_id) checks.push({ type: 'region', id: region_id });
    if (device_id) checks.push({ type: 'device', id: device_id });
    if (location_id) checks.push({ type: 'location', id: location_id });
    if (department) checks.push({ type: 'department', id: department });
    
    if (checks.length === 0) {
      // No assignment constraints - agent can handle
      return res.json({
        success: true,
        can_handle: true,
        message: 'No assignment constraints on this ticket',
        checked_types: []
      });
    }
    
    // Check if agent has at least one valid assignment for any of the targets
    for (const check of checks) {
      const result = await pool.query(`
        SELECT aa.*, u.name as agent_name, u.email as agent_email
        FROM agent_assignments aa
        LEFT JOIN users u ON aa.agent_id = u.id
        WHERE aa.tenant_id = $1 
          AND aa.agent_id = $2 
          AND aa.assignment_type = $3 
          AND aa.target_id = $4
          AND aa.is_active = true
          AND (aa.valid_until IS NULL OR aa.valid_until > NOW())
      `, [req.tenantId, agent_id, check.type, check.id]);
      
      if (result.rows.length > 0) {
        return res.json({
          success: true,
          can_handle: true,
          assignment: result.rows[0],
          matched_type: check.type,
          matched_target: check.id,
          message: `Agent is authorized via ${check.type}/${check.id}`
        });
      }
    }
    
    // No matching assignment found
    res.json({
      success: true,
      can_handle: false,
      checked_types: checks.map(c => c.type),
      message: `Agent does not have assignment for: ${checks.map(c => c.type).join(', ')}`
    });
  } catch (error) {
    console.error('Error validating ticket assignment:', error);
    res.status(500).json({ 
      success: false, 
      can_handle: false, 
      message: error.message 
    });
  }
});

// Validate if agent can raise ticket for target (external API - API Key auth)
app.post('/external/validate-access', authenticateApiKey, async (req, res) => {
  try {
    const { agent_id, assignment_type, target_id } = req.body;
    
    if (!agent_id || !assignment_type || !target_id) {
      return res.status(400).json({ 
        success: false, 
        error: 'agent_id, assignment_type, and target_id required' 
      });
    }
    
    const result = await pool.query(`
      SELECT id, priority, is_primary FROM agent_assignments
      WHERE tenant_id = $1 
        AND agent_id = $2 
        AND assignment_type = $3 
        AND target_id = $4
        AND is_active = true
        AND (valid_until IS NULL OR valid_until > NOW())
    `, [req.tenantId, agent_id, assignment_type, target_id]);
    
    const hasAccess = result.rows.length > 0;
    
    res.json({
      success: true,
      has_access: hasAccess,
      assignment: hasAccess ? result.rows[0] : null,
      message: hasAccess 
        ? `Agent is authorized for ${assignment_type}/${target_id}` 
        : `Agent is NOT authorized for ${assignment_type}/${target_id}`
    });
  } catch (error) {
    console.error('Error validating access:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// =====================================================
// API KEY MANAGEMENT
// =====================================================

// Generate new API key
app.post('/api-keys', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const { 
      key_name, description, permissions = ['read', 'write'],
      allowed_assignment_types, rate_limit_per_minute = 100, expires_in_days
    } = req.body;
    
    if (!key_name) {
      return res.status(400).json({ success: false, error: 'key_name required' });
    }
    
    // Generate random API key
    const apiKey = `fta_${crypto.randomBytes(32).toString('hex')}`;
    const keyPrefix = apiKey.substring(0, 8);
    const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
    
    const expiresAt = expires_in_days 
      ? new Date(Date.now() + expires_in_days * 24 * 60 * 60 * 1000) 
      : null;
    
    const result = await pool.query(`
      INSERT INTO assignment_api_keys (
        tenant_id, key_name, key_hash, key_prefix, permissions,
        allowed_assignment_types, rate_limit_per_minute, expires_at,
        description, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING id, key_name, key_prefix, permissions, allowed_assignment_types,
        rate_limit_per_minute, expires_at, description, created_at
    `, [
      req.tenantId, key_name, keyHash, keyPrefix, JSON.stringify(permissions),
      allowed_assignment_types, rate_limit_per_minute, expiresAt,
      description, req.user?.userId || req.user?.id
    ]);
    
    // Audit
    await createAuditLog({
      tenantId: req.tenantId,
      action: 'api_key_created',
      description: `API key "${key_name}" created`,
      actorId: req.user?.userId || req.user?.id,
      actorEmail: req.user?.email,
      actorRole: req.user?.role,
      actorIp: req.ip,
      targetType: 'api_key',
      targetId: result.rows[0].id,
      source: 'web'
    });
    
    res.status(201).json({
      success: true,
      data: {
        ...result.rows[0],
        api_key: apiKey // Only shown once!
      },
      warning: 'Save this API key securely. It will not be shown again.'
    });
  } catch (error) {
    console.error('Error creating API key:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// List API keys
app.get('/api-keys', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT id, key_name, key_prefix, permissions, allowed_assignment_types,
        rate_limit_per_minute, is_active, last_used_at, usage_count,
        expires_at, description, created_at, revoked_at
      FROM assignment_api_keys
      WHERE tenant_id = $1
      ORDER BY created_at DESC
    `, [req.tenantId]);
    
    res.json({ success: true, data: result.rows });
  } catch (error) {
    console.error('Error listing API keys:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Revoke API key
app.delete('/api-keys/:id', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const result = await pool.query(`
      UPDATE assignment_api_keys SET
        is_active = false,
        revoked_at = NOW(),
        revoked_by = $1
      WHERE id = $2 AND tenant_id = $3
      RETURNING *
    `, [req.user?.userId || req.user?.id, req.params.id, req.tenantId]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'API key not found' });
    }
    
    // Audit
    await createAuditLog({
      tenantId: req.tenantId,
      action: 'api_key_revoked',
      description: `API key "${result.rows[0].key_name}" revoked`,
      actorId: req.user?.userId || req.user?.id,
      actorEmail: req.user?.email,
      actorRole: req.user?.role,
      actorIp: req.ip,
      targetType: 'api_key',
      targetId: req.params.id,
      source: 'web'
    });
    
    res.json({ success: true, message: 'API key revoked successfully' });
  } catch (error) {
    console.error('Error revoking API key:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// =====================================================
// AUDIT LOG ENDPOINTS
// =====================================================

// Get audit logs
app.get('/audit-logs', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const { 
      action, actor_id, target_type, target_id,
      start_date, end_date, page = 1, limit = 100 
    } = req.query;
    
    const offset = (parseInt(page) - 1) * parseInt(limit);
    
    let query = `
      SELECT al.*, u.name as actor_name
      FROM assignment_audit_logs al
      LEFT JOIN users u ON al.actor_id = u.id
      WHERE al.tenant_id = $1
    `;
    
    const params = [req.tenantId];
    let paramIndex = 2;
    
    if (action) {
      query += ` AND al.action = $${paramIndex++}::audit_action`;
      params.push(action);
    }
    if (actor_id) {
      query += ` AND al.actor_id = $${paramIndex++}`;
      params.push(actor_id);
    }
    if (target_type) {
      query += ` AND al.target_type = $${paramIndex++}`;
      params.push(target_type);
    }
    if (target_id) {
      query += ` AND al.target_id = $${paramIndex++}`;
      params.push(target_id);
    }
    if (start_date) {
      query += ` AND al.created_at >= $${paramIndex++}`;
      params.push(start_date);
    }
    if (end_date) {
      query += ` AND al.created_at <= $${paramIndex++}`;
      params.push(end_date);
    }
    
    query += ` ORDER BY al.created_at DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
    params.push(parseInt(limit), offset);
    
    const result = await pool.query(query, params);
    
    res.json({
      success: true,
      data: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit)
      }
    });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get audit log statistics
app.get('/audit-logs/stats', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const { days = 30 } = req.query;
    
    const result = await pool.query(`
      SELECT 
        action,
        COUNT(*) as count,
        DATE_TRUNC('day', created_at) as date
      FROM assignment_audit_logs
      WHERE tenant_id = $1 AND created_at >= NOW() - INTERVAL '${parseInt(days)} days'
      GROUP BY action, DATE_TRUNC('day', created_at)
      ORDER BY date DESC, count DESC
    `, [req.tenantId]);
    
    // Summary
    const summary = await pool.query(`
      SELECT 
        action,
        COUNT(*) as total_count
      FROM assignment_audit_logs
      WHERE tenant_id = $1 AND created_at >= NOW() - INTERVAL '${parseInt(days)} days'
      GROUP BY action
    `, [req.tenantId]);
    
    res.json({
      success: true,
      data: {
        daily: result.rows,
        summary: summary.rows
      }
    });
  } catch (error) {
    console.error('Error fetching audit stats:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// =====================================================
// TARGETS MANAGEMENT (Zones/Regions/Devices)
// =====================================================

// Get all targets - combines data from multiple sources:
// 1. assignment_targets table (manually created)
// 2. configuration_items (CMDB - devices, servers, etc.)
// 3. custom_field_definitions (zones, regions from custom fields)
app.get('/targets', authenticateAny, async (req, res) => {
  try {
    const { target_type, parent_id, is_active = 'true', source } = req.query;
    
    let allTargets = [];
    
    // 1. Fetch from assignment_targets table
    if (!source || source === 'all' || source === 'manual') {
      let query = `
        SELECT id, tenant_id, target_type::text, target_id, target_name,
               parent_id, hierarchy_path, hierarchy_level, description,
               metadata, geo_location, is_active, created_at, updated_at,
               'manual' as source
        FROM assignment_targets WHERE tenant_id = $1
      `;
      const params = [req.tenantId];
      let paramIndex = 2;
      
      if (target_type) {
        query += ` AND target_type::text = $${paramIndex++}`;
        params.push(target_type);
      }
      if (parent_id) {
        query += ` AND parent_id = $${paramIndex++}`;
        params.push(parent_id);
      }
      if (is_active !== 'all') {
        query += ` AND is_active = $${paramIndex++}`;
        params.push(is_active === 'true');
      }
      
      const result = await pool.query(query, params);
      allTargets = allTargets.concat(result.rows);
    }
    
    // 2. Fetch from CMDB configuration_items (devices, servers, etc.)
    if (!source || source === 'all' || source === 'cmdb') {
      let cmdbQuery = `
        SELECT 
          id,
          tenant_id,
          CASE 
            WHEN type = 'server' THEN 'device'
            WHEN type = 'network' THEN 'device'
            WHEN type = 'database' THEN 'device'
            ELSE 'device'
          END as target_type,
          id::text as target_id,
          name as target_name,
          NULL as parent_id,
          '/' || type || 's/' || name as hierarchy_path,
          0 as hierarchy_level,
          'CMDB: ' || type as description,
          properties as metadata,
          NULL as geo_location,
          CASE WHEN status::text = 'active' THEN true ELSE false END as is_active,
          created_at,
          updated_at,
          'cmdb' as source
        FROM configuration_items 
        WHERE tenant_id = $1
      `;
      const cmdbParams = [req.tenantId];
      let cmdbParamIndex = 2;
      
      if (target_type === 'device') {
        // Only include CMDB items when specifically asking for devices
        if (is_active !== 'all') {
          cmdbQuery += ` AND status::text = $${cmdbParamIndex++}`;
          cmdbParams.push(is_active === 'true' ? 'active' : 'inactive');
        }
        
        const cmdbResult = await pool.query(cmdbQuery, cmdbParams);
        allTargets = allTargets.concat(cmdbResult.rows);
      } else if (!target_type) {
        // Include all CMDB items if no filter
        if (is_active !== 'all') {
          cmdbQuery += ` AND status::text = $${cmdbParamIndex++}`;
          cmdbParams.push(is_active === 'true' ? 'active' : 'inactive');
        }
        
        const cmdbResult = await pool.query(cmdbQuery, cmdbParams);
        allTargets = allTargets.concat(cmdbResult.rows);
      }
    }
    
    // 3. Fetch zones/regions from custom_field_definitions (select fields)
    if (!source || source === 'all' || source === 'custom_fields') {
      const customFieldsQuery = `
        SELECT id, name, field_type, options, category
        FROM custom_field_definitions 
        WHERE tenant_id = $1 
          AND field_type = 'select'
          AND (
            LOWER(name) LIKE '%zone%' 
            OR LOWER(name) LIKE '%region%'
            OR LOWER(name) LIKE '%location%'
            OR LOWER(name) LIKE '%department%'
            OR LOWER(name) LIKE '%area%'
            OR LOWER(name) LIKE '%site%'
          )
      `;
      
      const customFieldsResult = await pool.query(customFieldsQuery, [req.tenantId]);
      
      for (const field of customFieldsResult.rows) {
        if (field.options && field.options.options) {
          // Determine target type from field name
          let fieldTargetType = 'zone';
          const nameLower = field.name.toLowerCase();
          if (nameLower.includes('region')) fieldTargetType = 'region';
          else if (nameLower.includes('location')) fieldTargetType = 'location';
          else if (nameLower.includes('department')) fieldTargetType = 'department';
          
          // Only add if matches filter
          if (!target_type || target_type === fieldTargetType) {
            for (const option of field.options.options) {
              allTargets.push({
                id: `cf-${field.id}-${option}`.replace(/\s+/g, '-').toLowerCase(),
                tenant_id: req.tenantId,
                target_type: fieldTargetType,
                target_id: option.toLowerCase().replace(/\s+/g, '-'),
                target_name: option,
                parent_id: null,
                hierarchy_path: `/${fieldTargetType}s/${option}`,
                hierarchy_level: 0,
                description: `From custom field: ${field.name}`,
                metadata: { custom_field_id: field.id, custom_field_name: field.name, category: field.category },
                geo_location: null,
                is_active: true,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                source: 'custom_field'
              });
            }
          }
        }
      }
    }
    
    // Sort by hierarchy level and name
    allTargets.sort((a, b) => {
      if (a.hierarchy_level !== b.hierarchy_level) {
        return a.hierarchy_level - b.hierarchy_level;
      }
      return (a.target_name || '').localeCompare(b.target_name || '');
    });
    
    // Remove duplicates by target_id within same target_type
    const seen = new Set();
    const uniqueTargets = allTargets.filter(t => {
      const key = `${t.target_type}-${t.target_id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    
    res.json({ success: true, data: uniqueTargets });
  } catch (error) {
    console.error('Error fetching targets:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Sync targets from CMDB and custom fields into assignment_targets table
app.post('/targets/sync', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const { sources = ['cmdb', 'custom_fields'] } = req.body;
    let synced = { cmdb: 0, custom_fields: 0 };
    
    // Sync from CMDB
    if (sources.includes('cmdb')) {
      const cmdbResult = await pool.query(`
        INSERT INTO assignment_targets (tenant_id, target_type, target_id, target_name, description, metadata)
        SELECT 
          ci.tenant_id,
          'device'::assignment_type,
          ci.id::text,
          ci.name,
          'Synced from CMDB: ' || ci.type,
          ci.properties
        FROM configuration_items ci
        WHERE ci.tenant_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM assignment_targets at 
            WHERE at.tenant_id = ci.tenant_id 
              AND at.target_id = ci.id::text
          )
        ON CONFLICT (tenant_id, target_type, target_id) DO NOTHING
        RETURNING id
      `, [req.tenantId]);
      synced.cmdb = cmdbResult.rowCount;
    }
    
    // Sync from custom fields
    if (sources.includes('custom_fields')) {
      const customFieldsResult = await pool.query(`
        SELECT id, name, options
        FROM custom_field_definitions 
        WHERE tenant_id = $1 
          AND field_type = 'select'
          AND (
            LOWER(name) LIKE '%zone%' 
            OR LOWER(name) LIKE '%region%'
            OR LOWER(name) LIKE '%location%'
            OR LOWER(name) LIKE '%department%'
          )
      `, [req.tenantId]);
      
      for (const field of customFieldsResult.rows) {
        if (field.options && field.options.options) {
          let fieldTargetType = 'zone';
          const nameLower = field.name.toLowerCase();
          if (nameLower.includes('region')) fieldTargetType = 'region';
          else if (nameLower.includes('location')) fieldTargetType = 'location';
          else if (nameLower.includes('department')) fieldTargetType = 'department';
          
          for (const option of field.options.options) {
            try {
              await pool.query(`
                INSERT INTO assignment_targets (tenant_id, target_type, target_id, target_name, description, metadata)
                VALUES ($1, $2, $3, $4, $5, $6)
                ON CONFLICT (tenant_id, target_type, target_id) DO NOTHING
              `, [
                req.tenantId,
                fieldTargetType,
                option.toLowerCase().replace(/\s+/g, '-'),
                option,
                `From custom field: ${field.name}`,
                { custom_field_id: field.id, custom_field_name: field.name }
              ]);
              synced.custom_fields++;
            } catch (e) {
              // Ignore duplicates
            }
          }
        }
      }
    }
    
    res.json({ 
      success: true, 
      message: 'Targets synced successfully',
      synced 
    });
  } catch (error) {
    console.error('Error syncing targets:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Create target
app.post('/targets', authenticateAny, async (req, res) => {
  try {
    const {
      target_type, target_id, target_name, parent_id,
      description, metadata, geo_location
    } = req.body;
    
    if (!target_type || !target_id || !target_name) {
      return res.status(400).json({ 
        success: false, 
        error: 'target_type, target_id, and target_name required' 
      });
    }
    
    // Calculate hierarchy path
    let hierarchyPath = `/${target_type}s/${target_id}`;
    let hierarchyLevel = 0;
    
    if (parent_id) {
      const parentResult = await pool.query(`
        SELECT hierarchy_path, hierarchy_level FROM assignment_targets WHERE id = $1
      `, [parent_id]);
      
      if (parentResult.rows.length > 0) {
        hierarchyPath = `${parentResult.rows[0].hierarchy_path}/${target_id}`;
        hierarchyLevel = parentResult.rows[0].hierarchy_level + 1;
      }
    }
    
    const result = await pool.query(`
      INSERT INTO assignment_targets (
        tenant_id, target_type, target_id, target_name, parent_id,
        hierarchy_path, hierarchy_level, description, metadata, geo_location
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *
    `, [
      req.tenantId, target_type, target_id, target_name, parent_id,
      hierarchyPath, hierarchyLevel, description,
      metadata || {}, geo_location || null
    ]);
    
    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error('Error creating target:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// =====================================================
// Start Server
// =====================================================

// Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
watchPool(pool);
app.use(createErrorHandler({ service: 'agent-assignment' }));

app.listen(PORT, () => {
  console.log(`🎯 Agent Assignment Service running on port ${PORT}`);
  console.log(`   - Health check: http://localhost:${PORT}/health`);
  console.log(`   - Assignments: http://localhost:${PORT}/assignments`);
  console.log(`   - Conflicts: http://localhost:${PORT}/conflicts`);
  console.log(`   - External API: http://localhost:${PORT}/external/*`);
  console.log(`   - Audit logs: http://localhost:${PORT}/audit-logs`);
});

export { app, pool };
