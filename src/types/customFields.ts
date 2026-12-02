
export interface CustomField {
  id: string;
  name: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'radio' | 'date' | 'datetime' | 'checkbox' | 'multiselect' | 'email' | 'url';
  description?: string;
  required: boolean;
  options?: string[];
  defaultValue?: string;
  placeholder?: string;
  helpText?: string;
  tenant_id?: string;
  category: string; // '' = every ticket category
  created_at?: string;
  updated_at?: string;
  // Data source integration fields
  dataSourceId?: string;
  dataSourceType?: 'api' | 'database' | 'none';
  dynamicOptions?: boolean;
}

export interface CustomFieldValue {
  fieldId: string;
  value: any;
}

export interface TicketWithCustomFields {
  ticketId: string;
  customFieldValues: CustomFieldValue[];
}

// This interface represents the raw data from Supabase
export interface SupabaseCustomField {
  id: string;
  name: string;
  type: string;
  description: string | null;
  required: boolean;
  options: string[] | null;
  default_value: string | null;
  tenant_id: string;
  category: string; // Add category field
  created_at: string;
  updated_at: string;
  // Data source integration fields
  data_source_id: string | null;
  data_source_type: string | null;
  dynamic_options: boolean | null;
}
