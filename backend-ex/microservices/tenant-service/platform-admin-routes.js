/**
 * Platform administration routes of the tenant-service (global administrators unless noted):
 *
 *   GET  /tenant/platform-settings            the Quick settings (maintenance / debug / e-mail / auto-approve)
 *   PUT  /tenant/platform-settings            partial update, audited
 *   GET  /tenant/system/migrations            applied vs pending database migrations
 *   GET  /tenant/setup-status                 what the organization has configured (tenant admins) - Settings hub
 *   GET  /tenant/admin/overview               Admin > Operations: totals, growth, plan distribution, activity, alerts
 *   GET  /tenant/admin/reports/tenants        per-tenant usage and ticket report (Enterprise tenants > Reports)
 *   GET  /tenant/admin/reports/tenants/:id    one tenant in detail
 *   PUT  /tenant/admin/tenants/:id/status     suspend / activate a tenant
 *
 * Every number comes from the database; nothing is estimated. Role levels live in shared/service-permissions.cjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCoreMetrics } from '../../shared/ticket-metrics.js';
import { PLATFORM_SETTING_DEFAULTS, PLATFORM_SETTING_KEYS, sanitizePlatformSetting } from '../../shared/platform-settings.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../database/migrations');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Plan of a tenant: its active subscription, else tenants.plan, else free.
const TENANT_PLAN_SQL = `COALESCE(
  (SELECT ts.plan_id FROM tenant_subscriptions ts WHERE ts.tenant_id = t.id AND ts.status = 'active' ORDER BY ts.created_at DESC LIMIT 1),
  NULLIF(t.plan, ''), NULLIF(t.subscription_plan, ''), 'free')`;

const num = (v) => Number(v) || 0;

export function listMigrationFiles(dir = MIGRATIONS_DIR) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  } catch {
    return null; // e.g. a container image without the SQL files
  }
}

export function registerPlatformAdminRoutes(app, { pool, authenticateToken, isGlobalAdmin, isTenantAdmin, serviceUrl, fetchImpl = fetch }) {
  const fail = (res, error, message) => {
    console.error(`TENANT admin: ${message}:`, error?.message || error);
    return res.status(500).json({ success: false, error: message });
  };
  const globalOnly = (req, res) => {
    if (isGlobalAdmin(req.user)) return true;
    res.status(403).json({ success: false, error: 'Platform administrators only' });
    return false;
  };

  async function readSettings() {
    const { rows } = await pool.query('SELECT setting_key, value, updated_at, updated_by FROM platform_settings');
    const out = {};
    for (const key of PLATFORM_SETTING_KEYS) out[key] = { ...PLATFORM_SETTING_DEFAULTS[key], updated_at: null };
    for (const row of rows) {
      if (PLATFORM_SETTING_KEYS.includes(row.setting_key)) {
        out[row.setting_key] = { ...PLATFORM_SETTING_DEFAULTS[row.setting_key], ...row.value, updated_at: row.updated_at };
      }
    }
    return out;
  }

  app.get('/tenant/platform-settings', authenticateToken, async (req, res) => {
    if (!globalOnly(req, res)) return;
    try {
      res.json({ success: true, data: await readSettings() });
    } catch (error) {
      fail(res, error, 'Failed to load platform settings');
    }
  });

  app.put('/tenant/platform-settings', authenticateToken, async (req, res) => {
    if (!globalOnly(req, res)) return;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const keys = Object.keys(body);
    if (keys.length === 0) return res.status(400).json({ success: false, error: 'Nothing to update' });
    const updates = [];
    for (const key of keys) {
      const checked = sanitizePlatformSetting(key, key === 'maintenance_mode' ? { ...body[key] } : body[key]);
      if (checked.error) return res.status(400).json({ success: false, error: checked.error });
      updates.push([key, checked.value]);
    }
    try {
      const before = await readSettings();
      for (const [key, value] of updates) {
        // a partial maintenance update (only "enabled") keeps the stored message
        const merged = key === 'maintenance_mode' && body[key].message === undefined
          ? { ...value, message: before.maintenance_mode.message }
          : value;
        await pool.query(
          `INSERT INTO platform_settings (setting_key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, NOW())
           ON CONFLICT (setting_key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
          [key, JSON.stringify(merged), req.user.id || null]
        );
      }
      try {
        await pool.query(
          `INSERT INTO audit_logs (tenant_id, user_id, action, resource_type, resource_id, old_values, new_values, ip_address, user_agent)
           VALUES ($1, $2, 'platform_setting_changed', 'platform_settings', $3, $4::jsonb, $5::jsonb, $6, $7)`,
          [req.user.tenantId || null, req.user.id || null, updates.map(([k]) => k).join(','),
            JSON.stringify(Object.fromEntries(updates.map(([k]) => [k, before[k]]))),
            JSON.stringify(Object.fromEntries(updates.map(([k, v]) => [k, v]))),
            req.ip || null, String(req.headers['user-agent'] || '').slice(0, 300)]
        );
      } catch (auditError) {
        console.warn('TENANT admin: platform setting audit entry failed:', auditError.message);
      }
      res.json({ success: true, data: await readSettings() });
    } catch (error) {
      fail(res, error, 'Failed to save platform settings');
    }
  });

  app.get('/tenant/system/migrations', authenticateToken, async (req, res) => {
    if (!globalOnly(req, res)) return;
    try {
      const { rows } = await pool.query('SELECT filename, applied_at FROM migration_history ORDER BY filename');
      const files = listMigrationFiles();
      const applied = new Set(rows.map((r) => r.filename));
      const pendingItems = files ? files.filter((f) => !applied.has(f)) : [];
      res.json({
        success: true,
        data: {
          applied: rows.length,
          pending: pendingItems.length,
          pendingKnown: files !== null,
          latest: rows.length ? rows[rows.length - 1].filename : null,
          items: rows.slice(-25).reverse(),
          pendingItems,
          command: 'npm run migrate (inside backend-ex)',
        },
      });
    } catch (error) {
      fail(res, error, 'Failed to read the migration history');
    }
  });

  app.get('/tenant/setup-status', authenticateToken, async (req, res) => {
    if (!isTenantAdmin(req.user)) return res.status(403).json({ success: false, error: 'Only admins can see the setup status' });
    const tenantId = (isGlobalAdmin(req.user) && UUID.test(String(req.headers['x-tenant-id'] || '').split(',')[0].trim()))
      ? String(req.headers['x-tenant-id']).split(',')[0].trim()
      : req.user.tenantId;
    const count = async (sql) => {
      try { return num((await pool.query(sql, [tenantId])).rows[0]?.n); } catch { return null; }
    };
    try {
      const [integrations, sla, workflows, sso, notifications, customFields, apiKeys, webhooks, inbound] = await Promise.all([
        count('SELECT COUNT(*)::int AS n FROM integration_settings WHERE tenant_id = $1'),
        count('SELECT COUNT(*)::int AS n FROM sla_policies WHERE tenant_id = $1 AND is_active = true'),
        count("SELECT COUNT(*)::int AS n FROM workflows WHERE tenant_id = $1 AND COALESCE(is_active, true) = true"),
        count('SELECT COUNT(*)::int AS n FROM tenant_sso_configs WHERE tenant_id = $1 AND enabled = true'),
        count('SELECT COUNT(*)::int AS n FROM notification_settings WHERE tenant_id = $1'),
        count('SELECT COUNT(*)::int AS n FROM custom_fields WHERE tenant_id = $1 AND COALESCE(is_active, true) = true'),
        count('SELECT COUNT(*)::int AS n FROM api_keys WHERE tenant_id = $1 AND COALESCE(is_active, true) = true'),
        count('SELECT COUNT(*)::int AS n FROM tenant_webhooks WHERE tenant_id = $1'),
        count('SELECT COUNT(*)::int AS n FROM inbound_channels WHERE tenant_id = $1 AND COALESCE(is_active, true) = true'),
      ]);

      // E-mail delivery is configured on the notification-service (SMTP / SendGrid); ask it.
      let email = { configured: false, detail: "Couldn't check the notification service" };
      try {
        const response = await fetchImpl(`${serviceUrl('notification')}/api/email/status`, {
          headers: { Authorization: req.headers.authorization || '' },
          signal: AbortSignal.timeout(2500),
        });
        const body = await response.json();
        const d = body?.data || {};
        const configured = Boolean(d.configured ?? d.email?.configured ?? d.emailService?.configured);
        const provider = d.provider || d.email?.provider || d.emailService?.provider;
        email = {
          configured,
          detail: configured ? `Delivery through ${provider || 'the configured provider'}` : 'Set SMTP_HOST or SENDGRID_API_KEY on the notification service',
        };
      } catch { /* keep the "couldn't check" answer */ }

      const known = (n) => n !== null;
      const items = [
        { key: 'email', label: 'E-mail delivery', configured: email.configured, detail: email.detail, path: '/settings/email-templates' },
        { key: 'sso', label: 'Single sign-on', configured: (sso || 0) > 0, count: sso ?? undefined, detail: (sso || 0) > 0 ? 'OpenID Connect provider enabled' : 'No identity provider connected', path: '/settings/security' },
        { key: 'integrations', label: 'Integrations', configured: (integrations || 0) + (webhooks || 0) + (inbound || 0) > 0, count: (integrations || 0) + (webhooks || 0) + (inbound || 0), detail: `${integrations || 0} connected, ${webhooks || 0} webhooks, ${inbound || 0} inbound channels`, path: '/settings/integrations' },
        { key: 'sla', label: 'SLA policies', configured: (sla || 0) > 0, count: sla ?? undefined, detail: (sla || 0) > 0 ? `${sla} active ${sla === 1 ? 'policy' : 'policies'}` : 'No SLA policy yet', path: '/sla' },
        { key: 'workflows', label: 'Workflows', configured: (workflows || 0) > 0, count: workflows ?? undefined, detail: (workflows || 0) > 0 ? `${workflows} active ${workflows === 1 ? 'workflow' : 'workflows'}` : 'No workflow yet', path: '/workflows' },
        { key: 'notifications', label: 'Notification rules', configured: (notifications || 0) > 0, count: notifications ?? undefined, detail: (notifications || 0) > 0 ? 'Organization notification settings saved' : 'Defaults in use', path: '/settings/organization-notifications' },
        { key: 'custom_fields', label: 'Custom fields', configured: (customFields || 0) > 0, count: customFields ?? undefined, detail: (customFields || 0) > 0 ? `${customFields} active ${customFields === 1 ? 'field' : 'fields'}` : 'No custom fields yet', path: '/settings/custom-fields' },
        { key: 'api_keys', label: 'API keys', configured: (apiKeys || 0) > 0, count: apiKeys ?? undefined, detail: (apiKeys || 0) > 0 ? `${apiKeys} active ${apiKeys === 1 ? 'key' : 'keys'}` : 'No API key created', path: '/settings/api-keys' },
      ].map((item) => (['sso', 'integrations', 'sla', 'workflows', 'notifications', 'custom_fields', 'api_keys'].includes(item.key) && !known(
        { sso, integrations, sla, workflows, notifications, custom_fields: customFields, api_keys: apiKeys }[item.key]
      ) ? { ...item, configured: false, detail: "Couldn't read this status" } : item));

      res.json({ success: true, data: { items, configured: items.filter((i) => i.configured).length, total: items.length } });
    } catch (error) {
      fail(res, error, 'Failed to compute the setup status');
    }
  });

  app.get('/tenant/admin/overview', authenticateToken, async (req, res) => {
    if (!globalOnly(req, res)) return;
    try {
      const [totals, growth, plans, activity, alerts, tenants] = await Promise.all([
        pool.query(`SELECT
            (SELECT COUNT(*)::int FROM tenants) AS tenants,
            (SELECT COUNT(*)::int FROM tenants WHERE is_active) AS active_tenants,
            (SELECT COUNT(*)::int FROM users) AS users,
            (SELECT COUNT(*)::int FROM tickets WHERE status::text <> 'deleted') AS tickets,
            (SELECT COUNT(*)::int FROM tickets WHERE status IN ('open','in_progress','waiting')) AS open_tickets,
            (SELECT COUNT(*)::int FROM tenants WHERE created_at >= date_trunc('month', NOW())) AS tenants_this_month,
            (SELECT COUNT(*)::int FROM users WHERE created_at >= date_trunc('month', NOW())) AS users_this_month,
            (SELECT COUNT(*)::int FROM tickets WHERE status::text <> 'deleted' AND created_at >= date_trunc('month', NOW())) AS tickets_this_month,
            (SELECT COUNT(*)::int FROM tickets WHERE status::text <> 'deleted' AND created_at >= date_trunc('month', NOW() - INTERVAL '1 month') AND created_at < date_trunc('month', NOW())) AS tickets_last_month`),
        pool.query(`WITH months AS (SELECT generate_series(date_trunc('month', NOW()) - INTERVAL '11 months', date_trunc('month', NOW()), INTERVAL '1 month') AS m)
          SELECT to_char(m, 'YYYY-MM') AS month,
            (SELECT COUNT(*)::int FROM tenants t WHERE t.created_at < m + INTERVAL '1 month') AS tenants,
            (SELECT COUNT(*)::int FROM users u WHERE u.created_at < m + INTERVAL '1 month') AS users
          FROM months ORDER BY m`),
        pool.query(`SELECT plan, COUNT(*)::int AS count FROM (SELECT ${TENANT_PLAN_SQL} AS plan FROM tenants t) p GROUP BY plan ORDER BY count DESC`),
        pool.query(`WITH months AS (SELECT generate_series(date_trunc('month', NOW()) - INTERVAL '11 months', date_trunc('month', NOW()), INTERVAL '1 month') AS m)
          SELECT to_char(m, 'YYYY-MM') AS month,
            (SELECT COUNT(*)::int FROM tickets t WHERE t.created_at >= m AND t.created_at < m + INTERVAL '1 month') AS created,
            (SELECT COUNT(*)::int FROM tickets t WHERE t.resolved_at >= m AND t.resolved_at < m + INTERVAL '1 month') AS resolved
          FROM months ORDER BY m`),
        pool.query(`
          (SELECT 'security_event' AS source, e.event_type AS title, e.risk_level AS severity,
                  COALESCE(e.details->>'reason', e.details->>'message', e.event_type) AS detail, t.name AS tenant_name, e.created_at AS at
             FROM security_events e LEFT JOIN tenants t ON t.id = e.tenant_id
            WHERE e.risk_level IN ('medium','high','critical') AND e.event_type NOT IN ('login_success','mfa_verified')
            ORDER BY e.created_at DESC LIMIT 10)
          UNION ALL
          (SELECT 'security_incident', i.incident_type, i.severity, COALESCE(i.description, i.incident_type) || ' (' || i.status || ')', t.name, i.created_at
             FROM security_incidents i LEFT JOIN tenants t ON t.id = i.tenant_id ORDER BY i.created_at DESC LIMIT 10)
          UNION ALL
          (SELECT 'quota', 'quota_' || q.limit_type, CASE WHEN q.percentage >= 100 THEN 'high' ELSE 'medium' END,
                  q.limit_type || ' usage reached ' || q.percentage || '%', t.name, q.created_at
             FROM quota_alerts q LEFT JOIN tenants t ON t.id = q.tenant_id ORDER BY q.created_at DESC LIMIT 10)
          ORDER BY at DESC LIMIT 12`).catch(() => ({ rows: [] })),
        pool.query(`SELECT t.id, t.name, t.domain, t.is_active, ${TENANT_PLAN_SQL} AS plan, t.created_at,
            (SELECT COUNT(*)::int FROM tenant_memberships m WHERE m.tenant_id = t.id) AS user_count,
            (SELECT COUNT(*)::int FROM tickets k WHERE k.tenant_id = t.id AND k.status::text <> 'deleted') AS ticket_count,
            (SELECT COUNT(*)::int FROM tickets k WHERE k.tenant_id = t.id AND k.status IN ('open','in_progress','waiting')) AS open_tickets,
            GREATEST((SELECT MAX(k.updated_at) FROM tickets k WHERE k.tenant_id = t.id),
                     (SELECT MAX(a.created_at) FROM audit_logs a WHERE a.tenant_id = t.id), t.updated_at) AS last_activity
          FROM tenants t ORDER BY t.created_at DESC`),
      ]);
      const row = totals.rows[0];
      res.json({
        success: true,
        data: {
          totals: {
            tenants: row.tenants, activeTenants: row.active_tenants, users: row.users, tickets: row.tickets, openTickets: row.open_tickets,
            tenantsThisMonth: row.tenants_this_month, usersThisMonth: row.users_this_month,
            ticketsThisMonth: row.tickets_this_month, ticketsLastMonth: row.tickets_last_month,
          },
          growth: growth.rows,
          planDistribution: plans.rows,
          monthlyActivity: activity.rows,
          recentAlerts: alerts.rows,
          tenants: tenants.rows.map((r) => ({
            id: r.id, name: r.name, domain: r.domain, active: r.is_active, plan: r.plan, createdAt: r.created_at,
            userCount: r.user_count, ticketCount: r.ticket_count, openTickets: r.open_tickets, lastActivity: r.last_activity,
          })),
          generatedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      fail(res, error, 'Failed to load the platform overview');
    }
  });

  const reportRowSql = `SELECT t.id, t.name, t.domain, t.is_active, ${TENANT_PLAN_SQL} AS plan, t.created_at,
      (SELECT COUNT(*)::int FROM tenant_memberships m WHERE m.tenant_id = t.id) AS users,
      (SELECT COUNT(*)::int FROM tickets k WHERE k.tenant_id = t.id AND k.status::text <> 'deleted') AS tickets_total,
      (SELECT COUNT(*)::int FROM tickets k WHERE k.tenant_id = t.id AND k.status IN ('open','in_progress','waiting')) AS tickets_open,
      (SELECT COUNT(*)::int FROM audit_logs a WHERE a.tenant_id = t.id AND a.created_at >= date_trunc('month', NOW())) AS activity_events_month,
      (SELECT sp.max_users FROM subscription_plans sp WHERE sp.id = ${TENANT_PLAN_SQL}) AS max_users,
      (SELECT sp.max_tickets_per_month FROM subscription_plans sp WHERE sp.id = ${TENANT_PLAN_SQL}) AS max_tickets_per_month,
      GREATEST((SELECT MAX(k.updated_at) FROM tickets k WHERE k.tenant_id = t.id), (SELECT MAX(a.created_at) FROM audit_logs a WHERE a.tenant_id = t.id), t.updated_at) AS last_activity
    FROM tenants t`;

  // The last-30-days figures are the shared core metrics (backend-ex/shared/ticket-metrics.js) of each tenant: tickets
  // created in the period, how many of them are resolved, their average resolution time and missed SLA targets. They
  // equal what that tenant sees on its own Dashboard, Analytics, Reports and SLA pages.
  const reportRow = (r, core) => ({
    id: r.id, name: r.name, domain: r.domain, active: r.is_active, plan: r.plan, createdAt: r.created_at,
    users: r.users, ticketsTotal: r.tickets_total, tickets30d: core.tickets.created, ticketsOpen: r.tickets_open,
    resolved30d: core.tickets.resolved, avgResolutionHours: core.resolution.avgHours,
    slaBreaches: core.sla.resolutionBreached, activityEventsMonth: r.activity_events_month,
    maxUsers: r.max_users, maxTicketsPerMonth: r.max_tickets_per_month, lastActivity: r.last_activity,
  });
  const withCore = (rows) => Promise.all(rows.map(async (r) => reportRow(r, await getCoreMetrics(pool, r.id, '30d'))));

  app.get('/tenant/admin/reports/tenants', authenticateToken, async (req, res) => {
    if (!globalOnly(req, res)) return;
    try {
      const { rows } = await pool.query(`${reportRowSql} ORDER BY t.name`);
      const tenants = (await withCore(rows)).sort((a, b) => b.tickets30d - a.tickets30d || a.name.localeCompare(b.name));
      res.json({ success: true, data: { generatedAt: new Date().toISOString(), tenants } });
    } catch (error) {
      fail(res, error, 'Failed to build the tenant report');
    }
  });

  app.get('/tenant/admin/reports/tenants/:id', authenticateToken, async (req, res) => {
    if (!globalOnly(req, res)) return;
    if (!UUID.test(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid tenant id' });
    try {
      const [summary, status, priority, monthly, roles] = await Promise.all([
        pool.query(`${reportRowSql} WHERE t.id = $1`, [req.params.id]),
        pool.query("SELECT status, COUNT(*)::int AS count FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' GROUP BY status ORDER BY count DESC", [req.params.id]),
        pool.query("SELECT priority, COUNT(*)::int AS count FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' GROUP BY priority ORDER BY count DESC", [req.params.id]),
        pool.query(`WITH months AS (SELECT generate_series(date_trunc('month', NOW()) - INTERVAL '5 months', date_trunc('month', NOW()), INTERVAL '1 month') AS m)
          SELECT to_char(m, 'YYYY-MM') AS month,
            (SELECT COUNT(*)::int FROM tickets t WHERE t.tenant_id = $1 AND t.created_at >= m AND t.created_at < m + INTERVAL '1 month') AS created,
            (SELECT COUNT(*)::int FROM tickets t WHERE t.tenant_id = $1 AND t.resolved_at >= m AND t.resolved_at < m + INTERVAL '1 month') AS resolved
          FROM months ORDER BY m`, [req.params.id]),
        pool.query('SELECT role, COUNT(*)::int AS count FROM tenant_memberships WHERE tenant_id = $1 GROUP BY role ORDER BY count DESC', [req.params.id]),
      ]);
      if (!summary.rows.length) return res.status(404).json({ success: false, error: 'Tenant not found' });
      res.json({
        success: true,
        data: { tenant: (await withCore([summary.rows[0]]))[0], byStatus: status.rows, byPriority: priority.rows, monthly: monthly.rows, membersByRole: roles.rows },
      });
    } catch (error) {
      fail(res, error, 'Failed to build the tenant report');
    }
  });

  app.put('/tenant/admin/tenants/:id/status', authenticateToken, async (req, res) => {
    if (!globalOnly(req, res)) return;
    if (!UUID.test(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid tenant id' });
    if (typeof req.body?.active !== 'boolean') return res.status(400).json({ success: false, error: '"active" must be true or false' });
    if (!req.body.active && req.params.id === req.user.tenantId) {
      return res.status(400).json({ success: false, error: "You can't suspend the organization you are signed in to" });
    }
    try {
      const { rows } = await pool.query('UPDATE tenants SET is_active = $1, updated_at = NOW() WHERE id = $2 RETURNING id, name, is_active', [req.body.active, req.params.id]);
      if (!rows.length) return res.status(404).json({ success: false, error: 'Tenant not found' });
      try {
        await pool.query(
          `INSERT INTO audit_logs (tenant_id, user_id, action, resource_type, resource_id, new_values, ip_address)
           VALUES ($1, $2, $3, 'tenant', $4, $5::jsonb, $6)`,
          [req.params.id, req.user.id || null, req.body.active ? 'tenant_activated' : 'tenant_suspended', req.params.id, JSON.stringify({ is_active: req.body.active }), req.ip || null]
        );
      } catch { /* the audit trail is best effort here */ }
      res.json({ success: true, data: rows[0] });
    } catch (error) {
      fail(res, error, 'Failed to change the tenant status');
    }
  });
}
