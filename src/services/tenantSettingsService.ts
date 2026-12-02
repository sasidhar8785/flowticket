import { apiClient } from '@/lib/api-client';
import { getErrorMessage } from '@/lib/form-errors';

/**
 * API calls behind Settings > AI assistant (ai-enhanced-service: /api/ai/settings, /api/ai/usage) and Settings > Email
 * (notification-service: /api/email/settings). Keys and passwords only ever go to the server: responses carry flags such as
 * `keySet` / `passwordSet`, never the values.
 */

// ---------------------------------------------------------------------------------------------------------------
// AI assistant
// ---------------------------------------------------------------------------------------------------------------

export type AiProviderId = 'anthropic' | 'openai' | 'openai_compatible';
export type AiSource = 'tenant' | 'shared' | 'rules';

export interface AiProviderInfo {
  id: AiProviderId;
  label: string;
  defaultModel: string;
  models: string[];
  needsKey: boolean;
  needsBaseUrl: boolean;
}

export interface AiSettings {
  provider: AiProviderId | null;
  model: string | null;
  baseUrl: string | null;
  keySet: boolean;
  keyUpdatedAt: string | null;
  maxRequestsPerHour: number;
  monthlyTokenCap: number | null;
  active: { source: AiSource; label: string; provider: string | null; model: string | null; reason: string | null };
  sharedKey: { available: boolean; allowed: boolean };
  encryptionAvailable: boolean;
  privateHostsAllowed: boolean;
  providers: AiProviderInfo[];
  limits: { hourly: { used: number; limit: number }; monthly: { tokens: number; cap: number | null } };
}

export interface AiSettingsInput {
  provider?: AiProviderId | null;
  model?: string;
  baseUrl?: string;
  /** Only sent when the admin typed a new key. */
  apiKey?: string;
  maxRequestsPerHour?: number;
  monthlyTokenCap?: number | null;
}

export interface AiTestResult {
  ok: boolean;
  source: AiSource;
  label: string;
  provider?: string | null;
  model?: string | null;
  latencyMs?: number;
  reply?: string;
  error?: string;
}

export interface AiUsage {
  days: 7 | 30;
  totals: { requests: number; inputTokens: number; outputTokens: number; errors: number };
  features: Array<{ feature: string; requests: number; inputTokens: number; outputTokens: number; errors: number }>;
  daily: Array<{ date: string; requests: number; tokens: number }>;
  bySource: Record<string, { requests: number; tokens: number }>;
  limits: { hourly: { used: number; limit: number }; monthly: { tokens: number; cap: number | null } };
}

export const aiSettingsApi = {
  get: () => apiClient.get<AiSettings>('/api/ai/settings'),
  save: (input: AiSettingsInput) => apiClient.put<AiSettings>('/api/ai/settings', input),
  removeKey: () => apiClient.delete<AiSettings>('/api/ai/settings/key'),
  test: () => apiClient.post<AiTestResult>('/api/ai/settings/test', {}),
  usage: (days: 7 | 30) => apiClient.get<AiUsage>(`/api/ai/usage?days=${days}`),
};

// ---------------------------------------------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------------------------------------------

export type EmailProviderId = 'smtp' | 'sendgrid';
export type SmtpSecurity = 'starttls' | 'tls' | 'none';
export type EmailSource = 'tenant' | 'server' | 'none';

export interface EmailSettings {
  settings: {
    configured: boolean;
    provider: EmailProviderId | null;
    fromName: string | null;
    fromAddress: string | null;
    replyTo: string | null;
    smtp: { host: string; port: number; security: SmtpSecurity; user: string | null; passwordSet: boolean } | null;
    sendgrid: { keySet: boolean } | null;
    lastTest: { at: string; ok: boolean; error: string | null } | null;
    updatedAt: string | null;
    encryptionAvailable: boolean;
    privateHostsAllowed: boolean;
  };
  active: { source: EmailSource; label: string; provider: string | null; from: string | null };
  server: { available: boolean; provider: string | null };
}

export interface EmailSettingsInput {
  provider: EmailProviderId;
  fromName?: string;
  fromAddress: string;
  replyTo?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: SmtpSecurity;
  smtpUser?: string;
  /** Only sent when the admin typed a new password. */
  smtpPassword?: string;
  /** Only sent when the admin typed a new key. */
  sendgridKey?: string;
}

export interface EmailTestResult {
  ok: boolean;
  source: EmailSource;
  label: string;
  provider?: string | null;
  to?: string;
  messageId?: string | null;
  error?: string;
}

export const emailSettingsApi = {
  get: () => apiClient.get<EmailSettings>('/api/email/settings'),
  save: (input: EmailSettingsInput) => apiClient.put<EmailSettings>('/api/email/settings', input),
  remove: () => apiClient.delete<EmailSettings>('/api/email/settings'),
  test: () => apiClient.post<EmailTestResult>('/api/email/settings/test', {}),
};

export const errorText = (error: unknown, fallback: string): string => getErrorMessage(error, fallback);
