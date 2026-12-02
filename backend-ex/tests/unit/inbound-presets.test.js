import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { PRESETS, PRESET_IDS, getPreset, verifySender, authHeadersFor, presentedToken, describePresets, severityToPriority } from '../../microservices/integration-engine/lib/inbound/presets.js';

const SECRET = 'whsec_unit-test-secret-0123456789';
const NOW = Date.UTC(2026, 11, 2, 10, 0, 0);

describe('webhook presets: every sample maps to a ticket', () => {
  for (const id of PRESET_IDS) {
    it(`${id}: sample payload is accepted by its own transform`, () => {
      const p = PRESETS[id];
      const mapped = p.transform(p.sample, p.sampleHeaders || {});
      expect(mapped.errors, JSON.stringify(mapped.errors)).toBeUndefined();
      expect(mapped.items.length).toBeGreaterThan(0);
      expect(mapped.items[0].title).toBeTruthy();
    });
  }
  it('describePresets exposes no functions and includes the sample', () => {
    const all = describePresets();
    expect(all).toHaveLength(PRESET_IDS.length);
    expect(JSON.parse(JSON.stringify(all))).toEqual(all);
    expect(all.find((p) => p.id === 'sentry').acceptsOwnSecret).toBe(true);
    expect(getPreset('does-not-exist').id).toBe('generic');
  });
});

describe('severity mapping', () => {
  it('maps vendor words to FlowTicket priorities', () => {
    expect(severityToPriority('Sev0')).toBe('critical');
    expect(severityToPriority('page')).toBe('critical');
    expect(severityToPriority('Error')).toBe('high');
    expect(severityToPriority('warning')).toBe('medium');
    expect(severityToPriority('info')).toBe('low');
    expect(severityToPriority('weird', 'high')).toBe('high');
  });
});

describe('alertmanager / grafana', () => {
  const am = PRESETS.alertmanager.transform;
  const alert = (over = {}) => ({ status: 'firing', labels: { alertname: 'HighCPU', severity: 'critical', instance: 'web-1' }, annotations: { summary: 'CPU high' }, fingerprint: 'fp1', ...over });

  it('creates one item per alert, keyed by fingerprint, firing alerts only reopen what exists', () => {
    const { items } = am({ status: 'firing', alerts: [alert(), alert({ fingerprint: 'fp2', labels: { alertname: 'Disk', severity: 'warning' } })] });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ title: 'CPU high', priority: 'critical', external_id: 'alertmanager-fp1', onExisting: 'reopen', createIfMissing: true });
    expect(items[1].priority).toBe('medium');
    expect(items[0].existingComment).toBeTruthy();
    expect(items[0].comment).toBeUndefined(); // the "firing again" note is not part of a brand new ticket
  });

  it('a resolved alert resolves its ticket and never creates one', () => {
    const { items } = am({ status: 'resolved', alerts: [alert({ status: 'resolved', endsAt: '2026-12-02T10:30:00Z' })] });
    expect(items[0]).toMatchObject({ status: 'resolved', createIfMissing: false });
    expect(items[0].comment).toContain('resolved');
  });

  it('falls back to alertname + instance for the title and a label hash without a fingerprint', () => {
    const { items } = am({ alerts: [{ status: 'firing', labels: { alertname: 'X', instance: 'db-1' } }] });
    expect(items[0].title).toBe('X on db-1');
    expect(items[0].external_id).toMatch(/^alertmanager-[0-9a-f]{24}$/);
  });

  it('caps the number of alerts and rejects other bodies', () => {
    expect(am({ alerts: Array.from({ length: 80 }, (_, i) => alert({ fingerprint: `f${i}` })) }).items).toHaveLength(50);
    expect(am({ alerts: [] }).ignored).toBeTruthy();
    expect(am({ title: 'x' }).errors).toBeTruthy();
    expect(am([1]).errors).toBeTruthy();
  });

  it('grafana: legacy alerting states', () => {
    const gf = PRESETS.grafana.transform;
    const fire = gf({ title: '[Alerting] A', ruleName: 'A', ruleId: 3, state: 'alerting', message: 'm' });
    expect(fire.items[0]).toMatchObject({ external_id: 'grafana-rule-3', priority: 'high', createIfMissing: true });
    expect(gf({ ruleName: 'A', ruleId: 3, state: 'ok' }).items[0]).toMatchObject({ status: 'resolved', createIfMissing: false });
    expect(gf({ ruleName: 'A', ruleId: 3, state: 'pending' }).items).toEqual([]);
  });
});

describe('sentry', () => {
  const s = PRESETS.sentry.transform;
  it('issue lifecycle', () => {
    const issue = { id: '5', title: 'Boom', level: 'fatal', permalink: 'https://s/5' };
    expect(s({ action: 'created', data: { issue } }, { 'sentry-hook-resource': 'issue' }).items[0]).toMatchObject({ external_id: 'sentry-issue-5', priority: 'critical', title: 'Boom' });
    expect(s({ action: 'resolved', data: { issue } }, {}).items[0]).toMatchObject({ status: 'resolved', createIfMissing: false });
    expect(s({ action: 'assigned', data: { issue } }, {}).items).toEqual([]);
  });
  it('event alerts, metric alerts, installation pings', () => {
    expect(s({ data: { event: { title: 'E', issue_id: '9', level: 'error', web_url: 'https://s/e' } } }, { 'sentry-hook-resource': 'event_alert' }).items[0].external_id).toBe('sentry-issue-9');
    const metric = s({ action: 'critical', data: { metric_alert: { id: '4', title: 'Latency' }, description_title: 'Latency is high' } }, { 'sentry-hook-resource': 'metric_alert' });
    expect(metric.items[0]).toMatchObject({ priority: 'critical', external_id: 'sentry-metric-4' });
    expect(s({ action: 'created', data: { installation: {} } }, { 'sentry-hook-resource': 'installation' }).items).toEqual([]);
    expect(s({ foo: 1 }, {}).errors).toBeTruthy();
  });
});

describe('datadog, azure monitor, aws sns, github', () => {
  it('datadog: priority, recovery and tags', () => {
    const dd = PRESETS.datadog.transform;
    const fired = dd({ alert_id: '1', title: 'T', status: 'Triggered', priority: 'P1', type: 'error', tags: 'a:b, c:d', host: 'h' });
    expect(fired.items[0]).toMatchObject({ priority: 'critical', external_id: 'datadog-1', createIfMissing: true });
    expect(fired.items[0].tags).toEqual(['datadog', 'a:b', 'c:d']);
    expect(dd({ alert_id: '1', title: 'T', status: 'Recovered', type: 'success' }).items[0]).toMatchObject({ status: 'resolved', createIfMissing: false });
    expect(dd({ foo: 1 }).errors).toBeTruthy();
    expect(dd({ ALERT_ID: '2', EVENT_TITLE: 'Upper', ALERT_TRANSITION: 'Triggered' }).items[0]).toMatchObject({ title: 'Upper', external_id: 'datadog-2' }); // $VARIABLE style keys work too
  });

  it('azure monitor: common alert schema fire / resolve, legacy schema, other bodies', () => {
    const az = PRESETS.azure_monitor.transform;
    const ess = { alertId: '/a/1', alertRule: 'High CPU', severity: 'Sev0', monitorCondition: 'Fired', alertTargetIDs: ['/subs/x/vm-1'] };
    expect(az({ data: { essentials: ess } }).items[0]).toMatchObject({ title: 'High CPU on vm-1', priority: 'critical', external_id: 'azure-/a/1', createIfMissing: true });
    expect(az({ data: { essentials: { ...ess, monitorCondition: 'Resolved' } } }).items[0]).toMatchObject({ status: 'resolved', createIfMissing: false });
    expect(az({ status: 'Activated', context: { id: 'x', name: 'Legacy', resourceName: 'r' } }).items[0].title).toBe('Legacy on r');
    expect(az({ hello: 1 }).errors).toBeTruthy();
  });

  it('aws sns: cloudwatch alarm, OK resolves, INSUFFICIENT_DATA ignored, plain text, confirmation only to SNS hosts', () => {
    const sns = PRESETS.aws_sns.transform;
    const note = (message, extra = {}) => ({ Type: 'Notification', MessageId: 'm1', Subject: 'Subj', Message: typeof message === 'string' ? message : JSON.stringify(message), ...extra });
    expect(sns(note({ AlarmName: 'A', NewStateValue: 'ALARM', AlarmArn: 'arn:x' })).items[0]).toMatchObject({ external_id: 'sns-alarm-arn:x', priority: 'high' });
    expect(sns(note({ AlarmName: 'A', NewStateValue: 'OK', AlarmArn: 'arn:x' })).items[0]).toMatchObject({ status: 'resolved', createIfMissing: false });
    expect(sns(note({ AlarmName: 'A', NewStateValue: 'INSUFFICIENT_DATA' })).items).toEqual([]);
    expect(sns(note('plain text message')).items[0]).toMatchObject({ title: 'Subj', external_id: 'sns-m1' });
    expect(sns({ Type: 'SubscriptionConfirmation', SubscribeURL: 'https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&Token=t' })).toMatchObject({ action: 'subscribe' });
    for (const url of ['http://sns.eu-west-1.amazonaws.com/x', 'https://sns.eu-west-1.amazonaws.com.evil.com/x', 'https://169.254.169.254/x', 'not a url']) {
      expect(sns({ Type: 'SubscriptionConfirmation', SubscribeURL: url }).errors, url).toBeTruthy();
    }
    expect(sns({ Type: 'UnsubscribeConfirmation' }).items).toEqual([]);
  });

  it('github: opened, comment, closed, ping, pull requests ignored', () => {
    const gh = PRESETS.github.transform;
    const issue = { number: 7, title: 'Bug', body: 'b', html_url: 'https://g/7', user: { login: 'o' }, labels: [{ name: 'priority: high' }] };
    const repository = { full_name: 'acme/web' };
    const opened = gh({ action: 'opened', issue, repository }, { 'x-github-event': 'issues' });
    expect(opened.items[0]).toMatchObject({ title: '[acme/web#7] Bug', external_id: 'github-acme/web#7', priority: 'high' });
    const closed = gh({ action: 'closed', issue, repository }, { 'x-github-event': 'issues' });
    expect(closed.items[0]).toMatchObject({ status: 'resolved', createIfMissing: false, title: undefined });
    const comment = gh({ action: 'created', issue, repository, comment: { body: 'hi', user: { login: 'bob' } } }, { 'x-github-event': 'issue_comment' });
    expect(comment.items[0].comment).toContain('bob commented');
    expect(gh({}, { 'x-github-event': 'ping' }).items).toEqual([]);
    expect(gh({ action: 'opened', issue: { ...issue, pull_request: {} }, repository }, { 'x-github-event': 'issues' }).items).toEqual([]);
    expect(gh({ hello: 1 }, { 'x-github-event': 'issues' }).errors).toBeTruthy();
  });
});

describe('sender authentication', () => {
  const body = JSON.stringify({ title: 'x' });
  const verify = (presetId, headers, secret = SECRET, rawBody = body, now = NOW) => verifySender({ preset: PRESETS[presetId], rawBody, headers, secret, now });

  it('hmac: valid, tampered, stale and missing', () => {
    const headers = authHeadersFor({ preset: PRESETS.generic, rawBody: body, secret: SECRET, now: NOW });
    expect(verify('generic', headers)).toMatchObject({ valid: true });
    expect(verify('generic', headers, SECRET, body + ' ').valid).toBe(false);
    expect(verify('generic', headers, SECRET, body, NOW + 3600_000).valid).toBe(false);
    expect(verify('generic', {}).valid).toBe(false);
  });

  it('token: bearer, basic (user or password), x-webhook-token; constant outcome for wrong secrets', () => {
    expect(verify('alertmanager', { authorization: `Bearer ${SECRET}` }).valid).toBe(true);
    expect(verify('alertmanager', { authorization: `Basic ${Buffer.from(`u:${SECRET}`).toString('base64')}` }).valid).toBe(true);
    expect(verify('alertmanager', { authorization: `Basic ${Buffer.from(`${SECRET}:x`).toString('base64')}` }).valid).toBe(true);
    expect(verify('alertmanager', { 'x-webhook-token': SECRET }).valid).toBe(true);
    expect(verify('alertmanager', { authorization: 'Bearer nope' })).toMatchObject({ valid: false, reason: 'secret mismatch' });
    expect(verify('alertmanager', {}).valid).toBe(false);
    expect(verify('alertmanager', { authorization: `Bearer ${SECRET}` }, '').valid).toBe(false);
    expect(presentedToken({ authorization: 'Bearer abc' })).toEqual(['abc']);
  });

  it('sentry and github: body HMAC without timestamp', () => {
    const sentry = authHeadersFor({ preset: PRESETS.sentry, rawBody: body, secret: SECRET });
    expect(verify('sentry', sentry).valid).toBe(true);
    expect(verify('sentry', sentry, SECRET, body + 'x').valid).toBe(false);
    const gh = authHeadersFor({ preset: PRESETS.github, rawBody: body, secret: SECRET });
    expect(gh['x-hub-signature-256']).toMatch(/^sha256=/);
    expect(verify('github', gh).valid).toBe(true);
    expect(verify('github', { 'x-hub-signature-256': `sha256=${crypto.randomBytes(32).toString('hex')}` }).valid).toBe(false);
    expect(verify('github', {}).valid).toBe(false);
  });

  it('url: the secret URL is the credential; the same body inside a minute shares one ledger id', () => {
    const a = verify('azure_monitor', {});
    const b = verify('azure_monitor', {}, SECRET, body, NOW + 20_000);
    const later = verify('azure_monitor', {}, SECRET, body, NOW + 120_000);
    expect(a.valid).toBe(true);
    expect(a.messageId).toBe(b.messageId);
    expect(later.messageId).not.toBe(a.messageId);
  });
});
