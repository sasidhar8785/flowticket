# Flow Ticket Verse - Concurrency, Scaling & Deadlock Handling Guide

## 📊 System Architecture Overview

Flow Ticket Verse uses a **microservices architecture** with 30 independent services managed by PM2. This design inherently supports horizontal scaling and fault isolation.

```
┌─────────────────────────────────────────────────────────────────┐
│                    Load Balancer (NGINX/HAProxy)                │
└─────────────────────────────────────────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────┐
│                    API Gateway (Port 3080)                      │
│              Rate Limiting │ Auth Validation │ Routing          │
└─────────────────────────────────────────────────────────────────┘
                               │
        ┌──────────────────────┼──────────────────────┐
        │                      │                      │
        ▼                      ▼                      ▼
  ┌──────────┐          ┌──────────┐          ┌──────────┐
  │ Service 1│          │ Service 2│          │ Service N│
  │(PM2 Fork)│          │(PM2 Fork)│          │(PM2 Fork)│
  └──────────┘          └──────────┘          └──────────┘
        │                      │                      │
        └──────────────────────┼──────────────────────┘
                               │
        ┌──────────────────────┼──────────────────────┐
        │                      │                      │
        ▼                      ▼                      ▼
  ┌──────────┐          ┌──────────┐          ┌──────────┐
  │PostgreSQL│          │  Redis   │          │MeiliSearch│
  │ (5434)   │          │ (6380)   │          │  (7700)   │
  └──────────┘          └──────────┘          └──────────┘
```

---

## 🚀 Handling 10,000 Concurrent Requests

### Current Default Configuration (Development)

Each service runs as a **single PM2 fork process** by default:

```javascript
// ecosystem.config.cjs - Default configuration
{
  name: 'ticket-service',
  instances: 1,           // Single instance
  exec_mode: 'fork',      // Fork mode (not cluster)
  max_memory_restart: '400M'
}
```

**Expected behavior with 10K requests:**
- Single instance can handle ~500-1000 requests/second (depends on complexity)
- Requests will queue at Node.js event loop level
- Response times will increase as queue grows
- Memory may spike, triggering PM2 restart if > 400MB

### 📈 Scaling for High Concurrency

#### Option 1: PM2 Cluster Mode (Recommended for Single Server)

```javascript
// ecosystem.config.cjs - Scaled configuration
{
  name: 'ticket-service',
  script: './microservices/ticket-service/server.js',
  instances: 'max',        // Use all CPU cores (or specify number like 4)
  exec_mode: 'cluster',    // Enable Node.js cluster mode
  max_memory_restart: '500M',
  
  // Load balancing configuration
  instance_var: 'INSTANCE_ID',
  
  // Graceful shutdown
  kill_timeout: 5000,
  wait_ready: true,
  listen_timeout: 10000,
  
  env: {
    NODE_ENV: 'production',
    PORT: 3002
  }
}
```

**Benefits:**
- Utilizes all CPU cores
- PM2 handles load balancing (round-robin)
- Automatic worker respawn on crash
- Zero-downtime reloads

**Example scaling for 10K requests:**
```bash
# Scale ticket-service to 4 instances
pm2 scale ticket-service 4

# Scale all services to max CPUs
pm2 scale all max

# Check current scaling
pm2 list
```

#### Option 2: Kubernetes Horizontal Pod Autoscaler (Production)

```yaml
# k8s/ticket-service-hpa.yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: ticket-service-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: ticket-service
  minReplicas: 2
  maxReplicas: 20
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70
  - type: Resource
    resource:
      name: memory
      target:
        type: Utilization
        averageUtilization: 80
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 30
      policies:
      - type: Pods
        value: 4
        periodSeconds: 60
    scaleDown:
      stabilizationWindowSeconds: 300
```

### 🔄 Request Flow Under Load

```
10,000 Requests
      │
      ▼
┌─────────────────────────────────────┐
│           API Gateway (3080)         │
│  ┌─────────────────────────────┐    │
│  │    Rate Limiter (Redis)     │    │
│  │  • 1000 req/min per IP      │    │
│  │  • 10000 req/min per tenant │    │
│  └─────────────────────────────┘    │
│  ┌─────────────────────────────┐    │
│  │    Connection Pool (50)     │    │
│  │    Request Queue (1000)     │    │
│  └─────────────────────────────┘    │
└─────────────────────────────────────┘
      │
      ▼ (Distributed to services)
┌─────────────────────────────────────┐
│         Service Instances           │
│  [Instance 1] [Instance 2] [...]    │
│      │            │                 │
│      ▼            ▼                 │
│  ┌─────────────────────────────┐    │
│  │   PostgreSQL Connection     │    │
│  │   Pool (20 per instance)    │    │
│  └─────────────────────────────┘    │
└─────────────────────────────────────┘
```

---

## 🔒 Deadlock Prevention & Handling

### 1. Database Transaction Deadlock Prevention

```javascript
// backend-ex/shared/database.js - Deadlock-aware transaction helper
const executeTransaction = async (operations, options = {}) => {
  const client = await pool.connect();
  const maxRetries = options.maxRetries || 3;
  const retryDelay = options.retryDelay || 100;
  
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await client.query('BEGIN');
      
      // Set transaction isolation level
      await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
      
      // Set lock timeout to prevent infinite waits
      await client.query('SET lock_timeout = \'5000ms\'');
      
      const result = await operations(client);
      
      await client.query('COMMIT');
      return result;
      
    } catch (error) {
      await client.query('ROLLBACK');
      
      // Check if it's a deadlock or lock timeout
      if (error.code === '40P01' || error.code === '55P03') {
        console.warn(`⚠️ Deadlock detected, attempt ${attempt}/${maxRetries}`);
        
        if (attempt < maxRetries) {
          // Exponential backoff with jitter
          const delay = retryDelay * Math.pow(2, attempt - 1) + Math.random() * 100;
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }
};
```

### 2. Consistent Lock Ordering

```javascript
// CORRECT: Always lock in consistent order (alphabetically by ID)
const transferTicket = async (fromAgentId, toAgentId, ticketId) => {
  // Sort IDs to ensure consistent lock order
  const [firstAgent, secondAgent] = [fromAgentId, toAgentId].sort();
  
  await executeTransaction(async (client) => {
    // Lock agents in consistent order
    await client.query(
      'SELECT * FROM users WHERE id IN ($1, $2) ORDER BY id FOR UPDATE',
      [firstAgent, secondAgent]
    );
    
    // Lock ticket
    await client.query(
      'SELECT * FROM tickets WHERE id = $1 FOR UPDATE',
      [ticketId]
    );
    
    // Perform transfer
    await client.query(
      'UPDATE tickets SET assigned_to = $1, updated_at = NOW() WHERE id = $2',
      [toAgentId, ticketId]
    );
  });
};
```

### 3. Optimistic Locking Pattern

```javascript
// Ticket update with optimistic locking
const updateTicketOptimistic = async (ticketId, updates, expectedVersion) => {
  const result = await pool.query(`
    UPDATE tickets 
    SET 
      title = COALESCE($2, title),
      description = COALESCE($3, description),
      status = COALESCE($4, status),
      version = version + 1,
      updated_at = NOW()
    WHERE id = $1 AND version = $5
    RETURNING *
  `, [ticketId, updates.title, updates.description, updates.status, expectedVersion]);
  
  if (result.rowCount === 0) {
    throw new Error('CONFLICT: Ticket was modified by another user');
  }
  
  return result.rows[0];
};
```

### 4. Redis Distributed Locks

```javascript
// backend-ex/shared/redis-lock.js
const acquireLock = async (lockKey, ttlMs = 10000) => {
  const lockValue = `${process.pid}-${Date.now()}`;
  
  const acquired = await redis.set(
    `lock:${lockKey}`,
    lockValue,
    'PX', ttlMs,      // Expiration in milliseconds
    'NX'              // Only set if not exists
  );
  
  return acquired ? lockValue : null;
};

const releaseLock = async (lockKey, lockValue) => {
  // Lua script for atomic check-and-delete
  const script = `
    if redis.call("get", KEYS[1]) == ARGV[1] then
      return redis.call("del", KEYS[1])
    else
      return 0
    end
  `;
  
  return await redis.eval(script, 1, `lock:${lockKey}`, lockValue);
};

// Usage example
const processTicketAssignment = async (ticketId, agentId) => {
  const lockKey = `ticket-assignment:${ticketId}`;
  const lockValue = await acquireLock(lockKey, 5000);
  
  if (!lockValue) {
    throw new Error('Could not acquire lock - assignment in progress');
  }
  
  try {
    // Perform assignment
    await assignTicket(ticketId, agentId);
  } finally {
    await releaseLock(lockKey, lockValue);
  }
};
```

---

## 📊 Connection Pool Configuration

### PostgreSQL Connection Pool

```javascript
// backend-ex/shared/database.js
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  
  // Pool size settings
  max: 20,                    // Maximum connections per service instance
  min: 2,                     // Minimum idle connections
  
  // Timeout settings
  connectionTimeoutMillis: 5000,  // Max time to wait for connection
  idleTimeoutMillis: 30000,       // Close idle connections after 30s
  
  // Statement timeout (prevent long-running queries)
  statement_timeout: 30000,       // 30 second query timeout
  
  // Connection validation
  query_timeout: 30000
});

// Monitor pool health
pool.on('error', (err) => {
  console.error('🔴 PostgreSQL pool error:', err);
});

pool.on('connect', () => {
  console.log('🟢 New PostgreSQL connection established');
});
```

### Redis Connection Pool

```javascript
// backend-ex/shared/redis.js
const Redis = require('ioredis');

const redis = new Redis({
  host: 'localhost',
  port: 6380,
  password: process.env.REDIS_PASSWORD,
  
  // Connection pool settings
  maxRetriesPerRequest: 3,
  retryDelayOnFailover: 100,
  
  // Timeouts
  connectTimeout: 10000,
  commandTimeout: 5000,
  
  // Auto-reconnect
  reconnectOnError: (err) => {
    const targetError = 'READONLY';
    if (err.message.includes(targetError)) {
      return true; // Reconnect for READONLY errors
    }
    return false;
  }
});
```

---

## 🛡️ Rate Limiting Configuration

### API Gateway Rate Limiter

```javascript
// backend-ex/api-gateway-direct.js
const rateLimit = require('express-rate-limit');
const RedisStore = require('rate-limit-redis');

// Per-IP rate limiting
const ipLimiter = rateLimit({
  store: new RedisStore({
    client: redis,
    prefix: 'rl:ip:'
  }),
  windowMs: 60 * 1000,      // 1 minute window
  max: 1000,                 // 1000 requests per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many requests from this IP, please try again later'
  }
});

// Per-tenant rate limiting
const tenantLimiter = rateLimit({
  store: new RedisStore({
    client: redis,
    prefix: 'rl:tenant:'
  }),
  windowMs: 60 * 1000,      // 1 minute window
  max: 10000,                // 10000 requests per minute per tenant
  keyGenerator: (req) => req.headers['x-tenant-id'] || 'anonymous',
  message: {
    success: false,
    error: 'Tenant rate limit exceeded'
  }
});

app.use(ipLimiter);
app.use(tenantLimiter);
```

---

## 📈 Monitoring & Alerting

### PM2 Monitoring

```bash
# Real-time monitoring dashboard
pm2 monit

# Check memory and CPU usage
pm2 status

# View logs for specific service
pm2 logs ticket-service --lines 100

# Check restart count (high restarts = potential memory leak)
pm2 list
```

### Health Check Endpoints

Every service exposes `/health` endpoint:

```javascript
app.get('/health', async (req, res) => {
  const health = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    checks: {}
  };
  
  // Check database connection
  try {
    await pool.query('SELECT 1');
    health.checks.database = 'connected';
  } catch (err) {
    health.checks.database = 'disconnected';
    health.status = 'degraded';
  }
  
  // Check Redis connection
  try {
    await redis.ping();
    health.checks.redis = 'connected';
  } catch (err) {
    health.checks.redis = 'disconnected';
    health.status = 'degraded';
  }
  
  res.status(health.status === 'healthy' ? 200 : 503).json(health);
});
```

---

## 🔧 Production Scaling Checklist

### For 10K+ Concurrent Requests:

1. **Scale PM2 Instances**
   ```bash
   # Scale critical services to cluster mode
   pm2 scale api-gateway 4
   pm2 scale ticket-service 4
   pm2 scale auth-service 2
   pm2 scale analytics-service 2
   ```

2. **Increase PostgreSQL Connections**
   ```sql
   -- In postgresql.conf
   max_connections = 500
   shared_buffers = 256MB
   effective_cache_size = 768MB
   ```

3. **Configure Redis for High Throughput**
   ```bash
   # In redis.conf
   maxclients 10000
   maxmemory 2gb
   maxmemory-policy allkeys-lru
   ```

4. **Add Load Balancer**
   ```nginx
   upstream api_gateway {
     least_conn;
     server localhost:3080 weight=5;
     server localhost:3081 weight=5;
     server localhost:3082 weight=5;
     server localhost:3083 weight=5;
   }
   ```

5. **Enable Request Queuing**
   ```javascript
   // Use Bull queue for heavy operations
   const Queue = require('bull');
   const ticketQueue = new Queue('ticket-processing', {
     redis: { port: 6380, host: 'localhost' }
   });
   ```

---

## 📊 Performance Benchmarks

| Scenario | Single Instance | 4 Instances (Cluster) | Expected p95 Latency |
|----------|-----------------|----------------------|---------------------|
| 100 req/s | ✅ Handles easily | ✅ Overkill | < 50ms |
| 1,000 req/s | ⚠️ Queue builds | ✅ Handles well | < 100ms |
| 5,000 req/s | ❌ Timeouts likely | ✅ Handles with queuing | < 200ms |
| 10,000 req/s | ❌ Service overload | ⚠️ Needs tuning | < 500ms |

---

## 🚨 Troubleshooting High Load Issues

### Symptoms and Solutions

| Symptom | Likely Cause | Solution |
|---------|--------------|----------|
| 502 Bad Gateway | Service crashed | Check PM2 logs, increase memory limit |
| 504 Gateway Timeout | Slow queries | Add database indexes, optimize queries |
| 429 Too Many Requests | Rate limit hit | Adjust rate limits or optimize client |
| Memory climbing | Memory leak | Enable --max-old-space-size, restart services |
| Connection refused | Pool exhausted | Increase pool size or scale instances |

### Quick Recovery Commands

```bash
# Restart all services
pm2 restart all

# Clear Redis cache if stale data
redis-cli -p 6380 -a "$REDIS_PASSWORD" FLUSHDB

# Check for long-running queries
psql -p 5434 -d flowticket -c "SELECT pid, query, state, query_start FROM pg_stat_activity WHERE state = 'active';"

# Kill stuck PostgreSQL connections
psql -p 5434 -d flowticket -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'idle' AND query_start < NOW() - INTERVAL '1 hour';"
```

---

*Last updated: December 2025*
*Flow Ticket Verse v2.0 - Enterprise Ticketing System*
