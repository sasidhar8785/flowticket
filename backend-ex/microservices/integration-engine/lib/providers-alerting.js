/**
 * Alerting and observability providers: PagerDuty, Discord, Splunk (HEC) and Elasticsearch.
 * See providers.js for the provider contract.
 */

import { ProviderError, requireString, asArray, clip, parseHttpsUrl, baseOf, priorityAtLeast, PRIORITY_OPTIONS, TICKET_EVENT_IDS } from './provider-kit.js';
import { eventDocument } from './events.js';

// ---------------------------------------------------------------------------
// PagerDuty (Events API v2; the optional REST API key is only used to verify the account)
// ---------------------------------------------------------------------------

const PD_EVENTS = 'https://events.pagerduty.com/v2/enqueue';
const PD_SEVERITY = { critical: 'critical', high: 'error', medium: 'warning', low: 'info' };

function pagerdutyEvent(ctx, credentials, body) {
  return ctx.request({
    method: 'POST',
    url: PD_EVENTS,
    headers: { 'Content-Type': 'application/json' },
    data: { routing_key: credentials.routing_key, ...body }
  });
}

const dedupKey = (value) => {
  const key = requireString(String(value ?? ''), 'dedupKey');
  if (key.length > 255) throw new ProviderError('dedupKey is too long (255 characters at most)');
  return key;
};

const pagerduty = {
  id: 'pagerduty',
  name: 'PagerDuty',
  category: 'alerting',
  icon: 'pagerduty',
  docsUrl: 'https://developer.pagerduty.com/docs/events-api-v2-overview',
  description: 'Page the on-call engineer for critical tickets and resolve the incident when the ticket is resolved',
  authType: 'api_key',
  fields: [
    { name: 'routing_key', label: 'Events API v2 integration key', secret: true, required: true, placeholder: '32 character routing key' },
    { name: 'api_token', label: 'REST API key (optional, verifies the account)', secret: true, required: false }
  ],
  rateLimits: { requestsPerMinute: 120, requestsPerHour: 7200 },
  testNote: 'The Events API has no read-only call and does not reject unknown keys, so a passing test only proves the request format and PagerDuty being reachable. Add a REST API key to verify the account. The test resolves a throw-away dedup key and never opens an incident.',
  validate(credentials) {
    if (!/^[0-9a-zA-Z]{32}$/.test(credentials.routing_key || '')) throw new ProviderError('Integration key must be the 32 character Events API v2 routing key');
  },
  async test(ctx, credentials) {
    let account = null;
    if (credentials.api_token) {
      const { data } = await ctx.request({
        method: 'GET',
        url: 'https://api.pagerduty.com/abilities',
        headers: { Authorization: `Token token=${credentials.api_token}`, Accept: 'application/vnd.pagerduty+json;version=2' }
      });
      account = `${(data?.abilities || []).length} abilities`;
    }
    await pagerdutyEvent(ctx, credentials, { event_action: 'resolve', dedup_key: `flowticket-connection-test-${Date.now()}` });
    return {
      message: account
        ? `PagerDuty accepted the request and the REST API key is valid (${account}). The Events API cannot confirm that the integration key belongs to a service.`
        : 'PagerDuty accepted the request. The Events API cannot confirm that the integration key belongs to a service; add a REST API key to verify the account.',
      details: {}
    };
  },
  operations: {
    /** data: { summary, source?, severity?, dedupKey?, customDetails?, link? } */
    async trigger(ctx, credentials, data) {
      const severity = ['critical', 'error', 'warning', 'info'].includes(data.severity) ? data.severity : 'error';
      return pagerdutyEvent(ctx, credentials, {
        event_action: 'trigger',
        ...(data.dedupKey ? { dedup_key: dedupKey(data.dedupKey) } : {}),
        payload: { summary: clip(requireString(data.summary, 'summary'), 1024), source: clip(data.source || 'flow-ticket-verse', 255), severity, ...(data.customDetails ? { custom_details: data.customDetails } : {}) },
        ...(data.link ? { links: [{ href: String(data.link), text: 'View ticket' }] } : {})
      });
    },
    async acknowledge(ctx, credentials, data) {
      return pagerdutyEvent(ctx, credentials, { event_action: 'acknowledge', dedup_key: dedupKey(data.dedupKey) });
    },
    async resolve(ctx, credentials, data) {
      return pagerdutyEvent(ctx, credentials, { event_action: 'resolve', dedup_key: dedupKey(data.dedupKey) });
    }
  },
  operationMeta: {
    trigger: { label: 'Trigger an alert', fields: [{ name: 'summary', label: 'Summary', required: true }, { name: 'severity', label: 'Severity', type: 'select', options: [{ value: 'critical', label: 'Critical' }, { value: 'error', label: 'Error' }, { value: 'warning', label: 'Warning' }, { value: 'info', label: 'Info' }] }, { name: 'dedupKey', label: 'Dedup key (optional)' }], sendsMessage: true },
    resolve: { label: 'Resolve an alert', fields: [{ name: 'dedupKey', label: 'Dedup key', required: true }] }
  },
  settingsFields: [{ name: 'min_priority', label: 'Page for priority', type: 'select', options: PRIORITY_OPTIONS, default: 'critical' }],
  events: ['ticket.created', 'ticket.status_changed'],
  async notify(ctx, credentials, msg, settings, { event, ticket }) {
    const key = `flowticket-${ticket.id}`;
    if (event === 'ticket.created') {
      if (!priorityAtLeast(ticket.priority, settings.min_priority || 'critical')) return null;
      return pagerduty.operations.trigger(ctx, credentials, { summary: msg.title, source: 'flow-ticket-verse', severity: PD_SEVERITY[String(ticket.priority).toLowerCase()] || 'error', dedupKey: key, link: msg.url, customDetails: { ticket: ticket.id, priority: ticket.priority, status: ticket.status } });
    }
    if (event === 'ticket.status_changed' && ['resolved', 'closed', 'cancelled'].includes(String(ticket.status))) {
      return pagerduty.operations.resolve(ctx, credentials, { dedupKey: key });
    }
    return null;
  },
  ticketActions: {
    trigger: {
      label: 'Page on-call (PagerDuty)',
      description: 'Trigger a PagerDuty incident for this ticket',
      operation: 'trigger',
      fields: [{ name: 'severity', label: 'Severity', type: 'select', options: [{ value: 'critical', label: 'Critical' }, { value: 'error', label: 'Error' }, { value: 'warning', label: 'Warning' }, { value: 'info', label: 'Info' }] }],
      build: (ticket, input) => ({ summary: `[${ticket.id}] ${clip(ticket.title, 200)}`, severity: input.severity || PD_SEVERITY[String(ticket.priority).toLowerCase()] || 'error', dedupKey: `flowticket-${ticket.id}`, link: ticket.url, customDetails: { ticket: ticket.id, priority: ticket.priority, status: ticket.status } })
    }
  },
  link: (credentials, operation, response) => (operation === 'trigger' && response?.dedup_key ? { key: response.dedup_key, label: 'PagerDuty incident triggered' } : null)
};

// ---------------------------------------------------------------------------
// Discord (channel webhook)
// ---------------------------------------------------------------------------

const DISCORD_HOST = /^(discord|discordapp)\.com$/i;
const DISCORD_PATH = /^\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,120}\/?$/;

const colorInt = (hex) => {
  const n = parseInt(String(hex || '#0a84ff').replace('#', ''), 16);
  return Number.isFinite(n) ? n : 0x0a84ff;
};

const discord = {
  id: 'discord',
  name: 'Discord',
  category: 'messaging',
  icon: 'discord',
  docsUrl: 'https://discord.com/developers/docs/resources/webhook#execute-webhook',
  description: 'Post ticket notifications to a Discord channel through a webhook',
  authType: 'webhook',
  fields: [{ name: 'webhook_url', label: 'Webhook URL', secret: true, required: true, placeholder: 'https://discord.com/api/webhooks/...' }],
  rateLimits: { requestsPerMinute: 30, requestsPerHour: 1800 },
  testNote: 'The test reads the webhook (no message is posted).',
  validate(credentials, ctx) {
    const url = parseHttpsUrl(credentials.webhook_url, 'Webhook URL', DISCORD_HOST);
    if (!DISCORD_PATH.test(url.pathname)) throw new ProviderError('Webhook URL must look like https://discord.com/api/webhooks/<id>/<token>');
    return ctx?.assertUrl ? ctx.assertUrl(credentials.webhook_url) : undefined;
  },
  async test(ctx, credentials) {
    const { data } = await ctx.userUrlRequest({ method: 'GET', url: credentials.webhook_url });
    return { message: `Webhook "${data?.name || 'unnamed'}" is valid`, details: { channelId: data?.channel_id } };
  },
  operations: {
    /** data: { message?, title?, facts?, url?, color? } */
    async sendMessage(ctx, credentials, data) {
      const description = clip(data.message || '', 4000);
      if (!description && !data.title) throw new ProviderError('message is required');
      const embed = {
        ...(data.title ? { title: clip(data.title, 256) } : {}),
        ...(description ? { description } : {}),
        ...(data.url ? { url: String(data.url) } : {}),
        color: colorInt(data.color),
        ...(asArray(data.facts).length ? { fields: asArray(data.facts).slice(0, 25).map((f) => ({ name: clip(f.title || f.name, 256), value: clip(f.value || '-', 1024), inline: true })) } : {})
      };
      const url = `${credentials.webhook_url}${credentials.webhook_url.includes('?') ? '&' : '?'}wait=true`;
      return ctx.userUrlRequest({ method: 'POST', url, data: { username: 'Flow Ticket Verse', embeds: [embed] } });
    }
  },
  operationMeta: {
    sendMessage: { label: 'Post a message', fields: [{ name: 'title', label: 'Title' }, { name: 'message', label: 'Message', type: 'textarea', required: true }], sendsMessage: true }
  },
  settingsFields: [{ name: 'min_priority', label: 'Notify for priority', type: 'select', options: PRIORITY_OPTIONS, default: 'low' }],
  events: TICKET_EVENT_IDS,
  async notify(ctx, credentials, msg, settings) {
    if (!priorityAtLeast(msg.priority, settings.min_priority)) return null;
    return discord.operations.sendMessage(ctx, credentials, { title: msg.title, message: msg.message, facts: msg.facts, url: msg.url, color: msg.color });
  },
  ticketActions: {
    postToChannel: {
      label: 'Post to Discord',
      description: 'Share this ticket in the Discord channel',
      operation: 'sendMessage',
      fields: [{ name: 'note', label: 'Add a note', type: 'textarea' }],
      build: (ticket, input) => ({ title: `Ticket ${ticket.id}: ${clip(ticket.title, 200)}`, message: [input.note, clip(ticket.description, 500)].filter(Boolean).join('\n\n'), facts: [{ title: 'Status', value: ticket.status }, { title: 'Priority', value: ticket.priority }], url: ticket.url })
    }
  },
  link: (credentials, operation, response) => (operation === 'sendMessage' ? { key: response?.id ? String(response.id) : 'discord', label: 'Posted to Discord' } : null)
};

// ---------------------------------------------------------------------------
// Splunk HTTP Event Collector
// ---------------------------------------------------------------------------

function splunkUrl(credentials, path) {
  return `${baseOf(new URL(credentials.hec_url))}${path}`;
}

function splunkEnvelope(credentials, data) {
  const event = data.event ?? data.message;
  if (event === undefined || event === null || event === '') throw new ProviderError('event is required');
  return {
    event,
    ...(data.time ? { time: Number(data.time) } : {}),
    ...(data.host ? { host: String(data.host) } : {}),
    source: data.source || 'flow-ticket-verse',
    sourcetype: data.sourcetype || credentials.source_type || 'flowticket:event',
    ...(data.index || credentials.index ? { index: data.index || credentials.index } : {}),
    ...(data.fields && typeof data.fields === 'object' ? { fields: data.fields } : {})
  };
}

function splunkPost(ctx, credentials, body) {
  return ctx.userUrlRequest({
    method: 'POST',
    url: splunkUrl(credentials, '/services/collector/event'),
    headers: { Authorization: `Splunk ${credentials.hec_token}`, 'Content-Type': 'application/json' },
    data: body
  });
}

const splunk = {
  id: 'splunk',
  name: 'Splunk',
  category: 'observability',
  icon: 'splunk',
  docsUrl: 'https://docs.splunk.com/Documentation/Splunk/latest/Data/UsetheHTTPEventCollector',
  description: 'Forward ticket and security events to Splunk through the HTTP Event Collector (HEC)',
  authType: 'api_key',
  fields: [
    { name: 'hec_url', label: 'HEC base URL', secret: false, required: true, placeholder: 'https://splunk.example.com:8088' },
    { name: 'hec_token', label: 'HEC token', secret: true, required: true },
    { name: 'index', label: 'Index (optional)', secret: false, required: false, placeholder: 'helpdesk' },
    { name: 'source_type', label: 'Source type (optional)', secret: false, required: false, placeholder: 'flowticket:event' }
  ],
  rateLimits: { requestsPerMinute: 600, requestsPerHour: 36000 },
  testSendsMessage: true,
  testNote: 'The test checks the collector health endpoint and then indexes one "connection test" event, which is the only way to validate the token.',
  validate(credentials, ctx) {
    parseHttpsUrl(credentials.hec_url, 'HEC base URL');
    requireString(credentials.hec_token, 'HEC token');
    if (credentials.index && !/^[A-Za-z0-9_-]{1,80}$/.test(credentials.index)) throw new ProviderError('Index name is invalid');
    return ctx?.assertUrl ? ctx.assertUrl(credentials.hec_url) : undefined;
  },
  async test(ctx, credentials) {
    await ctx.userUrlRequest({ method: 'GET', url: splunkUrl(credentials, '/services/collector/health') });
    await splunkPost(ctx, credentials, splunkEnvelope(credentials, { event: { message: 'Flow Ticket Verse connection test', test: true } }));
    return { message: 'Splunk HEC is healthy and accepted the test event', details: {} };
  },
  operations: {
    async sendEvent(ctx, credentials, data) {
      return splunkPost(ctx, credentials, splunkEnvelope(credentials, data));
    },
    /** data: { events: [{ event, ... }] } - up to 100 events in one batch. */
    async sendEvents(ctx, credentials, data) {
      const events = asArray(data.events).slice(0, 100);
      if (events.length === 0) throw new ProviderError('events is required');
      // HEC batches are concatenated JSON objects, not an array.
      const body = events.map((e) => JSON.stringify(splunkEnvelope(credentials, e))).join('\n');
      return ctx.userUrlRequest({
        method: 'POST',
        url: splunkUrl(credentials, '/services/collector/event'),
        headers: { Authorization: `Splunk ${credentials.hec_token}`, 'Content-Type': 'application/json' },
        data: body
      });
    }
  },
  operationMeta: {
    sendEvent: { label: 'Send a test event', fields: [{ name: 'message', label: 'Event text', required: true }], sendsMessage: true }
  },
  settingsFields: [],
  events: TICKET_EVENT_IDS,
  async notify(ctx, credentials, msg, settings, { event, ticket, extra, tenantId }) {
    return splunk.operations.sendEvent(ctx, credentials, { event: eventDocument(event, ticket, extra, tenantId) });
  },
  ticketActions: {},
  link: () => null
};

// ---------------------------------------------------------------------------
// Elasticsearch
// ---------------------------------------------------------------------------

const ES_INDEX_RE = /^[a-z0-9][a-z0-9._-]{0,254}$/;

function esHeaders(credentials, extra = {}) {
  const authorization = credentials.api_key ? `ApiKey ${credentials.api_key}` : `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`;
  return { Authorization: authorization, ...extra };
}

const esIndex = (credentials, data) => {
  const index = String(data.index || credentials.index || 'flowticket-events').toLowerCase();
  if (!ES_INDEX_RE.test(index)) throw new ProviderError('Index name is invalid (lowercase letters, numbers, ".", "_" and "-")');
  return index;
};

const elasticsearch = {
  id: 'elasticsearch',
  name: 'Elasticsearch',
  category: 'observability',
  icon: 'elasticsearch',
  docsUrl: 'https://www.elastic.co/guide/en/elasticsearch/reference/current/docs-index_.html',
  description: 'Index ticket and security events into Elasticsearch (Elastic SIEM, Kibana dashboards)',
  authType: 'api_key',
  fields: [
    { name: 'node_url', label: 'Node URL', secret: false, required: true, placeholder: 'https://elastic.example.com:9200' },
    { name: 'api_key', label: 'API key (base64 id:key)', secret: true, required: false },
    { name: 'username', label: 'Username (instead of an API key)', secret: false, required: false },
    { name: 'password', label: 'Password', secret: true, required: false },
    { name: 'index', label: 'Index', secret: false, required: false, placeholder: 'flowticket-events' }
  ],
  requiredOneOf: [['api_key'], ['username', 'password']],
  rateLimits: { requestsPerMinute: 600, requestsPerHour: 36000 },
  validate(credentials, ctx) {
    parseHttpsUrl(credentials.node_url, 'Node URL');
    if (!credentials.api_key && !(credentials.username && credentials.password)) throw new ProviderError('Provide an API key, or a username and password');
    if (credentials.index) esIndex(credentials, {});
    return ctx?.assertUrl ? ctx.assertUrl(credentials.node_url) : undefined;
  },
  async test(ctx, credentials) {
    const { data } = await ctx.userUrlRequest({ method: 'GET', url: `${baseOf(new URL(credentials.node_url))}/`, headers: esHeaders(credentials) });
    return { message: `Connected to Elasticsearch cluster ${data?.cluster_name || ''} ${data?.version?.number ? `(${data.version.number})` : ''}`.replace(/\s+/g, ' ').trim(), details: { version: data?.version?.number } };
  },
  operations: {
    /** data: { document, index?, id? } */
    async indexDocument(ctx, credentials, data) {
      const document = data.document && typeof data.document === 'object' ? data.document : data.message ? { '@timestamp': new Date().toISOString(), message: String(data.message) } : null;
      if (!document) throw new ProviderError('document is required');
      const base = baseOf(new URL(credentials.node_url));
      const index = esIndex(credentials, data);
      return ctx.userUrlRequest({
        method: data.id ? 'PUT' : 'POST',
        url: `${base}/${index}/_doc${data.id ? `/${encodeURIComponent(String(data.id))}` : ''}`,
        headers: esHeaders(credentials, { 'Content-Type': 'application/json' }),
        data: document
      });
    },
    /** data: { documents: [...], index? } */
    async bulkIndex(ctx, credentials, data) {
      const documents = asArray(data.documents).slice(0, 500);
      if (documents.length === 0) throw new ProviderError('documents is required');
      const index = esIndex(credentials, data);
      const body = `${documents.map((d) => `${JSON.stringify({ index: { _index: index } })}\n${JSON.stringify(d)}`).join('\n')}\n`;
      return ctx.userUrlRequest({
        method: 'POST',
        url: `${baseOf(new URL(credentials.node_url))}/_bulk`,
        headers: esHeaders(credentials, { 'Content-Type': 'application/x-ndjson' }),
        data: body
      });
    }
  },
  operationMeta: {
    indexDocument: { label: 'Index a test document', fields: [{ name: 'message', label: 'Message', required: true }], sendsMessage: true }
  },
  settingsFields: [],
  events: TICKET_EVENT_IDS,
  async notify(ctx, credentials, msg, settings, { event, ticket, extra, tenantId }) {
    return elasticsearch.operations.indexDocument(ctx, credentials, { document: eventDocument(event, ticket, extra, tenantId) });
  },
  ticketActions: {},
  link: () => null
};

export const alertingProviders = { pagerduty, discord, splunk, elasticsearch };
