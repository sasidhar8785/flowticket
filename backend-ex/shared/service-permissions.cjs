'use strict';
/**
 * Role matrix of every microservice except ticket-service (its own table lives in
 * ticket-service/lib/permissions.js) and the services that enforce roles per route with a shared middleware
 * (board, knowledge base, files, api-security, security-hardening, sso, zero-trust, cloud-monitoring,
 * integration-engine, auth). See docs/guides/ROLES.md for the human readable matrix.
 *
 * Every service mounts `createRouteGuard({ authenticate, rules, defaultLevel })` ONCE, before its routes (see
 * route-rules.cjs). Rules are [method ('*' = any), pattern, level]; the FIRST match wins, so literal paths come before
 * ':param' paths. Levels: public (the route authenticates itself), any, staff, admin, global.
 *
 * tests/unit/service-route-permissions.test.js reads every route declared in the service sources and fails when one has
 * no entry here, so a new route has to be classified on purpose. Routes that slip through anyway fall back to the
 * service's `defaultLevel` (fail closed).
 */

const PUBLIC_HEALTH = ['GET', '/health', 'public'];

const SERVICES = {
  // ---------------------------------------------------------------------------------------------------------------
  'analytics-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/api/analytics/dashboard', 'admin'],
      ['GET', '/api/analytics/workflow-metrics', 'staff'],
      // written by workflow-service (action update_metrics); the route checks X-Service-Key itself
      ['POST', '/internal/metrics', 'public'],
      ['POST', '/cache/refresh', 'admin'],
      ['DELETE', '/cache/invalidate', 'admin'],
      ['GET', '/cache/status', 'admin'],
      ['GET', '/api/analytics/metrics/core', 'staff'],
      ['GET', '/dashboard/stats', 'staff'],
      ['GET', '/dashboard/tickets-by-priority', 'staff'],
      ['GET', '/dashboard/tickets-by-category', 'staff'],
      ['GET', '/dashboard/ticket-activity', 'staff'],
      ['GET', '/dashboard/recent-tickets', 'staff'],
      ['GET', '/dashboard/tickets-by-status', 'staff'],
      ['GET', '/dashboard/charts', 'staff'],
      ['GET', '/pro/dashboard', 'staff'],
      ['GET', '/pro/trends', 'staff'],
      ['GET', '/pro/tickets', 'staff'],
      ['GET', '/pro/sla', 'staff'],
      ['GET', '/pro/productivity', 'staff'],
      ['GET', '/analytics/reports', 'staff'],
    ],
  },

  'advanced-analytics-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/analytics/dashboard', 'staff'],
      ['POST', '/analytics/chart', 'staff'],
      ['POST', '/analytics/predict', 'staff'],
      ['GET', '/analytics/stream', 'staff'],
      ['POST', '/analytics/report', 'staff'],
      ['GET', '/analytics/anomalies', 'staff'],
      ['POST', '/analytics/dashboard/config', 'admin'],
    ],
  },

  // MCP server (Streamable HTTP, /mcp) and its OAuth 2.1 authorization server. /mcp authenticates itself: the gateway turns an API
  // key or an OAuth access token into a short-lived token, createMcpAuth verifies it, and every tool call goes to the other
  // services with that token (so THEIR rules apply). The discovery documents and the OAuth endpoints are public by design
  // (a connector has no session yet; they validate client, redirect URI, PKCE and rate limits themselves). The consent page and
  // the connection list use the person's own FlowTicket session (API keys and OAuth connections are refused there):
  // any member sees and revokes their own connections, administrators manage every connection and app of their organization.
  'mcp-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['POST', '/mcp', 'public'],
      ['GET', '/mcp', 'public'],
      ['DELETE', '/mcp', 'public'],
      ['GET', '/.well-known/oauth-protected-resource', 'public'],
      ['GET', '/.well-known/oauth-protected-resource/mcp', 'public'],
      ['GET', '/.well-known/oauth-authorization-server', 'public'],
      ['POST', '/oauth/register', 'public'],
      ['GET', '/oauth/authorize', 'public'],
      ['POST', '/oauth/token', 'public'],
      ['POST', '/oauth/revoke', 'public'],
      ['GET', '/api/mcp-oauth/info', 'any'],
      ['GET', '/api/mcp-oauth/requests/:id', 'any'],
      ['POST', '/api/mcp-oauth/requests/:id/decision', 'any'],
      ['GET', '/api/mcp-oauth/connections', 'any'],
      ['DELETE', '/api/mcp-oauth/connections/:id', 'any'],
      ['GET', '/api/mcp-oauth/clients', 'admin'],
      ['DELETE', '/api/mcp-oauth/clients/:clientId', 'admin'],
      ['POST', '/api/mcp-oauth/clients/:clientId/allow', 'admin'],
    ],
  },

  'ai-assistant': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['POST', '/api/v2/ai/chat', 'staff'],
      ['POST', '/api/v2/ai/discover', 'staff'],
      ['GET', '/api/v2/ai/templates', 'staff'],
      ['POST', '/api/v2/ai/help', 'staff'],
    ],
  },

  'ai-enhanced-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/ai/config', 'staff'],
      // Settings > AI assistant: provider, sealed key, limits, connection test, usage. Tenant admins only (never staff / customers).
      ['GET', '/ai/settings', 'admin'],
      ['PUT', '/ai/settings', 'admin'],
      ['DELETE', '/ai/settings/key', 'admin'],
      ['POST', '/ai/settings/test', 'admin'],
      ['GET', '/ai/usage', 'admin'],
      ['POST', '/ai/route-ticket', 'staff'],
      ['POST', '/ai/analyze-sentiment', 'staff'],
      ['POST', '/ai/predict-sla-breach', 'staff'],
      ['POST', '/ai/suggest-reply', 'staff'],
      ['POST', '/ai/summarize-ticket', 'staff'],
      ['POST', '/ai/categorize-ticket', 'staff'],
      ['POST', '/ai/batch-analyze', 'staff'],
      ['POST', '/ai/feedback', 'staff'],
      // called by workflow-service (actions ai_classify / ai_suggest); the routes check X-Service-Key themselves
      ['POST', '/internal/classify', 'public'],
      ['POST', '/internal/suggest', 'public'],
    ],
  },

  // ---------------------------------------------------------------------------------------------------------------
  // Assignment rules: staff read them (and validate / look up eligible agents when assigning); admins change them.
  // The `x-api-key` routes authenticate themselves with an assignment API key (see `trusted` in the service).
  'agent-assignment-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['POST', '/external/bulk-import', 'public'],
      ['GET', '/external/agent/:agentId/targets', 'public'],
      ['POST', '/external/validate-access', 'public'],
      ['GET', '/assignments', 'staff'],
      ['GET', '/assignments/:id', 'staff'],
      ['POST', '/assignments', 'admin'],
      ['PUT', '/assignments/:id', 'admin'],
      ['DELETE', '/assignments/:id', 'admin'],
      ['GET', '/conflicts', 'staff'],
      ['POST', '/conflicts/bulk-resolve', 'admin'],
      ['POST', '/conflicts/:id/resolve', 'admin'],
      ['POST', '/validate-access', 'staff'],
      ['GET', '/eligible-agents/:assignmentType/:targetId', 'staff'],
      ['POST', '/validate-ticket-assignment', 'staff'],
      ['POST', '/api-keys', 'admin'],
      ['GET', '/api-keys', 'admin'],
      ['DELETE', '/api-keys/:id', 'admin'],
      ['GET', '/audit-logs', 'admin'],
      ['GET', '/audit-logs/stats', 'admin'],
      ['GET', '/targets', 'staff'],
      ['POST', '/targets/sync', 'admin'],
      ['POST', '/targets', 'admin'],
    ],
  },

  // ---------------------------------------------------------------------------------------------------------------
  // CMDB: staff read (they link configuration items to tickets); everything that changes the CMDB, the cloud discovery
  // (it holds cloud credentials) and its audit log is admin.
  'cmdb-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/api/configuration-items', 'staff'],
      ['POST', '/api/configuration-items', 'admin'],
      ['POST', '/api/configuration-items/bulk-import', 'admin'],
      ['GET', '/api/configuration-items/:id', 'staff'],
      ['PUT', '/api/configuration-items/:id', 'admin'],
      ['DELETE', '/api/configuration-items/:id', 'admin'],
      ['GET', '/api/configuration-items/:id/relationships', 'staff'],
      ['POST', '/api/relationships', 'admin'],
      ['DELETE', '/api/relationships/:id', 'admin'],
      ['GET', '/api/cmdb/statistics', 'staff'],
      ['GET', '/api/cmdb/types', 'staff'],
      ['GET', '/api/cmdb/items', 'staff'],
      ['GET', '/api/cmdb/configuration-items', 'staff'],
      ['GET', '/api/cmdb/audit-logs', 'admin'],
      // called by workflow-service (action cmdb_update); the route checks X-Service-Key itself
      ['POST', '/internal/ci-update', 'public'],
      ['GET', '/api/cmdb/discovery/jobs', 'admin'],
      ['GET', '/api/cmdb/discovery/status', 'admin'],
      ['POST', '/api/cmdb/discovery/stop', 'admin'],
      ['POST', '/api/cmdb/discovery/start/:providerId', 'admin'],
      ['GET', '/api/cmdb/cloud-providers', 'admin'],
      ['POST', '/api/cmdb/cloud-providers', 'admin'],
      ['PUT', '/api/cmdb/cloud-providers/:id', 'admin'],
      ['DELETE', '/api/cmdb/cloud-providers/:id', 'admin'],
      ['GET', '/api/cmdb/relationships', 'staff'],
      ['POST', '/api/cmdb/relationships', 'admin'],
      ['DELETE', '/api/cmdb/relationships/:id', 'admin'],
      ['GET', '/api/cmdb/settings', 'admin'],
      ['PUT', '/api/cmdb/settings', 'admin'],
      ['POST', '/api/v2/assets', 'admin'],
      ['GET', '/api/v2/assets', 'staff'],
      ['GET', '/api/v2/assets/:id', 'staff'],
      ['PUT', '/api/v2/assets/:id', 'admin'],
      ['DELETE', '/api/v2/assets/:id', 'admin'],
      ['GET', '/api/asset-types', 'staff'],
      ['POST', '/api/asset-types', 'admin'],
      ['GET', '/api/cloud/discovery-status', 'admin'],
      ['POST', '/api/cloud/discovery-sources', 'admin'],
      ['GET', '/api/cloud/summary', 'staff'],
      ['POST', '/api/cloud/aws/discover', 'admin'],
      ['POST', '/api/cloud/azure/discover', 'admin'],
      ['POST', '/api/cloud/gcp/discover', 'admin'],
      ['GET', '/api/migration-status', 'admin'],
      ['GET', '/api/assets/:id/relationships', 'staff'],
      ['GET', '/api/assets/:id/dependency-map', 'staff'],
      ['POST', '/api/assets/:id/impact-analysis', 'staff'],
      ['POST', '/api/assets/:asset_id/tickets/:ticket_id/link', 'staff'],
      ['GET', '/api/business-services', 'staff'],
      ['POST', '/api/business-services', 'admin'],
      ['POST', '/api/cmdb/cloud-providers/test', 'admin'],
      ['GET', '/api/cmdb/business-services', 'staff'],
      ['GET', '/api/cmdb/business-services/:id', 'staff'],
      ['POST', '/api/cmdb/business-services', 'admin'],
      ['PUT', '/api/cmdb/business-services/:id', 'admin'],
      ['DELETE', '/api/cmdb/business-services/:id', 'admin'],
      ['POST', '/api/cmdb/business-services/:id/assets', 'admin'],
      ['DELETE', '/api/cmdb/business-services/:id/assets/:assetId', 'admin'],
    ],
  },

  // ---------------------------------------------------------------------------------------------------------------
  // Configuration: reading the tenant's configuration (priority levels, status workflow, ...) is needed by every form,
  // customers included; it holds no tenant data. Writing it is admin.
  'configuration-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/api/configurations/status-workflow', 'any'],
      ['GET', '/api/configurations/priority-levels', 'any'],
      ['GET', '/api/configurations/custom-field-sections', 'any'],
      ['POST', '/api/configurations/validate-status-transition', 'staff'],
      ['PUT', '/api/configurations/tenant/:configType/:configKey', 'admin'],
      ['DELETE', '/api/configurations/tenant/:configType/:configKey', 'admin'],
      ['GET', '/api/configurations/:configType/:configKey', 'any'],
    ],
  },

  'docs-engine': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/api/docs/library', 'any'],
      ['GET', '/api/docs/library/:category/:slug', 'any'],
      ['GET', '/api/docs/search', 'any'],
      ['GET', '/api/docs/status', 'admin'],
      ['GET', '/api/docs/tenant-documents', 'staff'],
      ['GET', '/api/docs/tenant-documents/:id', 'staff'],
      // written by workflow-service (action create_document, storage docs); the route checks X-Service-Key itself
      ['POST', '/internal/documents', 'public'],
      ['GET', '/api/docs/changes', 'admin'],
      ['POST', '/api/docs/trigger-update', 'admin'],
    ],
  },

  'example-observable-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/ready', 'public'],
      ['GET', '/live', 'public'],
      ['GET', '/api/example', 'staff'],
      ['GET', '/api/tickets', 'staff'],
      ['POST', '/api/tickets', 'staff'],
      ['GET', '/api/test-error', 'admin'],
      ['GET', '/api/slow', 'admin'],
    ],
  },

  'intelligent-ops-center': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['*', '/api/ioc/*', 'admin'],
      // service dependency / UI impact analysis (read-only, built from shared/service-dependencies.json)
      ['GET', '/api/impact-analysis/*', 'staff'],
    ],
  },

  // ---------------------------------------------------------------------------------------------------------------
  // Notifications: customers have their own notification list, preferences and history (data is scoped to the caller
  // in the handlers). Creating notifications for other people is staff (or the service key), the rest of the module
  // (templates, rules, analytics, channels, e-mail tests) is configuration.
  'notification-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['POST', '/api/notifications/ticket-event', 'public'], // service key
      ['POST', '/api/notifications', 'public'], // user JWT (staff, checked in the controller) or service key
      ['GET', '/api/notifications', 'any'],
      ['GET', '/api/notifications/stats', 'any'],
      ['PUT', '/api/notifications/mark-all-read', 'any'],
      ['PUT', '/api/notifications/:id/read', 'any'],
      ['PUT', '/api/notifications/:id/dismiss', 'any'],
      ['GET', '/api/notifications/preferences/:userId', 'any'], // own, or an admin of the same tenant
      ['PUT', '/api/notifications/preferences/:userId', 'any'],
      ['*', '/api/user/notifications', 'any'],
      ['*', '/api/user/notifications/*', 'any'],
      ['*', '/api/admin/notifications', 'admin'],
      ['*', '/api/admin/notifications/*', 'admin'],
      ['*', '/api/templates', 'admin'],
      ['*', '/api/templates/*', 'admin'],
      ['*', '/api/rules', 'admin'],
      ['*', '/api/rules/*', 'admin'],
      ['*', '/api/analytics', 'admin'],
      ['*', '/api/analytics/*', 'admin'],
      ['GET', '/api/email/status', 'admin'],
      // Settings > Email: the organization's own SMTP / SendGrid settings and sender. Tenant admins only.
      ['GET', '/api/email/settings', 'admin'],
      ['PUT', '/api/email/settings', 'admin'],
      ['DELETE', '/api/email/settings', 'admin'],
      ['POST', '/api/email/settings/test', 'admin'],
      ['GET', '/api/notification-channels/status', 'admin'],
      ['POST', '/api/email/verify', 'admin'],
      ['POST', '/api/webhooks/test', 'admin'],
      ['POST', '/api/email/test', 'admin'],
      ['POST', '/api/email/notify/ticket-assigned', 'admin'],
      ['POST', '/api/email/send', 'public'], // admin JWT or service key (userOrService in the service)
    ],
  },

  'performance-optimization-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/api/performance/test', 'admin'],
      // database-wide statistics and the load test touch shared infrastructure: platform administrators only
      ['POST', '/api/performance/optimize-database', 'global'],
      ['POST', '/api/performance/cache', 'admin'],
      ['GET', '/api/performance/metrics', 'admin'],
      ['GET', '/api/performance/load-test', 'global'],
      ['GET', '/api/performance/load-test/:id', 'global'],
      ['POST', '/api/performance/load-test', 'global'],
      ['POST', '/api/performance/cdn', 'admin'],
    ],
  },

  // ---------------------------------------------------------------------------------------------------------------
  // Reports and dashboards are staff tools (customers never see tenant-wide numbers). The shared-report links are
  // public: the unguessable access token is the credential.
  'reports-service': {
    defaultLevel: 'staff',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/api/reports/test', 'public'],
      ['GET', '/api/reports/shared/:accessToken', 'public'],
      ['POST', '/api/reports/shared/:accessToken/execute', 'public'],
      ['*', '/api/reports', 'staff'],
      ['*', '/api/reports/*', 'staff'],
      ['*', '/api/dashboards', 'staff'],
      ['*', '/api/dashboards/*', 'staff'],
    ],
  },

  // Search results are role aware inside the service (customers: own tickets, public comments, published articles).
  'search-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/api/search', 'any'],
      ['GET', '/api/search/suggestions', 'any'],
      ['GET', '/api/search/facets/:entityType', 'any'],
      ['POST', '/api/search/sync', 'admin'],
      ['GET', '/api/search/saved', 'any'],
      ['POST', '/api/search/saved', 'any'],
      ['PUT', '/api/search/saved/default', 'any'],
      ['PUT', '/api/search/saved/:id', 'any'],
      ['DELETE', '/api/search/saved/:id', 'any'],
      ['POST', '/api/search/saved/:id/execute', 'any'],
      ['GET', '/api/search/history', 'any'],
      ['DELETE', '/api/search/history', 'any'],
      ['GET', '/api/search/fields/:entityType', 'any'],
    ],
  },

  'security-hardening-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['POST', '/api/security/scan', 'admin'],
      ['GET', '/api/security/threats', 'admin'],
      ['GET', '/api/security/compliance/:framework', 'admin'],
      ['POST', '/api/security/incident', 'staff'],
    ],
  },

  // ---------------------------------------------------------------------------------------------------------------
  // SLA: policies are configuration (admin writes, staff reads); customers see no SLA data.
  'sla-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/api/sla/policies', 'staff'],
      ['GET', '/api/sla/policies/:id', 'staff'],
      ['POST', '/api/sla/policies', 'admin'],
      ['PUT', '/api/sla/policies/:id', 'admin'],
      ['PATCH', '/api/sla/policies/:id', 'admin'],
      ['DELETE', '/api/sla/policies/:id', 'admin'],
      ['GET', '/api/sla/holidays', 'staff'],
      ['POST', '/api/sla/holidays', 'admin'],
      ['DELETE', '/api/sla/holidays/:id', 'admin'],
      ['GET', '/api/sla/breaches', 'staff'],
      ['GET', '/api/sla/dashboard', 'staff'],
      ['GET', '/api/sla/tickets/:ticketId', 'staff'],
    ],
  },

  // ---------------------------------------------------------------------------------------------------------------
  // Tenant: customers only read the basic data of their own organisation (name, logo, categories, the feature set).
  // Member lists are staff, everything about members, billing, usage, audit and security is admin.
  'tenant-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/plans', 'public'],
      ['POST', '/interest', 'public'], // landing-page sign-up: rate limited, honeypot, stores no IP (interest-routes.js)
      ['GET', '/tenant/admin/interest', 'global'],
      ['DELETE', '/tenant/admin/interest/:id', 'global'],
      ['GET', '/tenant/all', 'global'],
      ['GET', '/tenant', 'any'],
      ['POST', '/tenant', 'global'],
      ['PUT', '/tenant', 'admin'],
      ['GET', '/tenant/categories', 'any'],
      ['PUT', '/tenant/categories', 'admin'],
      ['GET', '/tenant/members', 'staff'],
      ['POST', '/tenant/invite', 'admin'],
      ['GET', '/tenant/invitations', 'admin'],
      ['POST', '/tenant/invitations/:invitationId/resend', 'admin'],
      ['DELETE', '/tenant/invitations/:invitationId', 'admin'],
      ['PUT', '/tenant/members/:userId/role', 'admin'],
      ['DELETE', '/tenant/members/:userId', 'admin'],
      ['GET', '/tenant/stats', 'admin'],
      ['GET', '/tenant/subscription-plans', 'admin'],
      ['GET', '/tenant/subscriptions', 'global'],
      ['GET', '/tenant/subscription', 'admin'],
      ['PUT', '/tenant/subscription', 'global'],
      ['GET', '/tenant/subscription-info', 'any'], // customers get the plan id and feature list only
      ['GET', '/tenant/usage', 'admin'],
      ['POST', '/tenant/usage', 'admin'],
      ['GET', '/tenant/usage-limits', 'admin'],
      ['GET', '/tenant/features', 'admin'],
      ['PUT', '/tenant/features/:featureName', 'global'],
      ['GET', '/tenant/billing', 'admin'],
      ['POST', '/tenant/upgrade-plan', 'admin'],
      ['GET', '/tenant/analytics', 'admin'],
      ['GET', '/tenant/metrics/realtime', 'admin'],
      ['GET', '/tenant/security', 'admin'],
      ['PUT', '/tenant/security', 'admin'],
      ['*', '/tenant/audit-logs', 'admin'],
      ['*', '/tenant/audit-logs/*', 'admin'],
      // platform administration (platform-admin-routes.js): Quick settings, migrations, setup status, operations, reports
      ['GET', '/tenant/platform-settings', 'global'],
      ['PUT', '/tenant/platform-settings', 'global'],
      ['GET', '/tenant/system/migrations', 'global'],
      ['GET', '/tenant/setup-status', 'admin'],
      ['GET', '/tenant/admin/overview', 'global'],
      ['GET', '/tenant/admin/reports/tenants', 'global'],
      ['GET', '/tenant/admin/reports/tenants/:id', 'global'],
      ['PUT', '/tenant/admin/tenants/:id/status', 'global'],
      ['GET', '/tenant/:id/settings', 'staff'],
    ],
  },

  // Users: customers only have their own profile. Agents list the tenant's users (the assignee picker) but get
  // names / e-mails / roles only; everything else is admin.
  'user-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      ['GET', '/users', 'staff'],
      ['GET', '/users/me', 'any'],
      ['PUT', '/users/me', 'any'],
      ['GET', '/users/approvals', 'admin'],
      ['POST', '/users/approvals/:id/approve', 'admin'],
      ['POST', '/users/approvals/:id/reject', 'admin'],
      ['POST', '/users', 'admin'],
      ['GET', '/users/:id', 'admin'],
      ['PUT', '/users/:id', 'admin'],
      ['DELETE', '/users/:id', 'admin'],
    ],
  },

  // ---------------------------------------------------------------------------------------------------------------
  // Workflows: staff read and run them (manual run, dry run, cancel, approvals); admins create and change them.
  'workflow-service': {
    defaultLevel: 'admin',
    rules: [
      PUBLIC_HEALTH,
      // executions and approvals (workflowOpsRoutes.js)
      ['GET', '/executions', 'staff'],
      ['GET', '/executions/:id', 'staff'],
      ['POST', '/executions/:id/cancel', 'staff'],
      ['POST', '/executions/:executionId/steps/:stepId/logs', 'admin'],
      ['GET', '/workflow-executions', 'staff'],
      ['GET', '/workflows/approvals', 'staff'],
      ['POST', '/workflows/approvals/:id/decision', 'staff'],
      ['GET', '/workflows/schedules', 'staff'],
      ['POST', '/workflows/test', 'staff'],
      ['POST', '/workflows/from-template', 'admin'],
      // inbound triggers + tenant workflow settings (workflowInboundRoutes.js); /workflows/settings must precede /workflows/:id
      ['GET', '/workflows/settings', 'staff'],
      ['PUT', '/workflows/settings', 'admin'],
      ['GET', '/workflows/trigger-types', 'staff'],
      // domain event triggers (workflowEventRoutes.js): sla-service etc. authenticate with the shared SERVICE_KEY; not reachable through the gateway
      ['POST', '/internal/events', 'public'],
      ['POST', '/hooks/:workflowId', 'public'], // signed webhook trigger: authenticates itself with the per-workflow HMAC secret
      // workflows
      ['GET', '/workflows', 'staff'],
      ['POST', '/workflows', 'admin'],
      ['GET', '/workflows/:id', 'staff'],
      ['PUT', '/workflows/:id', 'admin'],
      ['DELETE', '/workflows/:id', 'admin'],
      ['POST', '/workflows/:id/test', 'staff'],
      ['POST', '/workflows/:id/execute', 'staff'],
      ['POST', '/workflows/:id/trigger', 'staff'], // "API call" trigger: staff token or an API key with workflows:run
      ['GET', '/workflows/:id/webhook', 'staff'],
      ['POST', '/workflows/:id/webhook/rotate', 'admin'],
      ['GET', '/workflows/:id/executions', 'staff'],
      ['GET', '/workflows/:id/triggers', 'staff'],
      ['POST', '/workflows/:id/triggers', 'admin'],
      ['PUT', '/triggers/:id', 'admin'],
      ['DELETE', '/triggers/:id', 'admin'],
      ['POST', '/triggers/:id/activate', 'admin'],
      ['GET', '/workflow-templates', 'staff'],
      // custom fields as seen by the workflow designer, and values on entities
      ['GET', '/custom-fields', 'staff'],
      ['POST', '/custom-fields', 'admin'],
      ['PUT', '/custom-fields/:id', 'admin'],
      ['DELETE', '/custom-fields/:id', 'admin'],
      ['GET', '/entities/:entityType/:entityId/field-values', 'staff'],
      ['PUT', '/entities/:entityType/:entityId/field-values', 'staff'],
      // /api/custom-fields-workflows (custom-fields-routes.js, advanced-management-routes.js)
      ['GET', '/api/custom-fields-workflows/status', 'staff'],
      ['GET', '/api/custom-fields-workflows/custom-fields', 'staff'],
      ['GET', '/api/custom-fields-workflows/custom-fields/usage', 'staff'],
      ['GET', '/api/custom-fields-workflows/custom-fields/:fieldName/removal-analysis', 'staff'],
      ['DELETE', '/api/custom-fields-workflows/custom-fields/:fieldName', 'admin'],
      ['POST', '/api/custom-fields-workflows/custom-fields/:fieldName/restore', 'admin'],
      ['POST', '/api/custom-fields-workflows/validate', 'staff'],
      ['POST', '/api/custom-fields-workflows/workflows', 'admin'],
      ['PUT', '/api/custom-fields-workflows/workflows/:id', 'admin'],
      ['DELETE', '/api/custom-fields-workflows/workflows/:id', 'admin'],
      ['POST', '/api/custom-fields-workflows/workflows/:id/trigger', 'staff'],
      ['GET', '/api/custom-fields-workflows/workflows/:id/history', 'staff'],
      ['GET', '/api/custom-fields-workflows/workflows/:id/impact-analysis', 'staff'],
      ['POST', '/api/custom-fields-workflows/test-condition', 'staff'],
      ['POST', '/api/custom-fields-workflows/toggle-enhanced', 'admin'],
      ['POST', '/api/custom-fields-workflows/enable-enhanced', 'admin'],
      ['GET', '/api/custom-fields-workflows/configuration', 'staff'],
      ['GET', '/api/custom-fields-workflows/analytics', 'staff'],
    ],
  },
};

const { createRouteGuard } = require('./route-rules.cjs');

// Every service answers these without a user token (container health checks, Prometheus scrape).
const COMMON_RULES = [PUBLIC_HEALTH, ['GET', '/metrics', 'public']];

/** The rules the guard of a service actually uses: the common public rules, then the service's own. */
const effectiveRules = (name) => [...COMMON_RULES, ...SERVICES[name].rules];

/**
 * The guard of one service: `app.use(guardFor('reports-service', { authenticate: authenticateToken }))`, mounted once
 * before the routes. `options` are passed to createRouteGuard (allowRoles, trusted).
 */
function guardFor(name, { authenticate, ...options }) {
  const service = SERVICES[name];
  if (!service) throw new Error(`No role rules for service "${name}"`);
  return createRouteGuard({ authenticate, rules: effectiveRules(name), defaultLevel: service.defaultLevel, ...options });
}

module.exports = { SERVICES, COMMON_RULES, effectiveRules, guardFor, rulesFor: effectiveRules, defaultLevelFor: (name) => SERVICES[name].defaultLevel };
