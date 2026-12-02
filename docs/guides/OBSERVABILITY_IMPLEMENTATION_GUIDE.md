# 🔍 Enterprise Observability Implementation Guide

## Overview

Complete 3-phase observability system implementation for Flow Ticket Verse with **structured logging**, **metrics collection**, **distributed tracing**, and **error tracking**.

---

## ✅ What's Been Implemented

### Phase 1: Structured Logging (Winston)
- ✅ Centralized logger (`shared/logger.js`)
- ✅ Request logging middleware (`shared/request-logger.js`)
- ✅ Enhanced health checks (`shared/health-check.js`)
- ✅ Multiple log transports (console, file, error-specific)
- ✅ Log rotation and retention
- ✅ Contextual logging (tenant, user, service)

### Phase 2: Metrics Collection (Prometheus)
- ✅ Comprehensive metrics utility (`shared/metrics.js`)
- ✅ HTTP request metrics (duration, total, errors)
- ✅ Database query metrics (duration, pool usage)
- ✅ Business metrics (tickets, SLA, auth, cache)
- ✅ Prometheus configuration with scraping
- ✅ Alert rules for critical conditions
- ✅ Alertmanager for Slack/email notifications

### Phase 3: Distributed Tracing & Advanced Monitoring
- ✅ OpenTelemetry integration (`shared/tracing.js`)
- ✅ Jaeger for distributed tracing
- ✅ Sentry error tracking (`shared/error-tracking.js`)
- ✅ Loki log aggregation
- ✅ Promtail log shipping
- ✅ Docker Compose monitoring stack

---

## 📁 Created Files

```
backend-ex/
├── shared/
│   ├── logger.js                    # Structured logging (Winston)
│   ├── request-logger.js            # HTTP request logging middleware
│   ├── metrics.js                   # Prometheus metrics collection
│   ├── tracing.js                   # OpenTelemetry distributed tracing
│   ├── error-tracking.js            # Sentry error capture
│   ├── health-check.js              # Enhanced health endpoints
│   ├── metrics-old.js               # Backup of original
│   ├── error-tracking-old.js        # Backup of original
│   └── health-check-old.js          # Backup of original
│
├── microservices/
│   └── example-observable-service/
│       └── server.cjs               # Fully instrumented example service
│
└── monitoring/
    ├── docker-compose.monitoring.yml   # All monitoring services
    ├── prometheus/
    │   ├── prometheus.yml              # Prometheus config (already existed)
    │   └── rules/
    │       └── alerts.yml              # Alert rules
    ├── alertmanager/
    │   └── alertmanager.yml            # Alert routing config
    ├── loki/
    │   └── loki-config.yml             # Log aggregation config
    └── promtail/
        └── promtail-config.yml         # Log shipper config
```

---

## 🚀 Quick Start Guide

### Step 1: Start Monitoring Infrastructure

```bash
cd backend-ex/monitoring
docker-compose -f docker-compose.monitoring.yml up -d
```

**What this starts:**
- **Prometheus** (port 9090) - Metrics collection
- **Grafana** (port 3000) - Visualization dashboards
- **Alertmanager** (port 9093) - Alert routing
- **Jaeger** (port 16686) - Distributed tracing
- **Loki** (port 3100) - Log aggregation
- **Promtail** - Log shipping

### Step 2: Update Your Microservice

Add observability to any microservice by following this pattern:

```javascript
// At the top of your server.cjs
const logger = require('../../shared/logger');
const { metricsMiddleware, setupMetricsEndpoint, businessMetrics } = require('../../shared/metrics');
const { setupTracing, tracingMiddleware, withSpan } = require('../../shared/tracing');
const { setupErrorTracking, setupErrorHandler, captureException } = require('../../shared/error-tracking');
const { requestLogger, errorLogger } = require('../../shared/request-logger');
const { createHealthCheckHandler } = require('../../shared/health-check');

const SERVICE_NAME = 'your-service-name';

// Initialize tracing FIRST (before other middleware)
setupTracing(SERVICE_NAME);

// Initialize error tracking
setupErrorTracking(app, {
  serviceName: SERVICE_NAME,
  enabled: process.env.SENTRY_ENABLED === 'true'
});

// Add middleware
app.use(requestLogger);           // Phase 1: Request logging
app.use(metricsMiddleware);      // Phase 2: Metrics collection
app.use(tracingMiddleware);      // Phase 3: Tracing context

// Setup endpoints
app.get('/health', createHealthCheckHandler({ pool }));
setupMetricsEndpoint(app);

// Your routes here...

// Error handlers (at the end)
app.use(errorLogger);
setupErrorHandler(app);
```

### Step 3: Use Observability Features in Your Code

**Logging:**
```javascript
logger.info('Operation started', { userId, tenantId });
logger.error('Operation failed', { error: err.message });
logger.logRequest(req, res, duration);
```

**Metrics:**
```javascript
businessMetrics.recordTicketOperation('create', 'high', 'bug', tenantId);
businessMetrics.recordSLABreach('critical', 'first_response', tenantId);
```

**Tracing:**
```javascript
await withSpan('business.complex_operation', {
  'operation.type': 'business',
  'tenant.id': tenantId
}, async (span) => {
  // Your code here
  span.setAttribute('custom.attribute', 'value');
});
```

**Error Tracking:**
```javascript
try {
  // Your code
} catch (error) {
  captureException(error, {
    tags: { operation: 'create_ticket' },
    extra: { ticketData: data }
  });
}
```

---

## 📊 Access Monitoring Dashboards

Once monitoring stack is running:

| Tool | URL | Purpose |
|------|-----|---------|
| **Grafana** | http://localhost:3000 | Visualization dashboards (admin/admin) |
| **Prometheus** | http://localhost:9090 | Metrics browser and queries |
| **Jaeger** | http://localhost:16686 | Distributed trace viewer |
| **Alertmanager** | http://localhost:9093 | Alert management |

---

## 🎯 Applying to Existing Services

### Option 1: Update Individual Services

For each microservice in `backend-ex/microservices/*/server.cjs`:

1. **Add imports** at the top (see Step 2 above)
2. **Initialize tracing** before middleware
3. **Add middleware** stack
4. **Replace console.log** with `logger.info/error/warn`
5. **Add metrics** where appropriate
6. **Add error tracking** to catch blocks

### Option 2: Use the Migration Script

Create a script to bulk-update services:

```bash
# Create migration script
cat > backend-ex/scripts/add-observability.sh << 'EOF'
#!/bin/bash
# Script to add observability to a microservice

SERVICE_PATH=$1

if [ -z "$SERVICE_PATH" ]; then
  echo "Usage: ./add-observability.sh <path-to-service-server.cjs>"
  exit 1
fi

echo "Adding observability to: $SERVICE_PATH"
echo "⚠️  Manual review required after automatic changes"
echo ""
echo "TODO for $SERVICE_PATH:"
echo "1. Add observability imports at top"
echo "2. Initialize setupTracing() before middleware"
echo "3. Add observability middleware"
echo "4. Replace console.log with logger"
echo "5. Add businessMetrics where relevant"
echo "6. Wrap critical operations in withSpan()"
echo "7. Add captureException() to catch blocks"
echo ""
echo "See: backend-ex/microservices/example-observable-service/server.cjs"
EOF

chmod +x backend-ex/scripts/add-observability.sh
```

### Example: Update SLA Service

```bash
# Open SLA service
cd backend-ex/microservices/sla-service

# Add at top of server.cjs:
const logger = require('../../shared/logger');
const { businessMetrics } = require('../../shared/metrics');
const { setupTracing, withSpan } = require('../../shared/tracing');

// Replace console.log statements:
# Before:
console.log('SLA breach detected:', ticket.id);

# After:
logger.warn('SLA breach detected', { 
  ticketId: ticket.id, 
  priority: ticket.priority 
});
businessMetrics.recordSLABreach(ticket.priority, 'first_response', ticket.tenant_id);

// Wrap breach detection in span:
await withSpan('sla.check_breaches', {
  'sla.policy_count': policies.length
}, async () => {
  // Breach detection logic
});
```

---

## 🔔 Configure Alerts

### Slack Alerts

1. Create Slack webhook:
   - Go to https://api.slack.com/apps
   - Create app → Incoming Webhooks
   - Copy webhook URL

2. Update Alertmanager config:
```yaml
# backend-ex/monitoring/alertmanager/alertmanager.yml
global:
  slack_api_url: 'https://hooks.slack.com/services/YOUR/WEBHOOK/URL'
```

3. Restart Alertmanager:
```bash
docker-compose -f backend-ex/monitoring/docker-compose.monitoring.yml restart alertmanager
```

### Email Alerts

Update `alertmanager.yml`:
```yaml
receivers:
  - name: 'email-alerts'
    email_configs:
      - to: 'team@company.com'
        from: 'alerts@yourdomain.com'
        smarthost: 'smtp.gmail.com:587'
        auth_username: 'alerts@yourdomain.com'
        auth_password: '<app-password>'
```

---

## 📈 Grafana Dashboard Setup

### Import Pre-built Dashboards

1. Go to http://localhost:3000
2. Login (admin/admin)
3. Click ➕ → Import
4. Enter dashboard IDs:
   - **Node.js Application**: `11159`
   - **PostgreSQL**: `9628`
   - **Redis**: `11835`
   - **Express.js**: `13715`

### Create Custom Dashboard

1. Click ➕ → Create Dashboard
2. Add Panel
3. Select Prometheus data source
4. Example queries:

**Request Rate:**
```promql
rate(http_requests_total[5m])
```

**Error Rate:**
```promql
rate(http_errors_total[5m]) / rate(http_requests_total[5m])
```

**Response Time (95th percentile):**
```promql
histogram_quantile(0.95, rate(http_request_duration_ms_bucket[5m]))
```

**SLA Breach Rate:**
```promql
rate(sla_breaches_total[10m])
```

**Active Tickets:**
```promql
tickets_active
```

---

## 🔍 Using Jaeger for Tracing

### View Traces

1. Go to http://localhost:16686
2. Select service from dropdown
3. Click "Find Traces"
4. Click on a trace to see:
   - Request flow across services
   - Database query timing
   - External API calls
   - Error details

### Useful Searches

- **Slow requests**: Min Duration > 2000ms
- **Errors only**: Tags → error=true
- **Specific tenant**: Tags → tenant.id=tenant_1
- **Specific operation**: Operation → business.create_ticket

---

## 📝 Using Loki for Logs

### Query Logs in Grafana

1. Go to http://localhost:3000
2. Explore → Select Loki
3. Example queries:

**All logs from service:**
```logql
{service="sla-service"}
```

**Error logs only:**
```logql
{service="sla-service"} |= "level\":\"error"
```

**Logs for specific tenant:**
```logql
{service="ticket-service"} |= "tenant_1"
```

**Slow requests:**
```logql
{job="flowticket"} |= "Slow request detected"
```

---

## 🧪 Testing Observability

### Test the Example Service

```bash
# Start example service
cd backend-ex
SERVICE_NAME=example-observable-service PORT=3099 node microservices/example-observable-service/server.cjs

# Test endpoints
curl http://localhost:3099/health
curl http://localhost:3099/metrics
curl http://localhost:3099/api/example
curl http://localhost:3099/api/test-error
curl http://localhost:3099/api/slow?delay=3000

# View logs
tail -f backend-ex/logs/combined.log

# View metrics
curl http://localhost:3099/metrics | grep http_requests

# View in Grafana
# http://localhost:3000 → Explore → Prometheus
# Query: http_requests_total{service="example-observable-service"}

# View traces in Jaeger
# http://localhost:16686 → Select "example-observable-service"
```

---

## 🚨 Common Alerts You'll Receive

Based on the alert rules, you'll be notified for:

| Alert | When | Severity |
|-------|------|----------|
| **ServiceDown** | Service unreachable for 2+ minutes | Critical |
| **HighErrorRate** | >10 errors/sec for 5+ minutes | Warning |
| **SlowRequests** | 95th percentile >2s for 10+ minutes | Warning |
| **DatabasePoolExhausted** | >5 waiting connections for 2+ minutes | Warning |
| **HighMemoryUsage** | >500MB for 5+ minutes | Warning |
| **HighSLABreachRate** | >2 breaches/sec for 5+ minutes | Warning |
| **HighAuthFailureRate** | >5 failures/sec for 3+ minutes | Warning |

---

## 🎓 Best Practices

### Logging
- ✅ Use structured logging (JSON) with context
- ✅ Include tenantId, userId in all logs
- ✅ Log at appropriate levels (info, warn, error)
- ✅ Don't log sensitive data (passwords, tokens)
- ✅ Use log sampling for high-volume endpoints

### Metrics
- ✅ Tag metrics with relevant labels (tenant, priority)
- ✅ Use histograms for timing data
- ✅ Use counters for events
- ✅ Use gauges for current state
- ✅ Keep cardinality reasonable (<1000 unique label combinations)

### Tracing
- ✅ Trace critical paths (ticket creation, SLA checks)
- ✅ Add meaningful span names and attributes
- ✅ Use sampling (0.1 = 10%) for high traffic
- ✅ Trace database queries and external calls
- ✅ Include business context in spans

### Error Tracking
- ✅ Capture all unhandled errors
- ✅ Add context (user, tenant, operation)
- ✅ Filter out expected errors (404s)
- ✅ Set up error budgets and alerts
- ✅ Review errors regularly

---

## 📊 Expected Overhead

| Feature | CPU Impact | Memory Impact |
|---------|-----------|---------------|
| Logging | 1-2% | 10-20MB |
| Metrics | 1-3% | 20-30MB |
| Tracing (10% sampling) | 1-2% | 15-25MB |
| Error Tracking | <1% | 5-10MB |
| **Total** | **~5-8%** | **~60-90MB** |

**Acceptable for enterprise monitoring.**

---

## 🔧 Troubleshooting

### Issue: Metrics not showing in Prometheus

**Check:**
```bash
# Is service exposing /metrics?
curl http://localhost:3016/metrics

# Is Prometheus scraping?
# Go to http://localhost:9090/targets
# Look for your service - should show "UP"

# Check Prometheus config
cat backend-ex/monitoring/prometheus/prometheus.yml
```

### Issue: Traces not appearing in Jaeger

**Check:**
```bash
# Is Jaeger running?
docker ps | grep jaeger

# Is tracing initialized?
# Check service logs for "Tracing initialized"

# Test Jaeger endpoint
curl http://localhost:14268/api/traces
```

### Issue: Logs not in Loki

**Check:**
```bash
# Is Promtail running?
docker ps | grep promtail

# Check Promtail logs
docker logs flowticket-promtail

# Are log files being created?
ls -lh backend-ex/logs/

# Test Loki API
curl http://localhost:3100/ready
```

---

## 🎯 Next Steps

1. **Apply to All Services** - Update all 30 microservices with observability
2. **Create Dashboards** - Build custom Grafana dashboards for your metrics
3. **Set Up Alerts** - Configure Slack/email for critical alerts
4. **Train Team** - Document how to use monitoring tools
5. **Establish SLOs** - Define service level objectives
6. **Create Runbooks** - Document response procedures for alerts
7. **Regular Review** - Weekly review of metrics, errors, and traces

---

## 📚 Documentation References

- [Winston Logging](https://github.com/winstonjs/winston)
- [Prometheus Best Practices](https://prometheus.io/docs/practices/)
- [OpenTelemetry JavaScript](https://opentelemetry.io/docs/instrumentation/js/)
- [Jaeger Tracing](https://www.jaegertracing.io/docs/)
- [Grafana Loki](https://grafana.com/docs/loki/latest/)
- [Sentry Error Tracking](https://docs.sentry.io/platforms/node/)

---

## 🎉 Success Criteria

You'll know observability is working when:

- ✅ All services expose `/health` and `/metrics` endpoints
- ✅ Grafana shows real-time metrics for all services
- ✅ Jaeger displays distributed traces across services
- ✅ Loki aggregates logs from all microservices
- ✅ Alerts fire when thresholds are breached
- ✅ Team can diagnose issues faster using traces and logs
- ✅ You can answer: "Why is this service slow?" in <5 minutes

---

**You now have enterprise-grade observability! 🚀**

For questions or issues, check logs first, then metrics, then traces. The answer is usually there.
