/**
 * Source presets for inbound webhooks: ready-made payload mappings and sender authentication for the tools that
 * cannot be told to sign requests the way FlowTicket's own scheme does (docs/guides/INTAKE_CHANNELS.md).
 *
 * A preset has
 *   auth       how the sender proves itself:
 *                hmac    FlowTicket scheme: X-Webhook-Timestamp + X-Webhook-Signature (generic scripts, CI)
 *                token   the secret as `Authorization: Bearer <secret>`, `Authorization: Basic` (user or password) or
 *                        `X-Webhook-Token: <secret>` (Alertmanager, Grafana, Datadog, Zabbix, Nagios ...)
 *                sentry  `Sentry-Hook-Signature`: hex HMAC-SHA256 of the raw body with the integration's client secret
 *                github  `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body>`
 *                url     nothing but the secret URL (Azure Monitor action groups and AWS SNS cannot send a secret header)
 *   transform  (payload, headers) -> { items: [fields], ignored?: reason, errors?: [..], action?: 'subscribe', url? }
 *              `fields` use the names of webhook-mapping.js (title, description, priority, category, status,
 *              external_id, tags, comment, ...) plus two flags for alert tools:
 *                onExisting      'update' (default) | 'reopen' (only reopen a resolved ticket) | 'noop'
 *                createIfMissing false: a "resolved" message for an alert we never saw creates nothing
 *   sample     a realistic payload (also what "Send test" pushes through the real pipeline)
 *
 * Pure functions, no I/O: unit tested in tests/unit/inbound-presets.test.js.
 */

import crypto from 'node:crypto';
import { verifyWebhookSignature } from '../../../../shared/webhook-signature.js';
import { mapWebhookPayload, VALID_PRIORITIES } from './webhook-mapping.js';

const MAX_ITEMS = 50;
const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const str = (v) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const hash = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 24);

const SEVERITY = {
  critical: 'critical', crit: 'critical', page: 'critical', fatal: 'critical', emergency: 'critical', p0: 'critical', p1: 'critical', sev0: 'critical', sev1: 'critical', disaster: 'critical',
  high: 'high', major: 'high', error: 'high', err: 'high', p2: 'high', sev2: 'high', alert: 'high',
  warning: 'medium', warn: 'medium', medium: 'medium', average: 'medium', moderate: 'medium', p3: 'medium', sev3: 'medium',
  info: 'low', information: 'low', informational: 'low', low: 'low', minor: 'low', debug: 'low', none: 'low', notice: 'low', p4: 'low', p5: 'low', sev4: 'low', trivial: 'low'
};
export const severityToPriority = (value, fallback = 'medium') => SEVERITY[String(value ?? '').trim().toLowerCase()] || fallback;

function labelLines(labels) {
  const entries = Object.entries(isObj(labels) ? labels : {}).slice(0, 25);
  return entries.length ? entries.map(([k, v]) => `- ${k}: ${clip(str(v), 200)}`).join('\n') : '';
}

const join = (...parts) => parts.filter((p) => typeof p === 'string' && p.trim()).join('\n\n');

// ---------------------------------------------------------------------------------------------------------------------
// Alertmanager (Prometheus) and Grafana (unified alerting uses the same envelope)
// ---------------------------------------------------------------------------------------------------------------------

function alertFromEnvelope(alert, envelope, { source }) {
  const labels = isObj(alert.labels) ? alert.labels : {};
  const ann = isObj(alert.annotations) ? alert.annotations : {};
  const where = labels.instance || labels.host || labels.hostname || labels.pod || labels.namespace || labels.job || '';
  const title = clip(ann.summary || ann.title || `${labels.alertname || 'Alert'}${where ? ` on ${where}` : ''}`, 255);
  const resolved = String(alert.status || envelope.status).toLowerCase() === 'resolved';
  const description = join(
    clip(ann.description || ann.message || '', 4000),
    labelLines(labels) && `Labels:\n${labelLines(labels)}`,
    ann.runbook_url && `Runbook: ${clip(ann.runbook_url, 500)}`,
    alert.dashboardURL && `Dashboard: ${clip(alert.dashboardURL, 500)}`,
    alert.panelURL && `Panel: ${clip(alert.panelURL, 500)}`,
    alert.generatorURL && `Source: ${clip(alert.generatorURL, 500)}`,
    alert.startsAt && `Started: ${clip(alert.startsAt, 40)}`
  );
  const fingerprint = alert.fingerprint || hash(JSON.stringify(labels));
  const item = {
    title,
    description: description || title,
    priority: severityToPriority(labels.severity || labels.priority, 'medium'),
    external_id: `${source}-${fingerprint}`,
    tags: [source, ...(labels.alertname ? [clip(String(labels.alertname), 50)] : [])].slice(0, 5),
    createIfMissing: !resolved,
    onExisting: resolved ? 'update' : 'reopen'
  };
  if (resolved) {
    item.status = 'resolved';
    item.comment = `Alert resolved${alert.endsAt && !alert.endsAt.startsWith('0001') ? ` at ${clip(alert.endsAt, 40)}` : ''}.`;
  } else {
    item.existingComment = 'Alert is firing again.';
  }
  return item;
}

function alertmanagerLike(source) {
  return (payload) => {
    if (!isObj(payload)) return { errors: ['body must be a JSON object'] };
    if (Array.isArray(payload.alerts)) {
      const items = payload.alerts.slice(0, MAX_ITEMS).filter(isObj).map((a) => alertFromEnvelope(a, payload, { source }));
      if (!items.length) return { ignored: 'no alerts in the notification', items: [] };
      return { items };
    }
    // Grafana legacy alerting: { title, ruleName, state: alerting | ok | no_data, message, ruleId, ruleUrl, evalMatches }
    if (source === 'grafana' && (payload.ruleName || payload.ruleId !== undefined)) {
      const state = String(payload.state || '').toLowerCase();
      if (!['alerting', 'ok', 'no_data', 'pending'].includes(state)) return { ignored: `state "${state}" ignored`, items: [] };
      if (state === 'pending') return { ignored: 'pending alerts are not ticketed', items: [] };
      const resolved = state === 'ok';
      return {
        items: [{
          title: clip(payload.title || payload.ruleName, 255),
          description: join(clip(payload.message, 4000), labelLines(payload.tags), payload.ruleUrl && `Rule: ${clip(payload.ruleUrl, 500)}`),
          priority: state === 'no_data' ? 'medium' : 'high',
          external_id: `grafana-rule-${payload.ruleId ?? hash(payload.ruleName)}`,
          tags: ['grafana'],
          createIfMissing: !resolved,
          onExisting: resolved ? 'update' : 'reopen',
          ...(resolved ? { status: 'resolved', comment: 'Alert is back to OK.' } : { existingComment: 'Alert is firing again.' })
        }]
      };
    }
    return { errors: ['not an Alertmanager / Grafana notification: "alerts" array expected'] };
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Sentry
// ---------------------------------------------------------------------------------------------------------------------

const sentryLevel = (level) => severityToPriority(level, 'medium');

function sentry(payload, headers = {}) {
  if (!isObj(payload)) return { errors: ['body must be a JSON object'] };
  const resource = String(headers['sentry-hook-resource'] || '').toLowerCase();
  const data = isObj(payload.data) ? payload.data : {};

  if (resource === 'installation') return { ignored: 'installation event acknowledged', items: [] };

  // Issue alert rule ("Send a notification via a webhook"), integration event_alert, or the legacy WebHooks plugin
  const event = data.event || (payload.event && isObj(payload.event) ? payload.event : null);
  if (resource === 'event_alert' || (!resource && event && !data.issue)) {
    const e = event || {};
    const issueId = e.issue_id || payload.id || e.event_id;
    const title = clip(e.title || payload.message || e.message || 'Sentry alert', 255);
    return {
      items: [{
        title,
        description: join(
          clip(e.culprit || payload.culprit, 500) && `Culprit: ${clip(e.culprit || payload.culprit, 500)}`,
          (e.web_url || e.url || payload.url) && `Sentry: ${clip(e.web_url || e.url || payload.url, 500)}`,
          (payload.project_name || e.project) && `Project: ${clip(str(payload.project_name || e.project), 200)}`,
          (data.triggered_rule || payload.triggered_rule) && `Rule: ${clip(str(data.triggered_rule || payload.triggered_rule), 200)}`
        ),
        priority: sentryLevel(e.level || payload.level),
        external_id: `sentry-issue-${issueId}`,
        tags: ['sentry'],
        onExisting: 'reopen',
        existingComment: 'The alert rule triggered again.'
      }]
    };
  }

  if (resource === 'metric_alert') {
    const m = isObj(data.metric_alert) ? data.metric_alert : {};
    const resolved = String(payload.action || data.action || m.status || '').toLowerCase() === 'resolved';
    return {
      items: [{
        title: clip(data.description_title || m.title || m.alert_rule?.name || 'Sentry metric alert', 255),
        description: join(clip(data.description_text, 3000), data.web_url && `Sentry: ${clip(data.web_url, 500)}`),
        priority: String(payload.action).toLowerCase() === 'critical' ? 'critical' : 'high',
        external_id: `sentry-metric-${m.id || hash(m.title || data.description_title)}`,
        tags: ['sentry'],
        createIfMissing: !resolved,
        onExisting: resolved ? 'update' : 'reopen',
        ...(resolved ? { status: 'resolved', comment: 'Metric alert resolved.' } : { existingComment: `Metric alert is ${clip(str(payload.action), 20) || 'firing'}.` })
      }]
    };
  }

  if (resource === 'error' && isObj(data.error)) {
    const er = data.error;
    return {
      items: [{
        title: clip(er.title || 'Sentry error', 255),
        description: join(er.web_url && `Sentry: ${clip(er.web_url, 500)}`),
        priority: sentryLevel(er.level),
        external_id: `sentry-issue-${er.issue_id || er.event_id}`,
        tags: ['sentry'], onExisting: 'reopen', existingComment: 'The error occurred again.'
      }]
    };
  }

  // Issue lifecycle: created | resolved | unresolved | assigned | archived | ignored
  const issue = isObj(data.issue) ? data.issue : null;
  if (issue) {
    const action = String(payload.action || '').toLowerCase();
    const id = `sentry-issue-${issue.id || issue.shortId}`;
    const base = {
      title: clip(issue.title || `Sentry issue ${issue.shortId || ''}`, 255),
      description: join(
        clip(issue.culprit, 500) && `Culprit: ${clip(issue.culprit, 500)}`,
        (issue.permalink || issue.web_url) && `Sentry: ${clip(issue.permalink || issue.web_url, 500)}`,
        issue.project?.slug && `Project: ${clip(issue.project.slug, 100)}`
      ),
      priority: sentryLevel(issue.level),
      external_id: id,
      tags: ['sentry']
    };
    if (action === 'created') return { items: [{ ...base, onExisting: 'reopen' }] };
    if (action === 'resolved') return { items: [{ ...base, status: 'resolved', comment: 'Resolved in Sentry.', createIfMissing: false }] };
    if (action === 'unresolved') return { items: [{ ...base, status: 'open', comment: 'Reopened in Sentry.', createIfMissing: false }] };
    return { ignored: `issue action "${action || 'unknown'}" is not ticketed`, items: [] };
  }

  return { errors: ['unrecognised Sentry payload (expected an issue, event alert or metric alert)'] };
}

// ---------------------------------------------------------------------------------------------------------------------
// Datadog (webhook integration with the recommended payload template; see `setup` below)
// ---------------------------------------------------------------------------------------------------------------------

const pick = (o, ...keys) => {
  for (const k of keys) {
    for (const variant of [k, k.toLowerCase(), k.toUpperCase()]) {
      if (o[variant] !== undefined && o[variant] !== null && o[variant] !== '') return o[variant];
    }
  }
  return undefined;
};

function datadog(payload) {
  if (!isObj(payload)) return { errors: ['body must be a JSON object'] };
  const title = clip(str(pick(payload, 'title', 'event_title', 'alert_title')), 255);
  if (!title) return { errors: ['title missing: use the recommended Datadog payload template'] };
  const transition = str(pick(payload, 'status', 'alert_transition', 'transition')).toLowerCase();
  const type = str(pick(payload, 'type', 'alert_type')).toLowerCase();
  const resolved = /recover|resolved|^ok$/.test(transition) || type === 'success';
  const p = str(pick(payload, 'priority', 'alert_priority')).toLowerCase();
  const priority = /^p[1-5]$/.test(p) ? severityToPriority(p) : severityToPriority(type === 'error' ? 'high' : type, 'medium');
  const tags = str(pick(payload, 'tags')).split(',').map((t) => t.trim()).filter(Boolean).slice(0, 4);
  const link = str(pick(payload, 'link', 'url'));
  const host = str(pick(payload, 'host', 'hostname'));
  const id = str(pick(payload, 'alert_id', 'monitor_id', 'id')) || hash(title);
  return {
    items: [{
      title,
      description: join(clip(str(pick(payload, 'body', 'text_only_msg', 'msg')), 4000), host && `Host: ${clip(host, 200)}`, link && `Datadog: ${clip(link, 500)}`),
      priority,
      external_id: `datadog-${id}`,
      tags: ['datadog', ...tags],
      createIfMissing: !resolved,
      onExisting: resolved ? 'update' : 'reopen',
      ...(resolved ? { status: 'resolved', comment: 'Monitor recovered.' } : { existingComment: `Monitor triggered again (${clip(transition, 30) || 'alert'}).` })
    }]
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Azure Monitor (common alert schema)
// ---------------------------------------------------------------------------------------------------------------------

function azureMonitor(payload) {
  if (!isObj(payload)) return { errors: ['body must be a JSON object'] };
  const ess = payload.data?.essentials;
  if (isObj(ess)) {
    const resolved = String(ess.monitorCondition || '').toLowerCase() === 'resolved';
    const targets = Array.isArray(ess.alertTargetIDs) ? ess.alertTargetIDs : [];
    const target = String(targets[0] || '').split('/').filter(Boolean).pop() || '';
    const ctx = payload.data?.alertContext;
    return {
      items: [{
        title: clip(`${ess.alertRule || 'Azure alert'}${target ? ` on ${target}` : ''}`, 255),
        description: join(
          clip(ess.description, 3000),
          `Severity: ${clip(str(ess.severity), 20)}\nService: ${clip(str(ess.monitoringService), 60)}\nSignal: ${clip(str(ess.signalType), 30)}`,
          ess.firedDateTime && `Fired: ${clip(str(ess.firedDateTime), 40)}`,
          isObj(ctx) && ctx.condition ? `Condition: ${clip(JSON.stringify(ctx.condition), 800)}` : ''
        ),
        priority: severityToPriority(ess.severity, 'medium'),
        external_id: `azure-${ess.alertId || ess.originAlertId || hash(ess.alertRule)}`,
        tags: ['azure-monitor', ...(ess.monitoringService ? [clip(String(ess.monitoringService), 50)] : [])],
        createIfMissing: !resolved,
        onExisting: resolved ? 'update' : 'reopen',
        ...(resolved ? { status: 'resolved', comment: `Alert resolved${ess.resolvedDateTime ? ` at ${clip(str(ess.resolvedDateTime), 40)}` : ''}.` } : { existingComment: 'Alert fired again.' })
      }]
    };
  }
  // Non-common (legacy) metric alert schema: { status: Activated|Resolved, context: { id, name, description, ... } }
  if (isObj(payload.context) && payload.context.name) {
    const c = payload.context;
    const resolved = String(payload.status || '').toLowerCase() === 'resolved';
    return {
      items: [{
        title: clip(`${c.name}${c.resourceName ? ` on ${c.resourceName}` : ''}`, 255),
        description: join(clip(c.description, 3000), c.portalLink && `Azure portal: ${clip(c.portalLink, 500)}`),
        priority: severityToPriority(c.severity, 'high'),
        external_id: `azure-${c.id || hash(c.name)}`,
        tags: ['azure-monitor'],
        createIfMissing: !resolved,
        onExisting: resolved ? 'update' : 'reopen',
        ...(resolved ? { status: 'resolved', comment: 'Alert resolved.' } : {})
      }]
    };
  }
  return { errors: ['not an Azure Monitor alert: choose "Enable the common alert schema" on the action group webhook'] };
}

// ---------------------------------------------------------------------------------------------------------------------
// AWS SNS (CloudWatch alarms, or any SNS topic)
// ---------------------------------------------------------------------------------------------------------------------

export const SNS_HOST_RE = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/i;

function awsSns(payload, headers = {}) {
  if (!isObj(payload)) return { errors: ['body must be a JSON object (SNS posts JSON with Content-Type text/plain)'] };
  const type = payload.Type || headers['x-amz-sns-message-type'];
  if (type === 'SubscriptionConfirmation') {
    let host = '';
    try {
      const u = new URL(String(payload.SubscribeURL || ''));
      if (u.protocol === 'https:') host = u.hostname;
    } catch { /* invalid URL */ }
    if (!SNS_HOST_RE.test(host)) return { errors: ['SubscribeURL is not an AWS SNS address'] };
    return { items: [], action: 'subscribe', url: payload.SubscribeURL, ignored: 'subscription confirmation' };
  }
  if (type === 'UnsubscribeConfirmation') return { items: [], ignored: 'unsubscribe confirmation acknowledged' };
  if (type !== 'Notification') return { errors: ['not an SNS notification'] };

  let message = payload.Message;
  let parsed = null;
  if (typeof message === 'string') {
    try { parsed = JSON.parse(message); } catch { parsed = null; }
  } else if (isObj(message)) parsed = message;

  if (isObj(parsed) && parsed.AlarmName) {
    const state = String(parsed.NewStateValue || '').toUpperCase();
    if (state === 'INSUFFICIENT_DATA') return { items: [], ignored: 'INSUFFICIENT_DATA is not ticketed' };
    const resolved = state === 'OK';
    const trig = isObj(parsed.Trigger) ? parsed.Trigger : {};
    return {
      items: [{
        title: clip(`${parsed.AlarmName}${parsed.Region ? ` (${parsed.Region})` : ''}`, 255),
        description: join(
          clip(parsed.AlarmDescription, 2000),
          clip(parsed.NewStateReason, 2000),
          trig.MetricName && `Metric: ${clip(str(trig.Namespace), 80)} ${clip(str(trig.MetricName), 80)}`,
          parsed.AWSAccountId && `Account: ${clip(str(parsed.AWSAccountId), 20)}`,
          parsed.StateChangeTime && `Changed: ${clip(str(parsed.StateChangeTime), 40)}`
        ),
        priority: 'high',
        external_id: `sns-alarm-${parsed.AlarmArn || parsed.AlarmName}`,
        tags: ['aws', 'cloudwatch'],
        createIfMissing: !resolved,
        onExisting: resolved ? 'update' : 'reopen',
        ...(resolved ? { status: 'resolved', comment: 'Alarm is back to OK.' } : { existingComment: 'Alarm is in ALARM again.' })
      }]
    };
  }
  const text = typeof message === 'string' ? message : JSON.stringify(parsed ?? message ?? '');
  const title = clip(payload.Subject || text.split('\n')[0] || 'SNS notification', 255);
  return {
    items: [{
      title,
      description: clip(text, 8000) || title,
      priority: 'medium',
      external_id: `sns-${payload.MessageId || hash(text)}`,
      tags: ['aws', 'sns']
    }]
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// GitHub issues
// ---------------------------------------------------------------------------------------------------------------------

function github(payload, headers = {}) {
  const event = String(headers['x-github-event'] || '').toLowerCase();
  if (event === 'ping') return { items: [], ignored: 'ping acknowledged' };
  if (!isObj(payload) || !isObj(payload.repository)) return { errors: ['not a GitHub webhook payload'] };
  const repo = payload.repository.full_name;
  const issue = payload.issue;
  if (!isObj(issue) || issue.pull_request) return { items: [], ignored: `GitHub "${event || 'event'}" is not ticketed (only issues and issue comments)` };
  const ref = `${repo}#${issue.number}`;
  const labels = (Array.isArray(issue.labels) ? issue.labels : []).map((l) => String(l?.name || l)).filter(Boolean);
  const priority = labels.map((l) => SEVERITY[l.toLowerCase().replace(/^(priority|severity)[: /-]*/, '')]).find(Boolean) || 'medium';
  const base = {
    title: clip(`[${ref}] ${issue.title}`, 255),
    description: join(clip(issue.body, 8000), `GitHub: ${clip(issue.html_url, 500)}`, `Opened by ${clip(issue.user?.login, 100)}`),
    priority,
    external_id: `github-${repo}#${issue.number}`,
    tags: ['github', ...labels.slice(0, 3).map((l) => clip(l, 50))],
    requester_name: clip(issue.user?.login, 100) || undefined
  };
  const action = String(payload.action || '').toLowerCase();
  if (event === 'issue_comment') {
    if (action !== 'created') return { items: [], ignored: `comment action "${action}" ignored` };
    return { items: [{ ...base, comment: `${clip(payload.comment?.user?.login, 100)} commented on GitHub:\n\n${clip(payload.comment?.body, 8000)}`, createIfMissing: false, onExisting: 'update', title: undefined, description: undefined }] };
  }
  if (action === 'opened') return { items: [{ ...base, onExisting: 'reopen' }] };
  if (action === 'reopened') return { items: [{ ...base, status: 'open', comment: 'Reopened on GitHub.', onExisting: 'update' }] };
  if (action === 'closed') return { items: [{ ...base, status: 'resolved', comment: 'Closed on GitHub.', createIfMissing: false, onExisting: 'update', title: undefined, description: undefined }] };
  if (action === 'edited') return { items: [{ ...base, createIfMissing: false, onExisting: 'update' }] };
  return { items: [], ignored: `issue action "${action}" is not ticketed` };
}

// ---------------------------------------------------------------------------------------------------------------------
// Generic JSON (the fields documented in webhook-mapping.js) in the two authentication flavours
// ---------------------------------------------------------------------------------------------------------------------

function generic(payload) {
  const mapped = mapWebhookPayload(payload);
  if (!mapped.ok) return { errors: mapped.errors };
  const f = mapped.fields;
  if (!f.title && !f.external_id) return { errors: ['title is required (or external_id of an existing ticket to update)'] };
  return { items: [f] };
}

// ---------------------------------------------------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------------------------------------------------

const BASH_TOKEN = `curl -X POST "$URL" -H "Authorization: Bearer $SECRET" -H "Content-Type: application/json" \\\n  -d '{"title":"Disk almost full on db-1","priority":"high","external_id":"alert-1042"}'`;

export const PRESETS = Object.freeze({
  generic: {
    id: 'generic', label: 'Your own script or service (signed JSON)', auth: 'hmac', defaultCategory: 'Integration', transform: generic,
    summary: 'Any code that can sign a request. The strongest option: every request is signed and replays are refused.',
    sample: { title: 'Test ticket from inbound webhook setup', description: 'Sent by the "Send test" button.', priority: 'low', external_id: 'test-sample' }
  },
  simple: {
    id: 'simple', label: 'Any tool that can send a secret header', auth: 'token', defaultCategory: 'Integration', transform: generic,
    summary: 'For tools that cannot sign requests (Zabbix, Nagios, Jenkins, Uptime Kuma, Zapier, n8n...). Sends the same JSON fields with your secret in a header.',
    example: BASH_TOKEN,
    sample: { title: 'Test ticket from inbound webhook setup', description: 'Sent by the "Send test" button.', priority: 'low', external_id: 'test-sample' }
  },
  alertmanager: {
    id: 'alertmanager', label: 'Prometheus Alertmanager', auth: 'token', defaultCategory: 'Monitoring', transform: alertmanagerLike('alertmanager'),
    summary: 'One ticket per alert. When the alert resolves, its ticket is resolved; when it fires again after being resolved, the ticket reopens.',
    example: `receivers:\n  - name: flowticket\n    webhook_configs:\n      - url: "$URL"\n        send_resolved: true\n        http_config:\n          authorization:\n            type: Bearer\n            credentials: "$SECRET"`,
    sample: { version: '4', status: 'firing', receiver: 'flowticket', alerts: [{ status: 'firing', labels: { alertname: 'HighCPU', severity: 'critical', instance: 'web-1' }, annotations: { summary: 'CPU above 95% on web-1', description: 'Sustained for 10 minutes', runbook_url: 'https://runbooks.example.com/cpu' }, startsAt: '2026-12-02T10:00:00Z', endsAt: '0001-01-01T00:00:00Z', generatorURL: 'http://prom.example.com/graph', fingerprint: 'f00dfeed' }] }
  },
  grafana: {
    id: 'grafana', label: 'Grafana alerting', auth: 'token', defaultCategory: 'Monitoring', transform: alertmanagerLike('grafana'),
    summary: 'Contact point of type Webhook. One ticket per alert instance, resolved and reopened automatically.',
    example: `Contact point > Integration: Webhook\nURL: $URL\nOptional settings > Authorization header - Scheme: Bearer, Credentials: $SECRET`,
    sample: { receiver: 'flowticket', status: 'firing', alerts: [{ status: 'firing', labels: { alertname: 'DiskFull', severity: 'warning', instance: 'db-1' }, annotations: { summary: 'Disk 90% full on db-1' }, dashboardURL: 'https://grafana.example.com/d/abc', fingerprint: 'abc123' }] }
  },
  sentry: {
    id: 'sentry', label: 'Sentry', auth: 'sentry', defaultCategory: 'Monitoring', transform: sentry, acceptsOwnSecret: true,
    summary: 'New issues, issue alert rules and metric alerts become tickets; resolving the issue in Sentry resolves the ticket.',
    example: `Sentry > Settings > Developer Settings > Internal Integration\nWebhook URL: $URL\nWebhooks: enable issue (and error / alert rule action) events.\nPaste the integration's Client Secret into the secret field here.`,
    sample: { action: 'created', installation: { uuid: 'test' }, data: { issue: { id: '4711', shortId: 'WEB-1A', title: 'TypeError: x is undefined', culprit: 'app/checkout.js', level: 'error', permalink: 'https://sentry.example.com/issues/4711/', project: { slug: 'web' } } } },
    sampleHeaders: { 'sentry-hook-resource': 'issue' }
  },
  datadog: {
    id: 'datadog', label: 'Datadog', auth: 'token', defaultCategory: 'Monitoring', transform: datadog,
    summary: 'Monitor alerts become tickets and recoveries resolve them. Needs the payload template shown in the setup steps.',
    example: `Datadog > Integrations > Webhooks > New\nURL: $URL\nCustom Headers: {"Authorization": "Bearer $SECRET"}\nPayload:\n{"alert_id":"$ALERT_ID","title":"$EVENT_TITLE","body":"$TEXT_ONLY_MSG","status":"$ALERT_TRANSITION","priority":"$ALERT_PRIORITY","type":"$ALERT_TYPE","host":"$HOSTNAME","link":"$LINK","tags":"$TAGS"}\nThen add @webhook-<name> to the monitor's notification message.`,
    sample: { alert_id: '1234567', title: '[Triggered] CPU high on web-1', body: 'avg:system.cpu.user{host:web-1} > 90', status: 'Triggered', priority: 'P2', type: 'error', host: 'web-1', link: 'https://app.datadoghq.com/monitors/1234567', tags: 'env:prod,team:web' }
  },
  azure_monitor: {
    id: 'azure_monitor', label: 'Azure Monitor', auth: 'url', defaultCategory: 'Monitoring', transform: azureMonitor,
    summary: 'Action group webhook with the common alert schema. Azure cannot send a secret header, so the secret URL is the credential.',
    example: `Azure Monitor > Alerts > Action groups > Actions > Webhook\nURI: $URL\nEnable the common alert schema: Yes`,
    sample: { schemaId: 'azureMonitorCommonAlertSchema', data: { essentials: { alertId: '/subscriptions/0000/providers/Microsoft.AlertsManagement/alerts/test-1', alertRule: 'High CPU', severity: 'Sev1', signalType: 'Metric', monitorCondition: 'Fired', monitoringService: 'Platform', alertTargetIDs: ['/subscriptions/0000/resourcegroups/rg/providers/microsoft.compute/virtualmachines/vm-web-1'], firedDateTime: '2026-12-02T10:00:00Z', description: 'CPU above 90%' } } }
  },
  aws_sns: {
    id: 'aws_sns', label: 'AWS CloudWatch / SNS', auth: 'url', defaultCategory: 'Monitoring', transform: awsSns,
    summary: 'Subscribe the URL (HTTPS) to an SNS topic. The subscription is confirmed automatically; CloudWatch alarms open a ticket and the OK state resolves it.',
    example: `SNS > Topics > your topic > Create subscription\nProtocol: HTTPS\nEndpoint: $URL\n(FlowTicket confirms the subscription by itself)`,
    sample: { Type: 'Notification', MessageId: 'test-0001', TopicArn: 'arn:aws:sns:eu-west-1:123456789012:alerts', Subject: 'ALARM: "High CPU" in EU (Ireland)', Message: JSON.stringify({ AlarmName: 'High CPU', AlarmDescription: 'CPU above 90%', AWSAccountId: '123456789012', NewStateValue: 'ALARM', NewStateReason: 'Threshold Crossed: 1 datapoint [95.0] was greater than the threshold (90.0).', StateChangeTime: '2026-12-02T10:00:00.000+0000', Region: 'EU (Ireland)', AlarmArn: 'arn:aws:cloudwatch:eu-west-1:123456789012:alarm:High CPU', Trigger: { MetricName: 'CPUUtilization', Namespace: 'AWS/EC2' } }), Timestamp: '2026-12-02T10:00:00.000Z' },
    sampleHeaders: { 'x-amz-sns-message-type': 'Notification' }
  },
  github: {
    id: 'github', label: 'GitHub issues', auth: 'github', defaultCategory: 'Integration', transform: github, acceptsOwnSecret: true,
    summary: 'New GitHub issues and their comments become tickets; closing the issue resolves the ticket.',
    example: `GitHub repository > Settings > Webhooks > Add webhook\nPayload URL: $URL\nContent type: application/json\nSecret: $SECRET\nEvents: Issues, Issue comments`,
    sample: { action: 'opened', issue: { number: 7, title: 'Login page broken', body: 'Cannot sign in on Safari', html_url: 'https://github.com/acme/web/issues/7', user: { login: 'octocat' }, labels: [{ name: 'bug' }] }, repository: { full_name: 'acme/web' } },
    sampleHeaders: { 'x-github-event': 'issues' }
  }
});

export const PRESET_IDS = Object.freeze(Object.keys(PRESETS));
export const getPreset = (id) => PRESETS[id] || PRESETS.generic;

// ---------------------------------------------------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------------------------------------------------

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** The secret a "token" style sender presented, from the Authorization header (Bearer / Basic) or X-Webhook-Token. */
export function presentedToken(headers = {}) {
  const auth = typeof headers.authorization === 'string' ? headers.authorization.trim() : '';
  const bearer = /^Bearer\s+(\S+)$/i.exec(auth);
  if (bearer) return [bearer[1]];
  const basic = /^Basic\s+(\S+)$/i.exec(auth);
  if (basic) {
    const [user, ...rest] = Buffer.from(basic[1], 'base64').toString('utf8').split(':');
    return [rest.join(':'), user];
  }
  return typeof headers['x-webhook-token'] === 'string' ? [headers['x-webhook-token'].trim()] : [];
}

/**
 * Verify the sender. Returns { valid, reason?, messageId } - messageId is what the ledger stores to refuse an exact replay.
 * Mechanisms without a timestamp (token, sentry, github, url) treat the same body inside one minute as a retry; later
 * identical bodies are processed again (and stay idempotent through external_id).
 */
export function verifySender({ preset, rawBody, headers, secret, now = Date.now(), toleranceSeconds = 300 }) {
  const bucket = Math.floor(now / 60_000);
  const bodyId = () => `${hash(rawBody)}:${bucket}`;
  switch (preset.auth) {
    case 'hmac': {
      const r = verifyWebhookSignature({ rawBody, signature: headers['x-webhook-signature'], timestamp: headers['x-webhook-timestamp'], secret, toleranceSeconds, now });
      return r.valid ? { valid: true, messageId: headers['x-webhook-signature'] } : r;
    }
    case 'token': {
      if (!secret) return { valid: false, reason: 'no secret configured' };
      const candidates = presentedToken(headers);
      if (!candidates.length) return { valid: false, reason: 'missing secret: send "Authorization: Bearer <secret>" or "X-Webhook-Token"' };
      return candidates.some((c) => safeEqual(c, secret)) ? { valid: true, messageId: bodyId() } : { valid: false, reason: 'secret mismatch' };
    }
    case 'sentry':
    case 'github': {
      if (!secret) return { valid: false, reason: 'no secret configured' };
      const raw = preset.auth === 'sentry' ? headers['sentry-hook-signature'] : headers['x-hub-signature-256'];
      if (!raw) return { valid: false, reason: 'missing signature header' };
      const presented = String(raw).replace(/^sha256=/i, '').trim().toLowerCase();
      const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
      return safeEqual(presented, expected) ? { valid: true, messageId: bodyId() } : { valid: false, reason: 'signature mismatch' };
    }
    case 'url':
      return { valid: true, messageId: bodyId() };
    default:
      return { valid: false, reason: 'unknown authentication' };
  }
}

/** Headers a sender of this preset would add for `rawBody` (used by "Send test" and the unit tests). */
export function authHeadersFor({ preset, rawBody, secret, now = Date.now() }) {
  switch (preset.auth) {
    case 'hmac': {
      const ts = Math.floor(now / 1000);
      const mac = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
      return { 'x-webhook-timestamp': String(ts), 'x-webhook-signature': `sha256=${mac}` };
    }
    case 'token': return { authorization: `Bearer ${secret}` };
    case 'sentry': return { 'sentry-hook-signature': crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex') };
    case 'github': return { 'x-hub-signature-256': `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}` };
    default: return {};
  }
}

/** Client-facing catalogue (no functions). */
export function describePresets() {
  return PRESET_IDS.map((id) => {
    const p = PRESETS[id];
    return {
      id, label: p.label, auth: p.auth, summary: p.summary, example: p.example || null,
      defaultCategory: p.defaultCategory, acceptsOwnSecret: Boolean(p.acceptsOwnSecret), sample: p.sample
    };
  });
}

export { VALID_PRIORITIES };
