import { describe, it, expect, vi } from 'vitest';
import { providers, ProviderError, buildTeamsAdaptiveCard, toAdf, summarizeCredentials } from '../../microservices/integration-engine/lib/providers.js';
import { encryptCredentials, decryptCredentials, EncryptionNotConfiguredError } from '../../microservices/integration-engine/lib/credentials.js';
import { createContext } from '../../microservices/integration-engine/lib/http.js';

const mockCtx = (response = { status: 200, data: {} }) => ({
  request: vi.fn().mockResolvedValue(response),
  userUrlRequest: vi.fn().mockResolvedValue(response),
  assertUrl: vi.fn().mockResolvedValue(undefined)
});

describe('credential encryption', () => {
  const env = { INTEGRATION_ENCRYPTION_KEY: 'a'.repeat(64) };

  it('round-trips and uses a fresh IV each time', () => {
    const a = encryptCredentials({ token: 'xoxb-secret' }, env);
    const b = encryptCredentials({ token: 'xoxb-secret' }, env);
    expect(a).not.toEqual(b);
    expect(a).not.toContain('xoxb-secret');
    expect(decryptCredentials(a, env)).toEqual({ token: 'xoxb-secret' });
  });

  it('detects tampering and wrong keys', () => {
    const blob = encryptCredentials({ k: 'v' }, env);
    const tampered = blob.slice(0, -2) + (blob.endsWith('00') ? '11' : '00');
    expect(() => decryptCredentials(tampered, env)).toThrow();
    expect(() => decryptCredentials(blob, { INTEGRATION_ENCRYPTION_KEY: 'b'.repeat(64) })).toThrow();
  });

  it('refuses to run without a key instead of inventing one', () => {
    expect(() => encryptCredentials({}, {})).toThrow(EncryptionNotConfiguredError);
  });

  it('accepts passphrases', () => {
    const e = { INTEGRATION_ENCRYPTION_KEY: 'correct horse battery staple' };
    expect(decryptCredentials(encryptCredentials({ a: 1 }, e), e)).toEqual({ a: 1 });
  });
});

describe('slack', () => {
  it('test() calls auth.test with a bearer token and surfaces ok:false as an error', async () => {
    const ctx = mockCtx({ status: 200, data: { ok: true, team: 'Acme', user: 'ticketbot' } });
    const out = await providers.slack.test(ctx, { token: 'xoxb-1' });
    expect(out.message).toContain('Acme');
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toBe('https://slack.com/api/auth.test');
    expect(call.headers.Authorization).toBe('Bearer xoxb-1');

    const bad = mockCtx({ status: 200, data: { ok: false, error: 'invalid_auth' } });
    await expect(providers.slack.test(bad, { token: 'xoxb-1' })).rejects.toThrow(/invalid_auth/);
  });

  it('sendMessage posts to chat.postMessage with the default channel', async () => {
    const ctx = mockCtx({ status: 200, data: { ok: true, ts: '1' } });
    await providers.slack.operations.sendMessage(ctx, { token: 'xoxb-1', channel: '#support' }, { message: 'hi' });
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toBe('https://slack.com/api/chat.postMessage');
    expect(call.data).toEqual({ channel: '#support', text: 'hi' });
  });

  it('validate() rejects non-bot tokens', () => {
    expect(() => providers.slack.validate({ token: 'abc', channel: '#x' })).toThrow(ProviderError);
    expect(() => providers.slack.validate({ token: 'xoxb-1', channel: '#x' })).not.toThrow();
  });
});

describe('teams', () => {
  it('builds an Adaptive Card message envelope (not the retired MessageCard)', () => {
    const card = buildTeamsAdaptiveCard({ title: 'T', message: 'M', facts: [{ name: 'Priority', value: 'High' }], actions: [{ title: 'Open', url: 'https://x.test/t/1' }] });
    expect(card.type).toBe('message');
    expect(card.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive');
    expect(card.attachments[0].content.type).toBe('AdaptiveCard');
    expect(card.attachments[0].content.body.map((b) => b.type)).toEqual(['TextBlock', 'TextBlock', 'FactSet']);
    expect(card.attachments[0].content.actions[0].type).toBe('Action.OpenUrl');
    expect(JSON.stringify(card)).not.toContain('MessageCard');
  });

  it('validate() only accepts Microsoft webhook hosts and runs the SSRF check', async () => {
    const ctx = mockCtx();
    await expect(providers.teams.validate({ webhook_url: 'https://evil.example.com/hook' }, ctx)).rejects.toThrow(/Teams/);
    await providers.teams.validate({ webhook_url: 'https://prod-1.westus.logic.azure.com:443/workflows/abc' }, ctx);
    expect(ctx.assertUrl).toHaveBeenCalled();
  });

  it('sends through the SSRF-guarded request path', async () => {
    const ctx = mockCtx({ status: 202, data: '' });
    await providers.teams.operations.sendMessage(ctx, { webhook_url: 'https://x.logic.azure.com/w' }, { message: 'hello' });
    expect(ctx.userUrlRequest).toHaveBeenCalledTimes(1);
    expect(ctx.request).not.toHaveBeenCalled();
  });
});

describe('github', () => {
  it('test() hits the repo endpoint with current API headers', async () => {
    const ctx = mockCtx({ status: 200, data: { full_name: 'acme/app', private: true } });
    const out = await providers.github.test(ctx, { token: 'ghp_x', owner: 'acme', repo: 'app' });
    expect(out.message).toContain('acme/app');
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toBe('https://api.github.com/repos/acme/app');
    expect(call.headers.Authorization).toBe('Bearer ghp_x');
    expect(call.headers['X-GitHub-Api-Version']).toBe('2022-11-28');
    expect(call.headers['User-Agent']).toBeTruthy();
  });

  it('uses the guarded path for a custom (GitHub Enterprise) base URL', async () => {
    const ctx = mockCtx({ status: 200, data: { full_name: 'a/b' } });
    await providers.github.test(ctx, { token: 't', owner: 'a', repo: 'b', api_base_url: 'https://ghe.example.com/api/v3/' });
    expect(ctx.userUrlRequest.mock.calls[0][0].url).toBe('https://ghe.example.com/api/v3/repos/a/b');
  });

  it('rejects owner/repo values that could alter the request path', () => {
    expect(() => providers.github.validate({ token: 't', owner: '../admin', repo: 'x' })).toThrow(ProviderError);
    expect(() => providers.github.validate({ token: 't', owner: 'a', repo: 'x/y' })).toThrow(ProviderError);
  });

  it('createIssue posts title/body/labels', async () => {
    const ctx = mockCtx({ status: 201, data: { number: 5 } });
    await providers.github.operations.createIssue(ctx, { token: 't', owner: 'a', repo: 'b' }, { title: 'Bug', description: 'broken', labels: ['bug'] });
    const call = ctx.request.mock.calls[0][0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://api.github.com/repos/a/b/issues');
    expect(call.data).toMatchObject({ title: 'Bug', body: 'broken', labels: ['bug'] });
  });
});

describe('jira', () => {
  const creds = { domain: 'acme', email: 'me@acme.com', api_token: 'tok' };

  it('test() calls /myself with Basic auth', async () => {
    const ctx = mockCtx({ status: 200, data: { displayName: 'Me', accountId: '1' } });
    await providers.jira.test(ctx, creds);
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toBe('https://acme.atlassian.net/rest/api/3/myself');
    expect(call.headers.Authorization).toBe(`Basic ${Buffer.from('me@acme.com:tok').toString('base64')}`);
  });

  it('createIssue sends ADF and omits empty optional fields', async () => {
    const ctx = mockCtx({ status: 201, data: { key: 'ACME-1' } });
    await providers.jira.operations.createIssue(ctx, creds, { project: 'ACME', title: 'T', description: 'line1\n\nline2' });
    const { fields } = ctx.request.mock.calls[0][0].data;
    expect(fields.description.content).toHaveLength(2);
    expect(fields).not.toHaveProperty('priority');
    expect(toAdf('a').type).toBe('doc');
  });

  it('only accepts a bare site name so the host cannot be redirected', () => {
    expect(() => providers.jira.validate({ ...creds, domain: 'evil.com/x' })).toThrow(ProviderError);
    expect(() => providers.jira.validate({ ...creds, domain: 'acme.atlassian.net' })).toThrow(ProviderError);
    expect(() => providers.jira.validate(creds)).not.toThrow();
  });
});

describe('twilio', () => {
  const creds = { account_sid: 'AC' + 'a'.repeat(32), auth_token: 'tok', from_number: '+15550001111' };

  it('test() fetches the account resource', async () => {
    const ctx = mockCtx({ status: 200, data: { friendly_name: 'Main', status: 'active' } });
    const out = await providers.twilio.test(ctx, creds);
    expect(ctx.request.mock.calls[0][0].url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${creds.account_sid}.json`);
    expect(out.message).toContain('active');
  });

  it('sendSMS posts a form body and validates E.164', async () => {
    const ctx = mockCtx({ status: 201, data: { sid: 'SM1' } });
    await providers.twilio.operations.sendSMS(ctx, creds, { to: '+15552223333', message: 'hi' });
    const call = ctx.request.mock.calls[0][0];
    expect(call.url).toMatch(/Messages\.json$/);
    expect(new URLSearchParams(call.data).get('To')).toBe('+15552223333');
    await expect(providers.twilio.operations.sendSMS(ctx, creds, { to: '5552223333', message: 'hi' })).rejects.toThrow(/E\.164/);
  });
});

describe('sendgrid', () => {
  const creds = { api_key: 'SG.x', from_email: 'support@acme.com' };

  it('test() requires the mail.send scope', async () => {
    const ok = mockCtx({ status: 200, data: { scopes: ['mail.send', 'alerts.read'] } });
    await expect(providers.sendgrid.test(ok, creds)).resolves.toBeTruthy();
    expect(ok.request.mock.calls[0][0].url).toBe('https://api.sendgrid.com/v3/scopes');
    const noSend = mockCtx({ status: 200, data: { scopes: ['alerts.read'] } });
    await expect(providers.sendgrid.test(noSend, creds)).rejects.toThrow(/mail\.send/);
  });

  it('sendEmail builds a v3 payload with text before html', async () => {
    const ctx = mockCtx({ status: 202, data: '' });
    await providers.sendgrid.operations.sendEmail(ctx, creds, { to: 'a@b.co', subject: 'S', text: 't', html: '<p>h</p>' });
    const body = ctx.request.mock.calls[0][0].data;
    expect(body.personalizations[0].to).toEqual([{ email: 'a@b.co' }]);
    expect(body.from.email).toBe('support@acme.com');
    expect(body.content.map((c) => c.type)).toEqual(['text/plain', 'text/html']);
    await expect(providers.sendgrid.operations.sendEmail(ctx, creds, { to: 'nope', subject: 'S', text: 't' })).rejects.toThrow(/valid email/);
  });
});

describe('zapier', () => {
  it('only accepts https://hooks.zapier.com URLs', async () => {
    const ctx = mockCtx();
    await expect(providers.zapier.validate({ webhook_url: 'https://169.254.169.254/hooks/catch/1' }, ctx)).rejects.toThrow(/hooks\.zapier\.com/);
    await expect(providers.zapier.validate({ webhook_url: 'https://hooks.zapier.com/hooks/catch/1/abc/' }, ctx)).resolves.toBeUndefined();
  });
});

describe('summarizeCredentials', () => {
  it('never exposes secret values, only their names', () => {
    const s = summarizeCredentials(providers.slack, { token: 'xoxb-secret', channel: '#x' });
    expect(s).toEqual({ config: { channel: '#x' }, secretFields: ['token'] });
    expect(JSON.stringify(s)).not.toContain('xoxb-secret');
  });
});

describe('http context', () => {
  const axiosErr = (status, extra = {}) => Object.assign(new Error('boom'), { response: status ? { status, data: { error: 'nope' }, headers: {} } : undefined, ...extra });

  it('retries 429 and then succeeds, without leaking request headers in errors', async () => {
    const axiosImpl = { request: vi.fn().mockRejectedValueOnce(axiosErr(429)).mockResolvedValueOnce({ status: 200, data: { ok: true } }) };
    const ctx = createContext({ axiosImpl, sleep: async () => {}, maxRetries: 2 });
    const res = await ctx.request({ method: 'POST', url: 'https://slack.com/api/x', headers: { Authorization: 'Bearer SECRET' } });
    expect(res.status).toBe(200);
    expect(axiosImpl.request).toHaveBeenCalledTimes(2);
  });

  it('does not retry a POST on 503 (could duplicate the message) and maps errors to ProviderError', async () => {
    const axiosImpl = { request: vi.fn().mockRejectedValue(axiosErr(503)) };
    const ctx = createContext({ axiosImpl, sleep: async () => {}, maxRetries: 2 });
    const err = await ctx.request({ method: 'POST', url: 'https://slack.com/api/x', headers: { Authorization: 'Bearer SECRET' } }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toContain('503');
    expect(err.message).not.toContain('SECRET');
    expect(axiosImpl.request).toHaveBeenCalledTimes(1);
  });

  it('retries a GET on 503 up to the limit', async () => {
    const axiosImpl = { request: vi.fn().mockRejectedValue(axiosErr(503)) };
    const ctx = createContext({ axiosImpl, sleep: async () => {}, maxRetries: 2 });
    await expect(ctx.request({ method: 'GET', url: 'https://api.github.com/x' })).rejects.toThrow(ProviderError);
    expect(axiosImpl.request).toHaveBeenCalledTimes(3);
  });

  it('blocks user-supplied URLs that point at internal addresses before any request is made', async () => {
    const axiosImpl = { request: vi.fn() };
    const ctx = createContext({ axiosImpl });
    await expect(ctx.userUrlRequest({ method: 'POST', url: 'https://169.254.169.254/latest/meta-data', data: {} })).rejects.toThrow(/not allowed/);
    expect(axiosImpl.request).not.toHaveBeenCalled();
  });

  it('applies a timeout and disables redirects', async () => {
    const axiosImpl = { request: vi.fn().mockResolvedValue({ status: 200, data: {} }) };
    const ctx = createContext({ axiosImpl, timeoutMs: 1234 });
    await ctx.request({ method: 'GET', url: 'https://api.github.com/x' });
    expect(axiosImpl.request.mock.calls[0][0]).toMatchObject({ timeout: 1234, maxRedirects: 0 });
  });
});

describe('slack getHistory (used by the workflow action archive_channel)', () => {
  it('returns plain messages oldest first for a channel id', async () => {
    const ctx = mockCtx({ status: 200, data: { ok: true, messages: [{ type: 'message', user: 'U2', text: 'second', ts: '2' }, { type: 'message', subtype: 'channel_join', text: 'joined', ts: '1.5' }, { type: 'message', user: 'U1', text: 'first', ts: '1' }] } });
    const out = await providers.slack.operations.getHistory(ctx, { token: 'xoxb-1', channel: '#support' }, { channel: 'C0123456789', limit: 50 });
    expect(ctx.request.mock.calls[0][0].url).toBe('https://slack.com/api/conversations.history');
    expect(ctx.request.mock.calls[0][0].params).toMatchObject({ channel: 'C0123456789', limit: 50 });
    expect(out.data.messages.map((m) => m.text)).toEqual(['first', 'second']);
  });

  it('needs a bot token', async () => {
    await expect(providers.slack.operations.getHistory(mockCtx(), { webhook_url: 'https://hooks.slack.com/services/x' }, { channel: 'C0123456789' })).rejects.toThrow(/bot token/);
  });
});
