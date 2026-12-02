/**
 * Gateway to the other services for workflow actions that cannot be done with the workflow service's own database
 * access: AI (ai-enhanced-service), metrics (analytics-service), Slack / Teams (integration-engine) and the CMDB
 * (cmdb-service). Every call carries the shared SERVICE_KEY plus the tenant (X-Tenant-Id), has a timeout and turns
 * failures into plain-language errors that the action reports on the node.
 *
 * The internal endpoints it calls (all under /internal/..., never proxied by the API gateway):
 *   ai-enhanced-service   POST /internal/classify, POST /internal/suggest
 *   analytics-service     POST /internal/metrics
 *   cmdb-service          POST /internal/ci-update
 *   docs-engine           POST /internal/documents
 *   integration-engine    GET  /api/v2/integrations/mcp-servers/tools, POST /api/v2/integrations/mcp-servers/:id/call
 *                         (MCP client; the service key is accepted there with the tenant header)
 * integration-engine already accepts the service key on POST /api/v2/integrations/:name/execute.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const registry = require('../../shared/service-registry.cjs');
const { serviceHeaders } = require('../../shared/service-key.cjs');

export class ServiceCallError extends Error {
  constructor(message, { status = null, code = 'SERVICE_CALL_FAILED' } = {}) {
    super(message);
    this.name = 'ServiceCallError';
    this.status = status;
    this.code = code;
  }
}

/**
 * @param {object} [o]
 * @param {object} [o.env]
 * @param {typeof fetch} [o.fetchImpl]
 * @param {(key: string) => string} [o.urlOf]  service key -> base URL
 */
export function createServicesGateway({ env = process.env, fetchImpl = (...a) => globalThis.fetch(...a), urlOf } = {}) {
  const baseUrl = urlOf || ((key) => registry.serviceUrl(key, env));

  async function call(serviceKey, serviceLabel, path, { tenantId, actorUserId, body, method = 'POST', timeoutMs = 20_000, notConfigured } = {}) {
    if (!tenantId) throw new ServiceCallError('Workflow execution has no tenant', { code: 'NO_TENANT' });
    let headers;
    try { headers = serviceHeaders({ tenantId, actorUserId }, env); } catch (e) { throw new ServiceCallError(e.message, { code: 'NO_SERVICE_KEY' }); }
    let response;
    try {
      response = await fetchImpl(`${baseUrl(serviceKey)}${path}`, {
        method, headers, ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }), signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (e) {
      const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      throw new ServiceCallError(timedOut ? `${serviceLabel} did not answer within ${Math.round(timeoutMs / 1000)}s` : `${serviceLabel} is not reachable (${e?.cause?.code || e.message})`, { code: timedOut ? 'SERVICE_TIMEOUT' : 'SERVICE_UNREACHABLE' });
    }
    let json = null;
    try { json = await response.json(); } catch { /* not JSON */ }
    if (response.status === 404 && notConfigured && json?.status === 'not_configured') throw new ServiceCallError(notConfigured, { status: 404, code: 'NOT_CONFIGURED' });
    if (response.status === 503) throw new ServiceCallError(json?.error || `${serviceLabel} is not available (it reported it is not configured)`, { status: 503, code: 'SERVICE_UNAVAILABLE' });
    if (!response.ok || json?.success === false) {
      throw new ServiceCallError(json?.error || json?.message || `${serviceLabel} responded HTTP ${response.status}`, { status: response.status });
    }
    return json?.data ?? json ?? {};
  }

  const integration = (tenantId, name, label, operation, data, extra = {}) => call(
    'integration', label, `/api/v2/integrations/${name}/execute`,
    {
      tenantId, body: { operation, data }, timeoutMs: 25_000,
      notConfigured: `${label} is not connected for this workspace: connect ${label} in Settings > Integrations first`, ...extra
    }
  );

  return {
    /** -> { category, confidence (0-1), priority, tags, alternatives, mode: 'ai' | 'rule-based' } */
    aiClassify: ({ tenantId, ticket, categories }) => call('ai-enhanced', 'The AI service', '/internal/classify', { tenantId, body: { ticket, categories }, timeoutMs: 45_000 }),
    /** -> { type, text, items, mode } */
    aiSuggest: ({ tenantId, ticket, suggestionType }) => call('ai-enhanced', 'The AI service', '/internal/suggest', { tenantId, body: { ticket, ticket_id: ticket?.id || undefined, suggestion_type: suggestionType }, timeoutMs: 45_000 }),
    /** -> { id, recordedAt } */
    recordMetric: ({ tenantId, actorUserId, name, type, value, labels, workflowId, executionId, ticketId }) =>
      call('analytics', 'The analytics service', '/internal/metrics', { tenantId, actorUserId, body: { name, type, value, labels, workflowId, executionId, ticketId }, timeoutMs: 10_000 }),
    /** -> { id, name, type, field, oldValue, newValue, changed } */
    cmdbUpdate: ({ tenantId, actorUserId, item, itemType, field, value, context }) =>
      call('cmdb', 'The CMDB service', '/internal/ci-update', { tenantId, actorUserId, body: { item, itemType, field, value, context }, timeoutMs: 15_000 }),
    /** Slack (bot token) through integration-engine. Each resolves to the Slack API payload. */
    slackCreateChannel: ({ tenantId, name, isPrivate, topic }) => integration(tenantId, 'slack', 'Slack', 'createChannel', { name, isPrivate: Boolean(isPrivate), ...(topic ? { topic } : {}) }),
    slackInvite: ({ tenantId, channel, emails }) => integration(tenantId, 'slack', 'Slack', 'inviteToChannel', { channel, emails }),
    slackArchiveChannel: ({ tenantId, channel }) => integration(tenantId, 'slack', 'Slack', 'archiveChannel', { channel }),
    slackHistory: ({ tenantId, channel, limit }) => integration(tenantId, 'slack', 'Slack', 'getHistory', { channel, limit }),
    /** Documents. docs-engine keeps the workspace's own documents; Confluence / SharePoint go through integration-engine. */
    docsStore: ({ tenantId, actorUserId, title, content, docType, ticketId, workflowId, executionId }) =>
      call('docs', 'The documentation service', '/internal/documents', { tenantId, actorUserId, body: { title, content, docType, ticketId, workflowId, executionId }, timeoutMs: 15_000 }),
    /** -> Confluence page: { id, _links: { base, webui } } */
    confluenceCreatePage: ({ tenantId, title, html, spaceKey }) => integration(tenantId, 'confluence', 'Confluence', 'createPage', { title, html, ...(spaceKey ? { spaceKey } : {}) }),
    /** -> SharePoint drive item: { id, name, webUrl } */
    sharepointUpload: ({ tenantId, name, content, folder }) => integration(tenantId, 'sharepoint', 'SharePoint', 'uploadFile', { name, content, ...(folder ? { folder } : {}) }),
    /** 'connected' | 'not_configured' | 'unavailable' | 'error' for one integration of the tenant (used by test runs). */
    integrationStatus: async ({ tenantId, name }) => {
      const out = await call('integration', 'The integration service', '/api/v2/integrations', { tenantId, method: 'GET', timeoutMs: 10_000 });
      // the list endpoint answers { data: [...] } next to success/encryption, so `call` hands back the array
      const list = Array.isArray(out) ? out : [];
      return list.find((p) => p.id === name)?.status || 'not_configured';
    },
    /** Enabled tools of the tenant's enabled MCP servers -> [{ serverId, serverName, tools: [{ name, inputSchema, ... }] }] */
    mcpListTools: ({ tenantId }) => call('integration', 'The integration service', '/api/v2/integrations/mcp-servers/tools', { tenantId, method: 'GET', timeoutMs: 10_000 }),
    /** Run an enabled MCP tool -> { server, tool, isError, text, structuredContent, truncated, durationMs } */
    mcpCallTool: ({ tenantId, actorUserId, serverId, tool, args, ticketId, workflowId, timeoutMs }) =>
      call('integration', 'The integration service', `/api/v2/integrations/mcp-servers/${encodeURIComponent(serverId)}/call`, {
        tenantId, actorUserId, body: { tool, arguments: args, ticketId, workflowId, timeoutMs }, timeoutMs: 65_000
      }),
    /** Teams webhook message (a card) through integration-engine. */
    teamsSend: ({ tenantId, title, message, actions }) => integration(tenantId, 'teams', 'Microsoft Teams', 'sendMessage', { title, message, ...(actions ? { actions } : {}) })
  };
}

export const servicesGateway = createServicesGateway();
