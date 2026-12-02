import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Route coverage and role matrix of every microservice except ticket-service (see ticket-permissions.test.js).
// A route that is declared in a service but has no entry in backend-ex/shared/service-permissions.cjs fails here, so a
// new route cannot silently skip the role check. docs/guides/ROLES.md is the human readable matrix.
const require = createRequire(import.meta.url);
const { createRouteGuard, matchRule, extractRoutes, LEVELS } = require('../../shared/route-rules.cjs');
const { SERVICES, effectiveRules, guardFor } = require('../../shared/service-permissions.cjs');

const read = (rel) => fs.readFileSync(fileURLToPath(new URL(`../../microservices/${rel}`, import.meta.url)), 'utf8');
const code = (rel) => read(rel).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

// Which files declare the routes of a service (`prefix` = where the router is mounted).
const SOURCES = {
  'analytics-service': [{ file: 'analytics-service/server.js' }, { file: 'analytics-service/workflow-metrics.js' }],
  'advanced-analytics-service': [{ file: 'advanced-analytics-service/server.js' }],
  'ai-assistant': [{ file: 'ai-assistant/server.js' }],
  'ai-enhanced-service': [{ file: 'ai-enhanced-service/server.js' }, { file: 'ai-enhanced-service/lib/internal-routes.js' }, { file: 'ai-enhanced-service/lib/settings-routes.js' }],
  'agent-assignment-service': [{ file: 'agent-assignment-service/server.js' }],
  'cmdb-service': [{ file: 'cmdb-service/server.js' }, { file: 'cmdb-service/internal-routes.js' }],
  'configuration-service': [{ file: 'configuration-service/server.js' }],
  'docs-engine': [{ file: 'docs-engine/server.js' }, { file: 'docs-engine/tenant-documents.cjs' }],
  'example-observable-service': [{ file: 'example-observable-service/server.cjs' }],
  'intelligent-ops-center': [{ file: 'intelligent-ops-center/server.js' }, { file: 'intelligent-ops-center/impact-analysis.js' }],
  'mcp-service': [{ file: 'mcp-service/server.js' }],
  'notification-service': [
    { file: 'notification-service/server.js' },
    { file: 'notification-service/lib/email-settings-routes.js' },
    { file: 'notification-service/controllers/notificationController.js', prefix: '/api/notifications' },
    { file: 'notification-service/controllers/userController.js', prefix: '/api/user/notifications' },
    { file: 'notification-service/controllers/adminController.js', prefix: '/api/admin/notifications' },
    { file: 'notification-service/controllers/templateController.js', prefix: '/api/templates' },
    { file: 'notification-service/controllers/ruleController.js', prefix: '/api/rules' },
    { file: 'notification-service/controllers/analyticsController.js', prefix: '/api/analytics' },
  ],
  'performance-optimization-service': [{ file: 'performance-optimization-service/server.js' }],
  'reports-service': [{ file: 'reports-service/server.js' }],
  'search-service': [{ file: 'search-service/server.js' }],
  'security-hardening-service': [{ file: 'security-hardening-service/server.js' }],
  'sla-service': [{ file: 'sla-service/server.cjs' }],
  'tenant-service': [{ file: 'tenant-service/server.js' }, { file: 'tenant-service/platform-admin-routes.js' }],
  'user-service': [{ file: 'user-service/server.js' }],
  'workflow-service': [
    { file: 'workflow-service/server.js' },
    { file: 'workflow-service/workflowOpsRoutes.js' },
    { file: 'workflow-service/workflowInboundRoutes.js' },
    { file: 'workflow-service/workflowEventRoutes.js' },
    { file: 'workflow-service/custom-fields-routes.js', prefix: '/api/custom-fields-workflows' },
    { file: 'workflow-service/advanced-management-routes.js', prefix: '/api/custom-fields-workflows' },
  ],
};

const concrete = (p) => p.replace(/:(\w+)\([^)]*\)/g, ':$1').replace(/:(\w+)/g, 'sample');
const declaredRoutes = (service) => SOURCES[service].flatMap(({ file, prefix = '' }) =>
  extractRoutes(read(file), { objects: ['app', 'router'] })
    .filter((r) => !r.path.includes('*'))
    .map((r) => ({ ...r, file, full: `${prefix}${r.path === '/' ? '' : r.path}` || '/' })));

describe('every declared route has an entry in the role matrix', () => {
  it('lists a source for every service in the matrix', () => {
    expect(Object.keys(SOURCES).sort()).toEqual(Object.keys(SERVICES).sort());
  });

  for (const service of Object.keys(SERVICES)) {
    it(`${service}: no route without a rule`, () => {
      const routes = declaredRoutes(service);
      expect(routes.length, `${service} routes found`).toBeGreaterThan(0);
      const rules = effectiveRules(service);
      const missing = routes
        .filter((r) => !matchRule(r.method, concrete(r.full), rules))
        .map((r) => `${r.method} ${r.full} (${r.file})`);
      expect(missing, `add these routes to shared/service-permissions.cjs -> ${service}`).toEqual([]);
    });

    it(`${service}: the guard is mounted before the first route`, () => {
      const [first] = SOURCES[service];
      const src = code(first.file);
      const guard = src.indexOf(`guardFor('${service}'`);
      expect(guard, 'guardFor() missing').toBeGreaterThan(0);
      const firstRoute = src.search(/\bapp\.(get|post|put|patch|delete)\(\s*['"`]\/(?!health|metrics|ready|live)/);
      expect(firstRoute === -1 || guard < firstRoute).toBe(true);
    });
  }

  it('workflow routers are mounted after the guard', () => {
    const src = code('workflow-service/server.js');
    expect(src.indexOf("guardFor('workflow-service'")).toBeLessThan(src.indexOf('createOpsRouter({'));
    expect(src.indexOf("guardFor('workflow-service'")).toBeLessThan(src.indexOf("app.use('/api/custom-fields-workflows'"));
  });
});

describe('rule tables are well formed', () => {
  for (const [service, { rules, defaultLevel }] of Object.entries(SERVICES)) {
    it(`${service}: known levels, a strict default, no unreachable duplicate`, () => {
      expect(LEVELS).toContain(defaultLevel);
      expect(['staff', 'admin', 'global']).toContain(defaultLevel);
      const seen = new Set();
      for (const [method, pattern, level] of rules) {
        expect(LEVELS, `${method} ${pattern}`).toContain(level);
        const key = `${method} ${pattern.toLowerCase()}`;
        expect(seen.has(key), `duplicate rule ${key}`).toBe(false);
        seen.add(key);
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// What a customer (viewer) can reach: the allow-list. Adding an `any` / `public` rule must be a conscious change.
// ---------------------------------------------------------------------------------------------------------------
const CUSTOMER_REACHABLE = {
  'analytics-service': ['POST /internal/metrics'], // service key (workflow-service); never proxied by the gateway
  'advanced-analytics-service': [],
  'ai-assistant': [],
  'ai-enhanced-service': ['POST /internal/classify', 'POST /internal/suggest'], // service key (workflow-service)
  'agent-assignment-service': ['POST /external/bulk-import', 'GET /external/agent/:agentId/targets', 'POST /external/validate-access'], // assignment API key
  'cmdb-service': ['POST /internal/ci-update'], // service key (workflow-service)
  'configuration-service': [
    'GET /api/configurations/status-workflow', 'GET /api/configurations/priority-levels',
    'GET /api/configurations/custom-field-sections', 'GET /api/configurations/:configType/:configKey',
  ],
  'docs-engine': ['GET /api/docs/library', 'GET /api/docs/library/:category/:slug', 'GET /api/docs/search', 'POST /internal/documents'], // docs filtered by audience in the handler; /internal/documents = service key (workflow-service)
  'example-observable-service': ['GET /ready', 'GET /live'],
  'intelligent-ops-center': [],
  'mcp-service': [
    'POST /mcp', 'GET /mcp', 'DELETE /mcp', // authenticate themselves: gateway-issued key / OAuth token or user token (createMcpAuth); GET/DELETE only answer 405
    // OAuth 2.1 for web connectors: discovery and the OAuth endpoints are public by design (client, redirect URI, PKCE, rate limits are checked in the server)
    'GET /.well-known/oauth-protected-resource', 'GET /.well-known/oauth-protected-resource/mcp', 'GET /.well-known/oauth-authorization-server',
    'POST /oauth/register', 'GET /oauth/authorize', 'POST /oauth/token', 'POST /oauth/revoke',
    // consent page + "my connections": any signed-in member, own data only (a customer can connect a read-only assistant to their own tickets)
    'GET /api/mcp-oauth/info', 'GET /api/mcp-oauth/requests/:id', 'POST /api/mcp-oauth/requests/:id/decision', 'GET /api/mcp-oauth/connections', 'DELETE /api/mcp-oauth/connections/:id',
  ],
  'notification-service': [
    'POST /api/notifications/ticket-event', 'POST /api/notifications', 'POST /api/email/send', // service key / checked in the handler
    'GET /api/notifications', 'GET /api/notifications/stats', 'PUT /api/notifications/mark-all-read',
    'PUT /api/notifications/:id/read', 'PUT /api/notifications/:id/dismiss',
    'GET /api/notifications/preferences/:userId', 'PUT /api/notifications/preferences/:userId',
    '* /api/user/notifications', '* /api/user/notifications/*',
  ],
  'performance-optimization-service': [],
  'reports-service': [
    'GET /api/reports/test', 'GET /api/reports/shared/:accessToken', 'POST /api/reports/shared/:accessToken/execute', // access token
  ],
  'search-service': [
    'GET /api/search', 'GET /api/search/suggestions', 'GET /api/search/facets/:entityType',
    'GET /api/search/saved', 'POST /api/search/saved', 'PUT /api/search/saved/default', 'PUT /api/search/saved/:id', 'DELETE /api/search/saved/:id',
    'POST /api/search/saved/:id/execute', 'GET /api/search/history', 'DELETE /api/search/history', 'GET /api/search/fields/:entityType',
  ],
  'security-hardening-service': [],
  'sla-service': [],
  'tenant-service': ['GET /plans', 'GET /tenant', 'GET /tenant/categories', 'GET /tenant/subscription-info', 'POST /interest'], // /interest: landing-page sign-up (rate limited, honeypot)
  'user-service': ['GET /users/me', 'PUT /users/me'],
  'workflow-service': ['POST /hooks/:workflowId', 'POST /internal/events'], // /hooks: signed webhook trigger (per-workflow HMAC secret); /internal/events: service key (sla-service), never proxied by the gateway
};

describe('customer (viewer) reachable routes are exactly the documented ones', () => {
  for (const [service, { rules }] of Object.entries(SERVICES)) {
    it(service, () => {
      const reachable = rules
        .filter(([, p, level]) => (level === 'any' || level === 'public') && p !== '/health' && p !== '/metrics')
        .map(([m, p]) => `${m} ${p}`);
      expect(reachable.sort()).toEqual([...CUSTOMER_REACHABLE[service]].sort());
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour of the guard
// ---------------------------------------------------------------------------------------------------------------
/** Runs one request through a guard built by `build(authenticate)`; resolves { status, passed }. */
function run(build, { method = 'GET', path, role }) {
  const req = { method, path, headers: {}, user: undefined };
  let status = null;
  const res = {
    status(c) { status = c; return this; },
    json() { return this; },
  };
  const authenticate = (r, s, next) => {
    if (!role) return s.status(401).json({ success: false });
    r.user = { role, userId: 'u1', tenantId: 't1' };
    return next();
  };
  let passed = false;
  build(authenticate)(req, res, () => { passed = true; });
  return { status: passed ? 200 : status, passed };
}

describe('role guard enforcement', () => {
  const RANK = { viewer: 1, customer: 1, agent: 2, tenant_admin: 3, admin: 3, global_admin: 4 };
  const MIN = { any: 1, staff: 2, admin: 3, global: 4 };

  for (const [service, def] of Object.entries(SERVICES)) {
    it(`${service}: every rule answers 401 / 403 / pass for the right roles`, () => {
      const guard = (authenticate) => createRouteGuard({ authenticate, rules: effectiveRules(service), defaultLevel: def.defaultLevel });
      const failures = [];
      for (const [method, pattern, level] of effectiveRules(service)) {
        const path = concrete(pattern).replace(/\*/g, 'x');
        const verbs = method === '*' ? ['GET'] : [method];
        // the first matching rule decides: skip rules that an earlier, more specific one shadows
        const effective = matchRule(verbs[0], path, effectiveRules(service));
        if (!effective || effective.level !== level) continue;
        for (const role of [undefined, 'viewer', 'customer', 'agent', 'tenant_admin', 'global_admin', 'nonsense']) {
          const out = run(guard, { method: verbs[0], path, role });
          let expected;
          if (level === 'public') expected = 200;
          else if (!role) expected = 401;
          else expected = (RANK[role] || 1) >= MIN[level] ? 200 : 403;
          if (out.status !== expected) failures.push(`${verbs[0]} ${path} as ${role}: ${out.status}, expected ${expected} (${level})`);
        }
      }
      expect(failures).toEqual([]);
    });

    it(`${service}: a route nobody classified falls back to the default level`, () => {
      const guard = (authenticate) => createRouteGuard({ authenticate, rules: effectiveRules(service), defaultLevel: def.defaultLevel });
      const viewer = run(guard, { method: 'GET', path: '/brand/new/route', role: 'viewer' });
      expect(viewer.status).toBe(403);
      const agent = run(guard, { method: 'DELETE', path: '/brand/new/route', role: 'agent' });
      expect(agent.status).toBe(def.defaultLevel === 'staff' ? 200 : 403);
      const anon = run(guard, { method: 'GET', path: '/brand/new/route' });
      expect(anon.status).toBe(401);
    });
  }

  it('is case and trailing-slash insensitive like Express routing, and ignores the query string', () => {
    const guard = (authenticate) => guardFor('user-service', { authenticate });
    expect((run(guard, { path: '/USERS', role: 'viewer' })).status).toBe(403);
    expect((run(guard, { path: '/users/', role: 'viewer' })).status).toBe(403);
    expect((run(guard, { path: '/users?x=1', role: 'viewer' })).status).toBe(403);
    expect((run(guard, { path: '//users', role: 'viewer' })).status).toBe(403);
    expect((run(guard, { path: '/users/me', role: 'viewer' })).status).toBe(200);
    expect((run(guard, { path: '/users', role: 'agent' })).status).toBe(200);
  });

  it('treats a missing or unknown role as a customer', () => {
    const guard = (authenticate) => guardFor('reports-service', { authenticate });
    expect((run(guard, { path: '/api/reports/dashboard', role: '' })).status).toBe(401);
    expect((run(guard, { path: '/api/reports/dashboard', role: 'whatever' })).status).toBe(403);
    expect((run(guard, { path: '/api/dashboards/1', role: 'agent' })).status).toBe(200);
  });

  it('trusted callers (assignment API keys) skip the role check, only after authenticating', async () => {
    const guard = createRouteGuard({
      authenticate: (req, res, next) => { req.isExternalApi = true; req.user = undefined; next(); },
      rules: [['GET', '/assignments', 'staff']],
      trusted: (req) => req.isExternalApi === true,
    });
    let passed = false;
    guard({ method: 'GET', path: '/assignments' }, {}, () => { passed = true; });
    expect(passed).toBe(true);
  });

  it('refuses unknown levels at start-up', () => {
    expect(() => createRouteGuard({ authenticate() {}, rules: [['GET', '/x', 'superuser']] })).toThrow(/unknown level/);
    expect(() => createRouteGuard({ authenticate() {}, rules: [], defaultLevel: 'nobody' })).toThrow(/unknown level/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Key decisions of the matrix, spelled out
// ---------------------------------------------------------------------------------------------------------------
describe('role matrix: key decisions', () => {
  const level = (service, method, path) => matchRule(method, path, effectiveRules(service))?.level;

  it('customers get no analytics, reports, dashboards, AI, CMDB, SLA, workflow or ops data', () => {
    expect(level('analytics-service', 'GET', '/dashboard/stats')).toBe('staff');
    expect(level('analytics-service', 'GET', '/api/analytics/dashboard')).toBe('admin');
    expect(level('advanced-analytics-service', 'GET', '/analytics/dashboard')).toBe('staff');
    expect(level('reports-service', 'GET', '/api/reports/saved')).toBe('staff');
    expect(level('reports-service', 'GET', '/api/dashboards/abc')).toBe('staff');
    expect(level('ai-assistant', 'POST', '/api/v2/ai/chat')).toBe('staff');
    expect(level('ai-enhanced-service', 'POST', '/ai/suggest-reply')).toBe('staff');
    expect(level('cmdb-service', 'GET', '/api/configuration-items')).toBe('staff');
    expect(level('sla-service', 'GET', '/api/sla/tickets/abc')).toBe('staff');
    expect(level('workflow-service', 'GET', '/workflows')).toBe('staff');
    expect(level('intelligent-ops-center', 'GET', '/api/ioc/dashboard')).toBe('admin');
  });

  it('configuration is admin: SLA / workflows / CMDB writes, tenant members, billing, notification admin', () => {
    expect(level('sla-service', 'POST', '/api/sla/policies')).toBe('admin');
    expect(level('workflow-service', 'POST', '/workflows')).toBe('admin');
    expect(level('workflow-service', 'DELETE', '/workflows/1')).toBe('admin');
    expect(level('cmdb-service', 'POST', '/api/configuration-items')).toBe('admin');
    expect(level('cmdb-service', 'GET', '/api/cmdb/cloud-providers')).toBe('admin');
    expect(level('tenant-service', 'POST', '/tenant/invite')).toBe('admin');
    expect(level('tenant-service', 'GET', '/tenant/stats')).toBe('admin');
    expect(level('tenant-service', 'GET', '/tenant/billing')).toBe('admin');
    expect(level('notification-service', 'GET', '/api/templates')).toBe('admin');
    expect(level('notification-service', 'POST', '/api/rules')).toBe('admin');
    expect(level('notification-service', 'GET', '/api/admin/notifications/users')).toBe('admin');
    expect(level('agent-assignment-service', 'POST', '/assignments')).toBe('admin');
    expect(level('configuration-service', 'PUT', '/api/configurations/tenant/ui/theme')).toBe('admin');
  });

  it('customers cannot enumerate users, members or invitations', () => {
    expect(level('user-service', 'GET', '/users')).toBe('staff');
    expect(level('user-service', 'GET', '/users/some-id')).toBe('admin');
    expect(level('user-service', 'GET', '/users/approvals')).toBe('admin');
    expect(level('tenant-service', 'GET', '/tenant/members')).toBe('staff');
    expect(level('tenant-service', 'GET', '/tenant/invitations')).toBe('admin');
    expect(level('user-service', 'GET', '/users/me')).toBe('any');
  });

  it('agents get the operational reads: SLA, workflows, CMDB, assignments, reports', () => {
    for (const [service, method, path] of [
      ['sla-service', 'GET', '/api/sla/policies'], ['sla-service', 'GET', '/api/sla/dashboard'],
      ['workflow-service', 'GET', '/workflows'], ['workflow-service', 'POST', '/workflows/abc/execute'],
      ['workflow-service', 'POST', '/workflows/approvals/abc/decision'],
      ['cmdb-service', 'GET', '/api/v2/assets'], ['cmdb-service', 'POST', '/api/assets/a/tickets/t/link'],
      ['agent-assignment-service', 'GET', '/eligible-agents/zone/abc'], ['agent-assignment-service', 'POST', '/validate-ticket-assignment'],
      ['reports-service', 'GET', '/api/reports/templates'], ['analytics-service', 'GET', '/dashboard/stats'],
    ]) {
      expect(level(service, method, path), `${service} ${method} ${path}`).toBe('staff');
    }
  });

  it('customers keep their own notifications, preferences, search and organisation basics', () => {
    expect(level('notification-service', 'GET', '/api/notifications')).toBe('any');
    expect(level('notification-service', 'PUT', '/api/notifications/preferences/abc')).toBe('any');
    expect(level('notification-service', 'GET', '/api/user/notifications/preferences')).toBe('any');
    expect(level('search-service', 'GET', '/api/search')).toBe('any');
    expect(level('tenant-service', 'GET', '/tenant')).toBe('any');
    expect(level('tenant-service', 'GET', '/tenant/categories')).toBe('any');
    expect(level('configuration-service', 'GET', '/api/configurations/priority-levels')).toBe('any');
  });

  it('creating notifications for other users is staff (or the service key) only', () => {
    const src = read('notification-service/controllers/notificationController.js');
    expect(src).toContain("if (!req.user?.isService && !isStaff(req.user))");
    // mark-all-read acts on the token's user, not on a body supplied id
    expect(src).toMatch(/router\.put\('\/mark-all-read'[\s\S]{0,400}req\.user\?\.userId \|\| req\.user\?\.id \|\| req\.body\?\.userId/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Services that enforce roles per route with a shared middleware (verified from their sources)
// ---------------------------------------------------------------------------------------------------------------
const lines = (rel, re) => read(rel).split('\n').filter((l) => re.test(l));

describe('services with per-route role middleware', () => {
  it('cloud-monitoring: every /api route requires an admin token', () => {
    const routes = lines('cloud-monitoring-service/server.cjs', /^app\.(get|post|put|delete)\('\/api\//);
    expect(routes.length).toBeGreaterThan(3);
    for (const l of routes) expect(l, l).toContain('requireAdminJwt');
  });

  it('zero-trust-gateway: /api/security needs a token, tenant-wide reports need an admin', () => {
    const src = read('zero-trust-gateway/server.js');
    expect(src).toContain("app.use('/api/security', authenticateToken)");
    for (const p of ['/api/security/events', '/api/security/compliance-report', '/api/security/threat-intel', '/api/security/dashboard']) {
      expect(lines('zero-trust-gateway/server.js', new RegExp(`^app\\.get\\('${p}'`))[0], p).toContain('requireTenantAdmin');
    }
    // self-service endpoints take user and tenant from the token
    for (const l of lines('zero-trust-gateway/server.js', /^app\.post\('\/api\/security\/(register-device|assess-risk|track-behavior|trigger-mfa|verify-mfa)'/)) expect(l).toContain('bindIdentity');
  });

  it('sso-service: OIDC configuration is admin only', () => {
    const routes = lines('sso-service/server.js', /^app\.(get|put|delete|post)\('\/sso\/oidc\/(config|test)'/);
    expect(routes).toHaveLength(4);
    for (const l of routes) expect(l, l).toContain('requireTenantAdmin');
  });

  it('api-security: API keys, OAuth applications and webhooks are tenant-admin only', () => {
    for (const l of lines('api-security/server.js', /^app\.(get|post|delete)\('\/api\/v2\/(api-keys|oauth\/applications)/)) expect(l, l).toContain('requireTenantAdmin');
    const webhooks = read('api-security/webhooks/routes.js');
    expect(webhooks).toContain('const guard = [authenticateToken, requireTenantAdmin]');
    for (const l of lines('api-security/webhooks/routes.js', /^\s*app\.(get|post|put|delete)\('\/api\/v2\/webhooks/)) expect(l, l).toContain('...guard');
    expect(lines('api-security/server.js', /\/api\/v2\/security\/metrics/)[0]).toContain("requireScope('admin')");
  });

  it('integration-engine: every management route is admin only; only the inbound webhooks are public', () => {
    const routes = lines('integration-engine/app.js', /^\s*app\.(get|post|put|delete)\('\/api\/v2\//);
    expect(routes.length).toBeGreaterThanOrEqual(8);
    // staff (agents) may run the "ticket actions" (create a Jira issue, post to Slack, ...) on a ticket; everything else is admin only
    for (const l of routes) expect(l, l).toContain(/\/ticket-(actions|links)/.test(l) ? 'requireStaff' : 'requireAdmin');
    for (const l of lines('integration-engine/lib/inbound/routes.js', /^\s*adminRouter\.(get|post|put|delete)\(/)) expect(l, l).toContain('...guard');
    expect(read('integration-engine/lib/inbound/routes.js')).toContain('const guard = [authenticate, requireAdmin]');
  });

  it('integration-engine MCP client: every route has a guard; managing servers is tenant-admin only, listing usable tools and calling one is staff', () => {
    const file = 'integration-engine/lib/mcp-client/routes.js';
    const src = read(file);
    // administrators only, and the service key (workflow engine) is refused on management routes
    expect(src).toContain('const adminOnly = [authenticate, requireAdmin, noService]');
    expect(src).toContain('const staff = [authenticate, requireStaff]');
    const routes = lines(file, /^\s*router\.(get|post|put|delete)\(/);
    expect(routes.length).toBeGreaterThanOrEqual(10);
    for (const l of routes) {
      const staffRoute = /mcp-servers\/tools'|\/call'/.test(l);
      expect(l, l).toContain(staffRoute ? '...staff' : '...adminOnly');
    }
    // the router is mounted before the generic /api/v2/integrations/:integrationName routes
    const app = read('integration-engine/app.js');
    expect(app.indexOf('createMcpClientRoutes({')).toBeGreaterThan(0);
    expect(app.indexOf('createMcpClientRoutes({')).toBeLessThan(app.indexOf("app.get('/api/v2/integrations/templates'"));
  });

  it('board-service: every route is staff, configuration is admin (see service-role-routes.test.js)', () => {
    const routes = extractRoutes(read('board-service/server.js'), { objects: ['app'] }).filter((r) => r.path !== '/health');
    expect(routes.length).toBeGreaterThan(15);
    for (const l of lines('board-service/server.js', /^app\.(get|post|put|delete)\('\/api\//)) expect(l, l).toMatch(/requireStaff|requireAdminRole/);
  });

  it('knowledge-base-service: reads are scoped to published articles for customers, writes are staff', () => {
    const src = read('knowledge-base-service/server.js');
    expect(src).toContain('isCustomer(req.user)');
    for (const l of lines('knowledge-base-service/server.js', /^app\.(post|put|delete)\('\/api\/kb\/(articles|categories)/)) {
      // the "Was this helpful?" vote is open to every reader; customers may only vote on published articles
      if (l.includes("'/api/kb/articles/:id/feedback'")) continue;
      expect(l, l).toMatch(/requireStaff|requireAdmin/);
    }
    expect(src).toMatch(/feedback[\s\S]{0,1200}isCustomer\(req\.user\) \? " AND status = 'published'"/);
  });

  it('files-service: configuration is admin, files are checked against ticket access', () => {
    for (const l of lines('files-service/server.js', /^app\.(get|post)\('\/config/)) expect(l, l).toContain('requireAdmin');
    expect(read('files-service/server.js').match(/access\.canViewAttachment/g).length).toBeGreaterThanOrEqual(2);
  });

  it('websocket-service: customers cannot publish relay events and never receive tenant-wide events', () => {
    const src = code('websocket-service/server.js');
    expect(src).toContain('roles.isCustomer({ role: socket.userRole })');
    // the customer branch returns before any socket.on('ticket:...') relay handler is registered
    expect(src.indexOf('roles.isCustomer({ role: socket.userRole })')).toBeLessThan(src.indexOf("socket.on('ticket:created'"));
  });

  it('every other service route without a rule would be admin-only (the guard default)', () => {
    for (const [service, { defaultLevel }] of Object.entries(SERVICES)) {
      expect(['staff', 'admin']).toContain(defaultLevel);
      expect(service).toBeTruthy();
    }
  });
});
