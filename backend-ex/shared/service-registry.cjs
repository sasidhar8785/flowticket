'use strict';

/**
 * Single source of truth for FlowTicket service names, entry points and ports.
 *
 * Consumed by:
 *   - api-gateway-direct.js          (proxy targets, via serviceUrl())
 *   - ecosystem.config.cjs           (PM2)
 *   - scripts/dev-all.js             (local launcher: `npm run dev:all`)
 *   - scripts/run-service.js         (single service: `npm run dev:service -- ticket-service`)
 *   - scripts/health-check.sh / docs (port table)
 *
 * docker-compose.yml is plain YAML and cannot import this file, so it repeats the
 * ports below. `node scripts/check-config.js` verifies that compose, PM2 and this
 * registry agree (run it in CI).
 *
 * Service URL resolution (serviceUrl):
 *   1. <KEY>_SERVICE_URL            e.g. AUTH_SERVICE_URL=http://auth-service:3001   (explicit override)
 *   2. SERVICE_DISCOVERY=dns        http://<service-name>:<port>  (Docker Compose / Kubernetes DNS)
 *   3. http://<SERVICE_HOST || localhost>:<port>                                     (local dev)
 *
 * Port resolution (servicePort): the service's own env var(s) (see `portEnv`) or the default below.
 */

const SERVICES = [
  // key            name                         entry                                                    port  portEnv (besides PORT)         mem(MB) heap(MB)
  ['gateway',       'api-gateway',               'api-gateway-direct.js',                                 3080, ['API_GATEWAY_PORT'],            500, 512],
  ['auth',          'auth-service',              'microservices/auth-service/server.js',                  3001, ['AUTH_SERVICE_PORT'],           300],
  ['ticket',        'ticket-service',            'microservices/ticket-service/server.js',                3002, ['TICKET_SERVICE_PORT'],         400],
  ['analytics',     'analytics-service',         'microservices/analytics-service/server.js',             3003, ['ANALYTICS_SERVICE_PORT'],      500],
  ['user',          'user-service',              'microservices/user-service/server.js',                  3004, ['USER_SERVICE_PORT'],           300],
  ['tenant',        'tenant-service',            'microservices/tenant-service/server.js',                3005, ['TENANT_SERVICE_PORT'],         300],
  ['workflow',      'workflow-service',          'microservices/workflow-service/server.js',              3006, ['WORKFLOW_SERVICE_PORT'],       300],
  ['reports',       'reports-service',           'microservices/reports-service/server.js',      3007, ['REPORTS_SERVICE_PORT'],        300],
  ['kb',            'knowledge-base-service',    'microservices/knowledge-base-service/server.js',        3008, ['KB_SERVICE_PORT'],             300],
  ['notification',  'notification-service',      'microservices/notification-service/server.js',          3009, ['NOTIFICATION_SERVICE_PORT'],   400],
  ['files',         'files-service',             'microservices/files-service/server.js',                 3010, ['FILES_SERVICE_PORT'],          300],
  ['configuration', 'configuration-service',     'microservices/configuration-service/server.js',         3011, [],                              300],
  ['cmdb',          'cmdb-service',              'microservices/cmdb-service/server.js',                  3012, [],                              300],
  ['cloud-monitoring', 'cloud-monitoring-service', 'microservices/cloud-monitoring-service/server.cjs',  3013, [],                              300],
  ['api-security',  'api-security-service',      'microservices/api-security/server.js',                  3014, [],                              400, 512],
  ['docs',          'docs-engine',               'microservices/docs-engine/server.js',                   3015, [],                              300, 512],
  ['sla',           'sla-service',               'microservices/sla-service/server.cjs',                  3016, [],                              300],
  ['ai-assistant',  'ai-assistant',              'microservices/ai-assistant/server.js',                  3017, [],                              600, 768],
  ['integration',   'integration-engine',        'microservices/integration-engine/server.js',            3018, [],                              400, 512],
  ['search',        'search-service',            'microservices/search-service/server.js',                3019, [],                              300],
  ['board',         'board-service',             'microservices/board-service/server.js',                 3020, [],                              300],
  ['websocket',     'websocket-service',         'microservices/websocket-service/server.js',             3021, ['WEBSOCKET_PORT'],              300],
  ['sso',           'sso-service',               'microservices/sso-service/server.js',                   3030, ['SSO_SERVICE_PORT'],            300],
  ['ai-enhanced',   'ai-enhanced-service',       'microservices/ai-enhanced-service/server.js',           3031, ['AI_SERVICE_PORT'],             500, 512],
  ['advanced-analytics', 'advanced-analytics-service', 'microservices/advanced-analytics-service/server.js', 3032, ['ADVANCED_ANALYTICS_PORT'], 600, 768],
  ['security-hardening', 'security-hardening-service', 'microservices/security-hardening-service/server.js', 3033, ['SECURITY_SERVICE_PORT'],    400],
  ['performance',   'performance-optimization-service', 'microservices/performance-optimization-service/server.js', 3034, ['PERFORMANCE_SERVICE_PORT'], 800, 1024],
  ['ioc',           'intelligent-ops-center',    'microservices/intelligent-ops-center/server.js',        3040, ['IOC_PORT'],                    500, 512],
  ['zero-trust',    'zero-trust-gateway',        'microservices/zero-trust-gateway/server.js',            3041, ['ZERO_TRUST_PORT'],             400],
  ['agent-assignment', 'agent-assignment-service', 'microservices/agent-assignment-service/server.js',   3042, [],                              300],
  ['mcp',           'mcp-service',               'microservices/mcp-service/server.js',                   3043, ['MCP_SERVICE_PORT'],            300],
].map(([key, name, entry, port, portEnv, memoryMb, heapMb]) => ({
  key,
  name,
  entry,
  port,
  portEnv,
  memoryMb,
  heapMb: heapMb || null,
  urlEnv: `${key.toUpperCase().replace(/-/g, '_')}_SERVICE_URL`,
}));

const byKey = new Map(SERVICES.map((s) => [s.key, s]));
const byName = new Map(SERVICES.map((s) => [s.name, s]));

function getService(keyOrName) {
  const svc = byKey.get(keyOrName) || byName.get(keyOrName);
  if (!svc) throw new Error(`Unknown service "${keyOrName}". Known: ${SERVICES.map((s) => s.name).join(', ')}`);
  return svc;
}

/** Port a service listens on (its own env var wins, then the registry default). */
function servicePort(keyOrName, env = process.env) {
  const svc = getService(keyOrName);
  for (const name of svc.portEnv) {
    if (env[name]) return parseInt(env[name], 10);
  }
  return svc.port;
}

/** Base URL (no trailing slash) other services / the gateway use to reach a service. */
function serviceUrl(keyOrName, env = process.env) {
  const svc = getService(keyOrName);
  if (env[svc.urlEnv]) return env[svc.urlEnv].replace(/\/+$/, '');
  if (env.SERVICE_DISCOVERY === 'dns') return `http://${svc.name}:${svc.port}`;
  return `http://${env.SERVICE_HOST || 'localhost'}:${svc.port}`;
}

module.exports = { SERVICES, getService, servicePort, serviceUrl };
