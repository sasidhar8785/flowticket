import { describe, it, expect, vi } from 'vitest';
import crypto from 'node:crypto';
import WebhookService from '../../microservices/notification-service/services/webhookService.js';
import EmailService from '../../microservices/notification-service/services/emailService.js';
import { verifyWebhookSignature, signWebhookBody, verifySlackSignature } from '../../shared/webhook-signature.js';
import { buildSlackBlocks, escapeSlack } from '../../shared/chat-payloads.js';

const okResponse = { status: 200, statusText: 'OK', headers: {}, data: 'ok' };

describe('WebhookService outbound delivery', () => {
  it('blocks internal and metadata destinations without making a request', async () => {
    const http = vi.fn();
    const svc = new WebhookService({ http });
    for (const url of ['https://169.254.169.254/latest/meta-data/', 'https://127.0.0.1:8080/x', 'https://localhost/x', 'http://example.com/x']) {
      const res = await svc.sendWebhook({ url, payload: { a: 1 } });
      expect(res.success).toBe(false);
    }
    expect(http).not.toHaveBeenCalled();
    const res = await svc.sendWebhook({ url: 'https://10.0.0.5/x', payload: {} });
    expect(res.blocked).toBe(true);
  });

  it('signs the exact body with timestamp and per-webhook secret, and cannot be overridden by caller headers', async () => {
    const http = vi.fn().mockResolvedValue(okResponse);
    const svc = new WebhookService({ http });
    await svc.sendWebhook({
      url: 'https://8.8.8.8/hook',
      payload: { hello: 'world' },
      secret: 'shhh',
      headers: { 'X-Webhook-Signature': 'forged', Host: 'evil.test', 'X-Custom': 'kept' }
    });
    const config = http.mock.calls[0][0];
    expect(config.maxRedirects).toBe(0);
    expect(config.timeout).toBeGreaterThan(0);
    expect(config.headers['X-Custom']).toBe('kept');
    expect(config.headers.Host).toBeUndefined();
    expect(config.headers['X-Webhook-Signature']).not.toBe('forged');
    // receiver-side verification over the raw body succeeds; a tampered body fails
    const ok = verifyWebhookSignature({ rawBody: config.data, signature: config.headers['X-Webhook-Signature'], timestamp: config.headers['X-Webhook-Timestamp'], secret: 'shhh' });
    expect(ok.valid).toBe(true);
    const bad = verifyWebhookSignature({ rawBody: config.data + ' ', signature: config.headers['X-Webhook-Signature'], timestamp: config.headers['X-Webhook-Timestamp'], secret: 'shhh' });
    expect(bad.valid).toBe(false);
  });

  it('does not sign when no secret is configured', async () => {
    delete process.env.WEBHOOK_SECRET;
    const http = vi.fn().mockResolvedValue(okResponse);
    await new WebhookService({ http }).sendWebhook({ url: 'https://8.8.8.8/hook', payload: {} });
    expect(http.mock.calls[0][0].headers['X-Webhook-Signature']).toBeUndefined();
  });

  it('formats for Slack (Block Kit) and Teams (Adaptive Card) based on the destination host', async () => {
    const svc = new WebhookService({ http: vi.fn() });
    expect(svc.detectFormat('https://hooks.slack.com/services/T/B/x')).toBe('slack');
    expect(svc.detectFormat('https://prod-12.westus.logic.azure.com/workflows/abc')).toBe('teams');
    expect(svc.detectFormat('https://discord.com/api/webhooks/1/x')).toBe('discord');
    expect(svc.detectFormat('https://example.com/hook')).toBe('generic');

    const slackPayload = buildSlackBlocks({ title: 'T <!channel>', message: 'm', url: 'https://x.test/t/1' });
    expect(JSON.stringify(slackPayload)).not.toContain('<!channel>');
    expect(slackPayload.attachments[0].blocks.at(-1).type).toBe('actions');
    expect(escapeSlack('<a>&')).toBe('&lt;a&gt;&amp;');
  });

  it('does not retry permanent 4xx failures or SSRF blocks', async () => {
    const err = Object.assign(new Error('Request failed with status code 404'), { response: { status: 404, headers: {}, data: 'nope' } });
    const http = vi.fn().mockRejectedValue(err);
    const svc = new WebhookService({ http });
    svc.maxRetries = 3;
    const res = await svc.sendWebhookWithRetry({ url: 'https://8.8.8.8/hook', payload: {} });
    expect(res.success).toBe(false);
    expect(http).toHaveBeenCalledTimes(1);
  });
});

describe('webhook signature helpers', () => {
  it('rejects stale timestamps (replay) and wrong secrets', () => {
    const body = '{"a":1}';
    const old = Math.floor(Date.now() / 1000) - 3600;
    const { signature } = signWebhookBody(body, 's', old);
    expect(verifyWebhookSignature({ rawBody: body, signature, timestamp: old, secret: 's' }).reason).toMatch(/tolerance/);
    const fresh = signWebhookBody(body, 's');
    expect(verifyWebhookSignature({ rawBody: body, ...fresh, secret: 'other' }).valid).toBe(false);
    expect(verifyWebhookSignature({ rawBody: body, signature: fresh.signature, timestamp: fresh.timestamp, secret: 's' }).valid).toBe(true);
  });

  it('verifies Slack v0 signatures', () => {
    const secret = 'slack-signing-secret';
    const ts = String(Math.floor(Date.now() / 1000));
    const body = 'token=x&text=hi';
    const sig = `v0=${crypto.createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')}`;
    expect(verifySlackSignature({ rawBody: body, signature: sig, timestamp: ts, signingSecret: secret }).valid).toBe(true);
    expect(verifySlackSignature({ rawBody: body + 'x', signature: sig, timestamp: ts, signingSecret: secret }).valid).toBe(false);
    expect(verifySlackSignature({ rawBody: body, signature: sig, timestamp: ts, signingSecret: '' }).valid).toBe(false);
  });
});

describe('EmailService', () => {
  const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

  it('starts with nothing configured and reports it instead of faking a send', async () => {
    const warn = quiet();
    const svc = new EmailService({});
    expect(svc.configured).toBe(false);
    const sent = await svc.sendEmail({ to: 'a@b.co', subject: 's', text: 't' });
    expect(sent).toMatchObject({ success: false, code: 'EMAIL_NOT_CONFIGURED' });
    const verified = await svc.verifyConfiguration();
    expect(verified).toMatchObject({ success: false, code: 'EMAIL_NOT_CONFIGURED' });
    warn.mockRestore();
  });

  it('SMTP: builds the transport from env and really calls verify()/sendMail()', async () => {
    const transport = { sendMail: vi.fn().mockResolvedValue({ messageId: '<abc@x>' }), verify: vi.fn().mockResolvedValue(true), options: { host: 'smtp.test', port: 465 } };
    const createTransport = vi.fn().mockReturnValue(transport);
    const svc = new EmailService(
      { SMTP_HOST: 'smtp.test', SMTP_PORT: '465', SMTP_USER: 'u@test.dev', SMTP_PASS: 'pw', EMAIL_FROM: 'support@test.dev' },
      { nodemailer: { createTransport } }
    );
    expect(createTransport.mock.calls[0][0]).toMatchObject({ host: 'smtp.test', port: 465, secure: true, auth: { user: 'u@test.dev', pass: 'pw' } });
    expect(createTransport.mock.calls[0][0].connectionTimeout).toBeGreaterThan(0);

    const res = await svc.sendEmail({ to: 'a@b.co', subject: 's', html: '<p>x</p>' });
    expect(res).toMatchObject({ success: true, provider: 'smtp', provider_message_id: '<abc@x>' });
    expect(transport.sendMail.mock.calls[0][0].from).toBe('Flow Ticket Verse <support@test.dev>');
    expect((await svc.verifyConfiguration()).success).toBe(true);

    transport.verify.mockRejectedValueOnce(new Error('Invalid login'));
    expect(await svc.verifyConfiguration()).toMatchObject({ success: false, error: 'Invalid login' });
  });

  it('SMTP: fails with a clear error when no sender address exists (no hardcoded company domain)', async () => {
    const transport = { sendMail: vi.fn(), verify: vi.fn(), options: {} };
    const svc = new EmailService({ SMTP_HOST: 'smtp.test' }, { nodemailer: { createTransport: () => transport } });
    const res = await svc.sendEmail({ to: 'a@b.co', subject: 's', text: 't' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/EMAIL_FROM/);
    expect(transport.sendMail).not.toHaveBeenCalled();
  });

  it('SendGrid: sends through the SDK, retries 429, and verifies the key via /v3/scopes', async () => {
    const sgMail = {
      setApiKey: vi.fn(),
      setTimeout: vi.fn(),
      send: vi.fn().mockRejectedValueOnce(Object.assign(new Error('Too Many Requests'), { code: 429 })).mockResolvedValueOnce([{ headers: { 'x-message-id': 'sg-1' } }]),
      client: { request: vi.fn().mockResolvedValue([{ body: { scopes: ['mail.send'] } }]) }
    };
    const svc = new EmailService({ SENDGRID_API_KEY: 'SG.key', EMAIL_FROM: 'support@test.dev' }, { sgMail });
    expect(sgMail.setApiKey).toHaveBeenCalledWith('SG.key');
    const res = await svc.sendEmail({ to: 'a@b.co', subject: 's', text: 't' });
    expect(res).toMatchObject({ success: true, provider: 'sendgrid', provider_message_id: 'sg-1' });
    expect(sgMail.send).toHaveBeenCalledTimes(2);
    expect(await svc.verifyConfiguration()).toEqual({ success: true, provider: 'sendgrid' });
    expect(sgMail.client.request.mock.calls[0][0].url).toBe('/v3/scopes');

    sgMail.client.request.mockResolvedValueOnce([{ body: { scopes: ['alerts.read'] } }]);
    expect((await svc.verifyConfiguration()).success).toBe(false);
  });

  it('SendGrid: surfaces API validation errors without leaking the raw response object', async () => {
    const sgMail = {
      setApiKey() {}, setTimeout() {},
      send: vi.fn().mockRejectedValue(Object.assign(new Error('Forbidden'), { code: 403, response: { body: { errors: [{ message: 'The from address does not match a verified Sender Identity' }] } } })),
      client: { request: vi.fn() }
    };
    const svc = new EmailService({ SENDGRID_API_KEY: 'SG.key', EMAIL_FROM: 'x@test.dev' }, { sgMail });
    const res = await svc.sendEmail({ to: 'a@b.co', subject: 's', text: 't' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Sender Identity/);
    expect(sgMail.send).toHaveBeenCalledTimes(1);
  });
});
