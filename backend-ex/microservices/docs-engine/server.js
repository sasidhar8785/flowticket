const express = require('express');
const fs = require('fs').promises;
const path = require('path');
const { Pool } = require('pg');
const chokidar = require('chokidar');
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const { authenticateToken } = require('../shared/authMiddleware.cjs');
const { guardFor } = require('../../shared/service-permissions.cjs');
const docsLibrary = require('./docs-library.cjs');
const { createTenantDocumentRoutes } = require('./tenant-documents.cjs');
const { createErrorHandler } = require('../../shared/validate.js');

const app = express();
const PORT = process.env.PORT || 3015;

// Database connection
const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD ?? 'flowticket123',
  port: parseInt(process.env.DB_PORT || '5434', 10),
});
require('../../shared/business-metrics.cjs').instrumentPool(pool); // pool size and query timing for Prometheus

app.use(express.json());

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'docs-engine');
app.use(metricsMiddleware);

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): everything but /health is admin only
// (these endpoints used to be open to anybody who could reach the port).
app.use(guardFor('docs-engine', { authenticate: authenticateToken }));

// Documentation engine to monitor code changes and auto-update docs
class DocumentationEngine {
  constructor() {
    // Repo root = two levels above backend-ex/microservices/docs-engine. Override with DOCS_WATCH_PATHS (comma separated).
    const repoRoot = path.resolve(__dirname, '..', '..', '..');
    this.watchPaths = process.env.DOCS_WATCH_PATHS
      ? process.env.DOCS_WATCH_PATHS.split(',').map((p) => p.trim()).filter(Boolean)
      : [path.join(repoRoot, 'src'), path.join(repoRoot, 'backend-ex', 'microservices')];
    this.documentationPaths = {
      user: process.env.DOCS_USER_GUIDE_PATH || path.join(repoRoot, 'docs', 'guides', 'ENTERPRISE_USER_GUIDE.md'),
      developer: process.env.DOCS_DEVELOPER_GUIDE_PATH || path.join(repoRoot, 'docs', 'DEVELOPMENT.md')
    };
    this.featureMap = new Map();
    this.initializeFeatureMap();
    // Watching rewrites the guides whenever source files change, which dirties the working tree on every save.
    // It is opt-in: set DOCS_AUTO_UPDATE=true to enable it. Reading the docs library never needs it.
    if (process.env.DOCS_AUTO_UPDATE === 'true') this.startWatching();
    else console.log('DOCS-ENGINE: Auto-update watchers are off (set DOCS_AUTO_UPDATE=true to enable)');
  }

  initializeFeatureMap() {
    // Map code patterns to documentation sections
    this.featureMap.set('workflow', {
      patterns: ['workflow', 'trigger', 'action', 'condition'],
      userSection: 'Workflow Management',
      developerSection: 'Workflow API Reference'
    });
    this.featureMap.set('tickets', {
      patterns: ['ticket', 'priority', 'status', 'assignment'],
      userSection: 'Ticket Management',
      developerSection: 'Ticket API Reference'
    });
    this.featureMap.set('cmdb', {
      patterns: ['cmdb', 'configuration', 'asset', 'relationship'],
      userSection: 'CMDB Management',
      developerSection: 'CMDB API Reference'
    });
    this.featureMap.set('auth', {
      patterns: ['auth', 'login', 'jwt', 'oauth', 'permission'],
      userSection: 'Authentication & Access',
      developerSection: 'Authentication API'
    });
    this.featureMap.set('integrations', {
      patterns: ['integration', 'webhook', 'api', 'external'],
      userSection: 'Third-Party Integrations',
      developerSection: 'Integration API Reference'
    });
    this.featureMap.set('customfields', {
      patterns: ['custom_field', 'field_template', 'field_type'],
      userSection: 'Custom Fields',
      developerSection: 'Custom Fields API'
    });
    this.featureMap.set('reports', {
      patterns: ['report', 'analytics', 'dashboard', 'metrics'],
      userSection: 'Reports & Analytics',
      developerSection: 'Reports API Reference'
    });
  }

  startWatching() {
    console.log('DOCS-ENGINE: Starting file system watchers...');
    
    this.watchPaths.forEach(watchPath => {
      const watcher = chokidar.watch(watchPath, {
        persistent: true,
        ignoreInitial: true,
        ignored: ['**/node_modules/**', '**/logs/**', '**/.git/**']
      });

      watcher
        .on('change', (filePath) => this.handleFileChange(filePath))
        .on('add', (filePath) => this.handleFileAdd(filePath))
        .on('unlink', (filePath) => this.handleFileDelete(filePath))
        .on('error', error => console.error('DOCS-ENGINE: Watcher error:', error));
    });

    console.log('DOCS-ENGINE: File watchers initialized');
  }

  async handleFileChange(filePath) {
    console.log(`DOCS-ENGINE: File changed: ${filePath}`);
    await this.analyzeAndUpdateDocs(filePath, 'modified');
  }

  async handleFileAdd(filePath) {
    console.log(`DOCS-ENGINE: File added: ${filePath}`);
    await this.analyzeAndUpdateDocs(filePath, 'added');
  }

  async handleFileDelete(filePath) {
    console.log(`DOCS-ENGINE: File deleted: ${filePath}`);
    await this.analyzeAndUpdateDocs(filePath, 'deleted');
  }

  async analyzeAndUpdateDocs(filePath, changeType) {
    try {
      // Skip non-relevant files
      if (!this.isRelevantFile(filePath)) return;

      const fileContent = changeType !== 'deleted' ? 
        await fs.readFile(filePath, 'utf8').catch(() => '') : '';
      
      const detectedFeatures = this.detectFeatures(filePath, fileContent);
      
      if (detectedFeatures.length > 0) {
        console.log(`DOCS-ENGINE: Detected features: ${detectedFeatures.join(', ')}`);
        await this.updateDocumentation(detectedFeatures, filePath, changeType);
        await this.logDocumentationChange(filePath, changeType, detectedFeatures);
      }
    } catch (error) {
      console.error('DOCS-ENGINE: Error analyzing file:', error);
    }
  }

  isRelevantFile(filePath) {
    const relevantExtensions = ['.js', '.jsx', '.ts', '.tsx', '.json', '.sql'];
    const ext = path.extname(filePath);
    return relevantExtensions.includes(ext) && 
           !filePath.includes('node_modules') && 
           !filePath.includes('.git') && 
           !filePath.includes('logs');
  }

  detectFeatures(filePath, content) {
    const detectedFeatures = [];
    
    // Analyze file path for feature hints
    const pathFeatures = this.analyzeFilePath(filePath);
    detectedFeatures.push(...pathFeatures);

    // Analyze content for feature patterns
    const contentFeatures = this.analyzeContent(content);
    detectedFeatures.push(...contentFeatures);

    return [...new Set(detectedFeatures)]; // Remove duplicates
  }

  analyzeFilePath(filePath) {
    const features = [];
    const lowerPath = filePath.toLowerCase();
    
    this.featureMap.forEach((config, feature) => {
      config.patterns.forEach(pattern => {
        if (lowerPath.includes(pattern)) {
          features.push(feature);
        }
      });
    });

    return features;
  }

  analyzeContent(content) {
    const features = [];
    const lowerContent = content.toLowerCase();
    
    this.featureMap.forEach((config, feature) => {
      config.patterns.forEach(pattern => {
        if (lowerContent.includes(pattern)) {
          features.push(feature);
        }
      });
    });

    // Detect API endpoints
    const apiRegex = /app\.(get|post|put|delete|patch)\s*\(\s*['"`]([^'"`]+)['"`]/g;
    let match;
    while ((match = apiRegex.exec(content)) !== null) {
      const endpoint = match[2];
      if (endpoint.includes('workflow')) features.push('workflow');
      if (endpoint.includes('ticket')) features.push('tickets');
      if (endpoint.includes('cmdb')) features.push('cmdb');
      if (endpoint.includes('auth')) features.push('auth');
      if (endpoint.includes('integration')) features.push('integrations');
      if (endpoint.includes('custom')) features.push('customfields');
      if (endpoint.includes('report')) features.push('reports');
    }

    // Detect database schema changes
    if (content.includes('CREATE TABLE') || content.includes('ALTER TABLE')) {
      const tables = content.match(/(?:CREATE|ALTER)\s+TABLE\s+(\w+)/gi);
      if (tables) {
        tables.forEach(table => {
          const tableName = table.split(' ').pop().toLowerCase();
          if (tableName.includes('workflow')) features.push('workflow');
          if (tableName.includes('ticket')) features.push('tickets');
          if (tableName.includes('cmdb')) features.push('cmdb');
          if (tableName.includes('user') || tableName.includes('auth')) features.push('auth');
          if (tableName.includes('integration')) features.push('integrations');
          if (tableName.includes('custom') || tableName.includes('field')) features.push('customfields');
          if (tableName.includes('report')) features.push('reports');
        });
      }
    }

    return [...new Set(features)];
  }

  async updateDocumentation(features, filePath, changeType) {
    const updatePromises = [];

    // Update user documentation
    updatePromises.push(this.updateUserDocumentation(features, filePath, changeType));
    
    // Update developer documentation
    updatePromises.push(this.updateDeveloperDocumentation(features, filePath, changeType));

    await Promise.all(updatePromises);
  }

  async updateUserDocumentation(features, filePath, changeType) {
    try {
      const userDoc = await fs.readFile(this.documentationPaths.user, 'utf8');
      let updatedDoc = userDoc;
      let hasChanges = false;

      for (const feature of features) {
        const config = this.featureMap.get(feature);
        if (config) {
          const sectionUpdate = await this.generateUserSectionUpdate(feature, filePath, changeType);
          if (sectionUpdate) {
            updatedDoc = this.updateDocumentationSection(
              updatedDoc, 
              config.userSection, 
              sectionUpdate
            );
            hasChanges = true;
          }
        }
      }

      if (hasChanges) {
        // Add timestamp and change log
        const timestamp = new Date().toISOString();
        const changeLog = `\n\n---\n**Last Updated**: ${timestamp}  \n**Auto-Updated**: Features modified in ${path.basename(filePath)} (${changeType})\n`;
        updatedDoc = updatedDoc.replace(/\n\n---\n\*\*Last Updated\*\*:.*$/s, '') + changeLog;
        
        await fs.writeFile(this.documentationPaths.user, updatedDoc);
        console.log(`DOCS-ENGINE: Updated user documentation for features: ${features.join(', ')}`);
      }
    } catch (error) {
      console.error('DOCS-ENGINE: Error updating user documentation:', error);
    }
  }

  async updateDeveloperDocumentation(features, filePath, changeType) {
    try {
      const devDoc = await fs.readFile(this.documentationPaths.developer, 'utf8');
      let updatedDoc = devDoc;
      let hasChanges = false;

      for (const feature of features) {
        const config = this.featureMap.get(feature);
        if (config) {
          const sectionUpdate = await this.generateDeveloperSectionUpdate(feature, filePath, changeType);
          if (sectionUpdate) {
            updatedDoc = this.updateDocumentationSection(
              updatedDoc, 
              config.developerSection, 
              sectionUpdate
            );
            hasChanges = true;
          }
        }
      }

      if (hasChanges) {
        // Add timestamp and change log
        const timestamp = new Date().toISOString();
        const changeLog = `\n\n---\n**Last Updated**: ${timestamp}  \n**Auto-Updated**: API changes detected in ${path.basename(filePath)} (${changeType})\n`;
        updatedDoc = updatedDoc.replace(/\n\n---\n\*\*Last Updated\*\*:.*$/s, '') + changeLog;
        
        await fs.writeFile(this.documentationPaths.developer, updatedDoc);
        console.log(`DOCS-ENGINE: Updated developer documentation for features: ${features.join(', ')}`);
      }
    } catch (error) {
      console.error('DOCS-ENGINE: Error updating developer documentation:', error);
    }
  }

  async generateUserSectionUpdate(feature, filePath, changeType) {
    // Generate contextual updates based on the feature and change type
    const updates = {
      workflow: {
        added: "✅ **New Workflow Features Added** - Enhanced workflow capabilities have been added to the system.",
        modified: "🔄 **Workflow Features Updated** - Workflow functionality has been improved with latest changes.",
        deleted: "⚠️ **Workflow Features Removed** - Some workflow components have been deprecated."
      },
      tickets: {
        added: "✅ **New Ticket Features** - Additional ticket management capabilities are now available.",
        modified: "🔄 **Ticket System Updated** - Ticket management features have been enhanced.",
        deleted: "⚠️ **Ticket Features Deprecated** - Some ticket functionality has been removed."
      },
      cmdb: {
        added: "✅ **CMDB Enhancements** - New configuration management features added.",
        modified: "🔄 **CMDB System Updated** - Configuration management capabilities improved.",
        deleted: "⚠️ **CMDB Features Removed** - Some CMDB functionality has been deprecated."
      },
      auth: {
        added: "🔐 **Security Features Added** - New authentication and authorization capabilities.",
        modified: "🔄 **Security System Updated** - Authentication system has been enhanced.",
        deleted: "⚠️ **Security Features Changed** - Some authentication methods have been updated."
      },
      integrations: {
        added: "🔗 **New Integrations Available** - Additional third-party integration options added.",
        modified: "🔄 **Integration Updates** - Integration capabilities have been improved.",
        deleted: "⚠️ **Integration Changes** - Some integration options have been modified."
      },
      customfields: {
        added: "⚙️ **Custom Field Enhancements** - New custom field types and options available.",
        modified: "🔄 **Custom Fields Updated** - Custom field functionality has been improved.",
        deleted: "⚠️ **Custom Field Changes** - Some custom field options have been modified."
      },
      reports: {
        added: "📊 **New Report Features** - Additional reporting and analytics capabilities added.",
        modified: "🔄 **Reporting Updated** - Report generation and analytics have been enhanced.",
        deleted: "⚠️ **Report Changes** - Some reporting features have been modified."
      }
    };

    return updates[feature] && updates[feature][changeType] || null;
  }

  async generateDeveloperSectionUpdate(feature, filePath, changeType) {
    // Generate API documentation updates
    const timestamp = new Date().toISOString();
    
    if (changeType === 'added') {
      return `\n**${timestamp}**: New ${feature} API endpoints added in ${path.basename(filePath)}`;
    } else if (changeType === 'modified') {
      return `\n**${timestamp}**: ${feature} API modified in ${path.basename(filePath)} - Review for breaking changes`;
    } else if (changeType === 'deleted') {
      return `\n**${timestamp}**: ${feature} API components removed from ${path.basename(filePath)} - Check for deprecated endpoints`;
    }

    return null;
  }

  updateDocumentationSection(docContent, sectionName, update) {
    // Find the section and add the update
    const sectionRegex = new RegExp(`(## ${sectionName}[\\s\\S]*?)(?=## |$)`, 'i');
    const match = docContent.match(sectionRegex);
    
    if (match) {
      const updatedSection = match[1] + '\n' + update;
      return docContent.replace(sectionRegex, updatedSection);
    } else {
      // Section not found, add at the end
      return docContent + `\n\n## ${sectionName}\n${update}`;
    }
  }

  async logDocumentationChange(filePath, changeType, features) {
    try {
      await pool.query(`
        INSERT INTO documentation_changes 
        (file_path, change_type, features_affected, created_at)
        VALUES ($1, $2, $3, NOW())
      `, [filePath, changeType, JSON.stringify(features)]);
    } catch (error) {
      console.error('DOCS-ENGINE: Error logging documentation change:', error);
    }
  }
}

// API endpoints
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    service: 'docs-engine',
    timestamp: new Date().toISOString()
  });
});

// Documents generated by workflows (POST /internal/documents with the service key; staff read them under /api/docs/tenant-documents)
app.use(createTenantDocumentRoutes({ pool, authenticate: authenticateToken }));

app.get('/api/docs/status', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        COUNT(*) as total_changes,
        COUNT(CASE WHEN created_at > NOW() - INTERVAL '24 hours' THEN 1 END) as changes_today
      FROM documentation_changes
    `);
    
    res.json({
      documentation_status: 'active',
      total_changes: parseInt(result.rows[0].total_changes),
      changes_today: parseInt(result.rows[0].changes_today),
      last_update: new Date().toISOString()
    });
  } catch (error) {
    console.error('DOCS-ENGINE: Error getting status:', error);
    res.status(500).json({ error: 'Failed to get documentation status' });
  }
});

app.get('/api/docs/changes', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const result = await pool.query(`
      SELECT file_path, change_type, features_affected, created_at
      FROM documentation_changes
      ORDER BY created_at DESC
      LIMIT $1
    `, [limit]);
    
    res.json(result.rows);
  } catch (error) {
    console.error('DOCS-ENGINE: Error getting changes:', error);
    res.status(500).json({ error: 'Failed to get documentation changes' });
  }
});

// Documentation library: every signed-in member reads the guides their role allows (see docs-library.cjs).
app.get('/api/docs/library', (req, res) => {
  try {
    res.json({ success: true, data: docsLibrary.listLibrary(req.user) });
  } catch (error) {
    console.error('DOCS-ENGINE: Error listing library:', error);
    res.status(500).json({ success: false, error: 'Failed to load the documentation library' });
  }
});

app.get('/api/docs/library/:category/:slug', (req, res) => {
  try {
    const doc = docsLibrary.getDocument(req.user, req.params.category, req.params.slug);
    if (!doc) return res.status(404).json({ success: false, error: 'Document not found' });
    if (doc.forbidden) return res.status(403).json({ success: false, error: 'You do not have access to this document' });
    return res.json({ success: true, data: doc });
  } catch (error) {
    console.error('DOCS-ENGINE: Error reading document:', error);
    return res.status(500).json({ success: false, error: 'Failed to read the document' });
  }
});

app.get('/api/docs/search', (req, res) => {
  try {
    const q = String(req.query.q || '').slice(0, 200);
    res.json({ success: true, data: { query: q, results: docsLibrary.search(req.user, q) } });
  } catch (error) {
    console.error('DOCS-ENGINE: Error searching docs:', error);
    res.status(500).json({ success: false, error: 'Failed to search the documentation' });
  }
});

app.post('/api/docs/trigger-update', async (req, res) => {
  try {
    const { feature, reason } = req.body;
    if (typeof feature !== 'string' || !feature.trim() || feature.length > 200 || (reason !== undefined && (typeof reason !== 'string' || reason.length > 500))) {
      return res.status(400).json({ success: false, error: 'Name the feature to document (up to 200 characters).', field: 'feature' });
    }
    
    // Manually trigger documentation update
    const engine = documentationEngine || (documentationEngine = new DocumentationEngine());
    await engine.updateDocumentation([feature], 'manual-trigger', 'manual');
    
    res.json({ 
      success: true, 
      message: `Documentation updated for ${feature}`,
      reason
    });
  } catch (error) {
    console.error('DOCS-ENGINE: Error triggering update:', error);
    res.status(500).json({ error: 'Failed to trigger documentation update' });
  }
});

// Initialize documentation engine
let documentationEngine;

// Database initialization
async function initializeDatabase() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS documentation_changes (
        id SERIAL PRIMARY KEY,
        file_path TEXT NOT NULL,
        change_type TEXT NOT NULL,
        features_affected JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    
    console.log('DOCS-ENGINE: Database initialized');
  } catch (error) {
    console.error('DOCS-ENGINE: Database initialization error:', error);
  }
}

// Start server
// Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
app.use(createErrorHandler({ service: 'docs-engine' }));

app.listen(PORT, async () => {
  console.log(`DOCS-ENGINE: Documentation engine running on port ${PORT}`);
  
  await initializeDatabase();
  
  // Initialize the documentation engine
  documentationEngine = new DocumentationEngine();
  
  console.log('DOCS-ENGINE: Auto-documentation system active');
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('DOCS-ENGINE: Shutting down gracefully...');
  process.exit(0);
});

module.exports = app;