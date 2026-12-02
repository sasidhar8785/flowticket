# 🔍 Observability & Monitoring Guide - Flow Ticket Verse

## Overview

This guide covers **how to monitor, observe, and troubleshoot** all 30 microservices in Flow Ticket Verse. Learn where to check logs, how to spot issues, and what tools to use for effective system monitoring.

---

## 📊 Quick Reference: Where to Check

| What You Need | Where to Check | Command/URL |
|---------------|---------------|-------------|
| **Service Status** | PM2 Dashboard | `pm2 list` |
| **Service Logs** | PM2 Logs | `pm2 logs <service-name>` |
| **Health Checks** | HTTP Endpoints | `curl http://localhost:PORT/health` |
| **Real-time Metrics** | PM2 Monit | `pm2 monit` |
| **Database Status** | PostgreSQL | `docker exec -it flowticket-postgres-dedicated psql -U flowticket -c "SELECT version();"` |
| **Redis Status** | Redis CLI | `docker exec -it <redis-container> redis-cli ping` |
| **Frontend Errors** | Browser Console | F12 → Console tab |
| **API Requests** | Browser Network | F12 → Network tab |
| **System Resources** | Terminal | `top`, `htop`, `docker stats` |

---

## 🎯 Monitoring Stack Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                     Monitoring Architecture                      │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  Frontend Monitoring:                                            │
│  ├─ Browser DevTools (Console, Network, Performance)            │
│  └─ React Error Boundaries                                      │
│                                                                  │
│  Backend Monitoring:                                             │
│  ├─ PM2 Process Manager (Status, Logs, Metrics)                │
│  ├─ Health Check Endpoints (/health on each service)           │
│  ├─ Console Logs (stdout/stderr)                               │
│  └─ Application-level logging                                   │
│                                                                  │
│  Infrastructure Monitoring:                                      │
│  ├─ Docker Container Stats                                      │
│  ├─ PostgreSQL Logs & Stats                                    │
│  ├─ Redis Monitoring                                            │
│  └─ System Resource Monitoring (CPU, RAM, Disk)                │
│                                                                  │
│  Optional (Production):                                          │
│  ├─ Prometheus (Metrics Collection)                            │
│  ├─ Grafana (Visualization Dashboards)                         │
│  └─ ELK Stack (Log Aggregation)                                │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 🚀 Daily Operations: Essential Commands

### 1. Check All Services Status

```bash
cd /path/to/flow-ticket-verse/backend-ex
pm2 list
```

**What to Look For:**
- ✅ Status: All services should show "online"
- ⚠️ Status: "stopped", "errored", "one-launch-only" indicate problems
- 🔄 Restarts: High restart count (>10) suggests instability
- 💾 Memory: Sudden spikes indicate memory leaks

**Example Output:**
```
┌────┬────────────────────┬─────────┬─────────┬──────────┬────────┬──────┬──────────┐
│ id │ name               │ mode    │ ↺      │ status   │ cpu    │ mem  │
├────┼────────────────────┼─────────┼─────────┼──────────┼────────┼──────┼──────────┤
│ 0  │ api-gateway        │ fork    │ 0      │ online   │ 0.2%   │ 51mb │
│ 1  │ auth-service       │ fork    │ 0      │ online   │ 0.1%   │ 45mb │
│ 2  │ ticket-service     │ fork    │ 0      │ online   │ 0.3%   │ 62mb │
│ 3  │ sla-service        │ fork    │ 19     │ online   │ 0.1%   │ 65mb │  ⚠️
└────┴────────────────────┴─────────┴─────────┴──────────┴────────┴──────┴──────────┘

✅ Good: Most services have 0-2 restarts
⚠️ Issue: sla-service has 19 restarts - investigate logs
```

### 2. View Service Logs (Real-time)

```bash
# View logs for specific service
pm2 logs sla-service

# View last 50 lines
pm2 logs sla-service --lines 50

# View logs without streaming (just show history)
pm2 logs sla-service --nostream

# View errors only
pm2 logs sla-service --err

# Clear old logs
pm2 flush
```

**Common Log Patterns to Watch:**

✅ **Good Logs:**
```
✅ SLA Service running on port 3016
📅 SLA background jobs scheduled
🔍 Checking for SLA breaches...
✅ Daily SLA report generated
```

❌ **Problem Logs:**
```
❌ SLA breach check failed: Connection refused
Error: ECONNREFUSED 127.0.0.1:5432
Error: connect ETIMEDOUT
UnhandledPromiseRejectionWarning
```

### 3. Monitor Services Real-time

```bash
pm2 monit
```

**Interactive Dashboard Shows:**
- CPU usage per service
- Memory usage per service
- Real-time logs
- Process information

**Controls:**
- `↑↓` - Navigate between services
- `←→` - Switch between log/metrics views
- `Ctrl+C` - Exit

### 4. Check Service Health Endpoints

```bash
# Quick health check for all core services
for port in 3001 3002 3003 3016 3020; do
  echo "Checking port $port..."
  curl -s http://localhost:$port/health | jq
done
```

**Expected Response:**
```json
{
  "status": "healthy",
  "service": "sla-service",
  "timestamp": "2026-01-01T17:30:00.000Z"
}
```

### 5. Restart a Service

```bash
# Restart single service
pm2 restart sla-service

# Restart all services
pm2 restart all

# Reload with zero-downtime (production)
pm2 reload sla-service
```

---

## 🔍 Troubleshooting Workflows

### Issue: Service Won't Start

**Steps:**

1. **Check PM2 Status**
```bash
pm2 list
pm2 describe sla-service
```

2. **View Error Logs**
```bash
pm2 logs sla-service --err --lines 50
```

3. **Common Causes:**
- ❌ Port already in use
- ❌ Database connection refused
- ❌ Missing environment variables
- ❌ Syntax error in code

4. **Solutions:**
```bash
# Kill process on port
lsof -ti :3016 | xargs kill -9

# Restart database
cd backend-ex
docker-compose restart postgres

# Delete and restart service
pm2 delete sla-service
pm2 start ecosystem.config.cjs --only sla-service
```

### Issue: Service Keeps Restarting

**Diagnosis:**

```bash
# Check restart count
pm2 list | grep -A 1 "sla-service"

# View last crash logs
pm2 logs sla-service --err --lines 100
```

**Common Causes:**
- 💥 Uncaught exception crashing process
- 🔌 Database connection pool exhausted
- 💾 Memory leak causing OOM
- ⏱️ Timeout on slow queries

**Solutions:**

```bash
# Increase memory limit
pm2 restart sla-service --max-memory-restart 500M

# Check for memory leaks
pm2 monit  # Watch memory over time

# Add error handling in code
# Wrap database queries in try-catch
# Use process.on('unhandledRejection') handlers
```

### Issue: High Memory Usage

**Check Memory:**
```bash
# Overall system memory
free -h

# Per-service memory
pm2 list

# Docker containers memory
docker stats --no-stream
```

**Solutions:**

```bash
# Set memory limit
pm2 restart sla-service --max-memory-restart 200M

# Clear PM2 logs (can consume GB)
pm2 flush

# Restart leaking service
pm2 restart sla-service
```

### Issue: Database Connection Errors

**Symptoms:**
```
Error: connect ECONNREFUSED 127.0.0.1:5432
Error: Connection terminated unexpectedly
```

**Check Database:**
```bash
# Check if PostgreSQL is running
docker ps | grep postgres

# Check database connectivity
docker exec -it flowticket-postgres-dedicated psql -U flowticket -d flowticket -c "SELECT 1;"

# View PostgreSQL logs
docker logs flowticket-postgres-dedicated --tail 50
```

**Solutions:**
```bash
# Restart PostgreSQL
docker restart flowticket-postgres-dedicated

# Check connection pool settings
# In microservice code: pool.totalCount, pool.idleCount, pool.waitingCount

# Increase max connections in PostgreSQL
# Edit docker-compose.yml: command: postgres -c max_connections=200
```

### Issue: Frontend Not Loading Data

**Browser DevTools Workflow:**

1. **Open DevTools** (`F12` or `Cmd+Option+I`)

2. **Console Tab**
   - Check for JavaScript errors (red messages)
   - Look for API errors: `❌ SLA: API returned success=false`
   - Check authentication: `🔐 API CLIENT: Token refresh failed`

3. **Network Tab**
   - Filter: `XHR` or `Fetch`
   - Find failing requests (red status)
   - Click request → Preview/Response to see error
   - Check status codes:
     - `401` - Authentication issue
     - `403` - Authorization/tenant issue
     - `404` - Endpoint not found
     - `500` - Server error
     - `502`/`503` - Gateway/service down

4. **Application Tab**
   - Check localStorage:
     - `flowticket_auth_token` - Should exist
     - `flowticket_tenant_id` or `currentTenantId` - Should match your tenant

**Example Debug Session:**

```javascript
// In Browser Console:

// Check auth token
localStorage.getItem('flowticket_auth_token')

// Check tenant ID
localStorage.getItem('flowticket_tenant_id')

// Test API directly
fetch('http://localhost:8080/api/sla/policies', {
  headers: {
    'Authorization': 'Bearer ' + localStorage.getItem('flowticket_auth_token'),
    'x-tenant-id': localStorage.getItem('flowticket_tenant_id')
  }
}).then(r => r.json()).then(console.log)
```

---

## 📈 Health Check Monitoring Script

Create a simple monitoring script:

```bash
#!/bin/bash
# File: backend-ex/scripts/health-check.sh

echo "🏥 Flow Ticket Verse Health Check"
echo "=================================="
echo ""

# PM2 Services
echo "📊 PM2 Services Status:"
pm2 list | grep -E "(online|stopped|errored)"
echo ""

# Core Service Health Endpoints
echo "🔍 Core Service Health Checks:"
services=(
  "3001:Auth"
  "3002:Ticket"
  "3003:Analytics"
  "3016:SLA"
  "3020:Board"
)

for service in "${services[@]}"; do
  port="${service%%:*}"
  name="${service##*:}"
  
  response=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$port/health)
  
  if [ "$response" = "200" ]; then
    echo "✅ $name Service (Port $port): Healthy"
  else
    echo "❌ $name Service (Port $port): Unhealthy (HTTP $response)"
  fi
done
echo ""

# Database
echo "🗄️ PostgreSQL Database:"
if docker exec flowticket-postgres-dedicated psql -U flowticket -d flowticket -c "SELECT 1;" &> /dev/null; then
  echo "✅ Database: Connected"
else
  echo "❌ Database: Connection Failed"
fi
echo ""

# Redis
echo "📦 Redis Cache:"
redis_container=$(docker ps | grep redis | awk '{print $1}')
if [ ! -z "$redis_container" ]; then
  if docker exec $redis_container redis-cli ping &> /dev/null; then
    echo "✅ Redis: Connected"
  else
    echo "❌ Redis: Connection Failed"
  fi
else
  echo "⚠️ Redis: Container Not Found"
fi
echo ""

# Frontend
echo "🌐 Frontend Dev Server:"
if curl -s -o /dev/null -w "%{http_code}" http://localhost:8080 | grep -q "200\|301\|302"; then
  echo "✅ Frontend: Running"
else
  echo "❌ Frontend: Not Running"
fi
echo ""

echo "=================================="
echo "Health check complete!"
```

**Usage:**
```bash
chmod +x backend-ex/scripts/health-check.sh
./backend-ex/scripts/health-check.sh

# Run every 5 minutes with cron
crontab -e
# Add: */5 * * * * /path/to/health-check.sh >> /var/log/flowticket-health.log 2>&1
```

---

## 🔔 Setting Up Alerts (Optional but Recommended)

### PM2 Notifications

Install PM2 notification module:

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 30

# Email alerts on service crash (requires SMTP)
pm2 install pm2-health-notify
pm2 set pm2-health-notify:email your@email.com
```

### Slack Webhook Integration

```javascript
// File: backend-ex/shared/alert.js

const axios = require('axios');

const SLACK_WEBHOOK = process.env.SLACK_WEBHOOK_URL;

async function sendSlackAlert(message, severity = 'warning') {
  if (!SLACK_WEBHOOK) return;
  
  const colors = {
    error: '#ff0000',
    warning: '#ffa500',
    info: '#00ff00'
  };
  
  try {
    await axios.post(SLACK_WEBHOOK, {
      attachments: [{
        color: colors[severity],
        title: '🚨 Flow Ticket Verse Alert',
        text: message,
        ts: Date.now() / 1000
      }]
    });
  } catch (error) {
    console.error('Failed to send Slack alert:', error.message);
  }
}

module.exports = { sendSlackAlert };
```

**Usage in Services:**
```javascript
const { sendSlackAlert } = require('../../shared/alert');

// In error handler
catch (error) {
  console.error('SLA breach check failed:', error);
  await sendSlackAlert(`SLA Service Error: ${error.message}`, 'error');
}
```

---

## 📊 Prometheus & Grafana (Production Setup)

Your system already has Prometheus configuration. Here's how to use it:

### Start Monitoring Stack

```bash
cd backend-ex/monitoring

# Start Prometheus & Grafana
docker-compose up -d prometheus grafana
```

### Access Dashboards

- **Prometheus**: http://localhost:9090
- **Grafana**: http://localhost:3000 (admin/admin)

### Import Grafana Dashboards

1. Go to http://localhost:3000
2. Login (admin/admin)
3. Click ➕ → Import
4. Use dashboard IDs:
   - **Node.js Application**: `11159`
   - **PM2**: `10866`
   - **PostgreSQL**: `9628`
   - **Redis**: `11835`

### Key Metrics to Monitor

| Metric | What It Means | Alert If |
|--------|---------------|----------|
| `http_requests_total` | Total API requests | Sudden drop = service down |
| `http_request_duration_ms` | API response time | Consistently >1000ms |
| `nodejs_heap_size_used_bytes` | Memory usage | Growing steadily (leak) |
| `process_cpu_usage_percentage` | CPU usage | >80% sustained |
| `db_pool_size` | DB connections | Near max limit |
| `redis_connected_clients` | Redis connections | Sudden spike/drop |

---

## 🎯 Monitoring Checklist

### Daily (Automated)

- [ ] Check PM2 status: `pm2 list`
- [ ] Review error logs: `pm2 logs --err --lines 20`
- [ ] Check SLA reports at 6 AM (automatic)
- [ ] Verify health endpoints (script)

### Weekly (Manual Review)

- [ ] Analyze restart patterns (`pm2 list` - restart column)
- [ ] Review memory trends (`pm2 monit`)
- [ ] Check disk space: `df -h`
- [ ] Review database size: `SELECT pg_database_size('flowticket');`
- [ ] Rotate old logs: `pm2 flush`

### Monthly (Deep Dive)

- [ ] Analyze error patterns in logs
- [ ] Review SLA compliance reports
- [ ] Check for slow queries in PostgreSQL
- [ ] Review Redis cache hit rates
- [ ] Test disaster recovery procedures
- [ ] Update dependencies: `npm audit`

---

## 🔧 Advanced Debugging Techniques

### 1. Enable Debug Logging

```bash
# Set DEBUG environment variable
DEBUG=* pm2 restart sla-service

# Or in ecosystem.config.cjs:
{
  name: 'sla-service',
  script: 'microservices/sla-service/server.cjs',
  env: {
    DEBUG: 'sla:*',
    LOG_LEVEL: 'debug'
  }
}
```

### 2. Database Query Logging

```bash
# Enable PostgreSQL query logging
docker exec -it flowticket-postgres-dedicated psql -U postgres -c \
  "ALTER SYSTEM SET log_statement = 'all';"

docker restart flowticket-postgres-dedicated

# View query logs
docker logs flowticket-postgres-dedicated -f | grep "LOG:  statement:"
```

### 3. Redis Monitoring

```bash
# Get Redis container name
docker ps | grep redis

# Monitor Redis commands in real-time
docker exec -it <redis-container> redis-cli monitor

# Get Redis stats
docker exec -it <redis-container> redis-cli INFO stats
```

### 4. Network Traffic Analysis

```bash
# Install tcpdump (macOS)
brew install tcpdump

# Capture traffic on port 3016 (SLA service)
sudo tcpdump -i any -s 0 -A 'port 3016'

# Or use Charles Proxy / Wireshark for GUI
```

---

## 📚 Useful PM2 Commands Reference

```bash
# Process Management
pm2 start app.js              # Start application
pm2 restart app                # Restart application
pm2 reload app                 # Reload with zero-downtime
pm2 stop app                   # Stop application
pm2 delete app                 # Remove from PM2

# Monitoring
pm2 list                       # List all processes
pm2 monit                      # Real-time monitoring
pm2 logs                       # Display logs
pm2 logs --lines 100           # Display last 100 lines
pm2 logs --err                 # Display errors only
pm2 describe app               # Get detailed info
pm2 prettylist                 # JSON process list

# Log Management
pm2 flush                      # Clear all logs
pm2 reloadLogs                 # Reload log files

# Ecosystem Management
pm2 start ecosystem.config.cjs # Start all services
pm2 restart all                # Restart all services
pm2 stop all                   # Stop all services
pm2 delete all                 # Delete all services

# Cluster Mode
pm2 start app.js -i max        # Start with max CPU cores
pm2 scale app 4                # Scale to 4 instances

# Startup Scripts
pm2 startup                    # Generate startup script
pm2 save                       # Save current process list

# Updates
pm2 update                     # Update PM2
pm2 install pm2-logrotate      # Install module
```

---

## 🎓 Summary: Monitoring Best Practices

### ✅ DO:

1. **Check PM2 daily**: Quick `pm2 list` catches most issues
2. **Use health check scripts**: Automate monitoring
3. **Watch restart counts**: High restarts = instability
4. **Monitor memory trends**: Prevent leaks before crashes
5. **Keep logs manageable**: Rotate/flush regularly
6. **Test recovery procedures**: Practice brings in case of outage
7. **Use browser DevTools**: Frontend issues show there first
8. **Check database connections**: Pool exhaustion is common

### ❌ DON'T:

1. **Ignore error logs**: "Works on my machine" doesn't count
2. **Let logs accumulate**: GB of logs slow system
3. **Run without monitoring**: You can't fix what you can't see
4. **Skip health checks**: Silent failures are worst
5. **Forget about disk space**: Logs fill disks fast
6. **Over-rely on metrics alone**: Context matters
7. **Panic on single restart**: Occasional restart is normal
8. **Deploy without testing**: Staging catches issues

---

## 📍 Quick Access URLs

**Local Development:**
- Frontend: http://localhost:8080
- API Gateway: http://localhost:3080
- SLA Service: http://localhost:3016
- Analytics: http://localhost:3003
- Prometheus: http://localhost:9090
- Grafana: http://localhost:3000

**Production** (when deployed):
- Application: https://app.yourdomain.com
- API: https://api.yourdomain.com
- Monitoring: https://monitoring.yourdomain.com

---

## 🆘 Emergency Contacts & Resources

**When Things Go Wrong:**

1. **Check This Guide First**: Most issues covered here
2. **Check PM2 Logs**: `pm2 logs --err`
3. **Check Database**: Health check script
4. **Check Documentation**: `/docs` folder
5. **Check GitHub Issues**: Known problems
6. **Community Support**: Stack Overflow, PM2 forums

**Recovery Commands (Nuclear Options):**

```bash
# Restart everything
pm2 restart all

# Rebuild from scratch
pm2 delete all
pm2 flush
cd backend-ex
./start-microservices.sh

# Database reset (⚠️ DELETES DATA)
docker-compose down -v
docker-compose up -d postgres
# Run migrations
```

---

**Remember**: Most issues are caught by checking PM2 status and logs. Start there! 🚀
