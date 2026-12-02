import { apiClient } from '@/lib/api-client';

/**
 * Inbound channels (integration-engine, through the gateway at /api/inbound-channels):
 * e-mail-to-ticket, inbound webhooks (with ready-made presets for alerting tools), public web request forms and the
 * Slack slash command and the Microsoft Teams outgoing webhook.
 * The public receiver URLs (/api/inbound/...) are what external systems call; this service only manages them.
 */

export type InboundChannelType = 'email' | 'webhook' | 'slack' | 'form' | 'teams';
export type EmailProvider = 'sendgrid' | 'mailgun' | 'postmark';

export interface InboundChannelConfig {
  defaultCategory: string | null;
  defaultPriority: 'low' | 'medium' | 'high' | 'critical' | null;
  defaultCreatorId: string | null;
  allowedSenderDomains: string[];
  blockedSenders: string[];
  maxPerSenderPerHour: number | null;
}

export type WebhookAuth = 'hmac' | 'token' | 'sentry' | 'github' | 'url';

/** A ready-made source for inbound webhooks (Alertmanager, Grafana, Sentry ...), described by the server. */
export interface WebhookPreset {
  id: string;
  label: string;
  auth: WebhookAuth;
  summary: string;
  /** Setup text with $URL and $SECRET placeholders. */
  example: string | null;
  defaultCategory: string;
  acceptsOwnSecret: boolean;
  sample: unknown;
}

export interface IntakeFormSettings {
  title: string;
  intro: string;
  submitLabel: string;
  successMessage: string;
  askName: boolean;
  askPriority: boolean;
  askCategory: boolean;
  /** visitors may attach files (off by default) */
  allowAttachments: boolean;
  attachmentMaxFiles: number;
  attachmentMaxFileMb: number;
  categories: string[];
  customFields: { name: string; label: string; required: boolean }[];
}

/** Hourly attachment caps of a form: per visitor and for the whole form. */
export interface AttachmentCaps {
  visitorMbPerHour: number;
  visitorFilesPerHour: number;
  formMbPerHour: number;
  formFilesPerHour: number;
}

export interface InboundChannel {
  id: string;
  type: InboundChannelType;
  name: string;
  isActive: boolean;
  receivedCount: number;
  lastReceivedAt: string | null;
  lastError: string | null;
  createdAt: string;
  config: InboundChannelConfig;
  /** Relative receiver paths ("/api/inbound/email/sendgrid/<token>"); prefix with the public API base URL. */
  paths: Partial<Record<EmailProvider | 'webhook' | 'slack' | 'form' | 'page' | 'teams', string>>;
  // webhook only
  preset?: string;
  auth?: WebhookAuth;
  secretSet?: boolean;
  // form only
  form?: IntakeFormSettings;
  allowedOrigins?: string[];
  maxPerIpPerHour?: number | null;
  maxPerHour?: number | null;
  attachmentCaps?: AttachmentCaps;
  // teams only
  securityTokenSet?: boolean;
  // email only
  inboundAddress?: string | null;
  customAddress?: string | null;
  inboundDomainConfigured?: boolean;
  mailgunSigningKeySet?: boolean;
  error?: string;
}

export interface InboundOverview {
  encryption: 'configured' | 'not_configured';
  publicBaseUrl: string | null;
  inboundEmailDomain: string | null;
  outboundEmailConfigured: boolean;
  slack: { connected: boolean; signingSecretSet: boolean };
  presets?: WebhookPreset[];
  /** the server-wide upload policy: what a form's attachment limits can be at most */
  uploadLimits?: { maxFileBytes: number; maxFiles: number; maxRequestBytes: number };
  channels: InboundChannel[];
}

export type MethodId = 'api' | 'webhook' | 'form' | 'email' | 'slack' | 'teams' | 'mcp' | 'workflow';

/** One way of raising tickets, with its status for this tenant ("Connect your systems"). */
export interface IntakeMethod {
  id: MethodId;
  title: string;
  summary: string;
  status: 'ready' | 'partial' | 'off';
  detail: string;
  tab: string;
}

export interface IntakeOverview {
  encryption: 'configured' | 'not_configured';
  publicBaseUrl: string | null;
  methods: IntakeMethod[];
  presets: WebhookPreset[];
}

export interface FormOptions {
  customFields: { name: string; type: string; required: boolean }[];
}

export interface InboundCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface InboundTestResult {
  success: boolean;
  checks: InboundCheck[];
  result: { outcome?: string; ticketId?: string | null; reason?: string | null } | null;
}

export interface InboundActivity {
  source: string;
  sender: string | null;
  status: 'processing' | 'processed' | 'ignored' | 'rejected' | 'failed';
  reason: string | null;
  ticketId: string | null;
  at: string;
}

export type InboundChannelSettings = Partial<{
  defaultCategory: string | null;
  defaultPriority: string | null;
  customAddress: string | null;
  allowedSenderDomains: string[];
  blockedSenders: string[];
  maxPerSenderPerHour: number | null;
  mailgunSigningKey: string;
  isActive: boolean;
  preset: string;
  allowedOrigins: string[];
  maxPerIpPerHour: number | null;
  maxPerHour: number | null;
  form: Partial<IntakeFormSettings>;
  attachmentCaps: Partial<AttachmentCaps>;
  /** Microsoft Teams: the security token Teams shows when the outgoing webhook is created */
  securityToken: string;
}>;

const BASE = '/api/inbound-channels';

/** Public address of the API: what external systems put in front of /api/... */
export function inboundBaseUrl(publicBaseUrl: string | null): string {
  return (publicBaseUrl || apiClient.getBaseUrl() || window.location.origin).replace(/\/+$/, '');
}

/** Absolute URL an external system should call. */
export function inboundPublicUrl(path: string | undefined, publicBaseUrl: string | null): string {
  if (!path) return '';
  return `${inboundBaseUrl(publicBaseUrl)}${path}`;
}

export const inboundChannelsService = {
  overview: () => apiClient.get<InboundOverview>(BASE),
  enableEmail: (settings: InboundChannelSettings = {}) => apiClient.post<{ channel: InboundChannel }>(`${BASE}/email`, settings),
  enableSlack: () => apiClient.post<{ channel: InboundChannel }>(`${BASE}/slack`, {}),
  enableTeams: (name: string) => apiClient.post<{ channel: InboundChannel }>(`${BASE}/teams`, { name }),
  createWebhook: (name: string, settings: InboundChannelSettings & { secret?: string } = {}) =>
    apiClient.post<{ channel: InboundChannel; secret: string }>(`${BASE}/webhooks`, { name, ...settings }),
  createForm: (name: string, settings: InboundChannelSettings = {}) => apiClient.post<{ channel: InboundChannel }>(`${BASE}/forms`, { name, ...settings }),
  formOptions: () => apiClient.get<FormOptions>(`${BASE}/form-options`),
  connectOverview: () => apiClient.get<IntakeOverview>(`${BASE}/overview`),
  update: (id: string, settings: InboundChannelSettings) => apiClient.put<{ channel: InboundChannel }>(`${BASE}/${id}`, settings),
  rotate: (id: string, target: 'token' | 'secret') => apiClient.post<{ channel: InboundChannel; secret?: string }>(`${BASE}/${id}/rotate`, { target }),
  remove: (id: string) => apiClient.delete(`${BASE}/${id}`),
  test: (id: string, createTicket: boolean) => apiClient.post<InboundTestResult>(`${BASE}/${id}/test`, { createTicket }),
  activity: (id: string) => apiClient.get<InboundActivity[]>(`${BASE}/${id}/activity`),
};
