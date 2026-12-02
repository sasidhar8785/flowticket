/**
 * Enhanced Health Check Utility
 * Provides detailed health information for microservices
 */

const logger = require('./logger');

/**
 * Check database connection health
 * @param {Object} pool - PostgreSQL pool instance
 * @returns {Promise<Object>} Health status
 */
async function checkDatabaseHealth(pool) {
  try {
    const start = Date.now();
    const result = await pool.query('SELECT 1 as health');
    const duration = Date.now() - start;
    
    const poolInfo = {
      totalCount: pool.totalCount,
      idleCount: pool.idleCount,
      waitingCount: pool.waitingCount
    };
    
    return {
      status: 'healthy',
      responseTime: `${duration}ms`,
      pool: poolInfo
    };
  } catch (error) {
    logger.error('Database health check failed', { error: error.message });
    return {
      status: 'unhealthy',
      error: error.message
    };
  }
}

/**
 * Check Redis connection health
 * @param {Object} redisClient - Redis client instance
 * @returns {Promise<Object>} Health status
 */
async function checkRedisHealth(redisClient) {
  if (!redisClient) {
    return {
      status: 'not_configured',
      message: 'Redis client not provided'
    };
  }

  try {
    const start = Date.now();
    await redisClient.ping();
    const duration = Date.now() - start;
    
    // Get Redis info
    const info = await redisClient.info('stats');
    const keys = await redisClient.dbSize();
    
    return {
      status: 'healthy',
      responseTime: `${duration}ms`,
      keys,
      connected: redisClient.isReady
    };
  } catch (error) {
    logger.error('Redis health check failed', { error: error.message });
    return {
      status: 'unhealthy',
      error: error.message
    };
  }
}

/**
 * Get system information
 * @returns {Object} System info
 */
function getSystemInfo() {
  const memUsage = process.memoryUsage();
  
  return {
    uptime: process.uptime(),
    memory: {
      rss: `${Math.round(memUsage.rss / 1024 / 1024)}MB`,
      heapTotal: `${Math.round(memUsage.heapTotal / 1024 / 1024)}MB`,
      heapUsed: `${Math.round(memUsage.heapUsed / 1024 / 1024)}MB`,
      external: `${Math.round(memUsage.external / 1024 / 1024)}MB`
    },
    cpu: process.cpuUsage(),
    node: {
      version: process.version,
      platform: process.platform,
      arch: process.arch
    },
    env: process.env.NODE_ENV || 'development'
  };
}

/**
 * Create enhanced health check endpoint handler
 * @param {Object} dependencies - Service dependencies (pool, redis, etc)
 * @returns {Function} Express route handler
 */
function createHealthCheckHandler(dependencies = {}) {
  return async (req, res) => {
    try {
      const health = {
        status: 'healthy',
        service: process.env.SERVICE_NAME || 'unknown',
        timestamp: new Date().toISOString(),
        version: process.env.npm_package_version || '1.0.0',
        system: getSystemInfo()
      };

      // Check database if provided
      if (dependencies.pool) {
        health.database = await checkDatabaseHealth(dependencies.pool);
        if (health.database.status === 'unhealthy') {
          health.status = 'degraded';
        }
      }

      // Check Redis if provided
      if (dependencies.redis) {
        health.redis = await checkRedisHealth(dependencies.redis);
        if (health.redis.status === 'unhealthy') {
          health.status = 'degraded';
        }
      }

      // Custom health checks
      if (dependencies.customChecks) {
        health.custom = {};
        for (const [name, checkFn] of Object.entries(dependencies.customChecks)) {
          try {
            health.custom[name] = await checkFn();
          } catch (error) {
            health.custom[name] = {
              status: 'unhealthy',
              error: error.message
            };
            health.status = 'degraded';
          }
        }
      }

      // Set HTTP status based on health
      const httpStatus = health.status === 'healthy' ? 200 : 503;
      res.status(httpStatus).json(health);
    } catch (error) {
      logger.error('Health check failed', { error: error.message });
      res.status(503).json({
        status: 'unhealthy',
        service: process.env.SERVICE_NAME || 'unknown',
        timestamp: new Date().toISOString(),
        error: error.message
      });
    }
  };
}

/**
 * Create readiness check endpoint handler
 * Checks if service is ready to accept traffic
 */
function createReadinessHandler(dependencies = {}) {
  return async (req, res) => {
    try {
      // Check critical dependencies
      const checks = [];

      if (dependencies.pool) {
        checks.push(checkDatabaseHealth(dependencies.pool));
      }

      if (dependencies.redis) {
        checks.push(checkRedisHealth(dependencies.redis));
      }

      const results = await Promise.all(checks);
      const allHealthy = results.every(r => r.status === 'healthy' || r.status === 'not_configured');

      if (allHealthy) {
        res.status(200).json({
          ready: true,
          service: process.env.SERVICE_NAME || 'unknown',
          timestamp: new Date().toISOString()
        });
      } else {
        res.status(503).json({
          ready: false,
          service: process.env.SERVICE_NAME || 'unknown',
          timestamp: new Date().toISOString(),
          checks: results
        });
      }
    } catch (error) {
      res.status(503).json({
        ready: false,
        error: error.message
      });
    }
  };
}

/**
 * Create liveness check endpoint handler
 * Simple check that service is running
 */
function createLivenessHandler() {
  return (req, res) => {
    res.status(200).json({
      alive: true,
      service: process.env.SERVICE_NAME || 'unknown',
      timestamp: new Date().toISOString()
    });
  };
}

module.exports = {
  checkDatabaseHealth,
  checkRedisHealth,
  getSystemInfo,
  createHealthCheckHandler,
  createReadinessHandler,
  createLivenessHandler
};
