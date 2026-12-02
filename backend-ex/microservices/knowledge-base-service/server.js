import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createRequire } from 'module';
import { createDatabasePool, testConnection } from '../shared/database.js';
import { authenticateToken, requireAdmin, ensureTenantAccess } from '../shared/authMiddleware.cjs';
import roles from '../../shared/roles.cjs';
import { createErrorHandler, uuidParams, parseBody, badRequest, sendDbError } from '../../shared/validate.js';
import { articleSchema, categorySchema } from './input.js';
import { parseListQuery, likePattern } from '../../shared/list-query.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

// Roles (docs/guides/ROLES.md): everybody reads PUBLISHED articles; writing needs staff; customers never see drafts.
const { isCustomer, requireStaff } = roles;

// Import simple metrics
const require = createRequire(import.meta.url);
const { createServiceLimiter } = require('../../shared/service-rate-limit.cjs');
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

console.log('📚 Starting Enterprise Knowledge Base Service...');

const app = express();
const pool = createDatabasePool();

// Test database connection
testConnection(pool);

// Security middleware
app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:8080',
  credentials: true
}));

// Rate limiting
// Per signed-in user, not per IP: behind the gateway every user shares one address
const limiter = createServiceLimiter({ max: 3000 });
app.use(limiter);

app.use(express.json({ limit: '2mb' }));
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'knowledge-base-service');
app.use(metricsMiddleware);

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - KB: ${req.method} ${req.path}`);
  console.log('KB: Headers:', {
    'x-tenant-id': req.headers['x-tenant-id'],
    'authorization': req.headers.authorization ? 'Bearer ***' : 'none'
  });
  next();
});

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    service: 'knowledge-base-service',
    timestamp: new Date().toISOString() 
  });
});

// Search articles endpoint
app.get('/api/kb/search', authenticateToken, ensureTenantAccess, async (req, res) => {
  try {
    const { q, category, limit = 20, offset = 0 } = req.query;
    const tenantId = req.user.tenantId;

    if (!q || q.trim().length < 2) {
      return res.status(400).json({
        success: false,
        error: 'Search query must be at least 2 characters long'
      });
    }

    const searchTerm = q.trim();
    let query = `
      SELECT 
        a.id, a.title, a.summary, a.content,
        a.view_count, a.helpful_count, a.not_helpful_count,
        a.published_at, a.updated_at, a.tags,
        c.name as category_name, c.color as category_color,
        a.author_name,
        ts_rank(
          to_tsvector('english', a.title || ' ' || a.content), 
          plainto_tsquery('english', $2)
        ) as relevance_score
      FROM kb_articles a
      LEFT JOIN kb_categories c ON a.category_id = c.id
      WHERE a.tenant_id = $1 
        AND a.status = 'published'
        AND (
          to_tsvector('english', a.title || ' ' || a.content) @@ plainto_tsquery('english', $2)
          OR a.title ILIKE $3
          OR a.content ILIKE $3
          OR $4 = ANY(a.tags)
        )
    `;

    const params = [tenantId, searchTerm, `%${searchTerm}%`, searchTerm];

    if (category) {
      query += ` AND c.name = $${params.length + 1}`;
      params.push(category);
    }

    query += `
      ORDER BY relevance_score DESC, a.helpful_count DESC, a.view_count DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;

    params.push(parseInt(limit), parseInt(offset));

    const result = await pool.query(query, params);

    // Get total count for pagination
    let countQuery = `
      SELECT COUNT(*) 
      FROM kb_articles a
      LEFT JOIN kb_categories c ON a.category_id = c.id
      WHERE a.tenant_id = $1 
        AND a.status = 'published'
        AND (
          to_tsvector('english', a.title || ' ' || a.content) @@ plainto_tsquery('english', $2)
          OR a.title ILIKE $3
          OR a.content ILIKE $3
          OR $4 = ANY(a.tags)
        )
    `;

    const countParams = [tenantId, searchTerm, `%${searchTerm}%`, searchTerm];

    if (category) {
      countQuery += ` AND c.name = $${countParams.length + 1}`;
      countParams.push(category);
    }

    const countResult = await pool.query(countQuery, countParams);

    const articles = result.rows.map(row => ({
      id: row.id,
      title: row.title,
      summary: row.summary,
      content: row.content.substring(0, 300) + (row.content.length > 300 ? '...' : ''), // Truncate content for search results
      categoryName: row.category_name,
      categoryColor: row.category_color,
      authorName: row.author_name,
      viewCount: row.view_count,
      helpfulCount: row.helpful_count,
      notHelpfulCount: row.not_helpful_count,
      publishedAt: row.published_at,
      updatedAt: row.updated_at,
      tags: row.tags || [],
      relevanceScore: parseFloat(row.relevance_score || 0)
    }));

    res.json({
      success: true,
      data: {
        articles,
        pagination: {
          total: parseInt(countResult.rows[0].count),
          limit: parseInt(limit),
          offset: parseInt(offset),
          hasMore: parseInt(offset) + parseInt(limit) < parseInt(countResult.rows[0].count)
        },
        searchQuery: searchTerm,
        category: category || null
      }
    });

    console.log(`KB: Search completed for "${searchTerm}" - ${articles.length} results`);
  } catch (error) {
    console.error('KB: Error searching articles:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to search articles',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Database schema initialization
const initializeKBSchema = async () => {
  try {
    // Categories table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS kb_categories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        parent_id UUID REFERENCES kb_categories(id),
        icon VARCHAR(50),
        color VARCHAR(7),
        sort_order INTEGER DEFAULT 0,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(tenant_id, name)
      );
    `);

    // Articles table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS kb_articles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL,
        title VARCHAR(500) NOT NULL,
        content TEXT NOT NULL,
        summary TEXT,
        category_id UUID REFERENCES kb_categories(id),
        author_id UUID NOT NULL,
        author_name VARCHAR(255) NOT NULL,
        status VARCHAR(20) DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'published', 'archived')),
        tags TEXT[],
        version INTEGER DEFAULT 1,
        view_count INTEGER DEFAULT 0,
        helpful_count INTEGER DEFAULT 0,
        not_helpful_count INTEGER DEFAULT 0,
        published_at TIMESTAMPTZ,
        metadata JSONB DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Comments table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS kb_comments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        article_id UUID REFERENCES kb_articles(id) ON DELETE CASCADE,
        user_id UUID NOT NULL,
        user_name VARCHAR(255) NOT NULL,
        content TEXT NOT NULL,
        type VARCHAR(20) DEFAULT 'comment' CHECK (type IN ('comment', 'review', 'suggestion')),
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Attachments table
    await pool.query(`
      CREATE TABLE IF NOT EXISTS kb_attachments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        article_id UUID REFERENCES kb_articles(id) ON DELETE CASCADE,
        filename VARCHAR(255) NOT NULL,
        original_name VARCHAR(255) NOT NULL,
        mime_type VARCHAR(100) NOT NULL,
        size INTEGER NOT NULL,
        url TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Indexes for performance
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_kb_articles_tenant_status ON kb_articles(tenant_id, status);
      CREATE INDEX IF NOT EXISTS idx_kb_articles_category ON kb_articles(category_id);
      CREATE INDEX IF NOT EXISTS idx_kb_articles_author ON kb_articles(author_id);
      CREATE INDEX IF NOT EXISTS idx_kb_articles_published ON kb_articles(published_at);
      CREATE INDEX IF NOT EXISTS idx_kb_articles_tags ON kb_articles USING GIN(tags);
      CREATE INDEX IF NOT EXISTS idx_kb_categories_tenant ON kb_categories(tenant_id);
    `);

    console.log('📚 KB: Database schema initialized successfully');

    // Databases created by earlier versions stored these as TIMESTAMP (no zone), which the driver reads as local time
    // and shows hours off. Convert them once; the stored values are UTC.
    const naive = await pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name LIKE 'kb\\_%' AND data_type = 'timestamp without time zone'`
    );
    for (const { table_name: t, column_name: c } of naive.rows) {
      await pool.query(`ALTER TABLE ${t} ALTER COLUMN ${c} TYPE TIMESTAMPTZ USING ${c} AT TIME ZONE 'UTC'`);
    }
  } catch (error) {
    console.error('📚 KB: Failed to initialize database schema:', error);
  }
};

// Initialize schema
initializeKBSchema();

// Middleware to add database and tenant context
app.use((req, res, next) => {
  req.db = pool;
  req.tenantId = req.headers['x-tenant-id'] || req.user?.tenantId;
  next();
});

// GET /api/kb/articles - Get articles with filtering and pagination
// Query: query, category_id, author_id (uuids), status (published|draft|review|archived|all, staff only), tags, page, limit (1-100),
// sort_by (created_at|updated_at|title|view_count|helpful_count), sort_order (asc|desc). A bad value answers 400.
const KB_LIST_OPTIONS = {
  sorts: { created_at: 'a.created_at', updated_at: 'a.updated_at', title: 'LOWER(a.title)', view_count: 'a.view_count', helpful_count: 'a.helpful_count' },
  defaultSort: 'updated_at',
  defaultLimit: 20,
  maxLimit: 100,
  enums: { status: ['published', 'draft', 'review', 'archived', 'all'] },
  uuids: ['category_id', 'author_id'],
};
app.get('/api/kb/articles', authenticateToken, ensureTenantAccess, async (req, res) => {
  try {
    const parsed = parseListQuery({ ...req.query, q: req.query.query ?? req.query.q, sort: req.query.sort_by, dir: req.query.sort_order }, KB_LIST_OPTIONS);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const { page, limit, offset, q: query, filters } = parsed;
    const status = filters.status?.[0] ?? 'published';
    const { category_id, author_id } = filters;
    const { tags } = req.query;
    let whereConditions = ['a.tenant_id = $1'];
    let queryParams = [req.tenantId];
    let paramIndex = 2;

    // Build WHERE conditions
    if (isCustomer(req.user)) {
      whereConditions.push("a.status = 'published'");
    } else if (status && status !== 'all') {
      whereConditions.push(`a.status = $${paramIndex}`);
      queryParams.push(status);
      paramIndex++;
    }

    if (category_id) {
      whereConditions.push(`a.category_id = $${paramIndex}`);
      queryParams.push(category_id);
      paramIndex++;
    }

    if (author_id) {
      whereConditions.push(`a.author_id = $${paramIndex}`);
      queryParams.push(author_id);
      paramIndex++;
    }

    if (query) {
      whereConditions.push(`(a.title ILIKE $${paramIndex} OR a.content ILIKE $${paramIndex} OR a.summary ILIKE $${paramIndex})`);
      queryParams.push(likePattern(query));
      paramIndex++;
    }

    if (tags) {
      const tagArray = Array.isArray(tags) ? tags : tags.split(',');
      whereConditions.push(`a.tags && $${paramIndex}`);
      queryParams.push(tagArray);
      paramIndex++;
    }

    const whereClause = whereConditions.join(' AND ');
    const orderBy = parsed.orderBy;

    // Get articles
    const articlesQuery = `
      SELECT 
        a.*,
        c.name as category_name,
        (a.helpful_count + a.not_helpful_count) as total_votes
      FROM kb_articles a
      LEFT JOIN kb_categories c ON a.category_id = c.id
      WHERE ${whereClause}
      ORDER BY ${orderBy}, a.id
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    queryParams.push(limit, offset);

    const articlesResult = await pool.query(articlesQuery, queryParams);

    // Get total count
    const countQuery = `
      SELECT COUNT(*) as total
      FROM kb_articles a
      WHERE ${whereClause}
    `;

    const countResult = await pool.query(countQuery, queryParams.slice(0, -2));
    const total = parseInt(countResult.rows[0].total);
    const pages = Math.ceil(total / limit);

    res.json({
      success: true,
      data: {
        articles: articlesResult.rows,
        total,
        page,
        pages
      }
    });

  } catch (error) {
    console.error('KB: Error fetching articles:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch articles'
    });
  }
});

// Search aliases used by the frontend. The real implementation is GET /api/kb/search?q=...
//   POST /api/kb/search            {query, category, limit, offset}
//   GET  /api/kb/articles/search   ?q=...   (must be registered before /articles/:id)
const redispatchSearch = (req, res, next) => {
  const source = req.method === 'POST' ? (req.body || {}) : req.query;
  const params = new URLSearchParams();
  const term = source.query ?? source.q;
  if (term !== undefined && term !== null) params.set('q', String(term));
  for (const key of ['category', 'limit', 'offset']) {
    if (source[key] !== undefined && source[key] !== null && source[key] !== '') params.set(key, String(source[key]));
  }
  req.method = 'GET';
  req.url = `/api/kb/search?${params.toString()}`;
  app.handle(req, res, next);
};
app.post('/api/kb/search', redispatchSearch);
app.get('/api/kb/articles/search', redispatchSearch);

// GET /api/kb/articles/:id - Get single article
app.get('/api/kb/articles/:id', authenticateToken, ensureTenantAccess, async (req, res) => {
  try {
    const { id } = req.params;

    const result = await pool.query(`
      SELECT 
        a.*,
        c.name as category_name
      FROM kb_articles a
      LEFT JOIN kb_categories c ON a.category_id = c.id
      WHERE a.id = $1 AND a.tenant_id = $2${isCustomer(req.user) ? " AND a.status = 'published'" : ''}
    `, [id, req.tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Article not found'
      });
    }

    // Increment view count
    await pool.query(`
      UPDATE kb_articles 
      SET view_count = view_count + 1 
      WHERE id = $1 AND tenant_id = $2
    `, [id, req.tenantId]);

    res.json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('KB: Error fetching article:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch article'
    });
  }
});

async function categoryInTenant(categoryId, tenantId) {
  const r = await pool.query('SELECT 1 FROM kb_categories WHERE id = $1 AND tenant_id = $2', [categoryId, tenantId]);
  return r.rowCount > 0;
}

// POST /api/kb/articles/:id/feedback - "Was this helpful?" vote from any reader in the tenant
app.post('/api/kb/articles/:id/feedback', authenticateToken, ensureTenantAccess, async (req, res) => {
  try {
    const { id } = req.params;
    const helpful = req.body?.helpful;
    if (typeof helpful !== 'boolean') {
      return res.status(400).json({ success: false, error: 'helpful must be true or false' });
    }
    const column = helpful ? 'helpful_count' : 'not_helpful_count';
    const result = await pool.query(`
      UPDATE kb_articles
      SET ${column} = ${column} + 1
      WHERE id = $1 AND tenant_id = $2${isCustomer(req.user) ? " AND status = 'published'" : ''}
      RETURNING helpful_count, not_helpful_count
    `, [id, req.tenantId]);
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Article not found' });
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error('KB: Error recording feedback:', error);
    res.status(500).json({ success: false, error: 'Failed to record feedback' });
  }
});

// POST /api/kb/articles - Create new article
app.post('/api/kb/articles',authenticateToken, requireStaff, ensureTenantAccess, async (req, res) => {
  try {
    const input = parseBody(req, res, articleSchema(false));
    if (!input) return;
    const { title, content, summary = null, category_id = null, status = 'draft', tags = [] } = input;
    if (category_id && !(await categoryInTenant(category_id, req.tenantId))) {
      return badRequest(res, 'Choose a category from your own knowledge base.', 'category_id');
    }

    const result = await pool.query(`
      INSERT INTO kb_articles (
        tenant_id, title, content, summary, category_id, 
        author_id, author_name, status, tags,
        published_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *
    `, [
      req.tenantId,
      title,
      content,
      summary,
      category_id,
      req.user.userId,
      req.user.email,
      status,
      tags,
      status === 'published' ? new Date() : null
    ]);

    res.status(201).json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('KB: Error creating article:', error);
    if (sendDbError(res, error)) return;
    res.status(500).json({
      success: false,
      error: 'Failed to create article'
    });
  }
});

// PUT /api/kb/articles/:id - Update article
app.put('/api/kb/articles/:id', authenticateToken, requireStaff, ensureTenantAccess, async (req, res) => {
  try {
    const { id } = req.params;
    const input = parseBody(req, res, articleSchema(true));
    if (!input) return;
    const { title, content, summary, category_id, status, tags } = input;
    if (category_id && !(await categoryInTenant(category_id, req.tenantId))) {
      return badRequest(res, 'Choose a category from your own knowledge base.', 'category_id');
    }

    // Check if article exists and user has permission
    const existing = await pool.query(`
      SELECT * FROM kb_articles 
      WHERE id = $1 AND tenant_id = $2
    `, [id, req.tenantId]);

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Article not found'
      });
    }

    const article = existing.rows[0];
    const userRole = req.user.role || req.user.user_role;
    
    // Check permissions
    if (article.author_id !== req.user.userId && !['admin', 'tenant_admin', 'global_admin'].includes(userRole)) {
      return res.status(403).json({
        success: false,
        error: 'You can only edit your own articles'
      });
    }

    // Update article
    const updateFields = [];
    const updateValues = [];
    let paramIndex = 1;

    if (title !== undefined) {
      updateFields.push(`title = $${paramIndex}`);
      updateValues.push(title);
      paramIndex++;
    }
    if (content !== undefined) {
      updateFields.push(`content = $${paramIndex}`);
      updateValues.push(content);
      paramIndex++;
    }
    if (summary !== undefined) {
      updateFields.push(`summary = $${paramIndex}`);
      updateValues.push(summary);
      paramIndex++;
    }
    if (category_id !== undefined) {
      updateFields.push(`category_id = $${paramIndex}`);
      updateValues.push(category_id);
      paramIndex++;
    }
    if (status !== undefined) {
      updateFields.push(`status = $${paramIndex}`);
      updateValues.push(status);
      paramIndex++;
      
      // Set published_at when publishing
      if (status === 'published' && article.status !== 'published') {
        updateFields.push(`published_at = $${paramIndex}`);
        updateValues.push(new Date());
        paramIndex++;
      }
    }
    if (tags !== undefined) {
      updateFields.push(`tags = $${paramIndex}`);
      updateValues.push(tags);
      paramIndex++;
    }

    updateFields.push(`updated_at = $${paramIndex}`);
    updateValues.push(new Date());
    paramIndex++;

    updateFields.push(`version = version + 1`);

    updateValues.push(id, req.tenantId);

    const result = await pool.query(`
      UPDATE kb_articles 
      SET ${updateFields.join(', ')}
      WHERE id = $${paramIndex} AND tenant_id = $${paramIndex + 1}
      RETURNING *
    `, updateValues);

    res.json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('KB: Error updating article:', error);
    if (sendDbError(res, error)) return;
    res.status(500).json({
      success: false,
      error: 'Failed to update article'
    });
  }
});

// DELETE /api/kb/articles/:id - Delete article
app.delete('/api/kb/articles/:id', authenticateToken, requireStaff, ensureTenantAccess, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if article exists and user has permission
    const existing = await pool.query(`
      SELECT * FROM kb_articles 
      WHERE id = $1 AND tenant_id = $2
    `, [id, req.tenantId]);

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Article not found'
      });
    }

    const article = existing.rows[0];
    const userRole = req.user.role || req.user.user_role;
    
    // Check permissions
    if (article.author_id !== req.user.userId && !['admin', 'tenant_admin', 'global_admin'].includes(userRole)) {
      return res.status(403).json({
        success: false,
        error: 'You can only delete your own articles'
      });
    }

    await pool.query(`
      DELETE FROM kb_articles 
      WHERE id = $1 AND tenant_id = $2
    `, [id, req.tenantId]);

    res.json({
      success: true,
      message: 'Article deleted successfully'
    });

  } catch (error) {
    console.error('KB: Error deleting article:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete article'
    });
  }
});

// GET /api/kb/categories - Get categories
// A new organization has no categories and the editor cannot save an article without one, so the first read
// creates a small starter set (an administrator can add or change categories afterwards).
const STARTER_KB_CATEGORIES = [
  ['General', '#64748b'], ['Getting started', '#3b82f6'], ['How-to guides', '#10b981'], ['Troubleshooting', '#f59e0b'], ['Billing and accounts', '#8b5cf6']
];
app.get('/api/kb/categories', authenticateToken, ensureTenantAccess, async (req, res) => {
  try {
    const existing = await pool.query('SELECT 1 FROM kb_categories WHERE tenant_id = $1 LIMIT 1', [req.tenantId]);
    if (existing.rows.length === 0) {
      for (let i = 0; i < STARTER_KB_CATEGORIES.length; i += 1) {
        await pool.query(
          'INSERT INTO kb_categories (tenant_id, name, color, sort_order) VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, name) DO NOTHING',
          [req.tenantId, STARTER_KB_CATEGORIES[i][0], STARTER_KB_CATEGORIES[i][1], i]
        );
      }
    }
    const result = await pool.query(`
      SELECT 
        c.*,
        COUNT(a.id) as article_count
      FROM kb_categories c
      LEFT JOIN kb_articles a ON c.id = a.category_id AND a.status = 'published'
      WHERE c.tenant_id = $1 AND c.is_active = true
      GROUP BY c.id
      ORDER BY c.sort_order, c.name
    `, [req.tenantId]);

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    console.error('KB: Error fetching categories:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch categories'
    });
  }
});

// POST /api/kb/categories - Create category
app.post('/api/kb/categories', authenticateToken, requireAdmin, ensureTenantAccess, async (req, res) => {
  try {
    const input = parseBody(req, res, categorySchema);
    if (!input) return;
    const { name, description = null, parent_id = null, icon = null, color = null, sort_order = 0 } = input;
    if (parent_id && !(await categoryInTenant(parent_id, req.tenantId))) {
      return badRequest(res, 'Choose a parent category from your own knowledge base.', 'parent_id');
    }

    const result = await pool.query(`
      INSERT INTO kb_categories (
        tenant_id, name, description, parent_id, icon, color, sort_order
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `, [req.tenantId, name, description, parent_id, icon, color, sort_order]);

    res.status(201).json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    console.error('KB: Error creating category:', error);
    if (error.code === '23505') { // Unique constraint violation
      res.status(409).json({
        success: false,
        error: 'Category name already exists'
      });
    } else if (sendDbError(res, error)) {
      // answered with a plain 400
    } else {
      res.status(500).json({
        success: false,
        error: 'Failed to create category'
      });
    }
  }
});

// GET /api/kb/analytics - Get KB analytics
app.get('/api/kb/analytics', authenticateToken, requireStaff, ensureTenantAccess, async (req, res) => {
  try {
    // Basic stats
    const statsResult = await pool.query(`
      SELECT 
        COUNT(*) as total_articles,
        COUNT(CASE WHEN status = 'published' THEN 1 END) as published_articles,
        COUNT(CASE WHEN status = 'draft' THEN 1 END) as draft_articles,
        SUM(view_count) as total_views,
        SUM(helpful_count) as total_helpful
      FROM kb_articles
      WHERE tenant_id = $1
    `, [req.tenantId]);

    // Most viewed articles
    const topArticlesResult = await pool.query(`
      SELECT id, title, view_count, helpful_count
      FROM kb_articles
      WHERE tenant_id = $1 AND status = 'published'
      ORDER BY view_count DESC
      LIMIT 10
    `, [req.tenantId]);

    res.json({
      success: true,
      data: {
        ...statsResult.rows[0],
        most_viewed_articles: topArticlesResult.rows,
        recent_activity: [] // Could be enhanced with activity tracking
      }
    });

  } catch (error) {
    console.error('KB: Error fetching analytics:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch analytics'
    });
  }
});

// Error handling middleware
uuidParams(app, 'id'); // a malformed id is a 404, not a database error
watchPool(pool);
app.use(createErrorHandler({ service: 'kb' }));

const PORT = process.env.PORT || process.env.KB_SERVICE_PORT || 3008;

app.listen(PORT, () => {
  console.log(`📚 Knowledge Base Service running on port ${PORT}`);
});

export default app;