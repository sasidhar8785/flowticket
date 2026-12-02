/**
 * Day 2: Advanced Features Testing
 * Tests: CMDB, Knowledge Base, Search Service, Analytics, Configuration
 */

import axios from 'axios';
import { performance } from 'perf_hooks';

// Configuration
const BASE_URL = process.env.BASE_URL || 'http://localhost:3080';
const TENANT_ID = process.env.TENANT_ID || '10000000-0000-0000-0000-000000000001';

// Test results
const results = {
  total: 0,
  passed: 0,
  failed: 0,
  skipped: 0,
  bugs: [],
  tests: []
};

// Colors for console output
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m'
};

// Helper functions
const log = (message, color = 'reset') => {
  console.log(`${colors[color]}${message}${colors.reset}`);
};

const logTest = (testName) => {
  log(`\n[TEST] ${testName}`, 'blue');
};

const logPass = (message) => {
  log(`  ✅ ${message}`, 'green');
  results.passed++;
};

const logFail = (message, error) => {
  log(`  ❌ ${message}`, 'red');
  if (error) log(`     Error: ${error.message}`, 'red');
  results.failed++;
};

const logSkip = (message) => {
  log(`  ⏭️  ${message}`, 'yellow');
  results.skipped++;
};

const recordBug = (severity, title, description, service) => {
  const bugId = `BUG-${results.bugs.length + 1}`.padStart(7, '0');
  results.bugs.push({
    id: bugId,
    severity,
    title,
    description,
    service,
    status: 'Open',
    reportedAt: new Date().toISOString()
  });
  log(`     🐛 ${bugId}: ${title} [${severity}]`, 'red');
  return bugId;
};

// API client
let authToken = null;
let testUser = null;

const api = axios.create({
  baseURL: BASE_URL,
  headers: {
    'Content-Type': 'application/json',
    'x-tenant-id': TENANT_ID
  }
});

// Add auth interceptor
api.interceptors.request.use((config) => {
  if (authToken && !config.url.includes('/auth/login')) {
    config.headers.Authorization = `Bearer ${authToken}`;
  }
  return config;
});

/**
 * Authentication Setup
 */
async function authenticateForTesting() {
  log('\n' + '='.repeat(60), 'cyan');
  log('AUTHENTICATION SETUP', 'cyan');
  log('='.repeat(60), 'cyan');

  try {
    const response = await api.post('/api/auth/login', {
      email: 'admin@flowticket.com',
      password: 'admin123'
    });

    if (response.data.success && response.data.data) {
      const { accessToken, user } = response.data.data;
      if (accessToken && user) {
        authToken = accessToken;
        testUser = user;
        log(`✅ Authenticated as: ${testUser.name} (${testUser.email})`, 'green');
        log(`✅ Role: ${testUser.role}`, 'green');
        return true;
      }
    }
    throw new Error('Authentication failed');
  } catch (error) {
    log(`❌ Authentication failed: ${error.message}`, 'red');
    return false;
  }
}

/**
 * Test Suite 1: CMDB Service (Configuration Management Database)
 */
async function testCMDBService() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 1: CMDB SERVICE (Port 3012)', 'blue');
  log('='.repeat(60), 'blue');

  let testAssetId = null;

  // TC-020: List configuration items
  logTest('TC-020: List configuration items');
  results.total++;
  try {
    const response = await api.get('/api/cmdb/items');
    
    const items = response.data.success ? response.data.data : response.data;
    
    if (Array.isArray(items) || (items && Array.isArray(items.items))) {
      const itemsList = Array.isArray(items) ? items : items.items;
      logPass(`Successfully retrieved ${itemsList.length} configuration items`);
      
      if (itemsList.length > 0) {
        logPass(`Sample item: ${itemsList[0].name} (${itemsList[0].type})`);
      }
    } else {
      logFail('CMDB list response invalid format');
      recordBug('P1', 'Invalid CMDB list response', 'Expected array of configuration items', 'CMDB Service');
    }
  } catch (error) {
    logFail('Failed to list configuration items', error);
    recordBug('P1', 'Cannot list CMDB items', error.message, 'CMDB Service');
  }

  // TC-021: Create configuration item
  logTest('TC-021: Create configuration item');
  results.total++;
  try {
    const response = await api.post('/api/cmdb/items', {
      name: `QA-Test-Server-${Date.now()}`,
      type: 'server',
      status: 'active',
      location: 'Data Center 1',
      description: 'QA test server created by automated testing',
      attributes: {
        cpu: '8 cores',
        memory: '32GB',
        storage: '1TB SSD'
      }
    });

    const item = response.data.success ? response.data.data : response.data;
    
    if (item && item.id) {
      testAssetId = item.id;
      logPass(`Configuration item created with ID: ${testAssetId}`);
      logPass(`Name: ${item.name}`);
      logPass(`Type: ${item.type}`);
      logPass(`Status: ${item.status}`);
    } else {
      logFail('CMDB create response missing ID');
      recordBug('P1', 'CMDB create response incomplete', 'Missing item ID', 'CMDB Service');
    }
  } catch (error) {
    logFail('Failed to create configuration item', error);
    recordBug('P0', 'Cannot create CMDB items', error.message, 'CMDB Service');
  }

  // TC-022: Get configuration item by ID
  logTest('TC-022: Get configuration item by ID');
  results.total++;
  if (testAssetId) {
    try {
      const response = await api.get(`/api/cmdb/items/${testAssetId}`);
      const item = response.data.success ? response.data.data : response.data;
      
      if (item && item.id === testAssetId) {
        logPass(`Successfully retrieved configuration item ${testAssetId}`);
        logPass(`Name: ${item.name}`);
        logPass(`Type: ${item.type}`);
      } else {
        logFail('Get CMDB item returned wrong data');
        recordBug('P1', 'Get CMDB item returns wrong data', 'Item ID mismatch', 'CMDB Service');
      }
    } catch (error) {
      logFail('Failed to get configuration item', error);
      recordBug('P1', 'Cannot get CMDB item by ID', error.message, 'CMDB Service');
    }
  } else {
    logSkip('No test asset ID available');
  }

  // TC-023: Update configuration item
  logTest('TC-023: Update configuration item');
  results.total++;
  if (testAssetId) {
    try {
      const response = await api.put(`/api/cmdb/items/${testAssetId}`, {
        status: 'maintenance',
        description: 'Updated by QA testing - now in maintenance mode',
        attributes: {
          cpu: '8 cores',
          memory: '64GB', // Updated
          storage: '2TB SSD' // Updated
        }
      });

      const item = response.data.success ? response.data.data : response.data;
      
      if (item) {
        logPass('Configuration item updated successfully');
        logPass(`New status: ${item.status}`);
        logPass(`New description: ${item.description}`);
      } else {
        logFail('Update CMDB item response invalid');
        recordBug('P2', 'Update CMDB item response missing', 'PUT should return updated item', 'CMDB Service');
      }
    } catch (error) {
      logFail('Failed to update configuration item', error);
      recordBug('P1', 'Cannot update CMDB items', error.message, 'CMDB Service');
    }
  } else {
    logSkip('No test asset ID available');
  }

  // TC-024: Search configuration items
  logTest('TC-024: Search configuration items');
  results.total++;
  try {
    const response = await api.get('/api/cmdb/items', {
      params: { search: 'server', limit: 10 }
    });

    const result = response.data.success ? response.data.data : response.data;
    const items = Array.isArray(result) ? result : result.items;

    if (Array.isArray(items)) {
      logPass(`Search returned ${items.length} configuration items`);
      
      if (items.length > 0) {
        const hasSearchTerm = items.some(item => 
          item.name.toLowerCase().includes('server') || 
          item.type.toLowerCase().includes('server')
        );
        
        if (hasSearchTerm) {
          logPass('Search results contain search term');
        } else {
          logFail('Search results do not contain search term');
          recordBug('P2', 'CMDB search not working correctly', 'Results don\'t match search query', 'CMDB Service');
        }
      } else {
        log('     ℹ️  No search results found', 'yellow');
      }
    } else {
      logFail('Search response invalid format');
    }
  } catch (error) {
    logFail('Failed to search configuration items', error);
    recordBug('P2', 'Cannot search CMDB items', error.message, 'CMDB Service');
  }

  // TC-025: Create relationship between items
  logTest('TC-025: Create relationship between configuration items');
  results.total++;
  if (testAssetId) {
    try {
      // First, try to find an existing item to relate to
      const listResponse = await api.get('/api/cmdb/items', { params: { limit: 5 } });
      const allItems = listResponse.data.success ? listResponse.data.data : listResponse.data;
      const itemsList = Array.isArray(allItems) ? allItems : allItems.items;
      
      if (itemsList && itemsList.length > 1) {
        const relatedItem = itemsList.find(item => item.id !== testAssetId);
        
        if (relatedItem) {
          const response = await api.post('/api/cmdb/relationships', {
            from_item_id: testAssetId,
            to_item_id: relatedItem.id,
            relationship_type: 'depends_on',
            description: 'QA test relationship'
          });

          if (response.data.success) {
            logPass(`Relationship created: ${testAssetId} depends_on ${relatedItem.id}`);
          } else {
            logFail('Relationship creation failed');
            recordBug('P2', 'Cannot create CMDB relationships', 'Relationship creation failed', 'CMDB Service');
          }
        } else {
          logSkip('No suitable item found for relationship');
        }
      } else {
        logSkip('Not enough items to create relationships');
      }
    } catch (error) {
      logFail('Failed to create relationship', error);
      recordBug('P2', 'CMDB relationships not working', error.message, 'CMDB Service');
    }
  } else {
    logSkip('No test asset ID available');
  }

  // TC-026: Delete configuration item (cleanup)
  logTest('TC-026: Delete configuration item');
  results.total++;
  if (testAssetId) {
    try {
      await api.delete(`/api/cmdb/items/${testAssetId}`);
      logPass(`Configuration item ${testAssetId} deleted successfully`);
      
      // Verify deletion
      try {
        await api.get(`/api/cmdb/items/${testAssetId}`);
        logFail('Deleted configuration item still accessible!');
        recordBug('P1', 'Delete CMDB item not working', 'Item still exists after delete', 'CMDB Service');
      } catch (error) {
        if (error.response && error.response.status === 404) {
          logPass('Configuration item correctly not found after deletion (404)');
        } else {
          log(`     ℹ️  Unexpected error verifying deletion: ${error.message}`, 'yellow');
        }
      }
    } catch (error) {
      logFail('Failed to delete configuration item', error);
      recordBug('P2', 'Cannot delete CMDB items', error.message, 'CMDB Service');
    }
  } else {
    logSkip('No test asset ID available');
  }
}

/**
 * Test Suite 2: Knowledge Base Service
 */
async function testKnowledgeBaseService() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 2: KNOWLEDGE BASE SERVICE (Port 3008)', 'blue');
  log('='.repeat(60), 'blue');

  let testArticleId = null;

  // TC-027: List knowledge base articles
  logTest('TC-027: List knowledge base articles');
  results.total++;
  try {
    const response = await api.get('/api/kb/articles');
    
    const result = response.data.success ? response.data.data : response.data;
    
    if (Array.isArray(result) || (result && Array.isArray(result.articles))) {
      const articles = Array.isArray(result) ? result : result.articles;
      logPass(`Successfully retrieved ${articles.length} KB articles`);
      
      if (articles.length > 0) {
        logPass(`Sample article: ${articles[0].title}`);
      }
    } else {
      logFail('KB list response invalid format');
      recordBug('P1', 'Invalid KB list response', 'Expected array of articles', 'Knowledge Base Service');
    }
  } catch (error) {
    logFail('Failed to list KB articles', error);
    recordBug('P1', 'Cannot list KB articles', error.message, 'Knowledge Base Service');
  }

  // TC-028: Create knowledge base article
  logTest('TC-028: Create knowledge base article');
  results.total++;
  try {
    const response = await api.post('/api/kb/articles', {
      title: `QA Test Article - ${Date.now()}`,
      content: 'This is a comprehensive test article created by the QA automation suite. It contains detailed information about testing procedures and best practices.',
      category: 'Testing',
      tags: ['qa', 'testing', 'automation'],
      status: 'published'
    });

    const article = response.data.success ? response.data.data : response.data;
    
    if (article && article.id) {
      testArticleId = article.id;
      logPass(`Knowledge base article created with ID: ${testArticleId}`);
      logPass(`Title: ${article.title}`);
      logPass(`Category: ${article.category}`);
      logPass(`Status: ${article.status}`);
    } else {
      logFail('KB article create response missing ID');
      recordBug('P1', 'KB create response incomplete', 'Missing article ID', 'Knowledge Base Service');
    }
  } catch (error) {
    logFail('Failed to create KB article', error);
    recordBug('P0', 'Cannot create KB articles', error.message, 'Knowledge Base Service');
  }

  // TC-029: Get knowledge base article by ID
  logTest('TC-029: Get knowledge base article by ID');
  results.total++;
  if (testArticleId) {
    try {
      const response = await api.get(`/api/kb/articles/${testArticleId}`);
      const article = response.data.success ? response.data.data : response.data;
      
      if (article && article.id === testArticleId) {
        logPass(`Successfully retrieved KB article ${testArticleId}`);
        logPass(`Title: ${article.title}`);
        logPass(`Content length: ${article.content.length} characters`);
      } else {
        logFail('Get KB article returned wrong data');
        recordBug('P1', 'Get KB article returns wrong data', 'Article ID mismatch', 'Knowledge Base Service');
      }
    } catch (error) {
      logFail('Failed to get KB article', error);
      recordBug('P1', 'Cannot get KB article by ID', error.message, 'Knowledge Base Service');
    }
  } else {
    logSkip('No test article ID available');
  }

  // TC-030: Search knowledge base articles
  logTest('TC-030: Search knowledge base articles');
  results.total++;
  try {
    const response = await api.get('/api/kb/articles', {
      params: { search: 'test', limit: 10 }
    });

    const result = response.data.success ? response.data.data : response.data;
    const articles = Array.isArray(result) ? result : result.articles;

    if (Array.isArray(articles)) {
      logPass(`Search returned ${articles.length} KB articles`);
      
      if (articles.length > 0) {
        const hasSearchTerm = articles.some(article => 
          article.title.toLowerCase().includes('test') || 
          article.content.toLowerCase().includes('test')
        );
        
        if (hasSearchTerm) {
          logPass('Search results contain search term');
        } else {
          logFail('Search results do not contain search term');
          recordBug('P2', 'KB search not working correctly', 'Results don\'t match search query', 'Knowledge Base Service');
        }
      } else {
        log('     ℹ️  No search results found', 'yellow');
      }
    } else {
      logFail('Search response invalid format');
    }
  } catch (error) {
    logFail('Failed to search KB articles', error);
    recordBug('P2', 'Cannot search KB articles', error.message, 'Knowledge Base Service');
  }

  // TC-031: Update knowledge base article
  logTest('TC-031: Update knowledge base article');
  results.total++;
  if (testArticleId) {
    try {
      const response = await api.put(`/api/kb/articles/${testArticleId}`, {
        title: `Updated QA Test Article - ${Date.now()}`,
        content: 'This article has been updated by the QA automation suite. It now contains additional information about testing procedures.',
        category: 'Updated Testing',
        tags: ['qa', 'testing', 'automation', 'updated']
      });

      const article = response.data.success ? response.data.data : response.data;
      
      if (article) {
        logPass('Knowledge base article updated successfully');
        logPass(`New title: ${article.title}`);
        logPass(`New category: ${article.category}`);
      } else {
        logFail('Update KB article response invalid');
        recordBug('P2', 'Update KB article response missing', 'PUT should return updated article', 'Knowledge Base Service');
      }
    } catch (error) {
      logFail('Failed to update KB article', error);
      recordBug('P1', 'Cannot update KB articles', error.message, 'Knowledge Base Service');
    }
  } else {
    logSkip('No test article ID available');
  }

  // TC-032: Delete knowledge base article (cleanup)
  logTest('TC-032: Delete knowledge base article');
  results.total++;
  if (testArticleId) {
    try {
      await api.delete(`/api/kb/articles/${testArticleId}`);
      logPass(`Knowledge base article ${testArticleId} deleted successfully`);
      
      // Verify deletion
      try {
        await api.get(`/api/kb/articles/${testArticleId}`);
        logFail('Deleted KB article still accessible!');
        recordBug('P1', 'Delete KB article not working', 'Article still exists after delete', 'Knowledge Base Service');
      } catch (error) {
        if (error.response && error.response.status === 404) {
          logPass('KB article correctly not found after deletion (404)');
        } else {
          log(`     ℹ️  Unexpected error verifying deletion: ${error.message}`, 'yellow');
        }
      }
    } catch (error) {
      logFail('Failed to delete KB article', error);
      recordBug('P2', 'Cannot delete KB articles', error.message, 'Knowledge Base Service');
    }
  } else {
    logSkip('No test article ID available');
  }
}

/**
 * Test Suite 3: Search Service (MeiliSearch Integration)
 */
async function testSearchService() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 3: SEARCH SERVICE (Port 3019)', 'blue');
  log('='.repeat(60), 'blue');

  // TC-033: Search tickets via Search Service
  logTest('TC-033: Search tickets via Search Service');
  results.total++;
  try {
    const response = await api.get('/api/search', {
      params: { 
        entityType: 'tickets',
        q: 'test',
        limit: 10 
      }
    });

    const result = response.data.success ? response.data.data : response.data;
    
    if (result && typeof result === 'object') {
      const hits = result.hits || result.results || result;
      
      if (Array.isArray(hits)) {
        logPass(`Search returned ${hits.length} ticket results`);
        
        if (hits.length > 0) {
          logPass(`Sample result: ${hits[0].title || hits[0].id}`);
          
          // Check for search highlighting
          if (hits[0]._formatted || hits[0].highlight) {
            logPass('Search includes result highlighting');
          }
        }
      } else {
        logFail('Search response invalid format');
        recordBug('P1', 'Search service response invalid', 'Expected hits array', 'Search Service');
      }
    } else {
      logFail('Search response missing data');
      recordBug('P1', 'Search service response incomplete', 'Missing search results', 'Search Service');
    }
  } catch (error) {
    logFail('Failed to search tickets', error);
    recordBug('P1', 'Search service not working', error.message, 'Search Service');
  }

  // TC-034: Search with filters
  logTest('TC-034: Search with filters');
  results.total++;
  try {
    const response = await api.get('/api/search', {
      params: { 
        entityType: 'tickets',
        q: 'test',
        filter: 'status = open',
        limit: 5 
      }
    });

    const result = response.data.success ? response.data.data : response.data;
    const hits = result.hits || result.results || result;
    
    if (Array.isArray(hits)) {
      logPass(`Filtered search returned ${hits.length} results`);
      
      if (hits.length > 0) {
        const allOpen = hits.every(hit => hit.status === 'open');
        
        if (allOpen || hits.length === 0) {
          logPass('Search filter working correctly');
        } else {
          logFail('Search filter not working correctly');
          recordBug('P2', 'Search filters not working', 'Filter returns wrong results', 'Search Service');
        }
      }
    } else {
      logFail('Filtered search response invalid format');
    }
  } catch (error) {
    logFail('Failed to search with filters', error);
    recordBug('P2', 'Search filters not working', error.message, 'Search Service');
  }

  // TC-035: Search multiple entity types
  logTest('TC-035: Search across multiple entity types');
  results.total++;
  try {
    const ticketsResponse = await api.get('/api/search', {
      params: { entityType: 'tickets', q: 'test', limit: 3 }
    });
    
    const usersResponse = await api.get('/api/search', {
      params: { entityType: 'users', q: 'admin', limit: 3 }
    });

    const ticketsResult = ticketsResponse.data.success ? ticketsResponse.data.data : ticketsResponse.data;
    const usersResult = usersResponse.data.success ? usersResponse.data.data : usersResponse.data;

    const ticketHits = ticketsResult.hits || ticketsResult.results || ticketsResult;
    const userHits = usersResult.hits || usersResult.results || usersResult;

    if (Array.isArray(ticketHits) && Array.isArray(userHits)) {
      logPass(`Multi-entity search: ${ticketHits.length} tickets, ${userHits.length} users`);
      logPass('Search service supports multiple entity types');
    } else {
      logFail('Multi-entity search response invalid');
      recordBug('P2', 'Multi-entity search broken', 'Cannot search multiple types', 'Search Service');
    }
  } catch (error) {
    logFail('Failed multi-entity search', error);
    recordBug('P2', 'Multi-entity search not working', error.message, 'Search Service');
  }

  // TC-036: Search performance test
  logTest('TC-036: Search response time performance');
  results.total++;
  try {
    const start = performance.now();
    await api.get('/api/search', {
      params: { entityType: 'tickets', q: 'test', limit: 20 }
    });
    const duration = performance.now() - start;
    
    if (duration < 100) {
      logPass(`Excellent search performance: ${duration.toFixed(2)}ms (target: <100ms)`);
    } else if (duration < 200) {
      logPass(`Good search performance: ${duration.toFixed(2)}ms (target: <200ms)`);
    } else if (duration < 500) {
      log(`     ⚠️  Acceptable search performance: ${duration.toFixed(2)}ms (target: <500ms)`, 'yellow');
    } else {
      logFail(`Slow search performance: ${duration.toFixed(2)}ms (exceeds 500ms target)`);
      recordBug('P2', 'Search too slow', `Search time ${duration.toFixed(2)}ms exceeds 500ms`, 'Search Service');
    }
  } catch (error) {
    logFail('Search performance test failed', error);
  }
}

/**
 * Test Suite 4: Analytics Service
 */
async function testAnalyticsService() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 4: ANALYTICS SERVICE (Port 3003)', 'blue');
  log('='.repeat(60), 'blue');

  // TC-037: Get dashboard metrics
  logTest('TC-037: Get dashboard metrics');
  results.total++;
  try {
    const response = await api.get('/api/analytics/dashboard');
    
    const metrics = response.data.success ? response.data.data : response.data;
    
    if (metrics && typeof metrics === 'object') {
      logPass('Dashboard metrics retrieved successfully');
      
      // Check for expected metric fields
      const expectedFields = ['totalTickets', 'openTickets', 'resolvedTickets', 'avgResolutionTime'];
      const hasExpectedFields = expectedFields.some(field => 
        metrics.hasOwnProperty(field) || 
        (metrics.metrics && metrics.metrics.hasOwnProperty(field))
      );
      
      if (hasExpectedFields) {
        logPass('Dashboard contains expected metric fields');
        logPass(`Metrics available: ${Object.keys(metrics.metrics || metrics).join(', ')}`);
      } else {
        logFail('Dashboard missing expected metric fields');
        recordBug('P2', 'Dashboard metrics incomplete', 'Missing expected fields', 'Analytics Service');
      }
    } else {
      logFail('Dashboard metrics response invalid');
      recordBug('P1', 'Dashboard metrics broken', 'Invalid response format', 'Analytics Service');
    }
  } catch (error) {
    logFail('Failed to get dashboard metrics', error);
    recordBug('P1', 'Dashboard metrics not working', error.message, 'Analytics Service');
  }

  // TC-038: Get ticket analytics
  logTest('TC-038: Get ticket analytics');
  results.total++;
  try {
    const response = await api.get('/api/analytics/tickets', {
      params: {
        startDate: '2025-09-01',
        endDate: '2025-10-01',
        groupBy: 'status'
      }
    });

    const analytics = response.data.success ? response.data.data : response.data;
    
    if (analytics && (Array.isArray(analytics) || analytics.data)) {
      const data = Array.isArray(analytics) ? analytics : analytics.data;
      logPass(`Ticket analytics retrieved: ${Array.isArray(data) ? data.length : 'object'} data points`);
      
      if (Array.isArray(data) && data.length > 0) {
        logPass(`Sample analytics: ${JSON.stringify(data[0])}`);
      }
    } else {
      logFail('Ticket analytics response invalid');
      recordBug('P2', 'Ticket analytics broken', 'Invalid response format', 'Analytics Service');
    }
  } catch (error) {
    logFail('Failed to get ticket analytics', error);
    recordBug('P2', 'Ticket analytics not working', error.message, 'Analytics Service');
  }

  // TC-039: Get user performance metrics
  logTest('TC-039: Get user performance metrics');
  results.total++;
  try {
    const response = await api.get('/api/analytics/users/performance');
    
    const performance = response.data.success ? response.data.data : response.data;
    
    if (performance && (Array.isArray(performance) || performance.users)) {
      const users = Array.isArray(performance) ? performance : performance.users;
      logPass(`User performance metrics retrieved for ${Array.isArray(users) ? users.length : 'multiple'} users`);
      
      if (Array.isArray(users) && users.length > 0) {
        logPass(`Sample performance: User ${users[0].name || users[0].id}`);
      }
    } else {
      logFail('User performance response invalid');
      recordBug('P2', 'User performance broken', 'Invalid response format', 'Analytics Service');
    }
  } catch (error) {
    logFail('Failed to get user performance metrics', error);
    recordBug('P2', 'User performance not working', error.message, 'Analytics Service');
  }

  // TC-040: Get SLA compliance metrics
  logTest('TC-040: Get SLA compliance metrics');
  results.total++;
  try {
    const response = await api.get('/api/analytics/sla');
    
    const slaMetrics = response.data.success ? response.data.data : response.data;
    
    if (slaMetrics && typeof slaMetrics === 'object') {
      logPass('SLA compliance metrics retrieved successfully');
      
      // Check for SLA-related fields
      const slaFields = ['compliance', 'breached', 'onTime', 'avgResponseTime'];
      const hasSlaFields = slaFields.some(field => 
        slaMetrics.hasOwnProperty(field) || 
        (slaMetrics.metrics && slaMetrics.metrics.hasOwnProperty(field))
      );
      
      if (hasSlaFields) {
        logPass('SLA metrics contain expected fields');
      } else {
        logFail('SLA metrics missing expected fields');
        recordBug('P2', 'SLA metrics incomplete', 'Missing SLA-related fields', 'Analytics Service');
      }
    } else {
      logFail('SLA metrics response invalid');
      recordBug('P2', 'SLA metrics broken', 'Invalid response format', 'Analytics Service');
    }
  } catch (error) {
    logFail('Failed to get SLA metrics', error);
    recordBug('P2', 'SLA metrics not working', error.message, 'Analytics Service');
  }
}

/**
 * Test Suite 5: Configuration Service
 */
async function testConfigurationService() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 5: CONFIGURATION SERVICE (Port 3011)', 'blue');
  log('='.repeat(60), 'blue');

  // TC-041: Get system configuration
  logTest('TC-041: Get system configuration');
  results.total++;
  try {
    const response = await api.get('/api/config/system');
    
    const config = response.data.success ? response.data.data : response.data;
    
    if (config && typeof config === 'object') {
      logPass('System configuration retrieved successfully');
      
      // Check for expected config fields
      const configFields = ['notifications', 'features', 'limits', 'email'];
      const hasConfigFields = configFields.some(field => 
        config.hasOwnProperty(field) || 
        (config.settings && config.settings.hasOwnProperty(field))
      );
      
      if (hasConfigFields) {
        logPass('Configuration contains expected settings');
        logPass(`Config sections: ${Object.keys(config.settings || config).join(', ')}`);
      } else {
        logFail('Configuration missing expected settings');
        recordBug('P2', 'System config incomplete', 'Missing expected configuration sections', 'Configuration Service');
      }
    } else {
      logFail('System configuration response invalid');
      recordBug('P1', 'System config broken', 'Invalid response format', 'Configuration Service');
    }
  } catch (error) {
    logFail('Failed to get system configuration', error);
    recordBug('P1', 'System config not working', error.message, 'Configuration Service');
  }

  // TC-042: Update configuration setting
  logTest('TC-042: Update configuration setting');
  results.total++;
  try {
    const response = await api.put('/api/config/settings', {
      key: 'qa_test_setting',
      value: 'test_value_from_qa',
      description: 'QA test configuration setting'
    });

    if (response.data.success) {
      logPass('Configuration setting updated successfully');
      
      // Verify the setting was saved
      try {
        const getResponse = await api.get('/api/config/settings/qa_test_setting');
        const setting = getResponse.data.success ? getResponse.data.data : getResponse.data;
        
        if (setting && setting.value === 'test_value_from_qa') {
          logPass('Configuration setting saved and retrieved correctly');
        } else {
          logFail('Configuration setting not saved correctly');
          recordBug('P2', 'Config setting save broken', 'Setting not persisted', 'Configuration Service');
        }
      } catch (e) {
        log(`     ℹ️  Could not verify setting save: ${e.message}`, 'yellow');
      }
    } else {
      logFail('Configuration setting update failed');
      recordBug('P2', 'Cannot update config settings', 'Update operation failed', 'Configuration Service');
    }
  } catch (error) {
    logFail('Failed to update configuration setting', error);
    recordBug('P2', 'Config settings not working', error.message, 'Configuration Service');
  }

  // TC-043: Get tenant-specific configuration
  logTest('TC-043: Get tenant-specific configuration');
  results.total++;
  try {
    const response = await api.get('/api/config/tenant');
    
    const tenantConfig = response.data.success ? response.data.data : response.data;
    
    if (tenantConfig && typeof tenantConfig === 'object') {
      logPass('Tenant configuration retrieved successfully');
      
      // Check for tenant-specific fields
      const tenantFields = ['name', 'settings', 'branding', 'limits'];
      const hasTenantFields = tenantFields.some(field => 
        tenantConfig.hasOwnProperty(field)
      );
      
      if (hasTenantFields) {
        logPass('Tenant configuration contains expected fields');
      } else {
        logFail('Tenant configuration missing expected fields');
        recordBug('P2', 'Tenant config incomplete', 'Missing tenant-specific fields', 'Configuration Service');
      }
    } else {
      logFail('Tenant configuration response invalid');
      recordBug('P2', 'Tenant config broken', 'Invalid response format', 'Configuration Service');
    }
  } catch (error) {
    logFail('Failed to get tenant configuration', error);
    recordBug('P2', 'Tenant config not working', error.message, 'Configuration Service');
  }
}

/**
 * Performance Tests for Advanced Features
 */
async function testAdvancedPerformance() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 6: ADVANCED FEATURES PERFORMANCE', 'blue');
  log('='.repeat(60), 'blue');

  // TC-044: CMDB response time
  logTest('TC-044: CMDB list response time');
  results.total++;
  try {
    const start = performance.now();
    await api.get('/api/cmdb/items', { params: { limit: 20 }});
    const duration = performance.now() - start;
    
    if (duration < 200) {
      logPass(`Excellent CMDB performance: ${duration.toFixed(2)}ms (target: <200ms)`);
    } else if (duration < 500) {
      logPass(`Good CMDB performance: ${duration.toFixed(2)}ms (target: <500ms)`);
    } else {
      logFail(`Slow CMDB performance: ${duration.toFixed(2)}ms (exceeds 500ms target)`);
      recordBug('P2', 'CMDB too slow', `CMDB response time ${duration.toFixed(2)}ms exceeds 500ms`, 'CMDB Service');
    }
  } catch (error) {
    logFail('CMDB performance test failed', error);
  }

  // TC-045: Knowledge Base response time
  logTest('TC-045: Knowledge Base response time');
  results.total++;
  try {
    const start = performance.now();
    await api.get('/api/kb/articles', { params: { limit: 20 }});
    const duration = performance.now() - start;
    
    if (duration < 200) {
      logPass(`Excellent KB performance: ${duration.toFixed(2)}ms (target: <200ms)`);
    } else if (duration < 500) {
      logPass(`Good KB performance: ${duration.toFixed(2)}ms (target: <500ms)`);
    } else {
      logFail(`Slow KB performance: ${duration.toFixed(2)}ms (exceeds 500ms target)`);
      recordBug('P2', 'KB too slow', `KB response time ${duration.toFixed(2)}ms exceeds 500ms`, 'Knowledge Base Service');
    }
  } catch (error) {
    logFail('Knowledge Base performance test failed', error);
  }

  // TC-046: Analytics response time
  logTest('TC-046: Analytics dashboard response time');
  results.total++;
  try {
    const start = performance.now();
    await api.get('/api/analytics/dashboard');
    const duration = performance.now() - start;
    
    if (duration < 300) {
      logPass(`Excellent Analytics performance: ${duration.toFixed(2)}ms (target: <300ms)`);
    } else if (duration < 1000) {
      logPass(`Good Analytics performance: ${duration.toFixed(2)}ms (target: <1000ms)`);
    } else {
      logFail(`Slow Analytics performance: ${duration.toFixed(2)}ms (exceeds 1000ms target)`);
      recordBug('P2', 'Analytics too slow', `Analytics response time ${duration.toFixed(2)}ms exceeds 1000ms`, 'Analytics Service');
    }
  } catch (error) {
    logFail('Analytics performance test failed', error);
  }

  // TC-047: Concurrent advanced features test
  logTest('TC-047: Handle concurrent advanced feature requests');
  results.total++;
  try {
    const requests = [
      api.get('/api/cmdb/items', { params: { limit: 5 } }),
      api.get('/api/kb/articles', { params: { limit: 5 } }),
      api.get('/api/search', { params: { entityType: 'tickets', q: 'test', limit: 5 } }),
      api.get('/api/analytics/dashboard'),
      api.get('/api/config/system')
    ];
    
    const start = performance.now();
    await Promise.all(requests);
    const duration = performance.now() - start;
    
    logPass(`5 concurrent advanced requests completed in ${duration.toFixed(2)}ms`);
    logPass(`Average per request: ${(duration / 5).toFixed(2)}ms`);
  } catch (error) {
    logFail('Failed concurrent advanced requests test', error);
    recordBug('P2', 'Concurrent advanced requests failing', error.message, 'Multiple Services');
  }
}

/**
 * Main test runner
 */
async function runAllTests() {
  const startTime = Date.now();
  
  log('\n' + '='.repeat(60), 'green');
  log('🧪 FLOWTICKET QA TESTING - DAY 2', 'green');
  log('Advanced Features: CMDB, KB, Search, Analytics, Configuration', 'green');
  log('='.repeat(60), 'green');
  log(`Start Time: ${new Date().toISOString()}`, 'blue');
  log(`Base URL: ${BASE_URL}`, 'blue');
  log(`Tenant ID: ${TENANT_ID}`, 'blue');
  
  // Authenticate first
  const authSuccess = await authenticateForTesting();
  if (!authSuccess) {
    log('\n❌ CRITICAL: Authentication failed - cannot proceed with tests', 'red');
    process.exit(1);
  }
  
  try {
    await testCMDBService();
    await testKnowledgeBaseService();
    await testSearchService();
    await testAnalyticsService();
    await testConfigurationService();
    await testAdvancedPerformance();
  } catch (error) {
    log('\n❌ FATAL ERROR: Test suite crashed', 'red');
    log(error.stack, 'red');
    process.exit(1);
  }
  
  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  
  // Print summary
  log('\n' + '='.repeat(60), 'blue');
  log('📊 TEST SUMMARY', 'blue');
  log('='.repeat(60), 'blue');
  log(`Total Tests:   ${results.total}`);
  log(`✅ Passed:     ${results.passed} (${((results.passed/results.total)*100).toFixed(1)}%)`, 'green');
  log(`❌ Failed:     ${results.failed} (${((results.failed/results.total)*100).toFixed(1)}%)`, results.failed > 0 ? 'red' : 'reset');
  log(`⏭️  Skipped:    ${results.skipped}`, 'yellow');
  log(`Duration:     ${duration}s`);
  
  // Print bugs
  if (results.bugs.length > 0) {
    log('\n' + '='.repeat(60), 'red');
    log('🐛 BUGS FOUND', 'red');
    log('='.repeat(60), 'red');
    
    const p0Bugs = results.bugs.filter(b => b.severity === 'P0');
    const p1Bugs = results.bugs.filter(b => b.severity === 'P1');
    const p2Bugs = results.bugs.filter(b => b.severity === 'P2');
    
    log(`P0 (Blocker):  ${p0Bugs.length} bugs`, p0Bugs.length > 0 ? 'red' : 'reset');
    log(`P1 (Critical): ${p1Bugs.length} bugs`, p1Bugs.length > 0 ? 'red' : 'reset');
    log(`P2 (High):     ${p2Bugs.length} bugs`, p2Bugs.length > 0 ? 'yellow' : 'reset');
    
    log('\nDetailed Bug List:', 'red');
    results.bugs.forEach(bug => {
      log(`\n${bug.id} [${bug.severity}]: ${bug.title}`, 'red');
      log(`  Service: ${bug.service}`);
      log(`  Description: ${bug.description}`);
    });
  } else {
    log('\n✨ No bugs found! All advanced features passed!', 'green');
  }
  
  // Production readiness assessment
  const passRate = (results.passed / results.total) * 100;
  const hasCriticalBugs = results.bugs.some(b => b.severity === 'P0' || b.severity === 'P1');
  
  log('\n' + '='.repeat(60), 'blue');
  log('🎯 PRODUCTION READINESS - DAY 2', 'blue');
  log('='.repeat(60), 'blue');
  log(`Advanced Features Pass Rate: ${passRate.toFixed(1)}%`);
  log(`Critical Bugs (P0/P1): ${results.bugs.filter(b => b.severity === 'P0' || b.severity === 'P1').length}`);
  
  if (passRate >= 90 && !hasCriticalBugs) {
    log('\n✅ DAY 2: ADVANCED FEATURES READY FOR PRODUCTION', 'green');
  } else if (passRate >= 80 && results.bugs.filter(b => b.severity === 'P0').length === 0) {
    log('\n⚠️  DAY 2: NEEDS ATTENTION (fix P1 bugs)', 'yellow');
  } else {
    log('\n❌ DAY 2: NOT READY (critical issues found)', 'red');
  }
  
  log('\n' + '='.repeat(60), 'green');
  log(`End Time: ${new Date().toISOString()}`, 'blue');
  log('='.repeat(60), 'green');
  
  // Exit with appropriate code
  if (results.bugs.filter(b => b.severity === 'P0').length > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

// Run tests
runAllTests().catch(error => {
  log('\n❌ FATAL ERROR:', 'red');
  log(error.stack, 'red');
  process.exit(1);
});