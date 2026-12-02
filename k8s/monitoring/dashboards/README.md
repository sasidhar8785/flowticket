# Grafana Dashboards for FlowTicket

This directory contains pre-built Grafana dashboards for monitoring the FlowTicket system.

## Dashboard Categories

### 1. **Overview Dashboards**
- System health overview
- Key performance indicators (KPIs)
- Business metrics summary

### 2. **Service Dashboards**
- Individual microservice metrics
- Request rates, latency, errors
- Resource usage per service

### 3. **Infrastructure Dashboards**
- Kubernetes cluster metrics
- Node performance
- Storage and network

### 4. **Database Dashboards**
- PostgreSQL performance
- Redis cache efficiency
- Slow query analysis

## Importing Dashboards

### Method 1: Grafana UI
1. Access Grafana at `https://grafana.flowticket.yourdomain.com`
2. Go to **Dashboards** → **Import**
3. Upload the JSON files from this directory
4. Select **Prometheus** as the data source

### Method 2: Provisioning (Automated)
Dashboards are automatically loaded from `/var/lib/grafana/dashboards` in the Grafana pod.

## Available Dashboards

### System Overview (dashboard-overview.json)
- Overall system health
- Active users
- Ticket creation rate
- Error rates across all services
- Resource utilization summary

### API Gateway (dashboard-api-gateway.json)
- Request rate (requests/minute)
- Response time (p50, p95, p99)
- Error rate by status code
- Authentication success/failure rate
- Rate limit hits

### Ticket Service (dashboard-ticket-service.json)
- Ticket creation rate
- Tickets by status
- Tickets by priority
- Average resolution time
- SLA compliance

### Database Performance (dashboard-database.json)
- PostgreSQL connections
- Query execution time
- Slow queries
- Database size growth
- Redis cache hit rate

### Kubernetes Cluster (dashboard-kubernetes.json)
- Node CPU/Memory usage
- Pod status and restarts
- Network I/O
- Storage utilization
- Container resource usage

## Creating Custom Dashboards

### Using Prometheus Metrics

FlowTicket services expose the following metrics:

#### HTTP Metrics
```
http_requests_total{service="ticket-service", status="200"}
http_request_duration_seconds{service="ticket-service", quantile="0.95"}
http_requests_in_progress{service="ticket-service"}
```

#### Business Metrics
```
tickets_created_total{tenant_id="..."}
tickets_resolved_total{tenant_id="..."}
tickets_by_status{status="open"}
tickets_by_priority{priority="high"}
auth_failures_total
users_active{period="24h"}
```

#### Database Metrics
```
pg_database_size_bytes{datname="flowticket"}
pg_stat_database_numbackends{datname="flowticket"}
pg_slow_queries{query="..."}
redis_memory_used_bytes
redis_connected_clients
```

#### Resource Metrics
```
container_cpu_usage_seconds_total{pod="ticket-service-..."}
container_memory_working_set_bytes{pod="ticket-service-..."}
kube_pod_status_phase{phase="Running"}
```

## Dashboard Variables

All dashboards support the following variables:

- **$namespace**: Kubernetes namespace (flowticket, flowticket-staging)
- **$service**: Service name filter
- **$tenant_id**: Tenant ID for multi-tenant filtering
- **$interval**: Time interval for aggregation

## Alert Annotations

Dashboards include annotations for:
- Deployments (when new versions are deployed)
- Alerts (when alerts fire)
- Incidents (manual incident markers)

## Best Practices

1. **Use Consistent Time Ranges**: Default is last 6 hours
2. **Set Refresh Intervals**: Auto-refresh every 30 seconds for operational dashboards
3. **Create Snapshots**: Before making changes, create snapshots
4. **Use Template Variables**: Make dashboards reusable across environments
5. **Add Descriptions**: Document panels with descriptions

## Troubleshooting

### Dashboard Shows "No Data"
1. Verify Prometheus is scraping metrics: Check targets at `prometheus:9090/targets`
2. Verify services have Prometheus annotations
3. Check if metric names match (use Explore to find metrics)

### Slow Dashboard Loading
1. Reduce time range
2. Increase aggregation interval
3. Use recording rules in Prometheus for expensive queries

### Missing Metrics
1. Ensure service is exposing metrics on `/metrics` endpoint
2. Verify service has correct Prometheus annotations
3. Check if metric exporter is running (node-exporter, postgres-exporter, etc.)

## Support

For issues with dashboards, check:
- Grafana logs: `kubectl logs -n flowticket-monitoring deployment/grafana`
- Prometheus targets: `kubectl port-forward -n flowticket-monitoring svc/prometheus 9090:9090`
