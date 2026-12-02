/**
 * Enhanced Trigger System for Custom Fields Workflow
 * Backward compatible with existing standard field workflows
 * Adds comprehensive custom field support with intelligent routing
 */

const EnhancedConditionEngine = require('./enhanced-condition-engine');

class EnhancedTriggerSystem {
  constructor(dbPool, eventEmitter) {
    this.dbPool = dbPool;
    this.eventEmitter = eventEmitter;
    this.conditionEngine = new EnhancedConditionEngine(dbPool);
    
    // Cache for workflow configurations
    this.workflowCache = new Map();
    this.cacheTimeout = 5 * 60 * 1000; // 5 minutes
    
    // Performance tracking
    this.executionStats = {
      totalExecutions: 0,
      customFieldExecutions: 0,
      averageExecutionTime: 0,
      errorCount: 0
    };
  }

  /**
   * Main trigger evaluation entry point
   * Supports both standard and custom field workflows
   */
  async evaluateWorkflowTriggers(ticketId, eventType, tenantId, changedData = {}) {
    const startTime = Date.now();
    let executedWorkflows = [];
    
    try {
      // Get all active workflows for this tenant and event type
      const workflows = await this.getActiveWorkflows(tenantId, eventType);
      
      if (workflows.length === 0) {
        return { executed: [], message: 'No active workflows found' };
      }
      
      // Evaluate each workflow
      for (const workflow of workflows) {
        try {
          const shouldExecute = await this.evaluateWorkflowConditions(
            workflow, 
            ticketId, 
            tenantId, 
            changedData
          );
          
          if (shouldExecute) {
            await this.executeWorkflowActions(workflow, ticketId, tenantId);
            executedWorkflows.push({
              id: workflow.id,
              name: workflow.name,
              type: workflow.workflow_type || 'standard'
            });
          }
          
        } catch (workflowError) {
          console.error(`Error executing workflow ${workflow.id}:`, workflowError);
          this.executionStats.errorCount++;
          
          // Log workflow execution error
          await this.logWorkflowError(workflow.id, ticketId, workflowError, tenantId);
        }
      }
      
      // Update performance statistics
      const executionTime = Date.now() - startTime;
      this.updateExecutionStats(executionTime, executedWorkflows);
      
      return {
        executed: executedWorkflows,
        executionTime: executionTime,
        message: `Executed ${executedWorkflows.length} workflows`
      };
      
    } catch (error) {
      console.error('Enhanced Trigger System Error:', error);
      throw new Error(`Workflow evaluation failed: ${error.message}`);
    }
  }

  /**
   * Get active workflows for tenant and event type
   * Includes both standard and enhanced custom field workflows
   */
  async getActiveWorkflows(tenantId, eventType) {
    // Check cache first
    const cacheKey = `${tenantId}-${eventType}`;
    const cached = this.workflowCache.get(cacheKey);
    
    if (cached && Date.now() - cached.timestamp < this.cacheTimeout) {
      return cached.workflows;
    }
    
    const query = `
      SELECT 
        w.*,
        CASE 
          WHEN EXISTS (
            SELECT 1 FROM workflow_conditions wc 
            WHERE wc.workflow_id = w.id 
            AND wc.condition_type = 'custom_field'
          ) THEN 'enhanced'
          ELSE 'standard'
        END as workflow_type
      FROM workflows w
      WHERE w.tenant_id = $1 
        AND w.is_active = true
        AND (w.trigger_event = $2 OR w.trigger_event = 'all')
      ORDER BY w.priority DESC, w.created_at ASC
    `;
    
    const result = await this.dbPool.query(query, [tenantId, eventType]);
    const workflows = result.rows;
    
    // Cache the results
    this.workflowCache.set(cacheKey, {
      workflows,
      timestamp: Date.now()
    });
    
    return workflows;
  }

  /**
   * Evaluate workflow conditions with enhanced support
   */
  async evaluateWorkflowConditions(workflow, ticketId, tenantId, changedData) {
    try {
      // Load workflow conditions
      const conditions = await this.loadWorkflowConditions(workflow.id);
      
      if (conditions.length === 0) {
        return true; // No conditions means always execute
      }
      
      // Check if this is an enhanced workflow with custom fields
      const hasCustomFields = conditions.some(c => c.condition_type === 'custom_field');
      
      if (hasCustomFields) {
        return await this.evaluateEnhancedConditions(
          conditions, 
          ticketId, 
          tenantId, 
          workflow.id,
          changedData
        );
      } else {
        return await this.evaluateStandardConditions(
          conditions, 
          ticketId, 
          tenantId,
          changedData
        );
      }
      
    } catch (error) {
      console.error(`Error evaluating conditions for workflow ${workflow.id}:`, error);
      return false; // Fail-safe: if evaluation fails, don't execute workflow
    }
  }

  /**
   * Evaluate enhanced conditions with custom fields support
   */
  async evaluateEnhancedConditions(conditions, ticketId, tenantId, workflowId, changedData) {
    const startTime = Date.now();
    
    try {
      // Use the enhanced condition engine
      const result = await this.conditionEngine.evaluateConditions(
        ticketId, 
        conditions, 
        tenantId
      );
      
      const executionTime = Date.now() - startTime;
      
      // Extract custom fields used for analytics
      const customFieldsUsed = conditions
        .filter(c => c.condition_type === 'custom_field')
        .map(c => c.field);
      
      // Log analytics if custom fields were used
      if (customFieldsUsed.length > 0) {
        await this.conditionEngine.logConditionEvaluation(
          ticketId,
          workflowId,
          conditions.length,
          customFieldsUsed,
          executionTime,
          tenantId
        );
        
        this.executionStats.customFieldExecutions++;
      }
      
      return result;
      
    } catch (error) {
      console.error('Enhanced condition evaluation error:', error);
      return false;
    }
  }

  /**
   * Evaluate standard conditions (backward compatibility)
   */
  async evaluateStandardConditions(conditions, ticketId, tenantId, changedData) {
    try {
      // Load ticket data
      const ticketData = await this.loadTicketData(ticketId, tenantId);
      
      // Evaluate each condition using standard logic
      for (const condition of conditions) {
        const result = await this.evaluateStandardCondition(
          condition, 
          ticketData, 
          changedData
        );
        
        if (!result) {
          return false; // All conditions must be true
        }
      }
      
      return true;
      
    } catch (error) {
      console.error('Standard condition evaluation error:', error);
      return false;
    }
  }

  /**
   * Evaluate a single standard condition (existing logic)
   */
  async evaluateStandardCondition(condition, ticketData, changedData) {
    const { field, operator, value } = condition;
    const fieldValue = ticketData[field];
    
    // Standard field evaluation logic (existing implementation)
    switch (operator) {
      case 'equals':
        return fieldValue === value;
      case 'not_equals':
        return fieldValue !== value;
      case 'contains':
        return String(fieldValue).toLowerCase().includes(String(value).toLowerCase());
      case 'not_contains':
        return !String(fieldValue).toLowerCase().includes(String(value).toLowerCase());
      case 'greater_than':
        return parseFloat(fieldValue) > parseFloat(value);
      case 'less_than':
        return parseFloat(fieldValue) < parseFloat(value);
      case 'is_empty':
        return !fieldValue || fieldValue === '';
      case 'is_not_empty':
        return fieldValue && fieldValue !== '';
      case 'changed':
        return changedData[field] !== undefined;
      case 'changed_to':
        return changedData[field] === value;
      case 'changed_from':
        return changedData[`${field}_old`] === value;
      default:
        console.warn(`Unknown operator: ${operator}`);
        return false;
    }
  }

  /**
   * Load workflow conditions from database
   */
  async loadWorkflowConditions(workflowId) {
    const query = `
      SELECT 
        wc.*,
        COALESCE(wc.condition_type, 'standard') as condition_type
      FROM workflow_conditions wc
      WHERE wc.workflow_id = $1
      ORDER BY wc.id ASC
    `;
    
    const result = await this.dbPool.query(query, [workflowId]);
    return result.rows;
  }

  /**
   * Execute workflow actions
   */
  async executeWorkflowActions(workflow, ticketId, tenantId) {
    try {
      // Load workflow actions
      const actions = await this.loadWorkflowActions(workflow.id);
      
      if (actions.length === 0) {
        console.warn(`No actions found for workflow ${workflow.id}`);
        return;
      }
      
      // Execute each action
      for (const action of actions) {
        await this.executeAction(action, ticketId, tenantId, workflow);
      }
      
      // Emit workflow executed event
      this.eventEmitter.emit('workflow:executed', {
        workflowId: workflow.id,
        workflowName: workflow.name,
        ticketId: ticketId,
        tenantId: tenantId,
        actionsCount: actions.length,
        workflowType: workflow.workflow_type || 'standard'
      });
      
    } catch (error) {
      console.error(`Error executing actions for workflow ${workflow.id}:`, error);
      throw error;
    }
  }

  /**
   * Load workflow actions from database
   */
  async loadWorkflowActions(workflowId) {
    const query = `
      SELECT wa.*
      FROM workflow_actions wa
      WHERE wa.workflow_id = $1
      ORDER BY wa.sequence_order ASC, wa.id ASC
    `;
    
    const result = await this.dbPool.query(query, [workflowId]);
    return result.rows;
  }

  /**
   * Execute a single action
   */
  async executeAction(action, ticketId, tenantId, workflow) {
    const { action_type, action_config } = action;
    
    try {
      switch (action_type) {
        case 'update_field':
          await this.updateTicketField(ticketId, action_config, tenantId);
          break;
          
        case 'assign_ticket':
          await this.assignTicket(ticketId, action_config, tenantId);
          break;
          
        case 'add_comment':
          await this.addComment(ticketId, action_config, tenantId);
          break;
          
        case 'send_notification':
          await this.sendNotification(ticketId, action_config, tenantId);
          break;
          
        case 'trigger_webhook':
          await this.triggerWebhook(ticketId, action_config, tenantId, workflow);
          break;
          
        case 'update_custom_field':
          await this.updateCustomField(ticketId, action_config, tenantId);
          break;
          
        default:
          console.warn(`Unknown action type: ${action_type}`);
      }
      
    } catch (actionError) {
      console.error(`Error executing action ${action_type}:`, actionError);
      throw actionError;
    }
  }

  /**
   * Update ticket field action
   */
  async updateTicketField(ticketId, config, tenantId) {
    const { field, value } = config;
    
    const query = `
      UPDATE tickets 
      SET ${field} = $1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND tenant_id = $3
    `;
    
    await this.dbPool.query(query, [value, ticketId, tenantId]);
  }

  /**
   * Update custom field action (enhanced feature)
   */
  async updateCustomField(ticketId, config, tenantId) {
    const { field_name, value } = config;
    
    const query = `
      UPDATE tickets 
      SET 
        custom_fields = COALESCE(custom_fields, '{}'::jsonb) || jsonb_build_object($1, $2),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $3 AND tenant_id = $4
    `;
    
    await this.dbPool.query(query, [field_name, value, ticketId, tenantId]);
  }

  /**
   * Assign ticket action
   */
  async assignTicket(ticketId, config, tenantId) {
    const { assignee_id } = config;
    
    const query = `
      UPDATE tickets 
      SET assigned_to = $1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND tenant_id = $3
    `;
    
    await this.dbPool.query(query, [assignee_id, ticketId, tenantId]);
  }

  /**
   * Add comment action
   */
  async addComment(ticketId, config, tenantId) {
    const { comment_text, is_internal = false } = config;
    
    const query = `
      INSERT INTO ticket_comments (ticket_id, content, is_internal, created_by, tenant_id)
      VALUES ($1, $2, $3, $4, $5)
    `;
    
    // Use system user for automated comments
    const systemUserId = await this.getSystemUserId(tenantId);
    
    await this.dbPool.query(query, [
      ticketId, 
      comment_text, 
      is_internal, 
      systemUserId, 
      tenantId
    ]);
  }

  /**
   * Send notification action
   */
  async sendNotification(ticketId, config, tenantId) {
    const { notification_type, recipients, message_template } = config;
    
    // Emit notification event for notification service to handle
    this.eventEmitter.emit('notification:send', {
      type: notification_type,
      ticketId: ticketId,
      tenantId: tenantId,
      recipients: recipients,
      template: message_template,
      source: 'workflow_automation'
    });
  }

  /**
   * Trigger webhook action
   */
  async triggerWebhook(ticketId, config, tenantId, workflow) {
    const { webhook_url, payload_template, http_method = 'POST' } = config;
    
    // Load ticket data for webhook payload
    const ticketData = await this.loadTicketData(ticketId, tenantId);
    
    // Prepare webhook payload
    const payload = {
      ...ticketData,
      workflow: {
        id: workflow.id,
        name: workflow.name
      },
      tenant_id: tenantId,
      timestamp: new Date().toISOString()
    };
    
    // Emit webhook event for webhook service to handle
    this.eventEmitter.emit('webhook:trigger', {
      url: webhook_url,
      method: http_method,
      payload: payload,
      ticketId: ticketId,
      workflowId: workflow.id,
      tenantId: tenantId
    });
  }

  /**
   * Load ticket data from database
   */
  async loadTicketData(ticketId, tenantId) {
    const query = `
      SELECT t.*, 
             COALESCE(t.custom_fields, '{}'::jsonb) as custom_fields
      FROM tickets t
      WHERE t.id = $1 AND t.tenant_id = $2
    `;
    
    const result = await this.dbPool.query(query, [ticketId, tenantId]);
    
    if (result.rows.length === 0) {
      throw new Error(`Ticket not found: ${ticketId}`);
    }
    
    return result.rows[0];
  }

  /**
   * Get system user ID for automated actions
   */
  async getSystemUserId(tenantId) {
    // users are global accounts: a user belongs to a tenant through tenant_memberships (users has no
    // tenant_id / role columns)
    const query = `
      SELECT u.id FROM users u
      JOIN tenant_memberships tm ON tm.user_id = u.id
      WHERE tm.tenant_id = $1 AND u.email = 'system@workflow.automation'
      LIMIT 1
    `;
    
    const result = await this.dbPool.query(query, [tenantId]);
    
    if (result.rows.length > 0) {
      return result.rows[0].id;
    }
    
    // Create system user if it doesn't exist
    return await this.createSystemUser(tenantId);
  }

  /**
   * Create system user for automated actions.
   * The account is shared by all tenants (e-mail is unique); each tenant gets its own membership.
   * It is created inactive with a locked password hash, so nobody can sign in as it.
   */
  async createSystemUser(tenantId) {
    const existing = await this.dbPool.query(
      "SELECT id FROM users WHERE email = 'system@workflow.automation' LIMIT 1"
    );

    let userId = existing.rows[0]?.id;
    if (!userId) {
      const created = await this.dbPool.query(`
        INSERT INTO users (email, name, password_hash, is_active)
        VALUES ('system@workflow.automation', 'Workflow System', '!locked', false)
        RETURNING id
      `);
      userId = created.rows[0].id;
    }

    await this.dbPool.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, role, joined_at)
       VALUES ($1, $2, 'agent', NOW())`,
      [tenantId, userId]
    );

    return userId;
  }

  /**
   * Log workflow execution error
   */
  async logWorkflowError(workflowId, ticketId, error, tenantId) {
    try {
      const query = `
        INSERT INTO workflow_execution_analytics (
          tenant_id, workflow_id, ticket_id, execution_time_ms,
          success, error_message
        ) VALUES ($1, $2, $3, $4, $5, $6)
      `;
      
      await this.dbPool.query(query, [
        tenantId,
        workflowId,
        ticketId,
        0, // execution time unknown for errors
        false,
        error.message
      ]);
      
    } catch (logError) {
      console.error('Error logging workflow error:', logError);
    }
  }

  /**
   * Update execution statistics
   */
  updateExecutionStats(executionTime, executedWorkflows) {
    this.executionStats.totalExecutions++;
    
    // Update average execution time
    const totalTime = (this.executionStats.averageExecutionTime * (this.executionStats.totalExecutions - 1)) + executionTime;
    this.executionStats.averageExecutionTime = totalTime / this.executionStats.totalExecutions;
  }

  /**
   * Get execution statistics
   */
  getExecutionStats() {
    return {
      ...this.executionStats,
      customFieldUsagePercentage: this.executionStats.totalExecutions > 0 
        ? (this.executionStats.customFieldExecutions / this.executionStats.totalExecutions) * 100 
        : 0
    };
  }

  /**
   * Clear workflow cache (useful for configuration updates)
   */
  clearWorkflowCache(tenantId = null) {
    if (tenantId) {
      // Clear cache for specific tenant
      for (const [key] of this.workflowCache) {
        if (key.startsWith(`${tenantId}-`)) {
          this.workflowCache.delete(key);
        }
      }
    } else {
      // Clear all cache
      this.workflowCache.clear();
    }
  }

  /**
   * Health check for the trigger system
   */
  async healthCheck() {
    try {
      // Test database connection
      await this.dbPool.query('SELECT 1');
      
      return {
        status: 'healthy',
        stats: this.getExecutionStats(),
        cacheSize: this.workflowCache.size,
        timestamp: new Date().toISOString()
      };
      
    } catch (error) {
      return {
        status: 'unhealthy',
        error: error.message,
        timestamp: new Date().toISOString()
      };
    }
  }
}

module.exports = EnhancedTriggerSystem;
