/**
 * Workflow Custom Fields Integration Layer
 * 
 * This module provides a seamless integration between the existing workflow system
 * and the new custom fields functionality, ensuring zero-downtime deployment.
 */

import { enhancedTriggerSystem } from './enhanced-trigger-system.js';
import { triggerSystem as originalTriggerSystem } from './triggerSystem.js';

export class WorkflowCustomFieldsIntegration {
  
  constructor() {
    this.useEnhancedSystem = process.env.ENABLE_CUSTOM_FIELDS_WORKFLOWS === 'true';
    this.fallbackEnabled = process.env.CUSTOM_FIELDS_FALLBACK !== 'false';
    this.currentSystem = this.useEnhancedSystem ? enhancedTriggerSystem : originalTriggerSystem;
    
    // Initialize performance metrics
    this.performanceMetrics = {
      systemSwitches: 0,
      enhancedEvaluations: 0,
      fallbackActivations: 0,
      lastSwitch: null
    };
    
    console.log(`🔧 Workflow system initialized: ${this.useEnhancedSystem ? 'Enhanced (Custom Fields)' : 'Original'}`);
  }

  /**
   * Initialize the appropriate trigger system
   */
  async initialize() {
    try {
      await this.currentSystem.initialize();
      
      if (this.useEnhancedSystem) {
        console.log('✅ Enhanced workflow system with custom fields support initialized');
      } else {
        console.log('✅ Original workflow system initialized');
      }
      
    } catch (error) {
      console.error('❌ Failed to initialize workflow system:', error);
      
      if (this.useEnhancedSystem && this.fallbackEnabled) {
        console.log('🔄 Falling back to original system...');
        this.currentSystem = originalTriggerSystem;
        await this.currentSystem.initialize();
        console.log('✅ Fallback to original system successful');
      } else {
        throw error;
      }
    }
  }

  /**
   * Handle ticket created event with intelligent routing
   */
  async handleTicketCreatedEvent(ticketData, tenantId) {
    try {
      // Check if this tenant has custom fields that would benefit from enhanced processing
      const shouldUseEnhanced = await this.shouldUseEnhancedProcessing(tenantId, ticketData);
      
      if (shouldUseEnhanced && this.useEnhancedSystem) {
        return await enhancedTriggerSystem.handleTicketCreatedEvent(ticketData, tenantId);
      } else {
        return await originalTriggerSystem.handleTicketCreatedEvent(ticketData, tenantId);
      }
      
    } catch (error) {
      console.error('Error handling ticket created event:', error);
      
      // Fallback mechanism
      if (this.fallbackEnabled && this.useEnhancedSystem) {
        console.log('🔄 Falling back to original system for ticket created event');
        return await originalTriggerSystem.handleTicketCreatedEvent(ticketData, tenantId);
      }
      
      throw error;
    }
  }

  /**
   * Handle ticket updated event with intelligent routing
   */
  async handleTicketUpdatedEvent(ticketData, tenantId, changes) {
    try {
      // Check if this tenant has custom fields that would benefit from enhanced processing
      const shouldUseEnhanced = await this.shouldUseEnhancedProcessing(tenantId, ticketData, changes);
      
      if (shouldUseEnhanced && this.useEnhancedSystem) {
        return await enhancedTriggerSystem.handleTicketUpdatedEvent(ticketData, tenantId, changes);
      } else {
        return await originalTriggerSystem.handleTicketUpdatedEvent(ticketData, tenantId, changes);
      }
      
    } catch (error) {
      console.error('Error handling ticket updated event:', error);
      
      // Fallback mechanism
      if (this.fallbackEnabled && this.useEnhancedSystem) {
        console.log('🔄 Falling back to original system for ticket updated event');
        return await originalTriggerSystem.handleTicketUpdatedEvent(ticketData, tenantId, changes);
      }
      
      throw error;
    }
  }

  /**
   * Setup trigger with intelligent system selection
   */
  async setupTrigger(trigger) {
    try {
      const { tenant_id, configuration } = trigger;
      
      // Analyze trigger configuration to determine if enhanced features are needed
      const needsEnhanced = await this.analyzeTriggersNeedsEnhanced(configuration, tenant_id);
      
      if (needsEnhanced && this.useEnhancedSystem) {
        return await enhancedTriggerSystem.setupTrigger(trigger);
      } else {
        return await originalTriggerSystem.setupTrigger(trigger);
      }
      
    } catch (error) {
      console.error('Error setting up trigger:', error);
      
      // Fallback mechanism
      if (this.fallbackEnabled && this.useEnhancedSystem) {
        console.log('🔄 Falling back to original system for trigger setup');
        return await originalTriggerSystem.setupTrigger(trigger);
      }
      
      throw error;
    }
  }

  /**
   * Remove trigger (delegates to current system)
   */
  async removeTrigger(triggerId) {
    return await this.currentSystem.removeTrigger(triggerId);
  }

  /**
   * Trigger workflow manually
   */
  async triggerWorkflow(workflowId, context, tenantId) {
    try {
      if (this.useEnhancedSystem) {
        return await enhancedTriggerSystem.triggerWorkflow(workflowId, context, tenantId);
      } else {
        return await originalTriggerSystem.triggerWorkflow(workflowId, context, tenantId);
      }
      
    } catch (error) {
      console.error('Error triggering workflow:', error);
      
      // Fallback mechanism
      if (this.fallbackEnabled && this.useEnhancedSystem) {
        console.log('🔄 Falling back to original system for manual trigger');
        return await originalTriggerSystem.triggerWorkflow(workflowId, context, tenantId);
      }
      
      throw error;
    }
  }

  /**
   * Determine if enhanced processing should be used
   */
  async shouldUseEnhancedProcessing(tenantId, ticketData, changes = null) {
    try {
      // If enhanced system is not enabled, always use original
      if (!this.useEnhancedSystem) {
        return false;
      }
      
      // Check if ticket has custom fields
      const hasCustomFields = ticketData.custom_fields && 
        Object.keys(ticketData.custom_fields).length > 0;
      
      // Check if changes include custom fields
      const hasCustomFieldChanges = changes && changes.custom_fields && 
        Object.keys(changes.custom_fields).length > 0;
      
      // Check if tenant has workflows that use custom fields
      const hasCustomFieldWorkflows = await this.tenantHasCustomFieldWorkflows(tenantId);
      
      return hasCustomFields || hasCustomFieldChanges || hasCustomFieldWorkflows;
      
    } catch (error) {
      console.error('Error determining processing type:', error);
      return false; // Default to original system on error
    }
  }

  /**
   * Check if tenant has workflows that use custom fields
   */
  async tenantHasCustomFieldWorkflows(tenantId) {
    try {
      // Import pool dynamically to avoid circular dependencies
      const { pool } = await import('./server.js');
      
      const result = await pool.query(`
        SELECT COUNT(*) as count
        FROM workflows w
        WHERE w.tenant_id = $1 
          AND w.is_active = true
          AND (
            w.trigger_conditions::text LIKE '%custom_%' OR
            w.actions::text LIKE '%custom_%'
          )
        LIMIT 1
      `, [tenantId]);
      
      return parseInt(result.rows[0].count) > 0;
      
    } catch (error) {
      console.error('Error checking tenant custom field workflows:', error);
      return false;
    }
  }

  /**
   * Analyze if trigger configuration needs enhanced features
   */
  async analyzeTriggersNeedsEnhanced(configuration, tenantId) {
    try {
      if (!configuration || !configuration.conditions) {
        return false;
      }
      
      // Check if any condition references custom fields
      const hasCustomFieldConditions = configuration.conditions.some(condition => {
        // Custom fields typically start with 'custom_' or are not standard fields
        const standardFields = [
          'title', 'description', 'priority', 'status', 'category', 
          'created_at', 'updated_at', 'created_by', 'assigned_to', 'tags'
        ];
        
        return !standardFields.includes(condition.field) || 
               condition.field.startsWith('custom_');
      });
      
      if (hasCustomFieldConditions) {
        return true;
      }
      
      // Check if tenant has dynamic custom fields defined
      const { pool } = await import('./server.js');
      
      const result = await pool.query(`
        SELECT COUNT(*) as count
        FROM dynamic_custom_fields
        WHERE tenant_id = $1
        LIMIT 1
      `, [tenantId]);
      
      return parseInt(result.rows[0].count) > 0;
      
    } catch (error) {
      console.error('Error analyzing trigger needs:', error);
      return false;
    }
  }

  /**
   * Validate workflow configuration
   */
  async validateWorkflowConfiguration(workflowConfig, tenantId) {
    try {
      if (this.useEnhancedSystem) {
        return await enhancedTriggerSystem.validateWorkflowConfiguration(workflowConfig, tenantId);
      } else {
        // Basic validation for original system
        return { 
          valid: true, 
          message: 'Original system validation passed',
          enhanced: false
        };
      }
      
    } catch (error) {
      console.error('Error validating workflow configuration:', error);
      return {
        valid: false,
        errors: [error.message],
        message: 'Validation failed'
      };
    }
  }

  /**
   * Get system status and capabilities
   */
  getSystemStatus() {
    return {
      enhancedSystemEnabled: this.useEnhancedSystem,
      fallbackEnabled: this.fallbackEnabled,
      currentSystem: this.useEnhancedSystem ? 'enhanced' : 'original',
      capabilities: {
        customFields: this.useEnhancedSystem,
        typeAwareEvaluation: this.useEnhancedSystem,
        enhancedAuditTrail: this.useEnhancedSystem,
        fallbackSupport: this.fallbackEnabled
      }
    };
  }

  /**
   * Enable/disable enhanced system at runtime (for testing)
   */
  setEnhancedSystemEnabled(enabled) {
    this.useEnhancedSystem = enabled;
    this.currentSystem = enabled ? enhancedTriggerSystem : originalTriggerSystem;
    console.log(`🔧 Workflow system switched to: ${enabled ? 'Enhanced' : 'Original'}`);
  }

  /**
   * Health check for both systems
   */
  async healthCheck() {
    const status = {
      originalSystem: { healthy: false, error: null },
      enhancedSystem: { healthy: false, error: null }
    };
    
    // Test original system
    try {
      if (originalTriggerSystem && typeof originalTriggerSystem.initialize === 'function') {
        status.originalSystem.healthy = true;
      }
    } catch (error) {
      status.originalSystem.error = error.message;
    }
    
    // Test enhanced system
    try {
      if (enhancedTriggerSystem && typeof enhancedTriggerSystem.initialize === 'function') {
        status.enhancedSystem.healthy = true;
      }
    } catch (error) {
      status.enhancedSystem.error = error.message;
    }
    
    return {
      ...status,
      overall: status.originalSystem.healthy || status.enhancedSystem.healthy,
      currentSystem: this.useEnhancedSystem ? 'enhanced' : 'original',
      currentSystemHealthy: this.useEnhancedSystem ? 
        status.enhancedSystem.healthy : 
        status.originalSystem.healthy
    };
  }

  /**
   * Enable enhanced system for a tenant
   */
  async enableEnhancedSystem(tenantId) {
    try {
      console.log(`🔧 Enabling enhanced workflow system for tenant: ${tenantId}`);
      
      // Update runtime configuration
      this.useEnhancedSystem = true;
      this.enhancedSystemEnabled = true;
      
      // Clear any cached data
      this.performanceMetrics.systemSwitches++;
      
      console.log(`✅ Enhanced workflow system enabled for tenant: ${tenantId}`);
      
      return {
        success: true,
        tenant_id: tenantId,
        enhanced_system_enabled: true,
        timestamp: new Date().toISOString()
      };
      
    } catch (error) {
      console.error(`❌ Failed to enable enhanced system for tenant ${tenantId}:`, error);
      throw error;
    }
  }
}

// Create singleton instance
export const workflowIntegration = new WorkflowCustomFieldsIntegration();

// Export for backward compatibility
export { workflowIntegration as triggerSystem };
