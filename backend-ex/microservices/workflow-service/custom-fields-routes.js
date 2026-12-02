/**
 * Custom Fields Workflow API Routes
 * 
 * This module provides API endpoints for managing workflows with custom fields support
 */

import express from 'express';
import { workflowIntegration } from './workflow-integration.js';
import enhancedConditionEngine from './enhanced-condition-engine.js';

const router = express.Router();

/**
 * Get system status and capabilities
 */
router.get('/status', async (req, res) => {
  try {
    const status = workflowIntegration.getSystemStatus();
    const healthCheck = await workflowIntegration.healthCheck();
    
    res.json({
      success: true,
      data: {
        ...status,
        health: healthCheck,
        timestamp: new Date().toISOString()
      }
    });
    
  } catch (error) {
    console.error('Error getting workflow status:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get workflow status',
      details: error.message
    });
  }
});

/**
 * Get available custom fields for a tenant
 */
router.get('/custom-fields', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'] || req.query.tenant_id;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    const customFields = await enhancedConditionEngine.getCustomFieldDefinitions(tenantId);
    
    res.json({
      success: true,
      data: {
        tenant_id: tenantId,
        custom_fields: customFields,
        count: customFields.length
      }
    });
    
  } catch (error) {
    console.error('Error getting custom fields:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get custom fields',
      details: error.message
    });
  }
});

/**
 * Validate workflow configuration with custom fields
 */
router.post('/validate', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'] || req.body.tenant_id;
    const { workflow_config } = req.body;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    if (!workflow_config) {
      return res.status(400).json({
        success: false,
        error: 'Workflow configuration is required'
      });
    }
    
    const validation = await workflowIntegration.validateWorkflowConfiguration(
      workflow_config, 
      tenantId
    );
    
    res.json({
      success: validation.valid,
      data: validation,
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error('Error validating workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to validate workflow configuration',
      details: error.message
    });
  }
});

/**
 * Create workflow with custom fields support
 */
router.post('/workflows', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'] || req.body.tenant_id;
    const workflowData = req.body;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    // Validate configuration first
    const validation = await workflowIntegration.validateWorkflowConfiguration(
      workflowData.configuration || workflowData,
      tenantId
    );
    
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow configuration',
        validation_errors: validation.errors || [validation.message]
      });
    }
    
    // Create workflow using the integration layer
    const trigger = {
      tenant_id: tenantId,
      ...workflowData,
      created_at: new Date().toISOString()
    };
    
    const result = await workflowIntegration.setupTrigger(trigger);
    
    res.status(201).json({
      success: true,
      data: result,
      message: 'Workflow created successfully',
      enhanced_features: validation.enhanced || false
    });
    
  } catch (error) {
    console.error('Error creating workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create workflow',
      details: error.message
    });
  }
});

/**
 * Update workflow with custom fields support
 */
router.put('/workflows/:id', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'] || req.body.tenant_id;
    const workflowId = req.params.id;
    const workflowData = req.body;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    // First remove the old trigger
    await workflowIntegration.removeTrigger(workflowId);
    
    // Validate new configuration
    const validation = await workflowIntegration.validateWorkflowConfiguration(
      workflowData.configuration || workflowData,
      tenantId
    );
    
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        error: 'Invalid workflow configuration',
        validation_errors: validation.errors || [validation.message]
      });
    }
    
    // Setup new trigger
    const trigger = {
      id: workflowId,
      tenant_id: tenantId,
      ...workflowData,
      updated_at: new Date().toISOString()
    };
    
    const result = await workflowIntegration.setupTrigger(trigger);
    
    res.json({
      success: true,
      data: result,
      message: 'Workflow updated successfully',
      enhanced_features: validation.enhanced || false
    });
    
  } catch (error) {
    console.error('Error updating workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update workflow',
      details: error.message
    });
  }
});

/**
 * Delete workflow
 */
router.delete('/workflows/:id', async (req, res) => {
  try {
    const workflowId = req.params.id;
    
    await workflowIntegration.removeTrigger(workflowId);
    
    res.json({
      success: true,
      message: 'Workflow deleted successfully'
    });
    
  } catch (error) {
    console.error('Error deleting workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete workflow',
      details: error.message
    });
  }
});

/**
 * Trigger workflow manually with custom fields support
 */
router.post('/workflows/:id/trigger', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'] || req.body.tenant_id;
    const workflowId = req.params.id;
    const context = req.body.context || {};
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    const result = await workflowIntegration.triggerWorkflow(
      workflowId,
      context,
      tenantId
    );
    
    res.json({
      success: true,
      data: result,
      message: 'Workflow triggered successfully'
    });
    
  } catch (error) {
    console.error('Error triggering workflow:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to trigger workflow',
      details: error.message
    });
  }
});

/**
 * Test condition evaluation with custom fields
 */
router.post('/test-condition', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'] || req.body.tenant_id;
    const { condition, ticket_data } = req.body;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    if (!condition || !ticket_data) {
      return res.status(400).json({
        success: false,
        error: 'Condition and ticket data are required'
      });
    }
    
    const result = await enhancedConditionEngine.evaluateCondition(
      condition,
      ticket_data,
      tenantId
    );
    
    res.json({
      success: true,
      data: {
        condition_met: result,
        condition: condition,
        evaluated_at: new Date().toISOString()
      }
    });
    
  } catch (error) {
    console.error('Error testing condition:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to test condition',
      details: error.message
    });
  }
});

/**
 * Get workflow execution history with audit trail
 */
router.get('/workflows/:id/history', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'];
    const workflowId = req.params.id;
    const { limit = 50, offset = 0 } = req.query;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    // Import pool dynamically to avoid circular dependencies
    const { pool } = await import('../workflow-service/server.js');
    
    const result = await pool.query(`
      SELECT 
        wtl.*,
        w.name as workflow_name,
        w.description as workflow_description
      FROM workflow_trigger_logs wtl
      LEFT JOIN workflows w ON w.id = wtl.workflow_id
      WHERE wtl.workflow_id = $1 
        AND wtl.tenant_id = $2
      ORDER BY wtl.executed_at DESC
      LIMIT $3 OFFSET $4
    `, [workflowId, tenantId, limit, offset]);
    
    res.json({
      success: true,
      data: {
        history: result.rows,
        total: result.rows.length,
        limit: parseInt(limit),
        offset: parseInt(offset)
      }
    });
    
  } catch (error) {
    console.error('Error getting workflow history:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get workflow history',
      details: error.message
    });
  }
});

/**
 * Toggle enhanced system (for testing/gradual rollout)
 */
router.post('/toggle-enhanced', async (req, res) => {
  try {
    const { enabled } = req.body;
    
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'enabled parameter must be a boolean'
      });
    }
    
    workflowIntegration.setEnhancedSystemEnabled(enabled);
    
    res.json({
      success: true,
      message: `Enhanced system ${enabled ? 'enabled' : 'disabled'}`,
      status: workflowIntegration.getSystemStatus()
    });
    
  } catch (error) {
    console.error('Error toggling enhanced system:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to toggle enhanced system',
      details: error.message
    });
  }
});

/**
 * Get custom field usage statistics
 */
router.get('/custom-fields/usage', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'];
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    // Import pool dynamically to avoid circular dependencies
    const { pool } = await import('../workflow-service/server.js');
    
    // Custom fields (ticket-service definitions) and the workflows that reference them anywhere in their
    // definition (condition nodes, action settings, basic-builder rules).
    const workflowUsage = await pool.query(`
      SELECT
        cfd.id,
        cfd.name AS field_name,
        cfd.field_type,
        cfd.category,
        COUNT(w.id)::int AS workflow_count,
        COALESCE(
          json_agg(json_build_object('id', w.id, 'name', w.name, 'status', w.status) ORDER BY w.name)
            FILTER (WHERE w.id IS NOT NULL),
          '[]'::json
        ) AS workflows
      FROM custom_field_definitions cfd
      LEFT JOIN workflows w ON w.tenant_id = cfd.tenant_id
        AND w.status <> 'archived'
        AND position(cfd.name in COALESCE(w.definition::text, '')) > 0
      WHERE cfd.tenant_id = $1
      GROUP BY cfd.id, cfd.name, cfd.field_type, cfd.category
      ORDER BY workflow_count DESC, cfd.name
    `, [tenantId]);
    
    // Get execution statistics
    const executionStats = await pool.query(`
      SELECT 
        COUNT(*) as total_executions,
        COUNT(CASE WHEN wtl.success = true THEN 1 END) as successful_executions,
        COUNT(CASE WHEN wtl.custom_fields_data IS NOT NULL AND wtl.custom_fields_data::text NOT IN ('{}', 'null') THEN 1 END) as custom_field_executions
      FROM workflow_trigger_logs wtl
      WHERE wtl.tenant_id = $1
        AND wtl.executed_at >= NOW() - INTERVAL '30 days'
    `, [tenantId]);
    
    res.json({
      success: true,
      data: {
        tenant_id: tenantId,
        custom_fields_usage: workflowUsage.rows,
        execution_statistics: executionStats.rows[0],
        report_period: '30 days',
        generated_at: new Date().toISOString()
      }
    });
    
  } catch (error) {
    console.error('Error getting custom field usage:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get custom field usage statistics',
      details: error.message
    });
  }
});

/**
 * Enable enhanced workflow system for a tenant
 */
router.post('/enable-enhanced', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'] || req.body.tenant_id;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }

    // Update configuration in database
    const result = await enhancedConditionEngine.pool.query(`
      INSERT INTO workflow_system_configuration (tenant_id, enhanced_system_enabled, fallback_enabled) 
      VALUES ($1, true, true)
      ON CONFLICT (tenant_id) 
      DO UPDATE SET enhanced_system_enabled = true, updated_at = NOW()
      RETURNING *
    `, [tenantId]);

    // Update runtime configuration
    await workflowIntegration.enableEnhancedSystem(tenantId);

    res.json({
      success: true,
      message: 'Enhanced workflow system enabled successfully',
      data: {
        tenant_id: tenantId,
        enhanced_system_enabled: true,
        configuration: result.rows[0]
      }
    });

  } catch (error) {
    console.error('Error enabling enhanced system:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to enable enhanced workflow system',
      details: error.message
    });
  }
});

/**
 * Get system configuration for a tenant
 */
router.get('/configuration', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'] || req.query.tenant_id;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }

    const result = await enhancedConditionEngine.pool.query(
      'SELECT * FROM workflow_system_configuration WHERE tenant_id = $1',
      [tenantId]
    );

    const config = result.rows[0] || {
      tenant_id: tenantId,
      enhanced_system_enabled: false,
      fallback_enabled: true,
      cache_ttl: 300,
      performance_monitoring_enabled: true,
      audit_level: 'standard'
    };

    res.json({
      success: true,
      data: config
    });

  } catch (error) {
    console.error('Error getting system configuration:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get system configuration',
      details: error.message
    });
  }
});

export default router;
