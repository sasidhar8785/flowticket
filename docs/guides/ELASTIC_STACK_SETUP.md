# FlowTicket Enterprise Observability - Unified Elastic Stack

## 🎯 Single Platform for ALL Observability

**ONE tool (Kibana) for EVERYTHING:**

| Feature | Access in Kibana | What It Replaced |
|---------|------------------|------------------|
| **APM & Tracing** | Observability → APM | Jaeger |
| **Service Maps** | Observability → APM → Service Map | Custom service-map.html |
| **Frontend Monitoring** | Observability → APM → flowticket-frontend | N/A |
| **Page-to-API Traces** | Observability → APM → Dependencies | Manual documentation |
| **Metrics & Dashboards** | Observability → Metrics | Prometheus + Grafana |
| **Logs** | Observability → Logs | Loki + Promtail |
| **Uptime Monitoring** | Observability → Uptime | Custom health checks |
| **SIEM & Security** | Security → Overview | Separate SIEM tools |
| **Alerting** | Management → Rules | Alertmanager |
| **ML Anomaly Detection** | Machine Learning | N/A |

---

## 🚀 Quick Access

| What | URL |
|------|-----|
| **Kibana (Everything)** | http://localhost:5601 |
| **Login** | `elastic` / `FlowTicket2026Secure` |

---

## 🗺️ Service Map with Page-to-API Mappings

The Elastic APM Service Map automatically shows connections between:
- **Browser (flowticket-frontend)** → API Gateway → Backend Services
- Each frontend page is tracked as a transaction
- API calls from each page create spans that link to backend services

### Viewing Page-to-API Mappings

1. **Go to**: Observability → APM → Service Map
2. **Look for**: `flowticket-frontend` node (browser icon)
3. **Click on a connection** to see:
   - Which pages call which APIs
   - Response times per endpoint
   - Error rates

### Frontend Pages Tracked

| Page | Transaction Name | APIs Called |
|------|-----------------|-------------|
| Dashboard | `Dashboard` | `/api/dashboard/*`, `/api/analytics/*` |
| Tickets List | `Tickets List` | `/api/tickets/*` |
| CMDB | `CMDB` | `/api/cmdb/*` |
| Analytics | `Analytics` | `/api/analytics/*`, `/api/reports/*` |
| Users | `Users` | `/api/users/*` |
| Settings | `Settings` | `/api/configuration/*` |

### Filtering by Page

1. Go to **Observability → APM → Services → flowticket-frontend**
2. Click on **Transactions** tab
3. Filter by transaction name (e.g., "Dashboard")
4. See all API calls made from that page

---

## 📊 Kibana Navigation

### APM & Distributed Tracing
**Menu → Observability → APM**
- Services list with health status
- Transaction traces (distributed tracing)
- Error tracking with stack traces
- Service dependencies

### Service Map
**Menu → Observability → APM → Service Map** (tab)
- Visual graph of all 30 microservices
- **Frontend browser node included**
- Dependency connections
- Performance metrics on each connection
- Click any service for details

### Infrastructure Metrics
**Menu → Observability → Metrics**
- Docker container metrics
- PostgreSQL database metrics
- Redis cache metrics
- System CPU/Memory/Disk

### Centralized Logs
**Menu → Observability → Logs**
- All service logs in one place
- Filter by service, level, timestamp
- Correlate with traces
- Full-text search

### Uptime Monitoring
**Menu → Observability → Uptime**
- All 30 services health status
- PostgreSQL, Redis, MeiliSearch status
- Response time monitoring
- Downtime alerts

### SIEM & Security
**Menu → Security → Overview**
- Security alerts dashboard
- Detection rules
- Timeline investigation
- Host/network analysis

### Alerting
**Menu → Management → Rules**
- Create alerts for any metric/log
- Email, Slack, PagerDuty integration
- Anomaly-based alerts

---

## ⚙️ Architecture

```
┌──────────────────────────────────────────────────────────────┐
│                         KIBANA                                │
│  (Single UI for APM, Metrics, Logs, SIEM, Alerts)            │
└──────────────────────────────────────────────────────────────┘
                              │
┌──────────────────────────────────────────────────────────────┐
│                      ELASTICSEARCH                            │
│              (Single data store for everything)               │
└──────────────────────────────────────────────────────────────┘
         │              │              │              │
    ┌────┴────┐   ┌────┴────┐   ┌────┴────┐   ┌────┴────┐
    │ APM     │   │Metricbeat│  │Filebeat │   │Heartbeat│
    │ Server  │   │(Metrics) │  │ (Logs)  │   │(Uptime) │
    └────┬────┘   └────┬────┘   └────┬────┘   └────┬────┘
         │              │              │              │
┌──────────────────────────────────────────────────────────────┐
│                  30 FlowTicket Microservices                  │
│     + PostgreSQL + Redis + MeiliSearch + Docker              │
└──────────────────────────────────────────────────────────────┘
```

---

## 🐳 Running Services

```bash
# Start Elastic Stack
cd backend-ex/monitoring
docker-compose -f docker-compose.elastic.yml up -d

# Start FlowTicket (with APM)
cd backend-ex
pm2 start ecosystem.config.cjs
```

### Verify All Running
```bash
docker ps --format "table {{.Names}}\t{{.Status}}" | grep flowticket
```

Expected output:
```
flowticket-kibana           Up (healthy)
flowticket-elasticsearch    Up (healthy)
flowticket-apm-server       Up (healthy)
flowticket-metricbeat       Up
flowticket-filebeat         Up
flowticket-heartbeat        Up
flowticket-postgres-dedicated   Up (healthy)
flowticket-redis-dedicated      Up (healthy)
flowticket-meilisearch          Up (healthy)
```

---

## 📈 What Each Component Does

| Component | Purpose |
|-----------|---------|
| **Elasticsearch** | Stores ALL data (traces, metrics, logs, uptime) |
| **Kibana** | Single UI for visualization & analysis |
| **APM Server** | Receives traces from 30 microservices |
| **Metricbeat** | Collects Docker, PostgreSQL, Redis, System metrics |
| **Filebeat** | Collects logs from containers & PM2 |
| **Heartbeat** | Monitors service availability every 10s |

---

## 🔒 SIEM Features

### Pre-built Detection Rules
- Brute force attacks
- Suspicious authentication
- Anomalous network activity
- Data exfiltration patterns

### Custom Rules
- Create rules based on any log/metric pattern
- MITRE ATT&CK framework mapping
- Severity levels and automated response

### Investigation Timeline
- Drag-and-drop event correlation
- Query-based filtering
- Export to case management

---

## 🗺️ Service Map Configuration & Limitations

### How Service Map Works

The Elastic APM Service Map shows connections between services based on distributed tracing:

1. **Frontend RUM Agent** (`@elastic/apm-rum`) sends traces from the browser
2. **Backend APM Agent** (`elastic-apm-node`) sends traces from Node.js services
3. APM Server correlates traces using `traceparent` headers
4. Service Map visualizes the relationships

### Current Configuration

| Component | Status | Notes |
|-----------|--------|-------|
| **Frontend RUM** | ✅ Enabled | `@elastic/apm-rum` in browser |
| **API Gateway** | ✅ Trace Forwarding | Forwards `traceparent` headers |
| **Backend APM** | ⚠️ Disabled | Node.js 22 compatibility issues |

### What You'll See in Service Map

With the current configuration:
- ✅ `flowticket-frontend` (browser) node
- ✅ Browser → APM Server connection
- ⚠️ Backend services may not appear individually

### To Enable Full Backend Tracing (Optional)

The backend APM agent is disabled due to Node.js 22 compatibility issues with `elastic-apm-node`. To enable it:

1. **Set environment variable** in `backend-ex/.env`:
   ```bash
   APM_ENABLED=true
   ELASTIC_APM_SERVER_URL=http://localhost:8200
   ELASTIC_APM_SECRET_TOKEN=<your-apm-secret-token>
   ```

2. **Restart all services**:
   ```bash
   pm2 restart all
   ```

⚠️ **Note**: This may cause startup errors on Node.js 22. Consider:
- Downgrading to Node.js 20 LTS, OR
- Using OpenTelemetry instead of elastic-apm-node

### Alternative: Use Built-in Impact Analysis

FlowTicket has a custom Service Map that works without APM:
- **URL**: http://localhost:8080/service-map.html
- **API**: http://localhost:3040/api/impact-analysis/graph
- **Grafana**: http://localhost:3000/d/flowticket-servicemap

This shows all 34 services with 89 dependency connections based on configured dependencies.

---

## 🆚 Before vs After

### Before (Fragmented)
- Jaeger - Tracing only
- Prometheus - Metrics only
- Grafana - Dashboards only
- Loki - Logs only
- Alertmanager - Alerts only
- Custom service-map.html - Dependencies
- **6 different tools, 6 different UIs**

### After (Unified)
- **Kibana - EVERYTHING in ONE place**
- Single login, single UI
- Correlated data (trace → logs → metrics)
- Enterprise SIEM included
- ML anomaly detection included
- **1 tool, 1 UI, enterprise-grade**

---

## 📝 Credentials

```
Elasticsearch: elastic / FlowTicket2026Secure
Kibana:        elastic / FlowTicket2026Secure
APM Token:     <your-apm-secret-token>
```

---

## 🔧 Troubleshooting

```bash
# Check component status
docker ps | grep flowticket

# View logs
docker logs flowticket-elasticsearch
docker logs flowticket-kibana
docker logs flowticket-apm-server
docker logs flowticket-metricbeat
docker logs flowticket-filebeat
docker logs flowticket-heartbeat

# Check data in Elasticsearch
curl -u elastic:FlowTicket2026Secure http://localhost:9200/_cat/indices?v
```
