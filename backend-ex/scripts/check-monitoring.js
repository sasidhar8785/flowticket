#!/usr/bin/env node
/**
 * Static check of the monitoring configuration (no Prometheus, Grafana or Docker needed).   npm run check:monitoring
 *
 * It fails when
 *   - a YAML file under backend-ex/monitoring or k8s/monitoring does not parse (rule files, Prometheus, Alertmanager,
 *     Grafana provisioning, ConfigMaps - also the rules and configs embedded in a ConfigMap);
 *   - an alert / recording rule or a Grafana panel uses a metric that no service declares (see DECLARED METRICS below);
 *   - a selector filters on a label that the metric does not have (for example status="500" on http_requests_total, whose
 *     label is status_code) - such a rule parses fine and silently never matches;
 *   - a scrape target of the FlowTicket jobs is not a service of backend-ex/shared/service-registry.cjs, has the wrong
 *     port or service_name, or a registry service is not scraped at all;
 *   - the two rule directories of the Docker stacks differ, an alert has no severity or summary, a rule set has no
 *     monitoring self-check (absent(up{job="flowticket"}) and up == 0), alert names repeat inside one rule set;
 *   - an Alertmanager route points at a missing receiver or matches on a label that no rule sets, or the file holds an
 *     unexpanded ${ENV} placeholder, a YOUR_... template placeholder (Alertmanager refuses to load it) or something that looks
 *     like a real webhook URL / key;
 *   - a bind-mounted file of the monitoring compose services does not exist.
 *
 * DECLARED METRICS = every family registered by backend-ex/shared/metrics.cjs (which loads simple-metrics.cjs and
 * business-metrics.cjs: the HTTP, auth, ticket, SLA, workflow, websocket, database, cache and tenant families, plus the
 * prom-client default process_* / nodejs_* / flowticket_* metrics) with its label names.
 *
 * ALLOW-LIST (metrics that are not emitted by a FlowTicket service but by an exporter or by Prometheus itself, so they
 * cannot be verified here): see EXPORTER_PREFIXES and BUILTIN_METRICS below. Add to them only when a real exporter of the
 * monitoring stack provides the metric.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND_ROOT = path.resolve(HERE, '..');
export const REPO_ROOT = path.resolve(BACKEND_ROOT, '..');

/** Metrics of the exporters in the monitoring stack (node-exporter, postgres-exporter, redis-exporter, cAdvisor / kubelet, kube-state-metrics). */
export const EXPORTER_PREFIXES = ['node_', 'pg_', 'redis_', 'container_', 'kube_'];
/** Series that Prometheus and the other stack components create themselves. */
export const BUILTIN_METRICS = ['up', 'ALERTS', 'ALERTS_FOR_STATE'];
export const BUILTIN_PREFIXES = ['scrape_', 'prometheus_', 'loki_', 'grafana_', 'alertmanager_', 'go_'];
/** prom-client default metrics that exist only on Linux (the check may run on macOS, where the library does not register them). */
export const PLATFORM_METRICS = ['process_virtual_memory_bytes', 'process_heap_bytes', 'process_open_fds', 'process_max_fds'];
/**
 * Names that only the ticket-service and the API gateway still emit (shared/metrics.cjs keeps them for old dashboards).
 * A rule or panel built on them is empty for the other 29 services: use the standard name that every service emits.
 */
export const LEGACY_ONLY_TICKET_AND_GATEWAY = [
  [/^flowticket_(process|nodejs)_/, 'the standard process_* / nodejs_* metric'],
  [/^http_request_duration_ms(_bucket|_sum|_count)?$/, 'http_request_duration_seconds'],
];
/** Labels every sample carries from the services (setServiceName) or the scrape configuration. */
export const COMMON_LABELS = ['service', 'environment', 'job', 'instance', 'group', 'service_name', 'monitor', 'cluster',
  'kubernetes_namespace', 'kubernetes_pod_name', 'kubernetes_node', 'namespace', 'pod', 'container'];

const PROMQL_KEYWORDS = new Set(['by', 'without', 'on', 'ignoring', 'group_left', 'group_right', 'bool', 'offset', 'and', 'or', 'unless',
  'inf', 'nan', 'start', 'end']);

// ---------------------------------------------------------------------------------------------------------------------
// declared metrics
// ---------------------------------------------------------------------------------------------------------------------

/** Map: exposed series name -> { base, type, labels:Set } for every metric family the services declare. */
export function loadDeclaredMetrics() {
  const { register } = require('../shared/metrics.cjs');
  const out = new Map();
  for (const metric of register.getMetricsAsArray()) {
    const labels = new Set(metric.labelNames || []);
    const names = [metric.name];
    if (metric.type === 'histogram') {
      names.push(`${metric.name}_bucket`, `${metric.name}_sum`, `${metric.name}_count`);
      labels.add('le');
    } else if (metric.type === 'summary') {
      names.push(`${metric.name}_sum`, `${metric.name}_count`);
      labels.add('quantile');
    }
    for (const n of names) out.set(n, { base: metric.name, type: metric.type, labels });
  }
  return out;
}

export function isAllowed(name) {
  return BUILTIN_METRICS.includes(name) || PLATFORM_METRICS.includes(name)
    || [...EXPORTER_PREFIXES, ...BUILTIN_PREFIXES].some((p) => name.startsWith(p));
}

// ---------------------------------------------------------------------------------------------------------------------
// PromQL (just enough to find metric names and label matchers; this is not a PromQL parser)
// ---------------------------------------------------------------------------------------------------------------------

function stripStrings(expr) {
  return expr.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g, '""');
}

/** Metric names used by an expression (functions, label names, durations and keywords are not metric names). */
export function extractMetricNames(expr) {
  let s = stripStrings(String(expr))
    .replace(/\$\{?\w+\}?/g, '1') // Grafana variables / $__rate_interval
    .replace(/\[[^\]]*\]/g, '') // range selectors and subquery steps
    .replace(/\{[^}]*\}/g, ''); // label matchers
  s = s.replace(/\b(?:by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/g, ' ');
  const names = new Set();
  const re = /(?<![\w:.])([a-zA-Z_:][a-zA-Z0-9_:]*)(?![\w:])(?!\s*\()/g;
  let m;
  while ((m = re.exec(s))) {
    if (!PROMQL_KEYWORDS.has(m[1].toLowerCase())) names.add(m[1]);
  }
  return [...names];
}

/** Label names used in selectors: [{ metric, label }]. */
export function extractMatchers(expr) {
  const s = stripStrings(String(expr).replace(/\$\{?\w+\}?/g, '1'));
  const out = [];
  const re = /([a-zA-Z_:][a-zA-Z0-9_:]*)\s*\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(s))) {
    const lre = /([a-zA-Z_]\w*)\s*(?:=~|!~|!=|=)/g;
    let l;
    while ((l = lre.exec(m[2]))) out.push({ metric: m[1], label: l[1] });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// files
// ---------------------------------------------------------------------------------------------------------------------

function walk(dir, predicate, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, acc);
    else if (predicate(entry.name)) acc.push(full);
  }
  return acc;
}

const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');

/** Parses a (possibly multi-document) YAML file. */
function parseYaml(file, errors, root) {
  try {
    return yaml.loadAll(fs.readFileSync(file, 'utf8')).filter((d) => d != null);
  } catch (e) {
    errors.push(`${rel(root, file)}: YAML does not parse: ${String(e.message).split('\n')[0]}`);
    return [];
  }
}

/** Parses a string embedded in a ConfigMap; null when it is not YAML (a template, a shell script ...). */
function parseEmbedded(text) {
  try {
    const doc = yaml.load(text);
    return doc && typeof doc === 'object' ? doc : null;
  } catch {
    return null;
  }
}

/** Every object that looks like a rules file / a Prometheus config / an Alertmanager config, with where it came from. */
function classify(doc, origin, found) {
  if (!doc || typeof doc !== 'object') return;
  if (Array.isArray(doc.groups) && doc.groups.every((g) => g && Array.isArray(g.rules))) found.rules.push({ origin, doc });
  if (Array.isArray(doc.scrape_configs) && !doc.clients && !doc.positions) found.prometheus.push({ origin, doc }); // not a Promtail config
  if (doc.route && doc.receivers) found.alertmanager.push({ origin, doc });
  if (doc.kind === 'ConfigMap' && doc.data && typeof doc.data === 'object') {
    for (const [key, value] of Object.entries(doc.data)) {
      if (typeof value !== 'string' || !/\.(ya?ml)$/.test(key)) continue;
      classify(parseEmbedded(value), `${origin} (ConfigMap data ${key})`, found);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// the check
// ---------------------------------------------------------------------------------------------------------------------

/**
 * @param {object} [options]
 * @param {string} [options.repoRoot]
 * @param {Map}    [options.declared]   declared metrics (default: loaded from backend-ex/shared)
 * @param {Array}  [options.services]   service registry (default: backend-ex/shared/service-registry.cjs)
 * @returns {{ errors: string[], stats: object }}
 */
export function checkMonitoring({ repoRoot = REPO_ROOT, declared = loadDeclaredMetrics(), services = require('../shared/service-registry.cjs').SERVICES } = {}) {
  const errors = [];
  const err = (m) => errors.push(m);
  const backend = path.join(repoRoot, 'backend-ex');
  const roots = [path.join(backend, 'monitoring'), path.join(repoRoot, 'k8s', 'monitoring')];
  const stats = { yamlFiles: 0, rules: 0, alerts: 0, dashboards: 0, panels: 0, targets: 0, metrics: new Set() };

  // 1. YAML files -------------------------------------------------------------------------------------------------
  const found = { rules: [], prometheus: [], alertmanager: [] };
  for (const root of roots) {
    for (const file of walk(root, (n) => /\.ya?ml$/.test(n))) {
      stats.yamlFiles += 1;
      for (const doc of parseYaml(file, errors, repoRoot)) classify(doc, rel(repoRoot, file), found);
    }
  }

  // 2. rules ------------------------------------------------------------------------------------------------------
  const ruleSets = new Map(); // set name -> [{origin, group, rule}]
  const ruleLabelKeys = new Map(); // set name -> Set of label keys
  const setOf = (origin) => (origin.startsWith('k8s/') ? 'k8s' : origin.startsWith('backend-ex/monitoring/prometheus/rules/') ? 'standalone' : origin.startsWith('backend-ex/monitoring/rules/') ? 'compose' : 'other');
  for (const { origin, doc } of found.rules) {
    const setName = setOf(origin);
    if (!ruleSets.has(setName)) { ruleSets.set(setName, []); ruleLabelKeys.set(setName, new Set()); }
    for (const group of doc.groups) {
      for (const rule of group.rules) {
        ruleSets.get(setName).push({ origin, group: group.name, rule });
        Object.keys(rule.labels || {}).forEach((k) => ruleLabelKeys.get(setName).add(k));
      }
    }
  }

  const recorded = new Set();
  for (const items of ruleSets.values()) for (const { rule } of items) if (rule.record) recorded.add(rule.record);

  const checkExpression = (where, expr) => {
    if (typeof expr !== 'string' || !expr.trim()) { err(`${where}: empty expression`); return; }
    for (const name of extractMetricNames(expr)) {
      stats.metrics.add(name);
      const legacy = LEGACY_ONLY_TICKET_AND_GATEWAY.find(([re]) => re.test(name));
      if (legacy) { err(`${where}: "${name}" is emitted only by the ticket-service and the gateway; use ${legacy[1]}, which every service emits`); continue; }
      if (declared.has(name) || recorded.has(name) || isAllowed(name)) continue;
      err(`${where}: metric "${name}" is not declared by any FlowTicket service (backend-ex/shared/simple-metrics.cjs, business-metrics.cjs) and is not an allowed exporter metric`);
    }
    for (const { metric, label } of extractMatchers(expr)) {
      const info = declared.get(metric);
      if (!info || label === '__name__') continue;
      if (!info.labels.has(label) && !COMMON_LABELS.includes(label)) {
        err(`${where}: "${metric}" has no label "${label}" (its labels: ${[...info.labels].join(', ') || 'none'}); this selector never matches`);
      }
    }
  };

  for (const [setName, items] of ruleSets) {
    const seen = new Map();
    let hasAbsent = false;
    let hasDown = false;
    for (const { origin, group, rule } of items) {
      stats.rules += 1;
      const id = rule.alert || rule.record || '(unnamed rule)';
      const where = `${origin} [${group}] ${id}`;
      checkExpression(where, rule.expr);
      if (typeof rule.expr === 'string') {
        if (/absent\(\s*up\{[^}]*job="flowticket"/.test(rule.expr)) hasAbsent = true;
        if (/\bup\{[^}]*job="flowticket"[^}]*\}\s*==\s*0/.test(rule.expr)) hasDown = true;
      }
      if (rule.alert) {
        stats.alerts += 1;
        if (seen.has(rule.alert)) err(`${where}: alert name already used in ${seen.get(rule.alert)} (same rule set "${setName}")`);
        seen.set(rule.alert, origin);
        if (!['critical', 'warning', 'info'].includes(rule.labels && rule.labels.severity)) err(`${where}: label severity must be critical, warning or info`);
        if (!rule.annotations || !rule.annotations.summary) err(`${where}: annotation summary is missing`);
        for (const [k, v] of Object.entries(rule.annotations || {})) {
          if (typeof v === 'string' && /https?:\/\/[^\s"]*example\.|docs\.flowticket\.io/.test(v)) err(`${where}: annotation ${k} links to a placeholder site`);
        }
      }
    }
    if (setName !== 'other') {
      if (!hasAbsent) err(`rule set "${setName}": the monitoring self-check is missing (an alert on absent(up{job="flowticket"}))`);
      if (!hasDown) err(`rule set "${setName}": the monitoring self-check is missing (an alert on up{job="flowticket"} == 0 per service)`);
    }
  }

  // The two Docker stacks mount different directories: they must stay identical.
  const dirA = path.join(backend, 'monitoring', 'rules');
  const dirB = path.join(backend, 'monitoring', 'prometheus', 'rules');
  if (fs.existsSync(dirA) && fs.existsSync(dirB)) {
    const names = new Set([...fs.readdirSync(dirA), ...fs.readdirSync(dirB)].filter((n) => /\.ya?ml$/.test(n)));
    for (const n of names) {
      const a = path.join(dirA, n);
      const b = path.join(dirB, n);
      if (!fs.existsSync(a) || !fs.existsSync(b)) err(`monitoring/rules and monitoring/prometheus/rules must hold the same files: ${n} exists in only one`);
      else if (fs.readFileSync(a, 'utf8') !== fs.readFileSync(b, 'utf8')) err(`monitoring/rules/${n} differs from monitoring/prometheus/rules/${n}; keep them identical`);
    }
  }

  // 3. Grafana dashboards -------------------------------------------------------------------------------------------
  const dashboardFiles = roots.flatMap((root) => walk(root, (n) => n.endsWith('.json')));
  // Loki: a stream selector may only use labels that promtail really attaches (a typo here gives a silently empty panel).
  const promtailText = roots.flatMap((root) => walk(root, (n) => /^promtail.*\.ya?ml$/.test(n))).map((f) => fs.readFileSync(f, 'utf8').replace(/#.*$/gm, '')).join('\n');
  const checkLokiSelector = (where, expr) => {
    if (!promtailText) return;
    const selector = /\{([^}]*)\}/.exec(expr);
    for (const m of selector ? selector[1].matchAll(/([a-zA-Z_]\w*)\s*(?:=~|!~|!=|=)/g) : []) {
      if (!new RegExp(`\\b${m[1]}\\b`).test(promtailText)) err(`${where}: LogQL selector uses label "${m[1]}", which no promtail config sets`);
    }
  };
  for (const file of dashboardFiles) {
    let dash;
    try { dash = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { err(`${rel(repoRoot, file)}: JSON does not parse: ${e.message}`); continue; }
    if (!dash || !Array.isArray(dash.panels)) continue;
    stats.dashboards += 1;
    const visit = (panels) => {
      for (const panel of panels || []) {
        stats.panels += 1;
        for (const target of panel.targets || []) {
          const ds = `${(target.datasource && (target.datasource.type || target.datasource.uid)) || ''}${(panel.datasource && (panel.datasource.type || panel.datasource.uid)) || ''}`;
          if (/loki/i.test(ds) && typeof target.expr === 'string') checkLokiSelector(`${rel(repoRoot, file)} panel "${panel.title}"`, target.expr);
          if (/loki|tempo|jaeger/i.test(ds)) continue; // LogQL / traces
          if (typeof target.expr !== 'string' || target.expr.trim().startsWith('{')) continue;
          checkExpression(`${rel(repoRoot, file)} panel "${panel.title}"`, target.expr);
        }
        visit(panel.panels);
      }
    };
    visit(dash.panels);
  }

  // 4. scrape targets -----------------------------------------------------------------------------------------------
  const byPort = new Map(services.map((s) => [s.port, s]));
  const byName = new Map(services.map((s) => [s.name, s]));
  for (const { origin, doc } of found.prometheus) {
    const jobs = doc.scrape_configs.filter((j) => /^flowticket/.test(j.job_name || ''));
    if (jobs.length === 0) continue;
    const covered = new Set();
    for (const job of jobs) {
      for (const group of job.static_configs || []) {
        for (const target of group.targets || []) {
          stats.targets += 1;
          const m = /^([^:]+):(\d+)$/.exec(String(target));
          if (!m) { err(`${origin} job ${job.job_name}: target "${target}" is not host:port`); continue; }
          const [, host, portText] = m;
          const svc = byPort.get(Number(portText));
          if (!svc) { err(`${origin} job ${job.job_name}: target ${target} is not a port of the service registry`); continue; }
          if (byName.has(host) && host !== svc.name) err(`${origin} job ${job.job_name}: target ${target} has the port of ${svc.name}`);
          const label = group.labels && group.labels.service_name;
          if (label && label !== svc.name) err(`${origin} job ${job.job_name}: target ${target} is labelled service_name=${label}, the registry says ${svc.name}`);
          covered.add(svc.name);
        }
      }
      // Kubernetes pod discovery: the `keep` regex on the app label lists the services
      for (const rc of job.relabel_configs || []) {
        if (rc.action === 'keep' && (rc.source_labels || []).includes('__meta_kubernetes_pod_label_app') && rc.regex) {
          for (const name of String(rc.regex).replace(/^\(|\)$/g, '').split('|')) {
            if (!byName.has(name)) err(`${origin} job ${job.job_name}: app "${name}" is not a service of the registry`);
            covered.add(name);
          }
        }
      }
    }
    for (const svc of services) {
      if (!covered.has(svc.name)) err(`${origin}: service ${svc.name} (port ${svc.port}) is not scraped by the flowticket jobs`);
    }
  }

  // 5. Alertmanager --------------------------------------------------------------------------------------------------
  const SECRET_LIKE = /hooks\.slack\.com\/services\/[A-Z0-9]{6,}|\bxox[abp]-[0-9A-Za-z-]{10,}|\b[a-f0-9]{32}\b|sk-[A-Za-z0-9]{20,}|-----BEGIN/;
  const BUILTIN_ROUTE_LABELS = ['alertname', 'job', 'instance', 'service', 'service_name', 'namespace', 'cluster', 'severity'];
  for (const { origin, doc } of found.alertmanager) {
    const receivers = new Set((doc.receivers || []).map((r) => r.name));
    const setName = origin.startsWith('k8s/') ? 'k8s' : 'compose';
    const known = new Set([...(ruleLabelKeys.get(setName) || []), ...(ruleLabelKeys.get('standalone') || []), ...BUILTIN_ROUTE_LABELS]);
    const checkRoute = (route, p) => {
      if (route.receiver && !receivers.has(route.receiver)) err(`${origin}: route ${p} sends to receiver "${route.receiver}" which is not defined`);
      const keys = [
        ...Object.keys(route.match || {}), ...Object.keys(route.match_re || {}),
        ...(route.matchers || []).map((m) => /^\s*([a-zA-Z_]\w*)/.exec(m)?.[1]).filter(Boolean),
      ];
      for (const k of keys) if (!known.has(k)) err(`${origin}: route ${p} matches on label "${k}" which no rule sets`);
      (route.routes || []).forEach((r, i) => checkRoute(r, `${p}.routes[${i}]`));
    };
    if (!receivers.has(doc.route.receiver)) err(`${origin}: the root route sends to receiver "${doc.route.receiver}" which is not defined`);
    checkRoute(doc.route, 'route');
    const text = JSON.stringify(doc);
    if (/\$\{[A-Z_]+\}/.test(text)) err(`${origin}: contains an unexpanded \${ENV} placeholder; Alertmanager does not expand environment variables`);
    if (/\b(?:YOUR|REPLACE|CHANGEME)_[A-Z_]{3,}/.test(text)) err(`${origin}: contains a template placeholder such as YOUR_SLACK_WEBHOOK_URL; Alertmanager refuses to load it ("unsupported scheme"). Ship without a destination and document how to add one`);
    if (SECRET_LIKE.test(text)) err(`${origin}: contains something that looks like a real webhook URL, token or key; use a *_file setting`);
  }
  for (const file of roots.flatMap((root) => walk(root, (n) => /alertmanager.*\.ya?ml$/.test(n)))) {
    if (SECRET_LIKE.test(fs.readFileSync(file, 'utf8'))) err(`${rel(repoRoot, file)}: contains something that looks like a real webhook URL, token or key (comments included)`);
  }

  const RUNTIME_DIRS = new Set(['./logs']);
  // 6. bind mounts of the monitoring compose services ----------------------------------------------------------------
  const composeFiles = [
    ...walk(path.join(backend, 'monitoring'), (n) => /^docker-compose.*\.ya?ml$/.test(n)),
    path.join(backend, 'docker-compose.yml'),
  ].filter((f) => fs.existsSync(f));
  for (const file of composeFiles) {
    const isMain = path.basename(file) === 'docker-compose.yml';
    for (const doc of parseYaml(file, errors, repoRoot)) {
      for (const [name, svc] of Object.entries(doc.services || {})) {
        if (isMain && !(svc.profiles || []).includes('monitoring')) continue;
        for (const volume of svc.volumes || []) {
          const src = typeof volume === 'string' ? volume.split(':')[0] : volume.source;
          if (typeof src !== 'string' || !src.startsWith('./')) continue;
          if (RUNTIME_DIRS.has(src.replace(/\/$/, ''))) continue; // gitignored; Docker creates it on first start
          if (!fs.existsSync(path.resolve(path.dirname(file), src))) err(`${rel(repoRoot, file)}: service ${name} mounts ${src}, which does not exist`);
        }
      }
    }
  }

  if (stats.rules === 0) err('no alert or recording rules were found under backend-ex/monitoring or k8s/monitoring');
  return { errors, stats };
}

function main() {
  const { errors, stats } = checkMonitoring();
  console.log(`check:monitoring  ${stats.yamlFiles} YAML files, ${stats.alerts} alerts (${stats.rules} rules), ${stats.dashboards} dashboards with ${stats.panels} panels, ${stats.targets} scrape targets, ${stats.metrics.size} distinct metric names used`);
  if (errors.length === 0) {
    console.log('OK: every rule and panel uses a declared metric, every scrape target is a registry service.');
    return 0;
  }
  for (const e of errors) console.error(`  - ${e}`);
  console.error(`\n${errors.length} problem(s). Declared metrics live in backend-ex/shared/simple-metrics.cjs and business-metrics.cjs.`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main()); // prom-client's default collectors may hold the event loop open
}
