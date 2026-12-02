import { apiClient } from '@/lib/api-client';

/**
 * Third-party integrations (integration-engine, through the gateway at /api/integrations).
 * The server is the source of truth for every status: "connected" only after credentials were saved, and secrets are
 * never returned (only the names of saved secret fields).
 */

export type IntegrationStatus = 'connected' | 'not_configured' | 'error' | 'unavailable';

export type IntegrationCategoryId =
  | 'messaging'
  | 'ticketing'
  | 'source_control'
  | 'alerting'
  | 'observability'
  | 'automation'
  | 'documents';

export interface FieldOption {
  value: string;
  label: string;
}

export interface IntegrationField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
}

export interface ActionField {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'select' | 'list';
  required?: boolean;
  placeholder?: string;
  options?: FieldOption[];
  default?: string;
}

export interface QuickAction {
  name: string;
  label: string;
  fields: ActionField[];
  sendsMessage?: boolean;
}

export interface SettingsField {
  name: string;
  label: string;
  type: 'text' | 'select' | 'boolean';
  placeholder?: string;
  options?: FieldOption[];
  default?: string | boolean;
}

export interface IntegrationSettings {
  events: string[];
  [key: string]: string | boolean | string[] | undefined;
}

export interface Integration {
  id: string;
  name: string;
  description: string;
  category: IntegrationCategoryId;
  icon: string;
  docsUrl: string | null;
  status: IntegrationStatus;
  reason?: string;
  connectedAt?: string;
  fields: IntegrationField[];
  requiredOneOf: string[][];
  config: Record<string, string>;
  secretFields: string[];
  quickActions: QuickAction[];
  settingsFields: SettingsField[];
  events: { id: string; label: string }[];
  ticketActions: { name: string; label: string; description?: string }[];
  settings: IntegrationSettings;
  testSendsMessage: boolean;
  testNote: string | null;
}

export interface TestResult {
  success: boolean;
  message?: string;
  error?: string;
}

export interface ActivityEntry {
  operation_type: string;
  status: 'success' | 'failure';
  error_message: string | null;
  execution_time_ms: number | null;
  created_at: string;
}

export interface StatsRow {
  total_requests: string;
  successful_requests: string;
  failed_requests: string;
}

export interface TicketActionProvider {
  id: string;
  name: string;
  icon: string;
  actions: { name: string; label: string; description?: string; fields: ActionField[] }[];
}

export interface TicketActionResult {
  success: boolean;
  message: string;
  link: { key?: string; url?: string; label?: string } | null;
}

export interface TicketLink {
  provider: string;
  providerName: string;
  action: string;
  key?: string;
  url?: string;
  label?: string;
  createdAt: string;
}

const BASE = '/api/integrations';

export const CATEGORIES: { id: IntegrationCategoryId; label: string }[] = [
  { id: 'messaging', label: 'Messaging' },
  { id: 'ticketing', label: 'Ticketing and ITSM' },
  { id: 'source_control', label: 'Source control' },
  { id: 'alerting', label: 'Alerting' },
  { id: 'observability', label: 'Observability and SIEM' },
  { id: 'automation', label: 'Automation' },
  { id: 'documents', label: 'Documents' },
];

/** Split comma separated text of "list" fields into an array before it is sent. */
export function prepareFields(fields: ActionField[], values: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = (values[field.name] ?? '').trim();
    if (!raw) continue;
    out[field.name] = field.type === 'list' ? raw.split(',').map((s) => s.trim()).filter(Boolean) : raw;
  }
  return out;
}

export const integrationsService = {
  list: async () => {
    const data = await apiClient.get<Integration[]>(BASE);
    return Array.isArray(data) ? data : [];
  },
  test: (id: string, credentials?: Record<string, string>) =>
    apiClient.post<TestResult>(`${BASE}/${id}/test`, credentials ? { credentials, keepSecrets: true } : {}),
  save: (id: string, credentials: Record<string, string>) =>
    apiClient.put(`${BASE}/${id}`, { credentials, keepSecrets: true }),
  disconnect: (id: string) => apiClient.delete(`${BASE}/${id}`),
  execute: (id: string, operation: string, data: Record<string, unknown>) =>
    apiClient.post<unknown>(`${BASE}/${id}/execute`, { operation, data }),
  saveSettings: (id: string, events: string[], values: Record<string, string | boolean>) =>
    apiClient.put<{ settings: IntegrationSettings }>(`${BASE}/${id}/settings`, { events, values }),
  stats: async (id: string, days = 7) => {
    const rows = await apiClient.get<StatsRow[]>(`${BASE}/${id}/stats`, { params: { days } });
    return Array.isArray(rows) ? rows : [];
  },
  activity: async (id: string, limit = 8) => {
    const rows = await apiClient.get<ActivityEntry[]>(`${BASE}/${id}/activity`, { params: { limit } });
    return Array.isArray(rows) ? rows : [];
  },
  /** Connected integrations and the actions an agent can run on a ticket. */
  ticketActions: async () => {
    const rows = await apiClient.get<TicketActionProvider[]>(`${BASE}/ticket-actions`);
    return Array.isArray(rows) ? rows : [];
  },
  runTicketAction: (id: string, ticketId: string, action: string, input: Record<string, unknown>) =>
    apiClient.post<TicketActionResult>(`${BASE}/${id}/ticket-actions`, { ticketId, action, input }),
  ticketLinks: async (ticketId: string) => {
    const rows = await apiClient.get<TicketLink[]>(`${BASE}/ticket-links/${encodeURIComponent(ticketId)}`);
    return Array.isArray(rows) ? rows : [];
  },
};
