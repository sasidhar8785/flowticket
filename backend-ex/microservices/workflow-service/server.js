import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { createDatabasePool, testConnection } from '../shared/database.js';
import { authenticateToken } from '../shared/auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import { requireFeature, FEATURES } from '../../shared/feature-gating.js';
import { emitToTenant, serviceSocketAuth } from '../../shared/socket-auth.js';
import {
  app,
  server,
  io,
  pool,
  generalLimiter,
  strictLimiter,
  authLimiter,
  validateAndSanitizeInput,
  validateWorkflowInput,
  errorHandler,
  isValidUUID,
  safeQuery
} from './enterprise-security.js';

console.log('⚙️ Starting Enterprise Workflow Service...');

// Performance monitoring middleware
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (duration > 1000) {
      console.log(`⚠️ Slow request: ${req.method} ${req.path} took ${duration}ms`);
    }
  });
  next();
});

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('workflow-service', { authenticate: authenticateToken }));

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// ========================================
// EXECUTION HISTORY, CANCEL, TEST RUN, APPROVALS, SCHEDULES
// Mounted first: these routes own /executions and /executions/:id (tenant scoped), and the fixed
// /workflows/{approvals,schedules,test} paths that must not be read as a workflow id.
// ========================================
app.use(createInboundRouter({
  db: pool,
  executionService,
  authenticateToken,
  tenantSettings,
  secretBox: { seal, open: openSecret, isConfigured: isSecretBoxConfigured },
  limiters: { general: generalLimiter, strict: strictLimiter }
}));

// domain event triggers (comment added, assignee / customer tier changed, SLA breach, escalation due)
const eventDispatcher = createEventDispatcher({ db: pool, executionService });
app.use(createEventRouter({ dispatcher: eventDispatcher }));

app.use(createOpsRouter({
  db: pool,
  service: executionService,
  approvals,
  scheduler: workflowScheduler,
  authenticateToken,
  limiters: { general: generalLimiter, strict: strictLimiter }
}));

// a saved / activated / deleted workflow may add or remove a schedule trigger: sync the durable schedules right away
app.use('/workflows', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    res.on('finish', () => { if (res.statusCode < 300) workflowScheduler.reconcileSoon(); });
  }
  next();
});

/**
 * POST /executions/:id/logs - Add log entry to execution step
 */
app.post('/executions/:executionId/steps/:stepId/logs', strictLimiter, authenticateToken, validateAndSanitizeInput, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { executionId, stepId } = req.params;
    const { level, message, data } = req.body;
    
    if (!isValidUUID(executionId) || !isValidUUID(stepId)) {
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid execution or step ID format' 
      });
    }
    
    // Validate log data
    const validLevels = ['info', 'warn', 'error', 'debug'];
    if (!validLevels.includes(level)) {
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid log level. Must be one of: ' + validLevels.join(', ')
      });
    }
    
    if (!message || typeof message !== 'string' || message.length > 1000) {
      return res.status(400).json({ 
        success: false, 
        error: 'Message is required and must be a string with max 1000 characters'
      });
    }
    
    // Verify step belongs to execution and tenant
    const verifyQuery = `
      SELECT wes.id 
      FROM workflow_execution_steps wes
      JOIN workflow_executions we ON wes.execution_id = we.id
      JOIN workflows w ON we.workflow_id = w.id
      WHERE wes.id = $1 AND we.id = $2 AND w.tenant_id = $3
    `;
    
    const verifyResult = await safeQuery(verifyQuery, [stepId, executionId, tenantId]);
    
    if (verifyResult.rows.length === 0) {
      return res.status(404).json({ 
        success: false, 
        error: 'Execution step not found' 
      });
    }
    
    // Insert log entry
    const insertLogQuery = `
      INSERT INTO workflow_execution_logs (step_id, level, message, data)
      VALUES ($1, $2, $3, $4)
      RETURNING *
    `;
    
    const logResult = await safeQuery(insertLogQuery, [stepId, level, message, data || null]);
    
    res.status(201).json({
      success: true,
      log: {
        id: logResult.rows[0].id,
        timestamp: logResult.rows[0].created_at,
        level: logResult.rows[0].level,
        message: logResult.rows[0].message,
        data: logResult.rows[0].data
      }
    });
  } catch (error) {
    console.error('Error adding execution log:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to add execution log',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// ========================================
// WORKFLOW MANAGEMENT API
// ========================================

/**
 * GET /workflows - Get all workflows for a tenant
 */
app.get('/workflows', generalLimiter, authenticateToken, validateAndSanitizeInput, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { status, limit = 50, offset = 0 } = req.query;
    
    // Validate query parameters
    const validatedLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 100);
    const validatedOffset = Math.max(parseInt(offset) || 0, 0);
    
    let query = `
      SELECT w.*, 
             COUNT(we.id) as execution_count,
             MAX(we.executed_at) as last_execution,
             COUNT(wt.id) as trigger_count
      FROM workflows w
      LEFT JOIN workflow_executions we ON w.id = we.workflow_id
      LEFT JOIN workflow_triggers wt ON w.id = wt.workflow_id AND wt.status = 'active'
      WHERE w.tenant_id = $1
    `;
    
    const params = [tenantId];
    
    if (status && ['draft', 'active', 'inactive', 'archived'].includes(status)) {
      query += ` AND w.status = $${params.length + 1}`;
      params.push(status);
    }
    
    query += `
      GROUP BY w.id
      ORDER BY w.updated_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;
    
    params.push(validatedLimit, validatedOffset);
    
    const result = await safeQuery(query, params);
    
    const workflows = result.rows.map(row => ({
      id: row.id,
      name: row.name,
      description: row.description,
      definition: row.definition,
      status: row.status,
      version: row.version,
      tags: row.tags || [],
      createdBy: row.created_by,
      updatedBy: row.updated_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      executionCount: parseInt(row.execution_count) || 0,
      lastExecution: row.last_execution,
      triggerCount: parseInt(row.trigger_count) || 0
    }));
    
    console.log(`✅ Retrieved ${workflows.length} workflows for tenant ${tenantId}`);
    
    res.json({
      success: true,
      data: workflows,
      total: workflows.length,
      limit: validatedLimit,
      offset: validatedOffset
    });
    
  } catch (error) {
    console.error('❌ Error fetching workflows:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch workflows'
    });
  }
});

/**
 * GET /workflows/:id - Get a specific workflow by ID
 */
app.get('/workflows/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow ID'
      });
    }
    
    const result = await pool.query(`
      SELECT w.*, 
             COUNT(we.id) as execution_count,
             MAX(we.executed_at) as last_execution
      FROM workflows w
      LEFT JOIN workflow_executions we ON w.id = we.workflow_id
      WHERE w.id = $1 AND w.tenant_id = $2
      GROUP BY w.id
    `, [id, tenantId]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }
    
    const row = result.rows[0];
    const workflow = {
      id: row.id,
      name: row.name,
      description: row.description,
      definition: row.definition,
      status: row.status,
      version: row.version,
      tags: row.tags || [],
      createdBy: row.created_by,
      updatedBy: row.updated_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      executionCount: parseInt(row.execution_count) || 0,
      lastExecution: row.last_execution
    };
    
    console.log(`✅ Retrieved workflow ${id} for tenant ${tenantId}`);
    
    res.json({
      success: true,
      data: workflow
    });
    
  } catch (error) {
    console.error('❌ Error fetching workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch workflow'
    });
  }
});

/**
 * POST /workflows - Create a new workflow
 */
const WORKFLOW_STATUSES = ['draft', 'active', 'inactive', 'archived'];
app.post('/workflows', strictLimiter, authenticateToken, validateAndSanitizeInput, validateWorkflowInput, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;
    const { name, description, definition, status = 'draft', tags = [] } = req.body;
    
    if (!name || !definition) {
      return res.status(400).json({
        success: false,
        error: 'Name and definition are required'
      });
    }
    if (typeof name !== 'string' || (description !== undefined && description !== null && typeof description !== 'string')) {
      return res.status(400).json({ success: false, error: 'Name and description must be text.' });
    }
    if (!WORKFLOW_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, error: `Status must be one of: ${WORKFLOW_STATUSES.join(', ')}.`, field: 'status' });
    }
    
    // Additional enterprise validation
    if (!definition.nodes || !Array.isArray(definition.nodes)) {
      return res.status(400).json({
        success: false,
        error: 'Definition must contain nodes array'
      });
    }

    // Check for duplicate names within tenant
    const duplicateCheck = await safeQuery(
      'SELECT id FROM workflows WHERE tenant_id = $1 AND name = $2',
      [tenantId, name]
    );

    if (duplicateCheck.rows.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'A workflow with this name already exists'
      });
    }
    
    const result = await safeQuery(`
      INSERT INTO workflows (tenant_id, name, description, definition, status, tags, created_by, updated_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
      RETURNING *
    `, [tenantId, name, description, JSON.stringify(definition), status, tags, userId]);
    
    const workflow = {
      id: result.rows[0].id,
      name: result.rows[0].name,
      description: result.rows[0].description,
      definition: result.rows[0].definition,
      status: result.rows[0].status,
      version: result.rows[0].version,
      tags: result.rows[0].tags || [],
      createdBy: result.rows[0].created_by,
      updatedBy: result.rows[0].updated_by,
      createdAt: result.rows[0].created_at,
      updatedAt: result.rows[0].updated_at
    };
    
    // Auto-create trigger based on workflow definition triggerType
    const triggerType = definition.triggerType || 'manual';
    if (triggerType !== 'manual' && status === 'active') {
      try {
        const triggerName = `${name} - ${triggerType.replace('_', ' ')} trigger`;
        await safeQuery(`
          INSERT INTO workflow_triggers (workflow_id, tenant_id, trigger_type, trigger_name, configuration, status)
          VALUES ($1, $2, $3, $4, $5, 'active')
          ON CONFLICT DO NOTHING
        `, [
          workflow.id, 
          tenantId, 
          triggerType.replace('-', '_'), 
          triggerName,
          JSON.stringify({
            conditions: definition.conditions || [],
            metadata: definition.metadata || {}
          })
        ]);
        
        console.log(`✅ Auto-created trigger (${triggerType}) for workflow ${workflow.id}`);
        
        // Reload triggers to activate the new one
        await triggerSystem.loadActiveTriggers();
      } catch (triggerError) {
        console.error('⚠️ Failed to auto-create trigger:', triggerError.message);
        // Don't fail workflow creation if trigger fails
      }
    }
    
    console.log(`✅ Created workflow ${workflow.id} for tenant ${tenantId}`);
    
    // Emit real-time update
    emitToTenant(io, tenantId, 'workflow_created', workflow);
    
    res.status(201).json({
      success: true,
      data: workflow
    });
    
  } catch (error) {
    console.error('❌ Error creating workflow:', error);
    
    if (error.code === '23505') { // Unique constraint violation
      return res.status(409).json({
        success: false,
        error: 'A workflow with this name already exists'
      });
    }
    
    res.status(500).json({
      success: false,
      error: 'Failed to create workflow'
    });
  }
});

/**
 * PUT /workflows/:id - Update an existing workflow
 */
app.put('/workflows/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;
    const { name, description, definition, status, tags } = req.body;
    if (status !== undefined && !WORKFLOW_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, error: `Status must be one of: ${WORKFLOW_STATUSES.join(', ')}.`, field: 'status' });
    }
    if ((name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 255)) || (description !== undefined && description !== null && (typeof description !== 'string' || description.length > 2000))) {
      return res.status(400).json({ success: false, error: 'Enter a name of up to 255 characters and a description of up to 2000 characters.' });
    }
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow ID'
      });
    }
    
    // Check if workflow exists
    const existingResult = await pool.query(
      'SELECT id FROM workflows WHERE id = $1 AND tenant_id = $2',
      [id, tenantId]
    );
    
    if (existingResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }
    
    // Build update query dynamically
    const updates = [];
    const values = [];
    let paramCount = 1;
    
    if (name !== undefined) {
      updates.push(`name = $${paramCount++}`);
      values.push(name);
    }
    if (description !== undefined) {
      updates.push(`description = $${paramCount++}`);
      values.push(description);
    }
    if (definition !== undefined) {
      updates.push(`definition = $${paramCount++}`);
      values.push(JSON.stringify(definition));
    }
    if (status !== undefined) {
      updates.push(`status = $${paramCount++}`);
      values.push(status);
    }
    if (tags !== undefined) {
      updates.push(`tags = $${paramCount++}`);
      values.push(tags);
    }
    
    updates.push(`updated_by = $${paramCount++}`);
    values.push(userId);
    updates.push(`updated_at = CURRENT_TIMESTAMP`);
    
    values.push(id, tenantId);
    
    const result = await pool.query(`
      UPDATE workflows 
      SET ${updates.join(', ')}
      WHERE id = $${paramCount++} AND tenant_id = $${paramCount++}
      RETURNING *
    `, values);
    
    const workflow = {
      id: result.rows[0].id,
      name: result.rows[0].name,
      description: result.rows[0].description,
      definition: result.rows[0].definition,
      status: result.rows[0].status,
      version: result.rows[0].version,
      tags: result.rows[0].tags || [],
      createdBy: result.rows[0].created_by,
      updatedBy: result.rows[0].updated_by,
      createdAt: result.rows[0].created_at,
      updatedAt: result.rows[0].updated_at
    };
    
    // Update or create trigger based on workflow definition
    const workflowDef = typeof result.rows[0].definition === 'string' 
      ? JSON.parse(result.rows[0].definition) 
      : result.rows[0].definition;
    const triggerType = workflowDef?.triggerType || definition?.triggerType || 'manual';
    
    try {
      // First delete existing trigger for this workflow
      await pool.query('DELETE FROM workflow_triggers WHERE workflow_id = $1', [id]);
      
      // Create new trigger if workflow is active and has auto-trigger type
      if (triggerType !== 'manual' && result.rows[0].status === 'active') {
        const triggerName = `${result.rows[0].name} - ${triggerType.replace('_', ' ')} trigger`;
        await pool.query(`
          INSERT INTO workflow_triggers (workflow_id, tenant_id, trigger_type, trigger_name, configuration, status)
          VALUES ($1, $2, $3, $4, $5, 'active')
        `, [
          id, 
          tenantId,
          triggerType.replace('-', '_'), 
          triggerName,
          JSON.stringify({
            conditions: workflowDef?.conditions || [],
            metadata: workflowDef?.metadata || {}
          })
        ]);
        
        console.log(`✅ Updated trigger (${triggerType}) for workflow ${id}`);
      }
      
      // Reload triggers to activate changes
      await triggerSystem.loadActiveTriggers();
    } catch (triggerError) {
      console.error('⚠️ Failed to update trigger:', triggerError.message);
    }
    
    console.log(`✅ Updated workflow ${id} for tenant ${tenantId}`);
    
    // Emit real-time update
    emitToTenant(io, tenantId, 'workflow_updated', workflow);
    
    res.json({
      success: true,
      data: workflow
    });
    
  } catch (error) {
    console.error('❌ Error updating workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update workflow'
    });
  }
});

/**
 * DELETE /workflows/:id - Delete a workflow
 */
app.delete('/workflows/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow ID'
      });
    }
    
    const result = await pool.query(`
      DELETE FROM workflows 
      WHERE id = $1 AND tenant_id = $2
      RETURNING id
    `, [id, tenantId]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }
    
    console.log(`✅ Deleted workflow ${id} for tenant ${tenantId}`);
    
    // Emit real-time update
    emitToTenant(io, tenantId, 'workflow_deleted', { id });
    
    res.json({
      success: true,
      message: 'Workflow deleted successfully'
    });
    
  } catch (error) {
    console.error('❌ Error deleting workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete workflow'
    });
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    service: 'Workflow Service',
    timestamp: new Date().toISOString()
  });
});

// ========================================
// WORKFLOW EXECUTION API
// ========================================

import { WorkflowExecutionEngine, executionService, approvals, workflowScheduler, tenantSettings } from './workflowEngine.js';
import { createOpsRouter } from './workflowOpsRoutes.js';
import { createInboundRouter } from './workflowInboundRoutes.js';
import { createEventDispatcher, eventFromComment, eventsFromTicketUpdate } from './workflowEvents.js';
import { createEventRouter } from './workflowEventRoutes.js';
import { seal, open as openSecret, isSecretBoxConfigured } from '../../shared/secret-box.js';
import { triggerSystem } from './triggerSystem.js';
import { workflowIntegration } from './workflow-integration.js';
import customFieldsRoutes from './custom-fields-routes.js';
import advancedManagementRoutes from './advanced-management-routes.js';
import { listStarterTemplates, getStarterTemplate } from './starterTemplates.js';
import { createErrorHandler, uuidParams } from '../../shared/validate.js';
import { watchPool } from '../../shared/db-input-errors.js';

// Initialize workflow integration system (includes fallback to original trigger system)
workflowIntegration.initialize().catch(console.error);

// Mount custom fields workflow routes
app.use('/api/custom-fields-workflows', customFieldsRoutes);

// Mount advanced management routes
app.use('/api/custom-fields-workflows', advancedManagementRoutes);

// Connect to ticket service for real-time events
// socket.io-client is only needed to listen to other services' events. It is not (yet) declared in
// package.json, so a missing install must not stop this service from booting.
let Client;
try {
  ({ io: Client } = await import('socket.io-client'));
} catch {
  console.warn('⚠️ [workflow-service] socket.io-client is not installed - cross-service event listening is DISABLED (run: npm i socket.io-client)');
  Client = () => ({ id: null, io: { engine: { transport: { name: 'none' } } }, on() { return this; }, emit() {}, disconnect() {} });
}

const ticketServiceClient = Client((process.env.TICKET_SERVICE_URL || (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://ticket-service:3002' : 'http://localhost:3002')), {
  auth: serviceSocketAuth(), // ticket-service refuses unauthenticated Socket.IO clients
  transports: ['polling', 'websocket'],
  timeout: 20000,
  forceNew: true,
  reconnection: true,
  reconnectionDelay: 5000,
  reconnectionDelayMax: 30000,
  // never give up: after a ticket-service restart the workflow triggers must come back by themselves
  reconnectionAttempts: Infinity
});

ticketServiceClient.on('connect', () => {
  console.log('🔌 Connected to ticket service for event listening');
  console.log(`📡 Socket ID: ${ticketServiceClient.id}`);
  console.log(`🔗 Transport: ${ticketServiceClient.io.engine.transport.name}`);
});

ticketServiceClient.on('ticket_created', async (eventData) => {
  console.log('🎫 Received ticket_created event:', eventData?.ticket?.id);
  if (!eventData?.ticket?.id || !eventData?.tenantId) {
    console.warn('⚠️ Ignoring ticket_created event without ticket/tenantId');
    return;
  }
  
  // Use the workflow integration layer for intelligent routing
  try {
    await workflowIntegration.handleTicketCreatedEvent(eventData.ticket, eventData.tenantId);
  } catch (error) {
    console.error('❌ Error handling ticket_created event:', error);
  }
});

// comment_added / assignee_changed / customer_tier_changed triggers (see workflowEvents.js); best effort
const dispatchDomainEvents = async (inputs) => {
  for (const input of inputs) {
    try { await eventDispatcher.dispatch(input); }
    catch (error) { console.error(`❌ Error handling ${input.type} event:`, error.message); }
  }
};

ticketServiceClient.on('comment_added', async (eventData) => {
  const input = eventFromComment(eventData);
  if (input) await dispatchDomainEvents([input]);
});

ticketServiceClient.on('ticket_updated', async (eventData) => {
  console.log('🎫 Received ticket_updated event:', eventData?.ticket?.id || eventData?.ticketId);
  // ticket-service also emits lightweight ticket_updated events (CI link/unlink) that carry no ticket snapshot
  if (!eventData?.ticket?.id || !eventData?.tenantId) return;
  await dispatchDomainEvents(eventsFromTicketUpdate(eventData));
  
  // Use the workflow integration layer for intelligent routing
  try {
    await workflowIntegration.handleTicketUpdatedEvent(eventData.ticket, eventData.tenantId, eventData.changes);
  } catch (error) {
    console.error('❌ Error handling ticket_updated event:', error);
  }
});

ticketServiceClient.on('disconnect', () => {
  console.log('🔌 Disconnected from ticket service');
});

ticketServiceClient.on('connect_error', (error) => {
  console.error('❌ Error connecting to ticket service:', error.message);
  console.error('🔍 Error details:', {
    description: error.description,
    context: error.context,
    type: error.type
  });
});

/**
 * POST /workflows/:id/execute - Execute a workflow
 */
app.post('/workflows/:id/execute', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    const { context = {} } = req.body;
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow ID'
      });
    }
    
    // Execute workflow
    const result = await WorkflowExecutionEngine.executeWorkflow(id, context, tenantId);
    
    console.log(`✅ Workflow ${id} executed successfully`);
    
    res.json({
      success: true,
      data: result,
      message: 'Workflow executed successfully'
    });
    
  } catch (error) {
    console.error('❌ Error executing workflow:', error);
    if (error && error.message === 'Workflow not found') {
      return res.status(404).json({ success: false, error: 'Workflow not found' });
    }
    // a step of the workflow failed (unknown action, bad value, missing ticket ...): its message is written for people, say it
    if (error && (error.nodeId || error.name === 'ActionError' || error.name === 'UnsupportedActionError')) {
      return res.status(422).json({ success: false, error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    res.status(500).json({
      success: false,
      error: 'Failed to execute workflow'
    });
  }
});

/**
 * GET /workflows/:id/executions - Get workflow execution history
 */
app.get('/workflows/:id/executions', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    const { limit = 50, offset = 0 } = req.query;
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow ID'
      });
    }
    
    const result = await pool.query(`
      SELECT we.*, w.name as workflow_name
      FROM workflow_executions we
      JOIN workflows w ON we.workflow_id = w.id
      WHERE we.workflow_id = $1 AND w.tenant_id = $2
      ORDER BY we.executed_at DESC
      LIMIT $3 OFFSET $4
    `, [id, tenantId, limit, offset]);
    
    const executions = result.rows.map(row => ({
      id: row.id,
      workflowId: row.workflow_id,
      workflowName: row.workflow_name,
      status: row.status,
      context: row.context,
      result: row.results,
      error: row.error_message,
      startedAt: row.executed_at,
      completedAt: row.completed_at
    }));
    
    console.log(`✅ Retrieved ${executions.length} executions for workflow ${id}`);
    
    res.json({
      success: true,
      data: executions,
      total: executions.length
    });
    
  } catch (error) {
    console.error('❌ Error fetching executions:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch executions'
    });
  }
});

// ========================================
// WORKFLOW TRIGGER MANAGEMENT
// ========================================

/**
 * GET /workflows/:id/triggers - Get triggers for a workflow
 */
app.get('/workflows/:id/triggers', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow ID'
      });
    }
    
    const result = await pool.query(`
      SELECT wt.*
      FROM workflow_triggers wt
      JOIN workflows w ON wt.workflow_id = w.id
      WHERE wt.workflow_id = $1 AND w.tenant_id = $2
      ORDER BY wt.created_at DESC
    `, [id, tenantId]);
    
    const triggers = result.rows.map(row => ({
      id: row.id,
      workflowId: row.workflow_id,
      triggerType: row.trigger_type,
      triggerName: row.trigger_name,
      config: row.configuration,
      status: row.status,
      lastTriggered: row.last_triggered,
      triggerCount: row.trigger_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
    
    console.log(`✅ Retrieved ${triggers.length} triggers for workflow ${id}`);
    
    res.json({
      success: true,
      data: triggers,
      total: triggers.length
    });
    
  } catch (error) {
    console.error('❌ Error fetching triggers:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch triggers'
    });
  }
});

/**
 * POST /workflows/:id/triggers - Create a new trigger
 */
app.post('/workflows/:id/triggers', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    const { triggerType, config, status = 'active' } = req.body;
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow ID'
      });
    }
    
    if (!triggerType || !config) {
      return res.status(400).json({
        success: false,
        error: 'Trigger type and config are required'
      });
    }
    
    // Verify workflow exists and belongs to tenant
    const workflowResult = await pool.query(
      'SELECT id FROM workflows WHERE id = $1 AND tenant_id = $2',
      [id, tenantId]
    );
    
    if (workflowResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }
    
    // Create trigger
    const result = await pool.query(`
      INSERT INTO workflow_triggers (workflow_id, tenant_id, trigger_type, trigger_name, configuration, status)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [id, tenantId, triggerType, `${triggerType}_trigger`, JSON.stringify(config), status]);
    
    const trigger = {
      id: result.rows[0].id,
      workflowId: result.rows[0].workflow_id,
      triggerType: result.rows[0].trigger_type,
      triggerName: result.rows[0].trigger_name,
      config: result.rows[0].configuration,
      status: result.rows[0].status,
      lastTriggered: result.rows[0].last_triggered,
      triggerCount: result.rows[0].trigger_count,
      createdAt: result.rows[0].created_at,
      updatedAt: result.rows[0].updated_at
    };
    
    // Setup trigger in trigger system if active
    if (status === 'active') {
      await workflowIntegration.setupTrigger({
        ...result.rows[0],
        tenant_id: tenantId
      });
    }
    
    console.log(`✅ Created trigger ${trigger.id} for workflow ${id}`);
    
    res.status(201).json({
      success: true,
      data: trigger
    });
    
  } catch (error) {
    console.error('❌ Error creating trigger:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create trigger'
    });
  }
});

/**
 * PUT /triggers/:id - Update a trigger
 */
app.put('/triggers/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    const { triggerType, config, status } = req.body;
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid trigger ID'
      });
    }
    
    // Verify trigger exists and belongs to tenant
    const existingResult = await pool.query(`
      SELECT wt.*, w.tenant_id
      FROM workflow_triggers wt
      JOIN workflows w ON wt.workflow_id = w.id
      WHERE wt.id = $1 AND w.tenant_id = $2
    `, [id, tenantId]);
    
    if (existingResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Trigger not found'
      });
    }
    
    // Build update query
    const updates = [];
    const values = [];
    let paramCount = 1;
    
    if (triggerType !== undefined) {
      updates.push(`trigger_type = $${paramCount++}`);
      values.push(triggerType);
    }
    if (config !== undefined) {
      updates.push(`configuration = $${paramCount++}`);
      values.push(JSON.stringify(config));
    }
    if (status !== undefined) {
      updates.push(`status = $${paramCount++}`);
      values.push(status);
    }
    
    updates.push(`updated_at = CURRENT_TIMESTAMP`);
    values.push(id);
    
    const result = await pool.query(`
      UPDATE workflow_triggers 
      SET ${updates.join(', ')}
      WHERE id = $${paramCount++}
      RETURNING *
    `, values);
    
    const trigger = {
      id: result.rows[0].id,
      workflowId: result.rows[0].workflow_id,
      triggerType: result.rows[0].trigger_type,
      triggerName: result.rows[0].trigger_name,
      config: result.rows[0].configuration,
      status: result.rows[0].status,
      lastTriggered: result.rows[0].last_triggered,
      triggerCount: result.rows[0].trigger_count,
      createdAt: result.rows[0].created_at,
      updatedAt: result.rows[0].updated_at
    };
    
    // Update trigger in trigger system
    await workflowIntegration.removeTrigger(id);
    if (trigger.status === 'active') {
      await workflowIntegration.setupTrigger({
        ...result.rows[0],
        tenant_id: tenantId
      });
    }
    
    console.log(`✅ Updated trigger ${id}`);
    
    res.json({
      success: true,
      data: trigger
    });
    
  } catch (error) {
    console.error('❌ Error updating trigger:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update trigger'
    });
  }
});

/**
 * DELETE /triggers/:id - Delete a trigger
 */
app.delete('/triggers/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid trigger ID'
      });
    }
    
    // Verify trigger exists and belongs to tenant
    const existingResult = await pool.query(`
      SELECT wt.id
      FROM workflow_triggers wt
      JOIN workflows w ON wt.workflow_id = w.id
      WHERE wt.id = $1 AND w.tenant_id = $2
    `, [id, tenantId]);
    
    if (existingResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Trigger not found'
      });
    }
    
    // Remove from trigger system
    await workflowIntegration.removeTrigger(id);
    
    // Delete from database
    await pool.query('DELETE FROM workflow_triggers WHERE id = $1', [id]);
    
    console.log(`✅ Deleted trigger ${id}`);
    
    res.json({
      success: true,
      message: 'Trigger deleted successfully'
    });
    
  } catch (error) {
    console.error('❌ Error deleting trigger:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete trigger'
    });
  }
});

/**
 * POST /triggers/:id/activate - Manually trigger a workflow
 */
app.post('/triggers/:id/activate', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;
    const { context = {} } = req.body;
    
    if (!isValidUUID(id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid trigger ID'
      });
    }
    
    // Verify trigger exists and belongs to tenant
    const triggerResult = await pool.query(`
      SELECT wt.*, w.tenant_id
      FROM workflow_triggers wt
      JOIN workflows w ON wt.workflow_id = w.id
      WHERE wt.id = $1 AND w.tenant_id = $2
    `, [id, tenantId]);
    
    if (triggerResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Trigger not found'
      });
    }
    
    // Activate trigger
    const result = await workflowIntegration.triggerWorkflow(id, {
      ...context,
      manualTrigger: true,
      triggeredBy: req.user.userId
    }, tenantId);
    
    console.log(`✅ Manually activated trigger ${id}`);
    
    res.json({
      success: true,
      data: result,
      message: 'Trigger activated successfully'
    });
    
  } catch (error) {
    console.error('❌ Error activating trigger:', error);
    res.status(500).json({
      success: false,
      error: `Failed to activate trigger: ${error.message}`
    });
  }
});

// ========================================
// WORKFLOW TEMPLATES API
// ========================================

/**
 * GET /workflow-templates - Get available workflow templates
 */
app.get('/workflow-templates', authenticateToken, async (req, res) => {
  try {
    // Platform-wide templates only: the table has no tenant column, so non-global rows must never be listed.
    const result = await pool.query(`
      SELECT * FROM workflow_templates
      WHERE is_global = TRUE
      ORDER BY name ASC
    `);

    const stored = result.rows.map(row => ({
      id: row.id,
      name: row.name,
      description: row.description,
      category: row.category,
      definition: row.template_definition,
      tags: row.tags || [],
      isStarter: false,
      createdAt: row.created_at
    }));
    const templates = [...listStarterTemplates(), ...stored];

    res.json({
      success: true,
      data: templates,
      total: templates.length
    });

  } catch (error) {
    console.error('❌ Error fetching templates:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch templates'
    });
  }
});

/**
 * POST /workflows/from-template - Create workflow from template
 */
app.post('/workflows/from-template', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;
    const { templateId, name, description } = req.body;
    
    if (!templateId || !name) {
      return res.status(400).json({
        success: false,
        error: 'Template ID and name are required'
      });
    }
    
    // Get template: a starter template shipped with the platform, or a global one from the table
    let template = getStarterTemplate(templateId);
    if (template) {
      template = { name: template.name, description: template.description, template_definition: template.definition, tags: template.tags };
    } else {
      const templateResult = await pool.query(
        'SELECT * FROM workflow_templates WHERE id::text = $1 AND is_global = TRUE',
        [String(templateId)]
      );
      if (templateResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'Template not found'
        });
      }
      template = templateResult.rows[0];
    }

    const duplicate = await pool.query('SELECT id FROM workflows WHERE tenant_id = $1 AND name = $2', [tenantId, name]);
    if (duplicate.rows.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'A workflow with this name already exists'
      });
    }
    
    // Create workflow from template
    const result = await pool.query(`
      INSERT INTO workflows (tenant_id, name, description, definition, status, tags, created_by, updated_by)
      VALUES ($1, $2, $3, $4, 'draft', $5, $6, $6)
      RETURNING *
    `, [tenantId, name, description || template.description, JSON.stringify(template.template_definition), template.tags || [], userId]);
    
    const workflow = {
      id: result.rows[0].id,
      name: result.rows[0].name,
      description: result.rows[0].description,
      definition: result.rows[0].definition,
      status: result.rows[0].status,
      version: result.rows[0].version,
      tags: result.rows[0].tags || [],
      createdBy: result.rows[0].created_by,
      updatedBy: result.rows[0].updated_by,
      createdAt: result.rows[0].created_at,
      updatedAt: result.rows[0].updated_at
    };
    
    console.log(`✅ Created workflow from template: ${workflow.id}`);
    
    res.status(201).json({
      success: true,
      data: workflow
    });
    
  } catch (error) {
    console.error('❌ Error creating workflow from template:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create workflow from template'
    });
  }
});

// ========================================
// CUSTOM FIELDS MANAGEMENT
// ========================================

// GET /custom-fields - Get all custom fields for tenant
app.get('/custom-fields', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { entity_type = 'ticket' } = req.query;

    const query = `
      SELECT *
      FROM custom_field_definitions 
      WHERE tenant_id = $1
      ORDER BY order_index ASC, created_at ASC
    `;

    const result = await pool.query(query, [tenantId]);

    console.log(`✅ Retrieved ${result.rows.length} custom fields for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching custom fields:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch custom fields'
    });
  }
});

// POST /custom-fields - Create custom field
app.post('/custom-fields', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const {
      name,
      field_type,
      options = null,
      is_required = false,
      display_order = 0
    } = req.body;

    // Only admins can create custom fields
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Only admins can create custom fields'
      });
    }

    if (!name || !field_type) {
      return res.status(400).json({
        success: false,
        error: 'Name and field_type are required'
      });
    }

    // Validate field type
    const validTypes = ['text', 'textarea', 'number', 'select', 'multi_select', 'date', 'datetime', 'boolean', 'email', 'url'];
    if (!validTypes.includes(field_type)) {
      return res.status(400).json({
        success: false,
        error: `Invalid field type. Must be one of: ${validTypes.join(', ')}`
      });
    }

    // Check if name already exists for this tenant (since we don't have field_key in the table)
    const existingQuery = `
      SELECT id FROM custom_field_definitions 
      WHERE tenant_id = $1 AND name = $2
    `;
    const existingResult = await pool.query(existingQuery, [tenantId, name]);

    if (existingResult.rows.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'A custom field with this name already exists'
      });
    }

    const insertQuery = `
      INSERT INTO custom_field_definitions (
        tenant_id, name, field_type, 
        options, required, order_index, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
      RETURNING *
    `;

    const result = await pool.query(insertQuery, [
      tenantId, name, field_type,
      JSON.stringify(options), is_required, display_order
    ]);

    console.log(`✅ Created custom field ${name} for tenant ${tenantId}`);

    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error creating custom field:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create custom field'
    });
  }
});

// PUT /custom-fields/:id - Update custom field
app.put('/custom-fields/:id', authenticateToken, async (req, res) => {
  try {
    const fieldId = req.params.id;
    const tenantId = req.user.tenantId;
    const updates = req.body;

    // Only admins can update custom fields
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Only admins can update custom fields'
      });
    }

    // Check if field exists and belongs to tenant
    const checkQuery = 'SELECT id FROM custom_fields WHERE id = $1 AND tenant_id = $2';
    const checkResult = await pool.query(checkQuery, [fieldId, tenantId]);

    if (checkResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Custom field not found'
      });
    }

    // Build dynamic update query
    const allowedFields = ['name', 'options', 'is_required', 'display_order', 'validation_rules'];
    const updateFields = [];
    const values = [];
    let paramIndex = 1;

    for (const [field, value] of Object.entries(updates)) {
      if (allowedFields.includes(field) && value !== undefined) {
        if (field === 'options' || field === 'validation_rules') {
          updateFields.push(`${field} = $${paramIndex}`);
          values.push(JSON.stringify(value));
        } else {
          updateFields.push(`${field} = $${paramIndex}`);
          values.push(value);
        }
        paramIndex++;
      }
    }

    if (updateFields.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No valid fields to update'
      });
    }

    updateFields.push(`updated_at = NOW()`);
    values.push(fieldId, tenantId);

    const updateQuery = `
      UPDATE custom_fields 
      SET ${updateFields.join(', ')}
      WHERE id = $${paramIndex} AND tenant_id = $${paramIndex + 1}
      RETURNING *
    `;

    const result = await pool.query(updateQuery, values);

    console.log(`✅ Updated custom field ${fieldId} for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error updating custom field:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update custom field'
    });
  }
});

// DELETE /custom-fields/:id - Delete custom field
app.delete('/custom-fields/:id', authenticateToken, async (req, res) => {
  try {
    const fieldId = req.params.id;
    const tenantId = req.user.tenantId;

    // Only admins can delete custom fields
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Only admins can delete custom fields'
      });
    }

    const deleteQuery = `
      DELETE FROM custom_fields 
      WHERE id = $1 AND tenant_id = $2
      RETURNING field_key
    `;

    const result = await pool.query(deleteQuery, [fieldId, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Custom field not found'
      });
    }

    console.log(`✅ Deleted custom field ${fieldId} for tenant ${tenantId}`);

    res.json({
      success: true,
      message: 'Custom field deleted successfully'
    });
  } catch (error) {
    console.error('Error deleting custom field:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete custom field'
    });
  }
});

// ========================================
// CUSTOM FIELD VALUES MANAGEMENT
// ========================================

// GET /entities/:entityType/:entityId/field-values - Get custom field values for entity
app.get('/entities/:entityType/:entityId/field-values', authenticateToken, async (req, res) => {
  try {
    const { entityType, entityId } = req.params;
    const tenantId = req.user.tenantId;

    const query = `
      SELECT 
        cfv.*,
        cf.name as field_name,
        cf.name as field_key,
        cf.field_type
      FROM custom_field_values cfv
      INNER JOIN custom_fields cf ON cfv.field_id = cf.id
      WHERE cfv.entity_type = $1 AND cfv.entity_id = $2 AND cf.tenant_id = $3
      ORDER BY cf.sort_order ASC
    `;

    const result = await pool.query(query, [entityType, entityId, tenantId]);

    console.log(`✅ Retrieved ${result.rows.length} field values for ${entityType} ${entityId}`);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching field values:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch field values'
    });
  }
});

// PUT /entities/:entityType/:entityId/field-values - Update custom field values for entity
app.put('/entities/:entityType/:entityId/field-values', authenticateToken, async (req, res) => {
  try {
    const { entityType, entityId } = req.params;
    const tenantId = req.user.tenantId;
    const { fieldValues } = req.body;

    if (!fieldValues || typeof fieldValues !== 'object') {
      return res.status(400).json({
        success: false,
        error: 'fieldValues object is required'
      });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      // Get all custom fields for this entity type
      const fieldsQuery = `
        SELECT id, field_key, field_type, is_required
        FROM custom_fields 
        WHERE tenant_id = $1 AND entity_type = $2
      `;

      const fieldsResult = await client.query(fieldsQuery, [tenantId, entityType]);
      const customFields = fieldsResult.rows;

      const updatedValues = [];

      for (const field of customFields) {
        const fieldValue = fieldValues[field.field_key];

        // Check required fields
        if (field.is_required && (fieldValue === undefined || fieldValue === null || fieldValue === '')) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            error: `Field ${field.field_key} is required`
          });
        }

        if (fieldValue !== undefined && fieldValue !== null) {
          // Upsert field value
          const upsertQuery = `
            INSERT INTO custom_field_values (field_id, entity_type, entity_id, value, created_at, updated_at)
            VALUES ($1, $2, $3, $4, NOW(), NOW())
            ON CONFLICT (field_id, entity_type, entity_id)
            DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
            RETURNING *
          `;

          const valueToStore = typeof fieldValue === 'object' ? JSON.stringify(fieldValue) : String(fieldValue);
          const result = await client.query(upsertQuery, [field.id, entityType, entityId, valueToStore]);
          updatedValues.push(result.rows[0]);
        }
      }

      await client.query('COMMIT');

      console.log(`✅ Updated ${updatedValues.length} field values for ${entityType} ${entityId}`);

      res.json({
        success: true,
        data: updatedValues
      });

    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

  } catch (error) {
    console.error('Error updating field values:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update field values'
    });
  }
});

// ========================================
// WORKFLOW AUTOMATION
// ========================================

// GET /workflows - Get all workflows for tenant
app.get('/workflows', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { is_active } = req.query;

    let query = `
      SELECT *
      FROM workflows 
      WHERE tenant_id = $1
    `;
    const params = [tenantId];

    if (is_active !== undefined) {
      query += ' AND is_active = $2';
      params.push(is_active === 'true');
    }

    query += ' ORDER BY created_at DESC';

    const result = await pool.query(query, params);

    console.log(`✅ Retrieved ${result.rows.length} workflows for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching workflows:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch workflows'
    });
  }
});

// POST /workflows - Create workflow
app.post('/workflows', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const {
      name,
      description,
      trigger_conditions,
      actions,
      is_active = true
    } = req.body;

    // Only admins can create workflows
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Only admins can create workflows'
      });
    }

    if (!name || !trigger_conditions || !actions) {
      return res.status(400).json({
        success: false,
        error: 'Name, trigger_conditions, and actions are required'
      });
    }

    const insertQuery = `
      INSERT INTO workflows (
        tenant_id, name, description, trigger_conditions, actions, is_active, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
      RETURNING *
    `;

    const result = await pool.query(insertQuery, [
      tenantId, name, description, 
      JSON.stringify(trigger_conditions), 
      JSON.stringify(actions), 
      is_active
    ]);

    console.log(`✅ Created workflow ${name} for tenant ${tenantId}`);

    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error creating workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create workflow'
    });
  }
});

// PUT /workflows/:id - Update workflow
app.put('/workflows/:id', authenticateToken, async (req, res) => {
  try {
    const workflowId = req.params.id;
    const tenantId = req.user.tenantId;
    const updates = req.body;

    // Only admins can update workflows
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Only admins can update workflows'
      });
    }

    // Check if workflow exists and belongs to tenant
    const checkQuery = 'SELECT id FROM workflows WHERE id = $1 AND tenant_id = $2';
    const checkResult = await pool.query(checkQuery, [workflowId, tenantId]);

    if (checkResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }

    // Build dynamic update query
    const allowedFields = ['name', 'description', 'trigger_conditions', 'actions', 'is_active'];
    const updateFields = [];
    const values = [];
    let paramIndex = 1;

    for (const [field, value] of Object.entries(updates)) {
      if (allowedFields.includes(field) && value !== undefined) {
        if (field === 'trigger_conditions' || field === 'actions') {
          updateFields.push(`${field} = $${paramIndex}`);
          values.push(JSON.stringify(value));
        } else {
          updateFields.push(`${field} = $${paramIndex}`);
          values.push(value);
        }
        paramIndex++;
      }
    }

    if (updateFields.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No valid fields to update'
      });
    }

    updateFields.push(`updated_at = NOW()`);
    values.push(workflowId, tenantId);

    const updateQuery = `
      UPDATE workflows 
      SET ${updateFields.join(', ')}
      WHERE id = $${paramIndex} AND tenant_id = $${paramIndex + 1}
      RETURNING *
    `;

    const result = await pool.query(updateQuery, values);

    console.log(`✅ Updated workflow ${workflowId} for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error updating workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update workflow'
    });
  }
});

// DELETE /workflows/:id - Delete workflow
app.delete('/workflows/:id', authenticateToken, async (req, res) => {
  try {
    const workflowId = req.params.id;
    const tenantId = req.user.tenantId;

    // Only admins can delete workflows
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Only admins can delete workflows'
      });
    }

    const deleteQuery = `
      DELETE FROM workflows 
      WHERE id = $1 AND tenant_id = $2
      RETURNING name
    `;

    const result = await pool.query(deleteQuery, [workflowId, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }

    console.log(`✅ Deleted workflow ${workflowId} for tenant ${tenantId}`);

    res.json({
      success: true,
      message: 'Workflow deleted successfully'
    });
  } catch (error) {
    console.error('Error deleting workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete workflow'
    });
  }
});

// POST /workflows/:id/execute - Manually execute workflow
app.post('/workflows/:id/execute', authenticateToken, async (req, res) => {
  try {
    const workflowId = req.params.id;
    const tenantId = req.user.tenantId;
    const { entityType, entityId, testMode = false } = req.body;

    // Only admins can execute workflows
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Only admins can execute workflows'
      });
    }

    // Get workflow
    const workflowQuery = 'SELECT * FROM workflows WHERE id = $1 AND tenant_id = $2';
    const workflowResult = await pool.query(workflowQuery, [workflowId, tenantId]);

    if (workflowResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }

    const workflow = workflowResult.rows[0];

    // Log execution attempt
    const logQuery = `
      INSERT INTO workflow_executions (
        workflow_id, entity_type, entity_id, status, executed_at, test_mode
      ) VALUES ($1, $2, $3, $4, NOW(), $5)
      RETURNING *
    `;

    const executionResult = await pool.query(logQuery, [
      workflowId, entityType, entityId, 'pending', testMode
    ]);

    const execution = executionResult.rows[0];

    console.log(`✅ ${testMode ? 'Test executed' : 'Executed'} workflow ${workflowId} for ${entityType} ${entityId}`);

    res.json({
      success: true,
      message: testMode ? 'Workflow test executed successfully' : 'Workflow executed successfully',
      data: {
        workflow: workflow,
        execution: execution,
        testMode
      }
    });
  } catch (error) {
    console.error('Error executing workflow:', error);
    if (error && (error.nodeId || error.name === 'ActionError' || error.name === 'UnsupportedActionError')) {
      return res.status(422).json({ success: false, error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    res.status(500).json({
      success: false,
      error: 'Failed to execute workflow'
    });
  }
});

// GET /workflow-executions - Get workflow execution history
app.get('/workflow-executions', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { workflow_id, status, limit = 50 } = req.query;

    let query = `
      SELECT 
        we.*,
        w.name as workflow_name
      FROM workflow_executions we
      INNER JOIN workflows w ON we.workflow_id = w.id
      WHERE w.tenant_id = $1
    `;
    const params = [tenantId];
    let paramIndex = 2;

    if (workflow_id) {
      query += ` AND we.workflow_id = $${paramIndex}`;
      params.push(workflow_id);
      paramIndex++;
    }

    if (status) {
      query += ` AND we.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    query += ` ORDER BY we.executed_at DESC LIMIT $${paramIndex}`;
    params.push(limit);

    const result = await pool.query(query, params);

    console.log(`✅ Retrieved ${result.rows.length} workflow executions for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching workflow executions:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch workflow executions'
    });
  }
});

// Error handling
uuidParams(app, 'id', 'workflowId', 'stepId', 'executionId'); // a malformed id is a 404, not a database error
watchPool(pool);
app.use(createErrorHandler({ service: 'workflow' }));

// ========================================
// WEBSOCKET REAL-TIME UPDATES
// ========================================

// WebSocket connection handling
io.on('connection', (socket) => {
  console.log('🔌 Client connected to workflow service');
  
  // Rooms are assigned from the verified token during the handshake (see enterprise-security.js); a client can
  // no longer join an arbitrary tenant room. 'join_tenant' is kept as a no-op for older clients.
  socket.on('join_tenant', () => {});
  
  socket.on('disconnect', () => {
    console.log('🔌 Client disconnected from workflow service');
  });
});

// Apply error handling middleware at the end
app.use(errorHandler);

const PORT = process.env.WORKFLOW_SERVICE_PORT || 3006;
server.listen(PORT, () => {
  console.log(`⚙️ Workflow Service running on port ${PORT}`);
  console.log(`📊 WebSocket server ready for real-time updates`);
  // durable scheduler: resumes paused executions, fires schedule triggers (all state is in PostgreSQL)
  if (process.env.WORKFLOW_SCHEDULER_ENABLED !== 'false') workflowScheduler.start();
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    workflowScheduler.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}

// Export for use by other modules
export { pool, io };
export default app;
