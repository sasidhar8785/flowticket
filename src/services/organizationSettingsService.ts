import { apiClient } from '@/lib/api-client';
import { getErrorMessage } from '@/lib/form-errors';

/**
 * API calls behind Settings > General, Ticket categories, Email templates, Organization notifications,
 * File storage and System configuration. apiClient unwraps the backend envelope {success, data}.
 */

// ---------------------------------------------------------------------------------------------------------------
// Organization (tenant-service: GET/PUT /tenant, GET/PUT /tenant/categories)
// ---------------------------------------------------------------------------------------------------------------

export interface BusinessDay {
  enabled: boolean;
  start: string; // HH:mm
  end: string; // HH:mm
}
export const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type BusinessHours = Record<Weekday, BusinessDay>;

export interface OrganizationSettingsBag {
  support_email?: string;
  timezone?: string;
  locale?: string;
  business_hours?: Partial<BusinessHours>;
  [key: string]: unknown;
}

export interface Organization {
  id: string;
  name: string;
  domain: string | null;
  logo_url: string | null;
  settings: OrganizationSettingsBag | null;
  updated_at: string;
}

export const organizationApi = {
  get: () => apiClient.request<Organization>('/api/tenants'),
  update: (patch: { name?: string; logo_url?: string | null; settings?: Record<string, unknown> }) =>
    apiClient.request<Organization>('/api/tenants', { method: 'PUT', body: JSON.stringify(patch) }),
  categories: () => apiClient.request<string[]>('/api/tenants/categories'),
  saveCategories: (categories: string[]) =>
    apiClient.request<string[]>('/api/tenants/categories', { method: 'PUT', body: JSON.stringify({ categories }) }),
};

// ---------------------------------------------------------------------------------------------------------------
// Email templates (notification-service: /api/templates)
// ---------------------------------------------------------------------------------------------------------------

export type TemplateChannel = 'email' | 'sms' | 'in_app' | 'webhook';

export interface NotificationTemplate {
  id: string;
  template_name: string;
  template_type: string;
  channel: TemplateChannel | string;
  subject_template: string | null;
  body_template: string;
  html_template: string | null;
  variables: Record<string, unknown> | null;
  is_system_template: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface TemplateTypeInfo {
  type: string;
  name: string;
  description: string;
  variables: Record<string, unknown>;
}

export interface TemplateInput {
  templateName: string;
  templateType: string;
  channel: string;
  subjectTemplate?: string;
  bodyTemplate: string;
  htmlTemplate?: string;
  variables?: Record<string, unknown>;
}

export interface RenderedTemplate {
  subject?: string;
  body: string;
  html?: string;
}

export const templatesApi = {
  list: async (): Promise<NotificationTemplate[]> => {
    const data = await apiClient.request<{ templates: NotificationTemplate[] }>('/api/templates');
    return data?.templates ?? [];
  },
  types: async (): Promise<TemplateTypeInfo[]> => {
    const data = await apiClient.request<{ template_types?: TemplateTypeInfo[] }>('/api/templates/meta/types');
    return data?.template_types ?? [];
  },
  create: (input: TemplateInput) =>
    apiClient.request<NotificationTemplate>('/api/templates', { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, input: Partial<TemplateInput> & { isActive?: boolean }) =>
    apiClient.request<NotificationTemplate>(`/api/templates/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  remove: (id: string) => apiClient.request(`/api/templates/${id}`, { method: 'DELETE' }),
  preview: async (input: { subjectTemplate?: string; bodyTemplate: string; htmlTemplate?: string; testData: unknown }) => {
    const data = await apiClient.request<{ rendered: RenderedTemplate }>('/api/templates/preview', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return data.rendered;
  },
  sendTest: (id: string, input: { testData: unknown; email?: string }) =>
    apiClient.request<{ message?: string }>(`/api/templates/${id}/send-test`, { method: 'POST', body: JSON.stringify(input) }),
};

// ---------------------------------------------------------------------------------------------------------------
// Organization notifications (notification-service: channel status, email checks, ticket event switches)
// ---------------------------------------------------------------------------------------------------------------

export interface ChannelsStatus {
  email: { status: 'configured' | 'not_configured'; provider: string | null; source?: 'tenant' | 'server' | 'none' };
  sms: { status: 'configured' | 'not_configured'; provider: string | null };
  webhook: { status: string; ssrf_protection?: string; signing?: string };
}

export const TICKET_EVENT_KEYS = ['ticket_created', 'ticket_assigned', 'comment_added', 'ticket_status_changed'] as const;
export type TicketEventKey = (typeof TICKET_EVENT_KEYS)[number];
export type EventSwitches = Record<TicketEventKey, { email: boolean; in_app: boolean }>;

export const notificationAdminApi = {
  channels: () => apiClient.request<ChannelsStatus>('/api/notification-channels/status'),
  verifyEmail: () => apiClient.request<{ provider?: string }>('/api/email/verify', { method: 'POST' }),
  sendTestEmail: (email?: string) =>
    apiClient.request<{ message?: string }>('/api/email/test', { method: 'POST', body: JSON.stringify(email ? { email } : {}) }),
  /** Organization-wide switches. A missing key means "no organization restriction" (everything on). */
  eventSwitches: async (): Promise<EventSwitches> => {
    const data = await apiClient.request<{
      settings?: Record<string, Record<string, { value?: { email?: boolean; in_app?: boolean } }>>;
    }>('/api/admin/notifications/settings');
    const stored = data?.settings?.ticket_events ?? {};
    const result = {} as EventSwitches;
    for (const key of TICKET_EVENT_KEYS) {
      const value = stored[`ticket_events.${key}`]?.value;
      result[key] = { email: value?.email !== false, in_app: value?.in_app !== false };
    }
    return result;
  },
  saveEventSwitches: (switches: EventSwitches) =>
    apiClient.request('/api/admin/notifications/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: Object.fromEntries(TICKET_EVENT_KEYS.map((key) => [`ticket_events.${key}`, switches[key]])),
      }),
    }),
};

// ---------------------------------------------------------------------------------------------------------------
// File storage (files-service: GET /config, POST /config, POST /config/test, behind /api/files)
// ---------------------------------------------------------------------------------------------------------------

export interface StorageConfig {
  provider: 'local' | 'aws' | 'azure' | string;
  maxFileSize: number; // bytes
  allowedTypes: string[];
  config: { uploadDir?: string; baseUrl?: string; region?: string; bucket?: string; endpoint?: string | null; containerName?: string };
  initialized?: boolean;
  runtimeConfigEnabled?: boolean;
}

export interface StorageTestResult {
  success: boolean;
  message?: string;
  error?: string;
  provider?: string;
}

export const storageApi = {
  get: () => apiClient.request<StorageConfig>('/api/files/config'),
  test: () => apiClient.request<StorageTestResult>('/api/files/config/test', { method: 'POST', body: JSON.stringify({}) }),
  save: (input: { provider: string; maxFileSize: number; allowedTypes: string[]; config: StorageConfig['config'] }) =>
    apiClient.request('/api/files/config', { method: 'POST', body: JSON.stringify(input) }),
};

// ---------------------------------------------------------------------------------------------------------------
// System configuration (configuration-service: /api/configurations)
// ---------------------------------------------------------------------------------------------------------------

export interface ConfigurationValue {
  value: unknown;
  source: string; // 'default' | 'tenant' | 'category' | 'global' ...
}

export const configurationApi = {
  get: (configType: string, configKey: string) =>
    apiClient.request<ConfigurationValue>(`/api/configurations/${configType}/${configKey}`),
  reset: (configType: string, configKey: string) =>
    apiClient.request(`/api/configurations/tenant/${configType}/${configKey}`, { method: 'DELETE' }),
};

export const messageOf = (error: unknown, fallback: string): string => getErrorMessage(error, fallback);
