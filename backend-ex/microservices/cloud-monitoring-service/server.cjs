/**
 * Cloud Monitoring Service
 * Host / process / service-health metrics for the machine this stack runs on.
 * Port: 3013
 *
 * NOT IMPLEMENTED: AWS CloudWatch and Azure Monitor integrations. This service does not call any
 * cloud provider API and needs no cloud credentials; /api/cloud-monitoring/providers reports that.
 * All data endpoints require an admin JWT.
 */

const express = require('express');
const cors = require('cors');
const os = require('os');
const net = require('net');
const jwt = require('jsonwebtoken');
const jwtConfig = require('../../shared/jwt-config.cjs');
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

const app = express();
const PORT = process.env.PORT || 3013;

// Setup metrics
const metricsMiddleware = setupMetrics(app, 'cloud-monitoring-service');

// Middleware
app.use(cors({
  origin: (process.env.CORS_ORIGINS || 'http://localhost:8080,http://localhost:5173,http://localhost:3000').split(',').map((o) => o.trim()),
  credentials: true
}));

// Admin-only: metrics reveal host and topology details.
const JWT_SECRET = jwtConfig.getJwtSecret();
const ADMIN_ROLES = new Set(['tenant_admin', 'admin', 'global_admin']);
function requireAdminJwt(req, res, next) {
  const match = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || '');
  if (!match) return res.status(401).json({ success: false, error: 'Access denied. No token provided.' });
  try {
    const decoded = jwtConfig.verifyJwt(jwt, match[1], JWT_SECRET);
    if (!ADMIN_ROLES.has(decoded.role)) return res.status(403).json({ success: false, error: 'Admin access required' });
    req.user = decoded;
    next();
  } catch (error) {
    res.status(401).json({ success: false, error: error.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid token.' });
  }
}
app.use(express.json());
app.use(metricsMiddleware);

// Cache for metrics
let metricsCache = {
  system: null,
  lastUpdated: null
};

// Get system metrics
function getSystemMetrics() {
  const now = Date.now();
  
  // Cache for 5 seconds
  if (metricsCache.system && metricsCache.lastUpdated && (now - metricsCache.lastUpdated) < 5000) {
    return metricsCache.system;
  }

  const cpus = os.cpus();
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const usedMemory = totalMemory - freeMemory;

  // Calculate CPU usage
  let totalIdle = 0;
  let totalTick = 0;
  cpus.forEach(cpu => {
    for (const type in cpu.times) {
      totalTick += cpu.times[type];
    }
    totalIdle += cpu.times.idle;
  });
  const cpuUsage = ((totalTick - totalIdle) / totalTick) * 100;

  const metrics = {
    timestamp: new Date().toISOString(),
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    uptime: os.uptime(),
    cpu: {
      count: cpus.length,
      model: cpus[0]?.model || 'Unknown',
      usage: Math.round(cpuUsage * 100) / 100,
      loadAverage: os.loadavg()
    },
    memory: {
      total: totalMemory,
      free: freeMemory,
      used: usedMemory,
      usagePercent: Math.round((usedMemory / totalMemory) * 10000) / 100
    },
    // Interface names only: IP/MAC addresses are not exposed.
    network: Object.keys(os.networkInterfaces()).map((name) => ({ name }))
  };

  metricsCache.system = metrics;
  metricsCache.lastUpdated = now;
  
  return metrics;
}

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'Cloud Monitoring Service',
    cloud_providers: { aws: 'not_implemented', azure: 'not_implemented' },
    timestamp: new Date().toISOString(),
    port: PORT,
    version: '1.0.0'
  });
});

// System metrics endpoint
app.get('/api/cloud-monitoring/system', requireAdminJwt, (req, res) => {
  try {
    const metrics = getSystemMetrics();
    res.json({
      success: true,
      data: metrics
    });
  } catch (error) {
    console.error('Error getting system metrics:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get system metrics'
    });
  }
});

// Process metrics endpoint
app.get('/api/cloud-monitoring/process', requireAdminJwt, (req, res) => {
  try {
    const processMetrics = {
      timestamp: new Date().toISOString(),
      pid: process.pid,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      memory: process.memoryUsage(),
      uptime: process.uptime(),
      resourceUsage: process.resourceUsage ? process.resourceUsage() : null,
      cpuUsage: process.cpuUsage()
    };
    
    res.json({
      success: true,
      data: processMetrics
    });
  } catch (error) {
    console.error('Error getting process metrics:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get process metrics'
    });
  }
});

// Service health aggregation endpoint
app.get('/api/cloud-monitoring/services', requireAdminJwt, async (req, res) => {
  const services = [
    { name: 'api-gateway', port: 3080 },
    { name: 'auth-service', port: 3001 },
    { name: 'ticket-service', port: 3002 },
    { name: 'analytics-service', port: 3003 },
    { name: 'user-service', port: 3004 },
    { name: 'tenant-service', port: 3005 },
    { name: 'workflow-service', port: 3006 },
    { name: 'reports-service', port: 3007 },
    { name: 'knowledge-base-service', port: 3008 },
    { name: 'notification-service', port: 3009 },
    { name: 'files-service', port: 3010 },
    { name: 'configuration-service', port: 3011 },
    { name: 'cmdb-service', port: 3012 },
    { name: 'cloud-monitoring-service', port: 3013 },
    { name: 'api-security-service', port: 3014 },
    { name: 'docs-engine', port: 3015 },
    { name: 'sla-service', port: 3016 },
    { name: 'ai-assistant', port: 3017 },
    { name: 'integration-engine', port: 3018 },
    { name: 'search-service', port: 3019 },
    { name: 'board-service', port: 3020 },
    { name: 'websocket-service', port: 3021 },
    { name: 'sso-service', port: 3030 },
    { name: 'ai-enhanced-service', port: 3031 },
    { name: 'advanced-analytics-service', port: 3032 },
    { name: 'security-hardening-service', port: 3033 },
    { name: 'performance-optimization-service', port: 3034 },
    { name: 'intelligent-ops-center', port: 3040 },
    { name: 'zero-trust-gateway', port: 3041 },
    { name: 'agent-assignment-service', port: 3042 }
  ];

  const results = await Promise.allSettled(
    services.map(async (service) => {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2000);
        
        const response = await fetch(`http://localhost:${service.port}/health`, {
          signal: controller.signal
        });
        
        clearTimeout(timeout);
        
        return {
          ...service,
          status: response.ok ? 'healthy' : 'unhealthy',
          statusCode: response.status
        };
      } catch (error) {
        return {
          ...service,
          status: 'unreachable',
          error: error.message
        };
      }
    })
  );

  const serviceStatuses = results.map((result, index) => 
    result.status === 'fulfilled' ? result.value : { ...services[index], status: 'error', error: result.reason?.message }
  );

  const summary = {
    total: services.length,
    healthy: serviceStatuses.filter(s => s.status === 'healthy').length,
    unhealthy: serviceStatuses.filter(s => s.status === 'unhealthy').length,
    unreachable: serviceStatuses.filter(s => s.status === 'unreachable' || s.status === 'error').length
  };

  res.json({
    success: true,
    data: {
      timestamp: new Date().toISOString(),
      summary,
      services: serviceStatuses
    }
  });
});

// Cloud provider integrations: honest status
app.get('/api/cloud-monitoring/providers', requireAdminJwt, (req, res) => {
  res.json({
    success: true,
    data: {
      aws: { status: 'not_implemented', note: 'CloudWatch is not integrated' },
      azure: { status: 'not_implemented', note: 'Azure Monitor is not integrated' }
    }
  });
});

// TCP reachability probe (1.5s timeout)
function probe(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (reachable) => { socket.destroy(); resolve(reachable); };
    socket.setTimeout(1500);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

// Infrastructure overview: each backing service is actually probed, not assumed up
app.get('/api/cloud-monitoring/infrastructure', requireAdminJwt, async (req, res) => {
  try {
    const targets = {
      postgresql: { host: process.env.DB_HOST || 'localhost', port: parseInt(process.env.DB_PORT, 10) || 5434, type: 'database' },
      redis: { host: process.env.REDIS_HOST || 'localhost', port: parseInt(process.env.REDIS_PORT, 10) || 6380, type: 'cache' },
      meilisearch: { host: process.env.MEILISEARCH_HOST || 'localhost', port: parseInt(process.env.MEILISEARCH_PORT, 10) || 7700, type: 'search' },
      prometheus: { host: process.env.PROMETHEUS_HOST || 'localhost', port: parseInt(process.env.PROMETHEUS_PORT, 10) || 9090, type: 'monitoring' },
      jaeger: { host: process.env.JAEGER_HOST || 'localhost', port: parseInt(process.env.JAEGER_PORT, 10) || 16686, type: 'tracing' }
    };
    const entries = await Promise.all(
      Object.entries(targets).map(async ([name, t]) => [name, { type: t.type, status: (await probe(t.host, t.port)) ? 'reachable' : 'unreachable' }])
    );
    res.json({
      success: true,
      data: { timestamp: new Date().toISOString(), services: Object.fromEntries(entries), system: getSystemMetrics() }
    });
  } catch (error) {
    console.error('Error getting infrastructure overview:', error.message);
    res.status(500).json({ success: false, error: 'Failed to get infrastructure overview' });
  }
});

// Start server
app.listen(PORT, () => {
  console.log('');
  console.log('☁️  === Cloud Monitoring Service ===');
  console.log(`📍 Service running on port ${PORT}`);
  console.log(`❤️ Health check: http://localhost:${PORT}/health`);
  console.log(`📊 Metrics: http://localhost:${PORT}/metrics`);
  console.log(`⏰ Started at: ${new Date().toISOString()}`);
  console.log('=====================================');
  console.log('');
});
