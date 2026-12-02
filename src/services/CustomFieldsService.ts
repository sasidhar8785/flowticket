import apiClient from '@/lib/api-client';
import { toTicketField, validateTicketFieldValue, formatTicketFieldValue, type TicketField, type FieldValueDisplay } from '@/lib/customFieldValues';

/**
 * A custom field as ticket forms use it (see src/lib/customFieldValues.ts). `field_type` is one of text, textarea, number,
 * select, multiselect, boolean, date, datetime, email, url.
 */
export type CustomField = TicketField & { field_key?: string; tenant_id?: string; created_at?: string; updated_at?: string };

/** The server refused custom field values; `fieldErrors` maps field id to a message. */
export class CustomFieldsError extends Error {
  fieldErrors: Record<string, string>;
  constructor(message: string, fieldErrors: Record<string, string> = {}) {
    super(message);
    this.name = 'CustomFieldsError';
    this.fieldErrors = fieldErrors;
  }
}

/** Throws a readable error for a failed response (CustomFieldsError when the body names the fields at fault). */
async function throwForResponse(response: Response, fallback: string): Promise<never> {
  let body: any = null;
  try {
    body = await response.json();
  } catch {
    // not JSON
  }
  const message = typeof body?.error === 'string' ? body.error : typeof body?.message === 'string' ? body.message : `${fallback} (error ${response.status})`;
  if (body?.errors && typeof body.errors === 'object' && !Array.isArray(body.errors)) throw new CustomFieldsError(message, body.errors);
  throw new Error(message);
}

export interface CustomFieldValue {
  fieldId: string;
  value: any;
}

export interface TicketCustomFieldValues {
  ticketId: string;
  customFieldValues: Record<string, any>;
}

class CustomFieldsService {
  /**
   * Authenticated request through the shared API client (base URL, auth + tenant headers and
   * token refresh on 401 live in src/lib/api-client.ts).
   */
  private async makeAuthenticatedRequest(url: string, options: RequestInit = {}) {
    return apiClient.fetchRaw(url, options);
  }

  /**
   * Get all custom fields for the tenant
   */
  async getAllCustomFields(options: { includeInactive?: boolean } = {}): Promise<CustomField[]> {
    try {
      const response = await this.makeAuthenticatedRequest(`/api/custom-fields/definitions${options.includeInactive ? '?includeInactive=true' : ''}`);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      if (data.success) {
        return this.transformCustomFields(data.data || []);
      }
      
      throw new Error('Failed to fetch custom fields');
    } catch (error) {
      console.error('Error fetching all custom fields:', error);
      throw error;
    }
  }

  /**
   * Get custom fields for a specific category
   */
  async getCustomFieldsByCategory(category: string): Promise<CustomField[]> {
    try {
      const response = await this.makeAuthenticatedRequest(
        `/api/custom-fields/definitions?category=${encodeURIComponent(category)}`
      );

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      if (data.success) {
        return this.transformCustomFields(data.data || []);
      }
      
      throw new Error('Failed to fetch custom fields');
    } catch (error) {
      console.error('Error fetching custom fields by category:', error);
      throw error;
    }
  }

  /**
   * Get all available categories for the current tenant
   */
  async getTenantCategories(): Promise<string[]> {
    try {
      // First try the dedicated categories endpoint
      const response = await this.makeAuthenticatedRequest(`/api/tenants/categories`);

      if (response.ok) {
        const data = await response.json();
        if (data.success) {
          return data.data || [];
        }
      }
      
      // Fallback: Extract categories from custom fields data
      const fieldsResponse = await this.makeAuthenticatedRequest(`/api/custom-fields/definitions`);
      
      if (!fieldsResponse.ok) {
        throw new Error(`HTTP error! status: ${fieldsResponse.status}`);
      }

      const fieldsData = await fieldsResponse.json();
      if (fieldsData.success) {
        const categories = new Set<string>();
        fieldsData.data.forEach((field: any) => {
          if (field.category && field.category.trim()) {
            categories.add(field.category);
          }
        });
        
        // Return sorted categories; a tenant that has not configured any yet gets the starter set
        const categoryList = Array.from(categories).sort();
        return categoryList.length > 0 ? categoryList : ['Technical', 'General', 'Billing', 'Feature Request'];
      }
      
      throw new Error('Failed to fetch tenant categories');
    } catch (error) {
      console.error('Error fetching tenant categories:', error);
      throw error;
    }
  }

  /**
   * Save custom field values of a ticket. `fieldValues` maps field id to the API value (see toApiValue); null clears the
   * value, fields that are not listed keep theirs. Throws CustomFieldsError when the server rejects a value.
   */
  async saveCustomFieldValues(ticketId: string, fieldValues: Record<string, any>): Promise<void> {
    const fieldValuesArray = Object.entries(fieldValues).map(([fieldId, value]) => ({ fieldId, value }));
    const response = await this.makeAuthenticatedRequest(`/api/tickets/${encodeURIComponent(ticketId)}/custom-fields`, {
      method: 'POST',
      body: JSON.stringify({ fieldValues: fieldValuesArray })
    });
    if (!response.ok) await throwForResponse(response, 'The custom field values could not be saved');
  }

  /**
   * Get custom field values for a specific ticket
   */
  async getCustomFieldValues(ticketId: string): Promise<Record<string, any>> {
    return (await this.getCustomFieldValueDetails(ticketId)).values;
  }

  /**
   * The values of a ticket (field id -> value) together with how to show them (field id -> label, values that left the list):
   * dropdowns fed by a data source store a value and show a label.
   */
  async getCustomFieldValueDetails(ticketId: string): Promise<{ values: Record<string, any>; display: Record<string, FieldValueDisplay> }> {
    try {
      const response = await this.makeAuthenticatedRequest(`/api/tickets/${ticketId}/custom-fields`);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const result = await response.json();
      const rows = result.data || result;
      const values: Record<string, any> = {};
      const display: Record<string, FieldValueDisplay> = {};

      if (Array.isArray(rows)) {
        rows.forEach((row: any) => {
          values[row.field_id] = row.value;
          if (row.value_label !== undefined) {
            display[row.field_id] = { label: row.value_label, missing: Array.isArray(row.missing_values) ? row.missing_values : [], listKnown: row.list_known !== false };
          }
        });
      }

      return { values, display };
    } catch (error) {
      console.error('Error getting custom field values:', error);
      throw error;
    }
  }

  /**
   * Create a ticket with its custom field values in ONE request: the server checks the values first, so a bad value never
   * leaves a half-made ticket behind. `customFields` maps field id to the API value (null/empty values are left out).
   */
  async createTicketWithCustomFields(ticketData: any, customFields: Record<string, any>): Promise<any> {
    const values = Object.fromEntries(Object.entries(customFields).filter(([, v]) => v !== null && v !== undefined && v !== ''));
    const response = await this.makeAuthenticatedRequest(`/api/tickets`, {
      method: 'POST',
      body: JSON.stringify(Object.keys(values).length > 0 ? { ...ticketData, custom_fields: values } : ticketData)
    });
    if (!response.ok) await throwForResponse(response, 'The ticket could not be created');
    const result = await response.json();
    if (!result.success) throw new Error(result.error || 'The ticket could not be created');
    return result.data;
  }

  /**
   * Transform backend custom field format to frontend format
   */
  private transformCustomFields(backendFields: any[]): CustomField[] {
    return backendFields.map((field) => ({
      ...toTicketField(field),
      field_key: field.name?.toLowerCase().replace(/\s+/g, '_') || '',
      tenant_id: field.tenant_id || '',
      created_at: field.created_at,
      updated_at: field.updated_at
    }));
  }

  /**
   * Get custom field values for a ticket
   */
  async getTicketCustomFieldValues(ticketId: string): Promise<Record<string, any>> {
    try {
      const response = await apiClient.request(`/api/tickets/${ticketId}/custom-fields`);
      return response || {};
    } catch (error) {
      console.error('Error fetching ticket custom field values:', error);
      throw error;
    }
  }

  /** Whether a value is acceptable for the field (same rules as the server). */
  validateFieldValue(field: CustomField, value: any): boolean {
    return validateTicketFieldValue(field, value) === null;
  }

  /** Plain-language problems with a value (empty when fine). */
  getFieldValidationErrors(field: CustomField, value: any): string[] {
    const message = validateTicketFieldValue(field, value);
    return message ? [message] : [];
  }

  /** Format field value for display */
  formatFieldValue(field: CustomField, value: any): string {
    return formatTicketFieldValue(field, value);
  }

  /**
   * Create a new custom field definition
   */
  async createCustomField(fieldData: Record<string, unknown>): Promise<CustomField> {
    try {
      const response = await this.makeAuthenticatedRequest('/api/custom-fields/definitions', {
        method: 'POST',
        body: JSON.stringify(fieldData),
      });

      if (!response.ok) await throwForResponse(response, 'The custom field could not be created');

      const data = await response.json();
      if (data.success) {
        return this.transformCustomFields([data.data])[0];
      }
      
      throw new Error('Failed to create custom field');
    } catch (error) {
      console.error('Error creating custom field:', error);
      throw error;
    }
  }

  /**
   * Update an existing custom field definition
   */
  async updateCustomField(fieldId: string, fieldData: Record<string, unknown>): Promise<CustomField> {
    try {
      const response = await this.makeAuthenticatedRequest(`/api/custom-fields/definitions/${fieldId}`, {
        method: 'PUT',
        body: JSON.stringify(fieldData),
      });

      if (!response.ok) await throwForResponse(response, 'The custom field could not be saved');

      const data = await response.json();
      if (data.success) {
        return this.transformCustomFields([data.data])[0];
      }
      
      throw new Error('Failed to update custom field');
    } catch (error) {
      console.error('Error updating custom field:', error);
      throw error;
    }
  }

  /**
   * Delete a custom field definition
   */
  async deleteCustomField(fieldId: string): Promise<void> {
    try {
      const response = await this.makeAuthenticatedRequest(`/api/custom-fields/definitions/${fieldId}`, {
        method: 'DELETE',
      });

      if (!response.ok) await throwForResponse(response, 'The custom field could not be deleted');
    } catch (error) {
      console.error('Error deleting custom field:', error);
      throw error;
    }
  }
}

// Export singleton instance
export const customFieldsService = new CustomFieldsService();
export default customFieldsService;
