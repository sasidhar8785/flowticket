import { describe, it, expect, vi } from 'vitest';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';

const teams = await import('../../microservices/integration-engine/lib/inbound/teams.js');
const { createInboundProcessor } = await import('../../microservices/integration-engine/lib/inbound/processor.js');
const { createInboundRoutes } = await import('../../microservices/integration-engine/lib/inbound/routes.js');
const { buildMethods } = await import('../../microservices/integration-engine/lib/inbound/overview.js');
const { describeChannel, sealSecrets, openSecrets } = await import('../../microservices/integration-engine/lib/inbound/store.js');

const TENANT = '10000000-0000-0000-0000-000000000001';
const SECURITY_TOKEN = crypto.randomBytes(32).toString('base64');
const env = { INTEGRATION_ENCRYPTION_KEY: 'c'.repeat(64), FRONTEND_URL: 'https://help.example.com' };
const NOW = Date.parse('2026-06-01T10:00:00Z');

const activity = (over = {}) => ({
  type: 'message', id: 'msg-1', timestamp: '2026-06-01T10:00:00.000Z', channelId: 'msteams',
  from: { id: '29:abc', name: 'Dana Visitor', aadObjectId: 'aad-1' },
  text: '<at>FlowTicket</at> VPN is down\nSince 9:00 for the whole office',
  channelData: { team: { name: 'IT Ops' }, channel: { name: 'General' } }, ...over
});
const raw = (a) => Buffer.from(JSON.stringify(a), 'utf8');

describe('Teams HMAC (as Microsoft documents it)', () => {
  it('signs and verifies the raw body with the base64-decoded security token', () => {
    const body = raw(activity());
    // independent computation of the documented scheme
    const expected = `HMAC ${crypto.createHmac('sha256', Buffer.from(SECURITY_TOKEN, 'base64')).update(body).digest('base64')}`;
    expect(teams.signTeamsBody(body, SECURITY_TOKEN)).toBe(expected);
    expect(teams.verifyTeamsHmac({ rawBody: body, authorization: expected, securityToken: SECURITY_TOKEN })).toEqual({ valid: true });
  });

  it('refuses a wrong token, a changed body, a missing or malformed header and an empty body', () => {
    const body = raw(activity());
    const good = teams.signTeamsBody(body, SECURITY_TOKEN);
    const other = crypto.randomBytes(32).toString('base64');
    expect(teams.verifyTeamsHmac({ rawBody: body, authorization: teams.signTeamsBody(body, other), securityToken: SECURITY_TOKEN }).valid).toBe(false);
    expect(teams.verifyTeamsHmac({ rawBody: raw(activity({ text: 'changed' })), authorization: good, securityToken: SECURITY_TOKEN }).valid).toBe(false);
    expect(teams.verifyTeamsHmac({ rawBody: body, authorization: good.replace('HMAC ', 'Bearer '), securityToken: SECURITY_TOKEN }).valid).toBe(false);
    expect(teams.verifyTeamsHmac({ rawBody: body, authorization: '', securityToken: SECURITY_TOKEN }).valid).toBe(false);
    expect(teams.verifyTeamsHmac({ rawBody: Buffer.alloc(0), authorization: good, securityToken: SECURITY_TOKEN }).valid).toBe(false);
    expect(teams.verifyTeamsHmac({ rawBody: body, authorization: good, securityToken: '' }).reason).toMatch(/no security token/);
    // a key used as text instead of base64-decoded bytes must not verify
    const wrongKey = `HMAC ${crypto.createHmac('sha256', SECURITY_TOKEN).update(body).digest('base64')}`;
    expect(teams.verifyTeamsHmac({ rawBody: body, authorization: wrongKey, securityToken: SECURITY_TOKEN }).valid).toBe(false);
  });

  it('refuses stale or timestamp-less activities', () => {
    expect(teams.checkTeamsFreshness(activity(), { now: NOW }).fresh).toBe(true);
    expect(teams.checkTeamsFreshness(activity(), { now: NOW + 299_000 }).fresh).toBe(true);
    expect(teams.checkTeamsFreshness(activity(), { now: NOW + 301_000 }).fresh).toBe(false);
    expect(teams.checkTeamsFreshness(activity(), { now: NOW - 301_000 }).fresh).toBe(false);
    expect(teams.checkTeamsFreshness(activity({ timestamp: undefined }), { now: NOW }).fresh).toBe(false);
    expect(teams.checkTeamsFreshness(activity({ timestamp: 'yesterday' }), { now: NOW }).fresh).toBe(false);
  });

  it('validates the token an admin pastes', () => {
    expect(teams.readSecurityToken(SECURITY_TOKEN)).toEqual({ token: SECURITY_TOKEN });
    expect(teams.readSecurityToken(`  ${SECURITY_TOKEN.slice(0, 20)}\n${SECURITY_TOKEN.slice(20)} `).token).toBe(SECURITY_TOKEN);
    for (const bad of ['', 'short', 'not base64 !!!!!!!!!!!!!!!!!!!!', 42, null, 'AAAA'.repeat(200)]) expect(teams.readSecurityToken(bad).error).toBeTruthy();
  });
});

describe('Teams message parsing', () => {
  it('title is the first line, description the rest, mention and markup removed', () => {
    const p = teams.parseTeamsActivity(activity());
    expect(p).toMatchObject({ title: 'VPN is down', description: 'Since 9:00 for the whole office', priority: null, senderName: 'Dana Visitor', senderEmail: null, senderId: 'aad-1', teamName: 'IT Ops', channelName: 'General', messageId: 'msg-1' });
    const html = teams.parseTeamsActivity(activity({ text: '<at>FlowTicket</at>&nbsp;Printer &amp; scanner<br>Third floor<br/><b>urgent</b>' }));
    expect(html.title).toBe('Printer & scanner');
    expect(html.description).toBe('Third floor\nurgent');
  });

  it('reads an urgency flag, uses an e-mail only when Teams supplies one and ignores events and empty messages', () => {
    expect(teams.parseTeamsActivity(activity({ text: '<at>FlowTicket</at> !urgent Server room flooded' }))).toMatchObject({ title: 'Server room flooded', priority: 'critical' });
    expect(teams.parseTeamsActivity(activity({ from: { name: 'Ann', userPrincipalName: 'Ann@Corp.IO' } })).senderEmail).toBe('ann@corp.io');
    expect(teams.parseTeamsActivity(activity({ from: { name: 'Ann', email: 'not an email' } })).senderEmail).toBeNull();
    expect(teams.parseTeamsActivity(activity({ type: 'conversationUpdate' })).ignored).toBeTruthy();
    expect(teams.parseTeamsActivity(activity({ text: '<at>FlowTicket</at> ' })).title).toBe('');
    expect(teams.parseTeamsActivity(activity({ id: undefined }), Buffer.from('x')).messageId).toMatch(/^sha256-/);
    expect(teams.parseTeamsActivity(activity({ text: `<at>x</at> ${'a'.repeat(400)}` })).title).toHaveLength(255);
  });

  it('answers in the Teams message format, with a link only when the app address is known', () => {
    expect(teams.ticketCreatedReply({ ticketId: 'TICK-5', title: 'A *bold* [link]', appUrl: 'https://help.example.com/' })).toEqual({
      type: 'message', text: 'Ticket [**TICK-5**](https://help.example.com/tickets/TICK-5) created: A \\*bold\\* \\[link\\]'
    });
    expect(teams.ticketCreatedReply({ ticketId: 'TICK-5', title: 'x' }).text).toBe('Ticket **TICK-5** created: x');
  });
});

function fakeStore() {
  const messages = new Map();
  return {
    messages,
    reserveMessage: vi.fn(async ({ messageId, sender, channelId }) => (messages.has(messageId) ? false : (messages.set(messageId, { sender, channelId }), true))),
    finishMessage: vi.fn(async ({ messageId, ...rest }) => Object.assign(messages.get(messageId), rest)),
    releaseMessage: vi.fn(async ({ messageId }) => messages.delete(messageId)),
    findTicketForMessage: vi.fn(async (t, s, id) => messages.get(id)?.ticketId || null),
    countRecent: vi.fn(async ({ sender = null, channelId = null }) => [...messages.values()].filter((m) => (!sender || m.sender === sender) && (!channelId || m.channelId === channelId)).length),
    touchChannel: vi.fn(async () => {})
  };
}
const channel = { id: 'ch1', name: 'IT', tenant_id: TENANT, config: { default_creator_id: 'admin-1' } };
const signed = (a) => { const body = raw(a); return { rawBody: body, headers: { authorization: teams.signTeamsBody(body, SECURITY_TOKEN) } }; };

describe('processTeams', () => {
  const build = (extraEnv = {}) => {
    const store = fakeStore();
    const tickets = { upsertTicket: vi.fn(async () => ({ action: 'created', ticket: { id: 'TICK-42' } })) };
    const processor = createInboundProcessor({ store, ticketClient: tickets, env: { ...env, ...extraEnv }, now: () => NOW });
    return { store, tickets, processor };
  };
  const run = (processor, a, over = {}) => processor.processTeams({ channel, secrets: { security_token: SECURITY_TOKEN }, ...signed(a), ...over });

  it('creates a ticket (source teams, sender as requester) and replies with the reference', async () => {
    const { processor, tickets } = build();
    const out = await run(processor, activity());
    expect(out).toMatchObject({ outcome: 'created', ticketId: 'TICK-42' });
    expect(out.reply.text).toBe('Ticket [**TICK-42**](https://help.example.com/tickets/TICK-42) created: VPN is down');
    const payload = tickets.upsertTicket.mock.calls[0][0];
    expect(payload).toMatchObject({ tenantId: TENANT, title: 'VPN is down', source: 'teams', createdBy: 'admin-1', requester: { email: null, name: 'Dana Visitor' }, tags: ['teams'], external: { source: 'teams:ch1', id: 'msg-1' } });
    expect(payload.description).toContain('Since 9:00 for the whole office');
    expect(payload.description).toContain('Created from Microsoft Teams by Dana Visitor (team IT Ops, channel General)');
  });

  it('uses the sender e-mail when Teams provides one', async () => {
    const { processor, tickets } = build();
    await run(processor, activity({ id: 'm2', from: { name: 'Olivia', email: 'olivia@corp.io' } }));
    expect(tickets.upsertTicket.mock.calls[0][0].requester).toEqual({ email: 'olivia@corp.io', name: 'Olivia' });
  });

  it('answers a retry with the same ticket and creates nothing twice', async () => {
    const { processor, tickets } = build();
    await run(processor, activity());
    const again = await run(processor, activity());
    expect(again.outcome).toBe('duplicate');
    expect(again.reply.text).toContain('TICK-42');
    expect(tickets.upsertTicket).toHaveBeenCalledTimes(1);
  });

  it('rejects wrong signatures and stale messages before doing anything', async () => {
    const { processor, tickets, store } = build();
    const bad = await processor.processTeams({ channel, secrets: { security_token: SECURITY_TOKEN }, rawBody: raw(activity()), headers: { authorization: 'HMAC AAAA' } });
    expect(bad.outcome).toBe('unauthorized');
    const stale = await run(processor, activity({ timestamp: '2026-06-01T08:00:00Z' }));
    expect(stale).toMatchObject({ outcome: 'unauthorized', reason: expect.stringMatching(/older than 5 minutes/) });
    const noToken = await run(processor, activity(), { secrets: {} });
    expect(noToken.outcome).toBe('unauthorized');
    expect(tickets.upsertTicket).not.toHaveBeenCalled();
    expect(store.reserveMessage).not.toHaveBeenCalled();
    expect(store.touchChannel).toHaveBeenCalledWith('ch1', expect.objectContaining({ error: expect.any(String) }));
  });

  it('shows help for an empty message and ignores other events', async () => {
    const { processor, tickets } = build();
    expect((await run(processor, activity({ id: 'e', text: '<at>FlowTicket</at> ' }))).outcome).toBe('help');
    expect((await run(processor, activity({ id: 'f', type: 'conversationUpdate' }))).outcome).toBe('ignored');
    expect(tickets.upsertTicket).not.toHaveBeenCalled();
  });

  it('rate limits per channel and per person', async () => {
    const { processor, tickets } = build({ INBOUND_TEAMS_PER_MINUTE: '2', INBOUND_TEAMS_PER_SENDER_PER_HOUR: '5' });
    await run(processor, activity({ id: 'a' }));
    await run(processor, activity({ id: 'b' }));
    const third = await run(processor, activity({ id: 'c' }));
    expect(third.outcome).toBe('rate_limited');
    expect(third.reply.text).toMatch(/wait a minute/);
    expect(tickets.upsertTicket).toHaveBeenCalledTimes(2);
  });

  it('labels a setup test and answers plainly when the ticket service refuses', async () => {
    const { processor, tickets } = build();
    await run(processor, activity({ id: 't' }), { test: true });
    expect(tickets.upsertTicket.mock.calls[0][0]).toMatchObject({ title: '[Test] VPN is down', tags: ['teams', 'test'] });
    const { TicketClientError } = await import('../../microservices/integration-engine/lib/inbound/ticket-client.js');
    tickets.upsertTicket.mockRejectedValueOnce(new TicketClientError('plan limit', { status: 429, code: 'LIMIT_REACHED', retryable: false }));
    const out = await run(processor, activity({ id: 'u' }));
    expect(out.outcome).toBe('failed');
    expect(out.reply.text).toMatch(/cannot take new tickets/);
  });
});

describe('HTTP receiver and admin routes', () => {
  const TOKEN = 'M'.repeat(32);
  const build = ({ authenticate, requireAdmin } = {}) => {
    const store = {
      findByToken: vi.fn(async (token, type) => (token === TOKEN && type === 'teams' ? channel : null)),
      decrypt: vi.fn(() => ({ security_token: SECURITY_TOKEN })),
      createChannel: vi.fn(async ({ secrets }) => ({ row: { id: 'new1', channel_type: 'teams', name: 'IT', config: {}, is_active: true }, token: TOKEN, secrets: { token: TOKEN, ...secrets } })),
      getChannel: vi.fn(async () => ({ id: 'ch1', channel_type: 'teams', config: {} })),
      updateChannel: vi.fn(async () => ({ row: { id: 'ch1', channel_type: 'teams', name: 'IT', config: {}, is_active: true }, secrets: { token: TOKEN, security_token: SECURITY_TOKEN } })),
      listChannels: vi.fn(async () => [])
    };
    const processor = { processTeams: vi.fn(async ({ rawBody, headers }) => (headers.authorization ? { outcome: 'created', reply: { type: 'message', text: `ok ${rawBody.length}` } } : { outcome: 'unauthorized', reason: 'missing' })) };
    const audit = vi.fn(async () => {});
    const pass = (req, res, next) => next();
    const asAdmin = (req, res, next) => { req.user = { id: 'admin-1', tenantId: TENANT, role: 'tenant_admin' }; next(); };
    const { publicRouter, adminRouter } = createInboundRoutes({ store, processor, ticketClient: {}, env, authenticate: authenticate || asAdmin, requireAdmin: requireAdmin || pass, requireEncryption: pass, audit });
    const app = express();
    app.use(publicRouter);
    app.use(express.json());
    app.use(adminRouter);
    return { app, store, processor, audit };
  };

  it('hands the exact bytes to the processor, answers the Teams message with 200 and refuses unsigned requests with 401', async () => {
    const { app, processor } = build();
    const body = JSON.stringify(activity());
    const ok = await request(app).post(`/api/inbound/teams/${TOKEN}`).set('Content-Type', 'application/json').set('Authorization', 'HMAC x').send(body);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ type: 'message', text: `ok ${Buffer.byteLength(body)}` });
    expect(Buffer.isBuffer(processor.processTeams.mock.calls[0][0].rawBody)).toBe(true);
    expect((await request(app).post(`/api/inbound/teams/${TOKEN}`).set('Content-Type', 'application/json').send(body)).status).toBe(401);
    expect((await request(app).post(`/api/inbound/teams/${'X'.repeat(32)}`).send(body)).status).toBe(404);
  });

  it('turns an unreachable ticket service into a readable reply, never an error page', async () => {
    const { app, processor } = build();
    const { TicketClientError } = await import('../../microservices/integration-engine/lib/inbound/ticket-client.js');
    processor.processTeams.mockRejectedValueOnce(new TicketClientError('down', { status: 503, code: 'UPSTREAM_UNREACHABLE', retryable: true }));
    const res = await request(app).post(`/api/inbound/teams/${TOKEN}`).set('Authorization', 'HMAC x').send('{}');
    expect(res.status).toBe(200);
    expect(res.body.text).toMatch(/temporarily unavailable/);
  });

  it('only tenant admins create and change Teams webhooks (the integration engine admin guard)', async () => {
    const deny = (req, res) => res.status(403).json({ success: false, error: 'Admin access required' });
    const locked = build({ requireAdmin: deny });
    expect((await request(locked.app).post('/api/v2/inbound-channels/teams').send({ name: 'IT' })).status).toBe(403);
    expect((await request(locked.app).put('/api/v2/inbound-channels/10000000-0000-0000-0000-000000000009').send({ securityToken: SECURITY_TOKEN })).status).toBe(403);
    expect(locked.store.createChannel).not.toHaveBeenCalled();
    const unauth = build({ authenticate: (req, res) => res.status(401).json({ success: false }) });
    expect((await request(unauth.app).post('/api/v2/inbound-channels/teams').send({ name: 'IT' })).status).toBe(401);
  });

  it('creates a channel without exposing the token, validates the pasted token and audits names only', async () => {
    const { app, store, audit } = build();
    const created = await request(app).post('/api/v2/inbound-channels/teams').send({ name: 'IT help', securityToken: SECURITY_TOKEN });
    expect(created.status).toBe(201);
    expect(created.body.channel).toMatchObject({ type: 'teams', securityTokenSet: true });
    expect(JSON.stringify(created.body)).not.toContain(SECURITY_TOKEN);
    expect(store.createChannel.mock.calls[0][0].secrets).toEqual({ security_token: SECURITY_TOKEN });
    expect(audit).toHaveBeenCalledWith(expect.anything(), 'inbound_teams_created', 'inbound_channel', expect.objectContaining({ name: 'IT help', securityTokenSet: true }));
    expect(JSON.stringify(audit.mock.calls.map((c) => c.slice(1)))).not.toContain(SECURITY_TOKEN);

    expect((await request(app).post('/api/v2/inbound-channels/teams').send({})).status).toBe(400);
    expect((await request(app).post('/api/v2/inbound-channels/teams').send({ name: 'x', securityToken: 'nope' })).status).toBe(400);

    const id = '10000000-0000-0000-0000-000000000009';
    const put = await request(app).put(`/api/v2/inbound-channels/${id}`).send({ securityToken: SECURITY_TOKEN });
    expect(put.status).toBe(200);
    expect(store.updateChannel.mock.calls[0][2].secrets).toEqual({ security_token: SECURITY_TOKEN });
    expect(JSON.stringify(audit.mock.calls.map((c) => c.slice(1)))).not.toContain(SECURITY_TOKEN);
    expect((await request(app).put(`/api/v2/inbound-channels/${id}`).send({ securityToken: 'nope' })).status).toBe(400);
  });
});

describe('storage, description and overview', () => {
  it('seals the security token with the tenant bound in and never describes it', () => {
    const sealed = sealSecrets({ token: 't', security_token: SECURITY_TOKEN }, TENANT, env);
    expect(sealed).not.toContain(SECURITY_TOKEN);
    expect(openSecrets(sealed, TENANT, env).security_token).toBe(SECURITY_TOKEN);
    expect(() => openSecrets(sealed, '20000000-0000-0000-0000-000000000002', env)).toThrow();
    const view = describeChannel({ id: 'c', channel_type: 'teams', name: 'IT', is_active: true, config: {} }, { token: 'abc', security_token: SECURITY_TOKEN }, env);
    expect(view).toMatchObject({ type: 'teams', securityTokenSet: true, paths: { teams: '/api/inbound/teams/abc' } });
    expect(JSON.stringify(view)).not.toContain(SECURITY_TOKEN);
  });

  it('shows Microsoft Teams in Connect your systems: off, needs attention, ready', () => {
    const counts = {};
    const teamsOf = (channels) => buildMethods({ channels, counts, slack: {}, env }).find((m) => m.id === 'teams');
    expect(teamsOf([]).status).toBe('off');
    expect(teamsOf([{ type: 'teams', isActive: true, securityTokenSet: false }])).toMatchObject({ status: 'partial', detail: expect.stringMatching(/security token/) });
    expect(teamsOf([{ type: 'teams', isActive: false, securityTokenSet: true }]).status).toBe('partial');
    expect(teamsOf([{ type: 'teams', isActive: true, securityTokenSet: true }]).status).toBe('ready');
  });
});
