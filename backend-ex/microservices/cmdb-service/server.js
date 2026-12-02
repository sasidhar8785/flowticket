/**
 * CMDB Service - Configuration Management Database
 * Handles IT assets, services, and relationships for FlowTicket Enterprise
 * 
 * Cloud Integrations: AWS, Azure, GCP
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createRequire } from 'module';
import { createDatabasePool, testConnection } from '../shared/database.js';
import { authenticateToken as sharedAuthenticateToken } from '../shared/auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import { seal, open, isSecretBoxConfigured } from '../../shared/secret-box.js';
import { requireFeature, FEATURES } from '../../shared/feature-gating.js';
import winston from 'winston';
import { createInternalCmdbRoutes } from './internal-routes.js';
import jwt from 'jsonwebtoken';
import Joi from 'joi';
import 'express-async-errors';

// AWS SDK imports
import { EC2Client, DescribeInstancesCommand, DescribeVpcsCommand, DescribeRegionsCommand } from '@aws-sdk/client-ec2';
import { RDSClient, DescribeDBInstancesCommand } from '@aws-sdk/client-rds';
import { S3Client, ListBucketsCommand, GetBucketLocationCommand } from '@aws-sdk/client-s3';

// Azure SDK imports
import { DefaultAzureCredential, ClientSecretCredential } from '@azure/identity';
import { ComputeManagementClient } from '@azure/arm-compute';
import { ResourceManagementClient } from '@azure/arm-resources';

// GCP SDK imports  
import { InstancesClient } from '@google-cloud/compute';
import { createErrorHandler, uuidParams, parseBody } from '../../shared/validate.js';
import { assetSchema, businessServiceSchema } from './input.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

// Import metrics
const require = createRequire(import.meta.url);
const { createServiceLimiter } = require('../../shared/service-rate-limit.cjs');
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

console.log('🗄️  Starting CMDB Service...');

const app = express();
const PORT = process.env.PORT || 3012;

// Setup metrics
const metricsMiddleware = setupMetrics(app, 'cmdb-service');
app.use(metricsMiddleware);

// Database connection using shared pool
const pool = createDatabasePool();

// Test database connection
testConnection(pool);

// Logger setup
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      )
    }),
    new winston.transports.File({ filename: 'logs/cmdb-service.log' })
  ]
});

// Middleware
app.use(helmet());
app.use(cors({
  origin: [
    'http://localhost:5173',
    'http://localhost:8080', 
    'http://localhost:8081',
    'http://localhost:3000'
  ],
  credentials: true
}));

// Rate limiting
// Per signed-in user, not per IP: behind the gateway every user shares one address
const limiter = createServiceLimiter({ max: 3000 });
app.use(limiter);

app.use(express.json({ limit: '2mb' }));
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500
app.use(express.urlencoded({ extended: true }));

// JWT middleware: strict shared verification (signature, expiry, revocation). The effective tenant comes from
// the VERIFIED token; only a global_admin may switch tenants through x-tenant-id. Handlers in this service
// read `req.user.tenant_id` / `req.user.user_id`, so expose those aliases.
const authenticateToken = (req, res, next) => sharedAuthenticateToken(req, res, (err) => {
  if (err) return next(err);
  req.user = {
    ...req.user,
    user_id: req.user.userId || req.user.user_id,
    tenant_id: req.user.tenantId
  };
  next();
});

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('cmdb-service', { authenticate: authenticateToken }));

// Validation schemas
const ciSchema = Joi.object({
  name: Joi.string().min(1).max(255).required(),
  type: Joi.string().min(1).max(100).required(),
  environment: Joi.string().max(100).optional(),
  status: Joi.string().valid('active', 'inactive', 'maintenance', 'decommissioned').default('active'),
  properties: Joi.object().default({}),
  discovered_at: Joi.date().optional()
});

const relationshipSchema = Joi.object({
  source_id: Joi.string().uuid().required(),
  target_id: Joi.string().uuid().required(),
  relationship_type: Joi.string().min(1).max(100).required()
});

const updateCiSchema = Joi.object({
  name: Joi.string().min(1).max(255).optional(),
  type: Joi.string().min(1).max(100).optional(),
  environment: Joi.string().max(100).optional(),
  status: Joi.string().valid('active', 'inactive', 'maintenance', 'decommissioned').optional(),
  properties: Joi.object().optional(),
  discovered_at: Joi.date().optional()
});

// =====================================================================
// CONFIGURATION ITEMS API
// =====================================================================

// Get all configuration items for a tenant
app.get('/api/configuration-items', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { 
      type, 
      environment, 
      status, 
      search, 
      page = 1, 
      limit = 50,
      sort_by = 'name',
      sort_order = 'ASC'
    } = req.query;

    let query = `
      SELECT ci.*, 
             COUNT(DISTINCT r1.target_id) as outgoing_relationships,
             COUNT(DISTINCT r2.source_id) as incoming_relationships
      FROM configuration_items ci
      LEFT JOIN ci_relationships r1 ON ci.id = r1.source_id
      LEFT JOIN ci_relationships r2 ON ci.id = r2.target_id
      WHERE ci.tenant_id = $1
    `;
    
    const queryParams = [tenant_id];
    let paramCount = 1;

    // Add filters
    if (type) {
      paramCount++;
      query += ` AND ci.type = $${paramCount}`;
      queryParams.push(type);
    }

    if (environment) {
      paramCount++;
      query += ` AND ci.environment = $${paramCount}`;
      queryParams.push(environment);
    }

    if (status) {
      paramCount++;
      query += ` AND ci.status = $${paramCount}`;
      queryParams.push(status);
    }

    if (search) {
      paramCount++;
      query += ` AND (ci.name ILIKE $${paramCount} OR ci.type ILIKE $${paramCount})`;
      queryParams.push(`%${search}%`);
    }

    query += ` GROUP BY ci.id`;

    // Add sorting
    const validSortFields = ['name', 'type', 'environment', 'status', 'created_at'];
    const sortField = validSortFields.includes(sort_by) ? sort_by : 'name';
    const order = sort_order.toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
    query += ` ORDER BY ci.${sortField} ${order}`;

    // Add pagination
    const offset = (page - 1) * limit;
    paramCount++;
    query += ` LIMIT $${paramCount}`;
    queryParams.push(limit);
    
    paramCount++;
    query += ` OFFSET $${paramCount}`;
    queryParams.push(offset);

    const result = await pool.query(query, queryParams);

    // Get total count for pagination
    let countQuery = `
      SELECT COUNT(*) as total
      FROM configuration_items ci
      WHERE ci.tenant_id = $1
    `;
    const countParams = [tenant_id];
    let countParamCount = 1;

    if (type) {
      countParamCount++;
      countQuery += ` AND ci.type = $${countParamCount}`;
      countParams.push(type);
    }

    if (environment) {
      countParamCount++;
      countQuery += ` AND ci.environment = $${countParamCount}`;
      countParams.push(environment);
    }

    if (status) {
      countParamCount++;
      countQuery += ` AND ci.status = $${countParamCount}`;
      countParams.push(status);
    }

    if (search) {
      countParamCount++;
      countQuery += ` AND (ci.name ILIKE $${countParamCount} OR ci.type ILIKE $${countParamCount})`;
      countParams.push(`%${search}%`);
    }

    const countResult = await pool.query(countQuery, countParams);
    const total = parseInt(countResult.rows[0].total);

    res.json({
      data: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });

  } catch (error) {
    logger.error('Error fetching configuration items:', error);
    res.status(500).json({ error: 'Failed to fetch configuration items' });
  }
});

// Get configuration item by ID
app.get('/api/configuration-items/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { tenant_id } = req.user;

    const query = `
      SELECT ci.*,
             array_agg(DISTINCT jsonb_build_object(
               'id', r1.id,
               'target_id', r1.target_id,
               'target_name', t1.name,
               'target_type', t1.type,
               'relationship_type', r1.relationship_type
             )) FILTER (WHERE r1.id IS NOT NULL) as outgoing_relationships,
             array_agg(DISTINCT jsonb_build_object(
               'id', r2.id,
               'source_id', r2.source_id,
               'source_name', t2.name,
               'source_type', t2.type,
               'relationship_type', r2.relationship_type
             )) FILTER (WHERE r2.id IS NOT NULL) as incoming_relationships
      FROM configuration_items ci
      LEFT JOIN ci_relationships r1 ON ci.id = r1.source_id
      LEFT JOIN configuration_items t1 ON r1.target_id = t1.id
      LEFT JOIN ci_relationships r2 ON ci.id = r2.target_id
      LEFT JOIN configuration_items t2 ON r2.source_id = t2.id
      WHERE ci.id = $1 AND ci.tenant_id = $2
      GROUP BY ci.id
    `;

    const result = await pool.query(query, [id, tenant_id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Configuration item not found' });
    }

    res.json(result.rows[0]);

  } catch (error) {
    logger.error('Error fetching configuration item:', error);
    res.status(500).json({ error: 'Failed to fetch configuration item' });
  }
});

// Create new configuration item
app.post('/api/configuration-items', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { error, value } = ciSchema.validate(req.body);
    
    if (error) {
      return res.status(400).json({ error: error.details[0].message });
    }

    const query = `
      INSERT INTO configuration_items 
      (tenant_id, name, type, environment, status, properties, discovered_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `;

    const values = [
      tenant_id,
      value.name,
      value.type,
      value.environment,
      value.status,
      JSON.stringify(value.properties),
      value.discovered_at
    ];

    const result = await pool.query(query, values);
    
    logger.info(`Configuration item created: ${result.rows[0].id}`);
    res.status(201).json(result.rows[0]);

  } catch (error) {
    logger.error('Error creating configuration item:', error);
    res.status(500).json({ error: 'Failed to create configuration item' });
  }
});

// Update configuration item
app.put('/api/configuration-items/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { tenant_id } = req.user;
    const { error, value } = updateCiSchema.validate(req.body);
    
    if (error) {
      return res.status(400).json({ error: error.details[0].message });
    }

    // Build dynamic update query
    const updates = [];
    const values = [];
    let paramCount = 0;

    Object.entries(value).forEach(([key, val]) => {
      paramCount++;
      if (key === 'properties') {
        updates.push(`${key} = $${paramCount}`);
        values.push(JSON.stringify(val));
      } else {
        updates.push(`${key} = $${paramCount}`);
        values.push(val);
      }
    });

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    paramCount++;
    values.push(id);
    paramCount++;
    values.push(tenant_id);

    const query = `
      UPDATE configuration_items 
      SET ${updates.join(', ')}, updated_at = NOW()
      WHERE id = $${paramCount - 1} AND tenant_id = $${paramCount}
      RETURNING *
    `;

    const result = await pool.query(query, values);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Configuration item not found' });
    }

    logger.info(`Configuration item updated: ${id}`);
    res.json(result.rows[0]);

  } catch (error) {
    logger.error('Error updating configuration item:', error);
    res.status(500).json({ error: 'Failed to update configuration item' });
  }
});

// Delete configuration item
app.delete('/api/configuration-items/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { tenant_id } = req.user;

    // Check if CI has relationships
    const relationshipCheck = await pool.query(
      'SELECT COUNT(*) as count FROM ci_relationships WHERE source_id = $1 OR target_id = $1',
      [id]
    );

    const relationshipCount = parseInt(relationshipCheck.rows[0].count);
    
    if (relationshipCount > 0) {
      return res.status(400).json({ 
        error: 'Cannot delete configuration item with existing relationships',
        relationship_count: relationshipCount
      });
    }

    const result = await pool.query(
      'DELETE FROM configuration_items WHERE id = $1 AND tenant_id = $2 RETURNING id',
      [id, tenant_id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Configuration item not found' });
    }

    logger.info(`Configuration item deleted: ${id}`);
    res.json({ message: 'Configuration item deleted successfully' });

  } catch (error) {
    logger.error('Error deleting configuration item:', error);
    res.status(500).json({ error: 'Failed to delete configuration item' });
  }
});

// =====================================================================
// RELATIONSHIPS API
// =====================================================================

// Get relationships for a configuration item
app.get('/api/configuration-items/:id/relationships', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { tenant_id } = req.user;

    const query = `
      SELECT r.*, 
             ci_source.name as source_name, ci_source.type as source_type,
             ci_target.name as target_name, ci_target.type as target_type
      FROM ci_relationships r
      JOIN configuration_items ci_source ON r.source_id = ci_source.id
      JOIN configuration_items ci_target ON r.target_id = ci_target.id
      WHERE (r.source_id = $1 OR r.target_id = $1) 
      AND ci_source.tenant_id = $2 
      AND ci_target.tenant_id = $2
      ORDER BY r.relationship_type, ci_target.name
    `;

    const result = await pool.query(query, [id, tenant_id]);
    res.json(result.rows);

  } catch (error) {
    logger.error('Error fetching relationships:', error);
    res.status(500).json({ error: 'Failed to fetch relationships' });
  }
});

// Create relationship between configuration items
app.post('/api/relationships', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { error, value } = relationshipSchema.validate(req.body);
    
    if (error) {
      return res.status(400).json({ error: error.details[0].message });
    }

    // Verify both CIs exist and belong to the tenant
    const ciCheck = await pool.query(
      'SELECT id FROM configuration_items WHERE id IN ($1, $2) AND tenant_id = $3',
      [value.source_id, value.target_id, tenant_id]
    );

    if (ciCheck.rows.length !== 2) {
      return res.status(400).json({ error: 'Invalid configuration item IDs' });
    }

    // Check if relationship already exists
    const existingRel = await pool.query(
      'SELECT id FROM ci_relationships WHERE source_id = $1 AND target_id = $2 AND relationship_type = $3',
      [value.source_id, value.target_id, value.relationship_type]
    );

    if (existingRel.rows.length > 0) {
      return res.status(409).json({ error: 'Relationship already exists' });
    }

    const query = `
      INSERT INTO ci_relationships (source_id, target_id, relationship_type)
      VALUES ($1, $2, $3)
      RETURNING *
    `;

    const result = await pool.query(query, [
      value.source_id,
      value.target_id,
      value.relationship_type
    ]);

    logger.info(`Relationship created: ${result.rows[0].id}`);
    res.status(201).json(result.rows[0]);

  } catch (error) {
    logger.error('Error creating relationship:', error);
    res.status(500).json({ error: 'Failed to create relationship' });
  }
});

// Delete relationship
app.delete('/api/relationships/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { tenant_id } = req.user;

    // Verify relationship belongs to tenant's CIs
    const query = `
      DELETE FROM ci_relationships 
      WHERE id = $1 
      AND EXISTS (
        SELECT 1 FROM configuration_items ci 
        WHERE ci.id = ci_relationships.source_id AND ci.tenant_id = $2
      )
      RETURNING id
    `;

    const result = await pool.query(query, [id, tenant_id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Relationship not found' });
    }

    logger.info(`Relationship deleted: ${id}`);
    res.json({ message: 'Relationship deleted successfully' });

  } catch (error) {
    logger.error('Error deleting relationship:', error);
    res.status(500).json({ error: 'Failed to delete relationship' });
  }
});

// =====================================================================
// DISCOVERY AND IMPORT API
// =====================================================================

// Bulk import configuration items
app.post('/api/configuration-items/bulk-import', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { items } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Items array is required' });
    }

    const client = await pool.connect();
    const results = { success: [], errors: [] };

    try {
      await client.query('BEGIN');

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const { error, value } = ciSchema.validate(item);
        
        if (error) {
          results.errors.push({ index: i, error: error.details[0].message, item });
          continue;
        }

        await client.query('SAVEPOINT bulk_row');
        try {
          // Matched on tenant + name + type (no unique index backs this key, so update-then-insert, not ON CONFLICT).
          const discoveredAt = value.discovered_at || new Date();
          let result = await client.query(
            `UPDATE configuration_items
                SET environment = $4, status = $5, properties = $6, discovered_at = $7, updated_at = NOW()
              WHERE id = (SELECT id FROM configuration_items WHERE tenant_id = $1 AND lower(name) = lower($2) AND lower(type) = lower($3) LIMIT 1)
              RETURNING *`,
            [tenant_id, value.name, value.type, value.environment, value.status, JSON.stringify(value.properties), discoveredAt]
          );
          if (result.rows.length === 0) {
            result = await client.query(
              `INSERT INTO configuration_items (tenant_id, name, type, environment, status, properties, discovered_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
              [tenant_id, value.name, value.type, value.environment, value.status, JSON.stringify(value.properties), discoveredAt]
            );
          }
          await client.query('RELEASE SAVEPOINT bulk_row');
          results.success.push(result.rows[0]);

        } catch (dbError) {
          await client.query('ROLLBACK TO SAVEPOINT bulk_row').catch(() => {});
          results.errors.push({ index: i, error: dbError.message, item });
        }
      }

      await client.query('COMMIT');
      
      logger.info(`Bulk import completed: ${results.success.length} success, ${results.errors.length} errors`);
      res.json(results);

    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

  } catch (error) {
    logger.error('Error in bulk import:', error);
    res.status(500).json({ error: 'Failed to bulk import configuration items' });
  }
});

// =====================================================================
// ANALYTICS AND REPORTING API
// =====================================================================

// Get CMDB statistics
app.get('/api/cmdb/statistics', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;

    const queries = {
      total_cis: `
        SELECT COUNT(*) as count 
        FROM configuration_items 
        WHERE tenant_id = $1
      `,
      by_type: `
        SELECT type, COUNT(*) as count 
        FROM configuration_items 
        WHERE tenant_id = $1 
        GROUP BY type 
        ORDER BY count DESC
      `,
      by_status: `
        SELECT status, COUNT(*) as count 
        FROM configuration_items 
        WHERE tenant_id = $1 
        GROUP BY status
      `,
      by_environment: `
        SELECT environment, COUNT(*) as count 
        FROM configuration_items 
        WHERE tenant_id = $1 AND environment IS NOT NULL 
        GROUP BY environment
      `,
      total_relationships: `
        SELECT COUNT(*) as count 
        FROM ci_relationships r
        JOIN configuration_items ci ON r.source_id = ci.id
        WHERE ci.tenant_id = $1
      `,
      relationship_types: `
        SELECT r.relationship_type, COUNT(*) as count
        FROM ci_relationships r
        JOIN configuration_items ci ON r.source_id = ci.id
        WHERE ci.tenant_id = $1
        GROUP BY r.relationship_type
        ORDER BY count DESC
      `
    };

    const results = {};
    
    for (const [key, query] of Object.entries(queries)) {
      const result = await pool.query(query, [tenant_id]);
      results[key] = result.rows;
    }

    res.json(results);

  } catch (error) {
    logger.error('Error fetching CMDB statistics:', error);
    res.status(500).json({ error: 'Failed to fetch CMDB statistics' });
  }
});

// Get CI types and their counts
app.get('/api/cmdb/types', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;

    const query = `
      SELECT 
        type,
        COUNT(*) as total_count,
        COUNT(CASE WHEN status = 'active' THEN 1 END) as active_count,
        COUNT(CASE WHEN status = 'inactive' THEN 1 END) as inactive_count,
        COUNT(CASE WHEN status = 'maintenance' THEN 1 END) as maintenance_count,
        COUNT(CASE WHEN status = 'decommissioned' THEN 1 END) as decommissioned_count
      FROM configuration_items 
      WHERE tenant_id = $1 
      GROUP BY type 
      ORDER BY total_count DESC
    `;

    const result = await pool.query(query, [tenant_id]);
    res.json(result.rows);

  } catch (error) {
    logger.error('Error fetching CI types:', error);
    res.status(500).json({ error: 'Failed to fetch CI types' });
  }
});

// =====================================================================
// CORE CMDB ASSET MANAGEMENT APIs
// =====================================================================

// Create new asset
app.post('/api/v2/assets', authenticateToken, async (req, res) => {
  try {
    const { tenant_id, user_id } = req.user;
    const input = parseBody(req, res, assetSchema(false));
    if (!input) return;
    const {
      asset_type_id: requestedAssetTypeId,
      name,
      description,
      category,
      subcategory,
      environment = 'production',
      status = 'active',
      criticality = 'medium',
      attributes = {},
      technical_specs = {},
      location,
      cost_center,
      department,
      owner_user_id,
      technical_contact,
      business_contact,
      cloud_provider,
      cloud_resource_id,
      cloud_region,
      cloud_zone,
      cloud_account_id,
      tags = {},
      labels = {}
    } = input;

    // Validate required fields (asset_type_id is optional: it is resolved from the category, see below)
    if (!name || !category) {
      return res.status(400).json({
        success: false,
        error: 'name and category are required (asset_type_id is optional)'
      });
    }

    // Check if enhanced tables exist
    const tableExistsResult = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'cmdb_assets'
      )
    `);

    if (!tableExistsResult.rows[0].exists) {
      return res.status(400).json({
        success: false,
        error: 'Enhanced CMDB tables not available. Please run migration first.',
        migration_required: true
      });
    }

    // Resolve the asset type: explicit id (must belong to the tenant) or find-or-create one named after the category
    let asset_type_id = requestedAssetTypeId;
    if (asset_type_id) {
      const assetTypeCheck = await pool.query(`
        SELECT id FROM cmdb_asset_types 
        WHERE id = $1 AND tenant_id = $2
      `, [asset_type_id, tenant_id]);

      if (assetTypeCheck.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'Asset type not found'
        });
      }
    } else {
      const typeName = String(category).trim().slice(0, 100);
      const typeResult = await pool.query(`
        INSERT INTO cmdb_asset_types (tenant_id, name, category)
        VALUES ($1, $2, $3)
        ON CONFLICT (tenant_id, name) DO UPDATE SET updated_at = NOW()
        RETURNING id
      `, [tenant_id, typeName, typeName.slice(0, 50)]);
      asset_type_id = typeResult.rows[0].id;
    }

    const result = await pool.query(`
      INSERT INTO cmdb_assets (
        tenant_id, asset_type_id, name, description, category, subcategory,
        environment, status, criticality, attributes, technical_specs,
        location, cost_center, department, owner_user_id, technical_contact,
        business_contact, cloud_provider, cloud_resource_id, cloud_region,
        cloud_zone, cloud_account_id, tags, labels, created_by, updated_by
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
        $17, $18, $19, $20, $21, $22, $23, $24, $25, $26
      ) RETURNING *
    `, [
      tenant_id, asset_type_id, name, description, category, subcategory,
      environment, status, criticality, JSON.stringify(attributes), JSON.stringify(technical_specs),
      location, cost_center, department, owner_user_id, technical_contact,
      business_contact, cloud_provider, cloud_resource_id, cloud_region,
      cloud_zone, cloud_account_id, JSON.stringify(tags), JSON.stringify(labels), 
      user_id, user_id
    ]);

    // Log the change
    await pool.query(`
      INSERT INTO cmdb_change_history (
        tenant_id, asset_id, change_type, new_value, change_source, created_by
      ) VALUES ($1, $2, 'created', $3, 'api', $4)
    `, [tenant_id, result.rows[0].id, JSON.stringify(result.rows[0]), user_id]);

    logger.info(`Created asset: ${name} for tenant ${tenant_id}`);

    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    logger.error('Error creating asset:', error);
    if (error.code === '23505') return res.status(409).json({ success: false, error: 'An asset with this name already exists' });
    res.status(500).json({ success: false, error: 'Failed to create asset' });
  }
});

// Update asset
app.put('/api/v2/assets/:id', authenticateToken, async (req, res) => {
  try {
    const { tenant_id, user_id } = req.user;
    const { id } = req.params;
    const updateFields = parseBody(req, res, assetSchema(true));
    if (!updateFields) return;

    // Get current asset for change tracking
    const currentAsset = await pool.query(`
      SELECT * FROM cmdb_assets WHERE id = $1 AND tenant_id = $2
    `, [id, tenant_id]);

    if (currentAsset.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Asset not found'
      });
    }

    // Build dynamic update query
    const allowedFields = [
      'name', 'description', 'category', 'subcategory', 'environment', 'status',
      'criticality', 'attributes', 'technical_specs', 'location', 'cost_center',
      'department', 'owner_user_id', 'technical_contact', 'business_contact',
      'cloud_provider', 'cloud_resource_id', 'cloud_region', 'cloud_zone',
      'cloud_account_id', 'tags', 'labels'
    ];

    const updates = [];
    const values = [id, tenant_id];
    let paramCount = 2;

    Object.keys(updateFields).forEach(field => {
      if (allowedFields.includes(field)) {
        updates.push(`${field} = $${++paramCount}`);
        values.push(['attributes', 'technical_specs', 'tags', 'labels'].includes(field) 
          ? JSON.stringify(updateFields[field]) 
          : updateFields[field]);
      }
    });

    if (updates.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No valid fields to update'
      });
    }

    // Add updated_by and updated_at
    updates.push(`updated_by = $${++paramCount}`);
    values.push(user_id);

    const query = `
      UPDATE cmdb_assets 
      SET ${updates.join(', ')}
      WHERE id = $1 AND tenant_id = $2
      RETURNING *
    `;

    const result = await pool.query(query, values);

    // Log changes
    const oldAsset = currentAsset.rows[0];
    const newAsset = result.rows[0];

    for (const field of Object.keys(updateFields)) {
      if (allowedFields.includes(field) && oldAsset[field] !== newAsset[field]) {
        await pool.query(`
          INSERT INTO cmdb_change_history (
            tenant_id, asset_id, change_type, field_name, old_value, new_value, 
            change_source, created_by
          ) VALUES ($1, $2, 'updated', $3, $4, $5, 'api', $6)
        `, [
          tenant_id, id, field, 
          JSON.stringify(oldAsset[field]), 
          JSON.stringify(newAsset[field]), 
          user_id
        ]);
      }
    }

    logger.info(`Updated asset: ${id} for tenant ${tenant_id}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    logger.error('Error updating asset:', error);
    if (error.code === '23505') return res.status(409).json({ success: false, error: 'An asset with this name already exists' });
    res.status(500).json({ success: false, error: 'Failed to update asset' });
  }
});

// Delete asset
app.delete('/api/v2/assets/:id', authenticateToken, async (req, res) => {
  try {
    const { tenant_id, user_id } = req.user;
    const { id } = req.params;

    // Check if asset exists
    const assetCheck = await pool.query(`
      SELECT * FROM cmdb_assets WHERE id = $1 AND tenant_id = $2
    `, [id, tenant_id]);

    if (assetCheck.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Asset not found'
      });
    }

    const asset = assetCheck.rows[0];

    // Check for dependencies
    const dependencyCheck = await pool.query(`
      SELECT COUNT(*) as count FROM cmdb_asset_relationships 
      WHERE (source_asset_id = $1 OR target_asset_id = $1) AND tenant_id = $2
    `, [id, tenant_id]);

    if (parseInt(dependencyCheck.rows[0].count) > 0) {
      return res.status(409).json({
        success: false,
        error: 'Cannot delete asset with existing relationships. Remove relationships first.',
        relationships_count: parseInt(dependencyCheck.rows[0].count)
      });
    }

    // Delete asset
    await pool.query(`
      DELETE FROM cmdb_assets WHERE id = $1 AND tenant_id = $2
    `, [id, tenant_id]);

    // Log the deletion
    await pool.query(`
      INSERT INTO cmdb_change_history (
        tenant_id, asset_id, change_type, old_value, change_source, created_by
      ) VALUES ($1, $2, 'deleted', $3, 'api', $4)
    `, [tenant_id, id, JSON.stringify(asset), user_id]);

    logger.info(`Deleted asset: ${id} for tenant ${tenant_id}`);

    res.json({
      success: true,
      message: 'Asset deleted successfully'
    });
  } catch (error) {
    logger.error('Error deleting asset:', error);
    res.status(500).json({ success: false, error: 'Failed to delete asset' });
  }
});

// Get single asset with relationships
app.get('/api/v2/assets/:id', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { id } = req.params;

    // Get asset details
    const assetResult = await pool.query(`
      SELECT 
        a.*,
        at.name as asset_type_name,
        at.category as asset_type_category,
        at.icon as asset_type_icon,
        tc.name as technical_contact_name,
        bc.name as business_contact_name,
        ou.name as owner_name
      FROM cmdb_assets a
      LEFT JOIN cmdb_asset_types at ON a.asset_type_id = at.id
      LEFT JOIN users tc ON a.technical_contact = tc.id
      LEFT JOIN users bc ON a.business_contact = bc.id
      LEFT JOIN users ou ON a.owner_user_id = ou.id
      WHERE a.id = $1 AND a.tenant_id = $2
    `, [id, tenant_id]);

    if (assetResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Asset not found'
      });
    }

    // Get relationships
    const relationshipsResult = await pool.query(`
      SELECT 
        r.*,
        CASE 
          WHEN r.source_asset_id = $1 THEN ta.name
          ELSE sa.name
        END as related_asset_name,
        CASE 
          WHEN r.source_asset_id = $1 THEN r.target_asset_id
          ELSE r.source_asset_id
        END as related_asset_id,
        CASE 
          WHEN r.source_asset_id = $1 THEN 'outgoing'
          ELSE 'incoming'
        END as direction
      FROM cmdb_asset_relationships r
      LEFT JOIN cmdb_assets sa ON r.source_asset_id = sa.id
      LEFT JOIN cmdb_assets ta ON r.target_asset_id = ta.id
      WHERE (r.source_asset_id = $1 OR r.target_asset_id = $1) 
      AND r.tenant_id = $2
      ORDER BY r.relationship_type, related_asset_name
    `, [id, tenant_id]);

    // Get recent changes
    const changesResult = await pool.query(`
      SELECT 
        ch.*,
        u.name as changed_by_name
      FROM cmdb_change_history ch
      LEFT JOIN users u ON ch.created_by = u.id
      WHERE ch.asset_id = $1 AND ch.tenant_id = $2
      ORDER BY ch.created_at DESC
      LIMIT 10
    `, [id, tenant_id]);

    res.json({
      success: true,
      data: {
        asset: assetResult.rows[0],
        relationships: relationshipsResult.rows,
        recent_changes: changesResult.rows
      }
    });
  } catch (error) {
    logger.error('Error fetching asset details:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch asset details' });
  }
});

// =====================================================================
// ASSET TYPE MANAGEMENT
// =====================================================================

// Get asset types
app.get('/api/asset-types', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    
    const result = await pool.query(`
      SELECT * FROM cmdb_asset_types 
      WHERE tenant_id = $1 AND is_active = true
      ORDER BY category, name
    `, [tenant_id]);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    logger.error('Error fetching asset types:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch asset types' });
  }
});

// Create asset type
app.post('/api/asset-types', authenticateToken, async (req, res) => {
  try {
    const { tenant_id, user_id } = req.user;
    const { name, category, icon, color, attributes_schema } = req.body;

    if (!name || !category) {
      return res.status(400).json({
        success: false,
        error: 'name and category are required'
      });
    }

    const result = await pool.query(`
      INSERT INTO cmdb_asset_types (
        tenant_id, name, category, icon, color, attributes_schema
      ) VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [tenant_id, name, category, icon, color || '#6b7280', JSON.stringify(attributes_schema || {})]);

    logger.info(`Created asset type: ${name} for tenant ${tenant_id}`);

    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    if (error.code === '23505') { // Unique constraint violation
      return res.status(409).json({
        success: false,
        error: 'Asset type with this name already exists'
      });
    }
    logger.error('Error creating asset type:', error);
    res.status(500).json({ success: false, error: 'Failed to create asset type' });
  }
});

// =====================================================================

// Get enhanced assets with cloud support
app.get('/api/v2/assets', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { 
      page = 1, 
      limit = 50, 
      category, 
      environment, 
      status, 
      cloud_provider,
      search,
      criticality
    } = req.query;

    const offset = (page - 1) * limit;
    let whereConditions = ['a.tenant_id = $1'];
    let queryParams = [tenant_id];
    let paramCount = 1;

    // Add filters
    if (category) {
      queryParams.push(category);
      whereConditions.push(`a.category = $${++paramCount}`);
    }
    if (environment) {
      queryParams.push(environment);
      whereConditions.push(`a.environment = $${++paramCount}`);
    }
    if (status) {
      queryParams.push(status);
      whereConditions.push(`a.status = $${++paramCount}`);
    }
    if (cloud_provider) {
      queryParams.push(cloud_provider);
      whereConditions.push(`a.cloud_provider = $${++paramCount}`);
    }
    if (criticality) {
      queryParams.push(criticality);
      whereConditions.push(`a.criticality = $${++paramCount}`);
    }
    if (search) {
      queryParams.push(`%${search}%`);
      whereConditions.push(`(a.name ILIKE $${++paramCount} OR a.description ILIKE $${paramCount})`);
    }

    const whereClause = whereConditions.join(' AND ');
    
    // Check if enhanced CMDB tables exist, fallback to original if not
    const tableExistsResult = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'cmdb_assets'
      )
    `);

    const useEnhancedTables = tableExistsResult.rows[0].exists;

    if (useEnhancedTables) {
      // Use enhanced CMDB tables
      const countResult = await pool.query(`
        SELECT COUNT(*) as total
        FROM cmdb_assets a
        WHERE ${whereClause}
      `, queryParams);

      queryParams.push(limit, offset);
      const assetsResult = await pool.query(`
        SELECT 
          a.*,
          at.name as asset_type_name,
          at.category as asset_type_category,
          at.icon as asset_type_icon,
          tc.name as technical_contact_name,
          bc.name as business_contact_name
        FROM cmdb_assets a
        LEFT JOIN cmdb_asset_types at ON a.asset_type_id = at.id
        LEFT JOIN users tc ON a.technical_contact = tc.id
        LEFT JOIN users bc ON a.business_contact = bc.id
        WHERE ${whereClause}
        ORDER BY a.name
        LIMIT $${++paramCount} OFFSET $${++paramCount}
      `, queryParams);

      res.json({
        success: true,
        enhanced: true,
        data: {
          assets: assetsResult.rows,
          pagination: {
            total: parseInt(countResult.rows[0].total),
            page: parseInt(page),
            limit: parseInt(limit),
            pages: Math.ceil(parseInt(countResult.rows[0].total) / limit)
          }
        }
      });
    } else {
      // Fallback to original configuration_items table
      logger.info('Enhanced CMDB tables not found, using original configuration_items');
      const result = await pool.query(`
        SELECT 
          id,
          name,
          type as category,
          environment,
          status,
          properties as attributes,
          created_at,
          updated_at
        FROM configuration_items 
        WHERE tenant_id = $1
        ORDER BY name
        LIMIT $2 OFFSET $3
      `, [tenant_id, limit, offset]);

      res.json({
        success: true,
        enhanced: false,
        data: {
          assets: result.rows,
          pagination: {
            total: result.rows.length,
            page: parseInt(page),
            limit: parseInt(limit),
            pages: 1
          }
        }
      });
    }
  } catch (error) {
    logger.error('Error fetching enhanced assets:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch assets' });
  }
});

// Get cloud asset discovery status
app.get('/api/cloud/discovery-status', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;

    // Check if enhanced tables exist
    const tableExistsResult = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'cmdb_discovery_sources'
      )
    `);

    if (!tableExistsResult.rows[0].exists) {
      return res.json({
        success: true,
        enhanced_cmdb_available: false,
        message: 'Enhanced CMDB with cloud discovery not yet migrated'
      });
    }

    const sourcesResult = await pool.query(`
      SELECT 
        source_type,
        status,
        COUNT(*) as count,
        SUM(discovered_assets_count) as total_assets
      FROM cmdb_discovery_sources 
      WHERE tenant_id = $1
      GROUP BY source_type, status
      ORDER BY source_type
    `, [tenant_id]);

    const recentRunsResult = await pool.query(`
      SELECT 
        ds.name as source_name,
        ds.source_type,
        dl.status,
        dl.assets_discovered,
        dl.started_at,
        dl.completed_at
      FROM cmdb_discovery_logs dl
      JOIN cmdb_discovery_sources ds ON dl.discovery_source_id = ds.id
      WHERE dl.tenant_id = $1
      ORDER BY dl.started_at DESC
      LIMIT 10
    `, [tenant_id]);

    res.json({
      success: true,
      enhanced_cmdb_available: true,
      data: {
        discovery_sources: sourcesResult.rows,
        recent_runs: recentRunsResult.rows
      }
    });
  } catch (error) {
    logger.error('Error fetching cloud discovery status:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch discovery status' });
  }
});

// Create cloud discovery source
app.post('/api/cloud/discovery-sources', async (req, res) => {
  try {
    const { tenant_id, user_id } = req.user;
    const { name, source_type, description, connection_config, discovery_rules } = req.body;

    // Validate input
    if (!name || !source_type || !connection_config) {
      return res.status(400).json({ 
        success: false, 
        error: 'name, source_type, and connection_config are required' 
      });
    }

    // Check if enhanced tables exist
    const tableExistsResult = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'cmdb_discovery_sources'
      )
    `);

    if (!tableExistsResult.rows[0].exists) {
      return res.status(400).json({
        success: false,
        error: 'Enhanced CMDB tables not available. Please run migration first.',
        migration_required: true
      });
    }

    const result = await pool.query(`
      INSERT INTO cmdb_discovery_sources (
        tenant_id, name, source_type, description, connection_config, 
        discovery_rules, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `, [tenant_id, name, source_type, description, connection_config, discovery_rules || {}, user_id]);

    logger.info(`Created cloud discovery source: ${name} (${source_type}) for tenant ${tenant_id}`);

    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    logger.error('Error creating discovery source:', error);
    res.status(500).json({ success: false, error: 'Failed to create discovery source' });
  }
});

// Get cloud assets summary by provider
app.get('/api/cloud/summary', async (req, res) => {
  try {
    const { tenant_id } = req.user;

    // Check if enhanced tables exist
    const tableExistsResult = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'cmdb_assets'
      )
    `);

    if (!tableExistsResult.rows[0].exists) {
      // Fallback to original tables
      const result = await pool.query(`
        SELECT 
          'legacy' as provider,
          COUNT(*) as asset_count,
          'Configuration Items' as service_type
        FROM configuration_items 
        WHERE tenant_id = $1
        GROUP BY 'legacy'
      `, [tenant_id]);

      return res.json({
        success: true,
        enhanced: false,
        data: result.rows
      });
    }

    // Use enhanced tables
    const result = await pool.query(`
      SELECT 
        COALESCE(cloud_provider, 'on-premise') as provider,
        COUNT(*) as asset_count,
        SUM(CASE WHEN annual_cost IS NOT NULL THEN annual_cost ELSE 0 END) as total_annual_cost,
        AVG(CASE WHEN uptime_percentage IS NOT NULL THEN uptime_percentage ELSE 0 END) as avg_uptime,
        COUNT(CASE WHEN status = 'active' THEN 1 END) as active_count,
        COUNT(CASE WHEN criticality = 'critical' THEN 1 END) as critical_count
      FROM cmdb_assets 
      WHERE tenant_id = $1
      GROUP BY COALESCE(cloud_provider, 'on-premise')
      ORDER BY asset_count DESC
    `, [tenant_id]);

    res.json({
      success: true,
      enhanced: true,
      data: result.rows
    });
  } catch (error) {
    logger.error('Error fetching cloud summary:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch cloud summary' });
  }
});

// Get asset relationships (enhanced)
app.get('/api/assets/:id/relationships', async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { id } = req.params;

    // Check if enhanced tables exist
    const tableExistsResult = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'cmdb_asset_relationships'
      )
    `);

    if (!tableExistsResult.rows[0].exists) {
      // Fallback to original ci_relationships
      const result = await pool.query(`
        SELECT 
          r.*,
          ci_source.name as source_name,
          ci_target.name as target_name
        FROM ci_relationships r
        LEFT JOIN configuration_items ci_source ON r.source_id = ci_source.id
        LEFT JOIN configuration_items ci_target ON r.target_id = ci_target.id
        WHERE (r.source_id = $1 OR r.target_id = $1)
        AND (ci_source.tenant_id = $2 OR ci_target.tenant_id = $2)
      `, [id, tenant_id]);

      return res.json({
        success: true,
        enhanced: false,
        data: result.rows
      });
    }

    // Get relationships where this asset is involved
    const outgoingRelsResult = await pool.query(`
      SELECT 
        r.*,
        a.name as target_asset_name,
        a.category as target_asset_category,
        a.cloud_provider as target_cloud_provider
      FROM cmdb_asset_relationships r
      JOIN cmdb_assets a ON r.target_asset_id = a.id
      WHERE r.source_asset_id = $1 AND r.tenant_id = $2
      ORDER BY r.relationship_type, a.name
    `, [id, tenant_id]);

    const incomingRelsResult = await pool.query(`
      SELECT 
        r.*,
        a.name as source_asset_name,
        a.category as source_asset_category,
        a.cloud_provider as source_cloud_provider
      FROM cmdb_asset_relationships r
      JOIN cmdb_assets a ON r.source_asset_id = a.id
      WHERE r.target_asset_id = $1 AND r.tenant_id = $2
      ORDER BY r.relationship_type, a.name
    `, [id, tenant_id]);

    res.json({
      success: true,
      enhanced: true,
      data: {
        outgoing: outgoingRelsResult.rows,
        incoming: incomingRelsResult.rows
      }
    });
  } catch (error) {
    logger.error('Error fetching asset relationships:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch relationships' });
  }
});

// Link asset to ticket
app.post('/api/assets/:asset_id/tickets/:ticket_id/link', async (req, res) => {
  try {
    const { tenant_id, user_id } = req.user;
    const { asset_id, ticket_id } = req.params;
    const { relationship_type = 'affects', impact_level = 'medium', notes } = req.body;

    // Check if enhanced tables exist
    const tableExistsResult = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'cmdb_ticket_relationships'
      )
    `);

    if (!tableExistsResult.rows[0].exists) {
      return res.status(400).json({
        success: false,
        error: 'Enhanced CMDB ticket linking not available. Please run migration first.',
        migration_required: true
      });
    }

    // Verify asset and ticket exist and belong to tenant
    const assetCheck = await pool.query(`
      SELECT id FROM cmdb_assets WHERE id = $1 AND tenant_id = $2
    `, [asset_id, tenant_id]);

    const ticketCheck = await pool.query(`
      SELECT id FROM tickets WHERE id = $1 AND tenant_id = $2
    `, [ticket_id, tenant_id]);

    if (assetCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Asset not found' });
    }
    if (ticketCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }

    const result = await pool.query(`
      INSERT INTO cmdb_ticket_relationships (
        tenant_id, ticket_id, asset_id, relationship_type, impact_level, notes, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (ticket_id, asset_id, relationship_type) 
      DO UPDATE SET
        impact_level = EXCLUDED.impact_level,
        notes = EXCLUDED.notes,
        created_by = EXCLUDED.created_by
      RETURNING *
    `, [tenant_id, ticket_id, asset_id, relationship_type, impact_level, notes, user_id]);

    logger.info(`Linked asset ${asset_id} to ticket ${ticket_id} with relationship ${relationship_type}`);

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    logger.error('Error linking asset to ticket:', error);
    res.status(500).json({ success: false, error: 'Failed to link asset to ticket' });
  }
});

// Get CMDB migration status
app.get('/api/migration-status', async (req, res) => {
  try {
    const requiredTables = [
      'cmdb_asset_types',
      'cmdb_assets', 
      'cmdb_asset_relationships',
      'cmdb_discovery_sources',
      'cmdb_business_services',
      'cmdb_ticket_relationships'
    ];

    const results = {};
    for (const tableName of requiredTables) {
      const result = await pool.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.tables 
          WHERE table_schema = 'public' 
          AND table_name = $1
        )
      `, [tableName]);
      results[tableName] = result.rows[0].exists;
    }

    const allTablesExist = Object.values(results).every(exists => exists);

    res.json({
      success: true,
      enhanced_cmdb_available: allTablesExist,
      tables: results,
      migration_file: 'backend-ex/database/migrations/010-cmdb-enhancement.sql'
    });
  } catch (error) {
    logger.error('Error checking migration status:', error);
    res.status(500).json({ success: false, error: 'Failed to check migration status' });
  }
});

// =====================================================================
// CLOUD DISCOVERY AND INTEGRATION
// =====================================================================

// Ad-hoc cloud discovery with credentials in the request body (nothing is stored). `dry_run` returns what was found;
// otherwise the resources are imported into the CMDB. These use the same SDK discovery as the saved providers.
async function runAdHocDiscovery(req, res, providerType, credentials, label) {
  const { tenant_id } = req.user;
  const dryRun = req.body?.dry_run === true || req.body?.dry_run === 'true';
  try {
    const assets = providerType === 'aws' ? await discoverAWSAssets(credentials, tenant_id)
      : providerType === 'azure' ? await discoverAzureAssets(credentials, tenant_id)
      : await discoverGCPAssets(credentials, tenant_id);
    let result = { created: 0, updated: 0, errors: 0 };
    if (!dryRun) result = await importDiscoveredAssets(assets, providerType, tenant_id);
    res.json({
      success: true,
      data: {
        discovered: assets.length,
        created: result.created,
        updated: result.updated,
        dry_run: dryRun,
        assets: dryRun ? assets : undefined
      }
    });
  } catch (error) {
    logger.error(`Error in ${label} discovery:`, error.message);
    res.status(502).json({ success: false, error: `${label} discovery failed: ${error.message}` });
  }
}

// AWS Asset Discovery
app.post('/api/cloud/aws/discover', async (req, res) => {
  const { access_key_id, secret_access_key, region = 'us-east-1' } = req.body || {};
  if (!access_key_id || !secret_access_key) {
    return res.status(400).json({ success: false, error: 'AWS credentials are required' });
  }
  await runAdHocDiscovery(req, res, 'aws', { access_key: access_key_id, secret_key: secret_access_key, region }, 'AWS');
});

// Azure Asset Discovery
app.post('/api/cloud/azure/discover', async (req, res) => {
  const { subscription_id, client_id, client_secret, tenant_id: azure_tenant_id } = req.body || {};
  if (!subscription_id || !client_id || !client_secret || !azure_tenant_id) {
    return res.status(400).json({ success: false, error: 'Azure credentials are required' });
  }
  await runAdHocDiscovery(req, res, 'azure', { subscription_id, client_id, client_secret, tenant_id: azure_tenant_id }, 'Azure');
});

// GCP Asset Discovery
app.post('/api/cloud/gcp/discover', async (req, res) => {
  const { project_id, service_account_key } = req.body || {};
  if (!project_id || !service_account_key) {
    return res.status(400).json({ success: false, error: 'GCP credentials are required' });
  }
  await runAdHocDiscovery(req, res, 'gcp', { project_id, service_account_key }, 'GCP');
});

// =====================================================================
// DEPENDENCY MAPPING AND IMPACT ANALYSIS
// =====================================================================

// Get asset dependency map
app.get('/api/assets/:id/dependency-map', async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { id } = req.params;
    const { depth = 3 } = req.query;

    const dependencyMap = await buildDependencyMap(id, tenant_id, parseInt(depth));

    res.json({
      success: true,
      data: dependencyMap
    });
  } catch (error) {
    logger.error('Error building dependency map:', error);
    res.status(500).json({ success: false, error: 'Failed to build dependency map' });
  }
});

// Impact analysis for asset changes
app.post('/api/assets/:id/impact-analysis', async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { id } = req.params;
    const { change_type, planned_downtime_minutes = 0 } = req.body;

    const impact = await analyzeImpact(id, tenant_id, change_type, planned_downtime_minutes);

    res.json({
      success: true,
      data: impact
    });
  } catch (error) {
    logger.error('Error analyzing impact:', error);
    res.status(500).json({ success: false, error: 'Failed to analyze impact' });
  }
});

// =====================================================================
// BUSINESS SERVICE MANAGEMENT
// =====================================================================

// Get business services
app.get('/api/business-services', async (req, res) => {
  try {
    const { tenant_id } = req.user;

    const result = await pool.query(`
      SELECT 
        bs.*,
        u1.name as service_owner_name,
        u2.name as technical_lead_name,
        u3.name as business_contact_name,
        COUNT(sa.asset_id) as asset_count
      FROM cmdb_business_services bs
      LEFT JOIN users u1 ON bs.service_owner = u1.id
      LEFT JOIN users u2 ON bs.technical_lead = u2.id
      LEFT JOIN users u3 ON bs.business_contact = u3.id
      LEFT JOIN cmdb_service_assets sa ON bs.id = sa.business_service_id
      WHERE bs.tenant_id = $1
      GROUP BY bs.id, u1.name, u2.name, u3.name
      ORDER BY bs.name
    `, [tenant_id]);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    logger.error('Error fetching business services:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch business services' });
  }
});

// Create business service
app.post('/api/business-services', async (req, res) => {
  try {
    const { tenant_id, user_id } = req.user;
    const {
      name,
      description,
      service_type = 'customer_facing',
      criticality = 'medium',
      service_owner,
      technical_lead,
      business_contact,
      cost_center,
      annual_cost,
      sla_target,
      tags = {}
    } = req.body;

    if (!name) {
      return res.status(400).json({
        success: false,
        error: 'name is required'
      });
    }

    const result = await pool.query(`
      INSERT INTO cmdb_business_services (
        tenant_id, name, description, service_type, criticality,
        service_owner, technical_lead, business_contact, cost_center,
        annual_cost, sla_target, tags, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING *
    `, [
      tenant_id, name, description, service_type, criticality,
      service_owner, technical_lead, business_contact, cost_center,
      annual_cost, sla_target, JSON.stringify(tags), user_id
    ]);

    logger.info(`Created business service: ${name} for tenant ${tenant_id}`);

    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        success: false,
        error: 'Business service with this name already exists'
      });
    }
    logger.error('Error creating business service:', error);
    res.status(500).json({ success: false, error: 'Failed to create business service' });
  }
});

// =====================================================================
// CLOUD DISCOVERY FUNCTIONS - REAL IMPLEMENTATIONS
// =====================================================================

/**
 * Discover AWS Assets using AWS SDK v3
 * Supports EC2 instances, RDS databases, S3 buckets
 */
async function discoverAWSAssets(credentials, tenantId) {
  const assets = [];
  
  if (!credentials?.access_key || !credentials?.secret_key) {
    logger.warn('AWS credentials not configured');
    return assets;
  }
  
  const awsConfig = {
    credentials: {
      accessKeyId: credentials.access_key,
      secretAccessKey: credentials.secret_key
    },
    region: credentials.region || 'us-east-1'
  };
  
  try {
    // Discover EC2 Instances
    const ec2Client = new EC2Client(awsConfig);
    const ec2Response = await ec2Client.send(new DescribeInstancesCommand({}));
    
    for (const reservation of ec2Response.Reservations || []) {
      for (const instance of reservation.Instances || []) {
        const nameTag = instance.Tags?.find(t => t.Key === 'Name');
        assets.push({
          resource_id: instance.InstanceId,
          name: nameTag?.Value || instance.InstanceId,
          type: 'EC2 Instance',
          status: instance.State?.Name || 'unknown',
          region: credentials.region,
          attributes: {
            instance_type: instance.InstanceType,
            vpc_id: instance.VpcId,
            subnet_id: instance.SubnetId,
            security_groups: instance.SecurityGroups?.map(sg => sg.GroupId) || [],
            public_ip: instance.PublicIpAddress,
            private_ip: instance.PrivateIpAddress,
            launch_time: instance.LaunchTime,
            architecture: instance.Architecture,
            platform: instance.Platform || 'linux',
            tags: Object.fromEntries((instance.Tags || []).map(t => [t.Key, t.Value]))
          },
          specs: {
            cpu_cores: instance.CpuOptions?.CoreCount || 0,
            threads_per_core: instance.CpuOptions?.ThreadsPerCore || 0
          }
        });
      }
    }
    logger.info(`AWS: Discovered ${assets.filter(a => a.type === 'EC2 Instance').length} EC2 instances`);
    
    // Discover RDS Databases
    const rdsClient = new RDSClient(awsConfig);
    const rdsResponse = await rdsClient.send(new DescribeDBInstancesCommand({}));
    
    for (const db of rdsResponse.DBInstances || []) {
      assets.push({
        resource_id: db.DbiResourceId || db.DBInstanceIdentifier,
        name: db.DBInstanceIdentifier,
        type: 'RDS Database',
        status: db.DBInstanceStatus || 'unknown',
        region: credentials.region,
        attributes: {
          engine: db.Engine,
          engine_version: db.EngineVersion,
          db_instance_class: db.DBInstanceClass,
          allocated_storage: db.AllocatedStorage,
          multi_az: db.MultiAZ,
          storage_type: db.StorageType,
          endpoint: db.Endpoint?.Address,
          port: db.Endpoint?.Port
        },
        specs: {
          storage_gb: db.AllocatedStorage,
          iops: db.Iops || 0
        }
      });
    }
    logger.info(`AWS: Discovered ${assets.filter(a => a.type === 'RDS Database').length} RDS databases`);
    
    // Discover S3 Buckets
    const s3Client = new S3Client(awsConfig);
    const s3Response = await s3Client.send(new ListBucketsCommand({}));
    
    for (const bucket of s3Response.Buckets || []) {
      assets.push({
        resource_id: bucket.Name,
        name: bucket.Name,
        type: 'S3 Bucket',
        status: 'active',
        region: credentials.region,
        attributes: {
          creation_date: bucket.CreationDate,
          bucket_type: 's3'
        },
        specs: {}
      });
    }
    logger.info(`AWS: Discovered ${assets.filter(a => a.type === 'S3 Bucket').length} S3 buckets`);
    
  } catch (error) {
    logger.error('AWS Discovery error:', error.message);
    throw new Error(`AWS Discovery failed: ${error.message}`);
  }
  
  return assets;
}

/**
 * Discover Azure Assets using Azure SDK
 * Supports Virtual Machines, Resource Groups
 */
async function discoverAzureAssets(credentials, tenantId) {
  const assets = [];
  
  if (!credentials?.subscription_id || !credentials?.tenant_id || 
      !credentials?.client_id || !credentials?.client_secret) {
    logger.warn('Azure credentials not configured');
    return assets;
  }
  
  try {
    // Create Azure credential
    const credential = new ClientSecretCredential(
      credentials.tenant_id,
      credentials.client_id,
      credentials.client_secret
    );
    
    // Discover Virtual Machines
    const computeClient = new ComputeManagementClient(credential, credentials.subscription_id);
    
    for await (const vm of computeClient.virtualMachines.listAll()) {
      // Extract resource group from resource ID
      const rgMatch = vm.id?.match(/resourceGroups\/([^\/]+)/);
      const resourceGroup = rgMatch ? rgMatch[1] : 'unknown';
      
      assets.push({
        resource_id: vm.id,
        name: vm.name,
        type: 'Azure VM',
        status: vm.provisioningState || 'unknown',
        region: vm.location,
        attributes: {
          vm_size: vm.hardwareProfile?.vmSize,
          os_type: vm.storageProfile?.osDisk?.osType,
          resource_group: resourceGroup,
          availability_set: vm.availabilitySet?.id,
          zones: vm.zones,
          network_interfaces: vm.networkProfile?.networkInterfaces?.map(ni => ni.id),
          tags: vm.tags || {}
        },
        specs: {}
      });
    }
    logger.info(`Azure: Discovered ${assets.filter(a => a.type === 'Azure VM').length} VMs`);
    
    // Discover Resource Groups
    const resourceClient = new ResourceManagementClient(credential, credentials.subscription_id);
    
    for await (const rg of resourceClient.resourceGroups.list()) {
      assets.push({
        resource_id: rg.id,
        name: rg.name,
        type: 'Azure Resource Group',
        status: rg.properties?.provisioningState || 'unknown',
        region: rg.location,
        attributes: {
          tags: rg.tags,
          managed_by: rg.managedBy
        },
        specs: {}
      });
    }
    logger.info(`Azure: Discovered ${assets.filter(a => a.type === 'Azure Resource Group').length} resource groups`);
    
  } catch (error) {
    logger.error('Azure Discovery error:', error.message);
    throw new Error(`Azure Discovery failed: ${error.message}`);
  }
  
  return assets;
}

/**
 * Discover GCP Assets using Google Cloud SDK
 * Supports Compute Engine instances
 */
async function discoverGCPAssets(credentials, tenantId) {
  const assets = [];
  
  if (!credentials?.project_id) {
    logger.warn('GCP credentials not configured');
    return assets;
  }
  
  try {
    // Parse service account credentials if provided
    let authOptions = { projectId: credentials.project_id };
    
    if (credentials.service_account_key || credentials.credentials_json) {
      const keyData = credentials.service_account_key || credentials.credentials_json;
      const parsedKey = typeof keyData === 'string' ? JSON.parse(keyData) : keyData;
      authOptions.credentials = parsedKey;
    }
    
    // Discover Compute Engine Instances
    const computeClient = new InstancesClient(authOptions);
    
    // List all instances across all zones
    const [instances] = await computeClient.aggregatedList({
      project: credentials.project_id
    });
    
    for (const [zone, instancesInZone] of instances) {
      if (!instancesInZone.instances) continue;
      
      for (const instance of instancesInZone.instances) {
        assets.push({
          resource_id: `projects/${credentials.project_id}/zones/${zone}/instances/${instance.name}`,
          name: instance.name,
          type: 'GCP Compute Instance',
          status: instance.status?.toLowerCase() || 'unknown',
          region: zone,
          attributes: {
            machine_type: instance.machineType?.split('/').pop(),
            zone: zone,
            network_interfaces: instance.networkInterfaces?.map(ni => ({
              network: ni.network?.split('/').pop(),
              internal_ip: ni.networkIP,
              external_ip: ni.accessConfigs?.[0]?.natIP
            })),
            disks: instance.disks?.map(d => ({
              name: d.source?.split('/').pop(),
              size_gb: d.diskSizeGb,
              type: d.type
            })),
            labels: instance.labels
          },
          specs: {
            cpu_platform: instance.cpuPlatform
          }
        });
      }
    }
    logger.info(`GCP: Discovered ${assets.length} compute instances`);
    
  } catch (error) {
    logger.error('GCP Discovery error:', error.message);
    throw new Error(`GCP Discovery failed: ${error.message}`);
  }
  
  return assets;
}

async function ensureAWSAssetTypes(tenantId) {
  const assetTypes = [
    { name: 'EC2 Instance', category: 'compute' },
    { name: 'RDS Database', category: 'database' },
    { name: 'S3 Bucket', category: 'storage' }
  ];

  const results = [];
  for (const type of assetTypes) {
    const existing = await pool.query(`
      SELECT * FROM cmdb_asset_types 
      WHERE name = $1 AND tenant_id = $2
    `, [type.name, tenantId]);

    if (existing.rows.length > 0) {
      results.push(existing.rows[0]);
    } else {
      const created = await pool.query(`
        INSERT INTO cmdb_asset_types (tenant_id, name, category, icon)
        VALUES ($1, $2, $3, $4) RETURNING *
      `, [tenantId, type.name, type.category, 'cloud']);
      results.push(created.rows[0]);
    }
  }
  return results;
}

async function buildDependencyMap(assetId, tenantId, depth) {
  // Recursive function to build dependency tree
  const visited = new Set();
  
  async function getDependencies(id, currentDepth) {
    if (currentDepth <= 0 || visited.has(id)) return null;
    visited.add(id);

    const asset = await pool.query(`
      SELECT id, name, category, status, criticality FROM cmdb_assets 
      WHERE id = $1 AND tenant_id = $2
    `, [id, tenantId]);

    if (asset.rows.length === 0) return null;

    const dependencies = await pool.query(`
      SELECT 
        r.relationship_type,
        a.id, a.name, a.category, a.status, a.criticality
      FROM cmdb_asset_relationships r
      JOIN cmdb_assets a ON r.target_asset_id = a.id
      WHERE r.source_asset_id = $1 AND r.tenant_id = $2
    `, [id, tenantId]);

    const children = [];
    for (const dep of dependencies.rows) {
      const child = await getDependencies(dep.id, currentDepth - 1);
      if (child) {
        children.push({
          relationship: dep.relationship_type,
          ...child
        });
      }
    }

    return {
      ...asset.rows[0],
      dependencies: children
    };
  }

  return await getDependencies(assetId, depth);
}

async function analyzeImpact(assetId, tenantId, changeType, plannedDowntime) {
  // Get all assets that depend on this asset
  const impactedAssets = await pool.query(`
    WITH RECURSIVE asset_deps AS (
      SELECT target_asset_id as asset_id, relationship_type, 1 as level
      FROM cmdb_asset_relationships 
      WHERE source_asset_id = $1 AND tenant_id = $2
      
      UNION ALL
      
      SELECT r.target_asset_id, r.relationship_type, ad.level + 1
      FROM cmdb_asset_relationships r
      JOIN asset_deps ad ON r.source_asset_id = ad.asset_id
      WHERE r.tenant_id = $2 AND ad.level < 5
    )
    SELECT DISTINCT 
      a.id, a.name, a.category, a.criticality, a.status,
      ad.relationship_type, ad.level
    FROM asset_deps ad
    JOIN cmdb_assets a ON ad.asset_id = a.id
    ORDER BY ad.level, a.criticality DESC, a.name
  `, [assetId, tenantId]);

  // Get business services affected
  const affectedServices = await pool.query(`
    SELECT DISTINCT bs.id, bs.name, bs.criticality, bs.sla_target
    FROM cmdb_business_services bs
    JOIN cmdb_service_assets sa ON bs.id = sa.business_service_id
    WHERE sa.asset_id = $1 AND bs.tenant_id = $2
  `, [assetId, tenantId]);

  return {
    change_type: changeType,
    planned_downtime_minutes: plannedDowntime,
    impacted_assets: impactedAssets.rows,
    affected_services: affectedServices.rows,
    risk_level: calculateRiskLevel(impactedAssets.rows, affectedServices.rows, changeType),
    recommendations: generateRecommendations(changeType, impactedAssets.rows)
  };
}

function calculateRiskLevel(impactedAssets, affectedServices, changeType) {
  let riskScore = 0;
  
  // Factor in criticality of impacted assets
  impactedAssets.forEach(asset => {
    switch(asset.criticality) {
      case 'critical': riskScore += 3; break;
      case 'high': riskScore += 2; break;
      case 'medium': riskScore += 1; break;
    }
  });
  
  // Factor in affected services
  affectedServices.forEach(service => {
    switch(service.criticality) {
      case 'critical': riskScore += 5; break;
      case 'high': riskScore += 3; break;
      case 'medium': riskScore += 1; break;
    }
  });
  
  // Factor in change type
  const changeRisk = {
    'update': 1,
    'restart': 2,
    'configuration': 2,
    'hardware': 3,
    'migration': 4,
    'decommission': 5
  };
  riskScore += changeRisk[changeType] || 1;
  
  if (riskScore >= 10) return 'critical';
  if (riskScore >= 6) return 'high';
  if (riskScore >= 3) return 'medium';
  return 'low';
}

function generateRecommendations(changeType, impactedAssets) {
  const recommendations = [];
  
  if (impactedAssets.length > 0) {
    recommendations.push('Notify stakeholders of potentially impacted systems');
    recommendations.push('Consider implementing change during maintenance window');
  }
  
  const criticalAssets = impactedAssets.filter(a => a.criticality === 'critical');
  if (criticalAssets.length > 0) {
    recommendations.push('Extra caution required due to critical asset dependencies');
    recommendations.push('Consider staging the change in non-production environment first');
  }
  
  if (changeType === 'decommission') {
    recommendations.push('Ensure all dependencies are migrated or removed');
    recommendations.push('Update documentation and runbooks');
  }
  
  return recommendations;
}

// Health check endpoint
// =====================================================================
// BUSINESS SERVICES (list, detail with dependent assets and linked tickets, create, edit, delete, link assets)
// =====================================================================
const BUSINESS_SERVICE_TYPES = ['customer_facing', 'internal', 'infrastructure', 'platform'];
const BUSINESS_SERVICE_CRITICALITY = ['low', 'medium', 'high', 'critical'];
const BUSINESS_SERVICE_STATUS = ['active', 'inactive', 'planned', 'retired'];

app.get('/api/cmdb/business-services', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const result = await pool.query(`
      SELECT bs.id, bs.name, bs.description, bs.service_type, bs.status, bs.criticality, bs.sla_target,
             bs.current_availability, bs.cost_center, bs.annual_cost, bs.created_at, bs.updated_at,
             (SELECT COUNT(*) FROM cmdb_service_assets sa WHERE sa.business_service_id = bs.id AND sa.tenant_id = bs.tenant_id) AS asset_count,
             (SELECT COUNT(DISTINCT tr.ticket_id)
                FROM cmdb_service_assets sa
                JOIN cmdb_ticket_relationships tr ON tr.asset_id = sa.asset_id AND tr.tenant_id = bs.tenant_id
               WHERE sa.business_service_id = bs.id AND sa.tenant_id = bs.tenant_id) AS ticket_count
      FROM cmdb_business_services bs
      WHERE bs.tenant_id = $1
      ORDER BY CASE bs.criticality WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, bs.name
    `, [tenant_id]);
    res.json({
      success: true,
      data: result.rows.map((r) => ({ ...r, asset_count: parseInt(r.asset_count, 10), ticket_count: parseInt(r.ticket_count, 10) }))
    });
  } catch (error) {
    logger.error('Error listing business services:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch business services' });
  }
});

app.get('/api/cmdb/business-services/:id', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { id } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(404).json({ success: false, error: 'Business service not found' });
    const service = await pool.query('SELECT * FROM cmdb_business_services WHERE id = $1 AND tenant_id = $2', [id, tenant_id]);
    if (service.rows.length === 0) return res.status(404).json({ success: false, error: 'Business service not found' });

    const assets = await pool.query(`
      SELECT a.id, a.name, a.category, a.subcategory, a.environment, a.status, a.criticality,
             sa.role, sa.dependency_level, sa.id AS link_id
      FROM cmdb_service_assets sa
      JOIN cmdb_assets a ON a.id = sa.asset_id
      WHERE sa.business_service_id = $1 AND sa.tenant_id = $2
      ORDER BY sa.dependency_level DESC NULLS LAST, a.name
    `, [id, tenant_id]);

    const tickets = await pool.query(`
      SELECT DISTINCT ON (t.id) t.id, t.title, t.status, t.priority, t.created_at,
             a.name AS asset_name, tr.relationship_type, tr.impact_level
      FROM cmdb_service_assets sa
      JOIN cmdb_ticket_relationships tr ON tr.asset_id = sa.asset_id AND tr.tenant_id = sa.tenant_id
      JOIN tickets t ON t.id = tr.ticket_id AND t.tenant_id = sa.tenant_id
      JOIN cmdb_assets a ON a.id = sa.asset_id
      WHERE sa.business_service_id = $1 AND sa.tenant_id = $2
      ORDER BY t.id, t.created_at DESC
    `, [id, tenant_id]);
    const ticketRows = tickets.rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 50);

    res.json({ success: true, data: { service: service.rows[0], assets: assets.rows, tickets: ticketRows } });
  } catch (error) {
    logger.error('Error fetching business service:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch business service' });
  }
});

app.post('/api/cmdb/business-services', authenticateToken, async (req, res) => {
  try {
    const { tenant_id, user_id } = req.user;
    const input = parseBody(req, res, businessServiceSchema(false));
    if (!input) return;
    const { name, description, service_type = 'internal', criticality = 'medium', status = 'active', sla_target, cost_center } = input;
    if (!BUSINESS_SERVICE_TYPES.includes(service_type)) return res.status(400).json({ success: false, error: 'Unknown service type' });
    if (!BUSINESS_SERVICE_CRITICALITY.includes(criticality)) return res.status(400).json({ success: false, error: 'Unknown criticality' });
    if (!BUSINESS_SERVICE_STATUS.includes(status)) return res.status(400).json({ success: false, error: 'Unknown status' });
    const result = await pool.query(`
      INSERT INTO cmdb_business_services (tenant_id, name, description, service_type, criticality, status, sla_target, cost_center, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *
    `, [tenant_id, String(name).trim(), description || null, service_type, criticality, status, sla_target || null, cost_center || null, user_id]);
    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ success: false, error: 'A business service with this name already exists' });
    logger.error('Error creating business service:', error);
    res.status(500).json({ success: false, error: 'Failed to create business service' });
  }
});

app.put('/api/cmdb/business-services/:id', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { id } = req.params;
    const body = parseBody(req, res, businessServiceSchema(true));
    if (!body) return;
    const sets = [];
    const values = [];
    const add = (column, value) => { values.push(value); sets.push(`${column} = $${values.length}`); };
    if (body.name !== undefined) { if (!String(body.name).trim()) return res.status(400).json({ success: false, error: 'Name is required' }); add('name', String(body.name).trim()); }
    if (body.description !== undefined) add('description', body.description || null);
    if (body.service_type !== undefined) { if (!BUSINESS_SERVICE_TYPES.includes(body.service_type)) return res.status(400).json({ success: false, error: 'Unknown service type' }); add('service_type', body.service_type); }
    if (body.criticality !== undefined) { if (!BUSINESS_SERVICE_CRITICALITY.includes(body.criticality)) return res.status(400).json({ success: false, error: 'Unknown criticality' }); add('criticality', body.criticality); }
    if (body.status !== undefined) { if (!BUSINESS_SERVICE_STATUS.includes(body.status)) return res.status(400).json({ success: false, error: 'Unknown status' }); add('status', body.status); }
    if (body.sla_target !== undefined) add('sla_target', body.sla_target || null);
    if (body.cost_center !== undefined) add('cost_center', body.cost_center || null);
    if (sets.length === 0) return res.status(400).json({ success: false, error: 'Nothing to update' });
    sets.push('updated_at = NOW()');
    values.push(id, tenant_id);
    const result = await pool.query(
      `UPDATE cmdb_business_services SET ${sets.join(', ')} WHERE id = $${values.length - 1} AND tenant_id = $${values.length} RETURNING *`,
      values
    );
    if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Business service not found' });
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ success: false, error: 'A business service with this name already exists' });
    logger.error('Error updating business service:', error);
    res.status(500).json({ success: false, error: 'Failed to update business service' });
  }
});

app.delete('/api/cmdb/business-services/:id', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    await pool.query('DELETE FROM cmdb_service_assets WHERE business_service_id = $1 AND tenant_id = $2', [req.params.id, tenant_id]);
    const result = await pool.query('DELETE FROM cmdb_business_services WHERE id = $1 AND tenant_id = $2 RETURNING id', [req.params.id, tenant_id]);
    if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Business service not found' });
    res.json({ success: true, message: 'Business service deleted' });
  } catch (error) {
    logger.error('Error deleting business service:', error);
    res.status(500).json({ success: false, error: 'Failed to delete business service' });
  }
});

app.post('/api/cmdb/business-services/:id/assets', authenticateToken, async (req, res) => {
  try {
    const { tenant_id, user_id } = req.user;
    const { asset_id, role = 'component', dependency_level = 1 } = req.body || {};
    if (!asset_id) return res.status(400).json({ success: false, error: 'asset_id is required' });
    const level = Math.min(Math.max(parseInt(dependency_level, 10) || 1, 1), 5);
    const check = await pool.query(
      `SELECT (SELECT COUNT(*) FROM cmdb_business_services WHERE id = $1 AND tenant_id = $3) AS svc,
              (SELECT COUNT(*) FROM cmdb_assets WHERE id = $2 AND tenant_id = $3) AS ast`,
      [req.params.id, asset_id, tenant_id]
    );
    if (check.rows[0].svc === '0' || check.rows[0].ast === '0') return res.status(404).json({ success: false, error: 'Business service or asset not found' });
    const existing = await pool.query(
      'SELECT id FROM cmdb_service_assets WHERE business_service_id = $1 AND asset_id = $2 AND tenant_id = $3 LIMIT 1',
      [req.params.id, asset_id, tenant_id]
    );
    if (existing.rows.length > 0) return res.status(409).json({ success: false, error: 'This asset is already part of the service' });
    const result = await pool.query(
      `INSERT INTO cmdb_service_assets (tenant_id, business_service_id, asset_id, role, dependency_level, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [tenant_id, req.params.id, asset_id, String(role).slice(0, 100), level, user_id]
    );
    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (error) {
    logger.error('Error linking asset to business service:', error);
    res.status(500).json({ success: false, error: 'Failed to link the asset' });
  }
});

app.delete('/api/cmdb/business-services/:id/assets/:assetId', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const result = await pool.query(
      'DELETE FROM cmdb_service_assets WHERE business_service_id = $1 AND asset_id = $2 AND tenant_id = $3 RETURNING id',
      [req.params.id, req.params.assetId, tenant_id]
    );
    if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Link not found' });
    res.json({ success: true, message: 'Asset removed from the service' });
  } catch (error) {
    logger.error('Error unlinking asset from business service:', error);
    res.status(500).json({ success: false, error: 'Failed to remove the asset' });
  }
});

app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    service: 'cmdb-service',
    version: '2.1.0'
  });
});

// AUDIT LOGS API
// Get audit logs with filtering and pagination
app.get('/api/cmdb/audit-logs', authenticateToken, async (req, res) => {
  try {
    const { entity_type, entity_id, action, user_id, start_date, end_date, page = 1, limit = 50 } = req.query;
    const tenant_id = req.user.tenant_id; // Fixed: use tenant_id instead of tenantId
    
    let query = `
      SELECT 
        al.id,
        al.action,
        al.resource_type as entity_type,
        al.resource_id as entity_id,
        al.resource_id as entity_name,
        al.user_id,
        CASE 
          WHEN al.old_values IS NOT NULL AND al.new_values IS NOT NULL THEN
            (SELECT jsonb_object_agg(key, jsonb_build_object('old', old_val, 'new', new_val))
             FROM (
               SELECT key, 
                      COALESCE(al.old_values->key, 'null'::jsonb) as old_val,
                      COALESCE(al.new_values->key, 'null'::jsonb) as new_val
               FROM jsonb_object_keys(COALESCE(al.old_values, '{}'::jsonb) || COALESCE(al.new_values, '{}'::jsonb)) as key
             ) t)
          ELSE '{}'::jsonb
        END as changes,
        al.created_at as timestamp,
        al.ip_address,
        al.user_agent,
        u.name as user_name,
        u.email as user_email
      FROM audit_logs al
      LEFT JOIN users u ON al.user_id = u.id
      WHERE al.tenant_id = $1
    `;
    
    const params = [tenant_id];
    let paramCount = 1;
    
    if (entity_type) {
      query += ` AND al.resource_type = $${++paramCount}`;
      params.push(entity_type);
    }
    
    if (entity_id) {
      query += ` AND al.resource_id = $${++paramCount}`;
      params.push(entity_id);
    }
    
    if (action) {
      query += ` AND al.action = $${++paramCount}`;
      params.push(action);
    }
    
    if (user_id) {
      query += ` AND al.user_id = $${++paramCount}`;
      params.push(user_id);
    }
    
    if (start_date) {
      query += ` AND al.created_at >= $${++paramCount}`;
      params.push(start_date);
    }
    
    if (end_date) {
      query += ` AND al.created_at <= $${++paramCount}`;
      params.push(end_date);
    }
    
    query += ` ORDER BY al.created_at DESC`;
    
    // Add pagination
    const offset = (parseInt(page) - 1) * parseInt(limit);
    query += ` LIMIT $${++paramCount} OFFSET $${++paramCount}`;
    params.push(limit, offset);
    
    const result = await pool.query(query, params);
    
    // Get total count for pagination
    let countQuery = `
      SELECT COUNT(*) as total
      FROM audit_logs al
      WHERE al.tenant_id = $1
    `;
    const countParams = [tenant_id];
    let countParamCount = 1;
    
    if (entity_type) {
      countQuery += ` AND al.resource_type = $${++countParamCount}`;
      countParams.push(entity_type);
    }
    
    if (entity_id) {
      countQuery += ` AND al.resource_id = $${++countParamCount}`;
      countParams.push(entity_id);
    }
    
    if (action) {
      countQuery += ` AND al.action = $${++countParamCount}`;
      countParams.push(action);
    }
    
    if (user_id) {
      countQuery += ` AND al.user_id = $${++countParamCount}`;
      countParams.push(user_id);
    }
    
    if (start_date) {
      countQuery += ` AND al.created_at >= $${++countParamCount}`;
      countParams.push(start_date);
    }
    
    if (end_date) {
      countQuery += ` AND al.created_at <= $${++countParamCount}`;
      countParams.push(end_date);
    }
    
    const countResult = await pool.query(countQuery, countParams);
    const total = parseInt(countResult.rows[0].total);
    
    res.json({
      success: true,
      data: {
        audit_logs: result.rows,
        pagination: {
          total,
          page: parseInt(page),
          limit: parseInt(limit),
          pages: Math.ceil(total / parseInt(limit))
        }
      }
    });
    
  } catch (error) {
    logger.error('Error fetching audit logs:', error);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

// DISCOVERY JOBS API
// Get discovery jobs with pagination - NOW USING REAL DATABASE
app.get('/api/cmdb/discovery/jobs', authenticateToken, async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    const tenant_id = req.user.tenant_id;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    
    // Query real database for discovery jobs
    const result = await pool.query(`
      SELECT 
        j.id,
        j.provider_config_id as provider_id,
        p.name as provider_name,
        p.provider_type,
        j.status,
        j.started_at,
        j.completed_at,
        j.assets_discovered,
        j.assets_created,
        j.assets_updated,
        j.errors,
        j.progress,
        j.error_log
      FROM cloud_discovery_jobs j
      LEFT JOIN cloud_provider_configs p ON j.provider_config_id = p.id
      WHERE j.tenant_id = $1
      ORDER BY j.created_at DESC
      LIMIT $2 OFFSET $3
    `, [tenant_id, limit, offset]);
    
    // Get total count
    const countResult = await pool.query(`
      SELECT COUNT(*) as total FROM cloud_discovery_jobs WHERE tenant_id = $1
    `, [tenant_id]);
    
    const total = parseInt(countResult.rows[0].total);
    
    res.json({
      success: true,
      data: {
        jobs: result.rows,
        pagination: {
          total,
          page: parseInt(page),
          limit: parseInt(limit),
          pages: Math.ceil(total / parseInt(limit))
        }
      }
    });
    
  } catch (error) {
    logger.error('Error fetching discovery jobs:', error);
    res.status(500).json({ error: 'Failed to fetch discovery jobs' });
  }
});

// Aggregate discovery status for the tenant: {isRunning, lastRun, progress}
app.get('/api/cmdb/discovery/status', authenticateToken, async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;

    const running = await pool.query(`
      SELECT COUNT(*) AS running_jobs, COALESCE(MAX(progress), 0) AS progress
      FROM cloud_discovery_jobs
      WHERE tenant_id = $1 AND status = 'running'
    `, [tenant_id]);

    const last = await pool.query(`
      SELECT COALESCE(completed_at, started_at) AS last_run
      FROM cloud_discovery_jobs
      WHERE tenant_id = $1
      ORDER BY created_at DESC
      LIMIT 1
    `, [tenant_id]);

    const isRunning = parseInt(running.rows[0].running_jobs, 10) > 0;
    res.json({
      success: true,
      data: {
        isRunning,
        lastRun: last.rows[0]?.last_run || null,
        progress: isRunning ? parseInt(running.rows[0].progress, 10) : undefined
      }
    });
  } catch (error) {
    logger.error('Error fetching discovery status:', error);
    res.status(500).json({ error: 'Failed to fetch discovery status' });
  }
});

// Mark every running discovery job of the tenant as cancelled
app.post('/api/cmdb/discovery/stop', authenticateToken, async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    const result = await pool.query(`
      UPDATE cloud_discovery_jobs
      SET status = 'cancelled', completed_at = NOW()
      WHERE tenant_id = $1 AND status = 'running'
      RETURNING id
    `, [tenant_id]);

    res.json({
      success: true,
      message: `Cancelled ${result.rowCount} running discovery job(s)`,
      data: { cancelled: result.rowCount }
    });
  } catch (error) {
    logger.error('Error stopping discovery:', error);
    res.status(500).json({ error: 'Failed to stop discovery' });
  }
});

// Start discovery job for specific provider - NOW WITH REAL IMPLEMENTATION
app.post('/api/cmdb/discovery/start/:providerId', authenticateToken, async (req, res) => {
  try {
    const { providerId } = req.params;
    const tenant_id = req.user.tenant_id;
    
    // Verify provider exists and belongs to tenant
    const providerResult = await pool.query(`
      SELECT * FROM cloud_provider_configs 
      WHERE id = $1 AND tenant_id = $2
    `, [providerId, tenant_id]);
    
    if (providerResult.rows.length === 0) {
      return res.status(404).json({ error: 'Provider not found' });
    }
    
    const provider = providerResult.rows[0];
    
    if (!provider.configured) {
      return res.status(400).json({ 
        error: 'Provider is not configured. Please add valid credentials first.' 
      });
    }
    
    // Check for running jobs on this provider
    const runningJob = await pool.query(`
      SELECT id FROM cloud_discovery_jobs 
      WHERE provider_config_id = $1 AND status = 'running'
    `, [providerId]);
    
    if (runningJob.rows.length > 0) {
      return res.status(409).json({ 
        error: 'A discovery job is already running for this provider' 
      });
    }
    
    // Create new discovery job
    const jobResult = await pool.query(`
      INSERT INTO cloud_discovery_jobs 
        (tenant_id, provider_config_id, status, started_at, progress)
      VALUES ($1, $2, 'running', NOW(), 0)
      RETURNING *
    `, [tenant_id, providerId]);
    
    const job = jobResult.rows[0];
    
    // Start async discovery process
    startCloudDiscovery(job.id, provider, tenant_id).catch(err => {
      logger.error(`Discovery job ${job.id} failed:`, err);
    });
    
    logger.info(`Discovery job started: ${job.id} for provider ${provider.name}`);
    
    res.json({
      success: true,
      data: {
        job: {
          id: job.id,
          provider_id: providerId,
          provider_name: provider.name,
          status: 'running',
          started_at: job.started_at,
          message: 'Discovery job started successfully'
        }
      }
    });
    
  } catch (error) {
    logger.error('Error starting discovery job:', error);
    res.status(500).json({ error: 'Failed to start discovery job' });
  }
});

// Credentials are stored sealed (AES-256-GCM, bound to the tenant); legacy rows saved before that are plain JSON.
function packCredentials(credentials, tenantId) {
  return { sealed: seal(JSON.stringify(credentials || {}), `cloud-credentials:${tenantId}`) };
}

function unpackCredentials(stored, tenantId) {
  if (!stored) return {};
  if (typeof stored.sealed === 'string') {
    try {
      return JSON.parse(open(stored.sealed, `cloud-credentials:${tenantId}`));
    } catch (error) {
      logger.error('Could not decrypt stored cloud credentials:', error.message);
      return {};
    }
  }
  return stored;
}

// What the UI may show about stored credentials: identifiers, never secrets.
function summarizeCredentials(providerType, credentials) {
  const c = credentials || {};
  const tail = (value) => (value ? `…${String(value).slice(-4)}` : null);
  switch (providerType) {
    case 'aws': return { region: c.region || null, access_key_id: tail(c.access_key), secret_stored: !!c.secret_key };
    case 'azure': return { subscription_id: c.subscription_id || null, tenant_id: c.tenant_id || null, client_id: c.client_id || null, secret_stored: !!c.client_secret };
    case 'gcp': {
      let clientEmail = null;
      try {
        const raw = c.service_account_key || c.credentials_json;
        clientEmail = (typeof raw === 'string' ? JSON.parse(raw) : raw)?.client_email || null;
      } catch { /* not valid JSON: shown as stored only */ }
      return { project_id: c.project_id || null, client_email: clientEmail, secret_stored: !!(c.service_account_key || c.credentials_json) };
    }
    default: return {};
  }
}

// Keep the stored secret when the form leaves a secret field blank on edit.
function mergeCredentials(existing, incoming) {
  const merged = { ...(existing || {}) };
  for (const [key, value] of Object.entries(incoming || {})) {
    if (value !== undefined && value !== null && String(value).trim() !== '') merged[key] = typeof value === 'string' ? value.trim() : value;
  }
  return merged;
}

// Provider SDK errors carry trace ids and timestamps; keep the part an admin can act on.
function cleanCloudError(message) {
  const raw = String(message || 'Connection failed');
  const described = raw.match(/Description:\s*(.*?)(?:\s*Trace ID:|\s*Correlation ID:|$)/s);
  return (described ? described[1] : raw).replace(/\s*Trace ID:.*$/s, '').trim();
}

const withTimeout = (promise, ms, message) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms))
]);

// Verify credentials with one cheap, read-only call against the provider.
async function testCloudConnection(providerType, c) {
  switch (providerType) {
    case 'aws': {
      const region = c.region || 'us-east-1';
      const client = new EC2Client({ region, credentials: { accessKeyId: c.access_key, secretAccessKey: c.secret_key } });
      const out = await withTimeout(client.send(new DescribeRegionsCommand({ RegionNames: [region] })), 20000, 'AWS did not answer within 20 seconds');
      return { message: `Connected to AWS in ${out.Regions?.[0]?.RegionName || region}` };
    }
    case 'azure': {
      const credential = new ClientSecretCredential(c.tenant_id, c.client_id, c.client_secret);
      await withTimeout(credential.getToken('https://management.azure.com/.default'), 20000, 'Azure did not answer within 20 seconds');
      const client = new ResourceManagementClient(credential, c.subscription_id);
      await withTimeout(client.resourceGroups.list().next(), 20000, 'Azure did not answer within 20 seconds');
      return { message: `Connected to Azure subscription ${c.subscription_id}` };
    }
    case 'gcp': {
      const raw = c.service_account_key || c.credentials_json;
      const key = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const client = new InstancesClient({ projectId: c.project_id, credentials: key });
      await withTimeout(client.aggregatedListAsync({ project: c.project_id, maxResults: 1 })[Symbol.asyncIterator]().next(), 20000, 'Google Cloud did not answer within 20 seconds');
      return { message: `Connected to Google Cloud project ${c.project_id}` };
    }
    default:
      throw new Error('Unsupported provider type');
  }
}

const CI_TYPE_BY_RESOURCE = { 'ec2 instance': 'virtual_machine', 'azure vm': 'virtual_machine', 'gcp compute instance': 'virtual_machine', 'rds database': 'database', 's3 bucket': 'storage_account', 'azure resource group': 'resource_group' };
const INACTIVE_STATES = new Set(['stopped', 'stopping', 'terminated', 'shutting-down', 'deallocated', 'failed', 'suspended', 'canceled']);

function environmentFromTags(tags) {
  const raw = String((tags && (tags.Environment || tags.environment || tags.env || tags.Env)) || '').toLowerCase();
  if (/^prod/.test(raw)) return 'production';
  if (/^stag/.test(raw)) return 'staging';
  if (/^dev/.test(raw)) return 'development';
  if (/^(test|qa)/.test(raw)) return 'testing';
  return null;
}

// Insert or update one configuration item per discovered resource (keyed by provider + cloud resource id).
async function upsertDiscoveredConfigurationItem(asset, providerType, tenantId) {
  const properties = {
    ...(asset.attributes || {}),
    ...(asset.specs || {}),
    source: 'cloud-discovery',
    cloud_provider: providerType,
    cloud_resource_id: asset.resource_id,
    cloud_region: asset.region || null,
    resource_type: asset.type,
    last_discovered_at: new Date().toISOString()
  };
  const status = INACTIVE_STATES.has(String(asset.status || '').toLowerCase()) ? 'inactive' : 'active';
  const type = CI_TYPE_BY_RESOURCE[String(asset.type || '').toLowerCase()] || 'cloud_resource';
  const environment = environmentFromTags(asset.attributes?.tags);
  const existing = await pool.query(
    `SELECT id FROM configuration_items WHERE tenant_id = $1 AND properties->>'cloud_provider' = $2 AND properties->>'cloud_resource_id' = $3 LIMIT 1`,
    [tenantId, providerType, asset.resource_id]
  );
  if (existing.rows.length > 0) {
    await pool.query(
      `UPDATE configuration_items SET name = $1, type = $2, status = $3, properties = properties || $4::jsonb, discovered_at = NOW(), updated_at = NOW() WHERE id = $5`,
      [asset.name, type, status, JSON.stringify(properties), existing.rows[0].id]
    );
    return 'updated';
  }
  await pool.query(
    `INSERT INTO configuration_items (tenant_id, name, type, environment, status, properties, discovered_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())`,
    [tenantId, asset.name, type, environment, status, JSON.stringify(properties)]
  );
  return 'created';
}

// Import discovered resources into the CMDB; reports progress to the job when one is given and stops when it is cancelled.
async function importDiscoveredAssets(assets, providerType, tenantId, jobId = null) {
  let created = 0, updated = 0, errors = 0, cancelled = false;
  for (let i = 0; i < assets.length; i++) {
    if (jobId && i % 10 === 0) {
      const state = await pool.query('SELECT status FROM cloud_discovery_jobs WHERE id = $1', [jobId]);
      if (state.rows[0]?.status === 'cancelled') { cancelled = true; break; }
    }
    try {
      const outcome = await upsertDiscoveredConfigurationItem(assets[i], providerType, tenantId);
      if (outcome === 'created') created++; else updated++;
    } catch (assetError) {
      logger.error(`Error importing ${assets[i].resource_id}:`, assetError.message);
      errors++;
    }
    if (jobId && (i % 10 === 9 || i === assets.length - 1)) {
      await pool.query(
        `UPDATE cloud_discovery_jobs SET assets_discovered = $1, assets_created = $2, assets_updated = $3, errors = $4, progress = $5 WHERE id = $6 AND status = 'running'`,
        [assets.length, created, updated, errors, Math.floor(((i + 1) / assets.length) * 100), jobId]
      );
    }
  }
  return { created, updated, errors, cancelled };
}

// Async function to run cloud discovery
async function startCloudDiscovery(jobId, provider, tenantId) {
  try {
    const credentials = unpackCredentials(provider.credentials, tenantId);
    let assets = [];

    switch (provider.provider_type) {
      case 'aws':
        assets = await discoverAWSAssets(credentials, tenantId);
        break;
      case 'azure':
        assets = await discoverAzureAssets(credentials, tenantId);
        break;
      case 'gcp':
        assets = await discoverGCPAssets(credentials, tenantId);
        break;
    }

    const { created, updated, errors, cancelled } = await importDiscoveredAssets(assets, provider.provider_type, tenantId, jobId);
    if (cancelled) {
      logger.info(`Discovery job ${jobId} was cancelled`);
      return;
    }

    await pool.query(`
      UPDATE cloud_discovery_jobs
      SET status = 'completed', completed_at = NOW(),
          assets_discovered = $1, assets_created = $2, assets_updated = $3, errors = $4, progress = 100
      WHERE id = $5 AND status = 'running'
    `, [assets.length, created, updated, errors, jobId]);

    await pool.query(`
      UPDATE cloud_provider_configs
      SET last_sync = NOW(), assets_found = $1, discovery_count = discovery_count + 1, status = 'active', updated_at = NOW()
      WHERE id = $2
    `, [assets.length, provider.id]);

    logger.info(`Discovery job ${jobId} completed: ${created} created, ${updated} updated, ${errors} errors`);
  } catch (error) {
    logger.error(`Discovery job ${jobId} failed:`, error.message);
    await pool.query(`
      UPDATE cloud_discovery_jobs
      SET status = 'failed', completed_at = NOW(),
          error_log = COALESCE(error_log, '[]'::jsonb) || $1::jsonb
      WHERE id = $2 AND status = 'running'
    `, [JSON.stringify([{ error: cleanCloudError(error.message), timestamp: new Date().toISOString() }]), jobId]);
    await pool.query(`UPDATE cloud_provider_configs SET status = 'error', updated_at = NOW() WHERE id = $1`, [provider.id]);
  }
}

// Helper to get or create asset type
async function getOrCreateAssetType(typeName, tenantId) {
  const existing = await pool.query(`
    SELECT id FROM cmdb_asset_types WHERE name = $1 AND tenant_id = $2
  `, [typeName, tenantId]);
  
  if (existing.rows.length > 0) {
    return existing.rows[0].id;
  }
  
  const result = await pool.query(`
    INSERT INTO cmdb_asset_types (tenant_id, name, category, icon)
    VALUES ($1, $2, $3, $4)
    RETURNING id
  `, [tenantId, typeName, categorizeAssetType(typeName), 'server']);
  
  return result.rows[0].id;
}

function categorizeAssetType(typeName) {
  const lower = typeName.toLowerCase();
  if (lower.includes('vm') || lower.includes('instance') || lower.includes('compute')) return 'compute';
  if (lower.includes('db') || lower.includes('rds') || lower.includes('sql')) return 'database';
  if (lower.includes('storage') || lower.includes('s3') || lower.includes('blob')) return 'storage';
  if (lower.includes('network') || lower.includes('vpc') || lower.includes('vnet')) return 'network';
  if (lower.includes('function') || lower.includes('lambda')) return 'serverless';
  return 'other';
}

// CLOUD PROVIDERS API
// Get cloud providers - NOW USING REAL DATABASE
app.get('/api/cmdb/cloud-providers', authenticateToken, async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    
    // Query real database for cloud providers
    const result = await pool.query(`
      SELECT 
        id,
        name,
        provider_type,
        enabled,
        configured,
        status,
        credentials,
        settings,
        last_sync as last_discovery,
        assets_found,
        discovery_count,
        created_at,
        updated_at
      FROM cloud_provider_configs 
      WHERE tenant_id = $1 
      ORDER BY provider_type, name
    `, [tenant_id]);
    
    // Transform to match frontend expectations
    const providers = result.rows.map(row => ({
      id: row.id,
      name: row.name,
      provider_type: row.provider_type,
      enabled: row.enabled,
      configured: row.configured,
      status: row.status,
      last_discovery: row.last_discovery,
      assets_found: row.assets_found || 0,
      discovery_count: row.discovery_count || 0,
      credentials_summary: summarizeCredentials(row.provider_type, unpackCredentials(row.credentials, tenant_id)),
      credentials: (() => {
        const c = unpackCredentials(row.credentials, tenant_id);
        return { region: c.region || null, account_id: c.subscription_id || c.project_id || null };
      })()
    }));
    
    res.json({
      success: true,
      data: {
        providers: providers
      }
    });
    
  } catch (error) {
    logger.error('Error fetching cloud providers:', error);
    res.status(500).json({ error: 'Failed to fetch cloud providers' });
  }
});

// Create cloud provider - NOW USING REAL DATABASE
app.post('/api/cmdb/cloud-providers', authenticateToken, async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    const { name, type, enabled = true, credentials, settings = {} } = req.body;
    
    if (!name || !type) {
      return res.status(400).json({
        success: false,
        error: 'Name and type are required'
      });
    }
    
    if (!['aws', 'azure', 'gcp'].includes(type)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid provider type. Must be aws, azure, or gcp'
      });
    }
    
    // Check if provider with same name already exists
    const existingCheck = await pool.query(`
      SELECT id FROM cloud_provider_configs 
      WHERE tenant_id = $1 AND provider_type = $2 AND name = $3
    `, [tenant_id, type, name]);
    
    if (existingCheck.rows.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'A provider with this name and type already exists'
      });
    }
    
        if (!isSecretBoxConfigured()) {
      return res.status(503).json({
        success: false,
        error: 'Cloud credentials cannot be stored because no encryption key is configured (INTEGRATION_ENCRYPTION_KEY).'
      });
    }

    // Validate credentials based on provider type
    const configured = validateCloudCredentials(type, credentials);

    // Insert into database
    const result = await pool.query(`
      INSERT INTO cloud_provider_configs 
        (tenant_id, name, provider_type, enabled, configured, status, credentials, settings)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [
      tenant_id, 
      name, 
      type, 
      enabled, 
      configured,
      enabled && configured ? 'active' : 'inactive',
      JSON.stringify(configured ? packCredentials(credentials, tenant_id) : {}),
      JSON.stringify(settings)
    ]);
    
    const provider = result.rows[0];
    
    logger.info(`Cloud provider created: ${provider.id} (${type}) for tenant ${tenant_id}`);
    
    res.json({
      success: true,
      data: {
        provider: {
          id: provider.id,
          name: provider.name,
          provider_type: provider.provider_type,
          enabled: provider.enabled,
          configured: provider.configured,
          status: provider.status,
          created_at: provider.created_at
        }
      }
    });
    
  } catch (error) {
    logger.error('Error creating cloud provider:', error);
    res.status(500).json({ error: 'Failed to create cloud provider' });
  }
});

// Update cloud provider - NOW USING REAL DATABASE
app.put('/api/cmdb/cloud-providers/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenant_id = req.user.tenant_id;
    const { enabled, name, credentials, settings } = req.body;
    
    // Verify provider belongs to tenant
    const existingProvider = await pool.query(`
      SELECT * FROM cloud_provider_configs WHERE id = $1 AND tenant_id = $2
    `, [id, tenant_id]);
    
    if (existingProvider.rows.length === 0) {
      return res.status(404).json({ error: 'Provider not found' });
    }
    
    const current = existingProvider.rows[0];
    
    // Build update query dynamically
    const updates = [];
    const values = [];
    let paramCount = 0;
    
    if (enabled !== undefined) {
      updates.push(`enabled = $${++paramCount}`);
      values.push(enabled);
    }
    
    if (name !== undefined) {
      updates.push(`name = $${++paramCount}`);
      values.push(name);
    }
    
    let mergedCredentials = null;
    if (credentials !== undefined) {
      if (!isSecretBoxConfigured()) {
        return res.status(503).json({ error: 'Cloud credentials cannot be stored because no encryption key is configured (INTEGRATION_ENCRYPTION_KEY).' });
      }
      // Blank secret fields keep the stored value
      mergedCredentials = mergeCredentials(unpackCredentials(current.credentials, tenant_id), credentials);
      updates.push(`credentials = $${++paramCount}`);
      values.push(JSON.stringify(packCredentials(mergedCredentials, tenant_id)));

      // Re-validate configuration
      const configured = validateCloudCredentials(current.provider_type, mergedCredentials);
      updates.push(`configured = $${++paramCount}`);
      values.push(configured);
    }
    
    if (settings !== undefined) {
      updates.push(`settings = $${++paramCount}`);
      values.push(JSON.stringify(settings));
    }
    
    // Update status based on enabled and configured
    const newEnabled = enabled !== undefined ? enabled : current.enabled;
    const newConfigured = mergedCredentials !== null ?
      validateCloudCredentials(current.provider_type, mergedCredentials) : current.configured;
    
    updates.push(`status = $${++paramCount}`);
    values.push(newEnabled && newConfigured ? 'active' : 'inactive');
    
    updates.push(`updated_at = NOW()`);
    
    values.push(id, tenant_id);
    
    const result = await pool.query(`
      UPDATE cloud_provider_configs 
      SET ${updates.join(', ')}
      WHERE id = $${paramCount + 1} AND tenant_id = $${paramCount + 2}
      RETURNING *
    `, values);
    
    const provider = result.rows[0];
    
    logger.info(`Cloud provider updated: ${id}`);
    
    res.json({
      success: true,
      data: {
        provider: {
          id: provider.id,
          name: provider.name,
          provider_type: provider.provider_type,
          enabled: provider.enabled,
          configured: provider.configured,
          status: provider.status,
          updated_at: provider.updated_at
        }
      }
    });
    
  } catch (error) {
    logger.error('Error updating cloud provider:', error);
    res.status(500).json({ error: 'Failed to update cloud provider' });
  }
});

// Test a connection before (or after) saving it: body { type, credentials } and/or { provider_id }.
// With provider_id the stored credentials are used, and any field sent in `credentials` overrides them.
app.post('/api/cmdb/cloud-providers/test', authenticateToken, async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    const { provider_id, credentials } = req.body || {};
    let type = req.body?.type;
    let creds = credentials || {};

    if (provider_id) {
      const found = await pool.query('SELECT * FROM cloud_provider_configs WHERE id = $1 AND tenant_id = $2', [provider_id, tenant_id]);
      if (found.rows.length === 0) return res.status(404).json({ success: false, error: 'Provider not found' });
      type = found.rows[0].provider_type;
      creds = mergeCredentials(unpackCredentials(found.rows[0].credentials, tenant_id), credentials);
    }

    if (!['aws', 'azure', 'gcp'].includes(type)) {
      return res.status(400).json({ success: false, error: 'Invalid provider type. Must be aws, azure, or gcp' });
    }
    if (!validateCloudCredentials(type, creds)) {
      return res.status(400).json({ success: false, error: 'Some credential fields are missing' });
    }

    try {
      const result = await testCloudConnection(type, creds);
      res.json({ success: true, data: { ok: true, message: result.message } });
    } catch (connectionError) {
      // The provider's message never echoes the secret and is what the admin needs to fix the form
      logger.warn(`Cloud connection test failed (${type}): ${connectionError.message}`);
      const cleaned = cleanCloudError(connectionError.message);
      res.json({ success: true, data: { ok: false, message: cleaned.slice(0, 300) } });
    }
  } catch (error) {
    logger.error('Error testing cloud provider:', error.message);
    res.status(500).json({ success: false, error: 'Failed to test the connection' });
  }
});

// Delete cloud provider
app.delete('/api/cmdb/cloud-providers/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const tenant_id = req.user.tenant_id;
    
    const result = await pool.query(`
      DELETE FROM cloud_provider_configs 
      WHERE id = $1 AND tenant_id = $2
      RETURNING id, name
    `, [id, tenant_id]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Provider not found' });
    }
    
    logger.info(`Cloud provider deleted: ${id}`);
    
    res.json({
      success: true,
      message: `Provider ${result.rows[0].name} deleted successfully`
    });
    
  } catch (error) {
    logger.error('Error deleting cloud provider:', error);
    res.status(500).json({ error: 'Failed to delete cloud provider' });
  }
});

// Helper function to validate cloud credentials
function validateCloudCredentials(providerType, credentials) {
  if (!credentials) return false;
  
  switch (providerType) {
    case 'aws':
      return !!(credentials.access_key && credentials.secret_key && credentials.region);
    case 'azure':
      return !!(credentials.subscription_id && credentials.tenant_id && credentials.client_id && credentials.client_secret);
    case 'gcp':
      return !!(credentials.project_id && (credentials.service_account_key || credentials.credentials_json));
    default:
      return false;
  }
}

// RELATIONSHIPS API
// Get all relationships with optional filtering
app.get('/api/cmdb/relationships', authenticateToken, async (req, res) => {
  try {
    const { asset_id, relationship_type, source_type, target_type } = req.query;
    const tenant_id = req.user.tenant_id;
    
    let query = `
      SELECT 
        r.*,
        sa.name as source_name,
        sa.type as source_type,
        sa.environment as source_environment,
        ta.name as target_name,
        ta.type as target_type,
        ta.environment as target_environment
      FROM ci_relationships r
      JOIN configuration_items sa ON r.source_id = sa.id
      JOIN configuration_items ta ON r.target_id = ta.id
      WHERE (sa.tenant_id = $1 OR ta.tenant_id = $1)
    `;
    
    const params = [tenant_id];
    let paramCount = 1;
    
    if (asset_id) {
      query += ` AND (r.source_id = $${++paramCount} OR r.target_id = $${++paramCount})`;
      params.push(asset_id, asset_id);
      paramCount++;
    }
    
    if (relationship_type) {
      query += ` AND r.relationship_type = $${++paramCount}`;
      params.push(relationship_type);
    }
    
    if (source_type) {
      query += ` AND sa.type = $${++paramCount}`;
      params.push(source_type);
    }
    
    if (target_type) {
      query += ` AND ta.type = $${++paramCount}`;
      params.push(target_type);
    }
    
    query += ` ORDER BY r.created_at DESC`;
    
    const result = await pool.query(query, params);
    
    res.json({
      success: true,
      data: {
        relationships: result.rows
      }
    });
    
  } catch (error) {
    logger.error('Error fetching relationships:', error);
    res.status(500).json({ error: 'Failed to fetch relationships' });
  }
});

// Create CMDB relationship
app.post('/api/cmdb/relationships', authenticateToken, async (req, res) => {
  try {
    const { tenant_id } = req.user;
    const { source_id, target_id, relationship_type } = req.body;
    
    if (!source_id || !target_id || !relationship_type) {
      return res.status(400).json({ error: 'source_id, target_id, and relationship_type are required' });
    }

    // Verify both CIs exist and belong to the tenant
    const ciCheck = await pool.query(
      'SELECT id FROM configuration_items WHERE id IN ($1, $2) AND tenant_id = $3',
      [source_id, target_id, tenant_id]
    );

    if (ciCheck.rows.length !== 2) {
      return res.status(400).json({ error: 'Invalid configuration item IDs or items do not belong to your tenant' });
    }

    // Check if relationship already exists
    const existingRel = await pool.query(
      'SELECT id FROM ci_relationships WHERE source_id = $1 AND target_id = $2 AND relationship_type = $3',
      [source_id, target_id, relationship_type]
    );

    if (existingRel.rows.length > 0) {
      return res.status(409).json({ error: 'Relationship already exists' });
    }

    const query = `
      INSERT INTO ci_relationships (id, source_id, target_id, relationship_type, created_at, updated_at)
      VALUES (gen_random_uuid(), $1, $2, $3, NOW(), NOW())
      RETURNING *
    `;

    const result = await pool.query(query, [source_id, target_id, relationship_type]);

    logger.info(`CMDB Relationship created: ${result.rows[0].id}`);
    
    res.status(201).json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    logger.error('Error creating CMDB relationship:', error);
    res.status(500).json({ error: 'Failed to create relationship' });
  }
});

// Delete CMDB relationship
app.delete('/api/cmdb/relationships/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { tenant_id } = req.user;

    // Verify relationship exists and user has access (through configuration items)
    const checkQuery = `
      SELECT r.id 
      FROM ci_relationships r
      JOIN configuration_items sa ON r.source_id = sa.id
      JOIN configuration_items ta ON r.target_id = ta.id
      WHERE r.id = $1 AND (sa.tenant_id = $2 OR ta.tenant_id = $2)
    `;
    
    const checkResult = await pool.query(checkQuery, [id, tenant_id]);
    
    if (checkResult.rows.length === 0) {
      return res.status(404).json({ error: 'Relationship not found or access denied' });
    }

    const result = await pool.query('DELETE FROM ci_relationships WHERE id = $1 RETURNING *', [id]);

    logger.info(`CMDB Relationship deleted: ${id}`);
    
    res.json({
      success: true,
      message: 'Relationship deleted successfully'
    });

  } catch (error) {
    logger.error('Error deleting CMDB relationship:', error);
    res.status(500).json({ error: 'Failed to delete relationship' });
  }
});

// CMDB SETTINGS API
// Get CMDB settings
app.get('/api/cmdb/settings', authenticateToken, async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    
    // Default settings - return these if no custom settings exist
    let settings = {
      discovery_settings: {
        auto_discovery_enabled: true,
        discovery_interval_hours: 24,
        discovery_timeout_minutes: 30,
        max_concurrent_discoveries: 3
      },
      retention_settings: {
        asset_retention_days: 365,
        audit_log_retention_days: 90,
        auto_archive_enabled: true
      },
      notification_settings: {
        discovery_notifications: true,
        error_notifications: true,
        discovery_complete_email: true,
        asset_change_notifications: false
      },
      backup_settings: {
        auto_backup_enabled: true,
        backup_frequency_hours: 24,
        backup_retention_days: 30
      }
    };
    
    // Try to get custom settings from database if table exists
    try {
      const result = await pool.query(`
        SELECT * FROM cmdb_settings WHERE tenant_id = $1
      `, [tenant_id]);
      
      if (result.rows.length > 0) {
        const dbSettings = result.rows[0];
        settings = {
          ...settings,
          ...dbSettings.settings,
          updated_at: dbSettings.updated_at
        };
      }
    } catch (dbError) {
      // Table doesn't exist or other DB error - just use defaults
      console.log('Using default CMDB settings (no custom settings table)');
    }
    
    res.json({
      success: true,
      data: settings
    });
    
  } catch (error) {
    logger.error('Error fetching CMDB settings:', error);
    res.status(500).json({ error: 'Failed to fetch CMDB settings' });
  }
});

// Update CMDB settings
app.put('/api/cmdb/settings', authenticateToken, async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    const settings = req.body;

    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      return res.status(400).json({ error: 'Settings must be a JSON object' });
    }
    if (!['global_admin', 'tenant_admin'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Only administrators can change CMDB settings' });
    }

    // Persist (one row per tenant; table created by migration 014-api-contract-additions)
    const saved = await pool.query(`
      INSERT INTO cmdb_settings (tenant_id, settings, updated_by, updated_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (tenant_id)
      DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()
      RETURNING settings, updated_at
    `, [tenant_id, JSON.stringify(settings), req.user.user_id || null]);

    res.json({
      success: true,
      message: 'Settings updated successfully',
      data: { ...saved.rows[0].settings, updated_at: saved.rows[0].updated_at }
    });
    
  } catch (error) {
    logger.error('Error updating CMDB settings:', error);
    res.status(500).json({ error: 'Failed to update CMDB settings' });
  }
});

// P2 FIX: Shared handler for CMDB configuration items
const handleGetConfigurationItems = async (req, res) => {
  try {
    // P1 FIX: Add RBAC - only global_admin, tenant_admin, and agent can access CMDB
    const userRole = req.user?.role;
    if (!['global_admin', 'tenant_admin', 'agent'].includes(userRole)) {
      console.log(`🚫 CMDB access denied for role: ${userRole}`);
      return res.status(403).json({
        success: false,
        error: 'Access denied. CMDB requires admin or agent privileges.',
        requiredRoles: ['global_admin', 'tenant_admin', 'agent'],
        userRole: userRole
      });
    }

    const { tenant_id } = req.user;
    const { 
      type, 
      environment, 
      status, 
      search, 
      page = 1, 
      limit = 50,
      sort_by = 'name',
      sort_order = 'ASC'
    } = req.query;

    let query = `
      SELECT ci.*, 
             COUNT(DISTINCT r1.target_id) as outgoing_relationships,
             COUNT(DISTINCT r2.source_id) as incoming_relationships
      FROM configuration_items ci
      LEFT JOIN ci_relationships r1 ON ci.id = r1.source_id
      LEFT JOIN ci_relationships r2 ON ci.id = r2.target_id
      WHERE ci.tenant_id = $1
    `;
    
    const queryParams = [tenant_id];
    let paramCount = 1;

    // Add filters
    if (type) {
      paramCount++;
      query += ` AND ci.type = $${paramCount}`;
      queryParams.push(type);
    }

    if (environment) {
      paramCount++;
      query += ` AND ci.environment = $${paramCount}`;
      queryParams.push(environment);
    }

    if (status) {
      paramCount++;
      query += ` AND ci.status = $${paramCount}`;
      queryParams.push(status);
    }

    if (search) {
      paramCount++;
      query += ` AND (ci.name ILIKE $${paramCount} OR ci.type ILIKE $${paramCount})`;
      queryParams.push(`%${search}%`);
    }

    // Add grouping and ordering
    query += ` GROUP BY ci.id, ci.name, ci.type, ci.environment, ci.status, ci.properties, ci.created_at, ci.updated_at, ci.tenant_id`;
    // Sort column / direction come from the query string: whitelist them (they cannot be bound as parameters)
    const validSortFields = ['name', 'type', 'environment', 'status', 'created_at'];
    const sortField = validSortFields.includes(sort_by) ? sort_by : 'name';
    const sortDirection = String(sort_order).toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
    query += ` ORDER BY ci.${sortField} ${sortDirection}`;

    // Add pagination
    const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
    const offset = (pageNumber - 1) * pageSize;
    query += ` LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}`;
    queryParams.push(pageSize, offset);

    const result = await pool.query(query, queryParams);

    // Count query: same filters, always parameterised (the values used to be interpolated => SQL injection)
    const countConditions = ['ci.tenant_id = $1'];
    const countParams = [tenant_id];
    if (type) { countParams.push(type); countConditions.push(`ci.type = $${countParams.length}`); }
    if (environment) { countParams.push(environment); countConditions.push(`ci.environment = $${countParams.length}`); }
    if (status) { countParams.push(status); countConditions.push(`ci.status = $${countParams.length}`); }
    if (search) {
      countParams.push(`%${search}%`);
      countConditions.push(`(ci.name ILIKE $${countParams.length} OR ci.type ILIKE $${countParams.length})`);
    }
    const countResult = await pool.query(
      `SELECT COUNT(*) as total FROM configuration_items ci WHERE ${countConditions.join(' AND ')}`,
      countParams
    );
    const total = parseInt(countResult.rows[0].total);

    res.json({
      success: true,
      data: result.rows,
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / limit)
      }
    });

  } catch (error) {
    console.error('Error fetching CMDB configuration items:', error);
    res.status(500).json({ error: 'Failed to fetch configuration items' });
  }
};

// P2 FIX: Add /api/cmdb/items endpoint as alias
app.get('/api/cmdb/items', authenticateToken, handleGetConfigurationItems);

// CMDB Configuration Items endpoint (matches the existing /api/configuration-items)
app.get('/api/cmdb/configuration-items', authenticateToken, handleGetConfigurationItems);

// CLOUD PROVIDER MANAGEMENT
// Get cloud provider configurations
app.get('/api/cmdb/cloud-providers', authenticateToken, async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    
    const result = await pool.query(`
      SELECT * FROM cloud_provider_configs WHERE tenant_id = $1 ORDER BY provider_type
    `, [tenant_id]);
    
    const providers = {
      azure: { enabled: false, configured: false, last_sync: null, status: 'inactive' },
      aws: { enabled: false, configured: false, last_sync: null, status: 'inactive' },
      gcp: { enabled: false, configured: false, last_sync: null, status: 'inactive' }
    };
    
    result.rows.forEach(row => {
      providers[row.provider_type] = {
        enabled: row.enabled,
        configured: row.configured,
        last_sync: row.last_sync,
        status: row.status,
        credentials_updated: row.updated_at,
        discovery_count: row.discovery_count || 0
      };
    });
    
    res.json({
      success: true,
      data: providers
    });
    
  } catch (error) {
    logger.error('Error fetching cloud providers:', error);
    res.status(500).json({ error: 'Failed to fetch cloud provider configurations' });
  }
});

// Error handling middleware
// Service-to-service routes for the workflow action cmdb_update (X-Service-Key; not reachable through the gateway)
app.use(createInternalCmdbRoutes({ pool, logger }));

// Global error handler
uuidParams(app, 'id', 'providerId', 'asset_id', 'assetId'); // a malformed id is a 404, not a database error
watchPool(pool);
app.use(createErrorHandler({ service: 'cmdb' }));

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Start server
app.listen(PORT, () => {
  logger.info(`🏗️  CMDB Service running on port ${PORT}`);
  logger.info(`📊 Environment: ${process.env.NODE_ENV || 'development'}`);
  
  // Test database connection
  pool.query('SELECT NOW()', (err, result) => {
    if (err) {
      logger.error('❌ Database connection failed:', err);
    } else {
      logger.info('✅ Database connection successful');
    }
  });
});

// Graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down gracefully');
  pool.end(() => {
    process.exit(0);
  });
});

export default app;
