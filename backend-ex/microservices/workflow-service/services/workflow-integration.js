/**
 * Workflow Integration Layer
 * Intelligent routing between standard and enhanced workflow systems
 * Provides seamless integration with backward compatibility
 */

const EnhancedTriggerSystem = require('./enhanced-trigger-system');
const EventEmitter = require('events');

class WorkflowIntegration extends EventEmitter {
  constructor(dbPool, socketEmitter = null) {
    super();
    this.dbPool = dbPool;
    this.socketEmitter = socketEmitter;
    
    // Initialize enhanced trigger system
    this.enhancedTriggerSystem = new EnhancedTriggerSystem(dbPool, this);
    
    // System configuration cache
    this.systemConfig = new Map();
    this.configCacheTimeout = 10 * 60 * 1000; // 10 minutes
    
    // Setup event listeners
    this.setupEventListeners();
    
    // Performance monitoring
    this.performanceMetrics = {
      totalRequests: 0,
      enhancedRequests: 0,
      standardRequests: 0,
      averageResponseTime: 0,
      errorRate: 0
    };
  }

  /**
   * Main workflow integration entry point
   * Intelligently routes to appropriate system based on configuration
   */
  async processWorkflowEvent(ticketId, eventType, tenantId, changedData = {}, userId = null) {
    const startTime = Date.now();
    this.performanceMetrics.totalRequests++;
    
    try {
      // Validate input parameters
      if (!ticketId || !eventType || !tenantId) {
        throw new Error('Missing required parameters: ticketId, eventType, tenantId');
      }
      
      // Check system configuration for this tenant
      const systemConfig = await this.getSystemConfiguration(tenantId);
      
      let result;
      
      if (systemConfig.enhanced_system_enabled && systemConfig.custom_fields_enabled) {
        // Use enhanced system with custom fields support
        result = await this.processEnhancedWorkflow(
          ticketId, 
          eventType, 
          tenantId, 
          changedData, 
          userId
        );
        this.performanceMetrics.enhancedRequests++;
      } else {
        // Fall back to standard system
        result = await this.processStandardWorkflow(
          ticketId, 
          eventType, 
          tenantId, 
          changedData, 
          userId
        );
        this.performanceMetrics.standardRequests++;
      }
      
      // Update performance metrics
      const responseTime = Date.now() - startTime;
      this.updatePerformanceMetrics(responseTime, true);
      
      // Emit real-time event if socket emitter is available
      if (this.socketEmitter) {
        this.socketEmitter.emit('workflow:processed', {
          ticketId,
          eventType,
          tenantId,
          result,
          responseTime,
          systemType: systemConfig.enhanced_system_enabled ? 'enhanced' : 'standard'
        });
      }
      
      return {
        success: true,
        ...result,
        responseTime,
        systemType: systemConfig.enhanced_system_enabled ? 'enhanced' : 'standard'
      };
      
    } catch (error) {
      const responseTime = Date.now() - startTime;
      this.updatePerformanceMetrics(responseTime, false);
      
      console.error('Workflow Integration Error:', error);
      
      // Emit error event
      this.emit('workflow:error', {
        ticketId,
        eventType,
        tenantId,
        error: error.message,
        responseTime
      });
      
      throw new Error(`Workflow processing failed: ${error.message}`);
    }
  }

  /**
   * Process workflow using enhanced system
   */
  async processEnhancedWorkflow(ticketId, eventType, tenantId, changedData, userId) {
    try {
      console.log(`Processing enhanced workflow for ticket ${ticketId}, event: ${eventType}`);
      
      // Use enhanced trigger system
      const result = await this.enhancedTriggerSystem.evaluateWorkflowTriggers(
        ticketId,
        eventType,
        tenantId,
        changedData
      );
      
      // Log enhanced workflow execution
      await this.logWorkflowExecution({
        ticketId,
        eventType,
        tenantId,
        userId,
        systemType: 'enhanced',
        executedWorkflows: result.executed,
        executionTime: result.executionTime
      });
      
      return result;
      
    } catch (error) {
      console.error('Enhanced workflow processing error:', error);
      
      // Attempt fallback to standard system if enabled
      const systemConfig = await this.getSystemConfiguration(tenantId);
      if (systemConfig.fallback_to_standard) {
        console.log('Falling back to standard workflow system...');
        return await this.processStandardWorkflow(ticketId, eventType, tenantId, changedData, userId);
      }
      
      throw error;
    }
  }

  /**
   * Process workflow using standard system (backward compatibility)
   */
  async processStandardWorkflow(ticketId, eventType, tenantId, changedData, userId) {
    try {
      console.log(`Processing standard workflow for ticket ${ticketId}, event: ${eventType}`);
      
      // Load standard workflows
      const workflows = await this.getStandardWorkflows(tenantId, eventType);
      
      if (workflows.length === 0) {
        return { executed: [], message: 'No standard workflows found' };
      }
      
      const executedWorkflows = [];
      
      // Execute standard workflows
      for (const workflow of workflows) {
        const shouldExecute = await this.evaluateStandardWorkflow(
          workflow,
          ticketId,
          tenantId,
          changedData
        );
        
        if (shouldExecute) {
          await this.executeStandardActions(workflow, ticketId, tenantId);
          executedWorkflows.push({
            id: workflow.id,
            name: workflow.name,
            type: 'standard'
          });
        }
      }
      
      // Log standard workflow execution
      await this.logWorkflowExecution({
        ticketId,
        eventType,
        tenantId,
        userId,
        systemType: 'standard',
        executedWorkflows,
        executionTime: 0 // Standard system doesn't track execution time
      });
      
      return {
        executed: executedWorkflows,
        message: `Executed ${executedWorkflows.length} standard workflows`
      };
      
    } catch (error) {
      console.error('Standard workflow processing error:', error);
      throw error;
    }
  }

  /**
   * Get system configuration for tenant
   */
  async getSystemConfiguration(tenantId) {
    // Check cache first
    const cached = this.systemConfig.get(tenantId);
    if (cached && Date.now() - cached.timestamp < this.configCacheTimeout) {
      return cached.config;
    }
    
    try {
      const query = `
        SELECT 
          enhanced_system_enabled,
          custom_fields_enabled,
          analytics_enabled,
          backup_retention_days,
          max_custom_conditions_per_workflow,
          max_execution_time_ms,
          config_metadata
        FROM workflow_system_config
        WHERE tenant_id = $1
      `;
      
      const result = await this.dbPool.query(query, [tenantId]);
      
      let config;
      if (result.rows.length > 0) {
        config = result.rows[0];
      } else {
        // Create default configuration
        config = await this.createDefaultConfiguration(tenantId);
      }
      
      // Add fallback configuration
      config.fallback_to_standard = true;
      
      // Cache the configuration
      this.systemConfig.set(tenantId, {
        config,
        timestamp: Date.now()
      });
      
      return config;
      
    } catch (error) {
      console.error('Error loading system configuration:', error);
      
      // Return safe defaults
      return {
        enhanced_system_enabled: false,
        custom_fields_enabled: false,
        analytics_enabled: true,
        fallback_to_standard: true,
        max_execution_time_ms: 5000
      };
    }
  }

  /**
   * Create default system configuration for tenant
   */
  async createDefaultConfiguration(tenantId) {
    const query = `
      INSERT INTO workflow_system_config (
        tenant_id,
        enhanced_system_enabled,
        custom_fields_enabled,
        analytics_enabled,
        backup_retention_days,
        max_custom_conditions_per_workflow,
        max_execution_time_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `;
    
    const result = await this.dbPool.query(query, [
      tenantId,
      true,  // enhanced_system_enabled
      true,  // custom_fields_enabled
      true,  // analytics_enabled
      90,    // backup_retention_days
      50,    // max_custom_conditions_per_workflow
      5000   // max_execution_time_ms
    ]);
    
    return result.rows[0];
  }

  /**
   * Get standard workflows for backward compatibility
   */
  async getStandardWorkflows(tenantId, eventType) {
    const query = `
      SELECT w.*
      FROM workflows w
      WHERE w.tenant_id = $1 
        AND w.is_active = true
        AND (w.trigger_event = $2 OR w.trigger_event = 'all')
        AND NOT EXISTS (
          SELECT 1 FROM workflow_conditions wc 
          WHERE wc.workflow_id = w.id 
          AND wc.condition_type = 'custom_field'
        )
      ORDER BY w.priority DESC, w.created_at ASC
    `;
    
    const result = await this.dbPool.query(query, [tenantId, eventType]);
    return result.rows;
  }

  /**
   * Evaluate standard workflow conditions
   */
  async evaluateStandardWorkflow(workflow, ticketId, tenantId, changedData) {
    try {
      // Load workflow conditions
      const query = `
        SELECT wc.*
        FROM workflow_conditions wc
        WHERE wc.workflow_id = $1
        ORDER BY wc.id ASC
      `;
      
      const result = await this.dbPool.query(query, [workflow.id]);
      const conditions = result.rows;
      
      if (conditions.length === 0) {
        return true; // No conditions means always execute
      }
      
      // Load ticket data
      const ticketData = await this.loadTicketData(ticketId, tenantId);
      
      // Evaluate each condition
      for (const condition of conditions) {
        const conditionResult = this.evaluateStandardCondition(condition, ticketData, changedData);
        if (!conditionResult) {
          return false;
        }
      }
      
      return true;
      
    } catch (error) {
      console.error(`Error evaluating standard workflow ${workflow.id}:`, error);
      return false;
    }
  }

  /**
   * Evaluate standard condition (simplified version)
   */
  evaluateStandardCondition(condition, ticketData, changedData) {
    const { field, operator, value } = condition;
    const fieldValue = ticketData[field];
    
    switch (operator) {
      case 'equals':
        return fieldValue === value;
      case 'not_equals':
        return fieldValue !== value;
      case 'contains':
        return String(fieldValue).toLowerCase().includes(String(value).toLowerCase());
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
      default:
        return false;
    }
  }

  /**
   * Execute standard workflow actions
   */
  async executeStandardActions(workflow, ticketId, tenantId) {
    try {
      // Load workflow actions
      const query = `
        SELECT wa.*
        FROM workflow_actions wa
        WHERE wa.workflow_id = $1
        ORDER BY wa.sequence_order ASC, wa.id ASC
      `;
      
      const result = await this.dbPool.query(query, [workflow.id]);
      const actions = result.rows;
      
      // Execute each action
      for (const action of actions) {
        await this.executeStandardAction(action, ticketId, tenantId);
      }
      
    } catch (error) {
      console.error(`Error executing standard actions for workflow ${workflow.id}:`, error);
      throw error;
    }
  }

  /**
   * Execute standard action (simplified version)
   */
  async executeStandardAction(action, ticketId, tenantId) {
    const { action_type, action_config } = action;
    
    switch (action_type) {
      case 'update_field':
        const { field, value } = action_config;
        await this.dbPool.query(
          `UPDATE tickets SET ${field} = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND tenant_id = $3`,
          [value, ticketId, tenantId]
        );
        break;
        
      case 'assign_ticket':
        await this.dbPool.query(
          'UPDATE tickets SET assigned_to = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND tenant_id = $3',
          [action_config.assignee_id, ticketId, tenantId]
        );
        break;
        
      default:
        console.warn(`Standard action type not implemented: ${action_type}`);
    }
  }

  /**
   * Load ticket data
   */
  async loadTicketData(ticketId, tenantId) {
    const query = `
      SELECT t.*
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
   * Log workflow execution for analytics
   */
  async logWorkflowExecution(executionData) {
    try {
      const { ticketId, eventType, tenantId, userId, systemType, executedWorkflows, executionTime } = executionData;
      
      // Log each executed workflow
      for (const workflow of executedWorkflows) {
        const query = `
          INSERT INTO workflow_execution_analytics (
            tenant_id, workflow_id, ticket_id, execution_time_ms,
            success, conditions_evaluated, executed_at
          ) VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
        `;
        
        await this.dbPool.query(query, [
          tenantId,
          workflow.id,
          ticketId,
          executionTime,
          true,
          0 // conditions_evaluated - would need to be passed from caller
        ]);
      }
      
    } catch (error) {
      console.error('Error logging workflow execution:', error);
      // Don't throw - logging failures shouldn't break workflow execution
    }
  }

  /**
   * Update performance metrics
   */
  updatePerformanceMetrics(responseTime, success) {
    // Update average response time
    const totalTime = (this.performanceMetrics.averageResponseTime * (this.performanceMetrics.totalRequests - 1)) + responseTime;
    this.performanceMetrics.averageResponseTime = totalTime / this.performanceMetrics.totalRequests;
    
    // Update error rate
    if (!success) {
      this.performanceMetrics.errorRate = ((this.performanceMetrics.errorRate * (this.performanceMetrics.totalRequests - 1)) + 1) / this.performanceMetrics.totalRequests;
    } else {
      this.performanceMetrics.errorRate = (this.performanceMetrics.errorRate * (this.performanceMetrics.totalRequests - 1)) / this.performanceMetrics.totalRequests;
    }
  }

  /**
   * Setup event listeners for real-time features
   */
  setupEventListeners() {
    // Listen for workflow events from enhanced system
    this.on('workflow:executed', (data) => {
      console.log(`Workflow executed: ${data.workflowName} for ticket ${data.ticketId}`);
      
      // Emit to socket if available
      if (this.socketEmitter) {
        this.socketEmitter.emit('workflow:completed', data);
      }
    });
    
    this.on('workflow:error', (data) => {
      console.error(`Workflow error for ticket ${data.ticketId}: ${data.error}`);
      
      // Emit to socket if available
      if (this.socketEmitter) {
        this.socketEmitter.emit('workflow:error', data);
      }
    });
    
    // Listen for notification events
    this.on('notification:send', (data) => {
      console.log(`Sending notification for ticket ${data.ticketId}`);
      // Implementation would depend on notification service
    });
    
    // Listen for webhook events
    this.on('webhook:trigger', (data) => {
      console.log(`Triggering webhook for ticket ${data.ticketId}`);
      // Implementation would depend on webhook service
    });
  }

  /**
   * Enable enhanced system for tenant
   */
  async enableEnhancedSystem(tenantId, options = {}) {
    try {
      const query = `
        UPDATE workflow_system_config
        SET 
          enhanced_system_enabled = true,
          custom_fields_enabled = $2,
          analytics_enabled = $3,
          updated_at = CURRENT_TIMESTAMP
        WHERE tenant_id = $1
      `;
      
      await this.dbPool.query(query, [
        tenantId,
        options.customFieldsEnabled !== false,
        options.analyticsEnabled !== false
      ]);
      
      // Clear cache for this tenant
      this.systemConfig.delete(tenantId);
      
      // Clear workflow cache in enhanced system
      this.enhancedTriggerSystem.clearWorkflowCache(tenantId);
      
      console.log(`Enhanced system enabled for tenant ${tenantId}`);
      
    } catch (error) {
      console.error('Error enabling enhanced system:', error);
      throw error;
    }
  }

  /**
   * Disable enhanced system for tenant (fallback to standard)
   */
  async disableEnhancedSystem(tenantId) {
    try {
      const query = `
        UPDATE workflow_system_config
        SET 
          enhanced_system_enabled = false,
          updated_at = CURRENT_TIMESTAMP
        WHERE tenant_id = $1
      `;
      
      await this.dbPool.query(query, [tenantId]);
      
      // Clear cache for this tenant
      this.systemConfig.delete(tenantId);
      
      console.log(`Enhanced system disabled for tenant ${tenantId}`);
      
    } catch (error) {
      console.error('Error disabling enhanced system:', error);
      throw error;
    }
  }

  /**
   * Get performance metrics
   */
  getPerformanceMetrics() {
    return {
      ...this.performanceMetrics,
      enhancedUsagePercentage: this.performanceMetrics.totalRequests > 0 
        ? (this.performanceMetrics.enhancedRequests / this.performanceMetrics.totalRequests) * 100 
        : 0
    };
  }

  /**
   * Health check for the integration layer
   */
  async healthCheck() {
    try {
      // Test database connection
      await this.dbPool.query('SELECT 1');
      
      // Get enhanced trigger system health
      const enhancedHealth = await this.enhancedTriggerSystem.healthCheck();
      
      return {
        status: 'healthy',
        enhanced_system: enhancedHealth,
        performance_metrics: this.getPerformanceMetrics(),
        cache_size: this.systemConfig.size,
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

module.exports = WorkflowIntegration;
