const express = require('express');
const { dbInputErrorsMiddleware, watchPool } = require('../../shared/db-input-errors.js');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createServiceLimiter, rateLimitUserKey } = require('../../shared/service-rate-limit.cjs');
const { Pool } = require('pg');
const { createClient } = require('redis');
const { MeiliSearch } = require('meilisearch');
const winston = require('winston');
const Joi = require('joi');
const jwt = require('jsonwebtoken');
const cron = require('node-cron');

// Import metrics
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const { createOptionalRedis } = require('../../shared/optional-redis.cjs');
// Tickets, their comments and knowledge-base articles are searched with PostgreSQL full-text search (./fts.js)
const fts = require('./fts.js');
const { isTenantAdmin } = require('../../shared/roles.cjs');

// Initialize Express app
const app = express();
// The gateway is the only expected peer: trust its X-Forwarded-For so per-IP throttling sees the real client
// (otherwise every user shares the gateway's address and express-rate-limit logs a ValidationError).
const trustProxy = process.env.SEARCH_TRUST_PROXY ?? 'loopback';
app.set('trust proxy', /^\d+$/.test(trustProxy) ? parseInt(trustProxy, 10) : trustProxy);

const PORT = process.env.PORT || 3019;

// Setup metrics
const metricsMiddleware = setupMetrics(app, 'search-service');
app.use(metricsMiddleware);

// Configure logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: 'logs/search-service-error.log', level: 'error' }),
    new winston.transports.File({ filename: 'logs/search-service-combined.log' }),
    new winston.transports.Console({
      format: winston.format.simple()
    })
  ]
});

// Database connection
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5434,
  database: process.env.DB_NAME || 'flowticket',
  user: process.env.DB_USER || 'flowticket',
  password: process.env.DB_PASSWORD || 'flowticket123',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});
require('../../shared/business-metrics.cjs').instrumentPool(pool); // pool size and query timing for Prometheus

// Redis connection (optional: used for result caching only)
const redisClient = createOptionalRedis(createClient, { name: 'search-service' });

// MeiliSearch connection
const meiliClient = new MeiliSearch({
  host: process.env.MEILI_HOST || 'http://localhost:7700',
  apiKey: process.env.MEILI_MASTER_KEY || 'flowticket_meili_master_key_2024'
});

// Middleware
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500
app.use(express.urlencoded({ extended: true }));

// Rate limiting
// Per signed-in user, not per IP: behind the gateway every user shares one address
const limiter = createServiceLimiter({ max: 3000 });
app.use(limiter);

// Search-specific rate limiting
const searchLimiter = rateLimit({
  // Per signed-in user, not per IP: behind the gateway every user shares one address
  keyGenerator: rateLimitUserKey,
  validate: false,
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 60, // limit each IP to 60 search requests per minute
  message: 'Too many search requests, please slow down.',
});

// Authentication middleware.
// Every environment requires a valid signed token (there used to be an unauthenticated
// "development mode" that made anybody an admin of whatever tenant x-tenant-id named, and a
// failed verification still fell through to next()).
const jwtConfig = require('../../shared/jwt-config.cjs');
const { createErrorHandler, uuidParams, parseBody, text, oneOf, bool, list, ValidationError } = require('../../shared/validate.js');
const JWT_SECRET = jwtConfig.getJwtSecret(); // throws in production without a strong secret
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = typeof authHeader === 'string' ? authHeader.split(' ')[1] : null;

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  try {
    const decoded = jwtConfig.verifyJwt(jwt, token, JWT_SECRET);
    req.user = { ...decoded, id: decoded.userId || decoded.id };
  } catch (err) {
    return res.status(401).json({ error: 'Invalid token' });
  }

  next();
};

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): every route authenticates and is
// role-checked here; a route without an entry falls back to the strict default level.
app.use(require('../../shared/service-permissions.cjs').guardFor('search-service', { authenticate: authenticateToken }));

// Validation schemas
const searchSchema = Joi.object({
  q: Joi.string().min(1).max(500),
  entityType: Joi.string().valid('tickets', 'users', 'assets', 'knowledge_base', 'workflows', 'all').required(),
  filters: Joi.string(),
  facets: Joi.string(),
  sort: Joi.string(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
  includeArchived: Joi.boolean().default(false),
  includeFacets: Joi.boolean().default(true)
});

// Initialize MeiliSearch indices
async function initializeIndices() {
  try {
    logger.info('Initializing MeiliSearch indices...');

    // Create indices for different entity types
    const indices = [
      {
        name: 'tickets',
        primaryKey: 'id',
        searchableAttributes: ['title', 'description', 'tags', 'assignee_name', 'creator_name'],
        filterableAttributes: ['status', 'priority', 'category', 'assignee_id', 'creator_id', 'tenant_id', 'created_at', 'updated_at'],
        sortableAttributes: ['created_at', 'updated_at', 'priority', 'status']
      },
      {
        name: 'users',
        primaryKey: 'id',
        searchableAttributes: ['name', 'email', 'role', 'department'],
        filterableAttributes: ['role', 'department', 'status', 'tenant_id', 'created_at'],
        sortableAttributes: ['name', 'created_at', 'last_login']
      },
      {
        name: 'assets',
        primaryKey: 'id',
        searchableAttributes: ['name', 'description', 'type', 'location', 'owner_name'],
        filterableAttributes: ['type', 'status', 'location', 'owner_id', 'tenant_id', 'created_at'],
        sortableAttributes: ['name', 'created_at', 'last_updated']
      },
      {
        name: 'knowledge_base',
        primaryKey: 'id',
        searchableAttributes: ['title', 'content', 'summary', 'tags', 'author_name'],
        filterableAttributes: ['category_id', 'status', 'author_id', 'tenant_id', 'created_at', 'updated_at'],
        sortableAttributes: ['title', 'created_at', 'updated_at', 'views']
      },
      {
        name: 'workflows',
        primaryKey: 'id',
        searchableAttributes: ['name', 'description', 'trigger_type'],
        filterableAttributes: ['status', 'trigger_type', 'tenant_id', 'created_at'],
        sortableAttributes: ['name', 'created_at', 'last_executed']
      }
    ];

    for (const indexConfig of indices) {
      try {
        // Create or get index - using proper MeiliSearch method
        let index;
        try {
          index = await meiliClient.getIndex(indexConfig.name);
        } catch (error) {
          // Index doesn't exist, create it
          const task = await meiliClient.createIndex(indexConfig.name, { primaryKey: indexConfig.primaryKey });
          await meiliClient.waitForTask(task.taskUid);
          index = await meiliClient.getIndex(indexConfig.name);
        }
        
        // Update settings
        await index.updateSettings({
          searchableAttributes: indexConfig.searchableAttributes,
          filterableAttributes: indexConfig.filterableAttributes,
          sortableAttributes: indexConfig.sortableAttributes,
          rankingRules: [
            'words',
            'typo',
            'proximity',
            'attribute',
            'sort',
            'exactness'
          ],
          synonyms: {},
          stopWords: [],
          distinctAttribute: null
        });

        logger.info(`Index '${indexConfig.name}' initialized successfully`);
      } catch (error) {
        logger.error(`Failed to initialize index '${indexConfig.name}':`, error);
      }
    }

    logger.info('All MeiliSearch indices initialized');
  } catch (error) {
    logger.error('Failed to initialize MeiliSearch indices:', error);
    throw error;
  }
}

// Index synchronization functions
async function syncTicketsToSearch() {
  try {
    logger.info('Syncing tickets to search index...');
    
    const result = await pool.query(`
      SELECT 
        t.id,
        t.title,
        t.description,
        t.status::text,
        t.priority::text,
        t.category,
        t.assigned_to as assignee_id,
        t.created_by as creator_id,
        t.tenant_id,
        t.created_at,
        t.updated_at,
        t.tags,
        u1.name as assignee_name,
        u2.name as creator_name
      FROM tickets t
      LEFT JOIN users u1 ON t.assigned_to = u1.id
      LEFT JOIN users u2 ON t.created_by = u2.id
      WHERE t.title IS NOT NULL
    `);

    const index = meiliClient.index('tickets');
    await index.addDocuments(result.rows);
    
    logger.info(`Synced ${result.rows.length} tickets to search index`);
  } catch (error) {
    logger.error('Failed to sync tickets to search index:', error);
  }
}

async function syncUsersToSearch() {
  try {
    logger.info('Syncing users to search index...');
    
    const result = await pool.query(`
      SELECT 
        id,
        name,
        email,
        'user' as role,
        'General' as department,
        CASE WHEN is_active THEN 'active' ELSE 'inactive' END as status,
        'tenant_1' as tenant_id,
        created_at,
        last_login
      FROM users
      WHERE name IS NOT NULL
    `);

    const index = meiliClient.index('users');
    await index.addDocuments(result.rows);
    
    logger.info(`Synced ${result.rows.length} users to search index`);
  } catch (error) {
    logger.error('Failed to sync users to search index:', error);
  }
}

async function syncAssetsToSearch() {
  try {
    logger.info('Syncing assets to search index...');
    
    const result = await pool.query(`
      SELECT 
        ci.id,
        ci.name,
        'Configuration Item' as description,
        ci.type,
        'Unknown' as location,
        ci.status::text,
        NULL as owner_id,
        ci.tenant_id,
        ci.created_at,
        ci.updated_at as last_updated,
        'System' as owner_name
      FROM configuration_items ci
      WHERE ci.name IS NOT NULL
    `);

    const index = meiliClient.index('assets');
    await index.addDocuments(result.rows);
    
    logger.info(`Synced ${result.rows.length} assets to search index`);
  } catch (error) {
    logger.error('Failed to sync assets to search index:', error);
  }
}

async function syncKnowledgeBaseToSearch() {
  try {
    logger.info('Syncing knowledge base to search index...');
    
    const result = await pool.query(`
      SELECT 
        a.id,
        a.title,
        a.content,
        SUBSTRING(a.content, 1, 200) as summary,
        a.category_id,
        a.status,
        a.author_id,
        a.tenant_id,
        a.created_at,
        a.updated_at,
        0 as views,
        ARRAY[]::text[] as tags,
        u.name as author_name
      FROM kb_articles a
      LEFT JOIN users u ON a.author_id = u.id
      WHERE a.title IS NOT NULL
    `);

    const index = meiliClient.index('knowledge_base');
    await index.addDocuments(result.rows);
    
    logger.info(`Synced ${result.rows.length} knowledge base articles to search index`);
  } catch (error) {
    logger.error('Failed to sync knowledge base to search index:', error);
  }
}

async function syncWorkflowsToSearch() {
  try {
    logger.info('Syncing workflows to search index...');
    
    const result = await pool.query(`
      SELECT 
        id,
        name,
        description,
        'manual' as trigger_type,
        status,
        tenant_id,
        created_at,
        NULL as last_executed
      FROM workflows
      WHERE name IS NOT NULL
    `);

    const index = meiliClient.index('workflows');
    await index.addDocuments(result.rows);
    
    logger.info(`Synced ${result.rows.length} workflows to search index`);
  } catch (error) {
    logger.error('Failed to sync workflows to search index:', error);
  }
}

// API Routes

// Health check
app.get('/health', async (req, res) => {
  const meili = await isMeiliUp();
  res.json({
    status: 'healthy',
    service: 'search-service',
    timestamp: new Date().toISOString(),
    meilisearch: meili ? 'connected' : 'unavailable',
    searchBackend: meili ? 'meilisearch' : 'postgres-fallback'
  });
});

// Main search endpoint

// ---------------------------------------------------------------------------------------------------------
// PostgreSQL fallback: MeiliSearch is optional. When it is not reachable, /api/search answers from the database
// (case-insensitive substring match, tenant-scoped) so search works out of the box on a fresh install.
// ---------------------------------------------------------------------------------------------------------
let meiliState = { up: false, checkedAt: 0 };
async function isMeiliUp() {
  if (Date.now() - meiliState.checkedAt < 5000) return meiliState.up;
  let up = false;
  try {
    await Promise.race([
      meiliClient.health(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1000))
    ]);
    up = true;
  } catch {
    up = false;
  }
  meiliState = { up, checkedAt: Date.now() };
  return up;
}

const likePattern = (q) => `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const DB_SEARCH = {
  tickets: {
    sql: (hasQ) => `SELECT t.id::text AS id, t.title AS title, t.description AS description, t.created_at, t.updated_at,
                           jsonb_build_object('status', t.status, 'priority', t.priority, 'category', t.category) AS metadata
                      FROM tickets t
                     WHERE t.tenant_id = $1 ${hasQ ? 'AND (t.title ILIKE $2 OR t.description ILIKE $2 OR t.id ILIKE $2)' : ''}
                     ORDER BY t.created_at DESC LIMIT $LIMIT OFFSET $OFFSET`,
    count: (hasQ) => `SELECT COUNT(*)::int AS n FROM tickets t WHERE t.tenant_id = $1 ${hasQ ? 'AND (t.title ILIKE $2 OR t.description ILIKE $2 OR t.id ILIKE $2)' : ''}`
  },
  users: {
    sql: (hasQ) => `SELECT u.id::text AS id, u.name AS title, u.email AS description, u.created_at, u.updated_at,
                           jsonb_build_object('email', u.email, 'role', m.role) AS metadata
                      FROM users u JOIN tenant_memberships m ON m.user_id = u.id
                     WHERE m.tenant_id = $1 ${hasQ ? 'AND (u.name ILIKE $2 OR u.email ILIKE $2)' : ''}
                     ORDER BY u.name LIMIT $LIMIT OFFSET $OFFSET`,
    count: (hasQ) => `SELECT COUNT(*)::int AS n FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = $1 ${hasQ ? 'AND (u.name ILIKE $2 OR u.email ILIKE $2)' : ''}`
  },
  assets: {
    sql: (hasQ) => `SELECT a.id::text AS id, a.name AS title, a.description AS description, a.created_at, a.updated_at,
                           jsonb_build_object('category', a.category, 'status', a.status) AS metadata
                      FROM cmdb_assets a
                     WHERE a.tenant_id = $1 ${hasQ ? 'AND (a.name ILIKE $2 OR a.description ILIKE $2)' : ''}
                     ORDER BY a.created_at DESC LIMIT $LIMIT OFFSET $OFFSET`,
    count: (hasQ) => `SELECT COUNT(*)::int AS n FROM cmdb_assets a WHERE a.tenant_id = $1 ${hasQ ? 'AND (a.name ILIKE $2 OR a.description ILIKE $2)' : ''}`
  },
  knowledge_base: {
    sql: (hasQ) => `SELECT k.id::text AS id, k.title AS title, COALESCE(k.summary, left(k.content, 200)) AS description, k.created_at, k.updated_at,
                           jsonb_build_object('status', k.status, 'tags', COALESCE(to_jsonb(k.tags), '[]'::jsonb)) AS metadata
                      FROM kb_articles k
                     WHERE k.tenant_id = $1 AND k.status = 'published' ${hasQ ? 'AND (k.title ILIKE $2 OR k.content ILIKE $2)' : ''}
                     ORDER BY k.updated_at DESC LIMIT $LIMIT OFFSET $OFFSET`,
    count: (hasQ) => `SELECT COUNT(*)::int AS n FROM kb_articles k WHERE k.tenant_id = $1 AND k.status = 'published' ${hasQ ? 'AND (k.title ILIKE $2 OR k.content ILIKE $2)' : ''}`
  },
  workflows: {
    sql: (hasQ) => `SELECT w.id::text AS id, w.name AS title, w.description AS description, w.created_at, w.updated_at,
                           jsonb_build_object('status', w.status) AS metadata
                      FROM workflows w
                     WHERE w.tenant_id = $1 ${hasQ ? 'AND (w.name ILIKE $2 OR w.description ILIKE $2)' : ''}
                     ORDER BY w.updated_at DESC LIMIT $LIMIT OFFSET $OFFSET`,
    count: (hasQ) => `SELECT COUNT(*)::int AS n FROM workflows w WHERE w.tenant_id = $1 ${hasQ ? 'AND (w.name ILIKE $2 OR w.description ILIKE $2)' : ''}`
  }
};

async function searchInDatabase({ entityType, query, tenantId, page, limit, types: onlyTypes }) {
  const types = onlyTypes || (entityType === 'all' ? Object.keys(DB_SEARCH) : [entityType]);
  const perType = entityType === 'all' ? Math.max(1, Math.ceil(limit / types.length)) : limit;
  const offset = (page - 1) * perType;
  const hasQ = Boolean(query && query.trim());
  const results = [];
  let total = 0;
  for (const type of types) {
    const def = DB_SEARCH[type];
    const params = hasQ ? [tenantId, likePattern(query.trim())] : [tenantId];
    const limitIdx = params.length + 1;
    const rows = await pool.query(
      def.sql(hasQ).replace('$LIMIT', `$${limitIdx}`).replace('$OFFSET', `$${limitIdx + 1}`),
      [...params, perType, offset]
    );
    const count = await pool.query(def.count(hasQ), params);
    total += count.rows[0].n;
    for (const row of rows.rows) {
      results.push({
        id: row.id,
        entityType: type,
        title: row.title,
        description: row.description || '',
        url: `/${type}/${row.id}`,
        score: 0,
        highlights: {},
        metadata: row.metadata || {},
        createdAt: row.created_at,
        updatedAt: row.updated_at
      });
    }
  }
  return { results, total };
}

app.get('/api/search', authenticateToken, searchLimiter, async (req, res) => {
  try {
    const { error, value } = searchSchema.validate(req.query);
    if (error) {
      return res.status(400).json({ error: error.details[0].message });
    }

    const {
      q: query,
      entityType,
      filters: filtersStr,
      facets: facetsStr,
      sort: sortStr,
      page,
      limit,
      includeArchived,
      includeFacets
    } = value;

    const startTime = Date.now();
    let results = [];
    let total = 0;
    let facets = [];

    // Parse filters
    let filters = [];
    if (filtersStr) {
      try {
        const parsedFilters = JSON.parse(filtersStr);
        filters = parsedFilters.map(filter => {
          let filterStr = `${filter.field} ${getFilterOperator(filter.operator)} `;
          if (Array.isArray(filter.value)) {
            filterStr += `[${filter.value.map(v => `"${v}"`).join(', ')}]`;
          } else {
            filterStr += `"${filter.value}"`;
          }
          return filterStr;
        });
      } catch (e) {
        logger.error('Invalid filters format:', e);
      }
    }

    // Add tenant isolation
    filters.push(`tenant_id = "${req.user.tenantId}"`);

    // Parse sort
    let sort = [];
    if (sortStr) {
      try {
        const parsedSort = JSON.parse(sortStr);
        sort = parsedSort.map(s => `${s.field}:${s.direction}`);
      } catch (e) {
        logger.error('Invalid sort format:', e);
      }
    }

    // Tickets (title, description, comments) and knowledge-base articles always come from PostgreSQL full-text
    // search: it enforces the role rules (customers: own tickets, public comments, published articles) and
    // ranks and highlights results. Users, assets and workflows keep using MeiliSearch / the SQL fallback and are
    // staff-only.
    const ftsTypes = entityType === 'all' ? ['tickets', 'knowledge_base'] : ['tickets', 'knowledge_base'].includes(entityType) ? [entityType] : [];
    const otherTypes = (entityType === 'all' ? ['users', 'assets', 'workflows'] : ftsTypes.length ? [] : [entityType])
      .filter(() => fts.isStaff(req.user));
    const ftsLimit = otherTypes.length && ftsTypes.length ? Math.ceil(limit * 0.6) : limit;
    const otherLimit = ftsTypes.length ? Math.max(1, limit - ftsLimit) : limit;
    if (ftsTypes.length && query && query.trim()) {
      const found = await fts.searchFullText({ pool, user: req.user, tenantId: effectiveTenantId(req), query, types: ftsTypes, limit: ftsLimit, page });
      results = found.results;
      total = found.total;
    }

    if (otherTypes.length === 0) {
      // nothing else to search (or the caller may not search it)
    } else if (!(await isMeiliUp())) {
      const other = await searchInDatabase({ entityType, query, tenantId: effectiveTenantId(req), page, limit: otherLimit, types: otherTypes });
      results = results.concat(other.results);
      total += other.total;
    } else if (entityType === 'all') {
      // Search across the remaining indices
      const searchPromises = otherTypes.map(async (indexName) => {
        try {
          const index = meiliClient.index(indexName);
          const searchResult = await index.search(query || '', {
            filter: filters,
            sort,
            limit: Math.ceil(otherLimit / otherTypes.length), // Distribute limit across indices
            offset: (page - 1) * Math.ceil(otherLimit / otherTypes.length),
            attributesToHighlight: ['*'],
            attributesToCrop: ['description', 'content'],
            cropLength: 100
          });

          return {
            indexName,
            ...searchResult
          };
        } catch (error) {
          logger.error(`Search failed for index ${indexName}:`, error);
          return { indexName, hits: [], estimatedTotalHits: 0 };
        }
      });

      const searchResults = await Promise.all(searchPromises);
      
      // Combine results
      results = results.concat(searchResults.flatMap(result => 
        result.hits.map(hit => ({
          id: hit.id,
          entityType: result.indexName,
          title: hit.title || hit.name,
          description: hit.description || hit.content || '',
          url: `/${result.indexName}/${hit.id}`,
          score: hit._rankingScore || 0,
          highlights: hit._formatted || {},
          metadata: hit,
          createdAt: hit.created_at,
          updatedAt: hit.updated_at
        }))
      ));

      total += searchResults.reduce((sum, result) => sum + (result.estimatedTotalHits || 0), 0);
    } else {
      // Search single entity type
      try {
        const index = meiliClient.index(entityType);
        const searchResult = await index.search(query || '', {
          filter: filters,
          sort,
          limit,
          offset: (page - 1) * limit,
          attributesToHighlight: ['*'],
          attributesToCrop: ['description', 'content'],
          cropLength: 100,
          facets: includeFacets ? (facetsStr ? facetsStr.split(',') : ['*']) : []
        });

        results = searchResult.hits.map(hit => ({
          id: hit.id,
          entityType,
          title: hit.title || hit.name,
          description: hit.description || hit.content || '',
          url: `/${entityType}/${hit.id}`,
          score: hit._rankingScore || 0,
          highlights: hit._formatted || {},
          metadata: hit,
          createdAt: hit.created_at,
          updatedAt: hit.updated_at
        }));

        total = searchResult.estimatedTotalHits;
        facets = searchResult.facetDistribution ? Object.entries(searchResult.facetDistribution).map(([field, values]) => ({
          field,
          name: field.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
          type: 'terms',
          values: Object.entries(values).map(([value, count]) => ({ value, count, label: value }))
        })) : [];
      } catch (error) {
        logger.error(`Search failed for entity type ${entityType}:`, error);
        return res.status(500).json({ error: 'Search failed' });
      }
    }

    const executionTimeMs = Date.now() - startTime;

    // Results are intentionally not cached: they depend on the caller's role (customers see a subset).

    // Remember the search for the user's history (best effort, never fails the search)
    if (query) {
      ensureSearchTables()
        .then(() => pool.query(
          'INSERT INTO search_history (tenant_id, user_id, query, entity_type, result_count) VALUES ($1, $2, $3, $4, $5)',
          [effectiveTenantId(req), req.user.id, query, entityType, total]
        ))
        .catch(err => logger.warn('Could not record search history:', err.message));
    }

    res.json({
      results,
      total,
      page,
      limit,
      facets,
      suggestions: [], // TODO: Implement suggestions
      executionTimeMs,
      query: query || ''
    });

  } catch (error) {
    logger.error('Search error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Search suggestions endpoint
app.get('/api/search/suggestions', authenticateToken, async (req, res) => {
  try {
    const { q: query, entityType = 'all' } = req.query;
    
    if (!query || query.length < 2) {
      return res.json({ suggestions: [] });
    }

    // Check cache first
    const cacheKey = `suggestions:${req.user.tenantId}:${entityType}:${query}`;
    try {
      const cached = await redisClient.get(cacheKey);
      if (cached) {
        return res.json(JSON.parse(cached));
      }
    } catch (error) {
      logger.error('Cache read error:', error);
    }

    // Generate suggestions (simplified implementation)
    const suggestions = [];
    
    // TODO: Implement proper suggestion logic using MeiliSearch
    // For now, return some basic suggestions
    const basicSuggestions = [
      `${query} tickets`,
      `${query} open`,
      `${query} closed`,
      `${query} priority`,
      `${query} urgent`
    ].filter(s => s !== query);

    suggestions.push(...basicSuggestions.slice(0, 5));

    const result = { suggestions };

    // Cache suggestions
    try {
      await redisClient.setEx(cacheKey, 3600, JSON.stringify(result));
    } catch (error) {
      logger.error('Cache write error:', error);
    }

    res.json(result);
  } catch (error) {
    logger.error('Suggestions error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get available facets
app.get('/api/search/facets/:entityType', authenticateToken, async (req, res) => {
  try {
    const { entityType } = req.params;
    
    const facetDefinitions = {
      tickets: [
        { field: 'status', name: 'Status', type: 'terms' },
        { field: 'priority', name: 'Priority', type: 'terms' },
        { field: 'category', name: 'Category', type: 'terms' },
        { field: 'assignee_id', name: 'Assignee', type: 'terms' },
        { field: 'created_at', name: 'Created Date', type: 'date_range' }
      ],
      users: [
        { field: 'role', name: 'Role', type: 'terms' },
        { field: 'department', name: 'Department', type: 'terms' },
        { field: 'status', name: 'Status', type: 'terms' }
      ],
      assets: [
        { field: 'type', name: 'Asset Type', type: 'terms' },
        { field: 'status', name: 'Status', type: 'terms' },
        { field: 'location', name: 'Location', type: 'terms' }
      ],
      knowledge_base: [
        { field: 'category_id', name: 'Category', type: 'terms' },
        { field: 'status', name: 'Status', type: 'terms' },
        { field: 'author_id', name: 'Author', type: 'terms' }
      ],
      workflows: [
        { field: 'status', name: 'Status', type: 'terms' },
        { field: 'trigger_type', name: 'Trigger Type', type: 'terms' }
      ]
    };

    res.json({ facets: facetDefinitions[entityType] || [] });
  } catch (error) {
    logger.error('Facets error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Sync data to search indices
app.post('/api/search/sync', authenticateToken, async (req, res) => {
  try {
    if (!isTenantAdmin(req.user)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { entityType } = req.body;

    logger.info(`Starting sync for entity type: ${entityType || 'all'}`);

    if (!entityType || entityType === 'all') {
      await Promise.all([
        syncTicketsToSearch(),
        syncUsersToSearch(),
        syncAssetsToSearch(),
        syncKnowledgeBaseToSearch(),
        syncWorkflowsToSearch()
      ]);
    } else {
      switch (entityType) {
        case 'tickets':
          await syncTicketsToSearch();
          break;
        case 'users':
          await syncUsersToSearch();
          break;
        case 'assets':
          await syncAssetsToSearch();
          break;
        case 'knowledge_base':
          await syncKnowledgeBaseToSearch();
          break;
        case 'workflows':
          await syncWorkflowsToSearch();
          break;
        default:
          return res.status(400).json({ error: 'Invalid entity type' });
      }
    }

    res.json({ message: 'Sync completed successfully' });
  } catch (error) {
    logger.error('Sync error:', error);
    res.status(500).json({ error: 'Sync failed' });
  }
});

// ---------------------------------------------------------------------------
// Saved searches, search history and field metadata
// (used by the AdvancedSearch UI: /api/search/saved, /history, /fields/:entityType)
// ---------------------------------------------------------------------------
// The effective tenant: the verified token's tenant, or - for a global_admin only - the x-tenant-id header.
const effectiveTenantId = (req) => {
  const header = typeof req.headers['x-tenant-id'] === 'string' ? req.headers['x-tenant-id'].trim() : '';
  return req.user.role === 'global_admin' && header ? header : req.user.tenantId;
};

let searchTablesReady = null;
const ensureSearchTables = () => {
  if (!searchTablesReady) {
    searchTablesReady = pool.query(`
      CREATE TABLE IF NOT EXISTS saved_searches (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        entity_type VARCHAR(50) NOT NULL DEFAULT 'all',
        query TEXT DEFAULT '',
        filters JSONB DEFAULT '[]'::jsonb,
        sort JSONB DEFAULT '[]'::jsonb,
        is_public BOOLEAN DEFAULT false,
        tags TEXT[] DEFAULT '{}',
        created_by UUID,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_saved_searches_tenant ON saved_searches(tenant_id);
      CREATE TABLE IF NOT EXISTS saved_search_defaults (
        tenant_id UUID NOT NULL,
        user_id UUID NOT NULL,
        entity_type VARCHAR(50) NOT NULL DEFAULT 'tickets',
        search_id UUID NOT NULL REFERENCES saved_searches(id) ON DELETE CASCADE,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (tenant_id, user_id, entity_type)
      );
      CREATE TABLE IF NOT EXISTS search_history (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL,
        user_id UUID,
        query TEXT NOT NULL,
        entity_type VARCHAR(50) DEFAULT 'all',
        result_count INTEGER DEFAULT 0,
        searched_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_search_history_user ON search_history(tenant_id, user_id, searched_at DESC);
    `).catch((error) => {
      searchTablesReady = null; // retry on the next request
      throw error;
    });
  }
  return searchTablesReady;
};

const mapSavedSearch = (row, defaultId = null) => ({
  isDefault: !!defaultId && row.id === defaultId,
  id: row.id,
  name: row.name,
  description: row.description,
  entityType: row.entity_type,
  query: row.query,
  filters: row.filters || [],
  sort: row.sort || [],
  isPublic: row.is_public,
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  tags: row.tags || []
});

const SEARCH_ENTITY_TYPES = ['tickets', 'users', 'assets', 'knowledge_base', 'workflows', 'all'];

// List saved searches: the caller's own plus (optionally) public ones of the tenant
app.get('/api/search/saved', authenticateToken, async (req, res) => {
  try {
    await ensureSearchTables();
    const tenantId = effectiveTenantId(req);
    const { entityType, public: publicOnly } = req.query;

    const params = [tenantId];
    let where = 'tenant_id = $1';
    // Public saved searches are the team's (staff) shared queries; customers only ever see their own
    if (publicOnly === 'true' && fts.isStaff(req.user)) {
      where += ' AND is_public = true';
    } else {
      params.push(req.user.id);
      where += ` AND created_by = $${params.length}`;
    }
    if (entityType) {
      // demo / older data stores the singular 'ticket'
      params.push(entityType === 'tickets' ? ['tickets', 'ticket'] : [entityType]);
      where += ` AND entity_type = ANY($${params.length}::text[])`;
    }

    const result = await pool.query(`SELECT * FROM saved_searches WHERE ${where} ORDER BY updated_at DESC`, params);
    // The caller's own default (per entity type); shared searches of teammates can be a person's default too.
    const defaults = await pool.query(
      'SELECT search_id FROM saved_search_defaults WHERE tenant_id = $1 AND user_id = $2' + (entityType ? ' AND entity_type = $3' : ''),
      entityType ? [tenantId, req.user.id, entityType] : [tenantId, req.user.id]
    );
    const defaultIds = new Set(defaults.rows.map((r) => r.search_id));
    res.json({ searches: result.rows.map((row) => ({ ...mapSavedSearch(row), isDefault: defaultIds.has(row.id) })) });
  } catch (error) {
    logger.error('List saved searches error:', error);
    res.status(500).json({ error: 'Failed to load saved searches' });
  }
});

// Saved search body rules: bounded text, JSON filters/sort (object or array), list of tags.
const jsonShape = (label) => (value, field) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || JSON.stringify(value).length > 100000) throw new ValidationError(`${label} are not valid or too large.`, field);
  return value;
};
const savedSearchSchema = (partial) => ({
  name: text({ max: 255, required: !partial, label: 'Name' }),
  description: text({ max: 2000, multiline: true, required: false, nullable: true, min: 0 }),
  entityType: oneOf(SEARCH_ENTITY_TYPES, { required: false, label: 'Search type' }),
  query: text({ max: 1000, required: false, min: 0, label: 'Search text' }),
  filters: jsonShape('Filters'),
  sort: jsonShape('Sort settings'),
  isPublic: bool({ required: false }),
  tags: list(text({ max: 50 }), { required: false, max: 30 }),
});
app.post('/api/search/saved', authenticateToken, async (req, res) => {
  try {
    await ensureSearchTables();
    const input = parseBody(req, res, savedSearchSchema(false));
    if (!input) return;
    const { name, description, entityType = 'all', query = '', filters = [], sort = [], isPublic = false, tags = [] } = input;

    if (!SEARCH_ENTITY_TYPES.includes(entityType)) {
      return res.status(400).json({ error: `entityType must be one of: ${SEARCH_ENTITY_TYPES.join(', ')}` });
    }

    const result = await pool.query(`
      INSERT INTO saved_searches (tenant_id, name, description, entity_type, query, filters, sort, is_public, tags, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *
    `, [effectiveTenantId(req), name.trim(), description || null, entityType, query, JSON.stringify(filters),
        JSON.stringify(sort), !!isPublic, Array.isArray(tags) ? tags : [], req.user.id]);

    res.status(201).json(mapSavedSearch(result.rows[0]));
  } catch (error) {
    logger.error('Create saved search error:', error);
    res.status(500).json({ error: 'Failed to save search' });
  }
});

// Sets (or, with id = null, clears) the caller's default saved search of one entity type. Declared before
// PUT /saved/:id so "default" is not read as an id.
app.put('/api/search/saved/default', authenticateToken, async (req, res) => {
  try {
    await ensureSearchTables();
    const { id = null, entityType = 'tickets' } = req.body || {};
    if (!SEARCH_ENTITY_TYPES.includes(entityType)) {
      return res.status(400).json({ error: `entityType must be one of: ${SEARCH_ENTITY_TYPES.join(', ')}` });
    }
    const tenantId = effectiveTenantId(req);
    if (id === null) {
      await pool.query('DELETE FROM saved_search_defaults WHERE tenant_id = $1 AND user_id = $2 AND entity_type = $3', [tenantId, req.user.id, entityType]);
      return res.json({ defaultId: null });
    }
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'id must be a saved search id or null' });
    // must be the caller's own search or a shared one of the tenant (staff)
    const visible = await pool.query(
      `SELECT id, entity_type FROM saved_searches
        WHERE id = $1 AND tenant_id = $2 AND (created_by = $3 ${fts.isStaff(req.user) ? 'OR is_public = true' : ''})`,
      [id, tenantId, req.user.id]
    );
    if (visible.rows.length === 0) return res.status(404).json({ error: 'Saved search not found' });
    await pool.query(
      `INSERT INTO saved_search_defaults (tenant_id, user_id, entity_type, search_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, user_id, entity_type) DO UPDATE SET search_id = EXCLUDED.search_id, updated_at = NOW()`,
      [tenantId, req.user.id, visible.rows[0].entity_type === 'ticket' ? 'tickets' : visible.rows[0].entity_type, id]
    );
    res.json({ defaultId: id });
  } catch (error) {
    logger.error('Set default saved search error:', error);
    res.status(500).json({ error: 'Failed to set the default saved search' });
  }
});

app.put('/api/search/saved/:id', authenticateToken, async (req, res) => {
  try {
    await ensureSearchTables();
    const input = parseBody(req, res, savedSearchSchema(true));
    if (!input) return;
    const { name, description, entityType, query, filters, sort, isPublic, tags } = input;
    if (entityType !== undefined && !SEARCH_ENTITY_TYPES.includes(entityType)) {
      return res.status(400).json({ error: `entityType must be one of: ${SEARCH_ENTITY_TYPES.join(', ')}` });
    }

    const result = await pool.query(`
      UPDATE saved_searches SET
        name = COALESCE($1, name),
        description = COALESCE($2, description),
        entity_type = COALESCE($3, entity_type),
        query = COALESCE($4, query),
        filters = COALESCE($5, filters),
        sort = COALESCE($6, sort),
        is_public = COALESCE($7, is_public),
        tags = COALESCE($8, tags),
        updated_at = NOW()
      WHERE id = $9 AND tenant_id = $10 AND created_by = $11
      RETURNING *
    `, [name ?? null, description ?? null, entityType ?? null, query ?? null,
        filters !== undefined ? JSON.stringify(filters) : null, sort !== undefined ? JSON.stringify(sort) : null,
        isPublic ?? null, Array.isArray(tags) ? tags : null, req.params.id, effectiveTenantId(req), req.user.id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Saved search not found' });
    }
    res.json(mapSavedSearch(result.rows[0]));
  } catch (error) {
    logger.error('Update saved search error:', error);
    res.status(500).json({ error: 'Failed to update saved search' });
  }
});

app.delete('/api/search/saved/:id', authenticateToken, async (req, res) => {
  try {
    await ensureSearchTables();
    const result = await pool.query(
      'DELETE FROM saved_searches WHERE id = $1 AND tenant_id = $2 AND created_by = $3 RETURNING id',
      [req.params.id, effectiveTenantId(req), req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Saved search not found' });
    }
    res.json({ message: 'Saved search deleted' });
  } catch (error) {
    logger.error('Delete saved search error:', error);
    res.status(500).json({ error: 'Failed to delete saved search' });
  }
});

// Run a saved search through the normal search endpoint (same response shape as GET /api/search)
app.post('/api/search/saved/:id/execute', authenticateToken, async (req, res, next) => {
  try {
    await ensureSearchTables();
    const result = await pool.query(
      `SELECT * FROM saved_searches
       WHERE id = $1 AND tenant_id = $2 AND (created_by = $3 OR (is_public = true AND $4::boolean))`,
      [req.params.id, effectiveTenantId(req), req.user.id, fts.isStaff(req.user)]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Saved search not found' });
    }

    const saved = result.rows[0];
    const params = new URLSearchParams({ entityType: saved.entity_type });
    if (saved.query) params.set('q', saved.query);
    if ((saved.filters || []).length > 0) params.set('filters', JSON.stringify(saved.filters));
    if ((saved.sort || []).length > 0) params.set('sort', JSON.stringify(saved.sort));
    const { page, limit } = req.body || {};
    if (page) params.set('page', String(page));
    if (limit) params.set('limit', String(limit));

    req.method = 'GET';
    req.url = `/api/search?${params.toString()}`;
    app.handle(req, res, next);
  } catch (error) {
    logger.error('Execute saved search error:', error);
    res.status(500).json({ error: 'Failed to execute saved search' });
  }
});

// Search history of the current user
app.get('/api/search/history', authenticateToken, async (req, res) => {
  try {
    await ensureSearchTables();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const result = await pool.query(`
      SELECT id, query, entity_type, result_count, searched_at, user_id
      FROM search_history
      WHERE tenant_id = $1 AND user_id = $2
      ORDER BY searched_at DESC
      LIMIT $3
    `, [effectiveTenantId(req), req.user.id, limit]);

    res.json({
      history: result.rows.map(row => ({
        id: row.id,
        query: row.query,
        entityType: row.entity_type,
        resultCount: row.result_count,
        searchedAt: row.searched_at,
        userId: row.user_id
      }))
    });
  } catch (error) {
    logger.error('Search history error:', error);
    res.status(500).json({ error: 'Failed to load search history' });
  }
});

app.delete('/api/search/history', authenticateToken, async (req, res) => {
  try {
    await ensureSearchTables();
    await pool.query('DELETE FROM search_history WHERE tenant_id = $1 AND user_id = $2', [effectiveTenantId(req), req.user.id]);
    res.json({ message: 'Search history cleared' });
  } catch (error) {
    logger.error('Clear search history error:', error);
    res.status(500).json({ error: 'Failed to clear search history' });
  }
});

// Field definitions used by the advanced-search filter builder
const SEARCH_FIELDS = {
  tickets: [
    { field: 'status', label: 'Status', type: 'select', options: ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'], searchable: false, filterable: true, sortable: true },
    { field: 'priority', label: 'Priority', type: 'select', options: ['low', 'medium', 'high', 'critical'], searchable: false, filterable: true, sortable: true },
    { field: 'category', label: 'Category', type: 'text', searchable: true, filterable: true, sortable: false },
    { field: 'title', label: 'Title', type: 'text', searchable: true, filterable: false, sortable: false },
    { field: 'description', label: 'Description', type: 'text', searchable: true, filterable: false, sortable: false },
    { field: 'assignee_id', label: 'Assignee', type: 'text', searchable: false, filterable: true, sortable: false },
    { field: 'created_at', label: 'Created', type: 'date', searchable: false, filterable: true, sortable: true },
    { field: 'updated_at', label: 'Updated', type: 'date', searchable: false, filterable: true, sortable: true }
  ],
  users: [
    { field: 'name', label: 'Name', type: 'text', searchable: true, filterable: false, sortable: false },
    { field: 'email', label: 'Email', type: 'text', searchable: true, filterable: false, sortable: false },
    { field: 'created_at', label: 'Created', type: 'date', searchable: false, filterable: true, sortable: true }
  ],
  assets: [
    { field: 'name', label: 'Name', type: 'text', searchable: true, filterable: false, sortable: false },
    { field: 'type', label: 'Type', type: 'text', searchable: true, filterable: true, sortable: false },
    { field: 'status', label: 'Status', type: 'select', options: ['active', 'inactive', 'maintenance', 'decommissioned'], searchable: false, filterable: true, sortable: true },
    { field: 'created_at', label: 'Created', type: 'date', searchable: false, filterable: true, sortable: true }
  ],
  knowledge_base: [
    { field: 'title', label: 'Title', type: 'text', searchable: true, filterable: false, sortable: false },
    { field: 'content', label: 'Content', type: 'text', searchable: true, filterable: false, sortable: false },
    { field: 'status', label: 'Status', type: 'select', options: ['draft', 'review', 'published', 'archived'], searchable: false, filterable: true, sortable: true },
    { field: 'updated_at', label: 'Updated', type: 'date', searchable: false, filterable: true, sortable: true }
  ],
  workflows: [
    { field: 'name', label: 'Name', type: 'text', searchable: true, filterable: false, sortable: false },
    { field: 'status', label: 'Status', type: 'select', options: ['draft', 'active', 'inactive', 'archived'], searchable: false, filterable: true, sortable: true },
    { field: 'updated_at', label: 'Updated', type: 'date', searchable: false, filterable: true, sortable: true }
  ]
};
SEARCH_FIELDS.all = [
  { field: 'title', label: 'Title', type: 'text', searchable: true, filterable: false, sortable: false },
  { field: 'created_at', label: 'Created', type: 'date', searchable: false, filterable: true, sortable: true }
];

app.get('/api/search/fields/:entityType', authenticateToken, (req, res) => {
  const fields = SEARCH_FIELDS[req.params.entityType];
  if (!fields) {
    return res.status(400).json({ error: `entityType must be one of: ${SEARCH_ENTITY_TYPES.join(', ')}` });
  }
  res.json({
    fields: fields.map(f => ({
      ...f,
      options: f.options ? f.options.map(value => ({ value, label: value.replace(/_/g, ' ') })) : undefined
    }))
  });
});

// Helper functions
function getFilterOperator(operator) {
  const operatorMap = {
    'equals': '=',
    'contains': '=',
    'starts_with': '=',
    'ends_with': '=',
    'greater_than': '>',
    'less_than': '<',
    'in': 'IN',
    'between': 'BETWEEN',
    'is_null': 'IS NULL',
    'is_not_null': 'IS NOT NULL'
  };
  return operatorMap[operator] || '=';
}

// Initialize connections and start server
async function startServer() {
  try {
    // Test database connection (warn only; routes surface DB errors per request)
    let dbReady = false;
    try {
      await pool.query('SELECT NOW()');
      dbReady = true;
      logger.info('Database connected successfully');
    } catch (error) {
      logger.warn(`⚠️ Database unavailable (${error.code || error.message}) - search will not index until it is reachable`);
    }

    // Test MeiliSearch connection (optional at boot; hourly reindex job retries)
    let meiliReady = false;
    try {
      await meiliClient.health();
      meiliReady = true;
      logger.info('MeiliSearch connected successfully');
    } catch (error) {
      logger.warn(`⚠️ MeiliSearch unavailable at ${process.env.MEILI_HOST || 'http://localhost:7700'} ` +
        `(${error.code || error.message}) - search falls back to PostgreSQL (substring match); indexing deferred`);
    }

    if (dbReady && meiliReady) {
      // Initialize indices
      await initializeIndices();

      // Initial data sync
      logger.info('Starting initial data sync...');
      await Promise.all([
        syncTicketsToSearch(),
        syncUsersToSearch(),
        syncAssetsToSearch(),
        syncKnowledgeBaseToSearch(),
        syncWorkflowsToSearch()
      ]);
      logger.info('Initial data sync completed');
    } else {
      logger.warn('Skipping initial index sync (database and MeiliSearch are both required)');
    }

    // Schedule periodic reindexing
    // Full reindex every hour
    cron.schedule('0 * * * *', async () => {
      if (!(await isMeiliUp())) return; // search is served from PostgreSQL while MeiliSearch is not running
      logger.info('🔄 Running scheduled reindex...');
      try {
        await initializeIndices(); // idempotent; covers MeiliSearch having been started after this service
        await Promise.all([
          syncTicketsToSearch(),
          syncUsersToSearch(),
          syncAssetsToSearch(),
          syncKnowledgeBaseToSearch(),
          syncWorkflowsToSearch()
        ]);
        logger.info('✅ Scheduled reindex completed');
      } catch (error) {
        logger.error('❌ Scheduled reindex failed:', error);
      }
    });
    
    // Incremental ticket sync every 5 minutes (only recent changes)
    cron.schedule('*/5 * * * *', async () => {
      if (!(await isMeiliUp())) return;
      try {
        const result = await pool.query(`
          SELECT id, title, description, status, priority, category, tenant_id, created_at, updated_at
          FROM tickets
          WHERE updated_at > NOW() - INTERVAL '6 minutes'
        `);
        
        if (result.rows.length > 0) {
          const index = meiliClient.index('tickets');
          await index.addDocuments(result.rows);
          logger.info(`📝 Incremental sync: ${result.rows.length} tickets updated`);
        }
      } catch (error) {
        logger.error('Incremental ticket sync failed:', error);
      }
    });
    
    logger.info('📅 Search background jobs scheduled');
    logger.info('   - Full reindex: Every hour');
    logger.info('   - Incremental tickets: Every 5 minutes');

    // Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
    uuidParams(app, 'id'); // a malformed id is a 404, not a database error
    watchPool(pool);
    app.use(createErrorHandler({ service: 'search' }));

    app.listen(PORT, () => {
      logger.info(`SEARCH: Search service running on port ${PORT}`);
    });
  } catch (error) {
    logger.error('Failed to start search service:', error);
    process.exit(1);
  }
}

// Error handling
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception:', error);
  process.exit(1);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down gracefully');
  await pool.end();
  await redisClient.disconnect();
  process.exit(0);
});

// Start the server
startServer();