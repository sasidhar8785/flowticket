/**
 * Custom Fields Workflow API Routes
 * RESTful API for managing custom fields workflows
 * Enterprise-grade with comprehensive validation and security
 */

const express = require('express');
const router = express.Router();
const { Pool } = require('pg');
const EnhancedConditionEngine = require('../services/enhanced-condition-engine');
const WorkflowIntegration = require('../services/workflow-integration');

// Middleware for tenant isolation
const requireTenant = (req, res, next) => {
  const tenantId = req.headers['x-tenant-id'];
  if (!tenantId) {
    return res.status(400).json({
      success: false,
      error: 'Tenant ID is required in headers'
    });
  }
  req.tenantId = tenantId;
  next();
};

// Middleware for role-based access control
const requireRole = (roles) => {
  return (req, res, next) => {
    const userRole = req.user?.role;
    if (!userRole || !roles.includes(userRole)) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions'
      });
    }
    next();
  };
};

// Initialize services (these would be injected in real application)
let dbPool, conditionEngine, workflowIntegration;

const initializeServices = (pool) => {
  dbPool = pool;
  conditionEngine = new EnhancedConditionEngine(pool);
  workflowIntegration = new WorkflowIntegration(pool);
};

// =====================================================================
// WORKFLOW CREATION AND MANAGEMENT
// =====================================================================

/**
 * GET /api/custom-fields-workflows/
 * Get all workflows for tenant with custom fields support information
 */
router.get('/', requireTenant, async (req, res) => {
  try {
    const { page = 1, limit = 20, status = 'all', type = 'all' } = req.query;
    const offset = (page - 1) * limit;
    
    let statusFilter = '';
    if (status !== 'all') {
      statusFilter = status === 'active' ? 'AND w.is_active = true' : 'AND w.is_active = false';
    }
    
    let typeFilter = '';
    if (type === 'custom_fields') {
      typeFilter = `AND EXISTS (
        SELECT 1 FROM workflow_conditions wc 
        WHERE wc.workflow_id = w.id AND wc.condition_type = 'custom_field'
      )`;
    } else if (type === 'standard') {
      typeFilter = `AND NOT EXISTS (
        SELECT 1 FROM workflow_conditions wc 
        WHERE wc.workflow_id = w.id AND wc.condition_type = 'custom_field'
      )`;
    }
    
    const query = `
      SELECT 
        w.*,
        CASE 
          WHEN EXISTS (
            SELECT 1 FROM workflow_conditions wc 
            WHERE wc.workflow_id = w.id AND wc.condition_type = 'custom_field'
          ) THEN 'enhanced'
          ELSE 'standard'
        END as workflow_type,
        (
          SELECT COUNT(*) FROM workflow_conditions wc 
          WHERE wc.workflow_id = w.id
        ) as conditions_count,
        (
          SELECT COUNT(*) FROM workflow_actions wa 
          WHERE wa.workflow_id = w.id
        ) as actions_count,
        (
          SELECT COUNT(*) FROM workflow_execution_analytics wea 
          WHERE wea.workflow_id = w.id AND wea.executed_at > CURRENT_DATE - INTERVAL '30 days'
        ) as executions_last_30_days
      FROM workflows w
      WHERE w.tenant_id = $1 ${statusFilter} ${typeFilter}
      ORDER BY w.created_at DESC
      LIMIT $2 OFFSET $3
    `;
    
    const countQuery = `
      SELECT COUNT(*) 
      FROM workflows w
      WHERE w.tenant_id = $1 ${statusFilter} ${typeFilter}
    `;
    
    const [workflowsResult, countResult] = await Promise.all([
      dbPool.query(query, [req.tenantId, limit, offset]),
      dbPool.query(countQuery, [req.tenantId])
    ]);
    
    const workflows = workflowsResult.rows;
    const totalCount = parseInt(countResult.rows[0].count);
    
    res.json({
      success: true,
      data: {
        workflows,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total: totalCount,
          pages: Math.ceil(totalCount / limit)
        }
      }
    });
    
  } catch (error) {
    console.error('Error fetching workflows:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch workflows'
    });
  }
});

/**
 * POST /api/custom-fields-workflows/
 * Create a new workflow with custom fields support
 */
router.post('/', requireTenant, requireRole(['admin', 'manager']), async (req, res) => {
  const client = await dbPool.connect();
  
  try {
    await client.query('BEGIN');
    
    const {
      name,
      description,
      trigger_event,
      is_active = true,
      priority = 0,
      conditions = [],
      actions = []
    } = req.body;
    
    // Validate input
    if (!name || !trigger_event) {
      return res.status(400).json({
        success: false,
        error: 'Name and trigger event are required'
      });
    }
    
    // Validate conditions
    for (const condition of conditions) {
      const validation = await conditionEngine.validateCondition(condition);
      if (!validation.valid) {
        return res.status(400).json({
          success: false,
          error: `Invalid condition: ${validation.error}`
        });
      }
    }
    
    // Create workflow
    const workflowQuery = `
      INSERT INTO workflows (
        tenant_id, name, description, trigger_event, 
        is_active, priority, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `;
    
    const workflowResult = await client.query(workflowQuery, [
      req.tenantId,
      name,
      description,
      trigger_event,
      is_active,
      priority,
      req.user?.id
    ]);
    
    const workflow = workflowResult.rows[0];
    
    // Create conditions
    for (let i = 0; i < conditions.length; i++) {
      const condition = conditions[i];
      const conditionQuery = `
        INSERT INTO workflow_conditions (
          workflow_id, field, operator, value, 
          condition_type, custom_field_config
        ) VALUES ($1, $2, $3, $4, $5, $6)
      `;
      
      await client.query(conditionQuery, [
        workflow.id,
        condition.field,
        condition.operator,
        condition.value,
        condition.condition_type || 'standard',
        condition.custom_field_config ? JSON.stringify(condition.custom_field_config) : null
      ]);
    }
    
    // Create actions
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      const actionQuery = `
        INSERT INTO workflow_actions (
          workflow_id, action_type, action_config, sequence_order
        ) VALUES ($1, $2, $3, $4)
      `;
      
      await client.query(actionQuery, [
        workflow.id,
        action.action_type,
        JSON.stringify(action.action_config),
        i + 1
      ]);
    }
    
    await client.query('COMMIT');
    
    // Clear workflow cache
    workflowIntegration.enhancedTriggerSystem.clearWorkflowCache(req.tenantId);
    
    res.status(201).json({
      success: true,
      data: {
        workflow,
        message: 'Workflow created successfully'
      }
    });
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error creating workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create workflow'
    });
  } finally {
    client.release();
  }
});

/**
 * GET /api/custom-fields-workflows/:id
 * Get workflow details with conditions and actions
 */
router.get('/:id', requireTenant, async (req, res) => {
  try {
    const workflowId = req.params.id;
    
    // Get workflow details
    const workflowQuery = `
      SELECT w.*, 
        CASE 
          WHEN EXISTS (
            SELECT 1 FROM workflow_conditions wc 
            WHERE wc.workflow_id = w.id AND wc.condition_type = 'custom_field'
          ) THEN 'enhanced'
          ELSE 'standard'
        END as workflow_type
      FROM workflows w
      WHERE w.id = $1 AND w.tenant_id = $2
    `;
    
    const workflowResult = await dbPool.query(workflowQuery, [workflowId, req.tenantId]);
    
    if (workflowResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }
    
    const workflow = workflowResult.rows[0];
    
    // Get conditions
    const conditionsQuery = `
      SELECT * FROM workflow_conditions
      WHERE workflow_id = $1
      ORDER BY id ASC
    `;
    
    const conditionsResult = await dbPool.query(conditionsQuery, [workflowId]);
    
    // Get actions
    const actionsQuery = `
      SELECT * FROM workflow_actions
      WHERE workflow_id = $1
      ORDER BY sequence_order ASC, id ASC
    `;
    
    const actionsResult = await dbPool.query(actionsQuery, [workflowId]);
    
    // Get execution statistics
    const statsQuery = `
      SELECT 
        COUNT(*) as total_executions,
        COUNT(CASE WHEN success = true THEN 1 END) as successful_executions,
        AVG(execution_time_ms) as avg_execution_time,
        MAX(executed_at) as last_execution
      FROM workflow_execution_analytics
      WHERE workflow_id = $1 AND tenant_id = $2
    `;
    
    const statsResult = await dbPool.query(statsQuery, [workflowId, req.tenantId]);
    
    res.json({
      success: true,
      data: {
        workflow,
        conditions: conditionsResult.rows,
        actions: actionsResult.rows,
        statistics: statsResult.rows[0]
      }
    });
    
  } catch (error) {
    console.error('Error fetching workflow details:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch workflow details'
    });
  }
});

/**
 * PUT /api/custom-fields-workflows/:id
 * Update workflow configuration
 */
router.put('/:id', requireTenant, requireRole(['admin', 'manager']), async (req, res) => {
  const client = await dbPool.connect();
  
  try {
    await client.query('BEGIN');
    
    const workflowId = req.params.id;
    const {
      name,
      description,
      trigger_event,
      is_active,
      priority,
      conditions = [],
      actions = []
    } = req.body;
    
    // Verify workflow exists and belongs to tenant
    const existingQuery = `
      SELECT id FROM workflows 
      WHERE id = $1 AND tenant_id = $2
    `;
    
    const existingResult = await client.query(existingQuery, [workflowId, req.tenantId]);
    
    if (existingResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }
    
    // Update workflow
    const updateQuery = `
      UPDATE workflows 
      SET name = $1, description = $2, trigger_event = $3, 
          is_active = $4, priority = $5, updated_at = CURRENT_TIMESTAMP
      WHERE id = $6 AND tenant_id = $7
      RETURNING *
    `;
    
    const updateResult = await client.query(updateQuery, [
      name,
      description,
      trigger_event,
      is_active,
      priority,
      workflowId,
      req.tenantId
    ]);
    
    // Delete existing conditions and actions
    await client.query('DELETE FROM workflow_conditions WHERE workflow_id = $1', [workflowId]);
    await client.query('DELETE FROM workflow_actions WHERE workflow_id = $1', [workflowId]);
    
    // Recreate conditions
    for (const condition of conditions) {
      const validation = await conditionEngine.validateCondition(condition);
      if (!validation.valid) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          error: `Invalid condition: ${validation.error}`
        });
      }
      
      const conditionQuery = `
        INSERT INTO workflow_conditions (
          workflow_id, field, operator, value, 
          condition_type, custom_field_config
        ) VALUES ($1, $2, $3, $4, $5, $6)
      `;
      
      await client.query(conditionQuery, [
        workflowId,
        condition.field,
        condition.operator,
        condition.value,
        condition.condition_type || 'standard',
        condition.custom_field_config ? JSON.stringify(condition.custom_field_config) : null
      ]);
    }
    
    // Recreate actions
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      const actionQuery = `
        INSERT INTO workflow_actions (
          workflow_id, action_type, action_config, sequence_order
        ) VALUES ($1, $2, $3, $4)
      `;
      
      await client.query(actionQuery, [
        workflowId,
        action.action_type,
        JSON.stringify(action.action_config),
        i + 1
      ]);
    }
    
    await client.query('COMMIT');
    
    // Clear workflow cache
    workflowIntegration.enhancedTriggerSystem.clearWorkflowCache(req.tenantId);
    
    res.json({
      success: true,
      data: {
        workflow: updateResult.rows[0],
        message: 'Workflow updated successfully'
      }
    });
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error updating workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update workflow'
    });
  } finally {
    client.release();
  }
});

/**
 * DELETE /api/custom-fields-workflows/:id
 * Delete workflow
 */
router.delete('/:id', requireTenant, requireRole(['admin', 'manager']), async (req, res) => {
  const client = await dbPool.connect();
  
  try {
    await client.query('BEGIN');
    
    const workflowId = req.params.id;
    
    // Check if workflow exists and belongs to tenant
    const checkQuery = `
      SELECT id, name FROM workflows 
      WHERE id = $1 AND tenant_id = $2
    `;
    
    const checkResult = await client.query(checkQuery, [workflowId, req.tenantId]);
    
    if (checkResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }
    
    // Delete workflow conditions and actions (cascading)
    await client.query('DELETE FROM workflow_conditions WHERE workflow_id = $1', [workflowId]);
    await client.query('DELETE FROM workflow_actions WHERE workflow_id = $1', [workflowId]);
    
    // Delete workflow
    await client.query('DELETE FROM workflows WHERE id = $1 AND tenant_id = $2', [workflowId, req.tenantId]);
    
    await client.query('COMMIT');
    
    // Clear workflow cache
    workflowIntegration.enhancedTriggerSystem.clearWorkflowCache(req.tenantId);
    
    res.json({
      success: true,
      message: `Workflow "${checkResult.rows[0].name}" deleted successfully`
    });
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error deleting workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete workflow'
    });
  } finally {
    client.release();
  }
});

// =====================================================================
// CUSTOM FIELDS INTEGRATION
// =====================================================================

/**
 * GET /api/custom-fields-workflows/custom-fields
 * Get available custom fields for workflow configuration
 */
router.get('/custom-fields', requireTenant, async (req, res) => {
  try {
    const query = `
      SELECT 
        field_name,
        field_type,
        field_config,
        workflow_enabled,
        workflow_usage_count,
        last_workflow_usage,
        is_required,
        description
      FROM custom_fields
      WHERE tenant_id = $1 AND is_active = true
      ORDER BY field_name ASC
    `;
    
    const result = await dbPool.query(query, [req.tenantId]);
    const customFields = result.rows;
    
    // Get supported operators for each field type
    const fieldsWithOperators = customFields.map(field => ({
      ...field,
      supported_operators: conditionEngine.getSupportedOperators(field.field_type)
    }));
    
    res.json({
      success: true,
      data: {
        custom_fields: fieldsWithOperators,
        total_count: customFields.length,
        workflow_enabled_count: customFields.filter(f => f.workflow_enabled).length
      }
    });
    
  } catch (error) {
    console.error('Error fetching custom fields:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch custom fields'
    });
  }
});

/**
 * GET /api/custom-fields-workflows/custom-fields/:fieldName/operators
 * Get supported operators for a specific custom field
 */
router.get('/custom-fields/:fieldName/operators', requireTenant, async (req, res) => {
  try {
    const fieldName = req.params.fieldName;
    
    // Get field type
    const fieldType = await conditionEngine.getFieldType(fieldName, req.tenantId);
    
    if (!fieldType) {
      return res.status(404).json({
        success: false,
        error: 'Custom field not found'
      });
    }
    
    const operators = conditionEngine.getSupportedOperators(fieldType);
    
    res.json({
      success: true,
      data: {
        field_name: fieldName,
        field_type: fieldType,
        supported_operators: operators
      }
    });
    
  } catch (error) {
    console.error('Error fetching field operators:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch field operators'
    });
  }
});

// =====================================================================
// WORKFLOW VALIDATION AND TESTING
// =====================================================================

/**
 * POST /api/custom-fields-workflows/validate
 * Validate workflow configuration before saving
 */
router.post('/validate', requireTenant, async (req, res) => {
  try {
    const { conditions = [], actions = [] } = req.body;
    
    const validationResults = {
      valid: true,
      errors: [],
      warnings: []
    };
    
    // Validate conditions
    for (let i = 0; i < conditions.length; i++) {
      const condition = conditions[i];
      const validation = await conditionEngine.validateCondition(condition);
      
      if (!validation.valid) {
        validationResults.valid = false;
        validationResults.errors.push(`Condition ${i + 1}: ${validation.error}`);
      }
    }
    
    // Validate actions
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      
      if (!action.action_type) {
        validationResults.valid = false;
        validationResults.errors.push(`Action ${i + 1}: Action type is required`);
      }
      
      if (!action.action_config || Object.keys(action.action_config).length === 0) {
        validationResults.valid = false;
        validationResults.errors.push(`Action ${i + 1}: Action configuration is required`);
      }
    }
    
    // Check for performance warnings
    if (conditions.length > 10) {
      validationResults.warnings.push('Large number of conditions may impact performance');
    }
    
    res.json({
      success: true,
      data: validationResults
    });
    
  } catch (error) {
    console.error('Error validating workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to validate workflow'
    });
  }
});

/**
 * POST /api/custom-fields-workflows/test
 * Test workflow against a specific ticket
 */
router.post('/test', requireTenant, async (req, res) => {
  try {
    const { workflow_config, ticket_id } = req.body;
    
    if (!workflow_config || !ticket_id) {
      return res.status(400).json({
        success: false,
        error: 'Workflow configuration and ticket ID are required'
      });
    }
    
    // Test condition evaluation
    const startTime = Date.now();
    const conditionsResult = await conditionEngine.evaluateConditions(
      ticket_id,
      workflow_config.conditions || [],
      req.tenantId
    );
    const executionTime = Date.now() - startTime;
    
    res.json({
      success: true,
      data: {
        conditions_met: conditionsResult,
        execution_time_ms: executionTime,
        would_execute: conditionsResult,
        test_timestamp: new Date().toISOString()
      }
    });
    
  } catch (error) {
    console.error('Error testing workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to test workflow'
    });
  }
});

// =====================================================================
// SYSTEM STATUS AND ANALYTICS
// =====================================================================

/**
 * GET /api/custom-fields-workflows/system/status
 * Get enhanced workflow system status
 */
router.get('/system/status', requireTenant, async (req, res) => {
  try {
    // Get system configuration
    const configQuery = `
      SELECT * FROM workflow_system_config
      WHERE tenant_id = $1
    `;
    
    const configResult = await dbPool.query(configQuery, [req.tenantId]);
    const systemConfig = configResult.rows[0] || {
      enhanced_system_enabled: false,
      custom_fields_enabled: false
    };
    
    // Get workflow statistics
    const statsQuery = `
      SELECT 
        COUNT(*) as total_workflows,
        COUNT(CASE WHEN is_active = true THEN 1 END) as active_workflows,
        COUNT(CASE WHEN EXISTS (
          SELECT 1 FROM workflow_conditions wc 
          WHERE wc.workflow_id = w.id AND wc.condition_type = 'custom_field'
        ) THEN 1 END) as enhanced_workflows
      FROM workflows w
      WHERE w.tenant_id = $1
    `;
    
    const statsResult = await dbPool.query(statsQuery, [req.tenantId]);
    const workflowStats = statsResult.rows[0];
    
    // Get performance metrics
    const performanceMetrics = workflowIntegration ? workflowIntegration.getPerformanceMetrics() : {};
    
    res.json({
      success: true,
      data: {
        system_config: systemConfig,
        workflow_statistics: workflowStats,
        performance_metrics: performanceMetrics,
        enhanced_system_enabled: systemConfig.enhanced_system_enabled,
        custom_fields_enabled: systemConfig.custom_fields_enabled
      }
    });
    
  } catch (error) {
    console.error('Error fetching system status:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch system status'
    });
  }
});

/**
 * GET /api/custom-fields-workflows/analytics/execution
 * Get workflow execution analytics
 */
router.get('/analytics/execution', requireTenant, async (req, res) => {
  try {
    const { days = 30, workflow_id = null } = req.query;
    
    let workflowFilter = '';
    const queryParams = [req.tenantId, days];
    
    if (workflow_id) {
      workflowFilter = 'AND wea.workflow_id = $3';
      queryParams.push(workflow_id);
    }
    
    const query = `
      SELECT 
        DATE(wea.executed_at) as execution_date,
        COUNT(*) as total_executions,
        COUNT(CASE WHEN wea.success = true THEN 1 END) as successful_executions,
        AVG(wea.execution_time_ms) as avg_execution_time,
        COUNT(CASE WHEN wea.custom_conditions_count > 0 THEN 1 END) as custom_field_executions
      FROM workflow_execution_analytics wea
      WHERE wea.tenant_id = $1 
        AND wea.executed_at > CURRENT_DATE - INTERVAL '$2 days'
        ${workflowFilter}
      GROUP BY DATE(wea.executed_at)
      ORDER BY execution_date DESC
    `;
    
    const result = await dbPool.query(query, queryParams);
    
    res.json({
      success: true,
      data: {
        analytics: result.rows,
        period_days: parseInt(days),
        workflow_id: workflow_id
      }
    });
    
  } catch (error) {
    console.error('Error fetching execution analytics:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch execution analytics'
    });
  }
});

// =====================================================================
// SYSTEM CONFIGURATION
// =====================================================================

/**
 * PUT /api/custom-fields-workflows/system/config
 * Update system configuration
 */
router.put('/system/config', requireTenant, requireRole(['admin']), async (req, res) => {
  try {
    const {
      enhanced_system_enabled,
      custom_fields_enabled,
      analytics_enabled,
      backup_retention_days,
      max_custom_conditions_per_workflow,
      max_execution_time_ms
    } = req.body;
    
    const query = `
      INSERT INTO workflow_system_config (
        tenant_id, enhanced_system_enabled, custom_fields_enabled,
        analytics_enabled, backup_retention_days, 
        max_custom_conditions_per_workflow, max_execution_time_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (tenant_id) DO UPDATE SET
        enhanced_system_enabled = EXCLUDED.enhanced_system_enabled,
        custom_fields_enabled = EXCLUDED.custom_fields_enabled,
        analytics_enabled = EXCLUDED.analytics_enabled,
        backup_retention_days = EXCLUDED.backup_retention_days,
        max_custom_conditions_per_workflow = EXCLUDED.max_custom_conditions_per_workflow,
        max_execution_time_ms = EXCLUDED.max_execution_time_ms,
        updated_at = CURRENT_TIMESTAMP
      RETURNING *
    `;
    
    const result = await dbPool.query(query, [
      req.tenantId,
      enhanced_system_enabled,
      custom_fields_enabled,
      analytics_enabled,
      backup_retention_days || 90,
      max_custom_conditions_per_workflow || 50,
      max_execution_time_ms || 5000
    ]);
    
    // Clear cache to pick up new configuration
    if (workflowIntegration) {
      workflowIntegration.systemConfig.delete(req.tenantId);
    }
    
    res.json({
      success: true,
      data: {
        config: result.rows[0],
        message: 'System configuration updated successfully'
      }
    });
    
  } catch (error) {
    console.error('Error updating system configuration:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update system configuration'
    });
  }
});

// =====================================================================
// ERROR HANDLING
// =====================================================================

// Global error handler for this router
router.use((error, req, res, next) => {
  console.error('Custom Fields Workflow API Error:', error);
  
  if (error.code === '23505') { // PostgreSQL unique violation
    return res.status(409).json({
      success: false,
      error: 'Resource already exists'
    });
  }
  
  if (error.code === '23503') { // PostgreSQL foreign key violation
    return res.status(400).json({
      success: false,
      error: 'Invalid reference to related resource'
    });
  }
  
  res.status(500).json({
    success: false,
    error: 'Internal server error'
  });
});

// Initialize services with database pool
router.initializeServices = initializeServices;

module.exports = router;
