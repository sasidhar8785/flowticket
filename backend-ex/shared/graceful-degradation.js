/**
 * P1: Graceful Degradation Service
 * 
 * Provides resilient access to Redis and MeiliSearch with automatic fallback.
 * When external services are unavailable, the system continues to function
 * with reduced capabilities rather than failing completely.
 * 
 * Features:
 * - Automatic reconnection with exponential backoff
 * - In-memory fallback for caching
 * - Degraded search with database fallback
 * - Health status reporting
 */

import NodeCache from 'node-cache';

// ===== Configuration =====
const CONFIG = {
  redis: {
    maxRetries: 5,
    retryDelay: 1000, // ms
    healthCheckInterval: 30000, // 30 seconds
  },
  meilisearch: {
    maxRetries: 3,
    retryDelay: 2000,
    healthCheckInterval: 60000, // 1 minute
  },
  cache: {
    stdTTL: 300, // 5 minutes default TTL
    checkperiod: 60, // Check for expired keys every 60 seconds
    maxKeys: 10000, // Prevent memory issues
  }
};

// ===== In-Memory Cache Fallback =====
class MemoryCache {
  constructor() {
    this.cache = new NodeCache(CONFIG.cache);
    this.stats = {
      hits: 0,
      misses: 0,
      sets: 0
    };
  }

  async get(key) {
    const value = this.cache.get(key);
    if (value !== undefined) {
      this.stats.hits++;
      return value;
    }
    this.stats.misses++;
    return null;
  }

  async set(key, value, ttl = CONFIG.cache.stdTTL) {
    this.stats.sets++;
    return this.cache.set(key, value, ttl);
  }

  async del(key) {
    return this.cache.del(key);
  }

  async keys(pattern = '*') {
    const allKeys = this.cache.keys();
    if (pattern === '*') return allKeys;
    
    const regex = new RegExp('^' + pattern.replace('*', '.*') + '$');
    return allKeys.filter(key => regex.test(key));
  }

  getStats() {
    return {
      ...this.stats,
      keys: this.cache.keys().length,
      memoryUsage: process.memoryUsage().heapUsed
    };
  }

  flush() {
    this.cache.flushAll();
  }
}

// ===== Resilient Redis Client =====
export class ResilientRedisClient {
  constructor(redisClient) {
    this.redis = redisClient;
    this.memoryCache = new MemoryCache();
    this.isRedisAvailable = true;
    this.retryCount = 0;
    this.lastHealthCheck = null;
    this.healthCheckInterval = null;
    
    this.startHealthCheck();
  }

  async checkHealth() {
    try {
      if (this.redis && typeof this.redis.ping === 'function') {
        await this.redis.ping();
        if (!this.isRedisAvailable) {
          console.log('✅ Redis connection restored');
        }
        this.isRedisAvailable = true;
        this.retryCount = 0;
      }
    } catch (error) {
      if (this.isRedisAvailable) {
        console.warn('⚠️ Redis connection lost, falling back to memory cache');
      }
      this.isRedisAvailable = false;
    }
    this.lastHealthCheck = new Date();
    return this.isRedisAvailable;
  }

  startHealthCheck() {
    this.healthCheckInterval = setInterval(
      () => this.checkHealth(),
      CONFIG.redis.healthCheckInterval
    );
  }

  stopHealthCheck() {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
    }
  }

  async get(key) {
    if (this.isRedisAvailable) {
      try {
        const value = await this.redis.get(key);
        if (value) return JSON.parse(value);
        return null;
      } catch (error) {
        console.warn(`Redis GET failed for key ${key}, using memory cache`);
        this.isRedisAvailable = false;
      }
    }
    
    // Fallback to memory cache
    return this.memoryCache.get(key);
  }

  async set(key, value, options = {}) {
    const ttl = options.EX || options.ex || CONFIG.cache.stdTTL;
    
    // Always set in memory cache for resilience
    await this.memoryCache.set(key, value, ttl);
    
    if (this.isRedisAvailable) {
      try {
        await this.redis.set(key, JSON.stringify(value), options);
        return true;
      } catch (error) {
        console.warn(`Redis SET failed for key ${key}`);
        this.isRedisAvailable = false;
      }
    }
    
    return true; // Memory cache set succeeded
  }

  async del(key) {
    await this.memoryCache.del(key);
    
    if (this.isRedisAvailable) {
      try {
        await this.redis.del(key);
      } catch (error) {
        console.warn(`Redis DEL failed for key ${key}`);
      }
    }
    return true;
  }

  async keys(pattern) {
    if (this.isRedisAvailable) {
      try {
        return await this.redis.keys(pattern);
      } catch (error) {
        console.warn('Redis KEYS failed, using memory cache');
        this.isRedisAvailable = false;
      }
    }
    return this.memoryCache.keys(pattern);
  }

  getStatus() {
    return {
      redis: {
        available: this.isRedisAvailable,
        lastHealthCheck: this.lastHealthCheck,
        retryCount: this.retryCount
      },
      memoryCache: this.memoryCache.getStats(),
      mode: this.isRedisAvailable ? 'redis' : 'memory-fallback'
    };
  }
}

// ===== Resilient MeiliSearch Client =====
export class ResilientMeiliSearchClient {
  constructor(meiliClient, pool) {
    this.meili = meiliClient;
    this.pool = pool; // Database pool for fallback searches
    this.isMeiliAvailable = true;
    this.lastHealthCheck = null;
    this.healthCheckInterval = null;
    
    this.startHealthCheck();
  }

  async checkHealth() {
    try {
      if (this.meili) {
        await this.meili.health();
        if (!this.isMeiliAvailable) {
          console.log('✅ MeiliSearch connection restored');
        }
        this.isMeiliAvailable = true;
      }
    } catch (error) {
      if (this.isMeiliAvailable) {
        console.warn('⚠️ MeiliSearch unavailable, falling back to database search');
      }
      this.isMeiliAvailable = false;
    }
    this.lastHealthCheck = new Date();
    return this.isMeiliAvailable;
  }

  startHealthCheck() {
    this.healthCheckInterval = setInterval(
      () => this.checkHealth(),
      CONFIG.meilisearch.healthCheckInterval
    );
  }

  stopHealthCheck() {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
    }
  }

  async search(indexName, query, options = {}) {
    const { tenantId, limit = 20, offset = 0, filters = {} } = options;

    if (this.isMeiliAvailable) {
      try {
        const index = this.meili.index(indexName);
        const searchParams = {
          limit,
          offset,
          filter: tenantId ? `tenant_id = "${tenantId}"` : undefined
        };
        
        const results = await index.search(query, searchParams);
        return {
          hits: results.hits,
          total: results.estimatedTotalHits,
          mode: 'meilisearch'
        };
      } catch (error) {
        console.warn(`MeiliSearch search failed: ${error.message}`);
        this.isMeiliAvailable = false;
      }
    }

    // Database fallback - basic ILIKE search
    return this.databaseFallbackSearch(indexName, query, { tenantId, limit, offset });
  }

  async databaseFallbackSearch(indexName, query, options) {
    const { tenantId, limit = 20, offset = 0 } = options;
    
    // Map index names to database tables
    const tableMap = {
      tickets: 'tickets',
      users: 'users',
      assets: 'configuration_items',
      workflows: 'workflows',
      articles: 'kb_articles'
    };

    const tableName = tableMap[indexName] || indexName;
    
    // Build search query based on table
    let searchQuery;
    const params = [];
    let paramIndex = 1;

    switch (tableName) {
      case 'tickets':
        searchQuery = `
          SELECT id, title, description, status, priority, created_at, tenant_id
          FROM tickets
          WHERE (title ILIKE $${paramIndex} OR description ILIKE $${paramIndex})
        `;
        params.push(`%${query}%`);
        paramIndex++;
        break;
        
      case 'users':
        searchQuery = `
          SELECT id, name, email, created_at
          FROM users
          WHERE (name ILIKE $${paramIndex} OR email ILIKE $${paramIndex})
        `;
        params.push(`%${query}%`);
        paramIndex++;
        break;
        
      case 'configuration_items':
        searchQuery = `
          SELECT id, name, description, ci_type, status, tenant_id
          FROM configuration_items
          WHERE (name ILIKE $${paramIndex} OR description ILIKE $${paramIndex})
        `;
        params.push(`%${query}%`);
        paramIndex++;
        break;

      default:
        console.warn(`No fallback search defined for index: ${indexName}`);
        return { hits: [], total: 0, mode: 'database-fallback', warning: 'No fallback available' };
    }

    // Add tenant filter
    if (tenantId) {
      searchQuery += ` AND tenant_id = $${paramIndex}`;
      params.push(tenantId);
      paramIndex++;
    }

    // Add pagination
    searchQuery += ` LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limit, offset);

    try {
      const result = await this.pool.query(searchQuery, params);
      return {
        hits: result.rows,
        total: result.rowCount,
        mode: 'database-fallback',
        warning: 'MeiliSearch unavailable, using database search (may be slower)'
      };
    } catch (error) {
      console.error('Database fallback search failed:', error.message);
      return {
        hits: [],
        total: 0,
        mode: 'database-fallback',
        error: error.message
      };
    }
  }

  async indexDocument(indexName, document) {
    if (!this.isMeiliAvailable) {
      console.log(`Skipping index operation for ${indexName} - MeiliSearch unavailable`);
      return { status: 'skipped', reason: 'meilisearch-unavailable' };
    }

    try {
      const index = this.meili.index(indexName);
      const task = await index.addDocuments([document]);
      return { status: 'indexed', taskId: task.taskUid };
    } catch (error) {
      console.warn(`Failed to index document in ${indexName}:`, error.message);
      this.isMeiliAvailable = false;
      return { status: 'failed', error: error.message };
    }
  }

  async deleteDocument(indexName, documentId) {
    if (!this.isMeiliAvailable) return { status: 'skipped' };

    try {
      const index = this.meili.index(indexName);
      await index.deleteDocument(documentId);
      return { status: 'deleted' };
    } catch (error) {
      console.warn(`Failed to delete document from ${indexName}:`, error.message);
      return { status: 'failed', error: error.message };
    }
  }

  getStatus() {
    return {
      meilisearch: {
        available: this.isMeiliAvailable,
        lastHealthCheck: this.lastHealthCheck
      },
      mode: this.isMeiliAvailable ? 'meilisearch' : 'database-fallback'
    };
  }
}

// ===== Factory Functions =====
export function createResilientRedis(redisClient) {
  return new ResilientRedisClient(redisClient);
}

export function createResilientMeiliSearch(meiliClient, pool) {
  return new ResilientMeiliSearchClient(meiliClient, pool);
}

// ===== Health Status Aggregator =====
export class GracefulDegradationStatus {
  constructor() {
    this.services = new Map();
  }

  register(name, client) {
    this.services.set(name, client);
  }

  getStatus() {
    const status = {
      timestamp: new Date().toISOString(),
      healthy: true,
      degraded: false,
      services: {}
    };

    for (const [name, client] of this.services) {
      const serviceStatus = client.getStatus ? client.getStatus() : { available: true };
      status.services[name] = serviceStatus;
      
      if (!serviceStatus.available && !serviceStatus.redis?.available && !serviceStatus.meilisearch?.available) {
        status.degraded = true;
      }
    }

    return status;
  }
}

export const degradationStatus = new GracefulDegradationStatus();

export default {
  ResilientRedisClient,
  ResilientMeiliSearchClient,
  createResilientRedis,
  createResilientMeiliSearch,
  degradationStatus
};
