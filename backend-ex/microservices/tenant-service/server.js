import express from 'express';
import { createRequire } from 'module';
import { createDatabasePool, testConnection } from '../shared/database.js';
import crypto from 'crypto';
import { authenticateToken, isTenantAdmin, isGlobalAdmin } from '../shared/auth.js';
import roles from '../../shared/roles.cjs';
import uploadPolicy from '../../shared/upload-policy.cjs';
import servicePermissions from '../../shared/service-permissions.cjs';
import { requireFeature, FEATURES, checkFeatureAccess, incrementFeatureUsage, isPlanEnforcementEnabled } from '../../shared/feature-gating.js';
import { createPolicyStore, isIpAllowed, mergePolicy, normalizeIp, validateSecurityPatch } from '../../shared/security-policy.js';
import { getTwoFactorKey } from '../../shared/two-factor.js';
import { resolveTrustProxy } from '../../shared/trust-proxy.js';
import { startAuditRetentionJob } from '../../shared/audit-retention.js';
import { createMailer } from '../../shared/mailer.js';
import { parseListQuery, likePattern } from '../../shared/list-query.js';
import { registerPlatformAdminRoutes } from './platform-admin-routes.js';
import { registerInterestRoutes } from './interest-routes.js';
import {
  deliverInvitation,
  issueInvitation,
  listPendingInvitations,
  normalizeEmail as normalizeInviteEmail,
  reissueInvitation,
  revokeInvitation,
} from '../../shared/invitations.js';
import { createErrorHandler, uuidParams } from '../../shared/validate.js';
import { toCsv } from '../../shared/csv.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

console.log('🏢 Starting Tenant Service...');

const app = express();
const pool = createDatabasePool();
const mailer = createMailer();

// Test database connection
testConnection(pool);

// The gateway sets X-Forwarded-For; trusting it (from loopback / private peers) gives the real admin address for
// the IP-allowlist lock-out check below. Override with TENANT_TRUST_PROXY.
app.set('trust proxy', resolveTrustProxy(process.env.TENANT_TRUST_PROXY));

// Middleware
app.use(express.json({ limit: '600kb' })); // room for a small logo sent as a data URI
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'tenant-service');
app.use(metricsMiddleware);

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - TENANT: ${req.method} ${req.path}`);
  console.log('TENANT: Headers:', {
    'x-tenant-id': req.headers['x-tenant-id'],
    'authorization': req.headers.authorization ? 'Bearer ***' : 'none'
  });
  next();
});

// Helper function to get the tenant ID for the request (for global admins)
const getRequestTenantId = (req) => {
  // If user is global admin, use x-tenant-id header if provided, otherwise use user's tenant
  if (req.user && req.user.role === 'global_admin') {
    const headerTenantId = req.headers['x-tenant-id'];
    if (headerTenantId) {
      // Handle comma-separated tenant IDs - take the first valid UUID
      const tenantIds = headerTenantId.split(',').map(id => id.trim());
      const validTenantId = tenantIds.find(id => {
        // Basic UUID format validation
        return id && id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      });
      
      if (validTenantId) {
        console.log('TENANT: Global admin accessing tenant via header:', validTenantId);
        return validTenantId;
      } else {
        console.log('TENANT: Invalid tenant ID in header, using default:', req.user.tenantId);
        return req.user.tenantId;
      }
    }
    console.log('TENANT: Global admin using default tenant:', req.user.tenantId);
    return req.user.tenantId;
  }
  
  // For regular users, always use their assigned tenant
  console.log('TENANT: Regular user using assigned tenant:', req.user.tenantId);
  return req.user.tenantId;
};

// ---------------------------------------------------------------------------
// RBAC helpers
// ---------------------------------------------------------------------------
// The schema's role enum is global_admin | tenant_admin | agent | viewer. The API historically
// also accepted the aliases 'admin' (= tenant_admin) and 'customer' (= viewer); they are mapped
// here. 'global_admin' can never be granted through this API.
const ROLE_ALIASES = { admin: 'tenant_admin', customer: 'viewer' };
const ASSIGNABLE_ROLES = ['tenant_admin', 'agent', 'viewer'];
const normalizeAssignableRole = (role) => {
  const mapped = ROLE_ALIASES[role] || role;
  return ASSIGNABLE_ROLES.includes(mapped) ? mapped : null;
};

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('tenant-service', { authenticate: authenticateToken }));

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    service: 'Tenant Service',
    timestamp: new Date().toISOString()
  });
});

// GET /tenant/all - Get all tenants (Global Admin only)
app.get('/tenant/all', authenticateToken, async (req, res) => {
  try {
    // Only global admins can list all tenants
    if (req.user.role !== 'global_admin') {
      return res.status(403).json({
        success: false,
        error: 'Only global admins can list all tenants'
      });
    }

    const query = `
      SELECT 
        t.*,
        COUNT(tm.user_id) as member_count
      FROM tenants t
      LEFT JOIN tenant_memberships tm ON t.id = tm.tenant_id
      GROUP BY t.id
      ORDER BY t.created_at DESC
    `;

    const result = await pool.query(query);

    console.log(`✅ Global admin retrieved ${result.rows.length} tenants`);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching all tenants:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tenants'
    });
  }
});

// GET /tenant - Get current tenant information
app.get('/tenant', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;

    const query = `
      SELECT 
        t.*,
        COUNT(tm.user_id) as member_count
      FROM tenants t
      LEFT JOIN tenant_memberships tm ON t.id = tm.tenant_id
      WHERE t.id = $1
      GROUP BY t.id
    `;

    const result = await pool.query(query, [tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Tenant not found'
      });
    }

    console.log(`✅ Retrieved tenant ${tenantId} information`);

    // Customers only need the name / branding of their own organisation, not member counts or internal columns.
    const row = result.rows[0];
    res.json({
      success: true,
      data: roles.isStaff(req.user)
        ? row
        : { id: row.id, name: row.name, domain: row.domain, logo_url: row.logo_url, is_active: row.is_active }
    });
  } catch (error) {
    console.error('Error fetching tenant:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tenant information'
    });
  }
});

// POST /tenant - Create a tenant (global admins only).
// Body: { name, domain, support_email?, admin_email? }  (subdomain is accepted and ignored: tenants have no such column)
// Everything happens in one transaction. When admin_email is given, an invitation with the tenant_admin role
// is created for it (or, if that user already exists, the user is made tenant_admin of the new tenant).
const TENANT_DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const SIMPLE_EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

app.post('/tenant', authenticateToken, async (req, res) => {
  if (!isGlobalAdmin(req.user)) {
    return res.status(403).json({
      success: false,
      error: 'Only global admins can create tenants'
    });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const domain = typeof body.domain === 'string' ? body.domain.trim().toLowerCase() : '';
  const supportEmail = body.support_email === undefined || body.support_email === null || body.support_email === ''
    ? null
    : String(body.support_email).trim();
  const adminEmail = body.admin_email === undefined || body.admin_email === null || body.admin_email === ''
    ? null
    : String(body.admin_email).trim().toLowerCase();

  if (!name || name.length > 255) {
    return res.status(400).json({ success: false, error: 'name is required (max 255 characters)' });
  }
  if (!domain || domain.length > 255 || !TENANT_DOMAIN_PATTERN.test(domain)) {
    return res.status(400).json({ success: false, error: 'domain is required and must look like acme.com' });
  }
  if (supportEmail && (supportEmail.length > 255 || !SIMPLE_EMAIL_PATTERN.test(supportEmail))) {
    return res.status(400).json({ success: false, error: 'support_email is not a valid email address' });
  }
  if (adminEmail && (adminEmail.length > 255 || !SIMPLE_EMAIL_PATTERN.test(adminEmail))) {
    return res.status(400).json({ success: false, error: 'admin_email is not a valid email address' });
  }

  const actorId = req.user.userId || req.user.id || null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const taken = await client.query('SELECT 1 FROM tenants WHERE domain = $1 LIMIT 1', [domain]);
    if (taken.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, error: 'A tenant with this domain already exists' });
    }

    const created = await client.query(
      'INSERT INTO tenants (name, domain) VALUES ($1, $2) RETURNING *',
      [name, domain]
    );
    const tenant = created.rows[0];

    await client.query(
      'INSERT INTO tenant_settings (tenant_id, support_email) VALUES ($1, $2) ON CONFLICT (tenant_id) DO NOTHING',
      [tenant.id, supportEmail]
    );

    let initialAdmin = null;
    let pendingAdminInvite = null;
    if (adminEmail) {
      const existing = await client.query('SELECT id FROM users WHERE LOWER(email) = $1', [adminEmail]);
      if (existing.rows.length > 0) {
        await client.query(
          'INSERT INTO tenant_memberships (tenant_id, user_id, role, joined_at) VALUES ($1, $2, $3, NOW())',
          [tenant.id, existing.rows[0].id, 'tenant_admin']
        );
        initialAdmin = { email: adminEmail, role: 'tenant_admin', existing_user: true };
      } else {
        pendingAdminInvite = await issueInvitation(client, { tenantId: tenant.id, email: adminEmail, role: 'tenant_admin', invitedBy: actorId });
        initialAdmin = { email: adminEmail, role: 'tenant_admin', existing_user: false, invited: true };
      }
    }

    await client.query(
      `INSERT INTO tenant_audit_logs (tenant_id, user_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'create', 'tenant', $1, $3)`,
      [tenant.id, actorId, JSON.stringify({ name, domain, initial_admin: initialAdmin ? initialAdmin.email : null })]
    );

    await client.query('COMMIT');
    console.log(`✅ Tenant ${tenant.id} (${domain}) created by ${actorId}`);

    if (pendingAdminInvite) {
      // The invitation e-mail goes out after the commit. If e-mail is not configured the link is returned to this
      // (global admin) caller so it can be passed on by hand.
      const delivery = await deliverInvitation({
        db: pool, mailer, invitation: pendingAdminInvite.invitation, token: pendingAdminInvite.token,
        tenantName: name, inviterName: await inviterNameFor(actorId),
      }).catch(() => ({ status: 'send_failed' }));
      initialAdmin = { ...initialAdmin, invitation_id: pendingAdminInvite.invitation.id, delivery: summarizeDelivery(delivery) };
    }

    res.status(201).json({
      success: true,
      data: { ...tenant, support_email: supportEmail, initial_admin: initialAdmin }
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
    if (error?.code === '23505') {
      return res.status(409).json({ success: false, error: 'A tenant with this domain already exists' });
    }
    console.error('Error creating tenant:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to create tenant'
    });
  } finally {
    client.release();
  }
});

// PUT /tenant - Update tenant settings
const MAX_LOGO_URL_LENGTH = 400000; // about a 300 KB image as a data URI
function validateLogoUrl(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > MAX_LOGO_URL_LENGTH) return undefined;
  if (value.startsWith('data:')) {
    // the bytes must really be that image (no HTML / SVG / script behind an image type), within the size and pixel limits
    const checked = uploadPolicy.inspectImageDataUri(value);
    return checked.value === undefined ? undefined : checked.value;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? value : undefined;
  } catch {
    return undefined;
  }
}

app.put('/tenant', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const updates = req.body;

    // Only admins can update tenant settings
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can update tenant settings'
      });
    }

    // Build dynamic update query
    // is_active (suspend/reactivate a tenant) is a platform operation.
    // `settings` is MERGED into the stored object (a page that only knows some keys cannot wipe the others; a key
    // sent as null is removed). `logo_url` is an http(s) URL or a small data:image URI.
    const allowedFields = isGlobalAdmin(req.user)
      ? ['name', 'settings', 'logo_url', 'is_active']
      : ['name', 'settings', 'logo_url'];
    const updateFields = [];
    const values = [];
    let paramIndex = 1;

    for (const [field, rawValue] of Object.entries(updates)) {
      if (!allowedFields.includes(field) || rawValue === undefined) continue;
      let value = rawValue;
      if (field === 'name') {
        value = typeof rawValue === 'string' ? rawValue.trim() : '';
        if (value.length < 2 || value.length > 120) {
          return res.status(400).json({ success: false, error: 'Organization name must be 2 to 120 characters' });
        }
      }
      if (field === 'logo_url') {
        value = validateLogoUrl(rawValue);
        if (value === undefined) {
          return res.status(400).json({ success: false, error: `Logo must be an http(s) URL or a real PNG, JPEG, GIF or WebP image up to ${uploadPolicy.formatBytes(uploadPolicy.resolveLimits().logoMaxBytes)}` });
        }
      }
      if (field === 'settings') {
        if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
          return res.status(400).json({ success: false, error: 'settings must be an object' });
        }
        updateFields.push(`settings = jsonb_strip_nulls(COALESCE(settings, '{}'::jsonb) || $${paramIndex}::jsonb)`);
        values.push(JSON.stringify(rawValue));
        paramIndex++;
        continue;
      }
      updateFields.push(`${field} = $${paramIndex}`);
      values.push(value);
      paramIndex++;
    }

    if (updateFields.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No valid fields to update'
      });
    }

    updateFields.push(`updated_at = NOW()`);
    values.push(tenantId);

    const updateQuery = `
      UPDATE tenants 
      SET ${updateFields.join(', ')}
      WHERE id = $${paramIndex}
      RETURNING *
    `;

    const result = await pool.query(updateQuery, values);

    console.log(`✅ Updated tenant ${tenantId} settings`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error updating tenant:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update tenant'
    });
  }
});

// GET /tenant/categories - ticket categories for the caller's own organization (any signed-in role).
// The gateway maps /api/tenants/categories here; the new-ticket form uses it to fill the category list.
app.get('/tenant/categories', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT ticket_categories FROM tenant_settings WHERE tenant_id = $1', [req.user.tenantId]);
    const stored = result.rows[0]?.ticket_categories;
    const categories = Array.isArray(stored) && stored.length > 0 ? stored : ['General', 'Technical', 'Billing'];
    res.json({ success: true, data: categories });
  } catch (error) {
    console.error('Error fetching tenant categories:', error.message);
    res.status(500).json({ success: false, error: 'Failed to fetch ticket categories' });
  }
});

// PUT /tenant/categories - replace the ticket categories of the caller's organization (admins).
// Body: { categories: string[] }: 1 to 50 unique names of at most 60 characters.
app.put('/tenant/categories', authenticateToken, async (req, res) => {
  try {
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can change ticket categories' });
    }
    const input = req.body?.categories;
    if (!Array.isArray(input) || input.some((c) => typeof c !== 'string')) {
      return res.status(400).json({ success: false, error: 'categories must be an array of names' });
    }
    const categories = [];
    for (const raw of input) {
      const name = raw.trim().replace(/\s+/g, ' ');
      if (!name) continue;
      if (name.length > 60) {
        return res.status(400).json({ success: false, error: 'A category name can have at most 60 characters' });
      }
      if (!categories.some((c) => c.toLowerCase() === name.toLowerCase())) categories.push(name);
    }
    if (categories.length < 1 || categories.length > 50) {
      return res.status(400).json({ success: false, error: 'Keep between 1 and 50 categories' });
    }
    await pool.query(
      `INSERT INTO tenant_settings (tenant_id, ticket_categories)
       VALUES ($1, $2::text[])
       ON CONFLICT (tenant_id) DO UPDATE SET ticket_categories = EXCLUDED.ticket_categories, updated_at = NOW()`,
      [req.user.tenantId, categories]
    );
    res.json({ success: true, data: categories });
  } catch (error) {
    console.error('Error updating tenant categories:', error.message);
    res.status(500).json({ success: false, error: 'Failed to update ticket categories' });
  }
});

// GET /tenant/:id/settings - Get tenant settings by ID
app.get('/tenant/:id/settings', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.params.id;
    const userTenantId = req.user.tenantId;
    
    // Check if user has access to this tenant
    if (tenantId !== userTenantId && req.user.role !== 'global_admin') {
      return res.status(403).json({
        success: false,
        error: 'Access denied to tenant settings'
      });
    }

    const query = `
      SELECT 
        t.id,
        t.name,
        t.domain,
        t.logo_url,
        t.is_active,
        t.created_at,
        t.updated_at,
        ts.support_email,
        ts.primary_color,
        ts.ticket_categories,
        ts.priorities,
        ts.default_sla_hours,
        ts.custom_fields_enabled,
        ts.workflows_enabled,
        ts.cmdb_enabled,
        ts.analytics_enabled,
        ts.settings,
        t.settings AS tenant_json
      FROM tenants t
      LEFT JOIN tenant_settings ts ON t.id = ts.tenant_id
      WHERE t.id = $1
    `;

    const result = await pool.query(query, [tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Tenant not found'
      });
    }

    const tenant = result.rows[0];
    console.log(`✅ Retrieved settings for tenant ${tenantId}`);

    res.json({
      success: true,
      data: {
        id: tenant.id,
        name: tenant.name,
        domain: tenant.domain,
        logoUrl: tenant.logo_url,
        isActive: tenant.is_active,
        supportEmail: tenant.support_email,
        primaryColor: tenant.primary_color,
        ticketCategories: tenant.ticket_categories,
        priorities: tenant.priorities,
        defaultSlaHours: tenant.default_sla_hours,
        customFieldsEnabled: tenant.custom_fields_enabled,
        workflowsEnabled: tenant.workflows_enabled,
        cmdbEnabled: tenant.cmdb_enabled,
        analyticsEnabled: tenant.analytics_enabled,
        // PUT /tenant and sign-up write tenants.settings (for example `setup`, the first-run wizard state); tenant_settings.settings
        // holds the rest. Both are returned, the per-tenant table winning on a clash.
        settings: { ...(tenant.tenant_json || {}), ...(tenant.settings || {}) },
        createdAt: tenant.created_at,
        updatedAt: tenant.updated_at
      }
    });
  } catch (error) {
    console.error('Error fetching tenant settings:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tenant settings'
    });
  }
});

// GET /tenant/members - Get tenant members.
// Query: role, status (active|inactive), q (name or email), sort (name|email|role|joined_at|last_login), dir, page, limit (1-200, default 20).
// A bad value answers 400. Also returns `counts` (members per role, unfiltered) so the UI can show limits without loading every page.
const MEMBER_LIST_OPTIONS = {
  sorts: { name: 'LOWER(u.name)', email: 'LOWER(u.email)', role: 'tm.role', joined_at: 'tm.joined_at', last_login: 'u.last_login' },
  defaultSort: 'joined_at',
  defaultLimit: 20,
  enums: { role: ['global_admin', 'tenant_admin', 'admin', 'agent', 'viewer', 'user'], status: ['active', 'inactive'] },
};
app.get('/tenant/members', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const parsed = parseListQuery(req.query, MEMBER_LIST_OPTIONS);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const { page, limit, offset, q: search, orderBy, filters } = parsed;
    const role = filters.role?.[0];
    const status = filters.status?.[0];

    let whereClause = 'WHERE tm.tenant_id = $1';
    let params = [tenantId];
    let paramIndex = 2;

    if (role) {
      whereClause += ` AND tm.role = $${paramIndex}`;
      params.push(role);
      paramIndex++;
    }

    if (status) {
      whereClause += status === 'active' ? ' AND u.is_active = TRUE' : ' AND u.is_active IS NOT TRUE';
    }

    if (search) {
      whereClause += ` AND (u.name ILIKE $${paramIndex} OR u.email ILIKE $${paramIndex})`;
      params.push(likePattern(search));
      paramIndex++;
    }

    const countQuery = `
      SELECT COUNT(*) as total
      FROM tenant_memberships tm
      INNER JOIN users u ON tm.user_id = u.id
      ${whereClause}
    `;

    const membersQuery = `
      SELECT 
        u.id,
        u.name,
        u.email,
        u.is_active,
        u.last_login,
        tm.role,
        tm.joined_at
      FROM tenant_memberships tm
      INNER JOIN users u ON tm.user_id = u.id
      ${whereClause}
      ORDER BY ${orderBy}, u.id
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    const [countResult, membersResult, roleCounts] = await Promise.all([
      pool.query(countQuery, params),
      pool.query(membersQuery, [...params, limit, offset]),
      pool.query('SELECT role, COUNT(*)::int AS n FROM tenant_memberships WHERE tenant_id = $1 GROUP BY role', [tenantId])
    ]);

    const total = parseInt(countResult.rows[0].total);
    const totalPages = Math.ceil(total / limit);

    console.log(`✅ Retrieved ${membersResult.rows.length} members for tenant ${tenantId} (page ${page}/${totalPages})`);

    res.json({
      success: true,
      data: {
        members: membersResult.rows,
        counts: Object.fromEntries(roleCounts.rows.map((r) => [r.role, r.n])),
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNext: page < totalPages,
          hasPrev: page > 1
        }
      }
    });
  } catch (error) {
    console.error('Error fetching tenant members:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tenant members'
    });
  }
});

// ---- Invitations --------------------------------------------------------------------------------------------
// POST /tenant/invite creates (or refreshes) a hashed, single-use, 7-day token and e-mails the link
// <APP_URL>/accept-invite#token=... . If e-mail is not configured (or the send fails) the link is returned in the
// response - to this admin only - so it can be passed on by hand; it is never logged outside development.
// The invited person accepts through the public auth-service endpoints (POST /auth/invite/info, /auth/invite/accept).
const INVITE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESEND_COOLDOWN_SECONDS = 30;

async function inviterNameFor(userId) {
  if (!userId) return '';
  try {
    const result = await pool.query('SELECT name, email FROM users WHERE id = $1', [userId]);
    return result.rows[0]?.name || result.rows[0]?.email || '';
  } catch {
    return '';
  }
}

/** API shape of a delivery outcome. `invite_link` is present only when the e-mail did not go out. */
function summarizeDelivery(outcome) {
  return {
    status: outcome.status, // sent | email_not_configured | send_failed | link_unavailable
    email_sent: outcome.status === 'sent',
    ...(outcome.link ? { invite_link: outcome.link } : {}),
    ...(outcome.error ? { error: outcome.error } : {}),
  };
}

// POST /tenant/invite - Invite a person to the tenant
app.post('/tenant/invite', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const email = normalizeInviteEmail(req.body?.email);
    const role = normalizeAssignableRole(req.body?.role === undefined ? 'agent' : req.body.role);

    // Only admins can invite users
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can invite users' });
    }
    if (!email) {
      return res.status(400).json({ success: false, error: 'A valid email address is required' });
    }
    if (!role) {
      return res.status(400).json({ success: false, error: 'Invalid role. Must be tenant_admin, agent, or viewer' });
    }

    // Already a member of this tenant?
    const member = await pool.query(
      `SELECT 1 FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
        WHERE lower(u.email) = $1 AND tm.tenant_id = $2 LIMIT 1`,
      [email, tenantId]
    );
    if (member.rows.length > 0) {
      return res.status(409).json({ success: false, error: 'This person is already a member of your organization' });
    }

    const exists = await pool.query('SELECT 1 FROM users WHERE lower(email) = $1 LIMIT 1', [email]);
    const { invitation, token } = await issueInvitation(pool, { tenantId, email, role, invitedBy: req.user.userId });

    const tenantRow = await pool.query('SELECT name FROM tenants WHERE id = $1', [tenantId]);
    const delivery = await deliverInvitation({
      db: pool, mailer, invitation, token,
      tenantName: tenantRow.rows[0]?.name || '', inviterName: await inviterNameFor(req.user.userId),
    });

    console.log(`✅ Invitation ${invitation.id} for tenant ${tenantId} created (role ${role}, delivery ${delivery.status})`);

    res.status(201).json({
      success: true,
      message: delivery.status === 'sent' ? 'Invitation sent' : 'Invitation created, but the email was not sent',
      data: {
        email, role, existing_user: exists.rows.length > 0,
        invitation: { id: invitation.id, email, role, invited_at: invitation.invited_at, expires_at: invitation.expires_at },
        delivery: summarizeDelivery(delivery),
      },
    });
  } catch (error) {
    console.error('Error inviting user:', error);
    res.status(500).json({ success: false, error: 'Failed to invite user' });
  }
});

// POST /tenant/invitations/:invitationId/resend - New link (the old one stops working) and a fresh 7 days
app.post('/tenant/invitations/:invitationId/resend', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const invitationId = req.params.invitationId;
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can resend invitations' });
    }
    if (!INVITE_UUID_RE.test(invitationId)) {
      return res.status(404).json({ success: false, error: 'Invitation not found' });
    }

    const recent = await pool.query(
      `SELECT 1 FROM tenant_invitations WHERE id = $1 AND tenant_id = $2 AND last_sent_at > NOW() - ($3 || ' seconds')::interval`,
      [invitationId, tenantId, String(RESEND_COOLDOWN_SECONDS)]
    );
    if (recent.rows.length > 0) {
      return res.status(429).json({ success: false, error: 'This invitation was just sent. Wait a moment before sending it again.' });
    }

    const reissued = await reissueInvitation(pool, { tenantId, invitationId });
    if (!reissued) {
      return res.status(404).json({ success: false, error: 'Invitation not found or no longer pending' });
    }
    const tenantRow = await pool.query('SELECT name FROM tenants WHERE id = $1', [tenantId]);
    const delivery = await deliverInvitation({
      db: pool, mailer, invitation: reissued.invitation, token: reissued.token,
      tenantName: tenantRow.rows[0]?.name || '', inviterName: await inviterNameFor(req.user.userId),
    });

    res.json({
      success: true,
      message: delivery.status === 'sent' ? 'Invitation sent again' : 'New link created, but the email was not sent',
      data: {
        invitation: { id: reissued.invitation.id, email: reissued.invitation.email, role: reissued.invitation.role, expires_at: reissued.invitation.expires_at },
        delivery: summarizeDelivery(delivery),
      },
    });
  } catch (error) {
    console.error('Error resending invitation:', error);
    res.status(500).json({ success: false, error: 'Failed to resend invitation' });
  }
});

// PUT /tenant/members/:userId/role - Update member role
app.put('/tenant/members/:userId/role', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.params.userId;
    const role = normalizeAssignableRole(req.body.role);

    // Only admins can update member roles
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can update member roles'
      });
    }

    if (!role) {
      return res.status(400).json({
        success: false,
        error: 'Invalid role. Must be tenant_admin, agent, or viewer'
      });
    }

    // Nobody changes their own role (no self-escalation, no accidental self-demotion/lock-out).
    if (userId === req.user.userId) {
      return res.status(403).json({
        success: false,
        error: 'You cannot change your own role'
      });
    }

    // Check if user is a member of this tenant (and read their current role)
    const membershipQuery = 'SELECT id, role FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2';
    const membershipResult = await pool.query(membershipQuery, [tenantId, userId]);

    if (membershipResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User is not a member of this tenant'
      });
    }

    // A tenant admin cannot touch a platform administrator.
    if (membershipResult.rows[0].role === 'global_admin' && !isGlobalAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Cannot modify a platform administrator'
      });
    }

    // Update role
    const updateQuery = `
      UPDATE tenant_memberships 
      SET role = $1
      WHERE tenant_id = $2 AND user_id = $3
      RETURNING *
    `;

    const result = await pool.query(updateQuery, [role, tenantId, userId]);

    console.log(`✅ Updated role for user ${userId} in tenant ${tenantId} to ${role}`);

    res.json({
      success: true,
      message: 'Member role updated successfully',
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error updating member role:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update member role'
    });
  }
});

// DELETE /tenant/members/:userId - Remove member from tenant
app.delete('/tenant/members/:userId', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.params.userId;

    // Only admins can remove members
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can remove members'
      });
    }

    // Prevent removing self
    if (userId === req.user.userId) {
      return res.status(400).json({
        success: false,
        error: 'Cannot remove yourself from the tenant'
      });
    }

    // A tenant admin cannot remove a platform administrator.
    if (!isGlobalAdmin(req.user)) {
      const target = await pool.query(
        'SELECT role FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2',
        [tenantId, userId]
      );
      if (target.rows[0]?.role === 'global_admin') {
        return res.status(403).json({
          success: false,
          error: 'Cannot remove a platform administrator'
        });
      }
    }

    // Remove membership
    const deleteQuery = `
      DELETE FROM tenant_memberships 
      WHERE tenant_id = $1 AND user_id = $2
      RETURNING user_id
    `;

    const result = await pool.query(deleteQuery, [tenantId, userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User is not a member of this tenant'
      });
    }

    console.log(`✅ Removed user ${userId} from tenant ${tenantId}`);

    res.json({
      success: true,
      message: 'Member removed from tenant successfully'
    });
  } catch (error) {
    console.error('Error removing member:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to remove member'
    });
  }
});

// GET /tenant/invitations - Pending invitations (expired ones are included and flagged so they can be re-sent)
app.get('/tenant/invitations', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;

    // Only admins can view invitations
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can view invitations' });
    }

    const rows = await listPendingInvitations(pool, tenantId);
    res.json({ success: true, data: rows });
  } catch (error) {
    console.error('Error fetching invitations:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch invitations' });
  }
});

// DELETE /tenant/invitations/:invitationId - Revoke an invitation (its link stops working immediately)
app.delete('/tenant/invitations/:invitationId', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const invitationId = req.params.invitationId;

    // Only admins can cancel invitations
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can cancel invitations' });
    }
    if (!INVITE_UUID_RE.test(invitationId)) {
      return res.status(404).json({ success: false, error: 'Invitation not found' });
    }

    const revoked = await revokeInvitation(pool, { tenantId, invitationId });
    if (!revoked) {
      return res.status(404).json({ success: false, error: 'Invitation not found' });
    }

    console.log(`✅ Revoked invitation ${invitationId} for tenant ${tenantId}`);
    res.json({ success: true, message: 'Invitation revoked' });
  } catch (error) {
    console.error('Error revoking invitation:', error);
    res.status(500).json({ success: false, error: 'Failed to revoke invitation' });
  }
});

// GET /tenant/stats - Get tenant statistics
app.get('/tenant/stats', authenticateToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;

    const statsQuery = `
      SELECT 
        (SELECT COUNT(*) FROM tenant_memberships WHERE tenant_id = $1) as total_members,
        (SELECT COUNT(*) FROM tenant_memberships WHERE tenant_id = $1 AND role::text IN ('tenant_admin','admin')) as admin_count,
        (SELECT COUNT(*) FROM tenant_memberships WHERE tenant_id = $1 AND role = 'agent') as agent_count,
        (SELECT COUNT(*) FROM tenant_memberships WHERE tenant_id = $1 AND role::text IN ('viewer','customer')) as customer_count,
        (SELECT COUNT(*) FROM tickets WHERE tenant_id = $1) as total_tickets,
        (SELECT COUNT(*) FROM tickets WHERE tenant_id = $1 AND status = 'open') as open_tickets,
        (SELECT COUNT(*) FROM tenant_invitations WHERE tenant_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()) as pending_invitations
    `;

    const result = await pool.query(statsQuery, [tenantId]);

    console.log(`✅ Retrieved tenant stats for ${tenantId}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error fetching tenant stats:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch tenant statistics'
    });
  }
});

// ====================================
// SUBSCRIPTION MANAGEMENT ENDPOINTS
// ====================================

// GET /tenant/subscription-plans - Get all available subscription plans
app.get('/tenant/subscription-plans', authenticateToken, async (req, res) => {
  try {
    const query = `
      SELECT 
        id,
        name,
        description,
        price_monthly,
        price_yearly,
        max_users,
        max_storage_gb,
        max_api_calls_per_month,
        max_tickets_per_month,
        included_features,
        addon_features,
        is_active,
        currency,
        is_popular,
        contact_sales,
        display_order
      FROM subscription_plans
      WHERE is_active = true
      ORDER BY display_order, price_monthly ASC
    `;

    const result = await pool.query(query);

    console.log(`✅ Retrieved ${result.rows.length} subscription plans`);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching subscription plans:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch subscription plans'
    });
  }
});

// GET /tenant/subscriptions - Get all tenant subscriptions (global admin only)
app.get('/tenant/subscriptions', authenticateToken, async (req, res) => {
  try {
    // Only global admins can list all subscriptions
    if (req.user.role !== 'global_admin') {
      return res.status(403).json({
        success: false,
        error: 'Only global admins can view all subscriptions'
      });
    }

    const query = `
      SELECT 
        ts.id,
        ts.tenant_id,
        ts.plan_id,
        ts.plan_name,
        ts.status,
        ts.billing_cycle,
        ts.price_per_month,
        ts.current_period_start,
        ts.current_period_end,
        ts.auto_renew,
        ts.created_at,
        ts.updated_at,
        t.name as tenant_name,
        t.domain as tenant_domain,
        sp.max_users,
        sp.max_tickets_per_month as max_tickets,
        sp.included_features as features
      FROM tenant_subscriptions ts
      INNER JOIN tenants t ON ts.tenant_id = t.id
      LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
      ORDER BY ts.created_at DESC
    `;

    const result = await pool.query(query);

    console.log(`✅ Retrieved ${result.rows.length} subscriptions (global admin)`);

    res.json({
      success: true,
      data: result.rows.map(row => ({
        id: row.id,
        tenant_id: row.tenant_id,
        plan: row.plan_id || row.plan_name || 'free',
        plan_name: row.plan_name || null,
        status: row.status || 'active',
        billing_cycle: row.billing_cycle || 'monthly',
        price_per_month: row.price_per_month || 0,
        max_users: row.max_users ?? 5,
        // NULL on a plan = no monthly ticket cap
        max_tickets: row.max_tickets ?? -1,
        features: row.features || [],
        current_period_start: row.current_period_start,
        current_period_end: row.current_period_end,
        auto_renew: row.auto_renew,
        tenants: {
          name: row.tenant_name || 'Unknown',
          domain: row.tenant_domain || 'unknown'
        }
      }))
    });
  } catch (error) {
    console.error('Error fetching all subscriptions:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch subscriptions'
    });
  }
});

// ====================================
// ENTERPRISE TENANT MANAGEMENT ENDPOINTS
// ====================================

// GET /tenant/subscription - Get tenant subscription information
app.get('/tenant/subscription', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);

    const query = `
      SELECT 
        ts.*,
        sp.name as plan_display_name,
        sp.description as plan_description,
        sp.max_users,
        sp.max_storage_gb,
        sp.max_api_calls_per_month,
        sp.max_tickets_per_month,
        sp.included_features,
        sp.addon_features
      FROM tenant_subscriptions ts
      LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
      WHERE ts.tenant_id = $1
    `;

    const result = await pool.query(query, [tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'No subscription found for this tenant'
      });
    }

    console.log(`✅ Retrieved subscription for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error fetching subscription:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch subscription information'
    });
  }
});

// PUT /tenant/subscription - Update tenant subscription
app.put('/tenant/subscription', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { plan_id, billing_cycle, auto_renew } = req.body;

    // Plan/entitlement changes are a platform operation: a tenant admin must not be able to
    // switch their own tenant to a more expensive plan without billing.
    if (!isGlobalAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only platform administrators can change a tenant subscription'
      });
    }

    // Get plan details
    const planQuery = 'SELECT * FROM subscription_plans WHERE id = $1 AND is_active = true';
    const planResult = await pool.query(planQuery, [plan_id]);

    if (planResult.rows.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Invalid subscription plan'
      });
    }

    const plan = planResult.rows[0];
    // price_per_month is a monthly figure; the yearly price is billed once, so show 1/12 of it
    const price = billing_cycle === 'yearly' && plan.price_yearly !== null ? Math.round((Number(plan.price_yearly) / 12) * 100) / 100 : plan.price_monthly;

    // Update subscription
    const updateQuery = `
      UPDATE tenant_subscriptions 
      SET 
        plan_id = $1,
        plan_name = $2,
        billing_cycle = $3,
        price_per_month = $4,
        auto_renew = $5,
        updated_at = CURRENT_TIMESTAMP
      WHERE tenant_id = $6
      RETURNING *
    `;

    let result = await pool.query(updateQuery, [
      plan_id,
      plan.name,
      billing_cycle || 'monthly',
      price,
      auto_renew !== undefined ? auto_renew : true,
      tenantId
    ]);

    if (result.rows.length === 0) {
      // Tenants created without a subscription (sign-up, POST /tenant, the dev seed) have no row to update yet
      result = await pool.query(
        `INSERT INTO tenant_subscriptions (tenant_id, plan_id, plan_name, billing_cycle, price_per_month, auto_renew, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)
         RETURNING *`,
        [tenantId, plan_id, plan.name, billing_cycle || 'monthly', price,
         auto_renew !== undefined ? auto_renew : true, req.user.userId || null]
      );
    }

    // keep tenants.plan (read by upgrade-plan, the quota jobs and the operations overview) in step with the subscription
    await pool.query('UPDATE tenants SET plan = $1, updated_at = NOW() WHERE id = $2', [plan_id, tenantId]);

    console.log(`✅ Updated subscription for tenant ${tenantId} to ${plan_id}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error updating subscription:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update subscription'
    });
  }
});

// GET /tenant/usage - Get tenant usage statistics
app.get('/tenant/usage', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { period_start, period_end, metric_type } = req.query;

    let query = `
      SELECT 
        metric_type,
        metric_value,
        period_start,
        period_end,
        recorded_at
      FROM tenant_usage
      WHERE tenant_id = $1
    `;
    
    const params = [tenantId];
    let paramIndex = 2;

    if (metric_type) {
      query += ` AND metric_type = $${paramIndex}`;
      params.push(metric_type);
      paramIndex++;
    }

    if (period_start) {
      query += ` AND period_start >= $${paramIndex}`;
      params.push(period_start);
      paramIndex++;
    }

    if (period_end) {
      query += ` AND period_end <= $${paramIndex}`;
      params.push(period_end);
      paramIndex++;
    }

    query += ' ORDER BY recorded_at DESC';

    const result = await pool.query(query, params);

    // Headcount and ticket volume are counted live (a stored metric row is only a snapshot and is missing for tenants
    // nobody has recorded usage for, which showed "0 users" next to a tenant that has members).
    const live = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM tenant_memberships WHERE tenant_id = $1 AND is_active IS NOT FALSE) AS users,
              (SELECT COUNT(*)::int FROM tickets WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= date_trunc('month', NOW())) AS tickets`,
      [tenantId]
    );
    const liveRows = [
      ['users', live.rows[0].users],
      ['tickets', live.rows[0].tickets],
    ].filter(([type]) => !metric_type || metric_type === type)
      .map(([type, value]) => ({
        metric_type: type, metric_value: value, period_start: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)),
        period_end: null, recorded_at: new Date(),
      }));
    const liveTypes = new Set(liveRows.map((r) => r.metric_type));
    const rows = [...liveRows, ...result.rows.filter((r) => !liveTypes.has(r.metric_type))];

    console.log(`✅ Retrieved ${rows.length} usage records for tenant ${tenantId}`);

    res.json({
      success: true,
      data: rows
    });
  } catch (error) {
    console.error('Error fetching usage:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch usage information'
    });
  }
});

// POST /tenant/usage - Record usage (for system use)
app.post('/tenant/usage', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { metric_type, metric_value, metric_unit, source, details } = req.body;

    // Only system or admin can record usage
    if (!isTenantAdmin(req.user) && req.user.role !== 'system') {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions to record usage'
      });
    }

    const insertQuery = `
      INSERT INTO tenant_usage (
        tenant_id, 
        metric_type, 
        metric_value, 
        metric_unit, 
        source, 
        details,
        period_start,
        period_end
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        DATE_TRUNC('month', CURRENT_TIMESTAMP),
        DATE_TRUNC('month', CURRENT_TIMESTAMP) + INTERVAL '1 month'
      )
      ON CONFLICT (tenant_id, metric_type, period_start)
      DO UPDATE SET 
        metric_value = tenant_usage.metric_value + EXCLUDED.metric_value,
        recorded_at = CURRENT_TIMESTAMP
      RETURNING *
    `;

    const result = await pool.query(insertQuery, [
      tenantId,
      metric_type,
      metric_value,
      metric_unit || 'count',
      source || 'api',
      details || {}
    ]);

    console.log(`✅ Recorded usage for tenant ${tenantId}: ${metric_type} = ${metric_value}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error recording usage:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to record usage'
    });
  }
});

// GET /tenant/features - Get tenant features and permissions
app.get('/tenant/features', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);

    const query = `
      SELECT 
        feature_name,
        feature_category,
        is_enabled,
        limit_value,
        usage_count,
        limit_type,
        feature_description,
        configuration
      FROM tenant_features
      WHERE tenant_id = $1
      ORDER BY feature_category, feature_name
    `;

    const result = await pool.query(query, [tenantId]);

    console.log(`✅ Retrieved ${result.rows.length} features for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching features:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch features'
    });
  }
});

// PUT /tenant/features/:featureName - Update feature configuration
app.put('/tenant/features/:featureName', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { featureName } = req.params;
    const { is_enabled, limit_value, configuration } = req.body;

    // Feature flags / limits are plan entitlements: platform operators only.
    if (!isGlobalAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only platform administrators can update tenant features'
      });
    }

    const updateQuery = `
      UPDATE tenant_features 
      SET 
        is_enabled = COALESCE($1, is_enabled),
        limit_value = COALESCE($2, limit_value),
        configuration = COALESCE($3, configuration),
        updated_at = CURRENT_TIMESTAMP
      WHERE tenant_id = $4 AND feature_name = $5
      RETURNING *
    `;

    const result = await pool.query(updateQuery, [
      is_enabled,
      limit_value,
      configuration,
      tenantId,
      featureName
    ]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Feature not found'
      });
    }

    console.log(`✅ Updated feature ${featureName} for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error updating feature:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update feature'
    });
  }
});

// GET /tenant/usage-limits - Get real-time usage against plan limits
app.get('/tenant/usage-limits', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);

    // Get plan limits from subscription
    const subscriptionQuery = `
      SELECT 
        sp.max_users,
        sp.max_storage_gb,
        sp.max_api_calls_per_month,
        sp.max_tickets_per_month,
        sp.name as plan_name
      FROM tenant_subscriptions ts
      LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
      WHERE ts.tenant_id = $1 AND ts.status = 'active'
      ORDER BY ts.created_at DESC
      LIMIT 1
    `;

    const subscriptionResult = await pool.query(subscriptionQuery, [tenantId]);
    
    // Default to free plan limits
    let limits = {
      max_users: 3,
      max_tickets_per_month: 100,
      max_storage_gb: 1,
      max_api_calls_per_month: 1000
    };
    let planName = 'Free';

    if (subscriptionResult.rows.length > 0) {
      const plan = subscriptionResult.rows[0];
      limits = {
        max_users: plan.max_users || 3,
        // NULL on a plan means "no monthly ticket cap" (unlimited), not the free-plan default
        max_tickets_per_month: plan.max_tickets_per_month ?? -1,
        max_storage_gb: plan.max_storage_gb ?? 1,
        max_api_calls_per_month: plan.max_api_calls_per_month ?? 1000
      };
      planName = plan.plan_name || 'Free';
    }

    // Get current usage
    const usageQuery = `
      SELECT
        (SELECT COUNT(*) FROM tenant_memberships WHERE tenant_id = $1) as users_count,
        (SELECT COUNT(*) FROM tickets WHERE tenant_id = $1 
          AND created_at >= date_trunc('month', CURRENT_DATE)) as tickets_this_month,
        0 as storage_used_gb,
        (SELECT COUNT(*) FROM audit_logs WHERE tenant_id = $1 
          AND created_at >= date_trunc('month', CURRENT_DATE)) as api_calls_this_month
    `;

    const usageResult = await pool.query(usageQuery, [tenantId]);
    const usage = usageResult.rows[0] || {};

    // Build response with usage vs limits
    const usageLimits = {
      users: {
        current: parseInt(usage.users_count) || 0,
        limit: limits.max_users,
        unlimited: limits.max_users === -1,
        remaining: limits.max_users === -1 ? null : Math.max(0, limits.max_users - (parseInt(usage.users_count) || 0)),
        percentage: limits.max_users === -1 ? 0 : Math.round(((parseInt(usage.users_count) || 0) / limits.max_users) * 100)
      },
      tickets: {
        current: parseInt(usage.tickets_this_month) || 0,
        limit: limits.max_tickets_per_month,
        unlimited: limits.max_tickets_per_month === -1,
        remaining: limits.max_tickets_per_month === -1 ? null : Math.max(0, limits.max_tickets_per_month - (parseInt(usage.tickets_this_month) || 0)),
        percentage: limits.max_tickets_per_month === -1 ? 0 : Math.round(((parseInt(usage.tickets_this_month) || 0) / limits.max_tickets_per_month) * 100),
        period: 'monthly'
      },
      storage: {
        current: parseFloat(usage.storage_used_gb) || 0,
        limit: limits.max_storage_gb,
        unlimited: limits.max_storage_gb === -1,
        remaining: limits.max_storage_gb === -1 ? null : Math.max(0, limits.max_storage_gb - (parseFloat(usage.storage_used_gb) || 0)),
        percentage: limits.max_storage_gb === -1 ? 0 : Math.round(((parseFloat(usage.storage_used_gb) || 0) / limits.max_storage_gb) * 100),
        unit: 'GB'
      },
      api_calls: {
        current: parseInt(usage.api_calls_this_month) || 0,
        limit: limits.max_api_calls_per_month,
        unlimited: limits.max_api_calls_per_month === -1,
        remaining: limits.max_api_calls_per_month === -1 ? null : Math.max(0, limits.max_api_calls_per_month - (parseInt(usage.api_calls_this_month) || 0)),
        percentage: limits.max_api_calls_per_month === -1 ? 0 : Math.round(((parseInt(usage.api_calls_this_month) || 0) / limits.max_api_calls_per_month) * 100),
        period: 'monthly'
      }
    };

    console.log(`✅ Retrieved usage limits for tenant ${tenantId} (${planName})`);

    res.json({
      success: true,
      data: {
        plan: planName,
        plan_enforcement: isPlanEnforcementEnabled(),
        usage: usageLimits,
        reset_date: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).toISOString()
      }
    });
  } catch (error) {
    console.error('Error fetching usage limits:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch usage limits'
    });
  }
});

// GET /tenant/subscription-info - Get comprehensive subscription info for frontend
// Returns plan details, features array, limits, and usage for feature gating
app.get('/tenant/subscription-info', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);

    // Get current subscription and plan - using correct column names
    const subscriptionQuery = `
      SELECT 
        ts.id as subscription_id,
        ts.plan_id,
        ts.plan_name,
        ts.status as subscription_status,
        ts.current_period_start as start_date,
        ts.current_period_end as end_date,
        ts.billing_cycle,
        sp.name as plan_display_name,
        sp.price_monthly as price,
        sp.included_features as plan_features,
        sp.max_users,
        sp.max_storage_gb,
        sp.max_api_calls_per_month as max_api_calls,
        sp.max_tickets_per_month
      FROM tenant_subscriptions ts
      LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
      WHERE ts.tenant_id = $1 
        AND ts.status = 'active'
      ORDER BY ts.created_at DESC
      LIMIT 1
    `;

    const subscriptionResult = await pool.query(subscriptionQuery, [tenantId]);
    
    // Default to free plan if no active subscription
    let planId = 'free';
    let planFeatures = ['ticket_management', 'basic_reporting', 'email_support'];
    let limits = {
      max_users: 3,
      max_tickets_per_month: 100,
      max_storage_gb: 1,
      max_api_calls_per_month: 1000
    };

    if (subscriptionResult.rows.length > 0) {
      const sub = subscriptionResult.rows[0];
      planId = sub.plan_id || 'free';
      
      // Parse plan features (stored as JSONB array or comma-separated)
      if (sub.plan_features) {
        if (Array.isArray(sub.plan_features)) {
          planFeatures = sub.plan_features;
        } else if (typeof sub.plan_features === 'string') {
          planFeatures = sub.plan_features.split(',').map(f => f.trim());
        }
      }
      
      limits = {
        max_users: sub.max_users || 3,
        max_tickets_per_month: sub.max_tickets_per_month || 100,
        max_storage_gb: sub.max_storage_gb || 1,
        max_api_calls_per_month: sub.max_api_calls || 1000
      };
    }

    // Get feature overrides for this tenant
    const overridesQuery = `
      SELECT feature_name, is_enabled
      FROM tenant_features
      WHERE tenant_id = $1
    `;
    const overridesResult = await pool.query(overridesQuery, [tenantId]);
    
    const featureOverrides = {};
    overridesResult.rows.forEach(row => {
      featureOverrides[row.feature_name] = row.is_enabled;
    });

    // Get current usage stats
    const usageQuery = `
      SELECT
        (SELECT COUNT(*) FROM tenant_memberships WHERE tenant_id = $1) as users,
        (SELECT COUNT(*) FROM tickets WHERE tenant_id = $1 
          AND created_at >= date_trunc('month', CURRENT_DATE)) as tickets_this_month,
        COALESCE((SELECT SUM(file_size) / (1024.0 * 1024.0 * 1024.0) FROM ticket_attachments WHERE tenant_id = $1), 0) as storage_gb,
        COALESCE((SELECT COUNT(*) FROM audit_logs WHERE tenant_id = $1 
          AND created_at >= date_trunc('month', CURRENT_DATE)), 0) as api_calls_this_month
    `;
    
    let usage = {
      users: 0,
      tickets_this_month: 0,
      storage_gb: 0,
      api_calls_this_month: 0
    };

    try {
      const usageResult = await pool.query(usageQuery, [tenantId]);
      if (usageResult.rows.length > 0) {
        const row = usageResult.rows[0];
        usage = {
          users: parseInt(row.users) || 0,
          tickets_this_month: parseInt(row.tickets_this_month) || 0,
          storage_gb: parseFloat(row.storage_gb) || 0,
          api_calls_this_month: parseInt(row.api_calls_this_month) || 0
        };
      }
    } catch (usageError) {
      console.error('Error fetching usage stats (non-fatal):', usageError.message);
      // Continue with default usage values
    }

    console.log(`✅ Retrieved subscription info for tenant ${tenantId} (plan: ${planId})`);

    // Customers only get what the feature gates of the UI need: no limits, usage or billing details.
    res.json({
      success: true,
      data: roles.isStaff(req.user)
        ? {
          planId,
          planName: subscriptionResult.rows[0]?.plan_name || 'Free',
          planEnforcement: isPlanEnforcementEnabled(),
          features: planFeatures,
          overrides: featureOverrides,
          limits,
          usage,
          subscription: subscriptionResult.rows[0] || null
        }
        : { planId, features: planFeatures, overrides: featureOverrides }
    });
  } catch (error) {
    console.error('Error fetching subscription info:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch subscription information'
    });
  }
});

// GET /tenant/billing - Get billing history
app.get('/tenant/billing', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { status, limit = 20, offset = 0 } = req.query;

    let query = `
      SELECT 
        tb.*,
        ts.plan_name
      FROM tenant_billing tb
      LEFT JOIN tenant_subscriptions ts ON tb.subscription_id = ts.id
      WHERE tb.tenant_id = $1
    `;
    
    const params = [tenantId];
    let paramIndex = 2;

    if (status) {
      query += ` AND tb.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    query += ` ORDER BY tb.created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(parseInt(limit), parseInt(offset));

    const result = await pool.query(query, params);

    console.log(`✅ Retrieved ${result.rows.length} billing records for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching billing:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch billing information'
    });
  }
});

// API keys moved to api-security (gateway: /api/api-keys). The old tenant_api_keys endpoints stored keys in clear text
// and nothing ever authenticated with them, so they were removed.

// GET /plans - Get available subscription plans
app.get('/plans', async (req, res) => {
  try {
    const query = `
      SELECT *
      FROM subscription_plans
      WHERE is_active = true
      ORDER BY display_order, price_monthly
    `;

    const result = await pool.query(query);

    console.log(`✅ Retrieved ${result.rows.length} subscription plans`);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching plans:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch subscription plans'
    });
  }
});

// GET /tenant/audit-logs - Get audit logs (tenant admins). Returns { logs, total } so the UI can paginate.
// Query: q (action, entity type, change summary, person), action, user_id, entity_type, start_date, end_date, dir (asc|desc, newest first by default),
// limit (1-200, default 50), offset (>= 0). Bad values answer 400.
app.get('/tenant/audit-logs', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);

    // Only admins can view audit logs
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can view audit logs'
      });
    }

    const { action, user_id, entity_type, start_date, end_date } = req.query;
    const searchText = String(req.query.q ?? '').trim().slice(0, 200);
    const dirRaw = String(req.query.dir ?? 'desc').toLowerCase();
    if (!['asc', 'desc'].includes(dirRaw)) return res.status(400).json({ success: false, error: 'Invalid dir: use asc or desc' });
    for (const name of ['limit', 'offset']) {
      if (req.query[name] !== undefined && !/^\d+$/.test(String(req.query[name]))) return res.status(400).json({ success: false, error: `Invalid ${name}` });
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    const where = ['tal.tenant_id = $1'];
    const params = [tenantId];
    const addFilter = (clause, value) => {
      params.push(value);
      where.push(clause.replace('?', `$${params.length}`));
    };

    if (action) addFilter('tal.action = ?', String(action));
    if (user_id) {
      if (!/^[0-9a-f-]{36}$/i.test(String(user_id))) {
        return res.status(400).json({ success: false, error: 'Invalid user_id' });
      }
      addFilter('tal.user_id = ?', String(user_id));
    }
    if (entity_type) addFilter('tal.entity_type = ?', String(entity_type));
    if (searchText) {
      params.push(likePattern(searchText));
      const n = `$${params.length}`;
      where.push(`(tal.action ILIKE ${n} OR tal.entity_type ILIKE ${n} OR tal.changes_summary ILIKE ${n} OR tal.user_email ILIKE ${n} OR u.name ILIKE ${n} OR u.email ILIKE ${n})`);
    }
    if (start_date) {
      if (Number.isNaN(Date.parse(String(start_date)))) {
        return res.status(400).json({ success: false, error: 'Invalid start_date' });
      }
      addFilter('tal.created_at >= ?', new Date(String(start_date)).toISOString());
    }
    if (end_date) {
      if (Number.isNaN(Date.parse(String(end_date)))) {
        return res.status(400).json({ success: false, error: 'Invalid end_date' });
      }
      addFilter('tal.created_at <= ?', new Date(String(end_date)).toISOString());
    }

    const whereSql = where.join(' AND ');
    const [rows, count] = await Promise.all([
      pool.query(
        `SELECT tal.*, u.name, u.email
           FROM tenant_audit_logs tal
           LEFT JOIN users u ON tal.user_id = u.id
          WHERE ${whereSql}
          ORDER BY tal.created_at ${dirRaw === 'asc' ? 'ASC' : 'DESC'}, tal.id DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      ),
      pool.query(`SELECT COUNT(*)::int AS total FROM tenant_audit_logs tal LEFT JOIN users u ON tal.user_id = u.id WHERE ${whereSql}`, params)
    ]);

    const total = count.rows[0]?.total ?? rows.rows.length;
    console.log(`✅ Retrieved ${rows.rows.length}/${total} audit logs for tenant ${tenantId}`);

    res.json({
      success: true,
      data: { logs: rows.rows, total }
    });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch audit logs'
    });
  }
});

// GET /tenant/audit-logs/facets - The values this tenant's audit log actually contains (actions, entity types, people),
// so the filter menus offer real choices instead of a fixed list. Admin only; scoped to the request tenant.
app.get('/tenant/audit-logs/facets', authenticateToken, async (req, res) => {
  try {
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Only admins can view audit logs' });
    }
    const tenantId = getRequestTenantId(req);
    const [actions, entityTypes, actors] = await Promise.all([
      pool.query('SELECT action AS value, COUNT(*)::int AS count FROM tenant_audit_logs WHERE tenant_id = $1 GROUP BY action ORDER BY action LIMIT 200', [tenantId]),
      pool.query('SELECT entity_type AS value, COUNT(*)::int AS count FROM tenant_audit_logs WHERE tenant_id = $1 AND entity_type IS NOT NULL GROUP BY entity_type ORDER BY entity_type LIMIT 200', [tenantId]),
      pool.query(
        `SELECT tal.user_id AS id, COALESCE(MAX(u.name), MAX(tal.user_email), 'Unknown user') AS name, COUNT(*)::int AS count
           FROM tenant_audit_logs tal LEFT JOIN users u ON u.id = tal.user_id
          WHERE tal.tenant_id = $1 AND tal.user_id IS NOT NULL
          GROUP BY tal.user_id ORDER BY name LIMIT 200`,
        [tenantId]
      )
    ]);
    res.json({ success: true, data: { actions: actions.rows, entityTypes: entityTypes.rows, actors: actors.rows } });
  } catch (error) {
    console.error('Error fetching audit log facets:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch audit log filters' });
  }
});

// GET /tenant/analytics - Get usage analytics (admin only)
app.get('/tenant/analytics', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { start_date, end_date, granularity = 'month' } = req.query;

    // Only admins can view analytics
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can view analytics'
      });
    }

    // Calculate date range
    const endDate = end_date ? new Date(end_date) : new Date();
    const startDate = start_date ? new Date(start_date) : new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000); // 30 days ago

    // Get usage analytics data
    const analyticsQuery = `
      WITH usage_summary AS (
        SELECT 
          DATE_TRUNC($3, tu.recorded_at) as period,
          SUM(CASE WHEN tu.metric_type = 'users' THEN tu.metric_value ELSE 0 END) as total_users,
          SUM(CASE WHEN tu.metric_type = 'active_users' THEN tu.metric_value ELSE 0 END) as active_users,
          SUM(CASE WHEN tu.metric_type = 'api_calls' THEN tu.metric_value ELSE 0 END) as api_calls,
          SUM(CASE WHEN tu.metric_type = 'storage_gb' THEN tu.metric_value ELSE 0 END) as storage_used_gb,
          SUM(CASE WHEN tu.metric_type = 'tickets' THEN tu.metric_value ELSE 0 END) as tickets_created
        FROM tenant_usage tu
        WHERE tu.tenant_id = $1 
          AND tu.recorded_at >= $2 
          AND tu.recorded_at <= $4
        GROUP BY DATE_TRUNC($3, tu.recorded_at)
      )
      SELECT 
        us.period,
        us.period as period_start,
        us.period as period_end,
        $1 as tenant_id,
        COALESCE(us.total_users, 0) as total_users,
        COALESCE(us.active_users, 0) as active_users,
        COALESCE(us.api_calls, 0) as api_calls,
        COALESCE(us.storage_used_gb, 0) as storage_used_gb,
        COALESCE(us.tickets_created, 0) as tickets_created,
        0 as tickets_resolved,
        0 as average_response_time
      FROM usage_summary us
      ORDER BY us.period DESC
    `;

    const result = await pool.query(analyticsQuery, [tenantId, startDate, granularity, endDate]);

    console.log(`✅ Retrieved ${result.rows.length} analytics records for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows,
      meta: {
        tenant_id: tenantId,
        start_date: startDate,
        end_date: endDate,
        granularity
      }
    });
  } catch (error) {
    console.error('Error fetching analytics:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch analytics data'
    });
  }
});

// GET /tenant/metrics/realtime - Get real-time metrics (admin only)
app.get('/tenant/metrics/realtime', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);

    // Only admins can view real-time metrics
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can view real-time metrics'
      });
    }

    // Get current metrics
    const metricsQuery = `
      WITH latest_metrics AS (
        SELECT DISTINCT ON (metric_type) 
          metric_type,
          metric_value,
          recorded_at
        FROM tenant_usage 
        WHERE tenant_id = $1 
          AND recorded_at >= NOW() - INTERVAL '1 hour'
        ORDER BY metric_type, recorded_at DESC
      ),
      active_sessions AS (
        SELECT COUNT(*) as count
        FROM user_sessions us
        JOIN tenant_memberships tm ON us.user_id = tm.user_id
        WHERE tm.tenant_id = $1 
          AND us.last_activity >= NOW() - INTERVAL '15 minutes'
      ),
      recent_activity AS (
        SELECT COUNT(*) as count
        FROM tenant_audit_logs
        WHERE tenant_id = $1 
          AND created_at >= NOW() - INTERVAL '1 hour'
      )
      SELECT 
        COALESCE(
          json_object_agg(
            lm.metric_type, 
            lm.metric_value
          ) FILTER (WHERE lm.metric_type IS NOT NULL), 
          '{}'::json
        ) as current_usage,
        (SELECT count FROM active_sessions) as active_sessions,
        (SELECT count FROM recent_activity) as recent_activities
      FROM latest_metrics lm
    `;

    const result = await pool.query(metricsQuery, [tenantId]);
    const metrics = result.rows[0] || {};

    console.log(`✅ Retrieved real-time metrics for tenant ${tenantId}`);

    res.json({
      success: true,
      data: {
        tenant_id: tenantId,
        timestamp: new Date().toISOString(),
        current_usage: metrics.current_usage || {},
        active_sessions: parseInt(metrics.active_sessions) || 0,
        recent_activities: parseInt(metrics.recent_activities) || 0,
        status: 'healthy'
      }
    });
  } catch (error) {
    console.error('Error fetching real-time metrics:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch real-time metrics'
    });
  }
});

// Security policy stored per tenant (tenant_security_settings.settings). Defaults, validation and the rules themselves
// live in shared/security-policy.js; they are ENFORCED by the auth-service (password rules, session lifetimes,
// required two-factor, sign-in IP check), the user-service (password rules), the gateway (IP allowlist on every
// request) and the audit retention job started below. Services cache a policy for up to 60 seconds.
const policyStore = createPolicyStore({ pool });
const mergeSecuritySettings = mergePolicy;

// GET /tenant/security - Get the stored security policy (tenant admins only)
app.get('/tenant/security', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);

    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can view security settings'
      });
    }

    const result = await pool.query(
      'SELECT settings, updated_at, updated_by FROM tenant_security_settings WHERE tenant_id = $1',
      [tenantId]
    );

    const row = result.rows[0];
    res.json({
      success: true,
      data: {
        ...mergeSecuritySettings(row?.settings),
        // true when nothing has been saved for this tenant yet (the values above are the defaults)
        is_default: !row,
        // the address this request came from (the UI shows it so an admin can add it to the allowlist)
        current_ip: normalizeIp(req.ip) || null,
        updated_at: row?.updated_at || null,
        updated_by: row?.updated_by || null
      }
    });
  } catch (error) {
    console.error('Error fetching security settings:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch security settings'
    });
  }
});

// PUT /tenant/security - Update security settings (admin only). Only the fields in the body change;
// everything else keeps its stored value (it is no longer reset to defaults).
app.put('/tenant/security', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);

    // Only admins can update security settings
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can update security settings'
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const invalid = validateSecurityPatch(body);
    if (invalid) {
      return res.status(400).json({ success: false, error: invalid });
    }

    const existing = await pool.query('SELECT settings FROM tenant_security_settings WHERE tenant_id = $1', [tenantId]);
    const previous = mergeSecuritySettings(existing.rows[0]?.settings);

    const securitySettings = {
      two_factor_required: body.two_factor_required ?? previous.two_factor_required,
      ip_whitelist: body.ip_whitelist ?? previous.ip_whitelist,
      session_timeout_minutes: body.session_timeout_minutes ?? previous.session_timeout_minutes,
      max_session_age_hours: body.max_session_age_hours ?? previous.max_session_age_hours,
      password_policy: { ...previous.password_policy, ...(body.password_policy || {}) },
      audit_log_retention_days: body.audit_log_retention_days ?? previous.audit_log_retention_days
    };

    // Lock-out safety: a tenant admin cannot save an allowlist that excludes the address they are saving from.
    // Platform administrators (global_admin) are exempt from the allowlist everywhere, so they may save any list.
    if (body.ip_whitelist !== undefined && securitySettings.ip_whitelist.length > 0 && !isGlobalAdmin(req.user)) {
      if (!isIpAllowed(req.ip, securitySettings.ip_whitelist)) {
        return res.status(409).json({
          success: false,
          code: 'IP_LOCKOUT_PREVENTED',
          error: `Your current address (${normalizeIp(req.ip) || 'unknown'}) is not in this allowlist. Add it first, otherwise you would lock yourself out.`,
          current_ip: normalizeIp(req.ip) || null
        });
      }
    }
    // Requiring two-factor on a server that cannot enrol anyone would lock the whole tenant out.
    if (body.two_factor_required === true && !getTwoFactorKey()) {
      return res.status(409).json({
        success: false,
        code: 'TWO_FACTOR_NOT_CONFIGURED',
        error: 'Two-step verification is not available on this server. An administrator must set TWO_FACTOR_ENCRYPTION_KEY first.'
      });
    }

    const updateQuery = `
      INSERT INTO tenant_security_settings (tenant_id, settings, updated_by)
      VALUES ($1, $2, $3)
      ON CONFLICT (tenant_id)
      DO UPDATE SET
        settings = $2,
        updated_by = $3,
        updated_at = CURRENT_TIMESTAMP
      RETURNING *
    `;

    const result = await pool.query(updateQuery, [
      tenantId,
      JSON.stringify(securitySettings),
      req.user.id
    ]);

    // Log the security settings change
    await pool.query(`
      INSERT INTO tenant_audit_logs (tenant_id, user_id, action, entity_type, entity_id, details)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [
      tenantId,
      req.user.id,
      'update',
      'security_settings',
      result.rows[0].id,
      JSON.stringify({ previous_settings: previous, new_settings: securitySettings })
    ]);

    policyStore.invalidate(tenantId);
    console.log(`✅ Updated security settings for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error updating security settings:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update security settings'
    });
  }
});

// NOTE: /tenant/analytics and /tenant/metrics/realtime are defined once, above (tenant admins only).
// (An older duplicate pair with weaker access control used to live here; Express serves the first match.
// so it was dead code.)

const PORT = process.env.TENANT_SERVICE_PORT || 3005;

// ============================================================================
// AUDIT LOG ARCHIVAL - Enterprise Feature (Cold Storage)
// ============================================================================

/**
 * POST /tenant/audit-logs/archive - Archive audit logs to cold storage
 * Enterprise Feature: audit_log_archival
 * 
 * This moves old audit logs to an archive table and optionally exports them
 * to external storage (S3, Azure Blob, etc.)
 */
app.post('/tenant/audit-logs/archive', authenticateToken, requireFeature(FEATURES.AUDIT_LOG_ARCHIVAL), async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { 
      older_than_days: requestedDays, // Archive logs older than X days (default: the tenant's retention policy)
      export_format = 'json', // json, csv, parquet
      destination = 'internal', // internal, s3, azure, gcs
      delete_after_archive = false
    } = req.body;

    // Only admins can archive logs
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can archive audit logs'
      });
    }

    const older_than_days = Number.isInteger(Number(requestedDays)) && Number(requestedDays) > 0
      ? Number(requestedDays)
      : (await policyStore.get(tenantId)).audit_log_retention_days;
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - older_than_days);

    // Start transaction
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Count logs to be archived
      const countQuery = `
        SELECT COUNT(*) as count 
        FROM tenant_audit_logs 
        WHERE tenant_id = $1 AND created_at < $2
      `;
      const countResult = await client.query(countQuery, [tenantId, cutoffDate]);
      const logsToArchive = parseInt(countResult.rows[0].count);

      if (logsToArchive === 0) {
        await client.query('ROLLBACK');
        return res.json({
          success: true,
          message: 'No logs to archive',
          archived_count: 0
        });
      }

      // Create archive record
      const archiveId = `archive_${tenantId}_${Date.now()}`;
      
      // Fetch logs to archive (for export)
      const fetchQuery = `
        SELECT * FROM tenant_audit_logs 
        WHERE tenant_id = $1 AND created_at < $2
        ORDER BY created_at ASC
      `;
      const logsResult = await client.query(fetchQuery, [tenantId, cutoffDate]);
      const archivedLogs = logsResult.rows;

      // Insert into archive table (create if not exists)
      await client.query(`
        CREATE TABLE IF NOT EXISTS tenant_audit_logs_archive (
          id UUID PRIMARY KEY,
          archive_id VARCHAR(100) NOT NULL,
          tenant_id UUID NOT NULL,
          user_id UUID,
          action VARCHAR(100),
          entity_type VARCHAR(100),
          entity_id VARCHAR(255),
          details JSONB,
          ip_address VARCHAR(45),
          user_agent TEXT,
          created_at TIMESTAMPTZ,
          archived_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          export_destination VARCHAR(50),
          export_path TEXT
        )
      `);

      // Move logs to archive
      const insertArchiveQuery = `
        INSERT INTO tenant_audit_logs_archive 
          (id, archive_id, tenant_id, user_id, action, entity_type, entity_id, details, ip_address, user_agent, created_at, export_destination)
        SELECT 
          id, $3, tenant_id, user_id, action, entity_type, entity_id, details, ip_address, user_agent, created_at, $4
        FROM tenant_audit_logs 
        WHERE tenant_id = $1 AND created_at < $2
      `;
      await client.query(insertArchiveQuery, [tenantId, cutoffDate, archiveId, destination]);

      // Optionally delete original logs
      if (delete_after_archive) {
        const deleteQuery = `
          DELETE FROM tenant_audit_logs 
          WHERE tenant_id = $1 AND created_at < $2
        `;
        await client.query(deleteQuery, [tenantId, cutoffDate]);
      }

      // Record the archive operation itself
      await client.query(`
        INSERT INTO tenant_audit_logs (tenant_id, user_id, action, entity_type, entity_id, details)
        VALUES ($1, $2, 'AUDIT_LOG_ARCHIVED', 'audit_archive', $3, $4)
      `, [
        tenantId,
        req.user.id || req.user.userId,
        archiveId,
        JSON.stringify({
          logs_archived: logsToArchive,
          cutoff_date: cutoffDate.toISOString(),
          export_format,
          destination,
          deleted_originals: delete_after_archive
        })
      ]);

      await client.query('COMMIT');

      // Track feature usage
      await incrementFeatureUsage(tenantId, FEATURES.AUDIT_LOG_ARCHIVAL);

      console.log(`✅ Archived ${logsToArchive} audit logs for tenant ${tenantId}`);

      res.json({
        success: true,
        data: {
          archive_id: archiveId,
          archived_count: logsToArchive,
          cutoff_date: cutoffDate.toISOString(),
          export_format,
          destination,
          deleted_originals: delete_after_archive,
          // Include preview of archived data (first 10 records)
          preview: archivedLogs.slice(0, 10)
        }
      });

    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

  } catch (error) {
    console.error('Error archiving audit logs:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to archive audit logs',
      details: error.message
    });
  }
});

/**
 * GET /tenant/audit-logs/archives - List all archive batches
 * Enterprise Feature: audit_log_archival
 */
app.get('/tenant/audit-logs/archives', authenticateToken, requireFeature(FEATURES.AUDIT_LOG_ARCHIVAL), async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { limit = 20, offset = 0 } = req.query;

    const query = `
      SELECT 
        archive_id,
        COUNT(*) as log_count,
        MIN(created_at) as earliest_log,
        MAX(created_at) as latest_log,
        MIN(archived_at) as archived_at,
        export_destination
      FROM tenant_audit_logs_archive
      WHERE tenant_id = $1
      GROUP BY archive_id, export_destination
      ORDER BY MIN(archived_at) DESC
      LIMIT $2 OFFSET $3
    `;

    const result = await pool.query(query, [tenantId, parseInt(limit), parseInt(offset)]);

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    // Table might not exist yet
    if (error.code === '42P01') {
      return res.json({
        success: true,
        data: [],
        message: 'No archives exist yet'
      });
    }
    console.error('Error listing archive batches:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to list archive batches'
    });
  }
});

/**
 * GET /tenant/audit-logs/archives/:archiveId - Get archived logs from a specific batch
 * Enterprise Feature: audit_log_archival
 */
app.get('/tenant/audit-logs/archives/:archiveId', authenticateToken, requireFeature(FEATURES.AUDIT_LOG_ARCHIVAL), async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { archiveId } = req.params;
    const { limit = 100, offset = 0 } = req.query;

    const query = `
      SELECT * FROM tenant_audit_logs_archive
      WHERE tenant_id = $1 AND archive_id = $2
      ORDER BY created_at DESC
      LIMIT $3 OFFSET $4
    `;

    const result = await pool.query(query, [tenantId, archiveId, parseInt(limit), parseInt(offset)]);

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('Error fetching archived logs:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch archived logs'
    });
  }
});

/**
 * POST /tenant/audit-logs/export - Export audit logs to external storage
 * Enterprise Feature: audit_log_export
 */
app.post('/tenant/audit-logs/export', authenticateToken, requireFeature(FEATURES.AUDIT_LOG_EXPORT), async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const {
      start_date,
      end_date,
      format = 'json', // json, csv
      include_archived = false
    } = req.body;

    // Only admins can export
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can export audit logs'
      });
    }

    const startDate = start_date ? new Date(start_date) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const endDate = end_date ? new Date(end_date) : new Date();

    // Fetch logs from main table
    let query = `
      SELECT 
        tal.id,
        tal.action,
        tal.entity_type,
        tal.entity_id,
        tal.details,
        tal.ip_address,
        tal.user_agent,
        tal.created_at,
        u.name as user_name,
        u.email as user_email
      FROM tenant_audit_logs tal
      LEFT JOIN users u ON tal.user_id = u.id
      WHERE tal.tenant_id = $1 
        AND tal.created_at >= $2 
        AND tal.created_at <= $3
      ORDER BY tal.created_at DESC
    `;

    const logs = [];
    const mainResult = await pool.query(query, [tenantId, startDate, endDate]);
    logs.push(...mainResult.rows.map(row => ({ ...row, source: 'active' })));

    // Optionally include archived logs
    if (include_archived) {
      try {
        const archiveQuery = `
          SELECT 
            tala.id,
            tala.action,
            tala.entity_type,
            tala.entity_id,
            tala.details,
            tala.ip_address,
            tala.user_agent,
            tala.created_at,
            u.name as user_name,
            u.email as user_email
          FROM tenant_audit_logs_archive tala
          LEFT JOIN users u ON tala.user_id = u.id
          WHERE tala.tenant_id = $1 
            AND tala.created_at >= $2 
            AND tala.created_at <= $3
          ORDER BY tala.created_at DESC
        `;
        const archiveResult = await pool.query(archiveQuery, [tenantId, startDate, endDate]);
        logs.push(...archiveResult.rows.map(row => ({ ...row, source: 'archived' })));
      } catch (err) {
        // Archive table might not exist
        console.log('No archive table exists yet');
      }
    }

    // Sort all logs by date
    logs.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // Track feature usage
    await incrementFeatureUsage(tenantId, FEATURES.AUDIT_LOG_EXPORT);

    // Format response based on requested format
    if (format === 'csv') {
      const headers = ['id', 'action', 'entity_type', 'entity_id', 'user_name', 'user_email', 'ip_address', 'created_at', 'source'];
      // toCsv quotes every cell and neutralises cells that start with = + - @ (user names / e-mails are user controlled)
      const csvContent = toCsv(headers, logs.map(log => headers.map(h => log[h] || '')));

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename=audit-logs-${tenantId}-${Date.now()}.csv`);
      return res.send(csvContent);
    }

    // Default JSON response
    res.json({
      success: true,
      data: {
        logs,
        total: logs.length,
        date_range: {
          start: startDate.toISOString(),
          end: endDate.toISOString()
        },
        includes_archived: include_archived
      }
    });

  } catch (error) {
    console.error('Error exporting audit logs:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to export audit logs'
    });
  }
});

/**
 * DELETE /tenant/audit-logs/flush - Permanently delete old audit logs
 * Enterprise Feature: audit_log_archival (with special permission)
 * 
 * WARNING: This is a destructive operation. Logs should be archived first.
 */
app.delete('/tenant/audit-logs/flush', authenticateToken, requireFeature(FEATURES.AUDIT_LOG_ARCHIVAL), async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { older_than_days = 365, confirm = false } = req.body;

    // Only global_admin or tenant_admin can flush logs
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only tenant administrators can permanently delete audit logs'
      });
    }

    if (!confirm) {
      return res.status(400).json({
        success: false,
        error: 'You must confirm this destructive operation by setting confirm: true'
      });
    }

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - older_than_days);

    // Count logs to be deleted
    const countQuery = `
      SELECT COUNT(*) as count 
      FROM tenant_audit_logs 
      WHERE tenant_id = $1 AND created_at < $2
    `;
    const countResult = await pool.query(countQuery, [tenantId, cutoffDate]);
    const logsToDelete = parseInt(countResult.rows[0].count);

    if (logsToDelete === 0) {
      return res.json({
        success: true,
        message: 'No logs to flush',
        deleted_count: 0
      });
    }

    // Record the flush operation BEFORE deleting
    await pool.query(`
      INSERT INTO tenant_audit_logs (tenant_id, user_id, action, entity_type, entity_id, details)
      VALUES ($1, $2, 'AUDIT_LOG_FLUSHED', 'audit_flush', $3, $4)
    `, [
      tenantId,
      req.user.id || req.user.userId,
      `flush_${Date.now()}`,
      JSON.stringify({
        logs_deleted: logsToDelete,
        cutoff_date: cutoffDate.toISOString(),
        older_than_days
      })
    ]);

    // Delete the logs
    const deleteQuery = `
      DELETE FROM tenant_audit_logs 
      WHERE tenant_id = $1 AND created_at < $2
    `;
    await pool.query(deleteQuery, [tenantId, cutoffDate]);

    // Track feature usage
    await incrementFeatureUsage(tenantId, FEATURES.AUDIT_LOG_ARCHIVAL);

    console.log(`⚠️ FLUSHED ${logsToDelete} audit logs for tenant ${tenantId}`);

    res.json({
      success: true,
      data: {
        deleted_count: logsToDelete,
        cutoff_date: cutoffDate.toISOString(),
        message: 'Audit logs permanently deleted. This action cannot be undone.'
      }
    });

  } catch (error) {
    console.error('Error flushing audit logs:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to flush audit logs'
    });
  }
});

/**
 * GET /tenant/audit-logs/retention-policy - Get audit log retention settings
 */
app.get('/tenant/audit-logs/retention-policy', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);

    // Check if tenant has archival feature
    const hasArchival = await checkFeatureAccess(tenantId, FEATURES.AUDIT_LOG_ARCHIVAL);

    // Get current log counts
    const statsQuery = `
      SELECT 
        COUNT(*) as total_logs,
        MIN(created_at) as oldest_log,
        MAX(created_at) as newest_log
      FROM tenant_audit_logs
      WHERE tenant_id = $1
    `;
    const statsResult = await pool.query(statsQuery, [tenantId]);

    res.json({
      success: true,
      data: {
        archival_enabled: hasArchival.allowed,
        retention_days: hasArchival.allowed ? 'unlimited' : 90,
        stats: {
          total_logs: parseInt(statsResult.rows[0].total_logs) || 0,
          oldest_log: statsResult.rows[0].oldest_log,
          newest_log: statsResult.rows[0].newest_log
        },
        features: {
          can_archive: hasArchival.allowed,
          can_export: (await checkFeatureAccess(tenantId, FEATURES.AUDIT_LOG_EXPORT)).allowed,
          can_customize_retention: hasArchival.allowed
        },
        upgrade_message: hasArchival.allowed ? null : 'Upgrade to Enterprise plan to archive logs to cold storage and customize retention policies'
      }
    });

  } catch (error) {
    console.error('Error fetching retention policy:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch retention policy'
    });
  }
});

/**
 * POST /tenant/upgrade-plan - Upgrade tenant plan
 * Triggers email notification and updates limits immediately
 */
app.post('/tenant/upgrade-plan', authenticateToken, async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    const { newPlan } = req.body;
    
    // Only admins can upgrade plans
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Only admins can upgrade plans'
      });
    }
    
    // Validate plan
    const validPlans = ['free', 'starter', 'professional', 'enterprise'];
    if (!validPlans.includes(newPlan)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid plan. Must be one of: ' + validPlans.join(', ')
      });
    }
    
    // Get current plan
    const currentResult = await pool.query(
      'SELECT plan FROM tenants WHERE id = $1',
      [tenantId]
    );
    
    if (currentResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Tenant not found'
      });
    }
    
    const oldPlan = currentResult.rows[0].plan;

    // On a hosted install with enforced plans an organization cannot pick a paid tier for itself (no billing happens here):
    // platform administrators assign those through PUT /tenant/subscription. Self-hosted installs are unrestricted.
    if (isPlanEnforcementEnabled() && !isGlobalAdmin(req.user) && newPlan !== 'free') {
      return res.status(403).json({
        success: false,
        error: 'Paid plans are assigned by a platform administrator. Contact sales to change your plan.'
      });
    }
    
    if (oldPlan === newPlan) {
      return res.status(400).json({
        success: false,
        error: 'Tenant is already on this plan'
      });
    }
    
    // Update plan in database
    await pool.query(
      'UPDATE tenants SET plan = $1, updated_at = NOW() WHERE id = $2',
      [newPlan, tenantId]
    );
    
    // keep the subscription row (read by usage limits and plan lists) in step with tenants.plan
    const newPlanRow = (await pool.query('SELECT id, name, price_monthly FROM subscription_plans WHERE id = $1', [newPlan])).rows[0];
    if (newPlanRow) {
      const synced = await pool.query(
        `UPDATE tenant_subscriptions SET plan_id = $1, plan_name = $2, price_per_month = $3, updated_at = NOW() WHERE tenant_id = $4`,
        [newPlanRow.id, newPlanRow.name, newPlanRow.price_monthly, tenantId]
      );
      if (synced.rowCount === 0) {
        await pool.query(
          `INSERT INTO tenant_subscriptions (tenant_id, plan_id, plan_name, billing_cycle, price_per_month, status, created_by)
           VALUES ($1, $2, $3, 'monthly', $4, 'active', $5)`,
          [tenantId, newPlanRow.id, newPlanRow.name, newPlanRow.price_monthly, req.user.userId || req.user.id || null]
        );
      }
    }

    // Record upgrade history
    await pool.query(
      `INSERT INTO plan_upgrade_history (tenant_id, old_plan, new_plan, upgraded_by, upgraded_at)
       VALUES ($1, $2, $3, $4, NOW())`,
      [tenantId, oldPlan, newPlan, req.user.id]
    );
    
    // Clear feature cache for immediate effect
    const { clearTenantCache } = await import('../../shared/feature-gating.js');
    await clearTenantCache(tenantId);
    
    // Trigger upgrade email notification (async - don't wait)
    import('../notification-service/jobs/quota-monitor.js')
      .then(module => module.sendPlanUpgradeEmail(tenantId, oldPlan, newPlan))
      .catch(err => console.error('Failed to send upgrade email:', err));
    
    console.log(`✅ Tenant ${tenantId} upgraded from ${oldPlan} to ${newPlan}`);
    
    res.json({
      success: true,
      message: 'Plan upgraded successfully',
      data: {
        tenant_id: tenantId,
        old_plan: oldPlan,
        new_plan: newPlan,
        upgraded_at: new Date().toISOString()
      }
    });
    
  } catch (error) {
    console.error('Error upgrading plan:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to upgrade plan'
    });
  }
});

// NOTE: GET /tenant/usage-limits is defined once, near the top (the plan-limits version). A second
// definition used to live here and was unreachable.

// Platform administration: Quick settings, migrations status, setup status, operations overview, tenant reports.
registerPlatformAdminRoutes(app, {
  pool, authenticateToken, isGlobalAdmin, isTenantAdmin,
  serviceUrl: (key) => require('../../shared/service-registry.cjs').serviceUrl(key),
});

// Landing-page "I'm interested" sign-ups (public POST /interest, platform-admin list).
registerInterestRoutes(app, { pool, authenticateToken, isGlobalAdmin });

// Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
uuidParams(app, 'id', 'userId', 'invitationId', 'archiveId'); // a malformed id is a 404, not a database error
watchPool(pool);
app.use(createErrorHandler({ service: 'tenant' }));

app.listen(PORT, () => {
  console.log(`🏢 Tenant Service running on port ${PORT}`);
  // Honours each tenant's stored audit_log_retention_days (see shared/audit-retention.js); AUDIT_RETENTION_JOB=off disables it.
  if (process.env.NODE_ENV !== 'test') startAuditRetentionJob(pool);
});

export default app;
