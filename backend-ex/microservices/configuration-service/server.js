import express from 'express';
import cors from 'cors';
import { Pool } from 'pg';
import { createRequire } from 'module';
import { authenticateToken as sharedAuthenticateToken } from '../shared/auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import roles from '../../shared/roles.cjs';
import { createErrorHandler } from '../../shared/validate.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

// Import metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

const app = express();
const PORT = process.env.PORT || 3011;

// Middleware
app.use(cors({
  origin: ['http://localhost:8082', 'http://localhost:8081', 'http://localhost:8080', 'http://localhost:5173', 'http://localhost:3000'],
  credentials: true
}));
app.use(express.json());
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500

// Setup metrics
const metricsMiddleware = setupMetrics(app, 'configuration-service');
app.use(metricsMiddleware);

// Database connection
const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD || 'flowticket123',
  port: parseInt(process.env.DB_PORT) || 5434,
});
require('../../shared/business-metrics.cjs').instrumentPool(pool); // pool size and query timing for Prometheus

// Real authentication: the shared JWT verification (signature, expiry, revocation). The tenant comes from the VERIFIED
// token; only a global_admin may select another tenant with x-tenant-id. (This used to be a mock that made every
// caller an admin of tenant "1".) Handlers read the snake_case aliases below.
const authenticateToken = (req, res, next) => sharedAuthenticateToken(req, res, (err) => {
  if (err) return next(err);
  req.user = { ...req.user, user_id: req.user.userId || req.user.id, tenant_id: req.user.tenantId };
  return next();
});

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md)
app.use(servicePermissions.guardFor('configuration-service', { authenticate: authenticateToken }));

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    service: 'configuration-service', 
    status: 'healthy', 
    timestamp: new Date().toISOString() 
  });
});

/**
 * GET /api/configurations/status-workflow
 * Get status workflow for current tenant/category
 */
app.get('/api/configurations/status-workflow', async (req, res) => {
  try {
    const tenantId = req.user?.tenant_id;
    const { category } = req.query;

    console.log(`📋 Getting status workflow for tenant: ${tenantId}, category: ${category}`);

    let config = null;

    // 1. Try category-level configuration (highest priority)
    if (tenantId && category) {
      const categoryResult = await pool.query(
        `SELECT config_value FROM category_configurations 
         WHERE tenant_id = $1 AND category = $2 AND config_type = 'status_workflow' AND config_key = 'default' AND is_active = true`,
        [tenantId, category]
      );
      if (categoryResult.rows.length > 0) {
        config = { value: categoryResult.rows[0].config_value, source: 'category' };
      }
    }

    // 2. Try tenant-level configuration
    if (!config && tenantId) {
      const tenantResult = await pool.query(
        `SELECT config_value FROM tenant_configurations 
         WHERE tenant_id = $1 AND config_type = 'status_workflow' AND config_key = 'default' AND is_active = true`,
        [tenantId]
      );
      if (tenantResult.rows.length > 0) {
        config = { value: tenantResult.rows[0].config_value, source: 'tenant' };
      }
    }

    // 3. Fall back to global configuration
    if (!config) {
      const globalResult = await pool.query(
        `SELECT config_value FROM global_configurations 
         WHERE config_type = 'status_workflow' AND config_key = 'default' AND is_active = true`
      );
      if (globalResult.rows.length > 0) {
        config = { value: globalResult.rows[0].config_value, source: 'global' };
      }
    }

    // 4. Ultimate fallback - minimal workflow
    if (!config) {
      config = {
        value: {
          name: 'Basic Workflow',
          states: [
            { id: 'open', name: 'Open', color: '#3b82f6', type: 'open' },
            { id: 'closed', name: 'Closed', color: '#6b7280', type: 'closed' }
          ],
          transitions: [
            { id: 'open_to_closed', from: 'open', to: 'closed', name: 'Close', allowedRoles: ['*'] }
          ],
          defaultState: 'open'
        },
        source: 'fallback'
      };
    }

    res.json({
      success: true,
      data: config.value,
      source: config.source
    });
  } catch (error) {
    console.error('Error getting status workflow:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get status workflow',
      error: error.message
    });
  }
});

/**
 * GET /api/configurations/priority-levels
 * Get priority levels for current tenant/category
 */
app.get('/api/configurations/priority-levels', async (req, res) => {
  try {
    const tenantId = req.user?.tenant_id;
    const { category } = req.query;

    console.log(`📊 Getting priority levels for tenant: ${tenantId}, category: ${category}`);

    let config = null;

    // Hierarchical resolution: Category → Tenant → Global
    if (tenantId && category) {
      const categoryResult = await pool.query(
        `SELECT config_value FROM category_configurations 
         WHERE tenant_id = $1 AND category = $2 AND config_type = 'priority_levels' AND config_key = 'default' AND is_active = true`,
        [tenantId, category]
      );
      if (categoryResult.rows.length > 0) {
        config = { value: categoryResult.rows[0].config_value, source: 'category' };
      }
    }

    if (!config && tenantId) {
      const tenantResult = await pool.query(
        `SELECT config_value FROM tenant_configurations 
         WHERE tenant_id = $1 AND config_type = 'priority_levels' AND config_key = 'default' AND is_active = true`,
        [tenantId]
      );
      if (tenantResult.rows.length > 0) {
        config = { value: tenantResult.rows[0].config_value, source: 'tenant' };
      }
    }

    if (!config) {
      const globalResult = await pool.query(
        `SELECT config_value FROM global_configurations 
         WHERE config_type = 'priority_levels' AND config_key = 'default' AND is_active = true`
      );
      if (globalResult.rows.length > 0) {
        config = { value: globalResult.rows[0].config_value, source: 'global' };
      }
    }

    // Fallback priorities
    if (!config) {
      config = {
        value: {
          priorities: [
            { id: 'low', name: 'Low', level: 1, color: '#10b981', slaHours: 72 },
            { id: 'high', name: 'High', level: 2, color: '#ef4444', slaHours: 24 }
          ]
        },
        source: 'fallback'
      };
    }

    res.json({
      success: true,
      data: config.value.priorities || config.value,
      source: config.source
    });
  } catch (error) {
    console.error('Error getting priority levels:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get priority levels',
      error: error.message
    });
  }
});

/**
 * GET /api/configurations/custom-field-sections
 * Get custom field sections for current tenant/category
 */
app.get('/api/configurations/custom-field-sections', async (req, res) => {
  try {
    const tenantId = req.user?.tenant_id;
    const { category } = req.query;

    console.log(`🔧 Getting custom field sections for tenant: ${tenantId}, category: ${category}`);

    let config = null;

    // Hierarchical resolution: Category → Tenant → Global
    if (tenantId && category) {
      const categoryResult = await pool.query(
        `SELECT config_value FROM category_configurations 
         WHERE tenant_id = $1 AND category = $2 AND config_type = 'custom_fields' AND config_key = 'default_sections' AND is_active = true`,
        [tenantId, category]
      );
      if (categoryResult.rows.length > 0) {
        config = { value: categoryResult.rows[0].config_value, source: 'category' };
      }
    }

    if (!config && tenantId) {
      const tenantResult = await pool.query(
        `SELECT config_value FROM tenant_configurations 
         WHERE tenant_id = $1 AND config_type = 'custom_fields' AND config_key = 'default_sections' AND is_active = true`,
        [tenantId]
      );
      if (tenantResult.rows.length > 0) {
        config = { value: tenantResult.rows[0].config_value, source: 'tenant' };
      }
    }

    if (!config) {
      const globalResult = await pool.query(
        `SELECT config_value FROM global_configurations 
         WHERE config_type = 'custom_fields' AND config_key = 'default_sections' AND is_active = true`
      );
      if (globalResult.rows.length > 0) {
        config = { value: globalResult.rows[0].config_value, source: 'global' };
      }
    }

    // Fallback sections
    if (!config) {
      config = {
        value: {
          sections: [
            { id: 'general', name: 'General Information', order: 1, icon: 'info' }
          ]
        },
        source: 'fallback'
      };
    }

    res.json({
      success: true,
      data: config.value.sections || config.value,
      source: config.source
    });
  } catch (error) {
    console.error('Error getting custom field sections:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get custom field sections',
      error: error.message
    });
  }
});

/**
 * POST /api/configurations/validate-status-transition
 * Validate if a status transition is allowed
 */
app.post('/api/configurations/validate-status-transition', async (req, res) => {
  try {
    const tenantId = req.user?.tenant_id;
    const userRole = roles.roleOf(req.user);
    const { fromStatus, toStatus, category } = req.body;

    console.log(`🔄 Validating transition: ${fromStatus} → ${toStatus} for role: ${userRole}`);

    if (!fromStatus || !toStatus) {
      return res.status(400).json({
        success: false,
        message: 'fromStatus and toStatus are required'
      });
    }

    // Get the workflow first
    const workflowResponse = await fetch(`http://localhost:${PORT}/api/configurations/status-workflow?category=${encodeURIComponent(category || '')}`, {
      headers: {
        Authorization: req.headers.authorization || '',
        ...(req.headers['x-tenant-id'] ? { 'x-tenant-id': String(req.headers['x-tenant-id']) } : {})
      }
    });
    const workflowData = await workflowResponse.json();
    
    if (!workflowData.success) {
      return res.status(500).json({
        success: false,
        message: 'Failed to get workflow configuration'
      });
    }

    const workflow = workflowData.data;
    
    // Find the transition
    const transition = workflow.transitions.find(t => 
      (t.from === fromStatus || t.from === '*') && t.to === toStatus
    );

    if (!transition) {
      return res.json({
        success: true,
        data: {
          isValid: false,
          reason: 'No transition found',
          transition: null
        }
      });
    }

    // Check role permissions
    // configured role names use the legacy aliases (admin / customer) as well as the stored ones
    const roleNames = [userRole, ...(userRole === 'tenant_admin' ? ['admin'] : []), ...(userRole === 'viewer' ? ['customer'] : [])];
    const isRoleAllowed = transition.allowedRoles.includes('*') ||
                         roleNames.some((r) => transition.allowedRoles.includes(r));

    if (!isRoleAllowed) {
      return res.json({
        success: true,
        data: {
          isValid: false,
          reason: `Role '${userRole}' not allowed for this transition`,
          transition: transition
        }
      });
    }

    return res.json({
      success: true,
      data: {
        isValid: true,
        transition: transition,
        requiresComment: transition.requiresComment || false
      }
    });
  } catch (error) {
    console.error('Error validating status transition:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to validate status transition',
      error: error.message
    });
  }
});

/**
 * PUT /api/configurations/tenant/:configType/:configKey
 * Set tenant-level configuration (admin only)
 */
const CONFIG_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
app.put('/api/configurations/tenant/:configType/:configKey', async (req, res) => {
  try {
    const { configType, configKey } = req.params;
    const { configValue, inheritsFromGlobal = false } = req.body;
    const tenantId = req.user?.tenant_id;
    const userRole = req.user?.role;

    console.log(`⚙️ Setting tenant configuration: ${configType}.${configKey} for tenant: ${tenantId}`);

    // Only admins can modify tenant configurations
    if (!roles.isTenantAdmin({ role: userRole })) {
      return res.status(403).json({
        success: false,
        message: 'Only admins can modify tenant configurations'
      });
    }

    if (!configValue) {
      return res.status(400).json({
        success: false,
        message: 'configValue is required'
      });
    }
    // configType / configKey name a setting (letters, digits, - _ .), the value is bounded JSON, the flag a real boolean
    if (!CONFIG_NAME_RE.test(configType) || !CONFIG_NAME_RE.test(configKey)) {
      return res.status(400).json({ success: false, error: 'The setting name is not valid.', message: 'The setting name is not valid.' });
    }
    if (typeof inheritsFromGlobal !== 'boolean' || JSON.stringify(configValue).length > 100000) {
      return res.status(400).json({ success: false, error: 'The setting value is not valid or is too large.', message: 'The setting value is not valid or is too large.' });
    }

    await pool.query(
      `INSERT INTO tenant_configurations (tenant_id, config_type, config_key, config_value, inherits_from_global)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, config_type, config_key)
       DO UPDATE SET config_value = $4, inherits_from_global = $5, updated_at = NOW()`,
      [tenantId, configType, configKey, JSON.stringify(configValue), inheritsFromGlobal]
    );

    res.json({
      success: true,
      message: 'Tenant configuration updated successfully'
    });
  } catch (error) {
    console.error('Error setting tenant configuration:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update tenant configuration',
      error: error.message
    });
  }
});

/**
 * DELETE /api/configurations/tenant/:configType/:configKey
 * Remove the organization's own setting so it falls back to the platform default again ("Reset to default").
 */
app.delete('/api/configurations/tenant/:configType/:configKey', async (req, res) => {
  try {
    const tenantId = req.user?.tenant_id;
    const { configType, configKey } = req.params;
    const result = await pool.query(
      'DELETE FROM tenant_configurations WHERE tenant_id = $1 AND config_type = $2 AND config_key = $3',
      [tenantId, configType, configKey]
    );
    res.json({ success: true, message: result.rowCount ? 'Reset to the default.' : 'Already using the default.' });
  } catch (error) {
    console.error('Error resetting tenant configuration:', error);
    res.status(500).json({ success: false, message: 'Failed to reset the configuration', error: error.message });
  }
});

/**
 * GET /api/configurations/:configType/:configKey
 * Get specific configuration with hierarchy resolution
 */
app.get('/api/configurations/:configType/:configKey', async (req, res) => {
  try {
    const tenantId = req.user?.tenant_id;
    const { configType, configKey } = req.params;
    const { category } = req.query;

    console.log(`🔍 Getting configuration: ${configType}.${configKey} for tenant: ${tenantId}, category: ${category}`);

    let config = null;

    // Hierarchical resolution: Category → Tenant → Global
    if (tenantId && category) {
      const categoryResult = await pool.query(
        `SELECT config_value, inherits_from_tenant, is_active 
         FROM category_configurations 
         WHERE tenant_id = $1 AND category = $2 AND config_type = $3 AND config_key = $4 AND is_active = true`,
        [tenantId, category, configType, configKey]
      );
      if (categoryResult.rows.length > 0) {
        const row = categoryResult.rows[0];
        config = {
          value: row.config_value,
          source: 'category',
          isActive: row.is_active,
          inheritsFrom: row.inherits_from_tenant ? 'tenant' : undefined
        };
      }
    }

    if (!config && tenantId) {
      const tenantResult = await pool.query(
        `SELECT config_value, inherits_from_global, is_active 
         FROM tenant_configurations 
         WHERE tenant_id = $1 AND config_type = $2 AND config_key = $3 AND is_active = true`,
        [tenantId, configType, configKey]
      );
      if (tenantResult.rows.length > 0) {
        const row = tenantResult.rows[0];
        config = {
          value: row.config_value,
          source: 'tenant',
          isActive: row.is_active,
          inheritsFrom: row.inherits_from_global ? 'global' : undefined
        };
      }
    }

    if (!config) {
      const globalResult = await pool.query(
        `SELECT config_value, is_active 
         FROM global_configurations 
         WHERE config_type = $1 AND config_key = $2 AND is_active = true`,
        [configType, configKey]
      );
      if (globalResult.rows.length > 0) {
        const row = globalResult.rows[0];
        config = {
          value: row.config_value,
          source: 'global',
          isActive: row.is_active
        };
      }
    }

    if (!config) {
      return res.status(404).json({
        success: false,
        message: 'Configuration not found'
      });
    }

    res.json({
      success: true,
      data: config
    });
  } catch (error) {
    console.error('Error getting configuration:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get configuration',
      error: error.message
    });
  }
});

// Start server
// Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
watchPool(pool);
app.use(createErrorHandler({ service: 'configuration' }));

app.listen(PORT, () => {
  console.log(`\n🔧 === Configuration Microservice ===`);
  console.log(`📍 Service running on port ${PORT}`);
  console.log(`❤️ Health check: http://localhost:${PORT}/health`);
  console.log(`⏰ Started at: ${new Date().toISOString()}`);
  console.log('=====================================\n');
});

export default app;
