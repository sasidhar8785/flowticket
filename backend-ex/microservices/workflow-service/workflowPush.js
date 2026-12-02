/**
 * Real-time "push" for the send_notification action: asks websocket-service to emit a `notification` event to one
 * user's tenant-scoped room, which the web app shows as a toast (src/hooks/useWebSocket.ts).
 * Authenticated with the shared SERVICE_KEY (X-Service-Key); the tenant is always sent explicitly.
 */
const WEBSOCKET_SERVICE_URL = () => process.env.WEBSOCKET_SERVICE_URL ||
  (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://websocket-service:3021' : `http://localhost:${process.env.WEBSOCKET_PORT || 3021}`);

export function createPushClient({ fetchImpl = fetch, baseUrl = WEBSOCKET_SERVICE_URL, env = process.env } = {}) {
  return {
    async toUser({ tenantId, userId, title, message, ticketId, actionUrl, severity = 'medium' }) {
      const key = env.SERVICE_KEY;
      if (!key) throw new Error('SERVICE_KEY is not configured, so the workflow service cannot push to websocket-service');
      const response = await fetchImpl(`${baseUrl()}/internal/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Service-Key': key },
        body: JSON.stringify({ tenantId, userId, event: 'notification', payload: { type: 'workflow_notification', title, message, ticketId, actionUrl, severity, source: 'workflow' } }),
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error(`Real-time service responded HTTP ${response.status}`);
      return response.json().catch(() => ({}));
    }
  };
}

export const pushClient = createPushClient();
