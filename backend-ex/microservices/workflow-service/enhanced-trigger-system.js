/**
 * Enhanced Workflow Trigger System with Custom Fields Support
 * 
 * This extends the existing triggerSystem.js to support custom fields
 * while maintaining full backward compatibility.
 */

import { WorkflowTriggerSystem } from './triggerSystem.js';
import enhancedConditionEngine from './enhanced-condition-engine.js';
import { pool } from './server.js';

export class EnhancedWorkflowTriggerSystem extends WorkflowTriggerSystem {
  
  constructor() {
    super();
    this.conditionEngine = enhancedConditionEngine;
  }

  /**
   * Enhanced condition evaluation with custom fields support
   * This overrides the parent class method to support custom fields
   */
  async evaluateTriggerConditions(ticketData, conditions, tenantId, changes = null) {
    // If no tenant ID is provided, fall back to the original method
    if (!tenantId) {
      console.warn('No tenantId provided for condition evaluation, using legacy method');
      return super.evaluateTriggerConditions(ticketData, conditions, changes);
    }

    try {
      // Use the enhanced condition engine
      const result = await this.conditionEngine.evaluateConditions(
        ticketData, 
        conditions, 
        tenantId, 
        changes
      );
      
      // Log detailed evaluation for audit purposes
      await this.logConditionEvaluation(ticketData, conditions, result, tenantId);
      
      return result.result;
      
    } catch (error) {
      console.error('Enhanced condition evaluation failed, falling back to legacy:', error);
      
      // Fallback to the original method if enhanced evaluation fails
      return super.evaluateTriggerConditions(ticketData, conditions, changes);
    }
  }

  /**
   * Enhanced ticket created trigger with custom fields
   */
  setupTicketCreatedTrigger(triggerId, workflowId, configuration, tenantId) {
    const listener = async (ticketData) => {
      try {
        // Enhanced condition evaluation with custom fields support
        const conditionsMet = await this.evaluateTriggerConditions(
          ticketData, 
          configuration?.conditions, 
          tenantId
        );
        
        if (conditionsMet) {
          console.log(`🎯 Enhanced ticket created trigger activated: ${triggerId}`);
          
          const context = {
            trigger: 'ticket_created',
            ticket: ticketData,
            tenantId,
            customFields: ticketData.custom_fields || {},
            triggerId,
            workflowId
          };
          
          // Execute the workflow with enhanced context
          await this.executeWorkflowWithEnhancedContext(workflowId, context, tenantId);
          
          // Enhanced logging
          await this.logEnhancedTriggerActivation(triggerId, workflowId, context);
        }
        
      } catch (error) {
        console.error(`❌ Error in enhanced ticket created trigger ${triggerId}:`, error);
        await this.logTriggerError(triggerId, error.message, {
          ticket: ticketData,
          configuration,
          tenantId
        });
      }
    };
    
    this.activeListeners.set(`ticket_created_${triggerId}`, listener);
    console.log(`✅ Enhanced ticket created trigger registered: ${triggerId}`);
  }

  /**
   * Enhanced ticket updated trigger with custom fields
   */
  setupTicketUpdatedTrigger(triggerId, workflowId, configuration, tenantId) {
    const listener = async (ticketData, changes) => {
      try {
        // Enhanced condition evaluation with custom fields support
        const conditionsMet = await this.evaluateTriggerConditions(
          ticketData, 
          configuration?.conditions, 
          tenantId, 
          changes
        );
        
        if (conditionsMet) {
          console.log(`🎯 Enhanced ticket updated trigger activated: ${triggerId}`);
          
          const context = {
            trigger: 'ticket_updated',
            ticket: ticketData,
            changes: changes,
            tenantId,
            customFields: ticketData.custom_fields || {},
            customFieldChanges: this.extractCustomFieldChanges(changes),
            triggerId,
            workflowId
          };
          
          // Execute the workflow with enhanced context
          await this.executeWorkflowWithEnhancedContext(workflowId, context, tenantId);
          
          // Enhanced logging
          await this.logEnhancedTriggerActivation(triggerId, workflowId, context);
        }
        
      } catch (error) {
        console.error(`❌ Error in enhanced ticket updated trigger ${triggerId}:`, error);
        await this.logTriggerError(triggerId, error.message, {
          ticket: ticketData,
          changes,
          configuration,
          tenantId
        });
      }
    };
    
    this.activeListeners.set(`ticket_updated_${triggerId}`, listener);
    console.log(`✅ Enhanced ticket updated trigger registered: ${triggerId}`);
  }

  /**
   * Execute workflow with enhanced context including custom fields
   */
  async executeWorkflowWithEnhancedContext(workflowId, context, tenantId) {
    try {
      // Import WorkflowExecutionEngine dynamically to avoid circular dependencies
      const { WorkflowExecutionEngine } = await import('./workflowEngine.js');
      
      // Enhanced context with custom field metadata
      const enhancedContext = {
        ...context,
        customFieldsMetadata: await this.getCustomFieldsMetadata(tenantId),
        executionStartTime: new Date(),
        enhancedFeatures: {
          customFieldsSupported: true,
          typeAwareEvaluation: true,
          auditTrail: true
        }
      };
      
      return await WorkflowExecutionEngine.executeWorkflow(workflowId, enhancedContext, tenantId);
      
    } catch (error) {
      console.error('Error executing workflow with enhanced context:', error);
      throw error;
    }
  }

  /**
   * Extract custom field changes from the changes object
   */
  extractCustomFieldChanges(changes) {
    if (!changes || !changes.custom_fields) {
      return {};
    }
    
    return changes.custom_fields;
  }

  /**
   * Get custom fields metadata for a tenant
   */
  async getCustomFieldsMetadata(tenantId) {
    try {
      const result = await pool.query(`
        SELECT 
          field_key,
          name,
          field_type,
          is_required,
          static_options,
          validation_rules,
          display_config
        FROM dynamic_custom_fields 
        WHERE tenant_id = $1
        ORDER BY display_order, name
      `, [tenantId]);
      
      return result.rows.reduce((acc, field) => {
        acc[field.field_key] = {
          name: field.name,
          type: field.field_type,
          required: field.is_required,
          options: field.static_options,
          validation: field.validation_rules,
          display: field.display_config
        };
        return acc;
      }, {});
      
    } catch (error) {
      console.error('Error loading custom fields metadata:', error);
      return {};
    }
  }

  /**
   * Enhanced trigger activation logging
   */
  async logEnhancedTriggerActivation(triggerId, workflowId, context) {
    try {
      await pool.query(`
        INSERT INTO workflow_trigger_logs (
          trigger_id,
          workflow_id,
          tenant_id,
          activation_time,
          trigger_data,
          custom_fields_data,
          execution_context
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [
        triggerId,
        workflowId,
        context.tenantId,
        new Date(),
        JSON.stringify(context.ticket || {}),
        JSON.stringify(context.customFields || {}),
        JSON.stringify({
          trigger: context.trigger,
          changes: context.changes,
          hasCustomFields: Object.keys(context.customFields || {}).length > 0
        })
      ]);
      
    } catch (error) {
      // Don't fail workflow execution if logging fails
      console.error('Error logging enhanced trigger activation:', error);
    }
  }

  /**
   * Log condition evaluation for audit trail
   */
  async logConditionEvaluation(ticketData, conditions, result, tenantId) {
    try {
      await pool.query(`
        INSERT INTO workflow_condition_evaluations (
          tenant_id,
          ticket_id,
          conditions,
          evaluation_result,
          evaluation_details,
          evaluated_at
        ) VALUES ($1, $2, $3, $4, $5, $6)
      `, [
        tenantId,
        ticketData.id,
        JSON.stringify(conditions),
        result.result,
        JSON.stringify(result.evaluations || []),
        new Date()
      ]);
      
    } catch (error) {
      // Don't fail workflow execution if logging fails
      console.error('Error logging condition evaluation:', error);
    }
  }

  /**
   * Enhanced trigger error logging
   */
  async logTriggerError(triggerId, errorMessage, context = {}) {
    try {
      await pool.query(`
        INSERT INTO workflow_trigger_errors (
          trigger_id,
          error_message,
          error_context,
          tenant_id,
          occurred_at
        ) VALUES ($1, $2, $3, $4, $5)
      `, [
        triggerId,
        errorMessage,
        JSON.stringify(context),
        context.tenantId,
        new Date()
      ]);
      
    } catch (error) {
      // Don't fail workflow execution if logging fails
      console.error('Error logging trigger error:', error);
    }
  }

  /**
   * Handle ticket created event (override parent method)
   */
  async handleTicketCreatedEvent(ticketData, tenantId) {
    try {
      console.log(`📋 Enhanced processing ticket created event for tenant: ${tenantId}`);
      
      // Get active triggers for this tenant and event type
      const triggers = await this.getActiveTriggers(tenantId, 'ticket_created');
      
      for (const trigger of triggers) {
        const listener = await this.ensureListener('ticket_created', trigger);
        if (listener) {
          await listener(ticketData);
        }
      }
      
    } catch (error) {
      console.error('Error handling enhanced ticket created event:', error);
      throw error;
    }
  }

  /**
   * Handle ticket updated event (override parent method)
   */
  async handleTicketUpdatedEvent(ticketData, tenantId, changes) {
    try {
      console.log(`📋 Enhanced processing ticket updated event for tenant: ${tenantId}`);
      
      // Get active triggers for this tenant and event type
      const triggers = await this.getActiveTriggers(tenantId, 'ticket_updated');
      
      for (const trigger of triggers) {
        const listener = await this.ensureListener('ticket_updated', trigger);
        if (listener) {
          await listener(ticketData, changes);
        }
      }
      
    } catch (error) {
      console.error('Error handling enhanced ticket updated event:', error);
      throw error;
    }
  }

  /**
   * The listener of a trigger row read from the database for this event. Rows are read on every event, but the listeners
   * are built from them only once; a listener that is missing (the workflow was activated or edited after start-up) or was
   * built from an older configuration is built again here, so changes take effect without restarting the service.
   */
  async ensureListener(kind, trigger) {
    const key = `${kind}_${trigger.id}`;
    const signature = JSON.stringify(trigger.configuration ?? null);
    let listener = this.activeListeners.get(key);
    if (!listener || listener.signature !== signature || listener.workflowId !== trigger.workflow_id) {
      await this.setupTrigger(trigger);
      listener = this.activeListeners.get(key);
      if (listener) {
        listener.signature = signature;
        listener.workflowId = trigger.workflow_id;
        listener.tenantId = trigger.tenant_id;
      }
    }
    return listener;
  }

  /**
   * Get active triggers for a specific tenant and event type
   */
  async getActiveTriggers(tenantId, triggerType) {
    try {
      const result = await pool.query(`
        SELECT wt.*, w.tenant_id
        FROM workflow_triggers wt
        JOIN workflows w ON wt.workflow_id = w.id
        WHERE w.tenant_id = $1 
          AND wt.trigger_type = $2 
          AND wt.status = 'active'
          AND w.status = 'active'
      `, [tenantId, triggerType]);
      
      return result.rows;
      
    } catch (error) {
      console.error('Error getting active triggers:', error);
      return [];
    }
  }

  /**
   * Validate workflow configuration with custom fields
   */
  async validateWorkflowConfiguration(workflowConfig, tenantId) {
    try {
      const { trigger_conditions } = workflowConfig;
      
      if (!trigger_conditions || trigger_conditions.length === 0) {
        return { valid: true, message: 'No conditions to validate' };
      }
      
      // Get custom fields for validation
      const customFields = await this.conditionEngine.getCustomFieldsConfig(tenantId);
      
      const validationErrors = [];
      
      for (const condition of trigger_conditions) {
        try {
          // Validate each condition
          this.conditionEngine.validateCondition(condition, tenantId);
          
          // Check if field exists (standard or custom)
          const fieldInfo = this.conditionEngine.getFieldInfo(condition.field, customFields);
          if (!fieldInfo.type) {
            validationErrors.push(`Unknown field: ${condition.field}`);
            continue;
          }
          
          // Validate operator compatibility
          const supportedOperators = this.conditionEngine.getSupportedOperators(fieldInfo.type);
          if (!supportedOperators.includes(condition.operator)) {
            validationErrors.push(
              `Operator '${condition.operator}' is not supported for field type '${fieldInfo.type}' (field: ${condition.field})`
            );
          }
          
        } catch (error) {
          validationErrors.push(`Condition validation error: ${error.message}`);
        }
      }
      
      return {
        valid: validationErrors.length === 0,
        errors: validationErrors,
        message: validationErrors.length === 0 ? 'All conditions valid' : 'Validation errors found'
      };
      
    } catch (error) {
      console.error('Error validating workflow configuration:', error);
      return {
        valid: false,
        errors: [error.message],
        message: 'Validation failed due to system error'
      };
    }
  }

  /**
   * Clear custom fields cache when configuration changes
   */
  async invalidateCustomFieldsCache(tenantId) {
    this.conditionEngine.clearCacheForTenant(tenantId);
    console.log(`🔄 Custom fields cache cleared for tenant: ${tenantId}`);
  }
}

// Create enhanced instance that can be used as a drop-in replacement
export const enhancedTriggerSystem = new EnhancedWorkflowTriggerSystem();

// Backward compatibility export
export { enhancedTriggerSystem as triggerSystem };
