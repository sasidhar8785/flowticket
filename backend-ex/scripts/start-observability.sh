#!/bin/bash
# Quick Start Script for Enterprise Observability Stack
# Starts all monitoring services (Prometheus, Grafana, Jaeger, Loki, etc.)

set -e

echo "🚀 Starting Flow Ticket Verse Observability Stack"
echo "=================================================="
echo ""

# Change to monitoring directory
cd "$(dirname "$0")/../monitoring"

# Check if Docker is running
if ! docker info > /dev/null 2>&1; then
    echo "❌ Error: Docker is not running"
    echo "Please start Docker Desktop and try again"
    exit 1
fi

echo "✅ Docker is running"
echo ""

# Stop any existing monitoring containers
echo "🛑 Stopping existing monitoring containers..."
docker-compose -f docker-compose.monitoring.yml down 2>/dev/null || true
echo ""

# Start monitoring stack
echo "🚀 Starting monitoring services..."
docker-compose -f docker-compose.monitoring.yml up -d

echo ""
echo "⏳ Waiting for services to be ready..."
sleep 10

# Check service health
echo ""
echo "🔍 Checking service health..."
echo ""

# Check Prometheus
if curl -s http://localhost:9090/-/healthy > /dev/null 2>&1; then
    echo "✅ Prometheus: http://localhost:9090"
else
    echo "⚠️  Prometheus: Starting... (may take a moment)"
fi

# Check Grafana
if curl -s http://localhost:3000/api/health > /dev/null 2>&1; then
    echo "✅ Grafana: http://localhost:3000 (admin/admin)"
else
    echo "⚠️  Grafana: Starting... (may take a moment)"
fi

# Check Jaeger
if curl -s http://localhost:16686 > /dev/null 2>&1; then
    echo "✅ Jaeger: http://localhost:16686"
else
    echo "⚠️  Jaeger: Starting... (may take a moment)"
fi

# Check Alertmanager
if curl -s http://localhost:9093/-/healthy > /dev/null 2>&1; then
    echo "✅ Alertmanager: http://localhost:9093"
else
    echo "⚠️  Alertmanager: Starting... (may take a moment)"
fi

# Check Loki
if curl -s http://localhost:3100/ready > /dev/null 2>&1; then
    echo "✅ Loki: http://localhost:3100"
else
    echo "⚠️  Loki: Starting... (may take a moment)"
fi

echo ""
echo "=================================================="
echo "🎉 Observability Stack Started!"
echo "=================================================="
echo ""
echo "📊 Access Points:"
echo ""
echo "  Grafana (Dashboards):    http://localhost:3000"
echo "    Login: admin / admin"
echo ""
echo "  Prometheus (Metrics):    http://localhost:9090"
echo "  Jaeger (Traces):         http://localhost:16686"
echo "  Alertmanager (Alerts):   http://localhost:9093"
echo "  Loki (Logs):             http://localhost:3100"
echo ""
echo "=================================================="
echo ""
echo "📝 Next Steps:"
echo ""
echo "  1. Update your microservices with observability"
echo "     See: docs/OBSERVABILITY_IMPLEMENTATION_GUIDE.md"
echo ""
echo "  2. Import Grafana dashboards:"
echo "     - Go to http://localhost:3000"
echo "     - Click ➕ → Import"
echo "     - Use dashboard IDs: 11159, 9628, 11835"
echo ""
echo "  3. Configure Slack alerts:"
echo "     - Edit monitoring/alertmanager/alertmanager.yml"
echo "     - Add your Slack webhook URL"
echo "     - Restart: docker-compose restart alertmanager"
echo ""
echo "  4. Test with example service:"
echo "     cd backend-ex"
echo "     SERVICE_NAME=example-observable-service \\"
echo "       PORT=3099 \\"
echo "       node microservices/example-observable-service/server.cjs"
echo ""
echo "=================================================="
echo ""
echo "📚 Documentation:"
echo "  - Implementation Guide: docs/OBSERVABILITY_IMPLEMENTATION_GUIDE.md"
echo "  - Monitoring Guide:     docs/OBSERVABILITY_MONITORING_GUIDE.md"
echo "  - Quick Reference:      docs/OBSERVABILITY_QUICK_REFERENCE.md"
echo ""
echo "🛑 To stop all monitoring services:"
echo "  cd backend-ex/monitoring"
echo "  docker-compose -f docker-compose.monitoring.yml down"
echo ""
echo "=================================================="
echo "✨ Happy Monitoring! ✨"
echo ""
