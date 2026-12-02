import { describe, it, expect, vi } from 'vitest';
import { providers, ProviderError, describeProvider, credentialsComplete } from '../../microservices/integration-engine/lib/providers.js';
import { buildEventMessage } from '../../microservices/integration-engine/lib/events.js';

const mockCtx = (response = { status: 200, data: {} }) => ({
  request: vi.fn().mockResolvedValue(response),
  userUrlRequest: vi.fn().mockResolvedValue(response),
  assertUrl: vi.fn().mockResolvedValue(undefined)
});
const basic = (u, p) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
const ticket = { id: 'TICK-7', title: 'VPN down', description: 'Cannot connect', status: 'open', priority: 'critical', category: 'Network', requester_email: 'r@x.co', requester_name: 'Rita', url: 'https://app.test/tickets/TICK-7' };

describe('catalog', () => {
  it('describes every provider with category, icon, docs and ticket actions, without secrets', () => {
    for (const p of Object.values(providers)) {
      const d = describeProvider(p);
      expect(d.category, p.id).toBeTruthy();
      expect(d.icon, p.id).toBeTruthy();
      expect(d.docsUrl, p.id).toMatch(/^https:\/\//);
      expect(typeof p.test).toBe('function');
      expect(typeof p.validate).toBe('function');
      expect(Object.keys(p.operations).length).toBeGreaterThan(0);
      expect(JSON.stringify(d)).not.toMatch(/password":"|token":"/);
    }
  });

  it('credentialsComplete honours requiredOneOf alternatives', () => {
    expect(credentialsComplete(providers.slack, { webhook_url: 'https://hooks.slack.com/services/a' })).toBe(true);
    expect(credentialsComplete(providers.slack, { token: 'xoxb-1' })).toBe(false);
    expect(credentialsComplete(providers.slack, { token: 'xoxb-1', channel: '#a' })).toBe(true);
    expect(credentialsComplete(providers.jira, { api_token: 't', base_url: 'https://jira.example.com' })).toBe(true);
    expect(credentialsComplete(providers.jira, { api_token: 't', domain: 'acme' })).toBe(false);
  });
});

describe('slack channel operations', () => {
  const creds = { token: 'xoxb-1', channel: '#support' };

  it('createChannel normalises the name and sets the topic', async () => {
    const ctx = mockCtx({ status: 200, data: { ok: true, channel: { id: 'C123456789' } } });
    await providers.slack.operations.createChannel(ctx, creds, { name: '#Incident 1234!', isPrivate: true, topic: 'VPN outage' });
    expect(ctx.request.mock.calls[0][0]).toMatchObject({ url: 'https://slack.com/api/conversations.create', data: { name: 'incident-1234', is_private: true } });
    expect(ctx.request.mock.calls[1][0]).toMatchObject({ url: 'https://slack.com/api/conversations.setTopic', data: { channel: 'C123456789', topic: 'VPN outage' } });
  });

  it('archiveChannel resolves #name to an id through conversations.list', async () => {
    const ctx = mockCtx();
    ctx.request
      .mockResolvedValueOnce({ status: 200, data: { ok: true, channels: [{ id: 'C999999999', name: 'incident-1' }], response_metadata: {} } })
      .mockResolvedValueOnce({ status: 200, data: { ok: true } });
    await providers.slack.operations.archiveChannel(ctx, creds, { channel: '#incident-1' });
    expect(ctx.request.mock.calls[1][0]).toMatchObject({ url: 'https://slack.com/api/conversations.archive', data: { channel: 'C999999999' } });
  });

  it('archiveChannel uses a channel id directly and reports an unknown channel', async () => {
    const ctx = mockCtx({ status: 200, data: { ok: true } });
    await providers.slack.operations.archiveChannel(ctx, creds, { channel: 'C0123456789' });
    expect(ctx.request).toHaveBeenCalledTimes(1);
    const missing = mockCtx({ status: 200, data: { ok: true, channels: [], response_metadata: {} } });
    await expect(providers.slack.operations.archiveChannel(missing, creds, { channel: '#nope' })).rejects.toThrow(/not found/);
  });

  it('inviteToChannel looks up e-mail addresses and joins the user ids', async () => {
    const ctx = mockCtx();
    ctx.request
      .mockResolvedValueOnce({ status: 200, data: { ok: true, user: { id: 'U222222222' } } })
      .mockResolvedValueOnce({ status: 200, data: { ok: true } });
    await providers.slack.operations.inviteToChannel(ctx, creds, { channel: 'C0123456789', users: ['U111111111'], emails: ['a@b.co'] });
    expect(ctx.request.mock.calls[0][0]).toMatchObject({ url: 'https://slack.com/api/users.lookupByEmail', params: { email: 'a@b.co' } });
    expect(ctx.request.mock.calls[1][0].data).toEqual({ channel: 'C0123456789', users: 'U111111111,U222222222' });
  });

  it('channel operations refuse to run on a webhook-only connection', async () => {
    const ctx = mockCtx();
    await expect(providers.slack.operations.createChannel(ctx, { webhook_url: 'https://hooks.slack.com/services/a' }, { name: 'x' })).rejects.toThrow(/bot token/);
  });

  it('webhook mode: validate restricts the host, test posts a message, postTicket sends blocks', async () => {
    const ctx = mockCtx({ status: 200, data: 'ok' });
    const c = { webhook_url: 'https://hooks.slack.com/services/T0/B0/XYZ' };
    await providers.slack.validate(c, ctx);
    expect(ctx.assertUrl).toHaveBeenCalled();
    expect(() => providers.slack.validate({ webhook_url: 'https://evil.example.com/services/x' })).toThrow(ProviderError);
    await providers.slack.test(ctx, c);
    expect(ctx.userUrlRequest.mock.calls[0][0].url).toBe(c.webhook_url);
    await providers.slack.operations.postTicket(ctx, c, { title: 'T', message: 'M', url: 'https://app.test/t/1' });
    expect(ctx.userUrlRequest.mock.calls[1][0].data.attachments[0].blocks.at(-1).elements[0].url).toBe('https://app.test/t/1');
  });
});

describe('github issue operations', () => {
  const creds = { token: 't', owner: 'a', repo: 'b' };
  it('getIssue, addComment and closeIssue use the issue endpoints', async () => {
    const ctx = mockCtx({ status: 200, data: {} });
    await providers.github.operations.getIssue(ctx, creds, { number: 4 });
    await providers.github.operations.addComment(ctx, creds, { number: 4, body: 'hi' });
    await providers.github.operations.closeIssue(ctx, creds, { number: 4 });
    const calls = ctx.request.mock.calls.map((c) => [c[0].method, c[0].url, c[0].data]);
    expect(calls[0]).toEqual(['GET', 'https://api.github.com/repos/a/b/issues/4', undefined]);
    expect(calls[1]).toEqual(['POST', 'https://api.github.com/repos/a/b/issues/4/comments', { body: 'hi' }]);
    expect(calls[2]).toEqual(['PATCH', 'https://api.github.com/repos/a/b/issues/4', { state: 'closed', state_reason: 'completed' }]);
    await expect(providers.github.operations.getIssue(ctx, creds, { number: '../x' })).rejects.toThrow(/positive integer/);
  });
});

describe('jira server / data center and issue operations', () => {
  const cloud = { domain: 'acme', email: 'me@acme.com', api_token: 'tok' };
  const server = { base_url: 'https://jira.example.com/', api_token: 'pat' };

  it('validates the server base URL with the SSRF check and uses a bearer PAT on REST v2 with plain text bodies', async () => {
    const ctx = mockCtx({ status: 201, data: { key: 'OPS-1' } });
    await providers.jira.validate(server, ctx);
    expect(ctx.assertUrl).toHaveBeenCalledWith('https://jira.example.com/');
    expect(() => providers.jira.validate({ api_token: 't', base_url: 'http://jira.example.com' })).toThrow(/https/);
    await providers.jira.operations.createIssue(ctx, server, { project: 'OPS', title: 'T', description: 'plain text' });
    const call = ctx.userUrlRequest.mock.calls[0][0];
    expect(ctx.request).not.toHaveBeenCalled();
    expect(call.url).toBe('https://jira.example.com/rest/api/2/issue');
    expect(call.headers.Authorization).toBe('Bearer pat');
    expect(call.data.fields.description).toBe('plain text');
    expect(providers.jira.link(server, 'createIssue', { key: 'OPS-1' }).url).toBe('https://jira.example.com/browse/OPS-1');
  });

  it('server mode with a username uses basic auth', async () => {
    const ctx = mockCtx({ status: 200, data: { name: 'svc' } });
    await providers.jira.test(ctx, { ...server, email: 'svc' });
    expect(ctx.userUrlRequest.mock.calls[0][0].headers.Authorization).toBe(basic('svc', 'pat'));
  });

  it('addComment sends an ADF body on cloud', async () => {
    const ctx = mockCtx({ status: 201, data: {} });
    await providers.jira.operations.addComment(ctx, cloud, { key: 'acme-5', body: 'hello' });
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toBe('https://acme.atlassian.net/rest/api/3/issue/ACME-5/comment');
    expect(call.data.body.type).toBe('doc');
  });

  it('transitionIssue resolves the transition by name and reports unknown ones', async () => {
    const ctx = mockCtx();
    ctx.request
      .mockResolvedValueOnce({ status: 200, data: { transitions: [{ id: '31', name: 'Done' }] } })
      .mockResolvedValueOnce({ status: 204, data: '' });
    await providers.jira.operations.transitionIssue(ctx, cloud, { key: 'ACME-5', transition: 'done' });
    expect(ctx.request.mock.calls[1][0]).toMatchObject({ method: 'POST', url: 'https://acme.atlassian.net/rest/api/3/issue/ACME-5/transitions', data: { transition: { id: '31' } } });
    const bad = mockCtx({ status: 200, data: { transitions: [{ id: '1', name: 'Start' }] } });
    await expect(providers.jira.operations.transitionIssue(bad, cloud, { key: 'ACME-5', transition: 'Done' })).rejects.toThrow(/Available: Start/);
    await expect(providers.jira.operations.getIssue(ctx, cloud, { key: 'x/../y' })).rejects.toThrow(/ABC-123/);
  });

  it('ticket action builds a labelled issue linking back to the ticket', () => {
    const data = providers.jira.ticketActions.createIssue.build(ticket, {}, { project: 'ACME', issue_type: 'Bug' });
    expect(data).toMatchObject({ project: 'ACME', issueType: 'Bug', title: '[TICK-7] VPN down' });
    expect(data.description).toContain('https://app.test/tickets/TICK-7');
  });
});

describe('discord', () => {
  const url = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123';
  it('validates the webhook address, tests by reading it, and posts an embed', async () => {
    const ctx = mockCtx({ status: 200, data: { name: 'Alerts', channel_id: '1' } });
    await providers.discord.validate({ webhook_url: url }, ctx);
    expect(() => providers.discord.validate({ webhook_url: 'https://evil.example.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123' })).toThrow(ProviderError);
    expect(() => providers.discord.validate({ webhook_url: 'https://discord.com/other' })).toThrow(/webhooks/);
    const out = await providers.discord.test(ctx, { webhook_url: url });
    expect(out.message).toContain('Alerts');
    expect(ctx.userUrlRequest.mock.calls[0][0]).toMatchObject({ method: 'GET', url });
    await providers.discord.operations.sendMessage(ctx, { webhook_url: url }, { title: 'T', message: 'M', color: '#ff0000', facts: [{ title: 'Status', value: 'open' }] });
    const post = ctx.userUrlRequest.mock.calls[1][0];
    expect(post.url).toBe(`${url}?wait=true`);
    expect(post.data.embeds[0]).toMatchObject({ title: 'T', description: 'M', color: 0xff0000, fields: [{ name: 'Status', value: 'open', inline: true }] });
  });
});

describe('pagerduty', () => {
  const creds = { routing_key: 'a'.repeat(32) };
  it('validates the routing key shape', () => {
    expect(() => providers.pagerduty.validate({ routing_key: 'short' })).toThrow(ProviderError);
    expect(() => providers.pagerduty.validate(creds)).not.toThrow();
  });

  it('test() sends a harmless resolve for a throw-away key and checks the REST key when given', async () => {
    const ctx = mockCtx({ status: 202, data: { status: 'success' } });
    await providers.pagerduty.test(ctx, { ...creds, api_token: 'rest' });
    expect(ctx.request.mock.calls[0][0]).toMatchObject({ method: 'GET', url: 'https://api.pagerduty.com/abilities', headers: { Authorization: 'Token token=rest' } });
    const ev = ctx.request.mock.calls[1][0];
    expect(ev.url).toBe('https://events.pagerduty.com/v2/enqueue');
    expect(ev.data).toMatchObject({ routing_key: creds.routing_key, event_action: 'resolve' });
    expect(ev.data.dedup_key).toMatch(/^flowticket-connection-test-/);
  });

  it('trigger, acknowledge and resolve use the Events API v2 shape', async () => {
    const ctx = mockCtx({ status: 202, data: { dedup_key: 'k1' } });
    await providers.pagerduty.operations.trigger(ctx, creds, { summary: 'VPN down', severity: 'critical', dedupKey: 'k1', link: 'https://app.test/t/1' });
    await providers.pagerduty.operations.acknowledge(ctx, creds, { dedupKey: 'k1' });
    await providers.pagerduty.operations.resolve(ctx, creds, { dedupKey: 'k1' });
    const [t, a, r] = ctx.request.mock.calls.map((c) => c[0].data);
    expect(t).toMatchObject({ event_action: 'trigger', dedup_key: 'k1', payload: { summary: 'VPN down', severity: 'critical', source: 'flow-ticket-verse' }, links: [{ href: 'https://app.test/t/1' }] });
    expect(a).toMatchObject({ event_action: 'acknowledge', dedup_key: 'k1' });
    expect(r).toMatchObject({ event_action: 'resolve', dedup_key: 'k1' });
    await expect(providers.pagerduty.operations.resolve(ctx, creds, {})).rejects.toThrow(/dedupKey/);
  });

  it('notify pages only for the configured priority and resolves when the ticket is resolved', async () => {
    const ctx = mockCtx({ status: 202, data: {} });
    const msg = buildEventMessage('ticket.created', ticket, {}, 'https://app.test');
    expect(await providers.pagerduty.notify(ctx, creds, msg, { min_priority: 'critical' }, { event: 'ticket.created', ticket: { ...ticket, priority: 'low' } })).toBeNull();
    await providers.pagerduty.notify(ctx, creds, msg, { min_priority: 'critical' }, { event: 'ticket.created', ticket });
    expect(ctx.request.mock.calls[0][0].data).toMatchObject({ event_action: 'trigger', dedup_key: 'flowticket-TICK-7' });
    await providers.pagerduty.notify(ctx, creds, msg, {}, { event: 'ticket.status_changed', ticket: { ...ticket, status: 'resolved' } });
    expect(ctx.request.mock.calls[1][0].data).toMatchObject({ event_action: 'resolve', dedup_key: 'flowticket-TICK-7' });
  });
});

describe('servicenow', () => {
  const creds = { instance: 'acme', username: 'api', password: 'pw' };
  it('only accepts ServiceNow hosts', () => {
    expect(() => providers.servicenow.validate({ ...creds, instance: 'evil.example.com' })).toThrow(ProviderError);
    expect(() => providers.servicenow.validate({ ...creds, instance: 'acme.service-now.com' })).not.toThrow();
    expect(() => providers.servicenow.validate(creds)).not.toThrow();
  });

  it('test() reads sys_user with basic auth', async () => {
    const ctx = mockCtx({ status: 200, data: { result: [{ user_name: 'api' }] } });
    const out = await providers.servicenow.test(ctx, creds);
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toBe('https://acme.service-now.com/api/now/table/sys_user');
    expect(call.headers.Authorization).toBe(basic('api', 'pw'));
    expect(out.message).toContain('as api');
  });

  it('createIncident posts to the incident table and the link points to the record', async () => {
    const ctx = mockCtx({ status: 201, data: { result: { sys_id: 'a'.repeat(32), number: 'INC0010001' } } });
    const data = providers.servicenow.ticketActions.createIncident.build(ticket, {}, {});
    expect(data).toMatchObject({ urgency: '1', impact: '1' });
    const res = await providers.servicenow.operations.createIncident(ctx, creds, data);
    expect(ctx.request.mock.calls[0][0]).toMatchObject({ method: 'POST', url: 'https://acme.service-now.com/api/now/table/incident' });
    expect(ctx.request.mock.calls[0][0].data.short_description).toBe('[TICK-7] VPN down');
    expect(providers.servicenow.link(creds, 'createIncident', res.data)).toMatchObject({ key: 'INC0010001', url: expect.stringContaining('incident.do%3Fsys_id%3D') });
  });

  it('incident operations resolve numbers to sys_ids and write work notes', async () => {
    const sysId = 'b'.repeat(32);
    const ctx = mockCtx();
    ctx.request
      .mockResolvedValueOnce({ status: 200, data: { result: [{ sys_id: sysId }] } })
      .mockResolvedValueOnce({ status: 200, data: { result: {} } });
    await providers.servicenow.operations.addWorkNote(ctx, creds, { incident: 'INC0010001', note: 'checked' });
    expect(ctx.request.mock.calls[0][0].params.sysparm_query).toBe('number=INC0010001');
    expect(ctx.request.mock.calls[1][0]).toMatchObject({ method: 'PATCH', url: `https://acme.service-now.com/api/now/table/incident/${sysId}`, data: { work_notes: 'checked' } });
    await expect(providers.servicenow.operations.getIncident(ctx, creds, { incident: "x'; drop" })).rejects.toThrow(/INC/);
    await providers.servicenow.operations.listIncidents(mockCtx({ status: 200, data: { result: [] } }), creds, { limit: 500 });
  });
});

describe('salesforce', () => {
  const token = { instance_url: 'https://acme.my.salesforce.com', access_token: 'at' };
  it('validates the host and needs a token or client credentials', async () => {
    expect(() => providers.salesforce.validate({ instance_url: 'https://evil.example.com', access_token: 'x' })).toThrow(ProviderError);
    expect(() => providers.salesforce.validate({ instance_url: token.instance_url })).toThrow(/access token/);
    await providers.salesforce.validate(token, mockCtx());
  });

  it('test() reads limits with a bearer token', async () => {
    const ctx = mockCtx({ status: 200, data: { DailyApiRequests: { Remaining: 90, Max: 100 } } });
    const out = await providers.salesforce.test(ctx, token);
    const call = ctx.userUrlRequest.mock.calls[0][0];
    expect(call.url).toBe('https://acme.my.salesforce.com/services/data/v60.0/limits');
    expect(call.headers.Authorization).toBe('Bearer at');
    expect(out.message).toContain('90 of 100');
  });

  it('exchanges client credentials for a token before calling the API', async () => {
    const ctx = mockCtx();
    ctx.userUrlRequest
      .mockResolvedValueOnce({ status: 200, data: { access_token: 'minted' } })
      .mockResolvedValueOnce({ status: 201, data: { id: '500000000000001AAA' } });
    const res = await providers.salesforce.operations.createCase(ctx, { instance_url: token.instance_url, client_id: 'cid', client_secret: 'sec' }, { title: 'VPN', description: 'down', priority: 'High' });
    const tokenCall = ctx.userUrlRequest.mock.calls[0][0];
    expect(tokenCall.url).toBe('https://acme.my.salesforce.com/services/oauth2/token');
    expect(new URLSearchParams(tokenCall.data).get('grant_type')).toBe('client_credentials');
    const call = ctx.userUrlRequest.mock.calls[1][0];
    expect(call).toMatchObject({ method: 'POST', url: 'https://acme.my.salesforce.com/services/data/v60.0/sobjects/Case' });
    expect(call.headers.Authorization).toBe('Bearer minted');
    expect(call.data).toMatchObject({ Subject: 'VPN', Priority: 'High', Origin: 'Web' });
    expect(providers.salesforce.link(token, 'createCase', res.data).url).toContain('/lightning/r/Case/500000000000001AAA/view');
  });

  it('query is read-only and case ids are validated', async () => {
    const ctx = mockCtx({ status: 200, data: { records: [] } });
    await providers.salesforce.operations.query(ctx, token, { soql: 'SELECT Id FROM Case LIMIT 1' });
    expect(ctx.userUrlRequest.mock.calls[0][0]).toMatchObject({ method: 'GET', params: { q: 'SELECT Id FROM Case LIMIT 1' } });
    await expect(providers.salesforce.operations.query(ctx, token, { soql: 'DELETE FROM Case' })).rejects.toThrow(/SELECT/);
    await expect(providers.salesforce.operations.getCase(ctx, token, { id: '../x' })).rejects.toThrow(/invalid/);
    await providers.salesforce.operations.addCaseComment(ctx, token, { id: '500000000000001AAA', body: 'hi' });
    expect(ctx.userUrlRequest.mock.calls[1][0].data).toEqual({ ParentId: '500000000000001AAA', CommentBody: 'hi', IsPublished: false });
  });
});

describe('zendesk', () => {
  const creds = { subdomain: 'acme', email: 'agent@acme.com', api_token: 'tok' };
  it('validates the subdomain and e-mail', () => {
    expect(() => providers.zendesk.validate({ ...creds, subdomain: 'acme.evil.com' })).toThrow(ProviderError);
    expect(() => providers.zendesk.validate({ ...creds, email: 'nope' })).toThrow(ProviderError);
    expect(() => providers.zendesk.validate(creds)).not.toThrow();
  });

  it('test() calls users/me with email/token basic auth', async () => {
    const ctx = mockCtx({ status: 200, data: { user: { name: 'Agent', role: 'admin', id: 1 } } });
    const out = await providers.zendesk.test(ctx, creds);
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toBe('https://acme.zendesk.com/api/v2/users/me.json');
    expect(call.headers.Authorization).toBe(basic('agent@acme.com/token', 'tok'));
    expect(out.message).toContain('Agent');
  });

  it('createTicket, getTicket, addComment and searchTickets use the v2 endpoints', async () => {
    const ctx = mockCtx({ status: 201, data: { ticket: { id: 42 } } });
    const data = providers.zendesk.ticketActions.createTicket.build(ticket, {}, {});
    expect(data).toMatchObject({ priority: 'urgent', requesterEmail: 'r@x.co' });
    const res = await providers.zendesk.operations.createTicket(ctx, creds, data);
    expect(ctx.request.mock.calls[0][0]).toMatchObject({ method: 'POST', url: 'https://acme.zendesk.com/api/v2/tickets.json' });
    expect(ctx.request.mock.calls[0][0].data.ticket).toMatchObject({ subject: '[TICK-7] VPN down', priority: 'urgent', requester: { email: 'r@x.co', name: 'Rita' } });
    expect(providers.zendesk.link(creds, 'createTicket', res.data).url).toBe('https://acme.zendesk.com/agent/tickets/42');
    await providers.zendesk.operations.getTicket(ctx, creds, { id: 42 });
    await providers.zendesk.operations.addComment(ctx, creds, { id: 42, body: 'note', isPublic: false });
    await providers.zendesk.operations.searchTickets(ctx, creds, { query: 'status:open' });
    expect(ctx.request.mock.calls[2][0]).toMatchObject({ method: 'PUT', url: 'https://acme.zendesk.com/api/v2/tickets/42.json', data: { ticket: { comment: { body: 'note', public: false } } } });
    expect(ctx.request.mock.calls[3][0]).toMatchObject({ url: 'https://acme.zendesk.com/api/v2/search.json', params: { query: 'type:ticket status:open' } });
    await expect(providers.zendesk.operations.getTicket(ctx, creds, { id: 'x' })).rejects.toThrow(/positive integer/);
  });
});

describe('confluence', () => {
  const creds = { site: 'acme', email: 'me@acme.com', api_token: 'tok', default_space_key: 'KB' };
  it('validates and tests against the spaces endpoint', async () => {
    expect(() => providers.confluence.validate({ ...creds, site: 'a.b' })).toThrow(ProviderError);
    const ctx = mockCtx({ status: 200, data: { results: [{ id: '1' }] } });
    await providers.confluence.test(ctx, creds);
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toBe('https://acme.atlassian.net/wiki/api/v2/spaces');
    expect(call.headers.Authorization).toBe(basic('me@acme.com', 'tok'));
  });

  it('createPage resolves the space key and posts storage format with escaped text', async () => {
    const ctx = mockCtx();
    ctx.request
      .mockResolvedValueOnce({ status: 200, data: { results: [{ id: '777' }] } })
      .mockResolvedValueOnce({ status: 200, data: { id: '9', _links: { base: 'https://acme.atlassian.net/wiki', webui: '/spaces/KB/pages/9' } } });
    const res = await providers.confluence.operations.createPage(ctx, creds, { title: 'PIR', body: 'a <b>\n\nsecond' });
    expect(ctx.request.mock.calls[0][0].params).toEqual({ keys: 'KB', limit: 1 });
    const post = ctx.request.mock.calls[1][0];
    expect(post).toMatchObject({ method: 'POST', url: 'https://acme.atlassian.net/wiki/api/v2/pages' });
    expect(post.data).toMatchObject({ spaceId: '777', status: 'current', title: 'PIR', body: { representation: 'storage', value: '<p>a &lt;b&gt;</p><p>second</p>' } });
    expect(providers.confluence.link(creds, 'createPage', res.data).url).toBe('https://acme.atlassian.net/wiki/spaces/KB/pages/9');
  });

  it('searchPages passes CQL', async () => {
    const ctx = mockCtx({ status: 200, data: { results: [] } });
    await providers.confluence.operations.searchPages(ctx, creds, { cql: 'type = page' });
    expect(ctx.request.mock.calls[0][0]).toMatchObject({ url: 'https://acme.atlassian.net/wiki/rest/api/search', params: { cql: 'type = page', limit: 10 } });
  });
});

describe('sharepoint', () => {
  const creds = { tenant_id: '11111111-2222-3333-4444-555555555555', client_id: 'cid', client_secret: 'sec', site_url: 'https://contoso.sharepoint.com/sites/IT', folder: 'Tickets' };
  it('validates the tenant id and the SharePoint host', () => {
    expect(() => providers.sharepoint.validate({ ...creds, site_url: 'https://evil.example.com/sites/IT' })).toThrow(ProviderError);
    expect(() => providers.sharepoint.validate({ ...creds, tenant_id: 'not a tenant' })).toThrow(ProviderError);
    expect(() => providers.sharepoint.validate(creds)).not.toThrow();
  });

  it('test() gets a Graph token with client credentials and resolves the site', async () => {
    const ctx = mockCtx();
    ctx.request
      .mockResolvedValueOnce({ status: 200, data: { access_token: 'graph' } })
      .mockResolvedValueOnce({ status: 200, data: { id: 'site-1', displayName: 'IT' } });
    const out = await providers.sharepoint.test(ctx, creds);
    const tokenCall = ctx.request.mock.calls[0][0];
    expect(tokenCall.url).toBe(`https://login.microsoftonline.com/${creds.tenant_id}/oauth2/v2.0/token`);
    expect(new URLSearchParams(tokenCall.data).get('scope')).toBe('https://graph.microsoft.com/.default');
    expect(ctx.request.mock.calls[1][0]).toMatchObject({ url: 'https://graph.microsoft.com/v1.0/sites/contoso.sharepoint.com:/sites/IT', headers: { Authorization: 'Bearer graph' } });
    expect(out.message).toContain('IT');
  });

  it('uploadFile puts the content into the configured folder with a sanitised name', async () => {
    const ctx = mockCtx();
    ctx.request
      .mockResolvedValueOnce({ status: 200, data: { access_token: 'graph' } })
      .mockResolvedValueOnce({ status: 200, data: { id: 'site-1' } })
      .mockResolvedValueOnce({ status: 201, data: { name: 'TICK-7.txt', webUrl: 'https://contoso.sharepoint.com/x' } });
    const res = await providers.sharepoint.operations.uploadFile(ctx, creds, { name: '../TICK-7.txt', content: 'body' });
    const put = ctx.request.mock.calls[2][0];
    expect(put).toMatchObject({ method: 'PUT', url: 'https://graph.microsoft.com/v1.0/sites/site-1/drive/root:/Tickets/-TICK-7.txt:/content', data: 'body' });
    expect(providers.sharepoint.link(creds, 'uploadFile', res.data).url).toBe('https://contoso.sharepoint.com/x');
  });
});

describe('splunk', () => {
  const creds = { hec_url: 'https://splunk.example.com:8088/', hec_token: 'hec-token', index: 'helpdesk' };
  it('validates and tests health plus a test event through the guarded request path', async () => {
    const ctx = mockCtx({ status: 200, data: { text: 'Success', code: 0 } });
    await providers.splunk.validate(creds, ctx);
    expect(ctx.assertUrl).toHaveBeenCalled();
    expect(() => providers.splunk.validate({ ...creds, hec_url: 'http://splunk.example.com' })).toThrow(/https/);
    await providers.splunk.test(ctx, creds);
    expect(ctx.userUrlRequest.mock.calls[0][0]).toMatchObject({ method: 'GET', url: 'https://splunk.example.com:8088/services/collector/health' });
    const post = ctx.userUrlRequest.mock.calls[1][0];
    expect(post).toMatchObject({ method: 'POST', url: 'https://splunk.example.com:8088/services/collector/event' });
    expect(post.headers.Authorization).toBe('Splunk hec-token');
    expect(post.data).toMatchObject({ index: 'helpdesk', source: 'flow-ticket-verse', sourcetype: 'flowticket:event' });
    expect(ctx.request).not.toHaveBeenCalled();
  });

  it('sendEvents posts concatenated JSON objects', async () => {
    const ctx = mockCtx({ status: 200, data: {} });
    await providers.splunk.operations.sendEvents(ctx, creds, { events: [{ event: 'a' }, { event: 'b', sourcetype: 'x' }] });
    const body = ctx.userUrlRequest.mock.calls[0][0].data;
    const lines = body.split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => l.event)).toEqual(['a', 'b']);
    expect(lines[1].sourcetype).toBe('x');
    await expect(providers.splunk.operations.sendEvent(ctx, creds, {})).rejects.toThrow(/event is required/);
  });

  it('notify forwards a ticket event document', async () => {
    const ctx = mockCtx({ status: 200, data: {} });
    await providers.splunk.notify(ctx, creds, {}, {}, { event: 'ticket.created', ticket, extra: {}, tenantId: 't1' });
    expect(ctx.userUrlRequest.mock.calls[0][0].data.event).toMatchObject({ event: 'ticket.created', tenant_id: 't1', ticket: { id: 'TICK-7' } });
  });
});

describe('elasticsearch', () => {
  const creds = { node_url: 'https://es.example.com:9200', api_key: 'abc==', index: 'helpdesk-events' };
  it('validates the node URL, auth method and index name', async () => {
    expect(() => providers.elasticsearch.validate({ node_url: creds.node_url })).toThrow(/API key/);
    expect(() => providers.elasticsearch.validate({ ...creds, index: 'Bad Index' })).toThrow(/Index/);
    await providers.elasticsearch.validate(creds, mockCtx());
  });

  it('test() reads the cluster root with ApiKey, or basic auth when a username is used', async () => {
    const ctx = mockCtx({ status: 200, data: { cluster_name: 'prod', version: { number: '8.15.0' } } });
    const out = await providers.elasticsearch.test(ctx, creds);
    expect(ctx.userUrlRequest.mock.calls[0][0]).toMatchObject({ url: 'https://es.example.com:9200/', headers: { Authorization: 'ApiKey abc==' } });
    expect(out.message).toContain('prod');
    await providers.elasticsearch.test(ctx, { node_url: creds.node_url, username: 'u', password: 'p' });
    expect(ctx.userUrlRequest.mock.calls[1][0].headers.Authorization).toBe(basic('u', 'p'));
  });

  it('indexDocument and bulkIndex use _doc and _bulk (NDJSON)', async () => {
    const ctx = mockCtx({ status: 201, data: {} });
    await providers.elasticsearch.operations.indexDocument(ctx, creds, { document: { a: 1 }, id: 'x y' });
    expect(ctx.userUrlRequest.mock.calls[0][0]).toMatchObject({ method: 'PUT', url: 'https://es.example.com:9200/helpdesk-events/_doc/x%20y', data: { a: 1 } });
    await providers.elasticsearch.operations.bulkIndex(ctx, creds, { documents: [{ a: 1 }, { b: 2 }] });
    const bulk = ctx.userUrlRequest.mock.calls[1][0];
    expect(bulk.url).toBe('https://es.example.com:9200/_bulk');
    expect(bulk.headers['Content-Type']).toBe('application/x-ndjson');
    expect(bulk.data.trim().split('\n')).toEqual(['{"index":{"_index":"helpdesk-events"}}', '{"a":1}', '{"index":{"_index":"helpdesk-events"}}', '{"b":2}']);
    await expect(providers.elasticsearch.operations.indexDocument(ctx, creds, {})).rejects.toThrow(/document/);
  });
});

describe('twilio, sendgrid and zapier ticket actions', () => {
  it('build payloads that reference the ticket', () => {
    expect(providers.twilio.ticketActions.sendSms.build(ticket, { to: '+15550001111' }).message).toContain('TICK-7');
    const mail = providers.sendgrid.ticketActions.sendEmail.build(ticket, { to: ['a@b.co'], note: 'FYI' });
    expect(mail.subject).toContain('TICK-7');
    expect(mail.text).toContain('FYI');
    expect(providers.zapier.ticketActions.trigger.build(ticket).ticket.id).toBe('TICK-7');
  });

  it('twilio and sendgrid notify respect the configured recipients and priority', async () => {
    const ctx = mockCtx({ status: 201, data: {} });
    const msg = buildEventMessage('ticket.created', ticket, {}, 'https://app.test');
    const tw = { account_sid: 'AC' + 'a'.repeat(32), auth_token: 't', from_number: '+15550001111' };
    expect(await providers.twilio.notify(ctx, tw, msg, { sms_to: '+15552223333', min_priority: 'high' })).toBeTruthy();
    expect(new URLSearchParams(ctx.request.mock.calls[0][0].data).get('To')).toBe('+15552223333');
    expect(await providers.twilio.notify(ctx, tw, { ...msg, priority: 'low' }, { sms_to: '+15552223333', min_priority: 'high' })).toBeNull();
    expect(await providers.sendgrid.notify(ctx, { api_key: 'k', from_email: 'a@b.co' }, msg, {})).toBeNull();
  });
});

describe('event messages', () => {
  it('describes each event and never forwards internal comments', () => {
    expect(buildEventMessage('ticket.created', ticket, {}, 'https://app.test').title).toBe('New ticket TICK-7: VPN down');
    expect(buildEventMessage('ticket.status_changed', { ...ticket, status: 'resolved' }, { previousStatus: 'open' }).message).toContain('was open');
    expect(buildEventMessage('ticket.commented', ticket, { comment: { content: 'x', is_internal: true } })).toBeNull();
    expect(buildEventMessage('ticket.commented', ticket, { comment: { content: 'hello', author_name: 'Ann' } }).title).toBe('Ann commented on TICK-7');
    expect(buildEventMessage('ticket.created', ticket, {}, 'https://app.test/').url).toBe('https://app.test/tickets/TICK-7');
    expect(buildEventMessage('bogus', ticket)).toBeNull();
  });
});

describe('confluence createPage with ready-made storage HTML (workflow action create_document)', () => {
  it('sends the html as is, skipping the plain-text conversion, and uses the given space key', async () => {
    const creds = { site: 'acme', email: 'me@acme.com', api_token: 'tok' };
    const ctx = mockCtx();
    ctx.request
      .mockResolvedValueOnce({ status: 200, data: { results: [{ id: '55' }] } })
      .mockResolvedValueOnce({ status: 200, data: { id: '10' } });
    await providers.confluence.operations.createPage(ctx, creds, { title: 'T', html: '<h1>Hi</h1>', spaceKey: 'OPS' });
    expect(ctx.request.mock.calls[0][0].params).toEqual({ keys: 'OPS', limit: 1 });
    expect(ctx.request.mock.calls[1][0].data.body).toEqual({ representation: 'storage', value: '<h1>Hi</h1>' });
  });
});
