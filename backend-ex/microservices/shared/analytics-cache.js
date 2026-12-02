// Enterprise Analytics Cache Service
// Handles cache operations, background jobs, and invalidation
import { createDatabasePool } from './database.js';
import Redis from 'redis';
import { defaultRedisUrl } from '../../shared/optional-redis.cjs';

class AnalyticsCacheService {
  constructor() {
    this.db = createDatabasePool();
    this.redis = null;
    this.initRedis();
    
    // Cache TTL (seconds). Short on purpose: analytics must follow ticket and SLA changes within about a minute.
    // ANALYTICS_CACHE_TTL_SECONDS overrides it.
    const ttl = Number(process.env.ANALYTICS_CACHE_TTL_SECONDS) > 0 ? Number(process.env.ANALYTICS_CACHE_TTL_SECONDS) : 60;
    this.cacheTTL = {
      'dashboard_kpis': ttl,
      'trends': ttl,
      'tickets': ttl,
      'sla': ttl,
      'productivity': ttl
    };
    
    // Refresh intervals (in milliseconds)
    this.refreshIntervals = {
      'dashboard_kpis': 10 * 60 * 1000,   // 10 minutes
      'trends': 15 * 60 * 1000,           // 15 minutes
      'tickets': 12 * 60 * 1000,          // 12 minutes
      'sla': 20 * 60 * 1000,              // 20 minutes
      'productivity': 30 * 60 * 1000      // 30 minutes
    };
  }

  async initRedis() {
    try {
      // node-redis v4 ignores top-level host/port/password: use a URL (REDIS_URL or REDIS_HOST/PORT/PASSWORD)
      this.redis = Redis.createClient({
        url: defaultRedisUrl(),
        database: Number(process.env.REDIS_ANALYTICS_DB || 1), // separate database for the analytics cache
        socket: { reconnectStrategy: (retries) => (retries > 3 ? false : 500) }
      });
      this.redis.on('error', () => { /* handled below / cache falls back to the database */ });

      await this.redis.connect();
      console.log('🔥 Analytics Cache: Redis connected');
    } catch (error) {
      console.warn(`⚠️  Analytics Cache: Redis unavailable (${error?.code || error?.message}) - using database-only caching`);
      this.redis = null; // Fallback to database-only caching
    }
  }

  // Generate cache key for Redis
  generateCacheKey(tenantId, metricType, period) {
    return `analytics:${tenantId}:${metricType}:${period}`;
  }

  // Get cached data (Redis first, then database)
  async getCachedData(tenantId, metricType, period) {
    const startTime = Date.now();
    let cacheHit = false;
    let data = null;

    try {
      // Try Redis first
      if (this.redis) {
        const cacheKey = this.generateCacheKey(tenantId, metricType, period);
        const redisData = await this.redis.get(cacheKey);
        
        if (redisData) {
          data = JSON.parse(redisData);
          cacheHit = true;
          console.log(`🔥 Analytics Cache: Redis HIT for ${metricType}:${period}`);
        }
      }

      // Fallback to database cache
      if (!data) {
        const dbQuery = `
          SELECT data, computed_at, expires_at
          FROM analytics_cache 
          WHERE tenant_id = $1 AND metric_type = $2 AND time_period = $3 
            AND expires_at > CURRENT_TIMESTAMP
          ORDER BY computed_at DESC
          LIMIT 1
        `;
        
        const result = await this.db.query(dbQuery, [tenantId, metricType, period]);
        
        if (result.rows.length > 0) {
          data = result.rows[0].data;
          cacheHit = true;
          
          // Populate Redis cache
          if (this.redis && data) {
            const cacheKey = this.generateCacheKey(tenantId, metricType, period);
            const ttl = this.cacheTTL[metricType] || 900;
            await this.redis.setEx(cacheKey, ttl, JSON.stringify(data));
          }
          
          console.log(`🗄️ Analytics Cache: Database HIT for ${metricType}:${period}`);
        }
      }

      // Log performance metrics
      const responseTime = Date.now() - startTime;
      this.logCachePerformance(tenantId, metricType, cacheHit, responseTime);

      return data;
    } catch (error) {
      console.error('❌ Analytics Cache: Get error:', error);
      return null;
    }
  }

  // Store data in cache (both Redis and database)
  async setCachedData(tenantId, metricType, period, data) {
    try {
      const now = new Date();
      const ttlSeconds = this.cacheTTL[metricType] || 900;
      const expiresAt = new Date(now.getTime() + (ttlSeconds * 1000));

      // Store in database
      const dbQuery = `
        INSERT INTO analytics_cache (tenant_id, metric_type, time_period, data, expires_at)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (tenant_id, metric_type, time_period) 
        DO UPDATE SET 
          data = EXCLUDED.data,
          computed_at = CURRENT_TIMESTAMP,
          expires_at = EXCLUDED.expires_at,
          version = analytics_cache.version + 1
      `;
      
      await this.db.query(dbQuery, [tenantId, metricType, period, JSON.stringify(data), expiresAt]);

      // Store in Redis
      if (this.redis) {
        const cacheKey = this.generateCacheKey(tenantId, metricType, period);
        await this.redis.setEx(cacheKey, ttlSeconds, JSON.stringify(data));
      }

      console.log(`✅ Analytics Cache: Stored ${metricType}:${period} for tenant ${tenantId}`);
      return true;
    } catch (error) {
      console.error('❌ Analytics Cache: Set error:', error);
      return false;
    }
  }

  // Invalidate cache for a tenant and metric type
  async invalidateCache(tenantId, metricTypes = []) {
    try {
      if (metricTypes.length === 0) {
        metricTypes = Object.keys(this.cacheTTL);
      }

      // Clear from Redis
      if (this.redis) {
        const periods = ['7d', '30d', '90d'];
        const keys = [];
        
        metricTypes.forEach(metricType => {
          periods.forEach(period => {
            keys.push(this.generateCacheKey(tenantId, metricType, period));
          });
        });
        
        if (keys.length > 0) {
          await this.redis.del(keys);
        }
      }

      // Clear from database
      const dbQuery = `
        DELETE FROM analytics_cache 
        WHERE tenant_id = $1 AND metric_type = ANY($2)
      `;
      
      await this.db.query(dbQuery, [tenantId, metricTypes]);

      console.log(`🗑️ Analytics Cache: Invalidated ${metricTypes.join(', ')} for tenant ${tenantId}`);
      return true;
    } catch (error) {
      console.error('❌ Analytics Cache: Invalidation error:', error);
      return false;
    }
  }

  // Log cache performance for analytics
  async logCachePerformance(tenantId, metricType, cacheHit, responseTimeMs) {
    try {
      const query = `
        INSERT INTO analytics_cache_performance 
        (tenant_id, metric_type, cache_hit, response_time_ms)
        VALUES ($1, $2, $3, $4)
      `;
      
      await this.db.query(query, [tenantId, metricType, cacheHit, responseTimeMs]);
    } catch (error) {
      // Don't log performance logging errors to avoid spam
    }
  }

  // Background job to refresh cache
  async refreshCache(tenantId = null, metricType = null) {
    const jobId = await this.createCacheJob('background_refresh', tenantId);
    const startTime = Date.now();
    let metricsRefreshed = 0;

    try {
      await this.updateCacheJob(jobId, 'running', { started_at: new Date() });

      // Get tenants to refresh
      const tenants = tenantId ? [{ id: tenantId }] : await this.getActiveTenants();
      const metricTypes = metricType ? [metricType] : Object.keys(this.cacheTTL);
      const periods = ['7d', '30d', '90d'];

      for (const tenant of tenants) {
        for (const type of metricTypes) {
          for (const period of periods) {
            try {
              const data = await this.calculateMetrics(tenant.id, type, period);
              if (data) {
                await this.setCachedData(tenant.id, type, period, data);
                metricsRefreshed++;
              }
            } catch (error) {
              console.error(`❌ Cache refresh failed for ${tenant.id}:${type}:${period}:`, error);
            }
          }
        }
      }

      const executionTime = Date.now() - startTime;
      await this.updateCacheJob(jobId, 'completed', {
        completed_at: new Date(),
        metrics_refreshed: metricsRefreshed,
        execution_time_ms: executionTime
      });

      console.log(`✅ Analytics Cache: Refreshed ${metricsRefreshed} metrics in ${executionTime}ms`);
      return { success: true, metricsRefreshed, executionTime };
    } catch (error) {
      const executionTime = Date.now() - startTime;
      await this.updateCacheJob(jobId, 'failed', {
        completed_at: new Date(),
        error_message: error.message,
        execution_time_ms: executionTime
      });

      console.error('❌ Analytics Cache: Refresh job failed:', error);
      return { success: false, error: error.message };
    }
  }

  // Helper methods
  async createCacheJob(jobType, tenantId) {
    const query = `
      INSERT INTO analytics_cache_jobs (job_type, tenant_id, status)
      VALUES ($1, $2, 'pending')
      RETURNING id
    `;
    
    const result = await this.db.query(query, [jobType, tenantId]);
    return result.rows[0].id;
  }

  async updateCacheJob(jobId, status, updates = {}) {
    const setClause = Object.keys(updates).map((key, index) => `${key} = $${index + 3}`).join(', ');
    const query = `
      UPDATE analytics_cache_jobs 
      SET status = $1, ${setClause}
      WHERE id = $2
    `;
    
    await this.db.query(query, [status, jobId, ...Object.values(updates)]);
  }

  async getActiveTenants() {
    const query = `SELECT DISTINCT id FROM tenants WHERE is_active = true`;
    const result = await this.db.query(query);
    return result.rows;
  }

  // This will calculate actual metrics using the calculator service
  async calculateMetrics(tenantId, metricType, period) {
    try {
      // Import calculator service dynamically to avoid circular dependency
      const { analyticsCalculatorService } = await import('./analytics-calculator.js');
      
      switch (metricType) {
        case 'dashboard_kpis':
          return await analyticsCalculatorService.calculateDashboardMetrics(tenantId, period);
        case 'trends':
          return await analyticsCalculatorService.calculateTrendData(tenantId, period);
        case 'tickets':
          return await analyticsCalculatorService.calculateTicketAnalytics(tenantId, period);
        case 'sla':
          return await analyticsCalculatorService.calculateSLAMetrics(tenantId, period);
        case 'productivity':
          return await analyticsCalculatorService.calculateUserProductivity(tenantId, period);
        default:
          console.warn(`❓ Unknown metric type: ${metricType}`);
          return null;
      }
    } catch (error) {
      console.error(`❌ Analytics Cache: Calculate metrics error for ${metricType}:`, error);
      return null;
    }
  }

  // Start background refresh intervals
  startBackgroundJobs() {
    Object.keys(this.refreshIntervals).forEach(metricType => {
      const interval = this.refreshIntervals[metricType];
      setInterval(() => {
        this.refreshCache(null, metricType).catch(console.error);
      }, interval);
    });

    // Cleanup expired cache every hour
    setInterval(() => {
      this.cleanupExpiredCache().catch(console.error);
    }, 60 * 60 * 1000);

    console.log('🔄 Analytics Cache: Background jobs started');
  }

  async cleanupExpiredCache() {
    try {
      const query = `SELECT cleanup_expired_analytics_cache()`;
      const result = await this.db.query(query);
      console.log(`🧹 Analytics Cache: Cleaned ${result.rows[0].cleanup_expired_analytics_cache} expired entries`);
    } catch (error) {
      console.error('❌ Analytics Cache: Cleanup error:', error);
    }
  }
}

export const analyticsCacheService = new AnalyticsCacheService();
export default analyticsCacheService;
