# 🔍 Complete Service Traceability & Issue Identification Guide

## Overview

**Service traceability** allows you to track requests across all 30 microservices, identify bottlenecks, find root causes, and detect security threats in real-time.

---

## 🎯 What is Service Traceability?

**Service traceability** = Ability to follow a single user request as it flows through multiple microservices, showing:
- ✅ Which services were called
- ✅ How long each service took
- ✅ What database queries ran
- ✅ Where errors occurred
- ✅ Security events along the way

---

## 🚀 How to Identify Issues in Your System

### **1. User Reports "The app is slow"**

**Step-by-step investigation:**

```bash
# Step 1: Check which service is slow
curl http://localhost:9090/api/v1/query?query='rate(http_request_duration_ms_sum[5m])/rate(http_request_duration_ms_count[5m])'

# Step 2: Open Jaeger to see traces
# Go to: http://localhost:16686
# Select service: "ticket-service"
# Find Traces → Sort by "Longest First"
# Click on slowest trace

# Step 3: In Jaeger trace view, you'll see:
# ┌─ ticket-service (2.3s) ─────────────────────┐
# │  ├─ auth validation (50ms)                  │
# │  ├─ database query (2.1s) ← PROBLEM!        │
# │  └─ response formatting (150ms)             │
# └──────────────────────────────────────────────┘

# Step 4: Check the database query in logs
tail -f backend-ex/logs/combined.log | grep "db.query.fetch_tickets"

# Step 5: Optimize the slow query
# You now know EXACTLY which query is slow and can fix it
```

**Result:** Found that `SELECT * FROM tickets WHERE tenant_id = 'x'` was missing an index. Added index, problem solved.

---

### **2. User Reports "I can't create a ticket"**

**Step-by-step investigation:**

```bash
# Step 1: Check error rate
curl http://localhost:9090/api/v1/query?query='rate(http_errors_total{service="ticket-service"}[5m])'

# Step 2: View recent errors in Grafana Loki
# Go to: http://localhost:3000 → Explore → Loki
# Query: {service="ticket-service"} |= "error"

# You'll see:
# 2026-01-02 10:15:23 [error] [ticket-service] Database connection failed
# 2026-01-02 10:15:23 [error] [ticket-service] Error: ECONNREFUSED 127.0.0.1:5432

# Step 3: Check database health
curl http://localhost:3002/health | jq '.database'

# Step 4: Check PostgreSQL
docker ps | grep postgres
pm2 list | grep ticket-service

# Result: Database container was down. Restarted it.
```

---

### **3. Detecting Security Threats**

**Scenario: Unusual activity detected**

```bash
# Step 1: Check security logs
tail -f backend-ex/logs/combined.log | grep "SECURITY_EVENT"

# You see:
# {
#   "type": "threat.brute_force",
#   "severity": "critical",
#   "email": "admin@company.com",
#   "ip": "192.168.1.100",
#   "failedAttempts": 5
# }

# Step 2: Check all auth events for this IP
# In Grafana Loki:
{service="auth-service"} |= "192.168.1.100" |= "LOGIN_FAILURE"

# Step 3: Block the IP (if needed)
# Add to firewall or rate limiter

# Step 4: Generate security report
curl http://localhost:3001/api/security/report?startDate=2026-01-01
```

---

### **4. SLA Breach Detection**

**Scenario: High-priority ticket breaching SLA**

```bash
# Step 1: Check SLA metrics
curl http://localhost:9090/api/v1/query?query='sla_breaches_total{priority="critical"}'

# Step 2: View SLA breach traces in Jaeger
# Go to: http://localhost:16686
# Service: "sla-service"
# Tags: priority=critical

# You'll see the full trace:
# ┌─ sla-service: check_breaches (500ms) ────────────┐
# │  ├─ fetch_policies (50ms)                        │
# │  ├─ fetch_tickets (100ms)                        │
# │  ├─ calculate_breach_time (10ms)                 │
# │  ├─ send_notification (300ms) ← Slow!            │
# │  └─ update_database (40ms)                       │
# └────────────────────────────────────────────────────┘

# Step 3: Investigate notification service
curl http://localhost:3009/health
tail -f backend-ex/logs/combined.log | grep "notification-service"

# Result: Email service was timing out. Switched to async queue.
```

---

### **5. Database Performance Issues**

**Scenario: Multiple services reporting slow queries**

```bash
# Step 1: Check database metrics in Prometheus
# Query: histogram_quantile(0.95, rate(db_query_duration_ms_bucket[5m]))

# Step 2: View slow queries in logs
tail -f backend-ex/logs/combined.log | grep "Slow query"

# Step 3: Check database pool usage
curl http://localhost:3002/health | jq '.database.pool'

# You see:
# {
#   "totalCount": 20,
#   "idleCount": 0,    ← All connections in use!
#   "waitingCount": 15 ← 15 requests waiting!
# }

# Step 4: Increase pool size or find connection leaks
# Check for unclosed connections in code
grep -r "pool.query" backend-ex/microservices/ | grep -v "pool.release"

# Result: Found services not releasing connections. Fixed.
```

---

### **6. Cross-Service Issue Detection**

**Scenario: API Gateway slow but individual services fine**

```bash
# Step 1: Open Jaeger distributed trace
# http://localhost:16686
# Search for operation: "POST /api/tickets"

# You'll see the FULL REQUEST FLOW:
# 
# api-gateway (3.5s)
#   ├─ auth-service: validate_token (50ms)
#   ├─ tenant-service: check_tenant (80ms)
#   ├─ ticket-service: create_ticket (200ms)
#   │   ├─ database: INSERT (100ms)
#   │   └─ cache: set (10ms)
#   ├─ sla-service: assign_policy (150ms)
#   ├─ notification-service: send_email (2.8s) ← PROBLEM!
#   │   ├─ smtp_connect (2.5s) ← Timeout here!
#   │   └─ send (300ms)
#   └─ workflow-service: trigger (100ms)
#
# Total: 3.5s (mostly waiting for notification)

# Step 2: Fix notification service
# Make it async or increase timeout
```

---

## 📊 Issue Identification Matrix

| Symptom | Where to Look | What to Check |
|---------|---------------|---------------|
| **Slow response** | Jaeger traces | Find longest span, check DB queries |
| **High error rate** | Grafana Loki | Filter by `level="error"` |
| **Service down** | PM2 status | `pm2 list`, check restarts |
| **Database issues** | /health endpoint | Check pool, connection count |
| **Security threat** | SIEM logs | Search for `SECURITY_EVENT` |
| **Memory leak** | Prometheus | Check `process_resident_memory_bytes` |
| **High CPU** | PM2 monit | Real-time CPU per service |
| **Auth failures** | Audit logs | Track `LOGIN_FAILURE` events |
| **Data breach** | Audit trail | Check `DATA_EXPORTED` events |

---

## 🔎 Traceability Layers

### **Layer 1: Request Tracing (Jaeger)**
**Purpose:** Follow requests across microservices

**How it works:**
1. Each request gets a unique `trace_id`
2. As request flows through services, each creates a `span`
3. Spans include timing, metadata, and relationships
4. Jaeger visualizes the entire flow

**Example trace:**
```
Trace ID: abc123xyz
├─ Span: api-gateway [POST /api/tickets] (3.5s)
│   ├─ Span: auth-service [validate_token] (50ms)
│   ├─ Span: ticket-service [create_ticket] (200ms)
│   │   └─ Span: database [INSERT tickets] (100ms)
│   └─ Span: notification-service [send_email] (2.8s)
```

### **Layer 2: Metrics Tracking (Prometheus)**
**Purpose:** Aggregate statistics over time

**Key metrics:**
- Request rate: `rate(http_requests_total[5m])`
- Error rate: `rate(http_errors_total[5m]) / rate(http_requests_total[5m])`
- Latency p95: `histogram_quantile(0.95, rate(http_request_duration_ms_bucket[5m]))`
- Active users: `auth_active_sessions`

### **Layer 3: Log Aggregation (Loki)**
**Purpose:** Centralized log search and analysis

**Example queries:**
```logql
# All errors in last hour
{service="ticket-service"} |= "level\":\"error"" | json

# Errors for specific tenant
{service="ticket-service"} |= "tenant_1" |= "error"

# Slow requests
{job="flowticket"} |= "Slow request detected"

# Security events
{service="auth-service"} |= "SECURITY_EVENT"
```

### **Layer 4: Security Monitoring (SIEM)**
**Purpose:** Detect threats and compliance violations

**What it tracks:**
- Failed login attempts → Brute force detection
- SQL injection attempts → Block malicious requests
- Data export operations → Compliance audit
- Permission changes → Security audit
- Unusual access patterns → Anomaly detection

---

## 🚨 Real-Time Alerting

**Alerts you'll receive:**

| Alert | Threshold | Action |
|-------|-----------|--------|
| Service Down | 2+ minutes | Check PM2, restart service |
| High Error Rate | >10 errors/sec | Check logs, investigate traces |
| Slow Requests | p95 > 2s for 10 min | Check Jaeger, optimize code |
| DB Pool Exhausted | >5 waiting | Increase pool or fix leaks |
| Brute Force Attack | 5 failed logins | Block IP, notify security |
| Memory Leak | >500MB for 5 min | Check heap dump, restart |
| SLA Breach | Any critical breach | Escalate to team |

---

## 🎯 Complete Investigation Workflow

### **When User Reports an Issue:**

```
1. CHECK DASHBOARDS (Grafana)
   ├─ Service overview: Is service healthy?
   ├─ Error rate: Spike in errors?
   └─ Latency: Slow requests?

2. CHECK TRACES (Jaeger)
   ├─ Find recent traces for affected operation
   ├─ Identify slow spans
   └─ Check span attributes for context

3. CHECK LOGS (Loki in Grafana)
   ├─ Filter by service and time
   ├─ Search for errors
   └─ Check context (tenant, user)

4. CHECK HEALTH (PM2 / /health endpoints)
   ├─ Service status: Running?
   ├─ Database: Connected?
   └─ Dependencies: All healthy?

5. CHECK SECURITY (SIEM logs)
   ├─ Any security events?
   ├─ Unusual patterns?
   └─ Compliance violations?

6. ROOT CAUSE IDENTIFIED
   └─ Fix issue, deploy, verify

7. POST-MORTEM
   └─ Document issue, update alerts
```

---

## 📝 Example: Complete Issue Investigation

**User Report:** "I created a ticket but it's not showing up"

### **Investigation:**

**1. Check metrics:**
```bash
# Any errors in ticket-service?
curl http://localhost:9090/api/v1/query?query='rate(http_errors_total{service="ticket-service",status_code="500"}[5m])'
# Result: 0.5 errors/sec (abnormal!)
```

**2. Check logs:**
```bash
# View errors in Loki
{service="ticket-service"} |= "error" | json
# Result: "Database insert failed: duplicate key violation"
```

**3. Check trace:**
```bash
# Open Jaeger: http://localhost:16686
# Service: ticket-service
# Operation: POST /api/tickets
# Result: Database span shows error, ticket_id already exists
```

**4. Check database:**
```bash
docker exec flowticket-postgres-dedicated psql -U flowticket -c \
  "SELECT COUNT(*) FROM tickets WHERE id = 'TKT-12345';"
# Result: 2 rows (should be 1!)
```

**5. Root cause:**
- ID generation collision due to concurrent requests
- Missing unique constraint was allowing duplicates

**6. Fix:**
```sql
ALTER TABLE tickets ADD CONSTRAINT tickets_id_unique UNIQUE (id);
```

**7. Verify:**
```bash
# Check metrics after fix
curl http://localhost:9090/api/v1/query?query='rate(http_errors_total{service="ticket-service"}[5m])'
# Result: 0 errors/sec ✅
```

**Total investigation time:** 5 minutes (vs hours without traceability!)

---

## 🔐 Security Traceability

### **Track Security Events:**

```javascript
// In your service code
const { logSecurityEvent, SECURITY_EVENTS } = require('../../shared/siem');

// Log failed login
logSecurityEvent(SECURITY_EVENTS.LOGIN_FAILURE, {
  email: 'user@example.com',
  reason: 'Invalid password'
}, req);

// Log data access
logSecurityEvent(SECURITY_EVENTS.DATA_READ, {
  resource: 'tickets',
  recordCount: 100
}, req);

// Log permission change
logSecurityEvent(SECURITY_EVENTS.PERMISSION_CHANGED, {
  userId: 'user123',
  oldRole: 'viewer',
  newRole: 'admin'
}, req);
```

### **View Security Dashboard:**

```bash
# In Grafana, create dashboard with queries:

# Failed logins by IP
sum by (ip) (rate({service="auth-service"} |= "LOGIN_FAILURE" | json [5m]))

# Security events by severity
sum by (severity) (rate({job="flowticket"} |= "SECURITY_EVENT" | json [1h]))

# Data exports (compliance audit)
{service=~".*"} |= "DATA_EXPORTED" | json
```

---

## 🎓 Best Practices for Traceability

### **DO:**
✅ Add meaningful span names: `business.create_ticket` not `operation1`  
✅ Include context in spans: `tenantId`, `userId`, `ticketId`  
✅ Log at appropriate levels: `info` for normal, `error` for failures  
✅ Use structured logging: JSON format with consistent fields  
✅ Add custom metrics for business operations  
✅ Set up alerts for critical paths  
✅ Review traces regularly to find optimization opportunities  

### **DON'T:**
❌ Log sensitive data (passwords, tokens, credit cards)  
❌ Create too many spans (adds overhead)  
❌ Ignore high cardinality in labels (keep label values <1000)  
❌ Skip error handling in instrumentation  
❌ Forget to close spans (causes memory leaks)  
❌ Over-sample traces (10-20% is usually enough)  

---

## 📊 Traceability Dashboard Setup

### **Create Master Dashboard in Grafana:**

```
Row 1: System Health
├─ Panel: Service Uptime (Prometheus)
├─ Panel: Error Rate by Service (Prometheus)
└─ Panel: P95 Latency by Service (Prometheus)

Row 2: Request Flow
├─ Panel: Requests/sec by Service (Prometheus)
├─ Panel: Top 10 Slowest Endpoints (Jaeger link)
└─ Panel: Error Distribution (Loki)

Row 3: Database & Cache
├─ Panel: DB Query Duration (Prometheus)
├─ Panel: DB Pool Usage (Prometheus)
└─ Panel: Cache Hit Rate (Prometheus)

Row 4: Security & Audit
├─ Panel: Failed Logins (Loki)
├─ Panel: Security Events by Type (Loki)
└─ Panel: Unusual Activity Alerts (Prometheus)
```

---

## 🚀 Quick Start Commands

```bash
# Start monitoring stack
./backend-ex/scripts/start-observability.sh

# View all dashboards
open http://localhost:3000  # Grafana
open http://localhost:9090  # Prometheus
open http://localhost:16686 # Jaeger

# Check service health
./backend-ex/scripts/health-check.sh

# View real-time logs
pm2 logs

# Search for errors
tail -f backend-ex/logs/error.log

# Check security events
tail -f backend-ex/logs/combined.log | grep SECURITY_EVENT

# Query metrics
curl http://localhost:9090/api/v1/query?query='up{job="flowticket"}'

# Generate security report
curl http://localhost:3001/api/security/report?days=7
```

---

## 🎯 Success Metrics

**You have complete traceability when you can:**

✅ Answer "Why is this slow?" in <5 minutes  
✅ Trace any request across all 30 microservices  
✅ Detect security threats in real-time  
✅ Find root cause of errors without guessing  
✅ Prove compliance with audit trails  
✅ Get alerted before users notice issues  
✅ Understand system behavior under load  

**You now have complete service traceability! 🎉**

Every request is tracked, every error is logged, every security event is monitored.
