/**
 * Integration provider definitions.
 *
 * Every provider describes:
 *   - category/docsUrl/icon:   how the Integrations hub groups and presents it
 *   - fields:                  credential/config fields the UI must collect (secret fields are never returned to clients)
 *   - requiredOneOf:           optional alternatives, e.g. [['token','channel'], ['webhook_url']]
 *   - validate():              structural validation of the submitted credentials (throws ProviderError, status 400)
 *   - test():                  a real call against the vendor API that proves the credentials work
 *   - operations:              named actions callable through POST /api/v2/integrations/:name/execute
 *   - operationMeta:           label + input fields of the operations the hub offers as "quick actions"
 *   - settingsFields:          non-secret per-tenant settings (defaults for actions, notification filters)
 *   - events + notify():       ticket events the provider can be subscribed to, and how one is delivered
 *   - ticketActions:           actions an agent can run on a ticket ("Create Jira issue"), see lib/ticket-actions.js
 *   - link():                  external link/key of the object an operation created (stored on the ticket)
 *
 * Providers receive a context `ctx` so tests can mock all network I/O:
 *   ctx.request(config)         - HTTP call to a fixed vendor host
 *   ctx.userUrlRequest(config)  - HTTP call to a user-supplied URL (SSRF-guarded in production)
 * Both resolve to an axios-style response { status, data, headers } and reject on non-2xx.
 *
 * Operations that other services (the workflow engine) may call through the engine's execute endpoint with the shared
 * service key are listed in docs/api/integration-engine-openapi.yaml; the Slack channel operations (createChannel,
 * archiveChannel, inviteToChannel, setChannelTopic) are the ones the workflow actions use.
 */

import { buildTeamsAdaptiveCard, buildSlackBlocks } from '../../../shared/chat-payloads.js';
import {
  ProviderError, EMAIL_RE, SUBDOMAIN_RE, USER_AGENT, requireString, asArray, basicAuth, clip, parseHttpsUrl, baseOf,
  PRIORITY_OPTIONS, priorityAtLeast, TICKET_EVENTS, TICKET_EVENT_IDS
} from './provider-kit.js';
import { alertingProviders } from './providers-alerting.js';
import { itsmProviders } from './providers-itsm.js';

export { buildTeamsAdaptiveCard, ProviderError, TICKET_EVENTS };

const GITHUB_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const TWILIO_SID_RE = /^AC[0-9a-fA-F]{32}$/;
const E164_RE = /^\+[1-9]\d{6,14}$/;
const TEAMS_HOSTS = /(^|\.)(webhook\.office\.com|outlook\.office\.com|outlook\.office365\.com|logic\.azure\.com|powerplatform\.com|environment\.api\.powerplatform\.com)$/i;
const SLACK_WEBHOOK_HOST = /^hooks\.slack\.com$/i;
const SLACK_ID_RE = /^[CGDUW][A-Z0-9]{8,}$/;

const minPrioritySetting = { name: 'min_priority', label: 'Notify for priority', type: 'select', options: PRIORITY_OPTIONS, default: 'low' };
const ALL_EVENTS = TICKET_EVENT_IDS;

// ---------------------------------------------------------------------------
// Slack (bot token, Web API; or an incoming webhook URL)
// ---------------------------------------------------------------------------

const SLACK_API = 'https://slack.com/api';

async function slackCall(ctx, token, method, { body, params } = {}) {
  const response = await ctx.request({
    method: body ? 'POST' : 'GET',
    url: `${SLACK_API}/${method}`,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8'
    },
    data: body,
    params
  });
  // Slack answers HTTP 200 for most failures and signals them with { ok: false, error }.
  if (!response.data || response.data.ok !== true) {
    throw new ProviderError(`Slack API error: ${response.data?.error || 'unknown_error'}`, 502);
  }
  return response;
}

const needsBotToken = (credentials, what) => {
  if (!credentials.token) throw new ProviderError(`${what} needs a bot token; this integration is connected with an incoming webhook only`);
  return credentials.token;
};

/** Post to Slack through the bot token (chat.postMessage) or, when only a webhook URL is saved, through the webhook. */
async function slackPost(ctx, credentials, { text, blocks, attachments, channel }) {
  if (credentials.token) {
    const body = { channel: channel || credentials.channel, text };
    if (Array.isArray(blocks)) body.blocks = blocks;
    if (Array.isArray(attachments)) body.attachments = attachments;
    return slackCall(ctx, credentials.token, 'chat.postMessage', { body });
  }
  const body = { text };
  if (Array.isArray(blocks)) body.blocks = blocks;
  if (Array.isArray(attachments)) body.attachments = attachments;
  return ctx.userUrlRequest({ method: 'POST', url: credentials.webhook_url, data: body });
}

/** Resolve "#name" / "name" / channel id to a channel id (bot token only). */
async function slackChannelId(ctx, token, reference) {
  const ref = requireString(reference, 'channel');
  if (SLACK_ID_RE.test(ref)) return ref;
  const name = ref.replace(/^#/, '').toLowerCase();
  let cursor;
  for (let page = 0; page < 5; page++) {
    const { data } = await slackCall(ctx, token, 'conversations.list', {
      params: { types: 'public_channel,private_channel', exclude_archived: true, limit: 1000, ...(cursor ? { cursor } : {}) }
    });
    const hit = (data.channels || []).find((c) => c.name === name);
    if (hit) return hit.id;
    cursor = data.response_metadata?.next_cursor;
    if (!cursor) break;
  }
  throw new ProviderError(`Slack channel "${ref}" was not found (or the bot is not allowed to see it)`, 404);
}

export const slackChannelName = (value) => {
  const name = String(value || '').toLowerCase().replace(/^#/, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  if (!name) throw new ProviderError('Channel name is required (lowercase letters, numbers, hyphens and underscores)');
  return name;
};

const slack = {
  id: 'slack',
  name: 'Slack',
  category: 'messaging',
  icon: 'slack',
  docsUrl: 'https://api.slack.com/start/quickstart',
  description: 'Post ticket notifications to Slack channels, create and archive channels, and run the /ticket slash command',
  authType: 'bot_token',
  fields: [
    { name: 'token', label: 'Bot token', secret: true, required: false, placeholder: 'xoxb-...' },
    { name: 'channel', label: 'Default channel', secret: false, required: false, placeholder: '#support or C0123456789' },
    { name: 'webhook_url', label: 'Incoming webhook URL (instead of a bot token)', secret: true, required: false, placeholder: 'https://hooks.slack.com/services/...' },
    { name: 'signing_secret', label: 'Signing secret (for the /ticket slash command)', secret: true, required: false, placeholder: 'Slack app > Basic Information > Signing Secret' }
  ],
  requiredOneOf: [['token', 'channel'], ['webhook_url']],
  testNote: 'With a bot token the test only checks authentication. With a webhook URL it posts a short test message.',
  rateLimits: { requestsPerMinute: 50, requestsPerHour: 3000 },
  // Synchronous checks throw immediately; the SSRF check (network/DNS) is returned as a promise.
  validate(credentials, ctx) {
    if (credentials.webhook_url) parseHttpsUrl(credentials.webhook_url, 'Incoming webhook URL', SLACK_WEBHOOK_HOST);
    if (credentials.token) {
      if (!/^xox[bp]-/.test(credentials.token)) throw new ProviderError('Bot token must start with xoxb-');
      requireString(credentials.channel, 'Default channel');
    } else if (!credentials.webhook_url) {
      throw new ProviderError('Provide a bot token and default channel, or an incoming webhook URL');
    }
    if (credentials.signing_secret !== undefined && !/^[0-9a-zA-Z]{16,64}$/.test(credentials.signing_secret)) {
      throw new ProviderError('Signing secret looks invalid (expected the 32 character value from Slack > Basic Information)');
    }
    return credentials.webhook_url && ctx?.assertUrl ? ctx.assertUrl(credentials.webhook_url) : undefined;
  },
  async test(ctx, credentials) {
    if (credentials.token) {
      const { data } = await slackCall(ctx, credentials.token, 'auth.test');
      return { message: `Authenticated to Slack workspace ${data.team || ''}`.trim(), details: { team: data.team, bot: data.user } };
    }
    const response = await slackPost(ctx, credentials, { text: 'Flow Ticket Verse connection test: the Slack integration is working.' });
    return { message: `Test message posted through the incoming webhook (HTTP ${response.status})`, details: { status: response.status } };
  },
  operations: {
    async sendMessage(ctx, credentials, data) {
      const text = requireString(data.message, 'message');
      return slackPost(ctx, credentials, { text, blocks: data.blocks, channel: data.channel });
    },
    /** Post a ticket card (title, facts, "View ticket" button). */
    async postTicket(ctx, credentials, data) {
      const card = buildSlackBlocks({
        title: requireString(data.title, 'title'),
        message: data.message || '',
        fields: data.facts,
        url: data.url,
        color: data.color
      });
      return slackPost(ctx, credentials, { text: card.text, attachments: card.attachments, channel: data.channel });
    },
    async getChannels(ctx, credentials) {
      return slackCall(ctx, needsBotToken(credentials, 'Listing channels'), 'conversations.list', {
        params: { types: 'public_channel', exclude_archived: true, limit: 200 }
      });
    },
    /** data: { name, isPrivate?, topic? } -> conversations.create (needs channels:manage / groups:write). */
    async createChannel(ctx, credentials, data) {
      const token = needsBotToken(credentials, 'Creating a channel');
      const created = await slackCall(ctx, token, 'conversations.create', {
        body: { name: slackChannelName(data.name), is_private: data.isPrivate === true }
      });
      if (data.topic) {
        await slackCall(ctx, token, 'conversations.setTopic', { body: { channel: created.data.channel.id, topic: clip(data.topic, 250) } });
      }
      return created;
    },
    /** data: { channel } (id or #name) -> conversations.archive. */
    async archiveChannel(ctx, credentials, data) {
      const token = needsBotToken(credentials, 'Archiving a channel');
      const channel = await slackChannelId(ctx, token, data.channel);
      return slackCall(ctx, token, 'conversations.archive', { body: { channel } });
    },
    /** data: { channel, users?: [slack user ids], emails?: [addresses] } -> conversations.invite. */
    async inviteToChannel(ctx, credentials, data) {
      const token = needsBotToken(credentials, 'Inviting people');
      const channel = await slackChannelId(ctx, token, data.channel);
      const ids = asArray(data.users).map(String);
      for (const email of asArray(data.emails)) {
        if (!EMAIL_RE.test(email)) throw new ProviderError(`"${email}" is not a valid email address`);
        const found = await slackCall(ctx, token, 'users.lookupByEmail', { params: { email } });
        ids.push(found.data.user.id);
      }
      if (ids.length === 0) throw new ProviderError('Provide users or emails to invite');
      return slackCall(ctx, token, 'conversations.invite', { body: { channel, users: [...new Set(ids)].slice(0, 100).join(',') } });
    },
    /**
     * data: { channel, limit? } -> conversations.history. Recent plain messages, oldest first (the workflow action
     * archive_channel copies them to the ticket before archiving; needs channels:history / groups:history).
     */
    async getHistory(ctx, credentials, data) {
      const token = needsBotToken(credentials, 'Reading channel history');
      const channel = await slackChannelId(ctx, token, data.channel);
      const limit = Math.min(Math.max(parseInt(data.limit, 10) || 100, 1), 200);
      const res = await slackCall(ctx, token, 'conversations.history', { params: { channel, limit } });
      const messages = (res.data.messages || [])
        .filter((m) => m.type === 'message' && !m.subtype)
        .map((m) => ({ user: m.user || m.username || null, text: String(m.text || ''), ts: m.ts }))
        .reverse();
      return { status: res.status, data: { channel, messages } };
    },
    /** data: { channel, topic } -> conversations.setTopic. */
    async setChannelTopic(ctx, credentials, data) {
      const token = needsBotToken(credentials, 'Setting a topic');
      const channel = await slackChannelId(ctx, token, data.channel);
      return slackCall(ctx, token, 'conversations.setTopic', { body: { channel, topic: clip(requireString(data.topic, 'topic'), 250) } });
    }
  },
  operationMeta: {
    sendMessage: { label: 'Post a message', fields: [{ name: 'channel', label: 'Channel (optional)', placeholder: 'Uses the default channel' }, { name: 'message', label: 'Message', type: 'textarea', required: true }], sendsMessage: true },
    createChannel: { label: 'Create a channel', fields: [{ name: 'name', label: 'Channel name', required: true, placeholder: 'incident-1234' }, { name: 'topic', label: 'Topic' }] },
    archiveChannel: { label: 'Archive a channel', fields: [{ name: 'channel', label: 'Channel (name or ID)', required: true }] }
  },
  settingsFields: [minPrioritySetting],
  events: ALL_EVENTS,
  async notify(ctx, credentials, msg, settings) {
    if (!priorityAtLeast(msg.priority, settings.min_priority)) return null;
    return providers.slack.operations.postTicket(ctx, credentials, { title: msg.title, message: msg.message, facts: msg.facts, url: msg.url, color: msg.color });
  },
  ticketActions: {
    postToChannel: {
      label: 'Post to Slack',
      description: 'Share this ticket in a Slack channel',
      operation: 'postTicket',
      fields: [{ name: 'channel', label: 'Channel (optional)', placeholder: 'Uses the default channel' }, { name: 'note', label: 'Add a note', type: 'textarea' }],
      build: (ticket, input) => ({
        title: `Ticket ${ticket.id}: ${clip(ticket.title, 200)}`,
        message: [input.note, clip(ticket.description, 500)].filter(Boolean).join('\n\n'),
        facts: [{ title: 'Status', value: ticket.status }, { title: 'Priority', value: ticket.priority }],
        url: ticket.url,
        channel: input.channel
      })
    }
  },
  link: (credentials, operation, response) => (operation === 'postTicket' ? { key: response?.channel ? `${response.channel}/${response.ts}` : 'webhook', label: 'Posted to Slack' } : null)
};

// ---------------------------------------------------------------------------
// Microsoft Teams (Workflows / Power Automate webhook, Adaptive Card)
// Office 365 connector webhooks (MessageCard) have been retired by Microsoft; the replacement is the
// "Post to a channel when a webhook request is received" workflow, which expects an Adaptive Card envelope.
// ---------------------------------------------------------------------------

const teams = {
  id: 'teams',
  name: 'Microsoft Teams',
  category: 'messaging',
  icon: 'teams',
  docsUrl: 'https://learn.microsoft.com/en-us/connectors/teams/',
  description: 'Post notifications to a Teams channel through a Workflows webhook URL',
  authType: 'webhook',
  fields: [{ name: 'webhook_url', label: 'Workflow webhook URL', secret: true, required: true, placeholder: 'https://...logic.azure.com/...' }],
  rateLimits: { requestsPerMinute: 20, requestsPerHour: 1000 },
  testSendsMessage: true,
  async validate(credentials, ctx) {
    const url = requireString(credentials.webhook_url, 'Workflow webhook URL');
    let host;
    try {
      host = new URL(url).hostname;
    } catch {
      throw new ProviderError('Workflow webhook URL is not a valid URL');
    }
    if (!TEAMS_HOSTS.test(host)) {
      throw new ProviderError('Workflow webhook URL must be a Microsoft Teams / Power Automate webhook address');
    }
    if (ctx?.assertUrl) await ctx.assertUrl(url);
  },
  async test(ctx, credentials) {
    const payload = buildTeamsAdaptiveCard({
      title: 'Flow Ticket Verse connection test',
      message: 'If you can read this, the Teams integration is working.'
    });
    const response = await ctx.userUrlRequest({ method: 'POST', url: credentials.webhook_url, data: payload });
    return { message: `Test card delivered to Teams (HTTP ${response.status})`, details: { status: response.status } };
  },
  operations: {
    async sendMessage(ctx, credentials, data) {
      const payload = buildTeamsAdaptiveCard({
        title: data.title || 'Notification',
        message: requireString(data.message, 'message'),
        facts: data.facts,
        actions: data.actions
      });
      return ctx.userUrlRequest({ method: 'POST', url: credentials.webhook_url, data: payload });
    }
  },
  operationMeta: {
    sendMessage: { label: 'Post a message', fields: [{ name: 'title', label: 'Title' }, { name: 'message', label: 'Message', type: 'textarea', required: true }], sendsMessage: true }
  },
  settingsFields: [minPrioritySetting],
  events: ALL_EVENTS,
  async notify(ctx, credentials, msg, settings) {
    if (!priorityAtLeast(msg.priority, settings.min_priority)) return null;
    return providers.teams.operations.sendMessage(ctx, credentials, {
      title: msg.title,
      message: msg.message || msg.title,
      facts: msg.facts,
      actions: msg.url ? [{ title: 'View ticket', url: msg.url }] : []
    });
  },
  ticketActions: {
    postToChannel: {
      label: 'Post to Teams',
      description: 'Share this ticket in the Teams channel',
      operation: 'sendMessage',
      fields: [{ name: 'note', label: 'Add a note', type: 'textarea' }],
      build: (ticket, input) => ({
        title: `Ticket ${ticket.id}: ${clip(ticket.title, 200)}`,
        message: [input.note, clip(ticket.description, 500)].filter(Boolean).join('\n\n') || ticket.title,
        facts: [{ title: 'Status', value: ticket.status }, { title: 'Priority', value: ticket.priority }],
        actions: ticket.url ? [{ title: 'View ticket', url: ticket.url }] : []
      })
    }
  },
  link: (credentials, operation) => (operation === 'sendMessage' ? { key: 'teams', label: 'Posted to Teams' } : null)
};

// ---------------------------------------------------------------------------
// GitHub (personal access token / fine-grained token / GitHub App installation token)
// ---------------------------------------------------------------------------

function githubRequest(ctx, credentials, config) {
  const base = (credentials.api_base_url || 'https://api.github.com').replace(/\/+$/, '');
  const call = credentials.api_base_url ? ctx.userUrlRequest : ctx.request;
  return call({
    ...config,
    url: `${base}${config.path}`,
    path: undefined,
    headers: {
      Authorization: `Bearer ${credentials.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': USER_AGENT
    }
  });
}

const issueNumber = (value) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new ProviderError('issue number must be a positive integer');
  return n;
};

const github = {
  id: 'github',
  name: 'GitHub',
  category: 'source_control',
  icon: 'github',
  docsUrl: 'https://docs.github.com/en/rest/issues',
  description: 'Create, comment on and close issues in a GitHub repository',
  authType: 'api_key',
  fields: [
    { name: 'token', label: 'Access token', secret: true, required: true, placeholder: 'ghp_... or github_pat_...' },
    { name: 'owner', label: 'Owner', secret: false, required: true },
    { name: 'repo', label: 'Repository', secret: false, required: true },
    { name: 'api_base_url', label: 'API base URL (GitHub Enterprise only)', secret: false, required: false, placeholder: 'https://github.example.com/api/v3' }
  ],
  rateLimits: { requestsPerHour: 5000 },
  validate(credentials) {
    requireString(credentials.token, 'Access token');
    if (!GITHUB_NAME_RE.test(credentials.owner || '')) throw new ProviderError('Owner is invalid');
    if (!GITHUB_NAME_RE.test(credentials.repo || '')) throw new ProviderError('Repository is invalid');
    if (credentials.api_base_url) parseHttpsUrl(credentials.api_base_url, 'API base URL');
  },
  async test(ctx, credentials) {
    const { data } = await githubRequest(ctx, credentials, {
      method: 'GET',
      path: `/repos/${credentials.owner}/${credentials.repo}`
    });
    return { message: `Connected to ${data.full_name}`, details: { private: data.private, permissions: data.permissions } };
  },
  operations: {
    async createIssue(ctx, credentials, data) {
      return githubRequest(ctx, credentials, {
        method: 'POST',
        path: `/repos/${credentials.owner}/${credentials.repo}/issues`,
        data: {
          title: requireString(data.title, 'title'),
          body: data.description || '',
          labels: data.labels || [],
          assignees: data.assignees || [],
          ...(data.milestone ? { milestone: data.milestone } : {})
        }
      });
    },
    async getIssues(ctx, credentials, data) {
      return githubRequest(ctx, credentials, {
        method: 'GET',
        path: `/repos/${credentials.owner}/${credentials.repo}/issues`,
        params: {
          state: data.state || 'open',
          ...(data.labels ? { labels: asArray(data.labels).join(',') } : {}),
          sort: data.sort || 'created',
          direction: data.direction || 'desc',
          per_page: Math.min(Number(data.limit) || 30, 100)
        }
      });
    },
    async getIssue(ctx, credentials, data) {
      return githubRequest(ctx, credentials, { method: 'GET', path: `/repos/${credentials.owner}/${credentials.repo}/issues/${issueNumber(data.number)}` });
    },
    async addComment(ctx, credentials, data) {
      return githubRequest(ctx, credentials, {
        method: 'POST',
        path: `/repos/${credentials.owner}/${credentials.repo}/issues/${issueNumber(data.number)}/comments`,
        data: { body: requireString(data.body, 'body') }
      });
    },
    async closeIssue(ctx, credentials, data) {
      return githubRequest(ctx, credentials, {
        method: 'PATCH',
        path: `/repos/${credentials.owner}/${credentials.repo}/issues/${issueNumber(data.number)}`,
        data: { state: 'closed', state_reason: data.reason === 'not_planned' ? 'not_planned' : 'completed' }
      });
    }
  },
  operationMeta: {
    createIssue: { label: 'Create an issue', fields: [{ name: 'title', label: 'Title', required: true }, { name: 'description', label: 'Description', type: 'textarea' }, { name: 'labels', label: 'Labels (comma separated)', type: 'list' }] },
    getIssues: { label: 'List open issues', fields: [] }
  },
  settingsFields: [
    { name: 'labels', label: 'Labels for created issues', type: 'text', placeholder: 'support, from-helpdesk' },
    { name: 'auto_create', label: 'Create an issue for every new ticket', type: 'boolean', default: false }
  ],
  events: ['ticket.created'],
  ticketActions: {
    createIssue: {
      label: 'Create GitHub issue',
      description: 'Open an issue in the connected repository and link it to this ticket',
      operation: 'createIssue',
      isDefault: true,
      fields: [{ name: 'labels', label: 'Labels (comma separated)', type: 'list' }],
      build: (ticket, input, settings) => ({
        title: `[${ticket.id}] ${clip(ticket.title, 200)}`,
        description: [ticket.description, ticket.url ? `Ticket: ${ticket.url}` : ''].filter(Boolean).join('\n\n'),
        labels: asArray(input.labels).length ? asArray(input.labels) : String(settings.labels || '').split(',').map((s) => s.trim()).filter(Boolean)
      })
    }
  },
  link: (credentials, operation, response) => (operation === 'createIssue' && response?.html_url ? { key: `#${response.number}`, url: response.html_url, label: `GitHub issue #${response.number}` } : null)
};

// ---------------------------------------------------------------------------
// Jira: Cloud (REST v3, email + API token) and Server / Data Center (REST v2, personal access token or user + password)
// ---------------------------------------------------------------------------

export function toAdf(text) {
  const paragraphs = String(text)
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] }));
  return { type: 'doc', version: 1, content: paragraphs };
}

const isJiraServer = (credentials) => Boolean(credentials.base_url);

function jiraRequest(ctx, credentials, config) {
  if (isJiraServer(credentials)) {
    const base = baseOf(new URL(credentials.base_url));
    const authorization = credentials.email ? basicAuth(credentials.email, credentials.api_token) : `Bearer ${credentials.api_token}`;
    return ctx.userUrlRequest({
      ...config,
      url: `${base}/rest/api/2${config.path}`,
      path: undefined,
      headers: { Authorization: authorization, Accept: 'application/json', 'Content-Type': 'application/json' }
    });
  }
  return ctx.request({
    ...config,
    url: `https://${credentials.domain}.atlassian.net/rest/api/3${config.path}`,
    path: undefined,
    headers: { Authorization: basicAuth(credentials.email, credentials.api_token), Accept: 'application/json', 'Content-Type': 'application/json' }
  });
}

const jiraText = (credentials, text) => (isJiraServer(credentials) ? String(text) : toAdf(text));
const jiraSite = (credentials) => (isJiraServer(credentials) ? baseOf(new URL(credentials.base_url)) : `https://${credentials.domain}.atlassian.net`);
const issueKey = (value) => {
  const key = requireString(value, 'issue key');
  if (!/^[A-Z][A-Z0-9_]{1,30}-\d{1,9}$/i.test(key)) throw new ProviderError('Issue key must look like ABC-123');
  return key.toUpperCase();
};

const jira = {
  id: 'jira',
  name: 'Jira',
  category: 'ticketing',
  icon: 'jira',
  docsUrl: 'https://developer.atlassian.com/cloud/jira/platform/rest/v3/intro/',
  description: 'Create issues from tickets, comment and transition them (Jira Cloud, or Jira Server / Data Center)',
  authType: 'api_key',
  fields: [
    { name: 'domain', label: 'Cloud site name', secret: false, required: false, placeholder: 'your-company (for your-company.atlassian.net)' },
    { name: 'base_url', label: 'Server / Data Center base URL (instead of a cloud site)', secret: false, required: false, placeholder: 'https://jira.example.com' },
    { name: 'email', label: 'Account email (cloud) or username (server, optional)', secret: false, required: false },
    { name: 'api_token', label: 'API token or personal access token', secret: true, required: true }
  ],
  requiredOneOf: [['domain', 'email'], ['base_url']],
  rateLimits: { requestsPerMinute: 100, requestsPerHour: 6000 },
  validate(credentials, ctx) {
    requireString(credentials.api_token, 'API token');
    if (credentials.base_url) {
      parseHttpsUrl(credentials.base_url, 'Server base URL');
      return ctx?.assertUrl ? ctx.assertUrl(credentials.base_url) : undefined;
    }
    if (!SUBDOMAIN_RE.test(credentials.domain || '')) {
      throw new ProviderError('Site name must be the subdomain only, e.g. "your-company"');
    }
    if (!EMAIL_RE.test(credentials.email || '')) throw new ProviderError('Account email is invalid');
  },
  async test(ctx, credentials) {
    const { data } = await jiraRequest(ctx, credentials, { method: 'GET', path: '/myself' });
    return { message: `Authenticated as ${data.displayName || data.emailAddress || data.name}`, details: { accountId: data.accountId || data.key } };
  },
  operations: {
    async createIssue(ctx, credentials, data) {
      const fields = {
        project: { key: requireString(data.project, 'project') },
        summary: requireString(data.title, 'title'),
        issuetype: { name: data.issueType || 'Task' },
        labels: data.labels || []
      };
      if (data.description) fields.description = jiraText(credentials, data.description);
      if (data.priority) fields.priority = { name: data.priority };
      return jiraRequest(ctx, credentials, { method: 'POST', path: '/issue', data: { fields } });
    },
    async getIssue(ctx, credentials, data) {
      return jiraRequest(ctx, credentials, { method: 'GET', path: `/issue/${issueKey(data.key)}` });
    },
    async addComment(ctx, credentials, data) {
      return jiraRequest(ctx, credentials, {
        method: 'POST',
        path: `/issue/${issueKey(data.key)}/comment`,
        data: { body: jiraText(credentials, requireString(data.body, 'body')) }
      });
    },
    /** data: { key, transition } where transition is a transition name ("Done") or id. */
    async transitionIssue(ctx, credentials, data) {
      const key = issueKey(data.key);
      const wanted = requireString(String(data.transition ?? ''), 'transition');
      const { data: list } = await jiraRequest(ctx, credentials, { method: 'GET', path: `/issue/${key}/transitions` });
      const match = (list.transitions || []).find((t) => String(t.id) === wanted || String(t.name).toLowerCase() === wanted.toLowerCase());
      if (!match) {
        throw new ProviderError(`${key} has no transition "${wanted}". Available: ${(list.transitions || []).map((t) => t.name).join(', ') || 'none'}`);
      }
      return jiraRequest(ctx, credentials, { method: 'POST', path: `/issue/${key}/transitions`, data: { transition: { id: String(match.id) } } });
    },
    async getProjects(ctx, credentials) {
      return jiraRequest(ctx, credentials, { method: 'GET', path: '/project' });
    }
  },
  operationMeta: {
    createIssue: { label: 'Create an issue', fields: [{ name: 'project', label: 'Project key', required: true, placeholder: 'ACME' }, { name: 'title', label: 'Summary', required: true }, { name: 'description', label: 'Description', type: 'textarea' }, { name: 'issueType', label: 'Issue type', placeholder: 'Task' }] },
    transitionIssue: { label: 'Transition an issue', fields: [{ name: 'key', label: 'Issue key', required: true, placeholder: 'ACME-12' }, { name: 'transition', label: 'Transition name', required: true, placeholder: 'Done' }] },
    addComment: { label: 'Comment on an issue', fields: [{ name: 'key', label: 'Issue key', required: true }, { name: 'body', label: 'Comment', type: 'textarea', required: true }] }
  },
  settingsFields: [
    { name: 'project', label: 'Default project key', type: 'text', placeholder: 'ACME' },
    { name: 'issue_type', label: 'Default issue type', type: 'text', placeholder: 'Task' },
    { name: 'auto_create', label: 'Create an issue for every new ticket', type: 'boolean', default: false }
  ],
  events: ['ticket.created'],
  ticketActions: {
    createIssue: {
      label: 'Create Jira issue',
      description: 'Create an issue and link it to this ticket',
      operation: 'createIssue',
      isDefault: true,
      fields: [{ name: 'project', label: 'Project key', required: true, settingsDefault: 'project' }, { name: 'issueType', label: 'Issue type', placeholder: 'Task', settingsDefault: 'issue_type' }],
      build: (ticket, input, settings) => ({
        project: input.project || settings.project,
        issueType: input.issueType || settings.issue_type || 'Task',
        title: `[${ticket.id}] ${clip(ticket.title, 200)}`,
        description: [ticket.description, ticket.url ? `Helpdesk ticket: ${ticket.url}` : ''].filter(Boolean).join('\n\n'),
        labels: ['helpdesk']
      })
    }
  },
  link: (credentials, operation, response) => (operation === 'createIssue' && response?.key ? { key: response.key, url: `${jiraSite(credentials)}/browse/${response.key}`, label: `Jira issue ${response.key}` } : null)
};

// ---------------------------------------------------------------------------
// Twilio (SMS)
// ---------------------------------------------------------------------------

function twilioRequest(ctx, credentials, config) {
  return ctx.request({
    ...config,
    url: `https://api.twilio.com/2010-04-01/Accounts/${credentials.account_sid}${config.path}`,
    path: undefined,
    headers: { Authorization: basicAuth(credentials.account_sid, credentials.auth_token), ...(config.headers || {}) }
  });
}

const twilio = {
  id: 'twilio',
  name: 'Twilio SMS',
  category: 'messaging',
  icon: 'twilio',
  docsUrl: 'https://www.twilio.com/docs/messaging/api/message-resource',
  description: 'Send SMS messages through Twilio',
  authType: 'api_key',
  fields: [
    { name: 'account_sid', label: 'Account SID', secret: false, required: true, placeholder: 'AC...' },
    { name: 'auth_token', label: 'Auth token', secret: true, required: true },
    { name: 'from_number', label: 'From number', secret: false, required: true, placeholder: '+15551234567' }
  ],
  rateLimits: { requestsPerMinute: 60, requestsPerHour: 3600 },
  validate(credentials) {
    if (!TWILIO_SID_RE.test(credentials.account_sid || '')) throw new ProviderError('Account SID is invalid');
    requireString(credentials.auth_token, 'Auth token');
    if (!E164_RE.test(credentials.from_number || '')) throw new ProviderError('From number must be in E.164 format, e.g. +15551234567');
  },
  async test(ctx, credentials) {
    const { data } = await twilioRequest(ctx, credentials, { method: 'GET', path: '.json' });
    return { message: `Twilio account ${data.friendly_name || credentials.account_sid} is ${data.status || 'reachable'}`, details: { status: data.status } };
  },
  operations: {
    async sendSMS(ctx, credentials, data) {
      if (!E164_RE.test(data.to || '')) throw new ProviderError('"to" must be in E.164 format, e.g. +15551234567');
      return twilioRequest(ctx, credentials, {
        method: 'POST',
        path: '/Messages.json',
        data: new URLSearchParams({ From: credentials.from_number, To: data.to, Body: requireString(data.message, 'message') }).toString(),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      });
    }
  },
  operationMeta: {
    sendSMS: { label: 'Send an SMS', fields: [{ name: 'to', label: 'To number', required: true, placeholder: '+15551234567' }, { name: 'message', label: 'Message', type: 'textarea', required: true }], sendsMessage: true }
  },
  settingsFields: [
    { name: 'sms_to', label: 'Send notifications to (E.164, comma separated)', type: 'text', placeholder: '+15551234567' },
    { name: 'min_priority', label: 'Notify for priority', type: 'select', options: PRIORITY_OPTIONS, default: 'high' }
  ],
  events: ['ticket.created', 'ticket.assigned', 'ticket.status_changed'],
  async notify(ctx, credentials, msg, settings) {
    if (!priorityAtLeast(msg.priority, settings.min_priority || 'high')) return null;
    const numbers = String(settings.sms_to || '').split(',').map((s) => s.trim()).filter(Boolean);
    let last = null;
    for (const to of numbers.slice(0, 10)) last = await providers.twilio.operations.sendSMS(ctx, credentials, { to, message: clip(`${msg.title}${msg.url ? ` ${msg.url}` : ''}`, 300) });
    return last;
  },
  ticketActions: {
    sendSms: {
      label: 'Send SMS about this ticket',
      description: 'Text the requester or an on-call number',
      operation: 'sendSMS',
      fields: [{ name: 'to', label: 'To number', required: true, placeholder: '+15551234567' }, { name: 'note', label: 'Message (optional)', type: 'textarea' }],
      build: (ticket, input) => ({ to: input.to, message: clip(input.note || `Ticket ${ticket.id}: ${ticket.title}${ticket.url ? ` ${ticket.url}` : ''}`, 300) })
    }
  },
  link: (credentials, operation, response) => (operation === 'sendSMS' && response?.sid ? { key: response.sid, label: 'SMS sent' } : null)
};

// ---------------------------------------------------------------------------
// SendGrid (Mail Send v3)
// ---------------------------------------------------------------------------

const sendgrid = {
  id: 'sendgrid',
  name: 'SendGrid',
  category: 'messaging',
  icon: 'sendgrid',
  docsUrl: 'https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send',
  description: 'Send transactional email through SendGrid',
  authType: 'api_key',
  fields: [
    { name: 'api_key', label: 'API key', secret: true, required: true, placeholder: 'SG....' },
    { name: 'from_email', label: 'From address', secret: false, required: true, placeholder: 'support@your-domain.com' }
  ],
  rateLimits: { requestsPerMinute: 600, requestsPerHour: 36000 },
  validate(credentials) {
    requireString(credentials.api_key, 'API key');
    if (!EMAIL_RE.test(credentials.from_email || '')) throw new ProviderError('From address is invalid');
  },
  async test(ctx, credentials) {
    // /v3/scopes is readable by any valid key and does not send mail.
    const { data } = await ctx.request({
      method: 'GET',
      url: 'https://api.sendgrid.com/v3/scopes',
      headers: { Authorization: `Bearer ${credentials.api_key}` }
    });
    const scopes = data?.scopes || [];
    const canSend = scopes.includes('mail.send');
    if (!canSend) throw new ProviderError('The API key is valid but lacks the "mail.send" permission', 400);
    return { message: 'API key is valid and can send mail', details: { scopes: scopes.length } };
  },
  operations: {
    async sendEmail(ctx, credentials, data) {
      const recipients = asArray(data.to);
      if (recipients.length === 0 || recipients.some((r) => !EMAIL_RE.test(r))) {
        throw new ProviderError('"to" must contain valid email addresses');
      }
      const content = [];
      if (data.text) content.push({ type: 'text/plain', value: String(data.text) });
      if (data.html) content.push({ type: 'text/html', value: String(data.html) });
      if (content.length === 0) throw new ProviderError('Either "text" or "html" content is required');
      return ctx.request({
        method: 'POST',
        url: 'https://api.sendgrid.com/v3/mail/send',
        headers: { Authorization: `Bearer ${credentials.api_key}`, 'Content-Type': 'application/json' },
        data: {
          personalizations: [{ to: recipients.map((email) => ({ email })) }],
          from: { email: data.from || credentials.from_email },
          subject: requireString(data.subject, 'subject'),
          content
        }
      });
    }
  },
  operationMeta: {
    sendEmail: { label: 'Send an email', fields: [{ name: 'to', label: 'To', required: true, type: 'list', placeholder: 'person@example.com' }, { name: 'subject', label: 'Subject', required: true }, { name: 'text', label: 'Message', type: 'textarea', required: true }], sendsMessage: true }
  },
  settingsFields: [
    { name: 'email_to', label: 'Send notifications to (comma separated)', type: 'text', placeholder: 'oncall@example.com' },
    { name: 'min_priority', label: 'Notify for priority', type: 'select', options: PRIORITY_OPTIONS, default: 'high' }
  ],
  events: ALL_EVENTS,
  async notify(ctx, credentials, msg, settings) {
    if (!priorityAtLeast(msg.priority, settings.min_priority || 'high')) return null;
    const to = String(settings.email_to || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (to.length === 0) return null;
    return providers.sendgrid.operations.sendEmail(ctx, credentials, { to, subject: msg.title, text: [msg.message, msg.url].filter(Boolean).join('\n\n') || msg.title });
  },
  ticketActions: {
    sendEmail: {
      label: 'Email about this ticket',
      description: 'Send a summary of the ticket by email through SendGrid',
      operation: 'sendEmail',
      fields: [{ name: 'to', label: 'To', required: true, type: 'list', placeholder: 'person@example.com' }, { name: 'note', label: 'Add a note', type: 'textarea' }],
      build: (ticket, input) => ({
        to: input.to,
        subject: `Ticket ${ticket.id}: ${clip(ticket.title, 150)}`,
        text: [input.note, `Status: ${ticket.status}`, `Priority: ${ticket.priority}`, clip(ticket.description, 1500), ticket.url].filter(Boolean).join('\n\n')
      })
    }
  },
  link: (credentials, operation) => (operation === 'sendEmail' ? { key: 'email', label: 'Emailed through SendGrid' } : null)
};

// ---------------------------------------------------------------------------
// Zapier (Catch Hook)
// ---------------------------------------------------------------------------

const zapier = {
  id: 'zapier',
  name: 'Zapier',
  category: 'automation',
  icon: 'zapier',
  docsUrl: 'https://help.zapier.com/hc/en-us/articles/8496288690317-Trigger-Zaps-from-webhooks',
  description: 'Trigger a Zap through a Catch Hook URL',
  authType: 'webhook',
  fields: [{ name: 'webhook_url', label: 'Catch hook URL', secret: true, required: true, placeholder: 'https://hooks.zapier.com/hooks/catch/...' }],
  rateLimits: { requestsPerMinute: 100, requestsPerHour: 6000 },
  testSendsMessage: true,
  async validate(credentials, ctx) {
    const url = requireString(credentials.webhook_url, 'Catch hook URL');
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new ProviderError('Catch hook URL is not a valid URL');
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'hooks.zapier.com') {
      throw new ProviderError('Catch hook URL must be an https://hooks.zapier.com/... address');
    }
    if (ctx?.assertUrl) await ctx.assertUrl(url);
  },
  async test(ctx, credentials) {
    const response = await ctx.userUrlRequest({
      method: 'POST',
      url: credentials.webhook_url,
      data: { test: true, source: 'flow-ticket-verse', sent_at: new Date().toISOString() }
    });
    return { message: `Test payload accepted by Zapier (HTTP ${response.status})`, details: { status: response.status } };
  },
  operations: {
    async trigger(ctx, credentials, data) {
      return ctx.userUrlRequest({ method: 'POST', url: credentials.webhook_url, data });
    }
  },
  operationMeta: {
    trigger: { label: 'Trigger the Zap with a test payload', fields: [{ name: 'message', label: 'Message', type: 'textarea' }], sendsMessage: true }
  },
  settingsFields: [],
  events: ALL_EVENTS,
  async notify(ctx, credentials, msg, settings, { event, ticket }) {
    return providers.zapier.operations.trigger(ctx, credentials, { event, title: msg.title, message: msg.message, url: msg.url, ticket: { id: ticket.id, title: ticket.title, status: ticket.status, priority: ticket.priority, category: ticket.category } });
  },
  ticketActions: {
    trigger: {
      label: 'Send to Zapier',
      description: 'Trigger the Zap with this ticket as payload',
      operation: 'trigger',
      fields: [],
      build: (ticket) => ({ event: 'ticket.manual', ticket: { id: ticket.id, title: ticket.title, description: ticket.description, status: ticket.status, priority: ticket.priority, category: ticket.category, url: ticket.url } })
    }
  },
  link: (credentials, operation) => (operation === 'trigger' ? { key: 'zapier', label: 'Sent to Zapier' } : null)
};

export const providers = { slack, teams, github, jira, twilio, sendgrid, zapier, ...itsmProviders, ...alertingProviders };

export const CATEGORIES = [
  { id: 'messaging', label: 'Messaging' },
  { id: 'ticketing', label: 'Ticketing and ITSM' },
  { id: 'source_control', label: 'Source control' },
  { id: 'alerting', label: 'Alerting' },
  { id: 'observability', label: 'Observability and SIEM' },
  { id: 'automation', label: 'Automation' },
  { id: 'documents', label: 'Documents' }
];

/** Public (secret-free) description used by the template listing endpoint. */
export function describeProvider(p) {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    category: p.category || 'automation',
    icon: p.icon || p.id,
    docsUrl: p.docsUrl || null,
    authType: p.authType,
    fields: p.fields,
    requiredOneOf: p.requiredOneOf || [],
    operations: Object.keys(p.operations),
    quickActions: Object.entries(p.operationMeta || {}).map(([name, meta]) => ({ name, ...meta })),
    settingsFields: p.settingsFields || [],
    events: (p.events || []).map((id) => TICKET_EVENTS.find((e) => e.id === id)).filter(Boolean),
    ticketActions: Object.entries(p.ticketActions || {}).map(([name, a]) => ({ name, label: a.label, description: a.description, fields: a.fields || [] })),
    testSendsMessage: Boolean(p.testSendsMessage),
    testNote: p.testNote || null,
    rateLimits: p.rateLimits
  };
}

/** Split a credentials object into non-secret config (safe to show) and secret keys (names only). */
export function summarizeCredentials(provider, credentials) {
  const config = {};
  const secretFields = [];
  for (const field of provider.fields) {
    if (credentials[field.name] === undefined || credentials[field.name] === '') continue;
    if (field.secret) secretFields.push(field.name);
    else config[field.name] = credentials[field.name];
  }
  return { config, secretFields };
}

/** True when the credentials satisfy the required fields and at least one `requiredOneOf` alternative. */
export function credentialsComplete(provider, credentials) {
  const hasAll = (names) => names.every((n) => typeof credentials[n] === 'string' && credentials[n].trim() !== '');
  if (!hasAll(provider.fields.filter((f) => f.required).map((f) => f.name))) return false;
  const alternatives = provider.requiredOneOf || [];
  return alternatives.length === 0 || alternatives.some(hasAll);
}
