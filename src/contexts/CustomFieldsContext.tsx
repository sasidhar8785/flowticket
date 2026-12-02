import React, { createContext, useContext, useState, useEffect } from 'react';
import { CustomField, CustomFieldValue, TicketWithCustomFields } from '@/types/customFields';
import { toast } from '@/hooks/use-toast';
import { customFieldsService } from '@/services/CustomFieldsService';
import { useAuth } from '@/contexts/AuthContext';

interface CustomFieldsContextType {
  customFields: CustomField[];
  ticketCustomFields: TicketWithCustomFields[];
  loading: boolean;
  addCustomField: (field: Omit<CustomField, 'id'>) => Promise<void>;
  updateCustomField: (field: CustomField) => Promise<void>;
  deleteCustomField: (id: string) => Promise<void>;
  fetchCustomFields: () => Promise<void>;
  fetchCustomFieldsFromApi: (url: string) => Promise<void>;
  fetchOptionsFromApi: (url: string, headers?: Record<string, string>, pathToOptions?: string) => Promise<string[]>;
  setFieldValue: (ticketId: string, fieldId: string, value: any) => void;
  getFieldValues: (ticketId: string) => CustomFieldValue[];
  getFieldsByCategory: (category: string) => CustomField[];
}

const CustomFieldsContext = createContext<CustomFieldsContextType | undefined>(undefined);

export const useCustomFields = () => {
  const context = useContext(CustomFieldsContext);
  if (!context) {
    throw new Error('useCustomFields must be used within a CustomFieldsProvider');
  }
  return context;
};

export const CustomFieldsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Safely get auth context, handle case where it's not available
  let tenantId = null;
  
  try {
    const authContext = useAuth();
    tenantId = authContext.tenantId;
  } catch {
    // Rendered outside an AuthProvider: no tenant
  }
  
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [ticketCustomFields, setTicketCustomFields] = useState<TicketWithCustomFields[]>([]);
  const [loading, setLoading] = useState(false);

  // Fetch custom fields from microservices
  const fetchCustomFields = async () => {
    if (!tenantId) {
      return;
    }
    
    setLoading(true);
    try {
      const fields = await customFieldsService.getAllCustomFields({ includeInactive: true });
      
      
      // Convert to our CustomField type
      const convertedFields: CustomField[] = fields.map((field: any) => ({
        id: field.id,
        name: field.name,
        type: (field.field_type === 'boolean' ? 'checkbox' : field.field_type) as CustomField['type'],
        description: field.description || undefined,
        required: field.is_required || field.required || false,
        options: Array.isArray(field.options) && field.options.length > 0 ? field.options : undefined,
        defaultValue: field.default_value != null ? String(field.default_value) : undefined,
        tenant_id: tenantId,
        category: field.category || '',
        dataSourceId: field.data_source_id || undefined,
        created_at: field.created_at,
        updated_at: field.updated_at
      }));
      
      setCustomFields(convertedFields);
    } catch (error) {
      console.error('Error fetching custom fields:', error);
      toast({
        title: "Failed to load custom fields",
        description: "Could not load custom fields. Please try again.",
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  // Load custom fields when tenant changes
  useEffect(() => {
    // Check if we're in the middle of tenant switching - if so, delay the fetch
    if ((window as any).isTenantSwitching) {
      setTimeout(() => {
        if (tenantId) {
          fetchCustomFields();
        }
      }, 2500);
      return;
    }
    
    if (tenantId) {
      fetchCustomFields();
    } else {
      setCustomFields([]);
    }
  }, [tenantId]);

  const addCustomField = async (field: Omit<CustomField, 'id'>) => {
    if (!tenantId) {
      console.error('No tenant ID found when trying to add custom field');
      toast({
        title: "Error",
        description: "No tenant ID found. Please log in again.",
        variant: "destructive"
      });
      return;
    }


    // Validate required fields
    if (!field.name?.trim()) {
      toast({
        title: "Validation Error",
        description: "Field name is required",
        variant: "destructive"
      });
      return;
    }

    if ((field.type === 'select' || field.type === 'multiselect') && (!field.options || field.options.length === 0)) {
      toast({
        title: "Validation Error",
        description: "Dropdown fields need at least one option",
        variant: "destructive"
      });
      return;
    }

    try {
      const insertData = {
        name: field.name.trim(),
        field_key: field.name.toLowerCase().replace(/\s+/g, '_'),
        field_type: field.type,
        entity_type: 'ticket' as const,
        options: field.options || null,
        required: field.required || false,
        category: field.category?.trim() || null,
        description: field.description?.trim() || null,
        default_value: field.defaultValue ?? null,
        data_source_id: field.dataSourceId || null
      };


      await customFieldsService.createCustomField(insertData);
      
      
      // Refresh the fields list
      await fetchCustomFields();
      
      toast({
        title: "Custom field added",
        description: `${field.name} has been added to your custom fields.`
      });
    } catch (error: any) {
      console.error('Error adding custom field:', error);
      toast({
        title: "Error",
        description: `Failed to add custom field: ${error.message || 'Unknown error'}`,
        variant: "destructive"
      });
    }
  };

  const updateCustomField = async (updatedField: CustomField) => {
    if (!tenantId) {
      toast({
        title: "Error",
        description: "No tenant ID found. Please log in again.",
        variant: "destructive"
      });
      return;
    }

    try {
      const updateData = {
        name: updatedField.name,
        field_type: updatedField.type,
        options: updatedField.options || null,
        required: updatedField.required,
        category: updatedField.category?.trim() || null,
        description: updatedField.description?.trim() || null,
        data_source_id: updatedField.dataSourceId || null
      };

      await customFieldsService.updateCustomField(updatedField.id!, updateData);
      
      // Refresh the fields list
      await fetchCustomFields();
      
      toast({
        title: "Custom field updated",
        description: `${updatedField.name} has been updated.`
      });
    } catch (error: any) {
      console.error('Error updating custom field:', error);
      toast({
        title: "Error",
        description: `Failed to update custom field: ${error.message || 'Unknown error'}`,
        variant: "destructive"
      });
    }
  };

  const deleteCustomField = async (id: string) => {
    if (!tenantId) {
      toast({
        title: "Error",
        description: "No tenant ID found. Please log in again.",
        variant: "destructive"
      });
      return;
    }

    try {
      await customFieldsService.deleteCustomField(id);
      
      // Refresh the fields list
      await fetchCustomFields();
      
      toast({
        title: "Custom field deleted",
        description: "The custom field has been deleted."
      });
    } catch (error: any) {
      console.error('Error deleting custom field:', error);
      toast({
        title: "Error",
        description: `Failed to delete custom field: ${error.message || 'Unknown error'}`,
        variant: "destructive"
      });
    }
  };

  const getFieldsByCategory = (category: string): CustomField[] => {
    return customFields.filter(field => !field.category || field.category.toLowerCase() === category.toLowerCase());
  };

  const fetchCustomFieldsFromApi = async (url: string) => {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch custom fields: ${response.statusText}`);
      }
      
      const data = await response.json();
      
      if (!Array.isArray(data)) {
        throw new Error('Invalid data format: expected an array');
      }
      
      // Process and save each field
      if (tenantId) {
        const processedFields = data.map((item) => ({
          name: item.name || 'Unnamed Field',
          field_key: item.field_key || item.name?.toLowerCase().replace(/\s+/g, '_') || 'unnamed_field',
          field_type: item.type || 'text',
          entity_type: 'ticket' as const,
          is_required: Boolean(item.required),
          options: Array.isArray(item.options) ? item.options : [],
          display_order: item.display_order || 0,
          validation_rules: item.validation_rules || {}
        }));

        // Process fields one by one using the service
        for (const field of processedFields) {
          await customFieldsService.createCustomField(field);
        }
        
        // Refresh the field list
        await fetchCustomFields();
        
        toast({
          title: "Custom fields imported",
          description: `${processedFields.length} custom fields have been imported.`
        });
      }
    } catch (error) {
      console.error('Error importing custom fields:', error);
      toast({
        title: "Import Failed",
        description: error instanceof Error ? error.message : "Failed to import custom fields",
        variant: "destructive"
      });
      throw error;
    }
  };

  const fetchOptionsFromApi = async (url: string, headers: Record<string, string> = {}, pathToOptions: string = ''): Promise<string[]> => {
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...headers
        }
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch options: ${response.statusText}`);
      }
      
      const data = await response.json();
      
      let options: any[] = data;
      
      if (pathToOptions) {
        const paths = pathToOptions.split('.');
        let current = data;
        
        for (const path of paths) {
          if (current && typeof current === 'object' && path in current) {
            current = current[path];
          } else {
            throw new Error(`Path "${pathToOptions}" not found in response`);
          }
        }
        
        options = current;
      }
      
      if (!Array.isArray(options)) {
        throw new Error('Options must be an array');
      }
      
      const stringOptions: string[] = options.map(option => {
        if (typeof option === 'string') {
          return option;
        } else if (typeof option === 'object' && option !== null) {
          for (const field of ['name', 'label', 'value', 'title', 'text', 'display']) {
            if (option[field] && typeof option[field] === 'string') {
              return option[field];
            }
          }
          return JSON.stringify(option);
        } else {
          return String(option);
        }
      });
      
      return stringOptions;
    } catch (error) {
      console.error('Error fetching options:', error);
      throw error;
    }
  };

  const setFieldValue = (ticketId: string, fieldId: string, value: any) => {
    const ticketIndex = ticketCustomFields.findIndex(t => t.ticketId === ticketId);
    
    if (ticketIndex >= 0) {
      const ticket = ticketCustomFields[ticketIndex];
      const fieldIndex = ticket.customFieldValues.findIndex(f => f.fieldId === fieldId);
      
      const updatedValues = [...ticket.customFieldValues];
      
      if (fieldIndex >= 0) {
        updatedValues[fieldIndex] = { fieldId, value };
      } else {
        updatedValues.push({ fieldId, value });
      }
      
      const updatedTickets = [...ticketCustomFields];
      updatedTickets[ticketIndex] = {
        ...ticket,
        customFieldValues: updatedValues
      };
      
      setTicketCustomFields(updatedTickets);
    } else {
      const newTicket: TicketWithCustomFields = {
        ticketId,
        customFieldValues: [{ fieldId, value }]
      };
      
      setTicketCustomFields([...ticketCustomFields, newTicket]);
    }
  };

  const getFieldValues = (ticketId: string): CustomFieldValue[] => {
    const ticket = ticketCustomFields.find(t => t.ticketId === ticketId);
    return ticket ? ticket.customFieldValues : [];
  };

  return (
    <CustomFieldsContext.Provider
      value={{
        customFields,
        ticketCustomFields,
        loading,
        addCustomField,
        updateCustomField,
        deleteCustomField,
        fetchCustomFields,
        fetchCustomFieldsFromApi,
        fetchOptionsFromApi,
        setFieldValue,
        getFieldValues,
        getFieldsByCategory
      }}
    >
      {children}
    </CustomFieldsContext.Provider>
  );
};
