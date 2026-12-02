/**
 * Enhanced Condition Engine for Custom Fields Workflow System
 * Provides comprehensive support for evaluating workflow conditions with custom fields
 * Enterprise-grade with full backward compatibility
 */

const { Pool } = require('pg');

class EnhancedConditionEngine {
  constructor(dbPool) {
    this.dbPool = dbPool;
    this.supportedFieldTypes = {
      'text': ['equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with', 'is_empty', 'is_not_empty'],
      'number': ['equals', 'not_equals', 'greater_than', 'less_than', 'greater_than_or_equal', 'less_than_or_equal', 'between', 'is_empty', 'is_not_empty'],
      'select': ['equals', 'not_equals', 'in', 'not_in', 'is_empty', 'is_not_empty'],
      'checkbox': ['is_true', 'is_false', 'is_empty', 'is_not_empty'],
      'date': ['equals', 'not_equals', 'before', 'after', 'between', 'is_today', 'is_this_week', 'is_this_month', 'is_empty', 'is_not_empty'],
      'multi_select': ['contains', 'not_contains', 'contains_any', 'contains_all', 'is_empty', 'is_not_empty'],
      'email': ['equals', 'not_equals', 'contains', 'not_contains', 'is_valid_email', 'is_empty', 'is_not_empty'],
      'url': ['equals', 'not_equals', 'contains', 'not_contains', 'is_valid_url', 'is_empty', 'is_not_empty']
    };
    
    this.standardFields = {
      'title': 'text',
      'description': 'text', 
      'status': 'select',
      'priority': 'select',
      'assignee_id': 'select',
      'reporter_id': 'select',
      'created_at': 'date',
      'updated_at': 'date',
      'due_date': 'date'
    };
  }

  /**
   * Main evaluation function for workflow conditions
   * Supports both standard and custom field conditions
   */
  async evaluateConditions(ticketId, conditions, tenantId) {
    try {
      if (!conditions || conditions.length === 0) {
        return true; // No conditions means always true
      }

      // Load ticket data with custom fields
      const ticketData = await this.loadTicketData(ticketId, tenantId);
      
      // Load custom fields configuration for this tenant
      const customFields = await this.loadCustomFieldsConfig(tenantId);
      
      // Create field type mapping
      const fieldTypeMap = this.createFieldTypeMap(customFields);
      
      // Evaluate each condition
      const results = await Promise.all(
        conditions.map(condition => this.evaluateSingleCondition(condition, ticketData, fieldTypeMap, tenantId))
      );
      
      // Apply logical operators (AND/OR) - default is AND
      const operator = conditions.length > 1 ? (conditions[0].logical_operator || 'AND') : 'AND';
      
      if (operator === 'OR') {
        return results.some(result => result === true);
      } else {
        return results.every(result => result === true);
      }
      
    } catch (error) {
      console.error('Enhanced Condition Engine Error:', error);
      throw new Error(`Condition evaluation failed: ${error.message}`);
    }
  }

  /**
   * Evaluate a single condition (standard or custom field)
   */
  async evaluateSingleCondition(condition, ticketData, fieldTypeMap, tenantId) {
    try {
      const { field, operator, value, condition_type = 'standard' } = condition;
      
      if (condition_type === 'custom_field') {
        return await this.evaluateCustomFieldCondition(condition, ticketData, fieldTypeMap, tenantId);
      } else {
        return await this.evaluateStandardFieldCondition(condition, ticketData);
      }
      
    } catch (error) {
      console.error(`Error evaluating condition for field ${condition.field}:`, error);
      return false; // Fail-safe: if condition can't be evaluated, return false
    }
  }

  /**
   * Evaluate standard field conditions (existing logic)
   */
  async evaluateStandardFieldCondition(condition, ticketData) {
    const { field, operator, value } = condition;
    const fieldValue = ticketData[field];
    const fieldType = this.standardFields[field] || 'text';
    
    return this.evaluateFieldCondition(fieldValue, operator, value, fieldType);
  }

  /**
   * Evaluate custom field conditions with type-aware logic
   */
  async evaluateCustomFieldCondition(condition, ticketData, fieldTypeMap, tenantId) {
    const { field, operator, value } = condition;
    
    // Get custom field value from JSONB column
    const customFieldValue = this.extractCustomFieldValue(ticketData.custom_fields, field);
    
    // Get field type from configuration
    const fieldType = fieldTypeMap[field];
    
    if (!fieldType) {
      console.warn(`Custom field type not found for field: ${field}`);
      return false;
    }
    
    // Validate operator is supported for this field type
    if (!this.isOperatorSupportedForType(operator, fieldType)) {
      console.warn(`Operator ${operator} not supported for field type ${fieldType}`);
      return false;
    }
    
    return this.evaluateFieldCondition(customFieldValue, operator, value, fieldType);
  }

  /**
   * Core field condition evaluation logic
   */
  evaluateFieldCondition(fieldValue, operator, expectedValue, fieldType) {
    // Handle null/undefined values
    if (fieldValue === null || fieldValue === undefined) {
      return this.handleEmptyValue(operator);
    }

    // Type-specific evaluation
    switch (fieldType) {
      case 'text':
      case 'email':
      case 'url':
        return this.evaluateTextCondition(fieldValue, operator, expectedValue);
        
      case 'number':
        return this.evaluateNumberCondition(fieldValue, operator, expectedValue);
        
      case 'select':
        return this.evaluateSelectCondition(fieldValue, operator, expectedValue);
        
      case 'checkbox':
        return this.evaluateCheckboxCondition(fieldValue, operator, expectedValue);
        
      case 'date':
        return this.evaluateDateCondition(fieldValue, operator, expectedValue);
        
      case 'multi_select':
        return this.evaluateMultiSelectCondition(fieldValue, operator, expectedValue);
        
      default:
        console.warn(`Unknown field type: ${fieldType}`);
        return false;
    }
  }

  /**
   * Text field condition evaluation
   */
  evaluateTextCondition(fieldValue, operator, expectedValue) {
    const fieldStr = String(fieldValue).toLowerCase();
    const expectedStr = String(expectedValue).toLowerCase();
    
    switch (operator) {
      case 'equals':
        return fieldStr === expectedStr;
      case 'not_equals':
        return fieldStr !== expectedStr;
      case 'contains':
        return fieldStr.includes(expectedStr);
      case 'not_contains':
        return !fieldStr.includes(expectedStr);
      case 'starts_with':
        return fieldStr.startsWith(expectedStr);
      case 'ends_with':
        return fieldStr.endsWith(expectedStr);
      case 'is_empty':
        return !fieldValue || fieldValue.trim() === '';
      case 'is_not_empty':
        return fieldValue && fieldValue.trim() !== '';
      case 'is_valid_email':
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fieldValue);
      case 'is_valid_url':
        try {
          new URL(fieldValue);
          return true;
        } catch {
          return false;
        }
      default:
        return false;
    }
  }

  /**
   * Number field condition evaluation
   */
  evaluateNumberCondition(fieldValue, operator, expectedValue) {
    const numValue = parseFloat(fieldValue);
    const expectedNum = parseFloat(expectedValue);
    
    if (isNaN(numValue) || isNaN(expectedNum)) {
      return this.handleEmptyValue(operator);
    }
    
    switch (operator) {
      case 'equals':
        return numValue === expectedNum;
      case 'not_equals':
        return numValue !== expectedNum;
      case 'greater_than':
        return numValue > expectedNum;
      case 'less_than':
        return numValue < expectedNum;
      case 'greater_than_or_equal':
        return numValue >= expectedNum;
      case 'less_than_or_equal':
        return numValue <= expectedNum;
      case 'between':
        if (Array.isArray(expectedValue) && expectedValue.length === 2) {
          const [min, max] = expectedValue.map(v => parseFloat(v));
          return numValue >= min && numValue <= max;
        }
        return false;
      case 'is_empty':
        return fieldValue === null || fieldValue === undefined || fieldValue === '';
      case 'is_not_empty':
        return fieldValue !== null && fieldValue !== undefined && fieldValue !== '';
      default:
        return false;
    }
  }

  /**
   * Select field condition evaluation
   */
  evaluateSelectCondition(fieldValue, operator, expectedValue) {
    switch (operator) {
      case 'equals':
        return fieldValue === expectedValue;
      case 'not_equals':
        return fieldValue !== expectedValue;
      case 'in':
        return Array.isArray(expectedValue) && expectedValue.includes(fieldValue);
      case 'not_in':
        return Array.isArray(expectedValue) && !expectedValue.includes(fieldValue);
      case 'is_empty':
        return !fieldValue;
      case 'is_not_empty':
        return !!fieldValue;
      default:
        return false;
    }
  }

  /**
   * Checkbox field condition evaluation
   */
  evaluateCheckboxCondition(fieldValue, operator, expectedValue) {
    const boolValue = Boolean(fieldValue);
    
    switch (operator) {
      case 'is_true':
        return boolValue === true;
      case 'is_false':
        return boolValue === false;
      case 'equals':
        return boolValue === Boolean(expectedValue);
      case 'not_equals':
        return boolValue !== Boolean(expectedValue);
      case 'is_empty':
        return fieldValue === null || fieldValue === undefined;
      case 'is_not_empty':
        return fieldValue !== null && fieldValue !== undefined;
      default:
        return false;
    }
  }

  /**
   * Date field condition evaluation
   */
  evaluateDateCondition(fieldValue, operator, expectedValue) {
    const fieldDate = new Date(fieldValue);
    const expectedDate = new Date(expectedValue);
    
    if (isNaN(fieldDate.getTime())) {
      return this.handleEmptyValue(operator);
    }
    
    switch (operator) {
      case 'equals':
        return fieldDate.toDateString() === expectedDate.toDateString();
      case 'not_equals':
        return fieldDate.toDateString() !== expectedDate.toDateString();
      case 'before':
        return fieldDate < expectedDate;
      case 'after':
        return fieldDate > expectedDate;
      case 'between':
        if (Array.isArray(expectedValue) && expectedValue.length === 2) {
          const [startDate, endDate] = expectedValue.map(d => new Date(d));
          return fieldDate >= startDate && fieldDate <= endDate;
        }
        return false;
      case 'is_today':
        const today = new Date();
        return fieldDate.toDateString() === today.toDateString();
      case 'is_this_week':
        const startOfWeek = new Date();
        startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(endOfWeek.getDate() + 6);
        return fieldDate >= startOfWeek && fieldDate <= endOfWeek;
      case 'is_this_month':
        const today2 = new Date();
        return fieldDate.getMonth() === today2.getMonth() && 
               fieldDate.getFullYear() === today2.getFullYear();
      case 'is_empty':
        return !fieldValue;
      case 'is_not_empty':
        return !!fieldValue;
      default:
        return false;
    }
  }

  /**
   * Multi-select field condition evaluation
   */
  evaluateMultiSelectCondition(fieldValue, operator, expectedValue) {
    const fieldArray = Array.isArray(fieldValue) ? fieldValue : [];
    const expectedArray = Array.isArray(expectedValue) ? expectedValue : [expectedValue];
    
    switch (operator) {
      case 'contains':
        return expectedArray.every(val => fieldArray.includes(val));
      case 'not_contains':
        return !expectedArray.some(val => fieldArray.includes(val));
      case 'contains_any':
        return expectedArray.some(val => fieldArray.includes(val));
      case 'contains_all':
        return expectedArray.every(val => fieldArray.includes(val));
      case 'is_empty':
        return fieldArray.length === 0;
      case 'is_not_empty':
        return fieldArray.length > 0;
      default:
        return false;
    }
  }

  /**
   * Handle empty value scenarios
   */
  handleEmptyValue(operator) {
    switch (operator) {
      case 'is_empty':
        return true;
      case 'is_not_empty':
        return false;
      default:
        return false;
    }
  }

  /**
   * Extract custom field value from JSONB data
   */
  extractCustomFieldValue(customFields, fieldName) {
    if (!customFields || typeof customFields !== 'object') {
      return null;
    }
    
    return customFields[fieldName] || null;
  }

  /**
   * Load ticket data including custom fields
   */
  async loadTicketData(ticketId, tenantId) {
    const query = `
      SELECT 
        t.*,
        t.custom_fields as custom_fields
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
   * Load custom fields configuration for tenant
   */
  async loadCustomFieldsConfig(tenantId) {
    const query = `
      SELECT field_name, field_type, field_config
      FROM custom_fields
      WHERE tenant_id = $1 AND workflow_enabled = true
      ORDER BY field_name
    `;
    
    const result = await this.dbPool.query(query, [tenantId]);
    return result.rows;
  }

  /**
   * Create field type mapping for fast lookup
   */
  createFieldTypeMap(customFields) {
    const typeMap = { ...this.standardFields };
    
    customFields.forEach(field => {
      typeMap[field.field_name] = field.field_type;
    });
    
    return typeMap;
  }

  /**
   * Check if operator is supported for field type
   */
  isOperatorSupportedForType(operator, fieldType) {
    const supportedOperators = this.supportedFieldTypes[fieldType];
    return supportedOperators && supportedOperators.includes(operator);
  }

  /**
   * Get supported operators for a field type
   */
  getSupportedOperators(fieldType) {
    return this.supportedFieldTypes[fieldType] || [];
  }

  /**
   * Validate condition configuration
   */
  validateCondition(condition) {
    const { field, operator, value, condition_type = 'standard' } = condition;
    
    if (!field || !operator) {
      return { valid: false, error: 'Field and operator are required' };
    }
    
    // For custom fields, we'll need to check type at runtime
    if (condition_type === 'standard') {
      const fieldType = this.standardFields[field];
      if (!fieldType) {
        return { valid: false, error: `Unknown standard field: ${field}` };
      }
      
      if (!this.isOperatorSupportedForType(operator, fieldType)) {
        return { valid: false, error: `Operator ${operator} not supported for field type ${fieldType}` };
      }
    }
    
    return { valid: true };
  }

  /**
   * Get field type for a given field (standard or custom)
   */
  async getFieldType(fieldName, tenantId) {
    // Check if it's a standard field first
    if (this.standardFields[fieldName]) {
      return this.standardFields[fieldName];
    }
    
    // Check custom fields
    const query = `
      SELECT field_type 
      FROM custom_fields 
      WHERE field_name = $1 AND tenant_id = $2
    `;
    
    const result = await this.dbPool.query(query, [fieldName, tenantId]);
    
    if (result.rows.length > 0) {
      return result.rows[0].field_type;
    }
    
    return null;
  }

  /**
   * Log condition evaluation for analytics
   */
  async logConditionEvaluation(ticketId, workflowId, conditionsEvaluated, customFieldsUsed, executionTime, tenantId) {
    try {
      const query = `
        INSERT INTO workflow_execution_analytics (
          tenant_id, workflow_id, ticket_id, custom_fields_used,
          execution_time_ms, success, conditions_evaluated, custom_conditions_count
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `;
      
      const customConditionsCount = customFieldsUsed.length;
      
      await this.dbPool.query(query, [
        tenantId,
        workflowId,
        ticketId,
        JSON.stringify(customFieldsUsed),
        executionTime,
        true,
        conditionsEvaluated,
        customConditionsCount
      ]);
      
    } catch (error) {
      console.error('Error logging condition evaluation:', error);
      // Don't throw here - analytics failures shouldn't break workflow execution
    }
  }
}

module.exports = EnhancedConditionEngine;
