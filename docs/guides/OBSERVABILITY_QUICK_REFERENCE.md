# 🎯 Observability Quick Reference

**One-page reference for monitoring Flow Ticket Verse**

---

## ⚡ Essential Commands

```bash
# Check all services
pm2 list

# View logs (real-time)
pm2 logs <service-name>

# View errors only
pm2 logs --err

# Restart service
pm2 restart <service-name>

# Monitor resources
pm2 monit

# Health check all services
./backend-ex/scripts/health-check.sh
```

---

## 🚨 Quick Diagnosis

### Service Won't Start?
1. `pm2 logs <service-name> --err --lines 50`
2. Check database: `docker ps | grep postgres`
3. Check port: `lsof -i :<PORT>`

### High Restarts?
1. `pm2 list` - Check restart column
2. `pm2 logs <service-name> --err`
3. Look for: crashes, memory issues, uncaught exceptions

### Frontend Not Loading Data?
1. **Browser Console** (F12) - Check for red errors
2. **Network Tab** - Find failing API requests
3. Check status codes: 401 (auth), 403 (tenant), 500 (server)
4. Verify localStorage: `flowticket_auth_token`, `flowticket_tenant_id`

### Database Errors?
```bash
# Check PostgreSQL
docker ps | grep postgres
docker exec -it flowticket-postgres-dedicated psql -U flowticket -c "SELECT 1;"

# View logs
docker logs flowticket-postgres-dedicated --tail 50
```

---

## 📍 Service Ports

| Port | Service |
|------|---------|
| 8080 | Frontend |
| 3080 | API Gateway |
| 3001 | Auth |
| 3002 | Ticket |
| 3003 | Analytics |
| 3016 | SLA |
| 3020 | Board |
| 3040 | Intelligent Ops |
| 3041 | Zero Trust |
| 3042 | Agent Assignment |
| 5434 | PostgreSQL |
| 6380 | Redis |
| 7700 | MeiliSearch |

---

## 🔍 Health Check URLs

```bash
# Quick test
curl http://localhost:3001/health

# All core services
for port in 3001 3002 3003 3016 3020; do
  echo "Port $port: $(curl -s http://localhost:$port/health | jq -r .status)"
done
```

---

## 📊 PM2 Commands

```bash
pm2 list                    # Status overview
pm2 logs                    # All logs
pm2 logs <name>             # Specific service
pm2 logs --lines 100        # Last 100 lines
pm2 logs --err              # Errors only
pm2 monit                   # Real-time monitor
pm2 restart <name>          # Restart service
pm2 restart all             # Restart all
pm2 flush                   # Clear logs
pm2 describe <name>         # Detailed info
```

---

## 🗄️ Database Commands

```bash
# Connect to database
docker exec -it flowticket-postgres-dedicated psql -U flowticket

# Check database size
docker exec flowticket-postgres-dedicated psql -U flowticket -c \
  "SELECT pg_size_pretty(pg_database_size('flowticket'));"

# View connections
docker exec flowticket-postgres-dedicated psql -U flowticket -c \
  "SELECT count(*) FROM pg_stat_activity;"
```

---

## 📦 Redis Commands

```bash
# Get container name
docker ps | grep redis

# Connect to Redis
docker exec -it <redis-container> redis-cli

# Check keys
docker exec <redis-container> redis-cli DBSIZE

# Get stats
docker exec <redis-container> redis-cli INFO stats
```

---

## 🎯 Common Issues

### "Connection refused" (Database)
```bash
docker restart flowticket-postgres-dedicated
```

### "Port already in use"
```bash
lsof -ti :<PORT> | xargs kill -9
pm2 restart <service-name>
```

### High memory usage
```bash
pm2 restart <service-name> --max-memory-restart 200M
pm2 flush  # Clear logs
```

### Service keeps crashing
```bash
pm2 logs <service-name> --err --lines 100
# Look for: unhandled promise, uncaught exception
```

---

## 🔔 Log Patterns

### ✅ Good
```
✅ Service running on port 3016
📅 Background jobs scheduled
🔍 Processing request...
✅ Operation successful
```

### ❌ Problems
```
Error: ECONNREFUSED 127.0.0.1:5432
Error: connect ETIMEDOUT
UnhandledPromiseRejectionWarning
❌ Failed to...
```

---

## 🚀 Emergency Recovery

```bash
# Restart everything
pm2 restart all

# Nuclear option (restart from scratch)
pm2 delete all
pm2 flush
cd backend-ex
./start-microservices.sh
```

---

## 📖 Full Documentation

See [OBSERVABILITY_MONITORING_GUIDE.md](OBSERVABILITY_MONITORING_GUIDE.md) for:
- Complete troubleshooting workflows
- Prometheus/Grafana setup
- Alert configuration
- Advanced debugging
- Best practices

---

**Quick Tip**: Most issues are in PM2 logs. Start there! 🎯
