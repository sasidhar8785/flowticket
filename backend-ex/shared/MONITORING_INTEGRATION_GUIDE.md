# Adding metrics to a FlowTicket service

Every service already exposes `GET /metrics` (Prometheus text format). This page is for adding a *new* service, or a new
business counter, in the way the existing ones do it. The alert rules and Grafana dashboards live in
`backend-ex/monitoring/` and `k8s/monitoring/`; how to run the stack is in `docs/DEPLOYMENT.md`, section "Monitoring and alerts".

Run `cd backend-ex && npm run check:monitoring` after any change: it fails when a rule or dashboard panel uses a metric no
service declares, when a scrape target is not a service of `shared/service-registry.cjs`, or when a Loki panel selects a label
promtail does not set.

## 1. HTTP metrics, `/metrics`, process metrics (every service)

```js
const { setupMetrics } = require('../../shared/simple-metrics.cjs');   // ES modules: createRequire, or import the .cjs file
const metricsMiddleware = setupMetrics(app, 'my-service');             // registers GET /metrics, sets the `service` label
app.use(metricsMiddleware);                                            // before the routes
```

This gives `http_requests_total`, `http_request_duration_seconds_*`, `http_errors_total`, `http_active_connections` and the
default `process_*` / `nodejs_*` families. The gateway and ticket-service use the `shared/metrics.cjs` facade, which adds the
same families. Do not put tenant, user or ticket ids into a label.

`/metrics` is not protected inside a service (keep service ports on the private network). The gateway requires
`Authorization: Bearer <METRICS_TOKEN>` or a global-admin token (`shared/ops-access.js`).

## 2. Database pool and query metrics

```js
require('../../shared/business-metrics.cjs').instrumentPool(pool);   // right after `new Pool(...)`
```

Exports `db_pool_connections{state}`, `db_pool_max_connections`, and counts and times every promise-style `pool.query()`:
`db_queries_total{operation,status}`, `db_query_duration_ms`, `db_errors_total{operation,error_type}` (`error_type` is the first
two characters of the SQLSTATE, `23` = constraint violation, `42` = bad query such as a missing table). A rising
`db_errors_total{error_type="42"}` is a code or migration bug.

## 3. Cache metrics

Use `createOptionalRedis` from `shared/optional-redis.cjs`; it counts `cache_operations_total{operation,result}`,
`cache_hits_total` and `cache_misses_total` for get / set / del (a Redis that is down counts as `unavailable`/miss). Keys and
values are never recorded.

## 4. Business counters and gauges

All of them are declared once in `shared/business-metrics.cjs`; call the recording helpers, do not create new `prom-client`
metrics in a service:

```js
const { businessMetrics, init: initMetrics } = require('../../shared/business-metrics.cjs');
initMetrics.auth();                                   // start the families at 0 (also: tickets, sla, workflow, websocket)

businessMetrics.recordAuthAttempt('success' | 'failure' | 'locked' | 'mfa_failed', 'password' | 'mfa' | 'sso');
businessMetrics.recordTokenOperation('refresh', 'success');
businessMetrics.recordTicketOperation('create', 'high');         // (operation, priority)
businessMetrics.recordStatusChange('open', 'resolved');          // (from, to)
businessMetrics.recordSLABreach('critical', 'first_response');   // (priority, breach_type)
businessMetrics.recordSLAWarning('high', 'resolution');          // (priority, warning_type)
businessMetrics.recordWorkflowExecution('completed' | 'failed' | 'waiting' | 'cancelled');
businessMetrics.recordTenantIsolationViolation();
```

Label values outside the allowed set are folded to `other` (`bounded()`), so a label can never explode. Gauges that are read
from the database refresh themselves on a timer: `startTicketGauges(pool)` (`tickets_by_status`, `tickets_active`,
`csat_satisfied_ratio`), `startSlaComplianceGauge(pool)` (`sla_compliance_ratio`), `startActiveSessionGauge(pool)`,
`trackWebsocketConnections(() => io.engine.clientsCount)`.

Which service emits what, and which alert or panel needs it, is listed under "Monitoring and alerts" in `docs/DEPLOYMENT.md`.

## 5. Scraping a new service

Add the service to `shared/service-registry.cjs`, then to the `flowticket` job in `monitoring/prometheus.yml` (container
network) and `monitoring/prometheus/prometheus.yml` (services on the host) with the label `service_name`, and to the pod
`keep` regex of `k8s/monitoring/prometheus-config.yaml`. `npm run check:monitoring` tells you which of these you missed.

## 6. Check it

```bash
curl -s localhost:<port>/metrics | grep my_metric      # the sample exists
# Prometheus: http://localhost:9090/targets (UP) and http://localhost:9090/alerts
```
