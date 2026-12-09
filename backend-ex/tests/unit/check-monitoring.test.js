import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkMonitoring, extractMetricNames, extractMatchers, loadDeclaredMetrics, isAllowed,
} from '../../scripts/check-monitoring.js';

describe('PromQL extraction', () => {
  it('finds metric names but not functions, labels, durations, strings or keywords', () => {
    const expr = 'histogram_quantile(0.95, sum by (le, service) (rate(http_request_duration_seconds_bucket{route="/api/search"}[5m]))) > 1 and ignoring(window) sla_tracked_tickets >= 10';
    expect(extractMetricNames(expr).sort()).toEqual(['http_request_duration_seconds_bucket', 'sla_tracked_tickets']);
    expect(extractMetricNames('count(up == 1) or vector(0)')).toEqual(['up']);
    expect(extractMetricNames('label_replace(up, "service", "$1", "instance", ".*:(\\\\d+)")')).toEqual(['up']);
    expect(extractMetricNames('rate(x_total[$__rate_interval]) * 60 + 1e3')).toEqual(['x_total']);
    expect(extractMetricNames('a_metric offset 5m / on(job) group_left(team) b_metric')).toEqual(['a_metric', 'b_metric']);
  });

  it('finds label matchers', () => {
    expect(extractMatchers('rate(http_requests_total{status=~"5..", job="x"}[5m])')).toEqual([
      { metric: 'http_requests_total', label: 'status' },
      { metric: 'http_requests_total', label: 'job' },
    ]);
  });
});

describe('declared metrics', () => {
  const declared = loadDeclaredMetrics();
  it('contains the families the rules and dashboards rely on, with histogram series', () => {
    for (const name of ['http_requests_total', 'http_request_duration_seconds_bucket', 'auth_attempts_total', 'tickets_by_status',
      'db_pool_connections', 'sla_breaches_total', 'workflow_executions_total', 'websocket_connections_active', 'tenant_isolation_violations_total']) {
      expect(declared.has(name), name).toBe(true);
    }
    expect(declared.get('http_requests_total').labels.has('status_code')).toBe(true);
    expect(declared.get('http_requests_total').labels.has('status')).toBe(false);
    expect(declared.get('http_request_duration_seconds_bucket').labels.has('le')).toBe(true);
  });

  it('does not contain the invented names of the old rules', () => {
    for (const name of ['flowticket_failed_login_attempts_total', 'flowticket_tickets_by_status', 'process_memory_usage_bytes']) {
      expect(declared.has(name) || isAllowed(name)).toBe(false);
    }
  });
});

describe('the repository monitoring files', () => {
  it('pass the check', () => {
    const { errors, stats } = checkMonitoring();
    expect(errors).toEqual([]);
    expect(stats.alerts).toBeGreaterThan(40);
    expect(stats.dashboards).toBeGreaterThanOrEqual(6);
    expect(stats.targets).toBeGreaterThanOrEqual(31);
  });
});

describe('problems are reported', () => {
  const dirs = [];
  afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

  function fixture(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-monitoring-'));
    dirs.push(root);
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    return root;
  }
  const services = [{ name: 'auth-service', port: 3001 }, { name: 'api-gateway', port: 3080 }];
  const good = `groups:
  - name: self
    rules:
      - alert: MonitoringTargetsMissing
        expr: absent(up{job="flowticket"})
        labels: { severity: critical }
        annotations: { summary: no targets }
      - alert: ServiceTargetDown
        expr: up{job="flowticket"} == 0
        labels: { severity: critical }
        annotations: { summary: down }
`;
  const prom = `scrape_configs:
  - job_name: flowticket
    static_configs:
      - targets: ['auth-service:3001']
        labels: { service_name: auth-service }
      - targets: ['api-gateway:3080']
`;
  const run = (files) => checkMonitoring({ repoRoot: fixture(files), services, declared: loadDeclaredMetrics() }).errors;

  it('a clean fixture passes', () => {
    expect(run({ 'backend-ex/monitoring/rules/a.yml': good, 'backend-ex/monitoring/prometheus.yml': prom })).toEqual([]);
  });

  it('unknown metric, wrong label, missing severity, YAML syntax error', () => {
    const bad = good + `  - name: bad
    rules:
      - alert: A
        expr: rate(flowticket_failed_login_attempts_total[5m]) > 1
        labels: { severity: warning }
        annotations: { summary: x }
      - alert: B
        expr: rate(http_requests_total{status=~"5.."}[5m]) > 1
        labels: { severity: warning }
        annotations: { summary: x }
      - alert: C
        expr: up == 0
`;
    const errors = run({ 'backend-ex/monitoring/rules/a.yml': bad, 'backend-ex/monitoring/rules/broken.yml': 'a: [1, 2\n' });
    expect(errors.some((e) => e.includes('"flowticket_failed_login_attempts_total" is not declared'))).toBe(true);
    expect(errors.some((e) => e.includes('"http_requests_total" has no label "status"'))).toBe(true);
    expect(errors.some((e) => e.includes('C: label severity'))).toBe(true);
    expect(errors.some((e) => e.includes('C: annotation summary is missing'))).toBe(true);
    expect(errors.some((e) => e.includes('broken.yml: YAML does not parse'))).toBe(true);
  });

  it('missing self-check, duplicate alert names, rule directories that differ', () => {
    const noSelfCheck = `groups:
  - name: g
    rules:
      - alert: X
        expr: sum(up) > 0
        labels: { severity: info }
        annotations: { summary: x }
      - alert: X
        expr: sum(up) > 1
        labels: { severity: info }
        annotations: { summary: x }
`;
    const errors = run({
      'backend-ex/monitoring/rules/a.yml': noSelfCheck,
      'backend-ex/monitoring/prometheus/rules/a.yml': good,
    });
    expect(errors.some((e) => e.includes('self-check is missing'))).toBe(true);
    expect(errors.some((e) => e.includes('alert name already used'))).toBe(true);
    expect(errors.some((e) => e.includes('differs from monitoring/prometheus/rules/a.yml'))).toBe(true);
  });

  it('dashboards: unknown metric in a panel, LogQL panels are skipped', () => {
    const dash = JSON.stringify({ title: 't', panels: [
      { title: 'ok', datasource: { type: 'prometheus' }, targets: [{ expr: 'sum(rate(http_requests_total[5m]))' }] },
      { title: 'bad', datasource: { type: 'prometheus' }, targets: [{ expr: 'flowticket_process_resident_memory_bytes' }, { expr: 'nope_total' }] },
      { title: 'logs', datasource: { type: 'loki' }, targets: [{ expr: '{job="flowticket"} |~ "error"' }] },
    ] });
    const errors = run({ 'backend-ex/monitoring/rules/a.yml': good, 'backend-ex/monitoring/grafana/dashboards/d.json': dash });
    expect(errors.filter((e) => e.includes('panel "bad"')).length).toBe(2);
    expect(errors.some((e) => e.includes('panel "ok"') || e.includes('panel "logs"'))).toBe(false);
  });

  it('scrape targets: unknown port, wrong service name, service not scraped', () => {
    const wrong = `scrape_configs:
  - job_name: flowticket
    static_configs:
      - targets: ['auth-service:3999']
      - targets: ['auth-service:3080']
      - targets: ['x:3001']
        labels: { service_name: not-auth }
`;
    const errors = run({ 'backend-ex/monitoring/rules/a.yml': good, 'backend-ex/monitoring/prometheus.yml': wrong });
    expect(errors.some((e) => e.includes('auth-service:3999 is not a port of the service registry'))).toBe(true);
    expect(errors.some((e) => e.includes('auth-service:3080 has the port of api-gateway'))).toBe(true);
    expect(errors.some((e) => e.includes('labelled service_name=not-auth'))).toBe(true);
  });

  it('Alertmanager: missing receiver, label no rule sets, env placeholder, real-looking webhook', () => {
    const am = `route:
  receiver: default
  routes:
    - matchers: [ 'component="database"' ]
      receiver: nowhere
receivers:
  - name: default
    slack_configs:
      - api_url: '\${SLACK_WEBHOOK_URL}'
`;
    const secret = `route: { receiver: d }
receivers:
  - name: d
    webhook_configs:
      - url: 'https://hooks.slack.com/services/T01234567/B01234567/abcdefghijklmnop'
`;
    const errors = run({ 'backend-ex/monitoring/rules/a.yml': good, 'backend-ex/monitoring/alertmanager/alertmanager.yml': am, 'backend-ex/monitoring/alertmanager/real.yml': secret });
    expect(errors.some((e) => e.includes('receiver "nowhere" which is not defined'))).toBe(true);
    expect(errors.some((e) => e.includes('label "component" which no rule sets'))).toBe(true);
    expect(errors.some((e) => e.includes('unexpanded ${ENV} placeholder'))).toBe(true);
    expect(errors.some((e) => e.includes('real webhook URL'))).toBe(true);
  });

  it('Alertmanager: a YOUR_... template placeholder is refused (the pod would crash with "unsupported scheme")', () => {
    const am = `global:
  slack_api_url: 'YOUR_SLACK_WEBHOOK_URL'
route:
  receiver: default
receivers:
  - name: default
`;
    const errors = run({ 'backend-ex/monitoring/rules/a.yml': good, 'backend-ex/monitoring/alertmanager/alertmanager.yml': am });
    expect(errors.some((e) => e.includes('template placeholder'))).toBe(true);
  });

  it('a missing bind-mounted file of a monitoring service', () => {
    const compose = `services:
  prometheus:
    volumes:
      - ./prometheus/prometheus.yml:/etc/prometheus/prometheus.yml
      - ./missing:/x
`;
    const errors = run({ 'backend-ex/monitoring/rules/a.yml': good, 'backend-ex/monitoring/docker-compose.monitoring.yml': compose, 'backend-ex/monitoring/prometheus/prometheus.yml': prom });
    expect(errors.some((e) => e.includes('mounts ./missing, which does not exist'))).toBe(true);
    expect(errors.some((e) => e.includes('prometheus.yml, which does not exist'))).toBe(false);
  });
});
