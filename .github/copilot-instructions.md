# FlowTicket - AI Agent Instructions

**Enterprise ticketing system** with 30 microservices, multi-tenant architecture, and Docker/K8s infrastructure. Built with React 18 + TypeScript frontend and Node.js microservices backend.

## Project status

FlowTicket is under active development and not yet hardened for production use. Review `docs/DEPLOYMENT.md` and `SECURITY.md` before exposing an instance to a network you do not control.

---

## 🏗️ Architecture Overview

**Frontend**: React 18 + TypeScript + Vite + shadcn/ui (Port 8080)
**Backend**: 30 Node.js microservices with centralized API Gateway (Port 3080)
**Database**: PostgreSQL (Port 5434) with Redis caching (Port 6380)
**Search**: MeiliSearch (Port 7700) for full-text search

### **Microservices (30 Services)**

| Port | Service | Description |
|------|---------|-------------|
| 3080 | api-gateway | Central routing, auth validation, rate limiting |
| 3001 | auth-service | JWT tokens, refresh rotation |
| 3002 | ticket-service | Ticket CRUD operations |
| 3003 | analytics-service | Dashboard metrics with RBAC |
| 3004 | user-service | User CRUD with strict RBAC |
| 3005 | tenant-service | Multi-tenant isolation |
| 3006 | workflow-service | Automation engine |
| 3007 | reports-service | Advanced reporting |
| 3008 | knowledge-base-service | KB articles |
| 3009 | notification-service | Email, Slack, Teams, SMS |
| 3010 | files-service | File uploads (10MB limit) |
| 3011 | configuration-service | System config |
| 3012 | cmdb-service | Config items with RBAC |
| 3013 | cloud-monitoring-service | Infrastructure monitoring |
| 3014 | api-security-service | OAuth, rate limiting |
| 3015 | docs-engine | API documentation |
| 3016 | sla-service | SLA policies, breach tracking |
| 3017 | ai-assistant | Chatbot features |
| 3018 | integration-engine | Third-party webhooks |
| 3019 | search-service | MeiliSearch integration |
| 3020 | board-service | Kanban board management |
| 3021 | websocket-service | Real-time WebSocket events |
| 3030 | sso-service | Google OAuth, per-tenant OpenID Connect (no SAML) |
| 3031 | ai-enhanced-service | AI-powered routing |
| 3032 | advanced-analytics-service | ML insights |
| 3033 | security-hardening-service | Security scans |
| 3034 | performance-optimization-service | Performance monitoring |
| 3040 | intelligent-ops-center | Operations health, anomaly detection |
| 3041 | zero-trust-gateway | Security assessment, device tracking |
| 3042 | agent-assignment-service | Zone/region/device assignments |

**Observability Stack**:
- **Prometheus** (9090) - Metrics collection & storage
- **Grafana** (3000) - Visualization dashboards (admin/admin)
- **Jaeger** (16686) - Distributed tracing
- **Loki** (3100) - Log aggregation
- **Alertmanager** (9093) - Alert management

**Service Map & Impact Analysis** (Port 3040):
- Interactive UI: `http://localhost:8080/service-map.html`
- Grafana Dashboard: `http://localhost:3000/d/flowticket-servicemap`
- API: `http://localhost:3040/api/impact-analysis/*`

---

## 🗺️ Service Map & Impact Analysis

**Dynamic dependency analysis** - NOT mock data. Uses graph traversal algorithms at runtime.

### **Impact Analysis API Endpoints**

| Endpoint | Description |
|----------|-------------|
| `GET /api/impact-analysis/services` | List all 34 configured services with metadata |
| `GET /api/impact-analysis/services/live` | **Only running services (filtered by Prometheus)** |
| `GET /api/impact-analysis/health` | **Health status of all services (running/down/unknown)** |
| `GET /api/impact-analysis/downstream/:service` | What breaks if service fails (blast radius) |
| `GET /api/impact-analysis/upstream/:service` | What the service depends on |
| `GET /api/impact-analysis/graph` | Full graph data (34 nodes, 89 edges) |
| `GET /api/impact-analysis/diagram` | Mermaid diagram for documentation |
| `GET /api/impact-analysis/report/:service` | Complete impact report |

### **Impact Groups**

| Level | Services | Blast Radius |
|-------|----------|--------------|
| **Critical** | api-gateway, auth-service, postgresql, redis | 100% system impact |
| **High** | ticket-service, user-service, tenant-service, notification-service | 60-80% |
| **Medium** | workflow-service, sla-service, search-service, board-service | 20-40% |
| **Low** | docs-engine, files-service, ai-assistant | 5-15% |

### **Key Files**

| File | Purpose |
|------|---------|
| `backend-ex/shared/service-dependencies.json` | Service dependency configuration (source of truth) |
| `backend-ex/microservices/intelligent-ops-center/impact-analysis.js` | Impact Analysis Engine |
| `backend-ex/monitoring/grafana/dashboards/service-map.json` | Grafana dashboard |
| `public/service-map.html` | Interactive web UI (Vis.js) |

### **Example: PostgreSQL Failure Impact**
\`\`\`bash
curl http://localhost:3040/api/impact-analysis/downstream/postgresql
# Returns: 27 affected services with full dependency paths
\`\`\`

### **Adding a New Service to Service Map**
Service map is **NOT auto-discovered**. When adding a new microservice:

1. **Add to dependencies config**: \`backend-ex/shared/service-dependencies.json\`
2. **Add to PM2**: \`backend-ex/ecosystem.config.cjs\`
3. **Add to Prometheus**: \`backend-ex/monitoring/prometheus/prometheus.yml\`
4. **Restart**: \`pm2 restart intelligent-ops-center\`

---

## 📊 Enterprise Analytics Dashboard System

**Grafana/Kibana-style dashboard builder** - Drag-drop panels, custom queries, tenant auto-provisioning.

### **Dashboard Features**
- **Visualization Types**: Stat cards, line charts, bar charts, pie charts, area charts, tables, gauges
- **Custom Date Range Picker**: Quick presets (Last 15m, 1h, 24h, 7d, 30d) + Custom from/to with calendar UI
- **Dashboard Templates**: 4 pre-built templates auto-provisioned per tenant
- **Drag-Drop Grid Layout**: React-grid-layout with resizable panels
- **Rate Limit Bypass**: Global admins exempt from rate limiting for dashboard queries

### **Dashboard Templates (Auto-Provisioned)**

| Template | Panels | Description |
|----------|--------|-------------|
| Executive Overview | 12 | KPIs, trends, SLA compliance for leadership |
| Operations Command Center | 8 | Real-time ops metrics, alerts, queue status |
| Team Performance | 8 | Agent productivity, workload distribution |
| Service Desk Metrics | 9 | Resolution times, satisfaction scores |

### **Query Format (NEW)**
Dashboard panels use structured query format:
\`\`\`javascript
{
  queries: [{
    dataSource: 'tickets', // tickets, users, sla, kb, cmdb
    metrics: [{ field: '*', aggregation: 'count', alias: 'total' }],
    groupBy: 'status',
    filters: { status: ['open', 'in_progress'] },
    orderBy: { field: 'total', direction: 'DESC' }
  }]
}
\`\`\`

### **Key Dashboard Files**

| File | Purpose |
|------|---------|
| \`backend-ex/scripts/seed-dashboard-templates.cjs\` | Dashboard template seeding |
| \`backend-ex/scripts/provision-tenant-dashboards.cjs\` | Auto-provision for tenants |
| \`backend-ex/microservices/reports-service/server.js\` | Dashboard API & query execution |
| \`src/pages/dashboard/EnterpriseAnalytics.tsx\` | Dashboard viewer component |
| \`src/components/dashboard/DashboardHeader.tsx\` | Time range controls & custom date picker |

### **Dashboard Provisioning Commands**
\`\`\`bash
# Seed templates to database
cd backend-ex && node scripts/seed-dashboard-templates.cjs

# Provision dashboards for specific tenant
node scripts/provision-tenant-dashboards.cjs --tenant <tenant-id>

# Provision for all tenants
node scripts/provision-tenant-dashboards.cjs --all
\`\`\`

---

## 🔑 Critical Development Patterns

### **Multi-Tenant Architecture (P0 Security)**
All queries MUST include \`tenant_id\` filtering:

\`\`\`javascript
// backend-ex/shared/central-auth.js
if (headerTenantId && headerTenantId !== user.tenantId) {
  return res.status(403).json({ 
    success: false,
    message: 'Access denied. Cannot access data from other tenants.'
  });
}

// In microservices
const results = await pool.query(
  'SELECT * FROM tickets WHERE tenant_id = \$1 AND id = \$2',
  [req.user.tenantId, ticketId]
);
\`\`\`

**Tenant IDs:**
- Production: \`10000000-0000-0000-0000-000000000001\`
- Dev/Test: \`tenant_1\`

### **Role-Based Access Control (RBAC)**

| Role | Permissions |
|------|------------|
| \`global_admin\` | Full access, can switch tenants |
| \`tenant_admin\` | Full access within own tenant |
| \`agent\` | Tickets, CMDB (no user management) |
| \`viewer\` | Read-only assigned tickets |

### **Database Schema (DB ≠ API)**
\`\`\`sql
-- Tickets: DB uses assigned_to, created_by (not assignee_id, creator_id)
-- Users: roles in tenant_memberships table, not users table
-- CMDB: status is ENUM, cast with ::text
-- KB: Table is kb_articles, not articles
\`\`\`

---

## 🚀 Quick Start

\`\`\`bash
# Start infrastructure
cd backend-ex && docker-compose up -d postgres redis meilisearch

# Start all services 
cd backend-ex && pm2 start ecosystem.config.cjs

# Frontend
npm run dev

# Access: http://localhost:8080
\`\`\`

### **Useful Commands**
\`\`\`bash
pm2 list                          # Check services
pm2 logs <service-name>           # View logs
pm2 restart <service-name>        # Restart service
curl http://localhost:3001/health # Health check
\`\`\`

---

## 📁 Project Structure

\`\`\`
flow-ticket-verse/
├── src/                          # React frontend
│   ├── components/               # Reusable UI components
│   ├── pages/                    # Route-based pages
│   ├── services/                 # API service classes
│   └── contexts/                 # React contexts
├── backend-ex/                   # Backend services
│   ├── microservices/            # 30 individual services
│   ├── shared/                   # Common utilities
│   ├── database/                 # Schema, migrations
│   └── ecosystem.config.cjs      # PM2 configuration
├── docs/                         # Documentation
├── k8s/                          # Kubernetes manifests
└── tests/                        # Test files
\`\`\`

---

## 🔧 Key Files

| File | Purpose |
|------|---------|
| \`backend-ex/ecosystem.config.cjs\` | PM2 service configuration |
| \`backend-ex/shared/central-auth.js\` | Central authentication middleware |
| \`backend-ex/shared/service-dependencies.json\` | Service dependency map (34 services, 89 edges) |
| \`backend-ex/microservices/intelligent-ops-center/impact-analysis.js\` | Impact Analysis Engine |
| \`backend-ex/microservices/reports-service/server.js\` | Dashboard API & analytics queries |
| \`backend-ex/scripts/seed-dashboard-templates.cjs\` | Dashboard template seeding |
| \`backend-ex/scripts/provision-tenant-dashboards.cjs\` | Tenant dashboard auto-provisioning |
| \`backend-ex/database/schema.sql\` | Database schema |
| \`src/lib/api-client.ts\` | Frontend API client |
| \`src/pages/dashboard/EnterpriseAnalytics.tsx\` | Dashboard viewer component |
| \`vite.config.ts\` | Vite/proxy configuration |

---

## 🚨 Development Guidelines

1. **Always filter by tenant_id** - Security requirement
2. **Use TypeScript strictly** - No \`any\` types
3. **Follow microservice independence** - Services communicate via API Gateway
4. **Check database column names** - They differ from API field names
5. **Test tenant isolation** - Critical for multi-tenant security

When working on this codebase, prioritize **enterprise-grade quality**, **multi-tenant security**, and **microservice architecture patterns**.
