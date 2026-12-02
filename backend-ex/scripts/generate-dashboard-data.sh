#!/bin/bash
# Generate comprehensive data for all Grafana dashboards

BASE_URL="http://localhost"
TENANT_ID="tenant_1"

echo "🚀 Generating Dashboard Data for FlowTicket"
echo "============================================"
echo ""

# Step 1: Auth events (SIEM Dashboard)
echo "🔐 Step 1: Generating Auth/Security Events..."
for i in {1..15}; do
  # Successful login attempts
  curl -s -X POST "${BASE_URL}:3001/api/auth/login" \
    -H "Content-Type: application/json" \
    -H "X-Tenant-ID: ${TENANT_ID}" \
    -d '{"email":"admin@flowticket.com","password":"admin123"}' > /dev/null 2>&1
  
  # Failed login attempts (security events)
  curl -s -X POST "${BASE_URL}:3001/api/auth/login" \
    -H "Content-Type: application/json" \
    -H "X-Tenant-ID: ${TENANT_ID}" \
    -d '{"email":"attacker@evil.com","password":"badpass"}' > /dev/null 2>&1
  
  echo -n "."
done
echo " Done!"

# Step 2: Health checks (Service Overview)
echo "📊 Step 2: Generating Health Check Data..."
for port in 3001 3002 3003 3004 3005 3006 3007 3008 3009 3010 3011 3012 3013 3014 3015 3016 3017 3018 3019 3020 3021 3030 3031 3032 3033 3034 3040 3041 3042 3080; do
  for i in {1..3}; do
    curl -s "${BASE_URL}:${port}/health" > /dev/null 2>&1
  done
  echo -n "."
done
echo " Done!"

# Step 3: API Gateway traffic
echo "🌐 Step 3: Generating API Gateway Traffic..."
for i in {1..20}; do
  curl -s "${BASE_URL}:3080/api/health" > /dev/null 2>&1
  curl -s "${BASE_URL}:3080/api/tickets" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  curl -s "${BASE_URL}:3080/api/users" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 4: Ticket operations (Business Metrics)
echo "🎫 Step 4: Generating Ticket Operations..."
for i in {1..10}; do
  curl -s "${BASE_URL}:3002/api/tickets" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  curl -s "${BASE_URL}:3002/api/tickets/stats" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 5: Analytics queries
echo "📈 Step 5: Generating Analytics Data..."
for i in {1..10}; do
  curl -s "${BASE_URL}:3003/api/analytics/dashboard" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  curl -s "${BASE_URL}:3003/api/analytics/metrics" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 6: User service operations
echo "👤 Step 6: Generating User Operations..."
for i in {1..10}; do
  curl -s "${BASE_URL}:3004/api/users" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 7: Knowledge Base queries
echo "📚 Step 7: Generating KB Searches..."
for i in {1..10}; do
  curl -s "${BASE_URL}:3008/api/kb/articles" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  curl -s "${BASE_URL}:3008/api/kb/search?q=password" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 8: CMDB queries
echo "🗄️ Step 8: Generating CMDB Operations..."
for i in {1..10}; do
  curl -s "${BASE_URL}:3012/api/cmdb/items" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 9: SLA service
echo "⏰ Step 9: Generating SLA Data..."
for i in {1..10}; do
  curl -s "${BASE_URL}:3016/api/sla/policies" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 10: Security hardening service
echo "🛡️ Step 10: Generating Security Scans..."
for i in {1..5}; do
  curl -s "${BASE_URL}:3033/api/security/scan" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  curl -s "${BASE_URL}:3033/api/security/vulnerabilities" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 11: Zero Trust Gateway
echo "🔒 Step 11: Generating Zero Trust Events..."
for i in {1..10}; do
  curl -s "${BASE_URL}:3041/api/security/assess" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 12: AI services
echo "🤖 Step 12: Generating AI Service Data..."
for i in {1..5}; do
  curl -s "${BASE_URL}:3017/api/ai/suggest" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  curl -s "${BASE_URL}:3031/api/ai/analyze" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 13: Notification service
echo "📧 Step 13: Generating Notification Events..."
for i in {1..5}; do
  curl -s "${BASE_URL}:3009/api/notifications" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 14: Reports service
echo "📋 Step 14: Generating Report Requests..."
for i in {1..5}; do
  curl -s "${BASE_URL}:3007/api/reports" -H "X-Tenant-ID: ${TENANT_ID}" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

# Step 15: Metrics scrape
echo "📊 Step 15: Triggering Metrics Collection..."
for port in 3001 3002 3003 3004 3005 3080; do
  curl -s "${BASE_URL}:${port}/metrics" > /dev/null 2>&1
  echo -n "."
done
echo " Done!"

echo ""
echo "============================================"
echo "✅ Data generation complete!"
echo ""
echo "📊 Open Grafana to view dashboards:"
echo "   http://localhost:3000 (admin/admin)"
echo ""
echo "🔍 Dashboards to check:"
echo "   - Service Overview: http://localhost:3000/d/flowticket-overview"
echo "   - Security & SIEM: http://localhost:3000/d/flowticket-security"
echo "   - Business Metrics: http://localhost:3000/d/flowticket-business"
echo "   - Logs Explorer: http://localhost:3000/d/flowticket-logs"
echo ""
