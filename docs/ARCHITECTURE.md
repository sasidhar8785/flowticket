# FlowTicket Architecture

## 📋 System Overview

FlowTicket is a multi-tenant ticketing platform built with a microservices architecture, featuring **30 specialized services**, multi-tenant capabilities, and advanced AI integration.

### Architecture Principles
- **Microservices**: Loosely coupled, independently deployable services
- **Multi-Tenant**: Complete tenant isolation at database and application level
- **Event-Driven**: Asynchronous communication via message queues
- **API-First**: RESTful APIs with comprehensive documentation
- **Security-First**: Zero-trust security model with JWT authentication
- **Performance-Optimized**: Redis caching, database optimization, clustering
- **Observable**: Full-stack observability with Prometheus, Grafana, Jaeger, Loki, SIEM

---

## 🎯 Core Architecture

### Service Architecture Diagram
```
┌─────────────────────────────────────────────────────────────────┐
│                    Load Balancer (HAProxy/Nginx)               │
└─────────────────────────┬───────────────────────────────────────┘
                          │
┌─────────────────────────▼───────────────────────────────────────┐
│                    API Gateway (Port 3080)                     │
│               Rate Limiting, Authentication, Routing           │
└─────────────────────────┬───────────────────────────────────────┘
                          │
          ┌───────────────┼───────────────┬───────────────┐
          │               │               │               │
┌─────────▼───────┐ ┌─────▼─────┐ ┌───────▼───────┐ ┌─────▼───────┐
│  Core Services  │ │AI Services│ │Enterprise Svcs│ │Security Svcs│
│                 │ │           │ │               │ │             │
│ • Auth (3001)   │ │• Assistant│ │• CMDB (3012)  │ │• IOC (3040) │
│ • Tickets(3002) │ │  (3017)   │ │• SLA (3016)   │ │• ZTG (3041) │
│ • Analytics     │ │• Enhanced │ │• Board (3020) │ │• Security   │
│   (3003)        │ │  (3031)   │ │• Search(3019) │ │  (3033)     │
│ • Users (3004)  │ │• Advanced │ │• WebSocket    │ │• Agent      │
│ • Tenants(3005) │ │  Analytics│ │  (3021)       │ │  Assign     │
│ • Workflow      │ │  (3032)   │ │• SSO (3030)   │ │  (3042)     │
│   (3006)        │ └───────────┘ │• Files (3010) │ └─────────────┘
│ • Reports(3007) │               │• Integration  │
│ • KB (3008)     │               │  (3018)       │
│ • Notifications │               │• Docs (3015)  │
│   (3009)        │               │• Cloud Mon.   │
│ • Config (3011) │               │  (3013)       │
└─────────────────┘               └───────────────┘
```

### 30 Microservices Port Map

| Port | Service | Description |
|------|---------|-------------|
| 3080 | api-gateway | Central routing, auth validation |
| 3001 | auth-service | JWT tokens, refresh rotation |
| 3002 | ticket-service | Ticket CRUD operations |
| 3003 | analytics-service | Dashboard metrics |
| 3004 | user-service | User management, RBAC |
| 3005 | tenant-service | Multi-tenant isolation |
| 3006 | workflow-service | Automation engine |
| 3007 | reports-service | Report generation & Dashboard API |
| 3008 | knowledge-base-service | KB articles |
| 3009 | notification-service | Multi-channel notifications |
| 3010 | files-service | File uploads (10MB) |
| 3011 | configuration-service | System configuration |
| 3012 | cmdb-service | Configuration items |
| 3013 | cloud-monitoring-service | Infrastructure monitoring |
| 3014 | api-security-service | OAuth, rate limiting |
| 3015 | docs-engine | API documentation |
| 3016 | sla-service | SLA policies, tracking |
| 3017 | ai-assistant | Chatbot features |
| 3018 | integration-engine | Third-party webhooks |
| 3019 | search-service | MeiliSearch integration |
| 3020 | board-service | Kanban boards |
| 3021 | websocket-service | Real-time events |
| 3030 | sso-service | Single Sign-On |
| 3031 | ai-enhanced-service | Smart routing |
| 3032 | advanced-analytics-service | ML insights |
| 3033 | security-hardening-service | Security scans |
| 3034 | performance-optimization-service | Performance |
| 3040 | intelligent-ops-center | Ops health, anomaly detection |
| 3041 | zero-trust-gateway | Security, device tracking |
| 3042 | agent-assignment-service | Zone assignments |
| 3043 | mcp-service | MCP server for AI assistants (public path `/mcp`, see [MCP guide](guides/MCP_SERVER.md)) |

### Observability & Monitoring Stack

| Port | Service | Description |
|------|---------|-------------|
| 9090 | Prometheus | Metrics collection & storage |
| 3000 | Grafana | Visualization dashboards (admin/admin) |
| 16686 | Jaeger | Distributed tracing UI |
| 3100 | Loki | Log aggregation |
| 9093 | Alertmanager | Alert management & routing |

**Grafana Dashboards** (5 dashboards in FlowTicket folder):
1. **Service Overview** - Service health, request rates, errors, latency, DB pools
2. **Security & SIEM** - Failed logins, brute force, SQL injection, audit logs
3. **Business Metrics** - Tickets, SLAs, cache hit rate, resolution time
4. **System Overview** - Infrastructure health & resource utilization
5. **FlowTicket** - General overview dashboard

**Access URLs**:
- Grafana: http://localhost:3000 (admin/admin)
- Prometheus: http://localhost:9090
- Jaeger: http://localhost:16686
- Alertmanager: http://localhost:9093

### Data Layer Architecture
```
┌─────────────────────────────────────────────────────────────────┐
│                    Application Layer                           │
└─────────────────────────┬───────────────────────────────────────┘
                          │
┌─────────────────────────▼───────────────────────────────────────┐
│                    Caching Layer (Redis)                       │
│              Session Store, Query Cache, Pub/Sub               │
└─────────────────────────┬───────────────────────────────────────┘
                          │
┌─────────────────────────▼───────────────────────────────────────┐
│                  Database Layer (PostgreSQL)                   │
│                Multi-Tenant with Row-Level Security            │
│                                                                 │
│  Schemas:                                                       │
│  • tickets              • users               • analytics       │
│  • tenants              • workflows           • cmdb            │
│  • knowledge_base       • notifications       • ai_analysis     │
│  • security_events      • performance_metrics • audit_logs     │
└─────────────────────────────────────────────────────────────────┘
```

---
## 🔄 Automated SLA Monitoring System

### Background Jobs (No Manual Intervention Required)

The SLA service runs automated background jobs using **node-cron**:

#### 1. **SLA Breach Checker** - Every 5 Minutes
- **Schedule**: `*/5 * * * *` (every 5 minutes)
- **Function**: `checkSLABreaches()`
- **What it does**:
  - Scans all active tickets against SLA policies
  - Detects breached tickets (exceeded first response or resolution time)
  - Identifies at-risk tickets (80% of time consumed)
  - Automatically sends notifications to assigned agents
  - Escalates to specified assignees if escalation enabled
  - Records breach events in `sla_breaches` table

#### 2. **Daily SLA Report Generator** - 6:00 AM Daily
- **Schedule**: `0 6 * * *` (daily at 6 AM)
- **Function**: `generateDailySLAReport()`
- **What it does**:
  - Calculates SLA compliance percentages for last 24 hours
  - Generates metrics: total tickets, first response met, resolution met
  - Logs compliance reports per policy
  - Tracks trends over time

#### 3. **Initial Breach Check** - 10 Seconds After Startup
- Runs immediate breach check on service start
- Ensures no breaches missed during downtime

### How It Works

```javascript
// Scheduled automatically on service startup
cron.schedule('*/5 * * * *', checkSLABreaches);        // Every 5 minutes
cron.schedule('0 6 * * *', generateDailySLAReport);    // Daily at 6 AM
setTimeout(checkSLABreaches, 10000);                   // Initial check
```

### Breach Detection Logic

1. **Query active tickets** against SLA policies (matches priority)
2. **Calculate elapsed time** since ticket creation
3. **Compare against thresholds**:
   - First Response Time: Check if agent responded within limit
   - Resolution Time: Check if ticket resolved within limit
   - At-Risk: Flag if >80% of resolution time consumed
4. **Automatic actions**:
   - Log breach event
   - Send notification to assigned agent
   - Escalate if policy has escalation enabled
   - Update dashboard metrics

### Business Hours Support

- If `business_hours_only = true`, only counts time during business hours
- Configurable business days (Mon-Fri) and hours (9 AM - 5 PM)
- Timezone-aware calculations (UTC by default)

### Dashboard Real-Time Updates

The SLA dashboard automatically reflects:
- Total active policies
- Recent breaches (last 7 days)
- Tickets approaching breach (next 2-4 hours)
- Last updated timestamp

**No manual refresh or cron jobs needed from admin panel!**

---
## �️ Infrastructure Requirements

### Minimum Hardware Requirements

| Environment | CPU | RAM | Storage | Network |
|-------------|-----|-----|---------|---------|
| **Development** | 4 cores | 8GB | 50GB SSD | 100 Mbps |
| **Staging** | 8 cores | 16GB | 200GB SSD | 1 Gbps |
| **Production (Small)** | 16 cores | 32GB | 500GB SSD | 10 Gbps |
| **Production (Enterprise)** | 32+ cores | 64GB+ | 1TB+ NVMe | 10+ Gbps |

### Cloud VM Recommendations

| Cloud Provider | Development | Production |
|----------------|-------------|------------|
| **AWS** | t3.xlarge | m6i.2xlarge or larger |
| **Azure** | Standard_D4s_v3 | Standard_D8s_v4 or larger |
| **GCP** | n2-standard-4 | n2-standard-8 or larger |

### Network Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                              INTERNET                                   │
└────────────────────────────────┬────────────────────────────────────────┘
                                 │
┌────────────────────────────────▼────────────────────────────────────────┐
│                      WAF / DDoS Protection                              │
│                   (Cloudflare / AWS Shield)                             │
└────────────────────────────────┬────────────────────────────────────────┘
                                 │
┌────────────────────────────────▼────────────────────────────────────────┐
│                    Load Balancer (Public Subnet)                        │
│                   HAProxy / NGINX / AWS ALB                             │
│                       Ports: 80, 443                                    │
└────────────────────────────────┬────────────────────────────────────────┘
                                 │
          ┌──────────────────────┴──────────────────────┐
          │              VPC / Virtual Network          │
          │           CIDR: 10.0.0.0/16                 │
          │                                              │
  ┌───────▼────────┐                        ┌───────────▼─────────┐
  │ Public Subnet  │                        │ Private Subnet      │
  │ 10.0.1.0/24    │                        │ 10.0.2.0/24         │
  │                │                        │                     │
  │ • API Gateway  │◄───── VPN/Bastion ────►│ • Microservices     │
  │ • Frontend CDN │                        │ • Database Cluster  │
  │ • SSL/TLS Term │                        │ • Redis Cluster     │
  └────────────────┘                        │ • MeiliSearch       │
                                            └─────────────────────┘
```

### Database Configuration

#### SaaS Multi-Tenant (Shared Database)
```yaml
# Recommended for: Cost-efficient, up to 1000 tenants
database:
  type: PostgreSQL 15+
  instance: db.r6g.xlarge (AWS) / Standard_E4s_v5 (Azure)
  storage: 500GB - 2TB gp3/Premium SSD
  iops: 3000-10000
  connections: 500 max
  
  configuration:
    shared_buffers: 8GB (25% of RAM)
    effective_cache_size: 24GB (75% of RAM)
    work_mem: 256MB
    maintenance_work_mem: 2GB
    max_connections: 500
    max_parallel_workers: 8
    
  high_availability:
    replicas: 2 (read replicas for analytics)
    failover: automatic
    backup: daily + point-in-time recovery
```

#### On-Premise / Dedicated Tenant
```yaml
# Recommended for: Enterprise customers requiring data isolation
database:
  type: PostgreSQL 15+ per tenant
  isolation: Separate database per tenant
  
  scaling:
    horizontal: Add databases as tenants grow
    vertical: Upgrade instance as data grows
```

### Microservices Database Strategy

Each microservice can use its own database for true isolation:

```
┌────────────────────────────────────────────────────────────────────────┐
│                     Microservices Database Pattern                     │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│   ┌─────────────┐    ┌─────────────┐    ┌─────────────┐              │
│   │ticket-service│   │user-service │   │analytics-svc│              │
│   └──────┬──────┘    └──────┬──────┘   └──────┬──────┘              │
│          │                  │                  │                      │
│          ▼                  ▼                  ▼                      │
│   ┌─────────────┐    ┌─────────────┐    ┌─────────────┐              │
│   │ tickets_db  │    │  users_db   │    │analytics_db │              │
│   │ PostgreSQL  │    │ PostgreSQL  │    │  TimescaleDB│              │
│   └─────────────┘    └─────────────┘    └─────────────┘              │
│                                                                        │
│   ┌─────────────┐    ┌─────────────┐    ┌─────────────┐              │
│   │search-service│   │audit-service│   │ AI Services │              │
│   └──────┬──────┘    └──────┬──────┘   └──────┬──────┘              │
│          │                  │                  │                      │
│          ▼                  ▼                  ▼                      │
│   ┌─────────────┐    ┌─────────────┐    ┌─────────────┐              │
│   │ MeiliSearch │    │ audit_db    │    │  Vector DB  │              │
│   │   (NoSQL)   │    │ PostgreSQL  │    │  (Pinecone) │              │
│   └─────────────┘    └─────────────┘    └─────────────┘              │
│                                                                        │
└────────────────────────────────────────────────────────────────────────┘
```

**Configuration per Service:**
```javascript
// backend-ex/microservices/shared/database.js
// Each service can define its own DATABASE_URL in ecosystem.config.cjs

// Example: ticket-service with dedicated database
env: {
  DATABASE_URL: 'postgresql://user:pass@tickets-db:5432/tickets',
  REDIS_URL: 'redis://redis-cluster:6379/0'
}

// Example: analytics-service with TimescaleDB
env: {
  DATABASE_URL: 'postgresql://user:pass@timescale-db:5432/analytics',
  REDIS_URL: 'redis://redis-cluster:6379/1'
}

// Example: search-service with MeiliSearch
env: {
  MEILI_HOST: 'http://meilisearch:7700',
  MEILI_API_KEY: 'your-api-key'
}
```

### Redis Configuration
```yaml
redis:
  version: 7.x
  mode: Cluster (production) / Standalone (dev)
  memory: 4GB - 16GB
  
  databases:
    0: Session store
    1: Analytics cache
    2: Rate limiting
    3: Pub/Sub events
    
  persistence:
    rdb: enabled (every 5 min)
    aof: enabled (every second)
```

### VPN / Secure Access Requirements
```yaml
vpn:
  type: WireGuard / OpenVPN / AWS Client VPN
  
  access_rules:
    - Developers → Staging environment
    - DevOps → Production bastion host
    - DBA → Database read replicas only
    
  mfa: Required for all VPN access
  audit_logging: Enabled
```

---

## �🔧 Development Environment Setup

### Prerequisites
- **Node.js**: 18.x or higher
- **Docker**: 20.x or higher
- **PostgreSQL**: 15.x
- **Redis**: 7.x
- **Git**: Latest version

### Quick Start
```bash
# Clone repository
git clone https://github.com/sasidhar8785/flowticket.git
cd flowticket

# Install dependencies
npm install

# Start infrastructure
cd backend-ex
docker-compose up -d postgres redis

# Start all microservices
pm2 start ecosystem.config.cjs

# Start frontend (new terminal)
cd ..
npm run dev

# Access application
open http://localhost:8080
```

### Development Scripts
```bash
# Database management
npm run db:setup          # Initialize database
npm run db:migrate         # Run migrations
npm run db:seed           # Seed with test data
npm run db:reset          # Reset database

# Service management
npm run services:start    # Start all services
npm run services:stop     # Stop all services
npm run services:restart  # Restart all services
npm run services:logs     # View service logs

# Testing
npm run test              # Run all tests
npm run test:unit         # Unit tests only
npm run test:integration  # Integration tests
npm run test:e2e          # End-to-end tests

# Development utilities
npm run lint              # ESLint
npm run format            # Prettier
npm run type-check        # TypeScript check
npm run audit             # Security audit
```

---

## 🏗️ Microservices Architecture

### Service Categories

#### Core Business Services
1. **Auth Service (3001)**: Authentication, authorization, JWT management
2. **Ticket Service (3002)**: Ticket CRUD, status management, workflow
3. **User Service (3004)**: User management, teams, roles
4. **Tenant Service (3005)**: Multi-tenant isolation, configuration
5. **Analytics Service (3003)**: Metrics, reporting, dashboards

#### Workflow & Automation
6. **Workflow Service (3006)**: Business process automation
7. **Notification Service (3009)**: Multi-channel notifications
8. **Configuration Service (3011)**: System settings, custom fields

#### Knowledge & Content
9. **Knowledge Base Service (3008)**: Articles, search, categorization
10. **Reports Service (3007)**: Advanced reporting engine, Dashboard API & Analytics
11. **Files Service (3010)**: File uploads, attachments

#### Enterprise Features
12. **CMDB Service (3012)**: Configuration management database
13. **SLA Service (3022)**: Service level agreement monitoring
14. **SSO Service (3026)**: Single sign-on integration
15. **Security Service (3033)**: Security monitoring, compliance
16. **Enterprise Dashboards**: Grafana/Kibana-style dashboard builder with 4 templates

#### AI & Intelligence
16. **AI Assistant (3017)**: OpenAI/Claude integration
17. **AI Enhanced Service (3027)**: Advanced AI features
18. **Advanced Analytics (3028)**: Predictive analytics

#### Integration & Connectivity
19. **Search Service (3024)**: Full-text search across entities
20. **WebSocket Service (3023)**: Real-time updates
21. **Integration Engine (3015)**: Third-party integrations
22. **Board Service (3020)**: Kanban board functionality

#### Infrastructure & Monitoring
23. **Cloud Monitoring (3013)**: Infrastructure monitoring
24. **Performance Service (3034)**: Performance optimization
25. **Docs Engine (3014)**: Documentation generation
26. **API Security Service (3018)**: API security and validation

### Service Communication Patterns

#### Synchronous Communication
```javascript
// HTTP REST API calls
const response = await fetch(`http://ticket-service:3002/api/tickets/${id}`, {
  headers: {
    'Authorization': `Bearer ${token}`,
    'x-tenant-id': tenantId
  }
});
```

#### Asynchronous Messaging
```javascript
// Event publishing
await eventBus.publish('ticket.created', {
  ticketId: ticket.id,
  tenantId: ticket.tenant_id,
  userId: ticket.created_by,
  priority: ticket.priority
});

// Event handling
eventBus.subscribe('ticket.created', async (event) => {
  await notificationService.sendTicketCreatedNotification(event);
});
```

---

## 🗄️ Database Architecture

### Multi-Tenant Strategy
Row-Level Security (RLS) ensures complete tenant isolation:

```sql
-- Enable RLS on all tables
ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;

-- Create tenant isolation policy
CREATE POLICY tenant_isolation ON tickets
  FOR ALL
  TO PUBLIC
  USING (tenant_id = current_setting('app.current_tenant')::uuid);
```

### Database Schema Overview
```sql
-- Core entities
CREATE TABLE tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  domain VARCHAR(255) UNIQUE,
  settings JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id),
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255),
  role VARCHAR(50),
  profile JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id),
  title VARCHAR(500) NOT NULL,
  description TEXT,
  status VARCHAR(50) DEFAULT 'open',
  priority VARCHAR(20) DEFAULT 'medium',
  assignee_id UUID REFERENCES users(id),
  reporter_id UUID REFERENCES users(id),
  custom_fields JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Performance indexes
CREATE INDEX idx_tickets_tenant_status ON tickets(tenant_id, status);
CREATE INDEX idx_tickets_assignee ON tickets(assignee_id);
CREATE INDEX idx_tickets_created_at ON tickets(created_at);
```

### Migration Strategy
```javascript
// migration-template.js
const migration = {
  up: async (db) => {
    await db.query(`
      ALTER TABLE tickets 
      ADD COLUMN IF NOT EXISTS custom_field_values JSONB;
      
      CREATE INDEX IF NOT EXISTS idx_tickets_custom_fields 
      ON tickets USING GIN (custom_field_values);
    `);
  },
  
  down: async (db) => {
    await db.query(`
      DROP INDEX IF EXISTS idx_tickets_custom_fields;
      ALTER TABLE tickets DROP COLUMN IF EXISTS custom_field_values;
    `);
  }
};

module.exports = migration;
```

---

## 🔐 Security Architecture

### Authentication Flow
```
1. User Login → Auth Service
2. Verify Credentials → Database
3. Generate JWT + Refresh Token
4. Return Tokens → Client
5. Client Stores Tokens (HttpOnly Cookies)
6. API Requests Include JWT
7. Gateway Validates JWT
8. Forward to Microservice
```

### JWT Token Structure
```javascript
{
  "header": {
    "alg": "HS256",
    "typ": "JWT"
  },
  "payload": {
    "sub": "user-uuid",
    "email": "user@company.com",
    "role": "admin",
    "tenantId": "tenant-uuid",
    "permissions": ["ticket.read", "ticket.write"],
    "iat": 1640995200,
    "exp": 1640998800
  }
}
```

### Multi-Tenant Security Model
```javascript
// Tenant isolation middleware
const enforceTenantIsolation = async (req, res, next) => {
  const tenantId = req.headers['x-tenant-id'] || req.user.tenantId;
  
  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant ID required' });
  }
  
  // Set tenant context for database queries
  await req.db.query('SET app.current_tenant = $1', [tenantId]);
  req.tenantId = tenantId;
  
  next();
};
```

---

## 🚀 Performance Architecture

### Caching Strategy
```javascript
// Multi-layer caching
class CacheManager {
  constructor() {
    this.redis = new Redis(process.env.REDIS_URL);
    this.localCache = new Map();
  }
  
  async get(key, options = {}) {
    // L1: Local cache (fastest)
    if (this.localCache.has(key)) {
      return this.localCache.get(key);
    }
    
    // L2: Redis cache
    const redisValue = await this.redis.get(key);
    if (redisValue) {
      const parsed = JSON.parse(redisValue);
      this.localCache.set(key, parsed);
      return parsed;
    }
    
    return null;
  }
  
  async set(key, value, ttl = 3600) {
    // Set in both caches
    this.localCache.set(key, value);
    await this.redis.setex(key, ttl, JSON.stringify(value));
  }
}
```

### Database Optimization
```javascript
// Connection pooling
const pool = new Pool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  max: 20, // Maximum connections
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

// Query optimization
const getTicketsOptimized = async (tenantId, filters) => {
  const cacheKey = `tickets:${tenantId}:${JSON.stringify(filters)}`;
  
  // Check cache first
  const cached = await cache.get(cacheKey);
  if (cached) return cached;
  
  // Optimized query with proper indexes
  const query = `
    SELECT t.*, u.name as assignee_name
    FROM tickets t
    LEFT JOIN users u ON t.assignee_id = u.id
    WHERE t.tenant_id = $1
    AND ($2::text IS NULL OR t.status = $2)
    ORDER BY t.created_at DESC
    LIMIT $3 OFFSET $4
  `;
  
  const result = await pool.query(query, [
    tenantId,
    filters.status,
    filters.limit || 10,
    filters.offset || 0
  ]);
  
  // Cache results
  await cache.set(cacheKey, result.rows, 300); // 5 minutes
  
  return result.rows;
};
```

---

## 🧪 Testing Strategy

### Unit Testing
```javascript
// Example unit test
const { TicketService } = require('../services/TicketService');
const mockDb = require('../__mocks__/database');

describe('TicketService', () => {
  let ticketService;
  
  beforeEach(() => {
    ticketService = new TicketService(mockDb);
  });
  
  test('createTicket should create ticket with proper tenant isolation', async () => {
    const ticketData = {
      title: 'Test Ticket',
      description: 'Test description',
      tenantId: 'test-tenant-id'
    };
    
    const result = await ticketService.createTicket(ticketData);
    
    expect(result.id).toBeDefined();
    expect(result.tenant_id).toBe(ticketData.tenantId);
    expect(mockDb.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO tickets'),
      expect.arrayContaining([ticketData.tenantId])
    );
  });
});
```

### Integration Testing
```javascript
// API integration test
const request = require('supertest');
const app = require('../app');

describe('Tickets API', () => {
  let authToken;
  
  beforeAll(async () => {
    // Get auth token
    const loginResponse = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'test@example.com',
        password: 'password123'
      });
    
    authToken = loginResponse.body.data.token;
  });
  
  test('GET /api/tickets should return tenant-specific tickets', async () => {
    const response = await request(app)
      .get('/api/tickets')
      .set('Authorization', `Bearer ${authToken}`)
      .set('x-tenant-id', 'test-tenant')
      .expect(200);
    
    expect(response.body.success).toBe(true);
    expect(Array.isArray(response.body.data.tickets)).toBe(true);
  });
});
```

### Load Testing
```javascript
// Performance test with Artillery
// artillery-config.yml
config:
  target: 'http://localhost:3080'
  phases:
    - duration: 60
      arrivalRate: 10
      name: "Warm up"
    - duration: 120
      arrivalRate: 50
      name: "Load test"
  variables:
    tenantId: "test-tenant"

scenarios:
  - name: "Create and retrieve tickets"
    weight: 70
    flow:
      - post:
          url: "/api/auth/login"
          json:
            email: "test@example.com"
            password: "password123"
          capture:
            - json: "$.data.token"
              as: "authToken"
      - post:
          url: "/api/tickets"
          headers:
            Authorization: "Bearer {{ authToken }}"
            x-tenant-id: "{{ tenantId }}"
          json:
            title: "Load test ticket {{ $randomString() }}"
            description: "Generated by load test"
      - get:
          url: "/api/tickets"
          headers:
            Authorization: "Bearer {{ authToken }}"
            x-tenant-id: "{{ tenantId }}"
```

---

## 📊 Monitoring & Observability

### Application Metrics
```javascript
// Prometheus metrics
const prometheus = require('prom-client');

// Custom metrics
const httpRequestDuration = new prometheus.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code', 'service'],
  buckets: [0.1, 0.3, 0.5, 0.7, 1, 3, 5, 7, 10]
});

const ticketOperations = new prometheus.Counter({
  name: 'ticket_operations_total',
  help: 'Total number of ticket operations',
  labelNames: ['operation', 'tenant_id']
});

// Middleware to collect metrics
const metricsMiddleware = (req, res, next) => {
  const start = Date.now();
  
  res.on('finish', () => {
    const duration = (Date.now() - start) / 1000;
    httpRequestDuration
      .labels(req.method, req.route?.path || req.path, res.statusCode, 'ticket-service')
      .observe(duration);
  });
  
  next();
};
```

### Structured Logging
```javascript
// Winston logger configuration
const winston = require('winston');

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: {
    service: 'ticket-service',
    version: process.env.APP_VERSION
  },
  transports: [
    new winston.transports.File({ filename: 'error.log', level: 'error' }),
    new winston.transports.File({ filename: 'combined.log' }),
    new winston.transports.Console({
      format: winston.format.simple()
    })
  ]
});

// Usage
logger.info('Ticket created', {
  ticketId: ticket.id,
  tenantId: ticket.tenant_id,
  userId: req.user.id,
  duration: Date.now() - startTime
});
```

---

## 🔄 Development Workflow

### Git Workflow
```bash
# Feature development
git checkout -b feature/ticket-ai-classification
git add .
git commit -m "feat: add AI ticket classification"
git push origin feature/ticket-ai-classification

# Create pull request
# Code review and approval
# Merge to main branch
```

### Code Standards
```javascript
// ESLint configuration
module.exports = {
  extends: [
    'eslint:recommended',
    '@typescript-eslint/recommended',
    'prettier'
  ],
  rules: {
    'no-console': 'warn',
    'prefer-const': 'error',
    '@typescript-eslint/no-unused-vars': 'error',
    '@typescript-eslint/explicit-function-return-type': 'warn'
  }
};
```

### API Development Pattern
```javascript
// Standard API route structure
const express = require('express');
const { body, validationResult } = require('express-validator');
const { authenticateToken, enforceTenantIsolation } = require('../middleware');

const router = express.Router();

router.post('/tickets', [
  authenticateToken,
  enforceTenantIsolation,
  body('title').isLength({ min: 1, max: 500 }).withMessage('Title is required'),
  body('description').optional().isLength({ max: 5000 }),
  body('priority').isIn(['low', 'medium', 'high', 'urgent']).withMessage('Invalid priority')
], async (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }
    
    // Business logic
    const ticket = await ticketService.createTicket({
      ...req.body,
      tenant_id: req.tenantId,
      created_by: req.user.id
    });
    
    // Success response
    res.status(201).json({
      success: true,
      data: ticket,
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    logger.error('Error creating ticket', { error: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      error: 'Internal server error'
    });
  }
});

module.exports = router;
```

---

## 📚 Additional Resources

### Development Tools
- **IDE**: VS Code with extensions for Node.js, Docker, Kubernetes
- **Database**: pgAdmin for PostgreSQL management
- **Cache**: Redis CLI for cache debugging
- **API Testing**: Postman or Insomnia
- **Monitoring**: PM2 Dashboard for process monitoring

### Learning Resources
- [Node.js Best Practices](https://github.com/goldbergyoni/nodebestpractices)
- [Microservices Patterns](https://microservices.io/patterns/)
- [PostgreSQL Performance](https://www.postgresql.org/docs/current/performance-tips.html)
- [Redis Documentation](https://redis.io/documentation)

### Community & Support
- **Slack**: #flow-ticket-dev
- **Documentation**: Internal wiki
- **Code Reviews**: GitHub pull requests
- **Bug Reports**: GitHub issues

---

**Architecture Guide Version:** 2.0  
**Last Updated:** December 29, 2025  
**Target Audience:** Developers, DevOps Engineers, System Architects