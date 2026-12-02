/**
 * Inbound triggers and workspace settings of the workflow engine.
 *
 *  - Incoming webhook trigger: every workflow has its own signed URL. A caller signs the raw request body with the
 *    workflow secret (HMAC-SHA256 of "<timestamp>.<body>", headers X-Webhook-Timestamp and X-Webhook-Signature).
 *    The secret is shown once, when it is created or rotated.
 *  - API call trigger: POST /api/workflows/:id/trigger with an API key that has the workflows:run scope (or a staff login).
 *  - Settings: custom scripts are off until a workspace admin switches them on.
 *
 * Endpoints are served by workflow-service (see backend-ex/microservices/workflow-service/server.js).
 */
import { apiClient } from '@/lib/api-client';

export const WORKFLOW_RUN_SCOPE = 'workflows:run';

export interface WebhookInfo {
  /** The workflow accepts signed deliveries */
  enabled: boolean;
  /** Public address that receives deliveries (absolute, or a path on this site) */
  url: string;
  hasSecret: boolean;
  /** Last characters of the secret, safe to show, e.g. "whsec_...a1b2" */
  secretPreview?: string | null;
  lastDeliveryAt?: string | null;
}

export type EscalationLevelKey = 'L1' | 'L2' | 'L3' | 'L4';
/** Who each escalation level means: user e-mails or ids, `role:agent` / `role:tenant_admin`, or `team_manager`. */
export type EscalationLevelMap = Partial<Record<EscalationLevelKey, string[]>>;

export interface WorkflowSettings {
  customScriptsEnabled: boolean;
  escalationLevels: EscalationLevelMap;
}

/** A path on this site becomes an absolute address people can paste into another system. */
export function absoluteWebhookUrl(url: string | undefined | null, origin: string = typeof window !== 'undefined' ? window.location.origin : ''): string {
  const value = String(url ?? '').trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  return `${origin.replace(/\/+$/, '')}${value.startsWith('/') ? '' : '/'}${value}`;
}

/** Unsaved workflows have no id on the server yet (the builders use a "workflow-<timestamp>" placeholder). */
export const isSavedWorkflowId = (id?: string | null): id is string => Boolean(id) && !String(id).startsWith('workflow-');

export const apiTriggerPath = (workflowId: string) => `/api/workflows/${workflowId}/trigger`;

/** Example the builder shows next to the webhook URL. `secret` is the placeholder, never a real secret. */
export function webhookCurlExample(url: string): string {
  return [
    "BODY='{\"ticketId\":\"<ticket id>\",\"payload\":{\"source\":\"monitoring\"}}'",
    'TS=$(date +%s)',
    'SIG=$(printf "%s.%s" "$TS" "$BODY" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" | sed \'s/^.* //\')',
    `curl -X POST '${url}' \\`,
    "  -H 'Content-Type: application/json' \\",
    '  -H "X-Webhook-Timestamp: $TS" \\',
    '  -H "X-Webhook-Signature: sha256=$SIG" \\',
    '  -d "$BODY"'
  ].join('\n');
}

export function apiTriggerCurlExample(url: string): string {
  return [
    `curl -X POST '${url}' \\`,
    "  -H 'Content-Type: application/json' \\",
    "  -H 'X-API-Key: <your API key with the workflows:run scope>' \\",
    "  -d '{\"ticketId\":\"<ticket id, optional>\",\"payload\":{\"reason\":\"manual run from a script\"}}'"
  ].join('\n');
}

export const workflowInboundService = {
  async getWebhookInfo(workflowId: string): Promise<WebhookInfo> {
    const r: any = await apiClient.request(`/api/workflows/${workflowId}/webhook`);
    return {
      enabled: Boolean(r?.enabled),
      url: String(r?.url ?? ''),
      hasSecret: Boolean(r?.hasSecret),
      secretPreview: r?.secretPreview ?? null,
      lastDeliveryAt: r?.lastDeliveryAt ?? null
    };
  },

  /** Create or replace the secret. The plain secret is returned once and cannot be read again. */
  async rotateWebhookSecret(workflowId: string): Promise<{ secret: string }> {
    const r: any = await apiClient.request(`/api/workflows/${workflowId}/webhook/rotate`, { method: 'POST', body: JSON.stringify({}) });
    if (!r?.secret) throw new Error('The server did not return a secret');
    return { secret: String(r.secret) };
  },

  async getWorkflowSettings(): Promise<WorkflowSettings> {
    const r: any = await apiClient.request('/api/workflows/settings');
    return { customScriptsEnabled: r?.customScriptsEnabled === true, escalationLevels: r?.escalationLevels && typeof r.escalationLevels === 'object' ? r.escalationLevels : {} };
  },

  async updateWorkflowSettings(patch: Partial<WorkflowSettings>): Promise<WorkflowSettings> {
    const r: any = await apiClient.request('/api/workflows/settings', { method: 'PUT', body: JSON.stringify(patch) });
    return { customScriptsEnabled: r?.customScriptsEnabled === true, escalationLevels: r?.escalationLevels && typeof r.escalationLevels === 'object' ? r.escalationLevels : {} };
  },

  /**
   * Run a workflow the way an external system does (API call trigger) with the current login. External callers use an
   * API key instead: see apiTriggerCurlExample.
   */
  async runViaApi(workflowId: string, body: { ticketId?: string; payload?: Record<string, unknown> } = {}): Promise<{ executionId?: string; status?: string }> {
    return apiClient.request(apiTriggerPath(workflowId), { method: 'POST', body: JSON.stringify(body) });
  }
};

export default workflowInboundService;
