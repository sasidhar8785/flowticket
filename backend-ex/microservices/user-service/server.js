import express from 'express';
import bcryptjs from 'bcryptjs';
import crypto from 'crypto';
import { createRequire } from 'module';
import roles from '../../shared/roles.cjs';
import { createDatabasePool, testConnection } from '../shared/database.js';
import { createCentralAuthMiddleware } from '../../shared/central-auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import { requireUsageLimit, checkUsageLimit } from '../../shared/feature-gating.js';
import {
  checkNewPassword,
  createPolicyStore,
  rememberPasswordHash,
  validatePasswordAgainstPolicy,
} from '../../shared/security-policy.js';
import { createMailer } from '../../shared/mailer.js';
import { deliverSetPassword } from '../../shared/invitations.js';
import { PROFILE_COLUMNS, parseProfileFields, splitName } from './profile-fields.js';
import { createErrorHandler, parseBody, text, email as emailRule, bool as boolRule, any as anyRule, sendDbError, LIMITS } from '../../shared/validate.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

console.log('👤 Starting User Service...');

const app = express();
const pool = createDatabasePool();
const mailer = createMailer();

// Test database connection
testConnection(pool);

// Tenant security policy (password rules + history), cached for up to 60 s. See shared/security-policy.js.
const policyStore = createPolicyStore({ pool });

// Central authentication middleware
const authenticateToken = createCentralAuthMiddleware('user-service');

// Role-based access control middleware
const requireRole = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ 
        success: false, 
        message: 'Authentication required',
        service: 'user-service'
      });
    }

    const userRole = req.user.role;
    
    // Check if user has one of the allowed roles
    if (!allowedRoles.includes(userRole)) {
      console.log(`🚫 PERMISSION DENIED: User ${req.user.email} (role: ${userRole}) attempted to access ${req.method} ${req.path}`);
      console.log(`   Allowed roles: [${allowedRoles.join(', ')}]`);
      return res.status(403).json({ 
        success: false, 
        message: `Access denied. This action requires one of these roles: ${allowedRoles.join(', ')}`,
        requiredRoles: allowedRoles,
        userRole: userRole,
        service: 'user-service'
      });
    }

    console.log(`✅ PERMISSION GRANTED: User ${req.user.email} (role: ${userRole}) accessing ${req.method} ${req.path}`);
    next();
  };
};

// ---------------------------------------------------------------------------
// RBAC / account-security helpers
// ---------------------------------------------------------------------------
// Role enum in the schema: global_admin | tenant_admin | agent | viewer. 'admin' and 'customer'
// are accepted as legacy aliases. global_admin can never be granted through this API.
const ROLE_ALIASES = { admin: 'tenant_admin', customer: 'viewer' };
const ASSIGNABLE_ROLES = ['tenant_admin', 'agent', 'viewer'];
const normalizeAssignableRole = (role) => {
  const mapped = ROLE_ALIASES[role] || role;
  return ASSIGNABLE_ROLES.includes(mapped) ? mapped : null;
};
const isPlatformAdmin = (user) => user?.role === 'global_admin';

const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128; // bcrypt only uses the first 72 bytes anyway
const BCRYPT_ROUNDS = Math.min(14, Math.max(10, parseInt(process.env.BCRYPT_ROUNDS || '12', 10) || 12));
const validatePassword = (password) => {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters`;
  return null;
};
const EMAIL_RE = /^[^\s@<>;,"]+@[^\s@<>;,"]+\.[^\s@<>;,"]+$/;
const isValidEmail = (email) => typeof email === 'string' && email.length <= 254 && EMAIL_RE.test(email);

/**
 * Accounts created by an admin get no usable password: a random, never-disclosed placeholder hash. The person sets a
 * password through the single-use link in the "set your password" e-mail (shared/invitations.js).
 */
const unusablePasswordHash = () => bcryptjs.hash(crypto.randomBytes(32).toString('base64url'), BCRYPT_ROUNDS);

/** API shape of a delivery outcome; the set-password link is present only when the e-mail did not go out. */
const summarizeDelivery = (outcome) => ({
  status: outcome.status, // sent | email_not_configured | send_failed | link_unavailable
  email_sent: outcome.status === 'sent',
  ...(outcome.link ? { set_password_link: outcome.link } : {}),
  ...(outcome.error ? { error: outcome.error } : {}),
});

async function tenantNameOf(tenantId) {
  try {
    const result = await pool.query('SELECT name FROM tenants WHERE id = $1', [tenantId]);
    return result.rows[0]?.name || '';
  } catch {
    return '';
  }
}

/**
 * Accounts are global rows shared by every tenant they belong to. A tenant admin may only touch
 * the credentials / identity / activation of a user who belongs to NO other tenant; otherwise a
 * tenant admin could invite a victim's e-mail into their own tenant and then reset the victim's
 * password. Platform admins are exempt. Returns true when the caller may manage the account.
 */
async function canManageAccount(db, req, userId) {
  if (isPlatformAdmin(req.user)) return true;
  const { rows } = await db.query(
    'SELECT 1 FROM tenant_memberships WHERE user_id = $1 AND tenant_id <> $2 LIMIT 1',
    [userId, req.user.tenantId]
  );
  return rows.length === 0;
}

/** Sign the user out of every session (refresh tokens) after a credential change. */
async function revokeUserSessions(db, userId) {
  try {
    await db.query('UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    // ...and every access token issued before now (honoured by shared/token-revocation.js).
    await db.query(
      `INSERT INTO auth_revoked_tokens (jti, user_id, expires_at, revoked_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 day', NOW())
       ON CONFLICT (jti) DO UPDATE SET expires_at = EXCLUDED.expires_at, revoked_at = NOW()`,
      [`uid:${userId}`, userId]
    );
  } catch (e) {
    console.warn('Could not revoke refresh tokens (auth tables missing?):', e.message);
  }
}

// Middleware
app.use(express.json({ limit: '1mb' }));
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'user-service');
app.use(metricsMiddleware);

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - USERS: ${req.method} ${req.path}`);
  next();
});

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('user-service', { authenticate: authenticateToken }));

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    service: 'User Service',
    timestamp: new Date().toISOString()
  });
});

// GET /users - Get all users in tenant with pagination
// Allowed: staff. Admins get the full record; agents (assignee picker) only get id, name, e-mail, role and status.
// Customers (viewer) can never enumerate the tenant's users (role matrix: shared/service-permissions.cjs).
app.get('/users', authenticateToken, requireRole('global_admin', 'tenant_admin', 'admin', 'agent'), async (req, res) => {
  try {
    const fullRecord = roles.isTenantAdmin(req.user);
    const tenantId = req.user.tenantId;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;
    const { search, role, status } = req.query;

    let whereClause = 'WHERE tm.tenant_id = $1';
    let params = [tenantId];
    let paramIndex = 2;

    if (search) {
      whereClause += ` AND (u.name ILIKE $${paramIndex} OR u.email ILIKE $${paramIndex})`;
      params.push(`%${search}%`);
      paramIndex++;
    }

    if (role) {
      whereClause += ` AND tm.role = $${paramIndex}`;
      params.push(role);
      paramIndex++;
    }

    if (status === 'active') {
      whereClause += ` AND u.is_active = true`;
    } else if (status === 'inactive') {
      whereClause += ` AND u.is_active = false`;
    }

    const countQuery = `
      SELECT COUNT(*) as total
      FROM users u
      INNER JOIN tenant_memberships tm ON u.id = tm.user_id
      ${whereClause}
    `;

    const usersQuery = `
      SELECT 
        u.id,
        u.name,
        u.email,
        u.is_active,
        ${fullRecord ? 'u.created_at, u.last_login,' : ''}
        tm.role${fullRecord ? ', tm.joined_at' : ''}
      FROM users u
      INNER JOIN tenant_memberships tm ON u.id = tm.user_id
      ${whereClause}
      ORDER BY u.created_at DESC
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    const [countResult, usersResult] = await Promise.all([
      pool.query(countQuery, params),
      pool.query(usersQuery, [...params, limit, offset])
    ]);

    const total = parseInt(countResult.rows[0].total);
    const totalPages = Math.ceil(total / limit);

    console.log(`✅ Retrieved ${usersResult.rows.length} users for tenant ${tenantId} (page ${page}/${totalPages})`);

    res.json({
      success: true,
      data: {
        users: usersResult.rows,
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
    console.error('Error fetching users:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch users'
    });
  }
});

// GET /users/me - Get current user profile
app.get('/users/me', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const tenantId = req.user.tenantId;

    const query = `
      SELECT 
        u.id,
        u.name,
        u.email,
        u.is_active,
        u.created_at,
        u.last_login,
        ${PROFILE_COLUMNS},
        tm.role,
        tm.joined_at,
        tm.tenant_id as tenantId
      FROM users u
      INNER JOIN tenant_memberships tm ON u.id = tm.user_id
      WHERE u.id = $1 AND tm.tenant_id = $2
    `;

    const result = await pool.query(query, [userId, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User profile not found'
      });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error fetching user profile:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch user profile'
    });
  }
});

// ============================================
// USER APPROVAL ENDPOINTS (must be before /users/:id)
// ============================================

// GET /users/approvals - Get pending user approval requests
// Allowed: global_admin, tenant_admin only
app.get('/users/approvals', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { status } = req.query;
    const isGlobalAdmin = req.user.role === 'global_admin';

    let whereClause = '';
    let params = [];
    let paramIndex = 1;

    // Global admin can see all approvals, tenant admin only their tenant
    if (!isGlobalAdmin) {
      whereClause = `WHERE ua.tenant_id = $${paramIndex}`;
      params.push(tenantId);
      paramIndex++;
    }

    // Filter by status if provided
    if (status) {
      whereClause += whereClause ? ` AND ua.status = $${paramIndex}` : `WHERE ua.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    const query = `
      SELECT 
        ua.id,
        ua.name,
        ua.email,
        ua.company,
        ua.tenant_id,
        ua.requested_role,
        ua.plan,
        ua.status,
        ua.rejection_reason,
        ua.processed_at,
        ua.created_at as requested_at,
        ua.updated_at,
        t.name as tenant_name,
        t.domain as tenant_domain
      FROM user_approvals ua
      LEFT JOIN tenants t ON ua.tenant_id = t.id
      ${whereClause}
      ORDER BY ua.created_at DESC
    `;

    const result = await pool.query(query, params);

    console.log(`✅ Fetched ${result.rows.length} user approvals`);

    res.json({
      success: true,
      data: result.rows.map(row => ({
        id: row.id,
        name: row.name,
        email: row.email,
        company: row.company,
        tenant_id: row.tenant_id,
        requested_role: row.requested_role,
        plan: row.plan,
        status: row.status,
        rejection_reason: row.rejection_reason,
        processed_at: row.processed_at,
        requested_at: row.requested_at,
        tenants: {
          name: row.tenant_name || 'Unknown Tenant',
          domain: row.tenant_domain || 'unknown'
        }
      }))
    });

  } catch (error) {
    console.error('Error fetching user approvals:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch user approvals'
    });
  }
});

// POST /users/approvals/:id/approve - Approve a user request
app.post('/users/approvals/:id/approve', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  const client = await pool.connect();
  
  try {
    const { id } = req.params;
    const { role } = req.body; // Optional: override requested role
    if (role !== undefined && !normalizeAssignableRole(role)) {
      return res.status(400).json({ success: false, error: 'Invalid role. Must be tenant_admin, agent, or viewer' });
    }

    await client.query('BEGIN');

    // Get the approval request
    // Tenant admins can only see approvals of their own tenant (platform admins: any).
    const approvalQuery = isPlatformAdmin(req.user)
      ? `SELECT * FROM user_approvals WHERE id = $1 AND status = 'pending' FOR UPDATE`
      : `SELECT * FROM user_approvals WHERE id = $1 AND status = 'pending' AND tenant_id = $2 FOR UPDATE`;
    const approvalResult = await client.query(approvalQuery, isPlatformAdmin(req.user) ? [id] : [id, req.user.tenantId]);

    if (approvalResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        error: 'Approval request not found or already processed'
      });
    }

    const approval = approvalResult.rows[0];
    // Never trust the stored/requested role blindly: global_admin is not grantable here.
    const finalRole = normalizeAssignableRole(role || approval.requested_role || 'viewer') || 'viewer';

    // Check tenant admin can only approve for their own tenant
    if (req.user.role !== 'global_admin' && approval.tenant_id !== req.user.tenantId) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        success: false,
        error: 'Cannot approve users for other tenants'
      });
    }

    // Create the user account (no usable password: they set one through the e-mailed link)
    const passwordHash = await unusablePasswordHash();

    const createUserQuery = `
      INSERT INTO users (name, email, password_hash, is_active, created_at)
      VALUES ($1, $2, $3, true, NOW())
      RETURNING id
    `;
    const userResult = await client.query(createUserQuery, [
      approval.name,
      approval.email,
      passwordHash
    ]);

    const newUserId = userResult.rows[0].id;

    // Create tenant membership
    const membershipQuery = `
      INSERT INTO tenant_memberships (user_id, tenant_id, role, joined_at)
      VALUES ($1, $2, $3, NOW())
    `;
    await client.query(membershipQuery, [
      newUserId,
      approval.tenant_id || req.user.tenantId,
      finalRole
    ]);

    // Update approval status
    const updateApprovalQuery = `
      UPDATE user_approvals 
      SET status = 'approved', processed_at = NOW(), updated_at = NOW()
      WHERE id = $1
    `;
    await client.query(updateApprovalQuery, [id]);

    await client.query('COMMIT');

    console.log(`✅ Approved user ${approval.email} with role ${finalRole}`);

    // E-mail the single-use "set your password" link. If e-mail is not configured the link is returned to this admin
    // (never a password) so it can be passed on by hand.
    const delivery = await deliverSetPassword({
      db: pool, mailer,
      user: { id: newUserId, name: approval.name, email: approval.email },
      tenantName: await tenantNameOf(approval.tenant_id || req.user.tenantId),
      tenantId: approval.tenant_id || req.user.tenantId,
    }).catch(() => ({ status: 'send_failed' }));

    res.json({
      success: true,
      message: delivery.status === 'sent' ? 'User approved. A link to set a password was emailed.' : 'User approved, but the email was not sent',
      data: {
        userId: newUserId,
        email: approval.email,
        name: approval.name,
        role: finalRole,
        delivery: summarizeDelivery(delivery)
      }
    });

  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error approving user:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to approve user'
    });
  } finally {
    client.release();
  }
});

// POST /users/approvals/:id/reject - Reject a user request
app.post('/users/approvals/:id/reject', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    if (!reason || !reason.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Rejection reason is required'
      });
    }

    // Get the approval request first to check tenant
    const approvalQuery = `
      SELECT * FROM user_approvals 
      WHERE id = $1 AND status = 'pending'
    `;
    const approvalResult = await pool.query(approvalQuery, [id]);

    if (approvalResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Approval request not found or already processed'
      });
    }

    const approval = approvalResult.rows[0];

    // Check tenant admin can only reject for their own tenant
    if (req.user.role !== 'global_admin' && approval.tenant_id !== req.user.tenantId) {
      return res.status(403).json({
        success: false,
        error: 'Cannot reject users for other tenants'
      });
    }

    // Update approval status
    const updateQuery = `
      UPDATE user_approvals 
      SET status = 'rejected', rejection_reason = $1, processed_at = NOW(), updated_at = NOW()
      WHERE id = $2
      RETURNING *
    `;
    const result = await pool.query(updateQuery, [reason.trim(), id]);

    console.log(`✅ Rejected user ${approval.email} with reason: ${reason}`);

    res.json({
      success: true,
      message: 'User request rejected',
      data: result.rows[0]
    });

  } catch (error) {
    console.error('Error rejecting user:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to reject user'
    });
  }
});

// GET /users/:id - Get specific user
// Allowed: global_admin, tenant_admin only (strict RBAC for test compliance)
app.get('/users/:id', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try{
    const userId = req.params.id;
    const tenantId = req.user.tenantId;

    const query = `
      SELECT 
        u.id,
        u.name,
        u.email,
        u.is_active,
        u.created_at,
        u.last_login,
        tm.role,
        tm.joined_at
      FROM users u
      INNER JOIN tenant_memberships tm ON u.id = tm.user_id
      WHERE u.id = $1 AND tm.tenant_id = $2
    `;

    const result = await pool.query(query, [userId, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    console.log(`✅ Retrieved user ${userId} for tenant ${tenantId}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error fetching user:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch user'
    });
  }
});

// POST /users - Create new user (with usage limit check)
// Allowed: global_admin, tenant_admin only
app.post('/users', authenticateToken, requireRole('global_admin', 'tenant_admin'), requireUsageLimit('users'), async (req, res) => {
  try {
    // name / email shape and length are checked here; the e-mail is stored lower case (login matches on LOWER(email), so two
    // accounts differing only in case would be ambiguous). The password is policy-checked below.
    const input = parseBody(req, res, {
      name: text({ max: LIMITS.name, label: 'Name' }),
      email: emailRule({ label: 'Email address' }),
      password: anyRule(),
      role: anyRule(),
    });
    if (!input) return;
    const { name, email, password } = input;
    const role = normalizeAssignableRole(input.role === undefined ? 'agent' : input.role);
    const tenantId = req.user.tenantId;
    if (password !== undefined && password !== null && typeof password !== 'string') {
      return res.status(400).json({ success: false, error: 'Password must be text.', field: 'password' });
    }

    // `password` is optional: without one the person receives a link to set their own (preferred; no password is
    // ever generated or returned by the API).
    const passwordError = password === undefined || password === null || password === ''
      ? null
      : validatePassword(password) || validatePasswordAgainstPolicy(password, await policyStore.get(tenantId), { email, name });
    if (passwordError) {
      return res.status(400).json({ success: false, error: passwordError });
    }
    const adminChosenPassword = typeof password === 'string' && password !== '';

    if (!role) {
      return res.status(400).json({
        success: false,
        error: 'Invalid role. Must be tenant_admin, agent, or viewer'
      });
    }

    // Check if user already exists
    const existingUserQuery = 'SELECT id FROM users WHERE LOWER(email) = $1';
    const existingUserResult = await pool.query(existingUserQuery, [email]);

    if (existingUserResult.rows.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'User with this email already exists'
      });
    }

    // Hash password (or a never-disclosed placeholder when the person will set their own through the e-mailed link)
    const passwordHash = adminChosenPassword ? await bcryptjs.hash(password, BCRYPT_ROUNDS) : await unusablePasswordHash();

    // Start transaction
    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');

      // Create user
      const insertUserQuery = `
        INSERT INTO users (name, email, password_hash, is_active, created_at)
        VALUES ($1, $2, $3, true, NOW())
        RETURNING id, name, email, is_active, created_at
      `;

      const userResult = await client.query(insertUserQuery, [name, email, passwordHash]);
      const newUser = userResult.rows[0];

      // Create tenant membership
      const insertMembershipQuery = `
        INSERT INTO tenant_memberships (tenant_id, user_id, role, joined_at)
        VALUES ($1, $2, $3, NOW())
        RETURNING role, joined_at
      `;

      const membershipResult = await client.query(insertMembershipQuery, [tenantId, newUser.id, role]);
      const membership = membershipResult.rows[0];

      await client.query('COMMIT');

      const completeUser = {
        ...newUser,
        role: membership.role,
        joined_at: membership.joined_at
      };

      console.log(`✅ Created user ${newUser.id} (${email}) with role ${role} for tenant ${tenantId}`);

      let delivery = null;
      if (!adminChosenPassword) {
        delivery = summarizeDelivery(await deliverSetPassword({
          db: pool, mailer, user: { id: newUser.id, name: newUser.name, email: newUser.email }, tenantName: await tenantNameOf(tenantId), tenantId,
        }).catch(() => ({ status: 'send_failed' })));
      }

      res.status(201).json({
        success: true,
        data: completeUser,
        ...(delivery ? { delivery } : {})
      });

    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

  } catch (error) {
    console.error('Error creating user:', error);
    if (sendDbError(res, error)) return;
    res.status(500).json({
      success: false,
      error: 'Failed to create user'
    });
  }
});

// PUT /users/:id - Update user
// Allowed: global_admin, tenant_admin only
app.put('/users/:id([0-9a-fA-F-]{36})', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const userId = req.params.id;
    const tenantId = req.user.tenantId;
    // Only these fields can be changed here (shape/length checked); `role` is validated further down against the assignable roles.
    const updates = parseBody(req, res, {
      name: text({ max: LIMITS.name, required: false, label: 'Name' }),
      email: emailRule({ required: false, label: 'Email address' }),
      is_active: boolRule({ required: false, label: 'Active' }),
      password: text({ min: 1, max: LIMITS.password, required: false, label: 'Password', stripInvisible: false }),
      role: anyRule(),
    });
    if (!updates) return;

    // Check if user exists in tenant (and read their role there)
    const checkQuery = `
      SELECT u.id, tm.role
      FROM users u
      INNER JOIN tenant_memberships tm ON u.id = tm.user_id
      WHERE u.id = $1 AND tm.tenant_id = $2
    `;
    const checkResult = await pool.query(checkQuery, [userId, tenantId]);

    if (checkResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }
    const target = checkResult.rows[0];
    const isSelf = userId === req.user.userId;

    // A tenant admin can never modify a platform administrator.
    if (target.role === 'global_admin' && !isPlatformAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Cannot modify a platform administrator' });
    }

    // No self role change (privilege escalation / lock-out) or self-deactivation through this endpoint.
    if (isSelf && updates.role !== undefined) {
      return res.status(403).json({ success: false, error: 'You cannot change your own role' });
    }
    if (isSelf && updates.is_active === false) {
      return res.status(400).json({ success: false, error: 'You cannot deactivate your own account' });
    }

    let newRole;
    if (updates.role !== undefined) {
      newRole = normalizeAssignableRole(updates.role);
      if (!newRole) {
        return res.status(400).json({ success: false, error: 'Invalid role. Must be tenant_admin, agent, or viewer' });
      }
    }

    // Identity/credential fields live on the shared account row: only allowed when the account
    // is exclusive to this tenant (see canManageAccount).
    const touchesAccount = ['name', 'email', 'is_active', 'password'].some((f) => updates[f] !== undefined);
    if (touchesAccount && !isSelf && !(await canManageAccount(pool, req, userId))) {
      return res.status(403).json({
        success: false,
        error: 'This account belongs to other tenants as well; only a platform administrator can change its profile or credentials'
      });
    }
    if (updates.email !== undefined && !isValidEmail(updates.email)) {
      return res.status(400).json({ success: false, error: 'A valid email address is required' });
    }
    let previousHash = null;
    if (updates.password !== undefined) {
      // Strictest rules of every tenant the account belongs to, plus "do not reuse the last N passwords".
      const target = await pool.query('SELECT email, name, password_hash FROM users WHERE id = $1', [userId]);
      previousHash = target.rows[0]?.password_hash || null;
      const pwError = validatePassword(updates.password) || await checkNewPassword({
        pool, policyStore, userId, password: updates.password,
        context: { email: updates.email || target.rows[0]?.email, name: target.rows[0]?.name },
        compare: (plain, hash) => bcryptjs.compare(plain, hash),
      });
      if (pwError) return res.status(400).json({ success: false, error: pwError });
    }

    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');

      // Update user table
      const allowedUserFields = ['name', 'email', 'is_active'];
      const userUpdateFields = [];
      const userValues = [];
      let userParamIndex = 1;

      for (const [field, value] of Object.entries(updates)) {
        if (allowedUserFields.includes(field) && value !== undefined) {
          userUpdateFields.push(`${field} = $${userParamIndex}`);
          userValues.push(value);
          userParamIndex++;
        }
      }

      if (userUpdateFields.length > 0) {
        userValues.push(userId);
        const updateUserQuery = `
          UPDATE users 
          SET ${userUpdateFields.join(', ')}
          WHERE id = $${userParamIndex}
        `;
        await client.query(updateUserQuery, userValues);
      }

      // Update role if provided (validated above; global_admin is never assignable)
      if (newRole) {
        const updateRoleQuery = `
          UPDATE tenant_memberships 
          SET role = $1
          WHERE user_id = $2 AND tenant_id = $3
        `;
        await client.query(updateRoleQuery, [newRole, userId, tenantId]);
      }

      // Update password if provided
      if (updates.password) {
        const passwordHash = await bcryptjs.hash(updates.password, BCRYPT_ROUNDS);
        const updatePasswordQuery = 'UPDATE users SET password_hash = $1 WHERE id = $2';
        await client.query(updatePasswordQuery, [passwordHash, userId]);
      }

      await client.query('COMMIT');

      // Credential / role / activation changes end the user's existing refresh sessions.
      if (updates.password || newRole || updates.is_active === false) {
        await revokeUserSessions(pool, userId);
      }
      if (updates.password) {
        await rememberPasswordHash(pool, userId, previousHash).catch((e) => console.warn('password history not recorded:', e.message));
      }

      // Get updated user data
      const updatedUserQuery = `
        SELECT 
          u.id,
          u.name,
          u.email,
          u.is_active,
          u.created_at,
          u.last_login,
          tm.role,
          tm.joined_at
        FROM users u
        INNER JOIN tenant_memberships tm ON u.id = tm.user_id
        WHERE u.id = $1 AND tm.tenant_id = $2
      `;

      const updatedResult = await pool.query(updatedUserQuery, [userId, tenantId]);

      console.log(`✅ Updated user ${userId} for tenant ${tenantId}`);

      res.json({
        success: true,
        data: updatedResult.rows[0]
      });

    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

  } catch (error) {
    console.error('Error updating user:', error);
    if (sendDbError(res, error)) return;
    res.status(500).json({
      success: false,
      error: 'Failed to update user'
    });
  }
});

// DELETE /users/:id - Deactivate user (soft delete)
// Allowed: global_admin, tenant_admin only
app.delete('/users/:id([0-9a-fA-F-]{36})', authenticateToken, requireRole('global_admin', 'tenant_admin'), async (req, res) => {
  try {
    const userId = req.params.id;
    const tenantId = req.user.tenantId;

    // Check if user exists in tenant
    const checkQuery = `
      SELECT u.id, tm.role
      FROM users u
      INNER JOIN tenant_memberships tm ON u.id = tm.user_id
      WHERE u.id = $1 AND tm.tenant_id = $2
    `;
    const checkResult = await pool.query(checkQuery, [userId, tenantId]);

    if (checkResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    if (userId === req.user.userId) {
      return res.status(400).json({ success: false, error: 'You cannot deactivate your own account' });
    }
    if (checkResult.rows[0].role === 'global_admin' && !isPlatformAdmin(req.user)) {
      return res.status(403).json({ success: false, error: 'Cannot modify a platform administrator' });
    }

    if (await canManageAccount(pool, req, userId)) {
      // Account exclusive to this tenant: soft delete (deactivate) the account.
      await pool.query('UPDATE users SET is_active = false WHERE id = $1', [userId]);
    } else {
      // Shared account: a tenant admin may only remove the user from THEIR tenant,
      // never deactivate the account for the other tenants.
      await pool.query('DELETE FROM tenant_memberships WHERE user_id = $1 AND tenant_id = $2', [userId, tenantId]);
    }
    await revokeUserSessions(pool, userId);

    console.log(`✅ Deactivated user ${userId} for tenant ${tenantId}`);

    res.json({
      success: true,
      message: 'User deactivated successfully'
    });

  } catch (error) {
    console.error('Error deactivating user:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to deactivate user'
    });
  }
});


// PUT /users/me - Update current user profile
app.put('/users/me', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { name, email, currentPassword, newPassword } = req.body || {};

    if (email !== undefined && !isValidEmail(email)) {
      return res.status(400).json({ success: false, error: 'A valid email address is required' });
    }
    const profile = parseProfileFields(req.body || {});
    if (profile.error) return res.status(400).json({ success: false, error: profile.error });
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return res.status(400).json({ success: false, error: 'Name cannot be empty' });
    }
    if (name !== undefined && name.trim().length > LIMITS.name) {
      return res.status(400).json({ success: false, error: `Name must be at most ${LIMITS.name} characters.`, field: 'name' });
    }
    if (typeof currentPassword === 'string' && currentPassword.length > LIMITS.password) {
      return res.status(400).json({ success: false, error: 'Current password is incorrect' });
    }
    let previousHash = null;
    if (newPassword !== undefined) {
      const pwError = validatePassword(newPassword) || await checkNewPassword({
        pool, policyStore, userId, password: newPassword,
        context: { email: req.user.email },
        compare: (plain, hash) => bcryptjs.compare(plain, hash),
      });
      if (pwError) return res.status(400).json({ success: false, error: pwError });
    }

    // Changing the password OR the login e-mail requires re-entering the current password, so a
    // stolen session cannot be turned into a permanent account takeover.
    if (newPassword || email !== undefined) {
      if (!currentPassword) {
        return res.status(400).json({
          success: false,
          error: 'Current password is required to change password or email'
        });
      }

      const userQuery = 'SELECT password_hash FROM users WHERE id = $1';
      const userResult = await pool.query(userQuery, [userId]);

      if (userResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'User not found'
        });
      }

      previousHash = userResult.rows[0].password_hash;
      const isPasswordValid = await bcryptjs.compare(String(currentPassword), userResult.rows[0].password_hash);
      if (!isPasswordValid) {
        return res.status(401).json({
          success: false,
          error: 'Current password is incorrect'
        });
      }
    }

    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');

      // Update basic profile fields
      const updateFields = [];
      const values = [];
      let paramIndex = 1;

      // `name` (display name) stays in step with first_name / last_name: a plain `name` is split into the two
      // parts, and editing either part rebuilds the display name from both.
      const fields = { ...profile.values };
      let displayName = name !== undefined ? name.trim() : undefined;
      if (displayName !== undefined && fields.first_name === undefined && fields.last_name === undefined) {
        Object.assign(fields, splitName(displayName));
      } else if (fields.first_name !== undefined || fields.last_name !== undefined) {
        const current = (await client.query('SELECT first_name, last_name, name FROM users WHERE id = $1', [userId])).rows[0] || {};
        const parts = splitName(current.name);
        const first = fields.first_name !== undefined ? fields.first_name : (current.first_name ?? parts.first_name);
        const last = fields.last_name !== undefined ? fields.last_name : (current.last_name ?? parts.last_name);
        displayName = [first, last].filter(Boolean).join(' ');
        if (!displayName) {
          await client.query('ROLLBACK');
          return res.status(400).json({ success: false, error: 'Enter a first or last name' });
        }
      }
      if (displayName !== undefined) {
        updateFields.push(`name = $${paramIndex}`);
        values.push(displayName);
        paramIndex++;
      }

      if (email !== undefined) {
        updateFields.push(`email = $${paramIndex}`);
        values.push(email.trim().toLowerCase());
        paramIndex++;
      }

      for (const [column, value] of Object.entries(fields)) {
        updateFields.push(`${column} = $${paramIndex}`);
        values.push(value);
        paramIndex++;
      }

      if (updateFields.length > 0) {
        values.push(userId);
        const updateQuery = `
          UPDATE users
          SET ${updateFields.join(', ')}, updated_at = NOW()
          WHERE id = $${paramIndex}
        `;
        await client.query(updateQuery, values);
      }

      // Update password if provided
      if (newPassword) {
        const passwordHash = await bcryptjs.hash(newPassword, BCRYPT_ROUNDS);
        const updatePasswordQuery = 'UPDATE users SET password_hash = $1 WHERE id = $2';
        await client.query(updatePasswordQuery, [passwordHash, userId]);
      }

      await client.query('COMMIT');

      // Password change: sign out all other refresh sessions of this account.
      if (newPassword) {
        await revokeUserSessions(pool, userId);
        await rememberPasswordHash(pool, userId, previousHash).catch((e) => console.warn('password history not recorded:', e.message));
      }

      // Get updated user data
      const updatedUserQuery = `
        SELECT 
          u.id,
          u.name,
          u.email,
          u.is_active,
          u.created_at,
          u.last_login,
          ${PROFILE_COLUMNS},
          tm.role,
          tm.joined_at
        FROM users u
        INNER JOIN tenant_memberships tm ON u.id = tm.user_id
        WHERE u.id = $1 AND tm.tenant_id = $2
      `;

      const updatedResult = await pool.query(updatedUserQuery, [userId, req.user.tenantId]);

      console.log(`✅ Updated profile for user ${userId}`);

      res.json({
        success: true,
        data: updatedResult.rows[0]
      });

    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

  } catch (error) {
    console.error('Error updating user profile:', error);
    if (sendDbError(res, error)) return;
    res.status(500).json({
      success: false,
      error: 'Failed to update user profile'
    });
  }
});

// Error handling
watchPool(pool);
app.use(createErrorHandler({ service: 'user' }));

const PORT = process.env.USER_SERVICE_PORT || 3004;
app.listen(PORT, () => {
  console.log(`👤 User Service running on port ${PORT}`);
});

export default app;
