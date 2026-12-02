/**
 * Workflow Trigger System
 * Handles automatic workflow execution based on system events
 */

import { pool, io } from './server.js';
import { WorkflowExecutionEngine } from './workflowEngine.js';
import { updateTriggerApplies, definitionTriggerType, workflowsStartedBy, TICKET_CREATED_TRIGGERS, TICKET_UPDATE_TRIGGERS } from './workflowUtils.js';

export { TRIGGER_TYPES, TRIGGER_TYPE_VALUES, isKnownTriggerType } from './triggerTypes.js';

export class WorkflowTriggerSystem {
  
  constructor() {
    this.activeListeners = new Map();
    this.scheduleIntervals = new Map();
  }
  
  /**
   * Initialize the trigger system
   */
  async initialize() {
    console.log('🎯 Initializing Workflow Trigger System...');
    
    try {
      // Load and setup active triggers
      await this.loadActiveTriggers();
      
      // Start scheduled trigger checker
      this.startScheduleChecker();
      
      console.log('✅ Workflow Trigger System initialized successfully');
      
    } catch (error) {
      console.error('❌ Failed to initialize trigger system:', error);
      throw error;
    }
  }
  
  /**
   * Load all active triggers from database
   */
  async loadActiveTriggers() {
    try {
      const result = await pool.query(`
        SELECT wt.*, w.definition, w.tenant_id
        FROM workflow_triggers wt
        JOIN workflows w ON wt.workflow_id = w.id
        WHERE wt.status = 'active'
      `);
      
      console.log(`📋 Loading ${result.rows.length} active triggers`);
      
      for (const trigger of result.rows) {
        await this.setupTrigger(trigger);
      }
      
    } catch (error) {
      console.error('❌ Error loading triggers:', error);
      throw error;
    }
  }
  
  /**
   * Setup a specific trigger
   */
  async setupTrigger(trigger) {
    try {
      const { id, workflow_id, trigger_type, configuration, tenant_id } = trigger;
      
      console.log(`⚙️ Setting up trigger: ${trigger_type} for workflow ${workflow_id}`);
      
      switch (trigger_type) {
        case 'ticket_created':
          this.setupTicketCreatedTrigger(id, workflow_id, configuration, tenant_id);
          break;
          
        case 'ticket_updated':
          this.setupTicketUpdatedTrigger(id, workflow_id, configuration, tenant_id);
          break;
          
        case 'schedule':
          // Schedule triggers are durable now: workflowScheduler.js keeps them in workflow_schedules and fires them
          // (an in-memory setInterval here would double-fire and be lost on restart).
          break;
          
        case 'webhook':
          this.setupWebhookTrigger(id, workflow_id, configuration, tenant_id);
          break;
          
        default:
          console.warn(`⚠️ Unknown trigger type: ${trigger_type}`);
      }
      
    } catch (error) {
      console.error(`❌ Error setting up trigger ${trigger.id}:`, error);
    }
  }
  
  /**
   * Setup ticket created trigger
   */
  setupTicketCreatedTrigger(triggerId, workflowId, configuration, tenantId) {
    const listener = async (ticketData) => {
      try {
        // Check if trigger conditions are met
        if (this.evaluateTriggerConditions(ticketData, configuration?.conditions)) {
          console.log(`🎯 Ticket created trigger activated: ${triggerId}`);
          
          const context = {
            trigger: 'ticket_created',
            ticket: ticketData,
            tenantId
          };
          
          await WorkflowExecutionEngine.executeWorkflow(workflowId, context, tenantId);
          
          // Log trigger activation
          await this.logTriggerActivation(triggerId, workflowId, context);
          return true;
        }
        return false;
        
      } catch (error) {
        console.error(`❌ Error in ticket created trigger ${triggerId}:`, error);
        await this.logTriggerError(triggerId, error.message);
        return false;
      }
    };
    // Listeners are shared by every tenant's events: remember whose they are so they are never run for another tenant's ticket
    listener.tenantId = tenantId;
    listener.workflowId = workflowId;
    
    this.activeListeners.set(`ticket_created_${triggerId}`, listener);
    
    // In a real implementation, you would register this with your event system
    console.log(`✅ Ticket created trigger registered: ${triggerId}`);
  }
  
  /**
   * Setup ticket updated trigger
   */
  setupTicketUpdatedTrigger(triggerId, workflowId, configuration, tenantId) {
    const listener = async (ticketData, changes) => {
      try {
        // Check if trigger conditions are met
        if (this.evaluateTriggerConditions(ticketData, configuration?.conditions, changes)) {
          console.log(`🎯 Ticket updated trigger activated: ${triggerId}`);
          
          const context = {
            trigger: 'ticket_updated',
            ticket: ticketData,
            changes: changes,
            tenantId
          };
          
          await WorkflowExecutionEngine.executeWorkflow(workflowId, context, tenantId);
          
          // Log trigger activation
          await this.logTriggerActivation(triggerId, workflowId, context);
          return true;
        }
        return false;
        
      } catch (error) {
        console.error(`❌ Error in ticket updated trigger ${triggerId}:`, error);
        await this.logTriggerError(triggerId, error.message);
        return false;
      }
    };
    listener.tenantId = tenantId;
    listener.workflowId = workflowId;
    
    this.activeListeners.set(`ticket_updated_${triggerId}`, listener);
    
    console.log(`✅ Ticket updated trigger registered: ${triggerId}`);
  }
  
  /**
   * Setup schedule trigger
   */
  async setupScheduleTrigger(triggerId, workflowId, configuration, tenantId) {
    try {
      const { schedule_type, interval, cron_expression } = configuration || {};
      
      let intervalMs;
      
      if (schedule_type === 'interval') {
        intervalMs = interval * 1000; // Convert seconds to milliseconds
      } else if (schedule_type === 'cron') {
        // For simplicity, we'll implement basic cron support
        // In a production system, you'd use a proper cron library
        intervalMs = this.parseCronExpression(cron_expression);
      } else {
        throw new Error(`Unsupported schedule type: ${schedule_type}`);
      }
      
      const scheduleInterval = setInterval(async () => {
        try {
          console.log(`⏰ Schedule trigger activated: ${triggerId}`);
          
          const context = {
            trigger: 'schedule',
            scheduledAt: new Date(),
            tenantId
          };
          
          await WorkflowExecutionEngine.executeWorkflow(workflowId, context, tenantId);
          
          // Log trigger activation
          await this.logTriggerActivation(triggerId, workflowId, context);
          
        } catch (error) {
          console.error(`❌ Error in schedule trigger ${triggerId}:`, error);
          await this.logTriggerError(triggerId, error.message);
        }
      }, intervalMs);
      
      this.scheduleIntervals.set(triggerId, scheduleInterval);
      
      console.log(`✅ Schedule trigger registered: ${triggerId} (${intervalMs}ms interval)`);
      
    } catch (error) {
      console.error(`❌ Error setting up schedule trigger ${triggerId}:`, error);
      throw error;
    }
  }
  
  /**
   * Setup webhook trigger (for external HTTP callbacks)
   */
  setupWebhookTrigger(triggerId, workflowId, configuration, tenantId) {
    // Webhook triggers are handled by HTTP endpoints
    // This method just registers the trigger for validation
    console.log(`✅ Webhook trigger registered: ${triggerId}`);
  }
  
  /**
   * Start the background checker for scheduled triggers
   */
  startScheduleChecker() {
    // Scheduled triggers are owned by the durable scheduler (workflowScheduler.js); nothing to poll here.
    console.log('⏰ Scheduled triggers are handled by the durable scheduler');
  }
  
  /**
   * Check for new scheduled triggers that need to be setup
   */
  async checkScheduledTriggers() {
    try {
      const result = await pool.query(`
        SELECT wt.*, w.tenant_id
        FROM workflow_triggers wt
        JOIN workflows w ON wt.workflow_id = w.id
        WHERE wt.trigger_type = 'schedule' 
        AND wt.status = 'active' 
        AND w.status = 'active'
        AND wt.updated_at > NOW() - INTERVAL '2 minutes'
      `);
      
      for (const trigger of result.rows) {
        const triggerId = trigger.id;
        
        // Remove existing interval if it exists
        if (this.scheduleIntervals.has(triggerId)) {
          clearInterval(this.scheduleIntervals.get(triggerId));
          this.scheduleIntervals.delete(triggerId);
        }
        
        // Setup new interval
        await this.setupScheduleTrigger(
          triggerId,
          trigger.workflow_id,
          trigger.config,
          trigger.tenant_id
        );
      }
      
    } catch (error) {
      console.error('❌ Error checking scheduled triggers:', error);
    }
  }
  
  /**
   * Evaluate trigger conditions
   */
  evaluateTriggerConditions(data, conditions, changes = null) {
    if (!conditions || conditions.length === 0) {
      return true; // No conditions means always trigger
    }
    
    for (const condition of conditions) {
      const { field, operator, value } = condition;
      let actualValue;
      
      // Get value from data or changes
      if (changes && changes[field] !== undefined) {
        actualValue = changes[field];
      } else {
        actualValue = this.getNestedValue(data, field);
      }
      
      // Evaluate condition
      const conditionMet = this.evaluateCondition(actualValue, operator, value);
      
      if (!conditionMet) {
        return false; // All conditions must be met
      }
    }
    
    return true;
  }
  
  /**
   * Evaluate a single condition
   */
  evaluateCondition(actualValue, operator, expectedValue) {
    switch (operator) {
      case 'equals':
        return actualValue === expectedValue;
      case 'not_equals':
        return actualValue !== expectedValue;
      case 'contains':
        return String(actualValue).toLowerCase().includes(String(expectedValue).toLowerCase());
      case 'greater_than':
        return Number(actualValue) > Number(expectedValue);
      case 'less_than':
        return Number(actualValue) < Number(expectedValue);
      case 'is_empty':
        return !actualValue || actualValue === '';
      case 'is_not_empty':
        return actualValue && actualValue !== '';
      case 'changed':
        return actualValue !== undefined; // For change-based triggers
      default:
        console.warn(`⚠️ Unknown condition operator: ${operator}`);
        return false;
    }
  }
  
  /**
   * Get nested value from object using dot notation
   */
  getNestedValue(obj, path) {
    return path.split('.').reduce((current, key) => {
      return current && current[key];
    }, obj);
  }
  
  /**
   * Parse cron expression (simplified implementation)
   */
  parseCronExpression(cronExpression) {
    // This is a simplified cron parser
    // In production, use a proper cron library like 'node-cron'
    
    const parts = cronExpression.split(' ');
    if (parts.length !== 5) {
      throw new Error('Invalid cron expression');
    }
    
    const [minute, hour, day, month, weekday] = parts;
    
    // For simplicity, only handle basic interval patterns
    if (minute.startsWith('*/')) {
      const interval = parseInt(minute.substring(2));
      return interval * 60 * 1000; // Convert minutes to milliseconds
    }
    
    // Default to 1 hour for complex expressions
    return 60 * 60 * 1000;
  }
  
  /**
   * Log trigger activation
   */
  async logTriggerActivation(triggerId, workflowId, context) {
    if (!triggerId) return; // a workflow without a stored trigger row (trigger_id is required by the log table)
    try {
      await pool.query(`
        INSERT INTO workflow_trigger_logs (trigger_id, workflow_id, tenant_id, status, context, activation_time, created_at)
        VALUES ($1, $2, $3, 'activated', $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `, [triggerId, workflowId, context?.tenantId || null, JSON.stringify(context)]);
      
    } catch (error) {
      console.error('Failed to log trigger activation:', error.message);
    }
  }
  
  /**
   * Log trigger error
   */
  async logTriggerError(triggerId, errorMessage) {
    if (!triggerId) return;
    try {
      await pool.query(`
        INSERT INTO workflow_trigger_logs (trigger_id, status, error, activation_time, created_at)
        VALUES ($1, 'error', $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `, [triggerId, errorMessage]);
      
    } catch (error) {
      console.error('Failed to log trigger error:', error.message);
    }
  }
  
  /**
   * Remove a trigger
   */
  async removeTrigger(triggerId) {
    try {
      // Remove event listeners
      for (const [key, listener] of this.activeListeners.entries()) {
        if (key.includes(triggerId)) {
          this.activeListeners.delete(key);
        }
      }
      
      // Clear schedule intervals
      if (this.scheduleIntervals.has(triggerId)) {
        clearInterval(this.scheduleIntervals.get(triggerId));
        this.scheduleIntervals.delete(triggerId);
      }
      
      console.log(`✅ Trigger removed: ${triggerId}`);
      
    } catch (error) {
      console.error(`❌ Error removing trigger ${triggerId}:`, error);
    }
  }
  
  /**
   * External trigger activation (for webhooks, API calls, etc.)
   */
  async triggerWorkflow(triggerId, context) {
    try {
      const result = await pool.query(`
        SELECT wt.*, w.tenant_id
        FROM workflow_triggers wt
        JOIN workflows w ON wt.workflow_id = w.id
        WHERE wt.id = $1 AND wt.status = 'active' AND w.status = 'active'
      `, [triggerId]);
      
      if (result.rows.length === 0) {
        throw new Error('Trigger not found or inactive');
      }
      
      const trigger = result.rows[0];
      
      console.log(`🎯 External trigger activated: ${triggerId}`);
      
      await WorkflowExecutionEngine.executeWorkflow(
        trigger.workflow_id,
        { ...context, tenantId: trigger.tenant_id },
        trigger.tenant_id
      );
      
      // Log trigger activation
      await this.logTriggerActivation(triggerId, trigger.workflow_id, context);
      
      return { success: true, message: 'Workflow triggered successfully' };
      
    } catch (error) {
      console.error(`❌ Error triggering workflow ${triggerId}:`, error);
      await this.logTriggerError(triggerId, error.message);
      throw error;
    }
  }
  
  /**
   * Cleanup trigger system
   */
  async cleanup() {
    console.log('🧹 Cleaning up trigger system...');
    
    // Clear scheduled intervals
    for (const [id, interval] of this.scheduleIntervals) {
      clearInterval(interval);
    }
    
    // Clear listeners
    this.activeListeners.clear();
    this.scheduleIntervals.clear();
    
    console.log('✅ Trigger system cleanup completed');
  }

  /**
   * The active workflows of a tenant that start on one of `types`, read from the database on every event. Nothing is kept
   * in memory between events, so activating, deactivating, editing or deleting a workflow takes effect with the next
   * ticket, with no restart (an in-memory registry loaded at start-up used to keep running workflows that had been
   * switched off, and to miss workflows that were switched on).
   */
  async findActiveWorkflows(tenantId, types) {
    const result = await pool.query(
      `SELECT w.id, w.name, w.definition, w.tenant_id,
              (SELECT wt.id FROM workflow_triggers wt WHERE wt.workflow_id = w.id AND wt.status = 'active' ORDER BY wt.created_at DESC LIMIT 1) AS trigger_id
         FROM workflows w
        WHERE w.status = 'active' AND w.tenant_id = $1`,
      [tenantId]
    );
    return workflowsStartedBy(result.rows, types);
  }

  /**
   * Handle ticket created event from ticket service
   */
  async handleTicketCreatedEvent(ticketData, tenantId) {
    console.log(`🎯 Processing ticket_created event for ticket ${ticketData.id} (tenant: ${tenantId})`);
    let triggersActivated = 0;
    try {
      const workflows = await this.findActiveWorkflows(tenantId, TICKET_CREATED_TRIGGERS);
      console.log(`📋 Found ${workflows.length} active workflows with ticket_created trigger for tenant ${tenantId}`);
      for (const workflow of workflows) {
        try {
          const conditions = workflow.definition?.conditions || [];
          if (!this.evaluateTriggerConditions(ticketData, conditions)) {
            console.log(`⏭️ Workflow "${workflow.name}" conditions not met, skipping`);
            continue;
          }
          console.log(`🚀 Executing workflow "${workflow.name}" (${workflow.id}) for ticket ${ticketData.id}`);
          const context = { trigger: 'ticket_created', ticket: ticketData, tenantId: workflow.tenant_id };
          await WorkflowExecutionEngine.executeWorkflow(workflow.id, context, workflow.tenant_id);
          triggersActivated++;
          await this.logTriggerActivation(workflow.trigger_id, workflow.id, context);
        } catch (execError) {
          console.error(`❌ Error executing workflow ${workflow.id}:`, execError);
          await this.logTriggerError(workflow.trigger_id, execError.message);
        }
      }
    } catch (dbError) {
      console.error('❌ Error querying workflows:', dbError);
    }
    console.log(`✅ Processed ticket_created event: ${triggersActivated} workflows executed`);
  }

  /** Does this update-style trigger type apply to the fields that changed? */
  updateTriggerApplies(triggerType, changes = {}) {
    return updateTriggerApplies(triggerType, changes);
  }

  /**
   * Handle ticket updated event from ticket service
   */
  async handleTicketUpdatedEvent(ticketData, tenantId, changes = {}) {
    console.log(`🎯 Processing ticket_updated event for ticket ${ticketData.id} (tenant: ${tenantId})`);
    let triggersActivated = 0;
    try {
      const workflows = await this.findActiveWorkflows(tenantId, TICKET_UPDATE_TRIGGERS);
      console.log(`📋 Found ${workflows.length} active workflows with an update-style trigger for tenant ${tenantId}`);
      for (const workflow of workflows) {
        try {
          // status_changed / priority_changed / user_assigned / ticket_closed fire only for the matching change
          if (!this.updateTriggerApplies(definitionTriggerType(workflow.definition), changes)) continue;
          const conditions = workflow.definition?.conditions || [];
          if (!this.evaluateTriggerConditions(ticketData, conditions, changes)) {
            console.log(`⏭️ Workflow "${workflow.name}" conditions not met, skipping`);
            continue;
          }
          console.log(`🚀 Executing workflow "${workflow.name}" (${workflow.id}) for ticket ${ticketData.id}`);
          const context = { trigger: 'ticket_updated', ticket: ticketData, changes, tenantId: workflow.tenant_id };
          await WorkflowExecutionEngine.executeWorkflow(workflow.id, context, workflow.tenant_id);
          triggersActivated++;
          await this.logTriggerActivation(workflow.trigger_id, workflow.id, context);
        } catch (execError) {
          console.error(`❌ Error executing workflow ${workflow.id}:`, execError);
          await this.logTriggerError(workflow.trigger_id, execError.message);
        }
      }
    } catch (dbError) {
      console.error('❌ Error querying workflows:', dbError);
    }
    console.log(`✅ Processed ticket_updated event: ${triggersActivated} workflows executed`);
  }
}

// Export singleton instance
export const triggerSystem = new WorkflowTriggerSystem();
