# Deployment Checklist

A checklist to work through before exposing an instance. Items start unchecked; verify each one in your own environment.

## 🎯 Pre-Deployment Verification

### Authentication & Security
- [ ] All mock authentication removed from backend
- [ ] JWT validation properly implemented
- [ ] No `mock-token` bypass mechanisms
- [ ] Token expiration handling working
- [ ] Tenant isolation enforced via JWT
- [ ] RBAC enforced from JWT claims
- [ ] **ACTION REQUIRED**: Generate production JWT_SECRET
  ```bash
  openssl rand -base64 32
  ```

### Database & Data
- [ ] All mock data removed from microservices
- [ ] Database queries replace mock templates
- [ ] Real analytics from audit_logs table
- [ ] Workflow execution logs from database
- [ ] No hardcoded tenant IDs in queries
- [ ] **ACTION REQUIRED**: Run database migrations
  ```bash
  cd backend-ex/database/migrations
  psql -U postgres -d flowticket -f 001_initial_schema.sql
  psql -U postgres -d flowticket -f 002_tenant_isolation.sql
  ```

### Frontend Configuration
- [ ] Hardcoded tenant IDs removed
- [ ] Mock token fallbacks removed
- [ ] Dynamic tenant context from localStorage
- [ ] Proper error handling (no silent failures)
- [ ] API client uses real tokens only
- [ ] **ACTION REQUIRED**: Set production API URL
  ```typescript
  // vite.config.ts
  server: {
    proxy: {
      '/api': 'https://api.production-domain.com'
    }
  }
  ```

### Environment Variables
- [ ] **CRITICAL**: Set production environment variables

#### Required Backend Variables
```bash
# Database
DATABASE_URL=postgresql://user:password@prod-db:5432/flowticket
POSTGRES_HOST=prod-db.example.com
POSTGRES_PORT=5432
POSTGRES_DB=flowticket
POSTGRES_USER=flowticket_prod
POSTGRES_PASSWORD=<STRONG_PASSWORD>

# Authentication
JWT_SECRET=<GENERATED_SECRET_FROM_OPENSSL>
JWT_EXPIRES_IN=1h
REFRESH_TOKEN_EXPIRES_IN=7d

# Redis
REDIS_HOST=prod-redis.example.com
REDIS_PORT=6380
REDIS_PASSWORD=<STRONG_PASSWORD>

# MeiliSearch
MEILISEARCH_HOST=http://prod-meilisearch:7700
MEILISEARCH_KEY=<GENERATED_MASTER_KEY>

# Email (Production)
SMTP_HOST=smtp.sendgrid.net
SMTP_PORT=587
SMTP_USER=apikey
SMTP_PASS=<SENDGRID_API_KEY>
SENDGRID_API_KEY=<YOUR_SENDGRID_KEY>
FROM_EMAIL=noreply@your-domain.com

# AWS S3 (File uploads)
AWS_ACCESS_KEY_ID=<YOUR_AWS_KEY>
AWS_SECRET_ACCESS_KEY=<YOUR_AWS_SECRET>
AWS_REGION=us-east-1
AWS_S3_BUCKET=flowticket-prod-uploads

# Twilio (SMS)
TWILIO_ACCOUNT_SID=<YOUR_TWILIO_SID>
TWILIO_AUTH_TOKEN=<YOUR_TWILIO_TOKEN>
TWILIO_PHONE_NUMBER=+15551234567

# Slack/Teams (Notifications)
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/YOUR/PRODUCTION/WEBHOOK
TEAMS_WEBHOOK_URL=https://outlook.office.com/webhook/YOUR-PRODUCTION-WEBHOOK

# Application
NODE_ENV=production
PORT=3080
API_GATEWAY_PORT=3080
```

#### Frontend Variables
```bash
VITE_API_URL=https://api.your-domain.com
VITE_WS_URL=wss://ws.your-domain.com
VITE_APP_ENV=production
```

---

## 🔒 Security Hardening

### SSL/TLS Certificates
- [ ] Obtain SSL certificates (Let's Encrypt or commercial)
- [ ] Configure NGINX with SSL termination
- [ ] Enable HTTPS redirect (HTTP → HTTPS)
- [ ] Set HSTS headers

### Database Security
- [ ] Enable SSL connections to PostgreSQL
- [ ] Restrict database access to application IPs only
- [ ] Enable row-level security policies (already in migrations)
- [ ] Regular database backups configured
- [ ] Point-in-time recovery enabled

### API Gateway Security
- [ ] Enable rate limiting (already implemented)
- [ ] Configure CORS properly for production domain
- [ ] Add API key authentication for service-to-service calls
- [ ] Enable request logging to S3/CloudWatch

### Kubernetes Security
- [ ] Use secrets for sensitive data (not ConfigMaps)
- [ ] Enable network policies between namespaces
- [ ] Configure pod security policies
- [ ] Enable audit logging

---

## 🚀 Deployment Steps

### 1. Build Docker Images
```bash
cd backend-ex
docker build -t flowticket-api-gateway:latest -f microservices/api-gateway/Dockerfile .
docker build -t flowticket-auth-service:latest -f microservices/auth-service/Dockerfile .
# ... build all 30 services
```

### 2. Push to Container Registry
```bash
# AWS ECR
aws ecr get-login-password | docker login --username AWS --password-stdin <account>.dkr.ecr.us-east-1.amazonaws.com
docker tag flowticket-api-gateway:latest <account>.dkr.ecr.us-east-1.amazonaws.com/flowticket-api-gateway:latest
docker push <account>.dkr.ecr.us-east-1.amazonaws.com/flowticket-api-gateway:latest
```

### 3. Deploy to Kubernetes
```bash
cd k8s
kubectl apply -f infrastructure/
kubectl apply -f services/
kubectl apply -f monitoring/
kubectl apply -f autoscaling/
```

### 4. Verify Deployments
```bash
kubectl get pods -n flowticket
kubectl get services -n flowticket
kubectl logs -f deployment/api-gateway -n flowticket
```

### 5. Run Database Migrations
```bash
kubectl exec -it postgres-0 -n flowticket -- psql -U flowticket -d flowticket
\i /migrations/001_initial_schema.sql
\i /migrations/002_tenant_isolation.sql
# ... all migrations
```

### 6. Seed Initial Data (Optional)
```bash
# Create first tenant
kubectl exec -it postgres-0 -n flowticket -- psql -U flowticket -d flowticket <<EOF
INSERT INTO tenants (id, name, slug, subscription_tier) 
VALUES ('10000000-0000-0000-0000-000000000001', 'Demo Tenant', 'demo', 'enterprise');
EOF
```

---

## 📊 Monitoring & Observability

### Prometheus Metrics
- [ ] Verify Prometheus scraping all services
- [ ] Configure alerting rules
- [ ] Set up PagerDuty/Slack integration

### Grafana Dashboards
- [ ] Import pre-built dashboards
- [ ] Configure data sources
- [ ] Set up alerting channels

### Logging
- [ ] Configure log aggregation (ELK/CloudWatch)
- [ ] Set up log retention policies
- [ ] Configure error tracking (Sentry)

### Health Checks
```bash
# Test all service health endpoints
for port in 3001 3002 3003 3004 3005 3006 3007 3008 3009 3010 3011 3012 3013 3014 3015 3016 3017 3018 3019 3020 3030 3031 3032 3033 3034 3040 3041 3042; do
  echo "Testing port $port..."
  curl http://localhost:$port/health
done
```

---

## 🧪 Post-Deployment Testing

### Authentication Flow
```bash
# Test user registration
curl -X POST https://api.your-domain.com/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"SecurePass123!","fullName":"Test User"}'

# Test login
curl -X POST https://api.your-domain.com/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"SecurePass123!"}'
```

### Ticket Creation
```bash
# Create ticket with JWT
curl -X POST https://api.your-domain.com/api/tickets \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"title":"Test Ticket","description":"Testing production","priority":"high"}'
```

### Analytics Endpoints
```bash
# Test real analytics
curl https://api.your-domain.com/api/tenant/analytics?start_date=2025-01-01 \
  -H "Authorization: Bearer <JWT_TOKEN>"
```

---

## 📈 Performance Optimization

### PM2 Cluster Mode (Production)
```javascript
// ecosystem.config.cjs
module.exports = {
  apps: [{
    name: 'api-gateway',
    script: './microservices/api-gateway/server.js',
    instances: 4,        // Use 4 CPU cores
    exec_mode: 'cluster', // Enable clustering
    env_production: {
      NODE_ENV: 'production'
    }
  }]
};
```

### Database Indexing
```sql
-- Ensure critical indexes exist
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tickets_tenant_status 
ON tickets(tenant_id, status);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_logs_tenant_created 
ON audit_logs(tenant_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_files_tenant_size 
ON files(tenant_id, file_size);
```

### Redis Caching
```javascript
// Enable Redis caching for frequently accessed data
const redisClient = redis.createClient({
  host: process.env.REDIS_HOST,
  port: process.env.REDIS_PORT,
  password: process.env.REDIS_PASSWORD,
  tls: process.env.NODE_ENV === 'production' ? {} : undefined
});
```

---

## 🔄 Rollback Plan

### Quick Rollback Steps
```bash
# Rollback Kubernetes deployment
kubectl rollout undo deployment/api-gateway -n flowticket

# Rollback all services
for service in api-gateway auth-service ticket-service; do
  kubectl rollout undo deployment/$service -n flowticket
done

# Restore database from backup
kubectl exec -it postgres-0 -n flowticket -- pg_restore -d flowticket /backups/latest.dump
```

---

## Final Checklist

### Pre-Go-Live
- [ ] All environment variables set
- [ ] Database migrations applied
- [ ] SSL certificates configured
- [ ] Monitoring dashboards working
- [ ] Alerting rules configured
- [ ] Backup system verified
- [ ] Load testing completed
- [ ] Security scan passed
- [ ] DNS records updated
- [ ] CDN configured (if applicable)

### Go-Live
- [ ] Switch DNS to production
- [ ] Monitor error rates
- [ ] Check application logs
- [ ] Verify user registrations working
- [ ] Test critical user flows
- [ ] Monitor database connections
- [ ] Check API response times

### Post-Go-Live (24 hours)
- [ ] Review error logs
- [ ] Check performance metrics
- [ ] Verify backup completed
- [ ] Review security alerts
- [ ] Check database growth
- [ ] Monitor API rate limits
- [ ] Verify email delivery
- [ ] Check webhook deliveries

---

## 🆘 Emergency Contacts

| Role | Contact | Escalation |
|------|---------|------------|
| DevOps Lead | +1-XXX-XXX-XXXX | PagerDuty |
| Database Admin | +1-XXX-XXX-XXXX | Direct Call |
| Security Team | security@your-domain.com | Slack #security |
| CTO | cto@your-domain.com | Direct Call |

---

## 📞 Support Resources

- **Documentation**: https://docs.your-domain.com
- **Status Page**: https://status.your-domain.com
- **Incident Management**: PagerDuty
- **Monitoring**: https://grafana.your-domain.com
- **Logs**: https://kibana.your-domain.com

---

**Deployment approved by**: [Name]  
**Deployment date**: [Date]  
**Rollback deadline**: [Date + 24 hours]
