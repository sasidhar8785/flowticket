/**
 * Advanced Custom Fields Workflow Management API
 * 
 * Handles field removal impact analysis, workflow migration, and advanced management
 */

import express from 'express';
import { workflowIntegration } from './workflow-integration.js';
import enhancedConditionEngine from './enhanced-condition-engine.js';

const router = express.Router();

/**
 * Analyze impact of removing a custom field
 */
router.get('/custom-fields/:fieldName/removal-analysis', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'];
    const { fieldName } = req.params;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    // Import pool dynamically to avoid circular dependencies
    const { pool } = await import('./server.js');
    
    // Workflows whose definition mentions this field (condition nodes, action settings, basic-builder rules)
    const workflowsUsingField = await pool.query(`
      SELECT w.id, w.name, w.description, w.status, w.definition, w.created_at,
        (SELECT COUNT(*)::int FROM workflow_executions we WHERE we.workflow_id = w.id) AS execution_count
      FROM workflows w
      WHERE w.tenant_id = $1
        AND w.status <> 'archived'
        AND position($2 in COALESCE(w.definition::text, '')) > 0
      ORDER BY w.name
    `, [tenantId, fieldName]);

    const referencesField = (value) => typeof value === 'string' && value.includes(fieldName);
    let totalConditions = 0;
    const affectedWorkflows = workflowsUsingField.rows.map(workflow => {
      const nodes = Array.isArray(workflow.definition?.nodes) ? workflow.definition.nodes : [];
      const conditionsUsingField = nodes.filter(n => n.type === 'condition' && referencesField(n.data?.config?.field)).length;
      totalConditions += conditionsUsingField;
      return {
        id: workflow.id,
        name: workflow.name,
        description: workflow.description,
        status: workflow.status,
        is_active: workflow.status === 'active',
        conditions_using_field: conditionsUsingField,
        execution_count: workflow.execution_count
      };
    });

    const executionStats = await pool.query(`
      SELECT COUNT(*)::int AS count
      FROM workflow_executions we
      WHERE we.tenant_id = $1
        AND we.workflow_id = ANY($2::uuid[])
        AND we.started_at >= NOW() - INTERVAL '90 days'
    `, [tenantId, affectedWorkflows.map(w => w.id)]);

    const ticketDataStats = await pool.query(`
      SELECT COUNT(*)::int AS count
      FROM tickets
      WHERE tenant_id = $1
        AND custom_fields ? $2
        AND custom_fields->>$2 IS NOT NULL
    `, [tenantId, fieldName]);

    const compatibleFields = await pool.query(`
      SELECT name, field_type, options
      FROM custom_field_definitions
      WHERE tenant_id = $1 AND name <> $2
      ORDER BY name
    `, [tenantId, fieldName]);

    res.json({
      success: true,
      data: {
        field_name: fieldName,
        affected_workflows: affectedWorkflows.length,
        total_conditions: totalConditions,
        historical_executions: executionStats.rows[0].count,
        tickets_with_data: ticketDataStats.rows[0].count,
        workflows: affectedWorkflows,
        compatible_fields: compatibleFields.rows.map(field => ({
          name: field.name,
          type: field.field_type,
          label: field.name,
          options: field.options
        })),
        migration_options: [
          'disable_workflows',
          'remove_conditions', 
          'replace_field',
          'convert_to_standard'
        ]
      }
    });
    
  } catch (error) {
    console.error('Error analyzing field removal impact:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to analyze field removal impact',
      details: error.message
    });
  }
});

/**
 * Execute field removal with migration strategy
 */
router.delete('/custom-fields/:fieldName', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'];
    const { fieldName } = req.params;
    const { 
      migration_strategy,
      replacement_field,
      backup_data = true 
    } = req.body;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    // Import pool dynamically to avoid circular dependencies
    const { pool } = await import('./server.js');
    
    // Start transaction
    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');
      
      // Create backup if requested
      if (backup_data) {
        await client.query(`
          INSERT INTO custom_field_removal_backup (
            tenant_id,
            field_name,
            removal_date,
            backup_data,
            migration_strategy
          ) VALUES ($1, $2, NOW(), (
            SELECT json_agg(custom_fields->>$2)
            FROM tickets 
            WHERE tenant_id = $1 AND custom_fields ? $2
          ), $3)
        `, [tenantId, fieldName, migration_strategy]);
      }
      
      // Handle migration based on strategy
      switch (migration_strategy) {
        case 'disable_workflows':
          await client.query(`
            UPDATE workflows
            SET is_active = false,
                updated_at = NOW(),
                disabled_reason = 'Custom field removed: ' || $2
            WHERE tenant_id = $1
              AND is_active = true
              AND (
                trigger_conditions::text LIKE '%' || $2 || '%' OR
                actions::text LIKE '%' || $2 || '%'
              )
          `, [tenantId, fieldName]);
          break;
          
        case 'remove_conditions':
          // Get workflows and remove only conditions using this field
          const workflowsToUpdate = await client.query(`
            SELECT id, trigger_conditions, actions
            FROM workflows
            WHERE tenant_id = $1
              AND trigger_conditions::text LIKE '%' || $2 || '%'
          `, [tenantId, fieldName]);
          
          for (const workflow of workflowsToUpdate.rows) {
            const updatedConditions = workflow.trigger_conditions.filter(
              condition => condition.field !== fieldName
            );
            
            await client.query(`
              UPDATE workflows
              SET trigger_conditions = $3,
                  updated_at = NOW()
              WHERE id = $1 AND tenant_id = $2
            `, [workflow.id, tenantId, JSON.stringify(updatedConditions)]);
          }
          break;
          
        case 'replace_field':
          if (!replacement_field) {
            throw new Error('Replacement field is required for replace_field strategy');
          }
          
          // Replace field references in workflows
          const replaceWorkflows = await client.query(`
            SELECT id, trigger_conditions, actions
            FROM workflows
            WHERE tenant_id = $1
              AND (
                trigger_conditions::text LIKE '%' || $2 || '%' OR
                actions::text LIKE '%' || $2 || '%'
              )
          `, [tenantId, fieldName]);
          
          for (const workflow of replaceWorkflows.rows) {
            const updatedConditions = workflow.trigger_conditions.map(condition => 
              condition.field === fieldName 
                ? { ...condition, field: replacement_field }
                : condition
            );
            
            const updatedActions = workflow.actions.map(action =>
              action.field === fieldName
                ? { ...action, field: replacement_field }
                : action
            );
            
            await client.query(`
              UPDATE workflows
              SET trigger_conditions = $3,
                  actions = $4,
                  updated_at = NOW()
              WHERE id = $1 AND tenant_id = $2
            `, [workflow.id, tenantId, JSON.stringify(updatedConditions), JSON.stringify(updatedActions)]);
          }
          break;
      }
      
      // Remove field definition
      await client.query(`
        UPDATE dynamic_custom_fields
        SET is_active = false,
            deleted_at = NOW(),
            migration_strategy = $3
        WHERE tenant_id = $1 AND field_name = $2
      `, [tenantId, fieldName, migration_strategy]);
      
      // Log the removal action
      await client.query(`
        INSERT INTO workflow_trigger_logs (
          tenant_id,
          workflow_id,
          trigger_type,
          success,
          details,
          executed_at
        ) VALUES (
          $1,
          NULL,
          'field_removal',
          true,
          $2,
          NOW()
        )
      `, [tenantId, JSON.stringify({
        field_name: fieldName,
        migration_strategy,
        replacement_field
      })]);
      
      await client.query('COMMIT');
      
      res.json({
        success: true,
        message: `Custom field "${fieldName}" removed successfully`,
        data: {
          field_name: fieldName,
          migration_strategy,
          backup_created: backup_data,
          replacement_field
        }
      });
      
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    
  } catch (error) {
    console.error('Error removing custom field:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to remove custom field',
      details: error.message
    });
  }
});

/**
 * Get workflow impact analysis
 */
router.get('/workflows/:id/impact-analysis', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'];
    const { id: workflowId } = req.params;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    // Import pool dynamically to avoid circular dependencies
    const { pool } = await import('./server.js');
    
    // Get workflow details
    const workflow = await pool.query(`
      SELECT *
      FROM workflows
      WHERE id = $1 AND tenant_id = $2
    `, [workflowId, tenantId]);
    
    if (workflow.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Workflow not found'
      });
    }
    
    // Get execution statistics
    const executionStats = await pool.query(`
      SELECT 
        COUNT(*) as execution_count,
        AVG(CASE WHEN success THEN 1 ELSE 0 END) * 100 as success_rate,
        AVG(EXTRACT(EPOCH FROM (completed_at - executed_at)) * 1000) as avg_execution_time,
        COUNT(CASE WHEN executed_at >= NOW() - INTERVAL '24 hours' THEN 1 END) as executions_24h,
        COUNT(CASE WHEN success = false THEN 1 END) as error_count
      FROM workflow_trigger_logs
      WHERE workflow_id = $1 AND tenant_id = $2
    `, [workflowId, tenantId]);
    
    const stats = executionStats.rows[0];
    const errorRate = stats.execution_count > 0 ? 
      (stats.error_count / stats.execution_count * 100).toFixed(1) : 0;
    
    // Get custom fields used
    const workflowData = workflow.rows[0];
    const customFieldsUsed = [];
    
    if (workflowData.trigger_conditions) {
      workflowData.trigger_conditions.forEach(condition => {
        // Check if this is a custom field (not in standard fields list)
        const standardFields = ['title', 'description', 'priority', 'status', 'category', 'created_by', 'assigned_to'];
        if (!standardFields.includes(condition.field) && !customFieldsUsed.find(f => f.name === condition.field)) {
          customFieldsUsed.push({
            name: condition.field,
            type: 'unknown', // We'd need to lookup the actual type
            usage: 'condition'
          });
        }
      });
    }
    
    res.json({
      success: true,
      data: {
        workflow_id: workflowId,
        workflow_name: workflowData.name,
        execution_count: parseInt(stats.execution_count) || 0,
        success_rate: parseFloat(stats.success_rate) || 0,
        avg_execution_time: parseFloat(stats.avg_execution_time) || 0,
        executions_24h: parseInt(stats.executions_24h) || 0,
        error_rate: parseFloat(errorRate),
        custom_fields_used: customFieldsUsed,
        is_active: workflowData.is_active,
        created_at: workflowData.created_at,
        updated_at: workflowData.updated_at
      }
    });
    
  } catch (error) {
    console.error('Error analyzing workflow impact:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to analyze workflow impact',
      details: error.message
    });
  }
});

/**
 * Get comprehensive analytics for workflows
 */
router.get('/analytics', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'];
    const { timeRange = '7d' } = req.query;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    // Convert timeRange to days
    const days = timeRange === '1d' ? 1 : 
                 timeRange === '7d' ? 7 :
                 timeRange === '30d' ? 30 :
                 timeRange === '90d' ? 90 : 7;
    
    // Import pool dynamically to avoid circular dependencies
    const { pool } = await import('./server.js');
    
    // Get overall statistics
    const overallStats = await pool.query(`
      SELECT 
        COUNT(DISTINCT wtl.workflow_id) as active_workflows,
        COUNT(*) as total_executions,
        AVG(CASE WHEN wtl.success THEN 1 ELSE 0 END) * 100 as success_rate,
        NULL::numeric as avg_execution_time -- workflow_trigger_logs does not record a completion time
      FROM workflow_trigger_logs wtl
      WHERE wtl.tenant_id = $1
        AND wtl.executed_at >= NOW() - INTERVAL '${days} days'
    `, [tenantId]);
    
    // Get custom field workflow count
    const customFieldWorkflows = await pool.query(`
      SELECT COUNT(*) as count
      FROM workflows w
      WHERE w.tenant_id = $1
        AND w.is_active = true
        AND EXISTS (
          SELECT 1 FROM dynamic_custom_fields dcf
          WHERE dcf.tenant_id = w.tenant_id
            AND w.trigger_conditions::text LIKE '%' || dcf.name || '%'
        )
    `, [tenantId]);
    
    // Get custom fields usage
    const customFieldsUsage = await pool.query(`
      SELECT 
        dcf.name AS field_name,
        dcf.field_type,
        COUNT(DISTINCT w.id) as workflow_count
      FROM dynamic_custom_fields dcf
      LEFT JOIN workflows w ON w.tenant_id = dcf.tenant_id
        AND w.is_active = true
        AND w.trigger_conditions::text LIKE '%' || dcf.name || '%'
      WHERE dcf.tenant_id = $1
        AND dcf.is_active = true
      GROUP BY dcf.name, dcf.field_type
      ORDER BY workflow_count DESC, dcf.name
      LIMIT 10
    `, [tenantId]);
    
    // Get top performing workflows
    const topWorkflows = await pool.query(`
      SELECT 
        w.id,
        w.name,
        COUNT(wtl.id) as execution_count,
        AVG(CASE WHEN wtl.success THEN 1 ELSE 0 END) * 100 as success_rate,
        CASE WHEN EXISTS (
          SELECT 1 FROM dynamic_custom_fields dcf
          WHERE dcf.tenant_id = w.tenant_id
            AND w.trigger_conditions::text LIKE '%' || dcf.name || '%'
        ) THEN true ELSE false END as uses_custom_fields
      FROM workflows w
      LEFT JOIN workflow_trigger_logs wtl ON w.id = wtl.workflow_id
        AND wtl.executed_at >= NOW() - INTERVAL '${days} days'
      WHERE w.tenant_id = $1
        AND w.is_active = true
      GROUP BY w.id, w.name
      ORDER BY execution_count DESC, success_rate DESC
      LIMIT 10
    `, [tenantId]);
    
    // System health metrics
    const systemHealth = await pool.query(`
      SELECT 
        COUNT(CASE WHEN success THEN 1 END) * 100.0 / COUNT(*) as uptime,
        AVG(EXTRACT(EPOCH FROM (completed_at - executed_at)) * 1000) as response_time,
        COUNT(CASE WHEN success = false THEN 1 END) * 100.0 / COUNT(*) as error_rate
      FROM workflow_trigger_logs
      WHERE tenant_id = $1
        AND executed_at >= NOW() - INTERVAL '${days} days'
    `, [tenantId]);
    
    const stats = overallStats.rows[0];
    const health = systemHealth.rows[0];
    
    res.json({
      success: true,
      data: {
        time_range: timeRange,
        total_executions: parseInt(stats.total_executions) || 0,
        success_rate: parseFloat(stats.success_rate) || 0,
        avg_execution_time: parseFloat(stats.avg_execution_time) || 0,
        custom_field_workflows: parseInt(customFieldWorkflows.rows[0].count) || 0,
        custom_fields_usage: customFieldsUsage.rows,
        top_workflows: topWorkflows.rows.map(w => ({
          id: w.id,
          name: w.name,
          execution_count: parseInt(w.execution_count) || 0,
          success_rate: parseFloat(w.success_rate) || 0,
          uses_custom_fields: w.uses_custom_fields
        })),
        system_health: {
          uptime: parseFloat(health.uptime) || 0,
          response_time: parseFloat(health.response_time) || 0,
          error_rate: parseFloat(health.error_rate) || 0
        }
      }
    });
    
  } catch (error) {
    console.error('Error getting analytics:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get analytics',
      details: error.message
    });
  }
});

/**
 * Restore removed custom field from backup
 */
router.post('/custom-fields/:fieldName/restore', async (req, res) => {
  try {
    const tenantId = req.headers['x-tenant-id'];
    const { fieldName } = req.params;
    
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: 'Tenant ID is required'
      });
    }
    
    // Import pool dynamically to avoid circular dependencies
    const { pool } = await import('./server.js');
    
    // Check if backup exists
    const backup = await pool.query(`
      SELECT *
      FROM custom_field_removal_backup
      WHERE tenant_id = $1 AND field_name = $2
      ORDER BY removal_date DESC
      LIMIT 1
    `, [tenantId, fieldName]);
    
    if (backup.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'No backup found for this field'
      });
    }
    
    // Restore field definition
    await pool.query(`
      UPDATE dynamic_custom_fields
      SET is_active = true,
          deleted_at = NULL,
          migration_strategy = NULL,
          updated_at = NOW()
      WHERE tenant_id = $1 AND field_name = $2
    `, [tenantId, fieldName]);
    
    res.json({
      success: true,
      message: `Custom field "${fieldName}" restored successfully`,
      data: {
        field_name: fieldName,
        backup_date: backup.rows[0].removal_date,
        migration_strategy: backup.rows[0].migration_strategy
      }
    });
    
  } catch (error) {
    console.error('Error restoring custom field:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to restore custom field',
      details: error.message
    });
  }
});

export default router;
