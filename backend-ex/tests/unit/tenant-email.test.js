import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import { createTenantEmailStore, resolveSmtpTarget, EmailSettingsError, aadFor, validateEmailInput } from '../../shared/tenant-email.js';
import { open } from '../../shared/secret-box.js';
import EmailService from '../../microservices/notification-service/services/emailService.js';
import { createEmailSettingsRoutes } from '../../microservices/notification-service/lib/email-settings-routes.js';
import { deliverLink } from '../../shared/invitations.js';

const require = createRequire(import.meta.url);
const { createRouteGuard } = require('../../shared/route-rules.cjs');
const { effectiveRules } = require('../../shared/service-permissions.cjs');

const T1 = '10000000-0000-0000-0000-0000000000c1';
const T2 = '10000000-0000-0000-0000-0000000000c2';
const U1 = '20000000-0000-0000-0000-0000000000d1';
const ENV = { INTEGRATION_ENCRYPTION_KEY: 'b'.repeat(64) };
const PASS = 'smtp-pass-ULTRA-secret-42';
const SG = 'SG.tenant-sendgrid-key-0123456789';
const PUBLIC_IP = '93.184.216.34';
const smtpInput = (over = {}) => ({ provider: 'smtp', fromName: 'Acme Support', fromAddress: 'help@acme.example', replyTo: 'reply@acme.example', smtpHost: PUBLIC_IP, smtpPort: 587, smtpSecurity: 'starttls', smtpUser: 'mailer', smtpPassword: PASS, ...over });

function fakePool() {
  const rows = new Map();
  return {
    rows,
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT * FROM tenant_email_settings')) return { rows: rows.has(params[0]) ? [{ ...rows.get(params[0]) }] : [] };
      if (s.startsWith('INSERT INTO tenant_email_settings')) {
        const [tenant_id, provider, from_name, from_address, reply_to, smtp_host, smtp_port, smtp_security, smtp_user, secret_sealed, updated_by] = params;
        rows.set(tenant_id, { tenant_id, provider, from_name, from_address, reply_to, smtp_host, smtp_port, smtp_security, smtp_user, secret_sealed, updated_by, updated_at: new Date(), last_test_at: null, last_test_ok: null, last_test_error: null });
        return { rows: [] };
      }
      if (s.startsWith('DELETE FROM tenant_email_settings')) return { rows: [], rowCount: rows.delete(params[0]) ? 1 : 0 };
      if (s.startsWith('UPDATE tenant_email_settings SET last_test_at')) {
        Object.assign(rows.get(params[0]), { last_test_at: new Date(), last_test_ok: params[1], last_test_error: params[2] });
        return { rows: [] };
      }
      throw new Error(`unexpected SQL: ${s.slice(0, 80)}`);
    }
  };
}
const store = (env = {}) => { const pool = fakePool(); return { pool, store: createTenantEmailStore({ pool, env: { ...ENV, ...env }, log: { error() {}, warn() {} }, ttlMs: 0 }) }; };

describe('validation, sealing and SSRF for SMTP settings', () => {
  it('seals the password to the tenant, never returns it, and a copy in another tenant does not open', async () => {
    const { pool, store: s } = store();
    const { settings, audit } = await s.save(T1, U1, smtpInput());
    const sealed = pool.rows.get(T1).secret_sealed;
    expect(sealed).toMatch(/^v1:/);
    expect(sealed).not.toContain(PASS);
    expect(JSON.parse(open(sealed, aadFor(T1), ENV))).toEqual({ smtpPass: PASS });
    expect(() => open(sealed, aadFor(T2), ENV)).toThrow();
    expect(settings.smtp).toEqual({ host: PUBLIC_IP, port: 587, security: 'starttls', user: 'mailer', passwordSet: true });
    expect(JSON.stringify(settings)).not.toContain(PASS);
    expect(JSON.stringify(audit)).not.toContain(PASS);
    expect(audit.secretChanged).toBe(true);
    expect(JSON.stringify(await s.getSettings(T1))).not.toContain(PASS);
    expect((await s.resolve(T1)).smtp.pass).toBe(PASS);
  });

  it.each(['127.0.0.1', 'localhost', '10.1.2.3', '192.168.0.9', '169.254.169.254', '[::1]', 'intranet.local', 'bad host'])('refuses the SMTP host %s', async (host) => {
    const { store: s } = store();
    await expect(s.save(T1, U1, smtpInput({ smtpHost: host }))).rejects.toBeInstanceOf(EmailSettingsError);
  });

  it('allows private hosts only with EMAIL_ALLOW_PRIVATE_HOSTS=true (and then lets a password go unencrypted)', async () => {
    await expect(resolveSmtpTarget('127.0.0.1')).rejects.toThrow(/EMAIL_ALLOW_PRIVATE_HOSTS/);
    expect(await resolveSmtpTarget('127.0.0.1', { allowPrivate: true })).toEqual({ host: '127.0.0.1', address: '127.0.0.1' });
    const { store: s } = store({ EMAIL_ALLOW_PRIVATE_HOSTS: 'true' });
    expect((await s.save(T1, U1, smtpInput({ smtpHost: '127.0.0.1', smtpPort: 2525, smtpSecurity: 'none' }))).settings.smtp.host).toBe('127.0.0.1');
    const refused = store();
    await expect(refused.store.save(T1, U1, smtpInput({ smtpSecurity: 'none' }))).rejects.toThrow(/without encryption/);
  });

  it('validates the sender and ports', async () => {
    const { store: s } = store();
    await expect(s.save(T1, U1, smtpInput({ fromAddress: 'nope' }))).rejects.toThrow(/From address/);
    await expect(s.save(T1, U1, smtpInput({ fromAddress: 'a@b.co\r\nBcc: x@y.z' }))).rejects.toThrow(/From address/);
    await expect(s.save(T1, U1, smtpInput({ replyTo: 'bad' }))).rejects.toThrow(/Reply-To/);
    await expect(s.save(T1, U1, smtpInput({ fromName: 'Evil <x@y.z>' }))).rejects.toThrow(/From name/);
    await expect(s.save(T1, U1, smtpInput({ smtpPort: 70000 }))).rejects.toThrow(/port/);
    await expect(s.save(T1, U1, smtpInput({ provider: 'carrier-pigeon' }))).rejects.toThrow(/provider/);
    await expect(s.save(T1, U1, smtpInput({ smtpPassword: undefined }))).rejects.toThrow(/password/);
  });

  it('refuses to store secrets without an encryption key', async () => {
    const s = createTenantEmailStore({ pool: fakePool(), env: {} });
    await expect(s.save(T1, U1, smtpInput())).rejects.toMatchObject({ status: 503 });
  });

  it('keeps the password while the server stays the same, and discards it when the host or provider changes', async () => {
    const { pool, store: s } = store();
    await s.save(T1, U1, smtpInput());
    await s.save(T1, U1, { provider: 'smtp', fromAddress: 'new@acme.example' });
    expect(JSON.parse(open(pool.rows.get(T1).secret_sealed, aadFor(T1), ENV)).smtpPass).toBe(PASS);
    await expect(s.save(T1, U1, { provider: 'smtp', smtpHost: '93.184.216.35' })).rejects.toThrow(/password again/);
    await expect(s.save(T1, U1, { provider: 'sendgrid' })).rejects.toThrow(/SendGrid API key/);
    const { settings } = await s.save(T1, U1, { provider: 'sendgrid', sendgridKey: SG });
    expect(settings).toMatchObject({ provider: 'sendgrid', smtp: null, sendgrid: { keySet: true } });
    expect(JSON.stringify(settings)).not.toContain(SG);
    expect((await s.resolve(T1)).sendgridKey).toBe(SG);
  });

  it('removes the tenant configuration', async () => {
    const { store: s } = store();
    await s.save(T1, U1, smtpInput());
    await s.remove(T1);
    expect(await s.resolve(T1)).toBeNull();
    await expect(s.remove(T1)).rejects.toMatchObject({ status: 404 });
  });

  it('never throws away what validateEmailInput was given (pure)', async () => {
    const out = await validateEmailInput(smtpInput({ smtpHost: 'MAIL.EXAMPLE.TEST'.replace('MAIL.EXAMPLE.TEST', PUBLIC_IP) }), null, ENV);
    expect(out.secret).toEqual({ smtpPass: PASS });
  });
});

describe('EmailService resolution: tenant settings, then the server, then not configured', () => {
  const nm = () => { const sendMail = vi.fn(async () => ({ messageId: '<m1@x>' })); const createTransport = vi.fn(() => ({ sendMail, verify: vi.fn(async () => true), options: {} })); return { sendMail, createTransport, nodemailer: { createTransport } }; };
  const setup = async ({ serverEnv = {}, tenants = { [T1]: smtpInput() } } = {}) => {
    const { pool, store: s } = store();
    for (const [id, input] of Object.entries(tenants)) await s.save(id, U1, input);
    const tenantNm = nm();
    const serverNm = nm();
    const sgInstances = [];
    const sgMail = { setApiKey: vi.fn(), setTimeout: vi.fn(), send: vi.fn(), client: { request: vi.fn() }, MailService: class { constructor() { this.send = vi.fn(async () => [{ headers: { 'x-message-id': 'sg-1' } }]); this.setApiKey = vi.fn(); this.setTimeout = vi.fn(); sgInstances.push(this); } } };
    const svc = new EmailService({ NODE_ENV: 'test', ...serverEnv }, { tenantEmail: s, nodemailer: tenantNm.nodemailer, sgMail, resolveSmtpTarget: async (h) => ({ host: h, address: h }) });
    return { svc, tenantNm, sgMail, sgInstances, store: s, pool };
  };
  const mail = { to: 'person@example.test', subject: 'Hello', text: 'Body' };

  it("sends a tenant's mail through the tenant's server with its sender, and never touches the shared server", async () => {
    const { svc, tenantNm } = await setup({ serverEnv: { SMTP_HOST: 'shared.example.test', EMAIL_FROM: 'noreply@operator.example' } });
    const res = await svc.sendEmail({ ...mail, tenantId: T1 });
    expect(res).toMatchObject({ success: true, provider: 'smtp', source: 'tenant' });
    expect(tenantNm.createTransport).toHaveBeenCalledTimes(2); // shared transport at construction + the tenant's
    const opts = tenantNm.createTransport.mock.calls.find((c) => c[0].host === PUBLIC_IP)[0];
    expect(opts).toMatchObject({ port: 587, secure: false, requireTLS: true, auth: { user: 'mailer', pass: PASS } });
    const sent = tenantNm.sendMail.mock.calls[0][0];
    expect(sent).toMatchObject({ from: 'Acme Support <help@acme.example>', replyTo: 'reply@acme.example', to: mail.to });
  });

  it('mail of another tenant (or with no tenant) does not use the first tenant\'s settings', async () => {
    const { svc, tenantNm } = await setup({ serverEnv: { SMTP_HOST: 'shared.example.test', EMAIL_FROM: 'noreply@operator.example' } });
    const other = await svc.sendEmail({ ...mail, tenantId: T2 });
    expect(other).toMatchObject({ success: true, source: 'server' });
    expect(tenantNm.sendMail.mock.calls[0][0].from).toBe('Flow Ticket Verse <noreply@operator.example>');
    expect(tenantNm.createTransport.mock.calls.every((c) => c[0].auth?.pass !== PASS)).toBe(true);
    const anon = await svc.sendEmail({ ...mail });
    expect(anon.source).toBe('server');
  });

  it('answers "not configured" when neither the tenant nor the server has settings', async () => {
    const { svc } = await setup({ tenants: {} });
    expect(await svc.sendEmail({ ...mail, tenantId: T2 })).toMatchObject({ success: false, code: 'EMAIL_NOT_CONFIGURED' });
    expect(await svc.getStatusFor(T2)).toMatchObject({ source: 'none', configured: false });
  });

  it("a tenant's own settings work even when the server has none", async () => {
    const { svc } = await setup();
    expect(await svc.getStatusFor(T1)).toMatchObject({ source: 'tenant', configured: true, provider: 'smtp', from: 'Acme Support <help@acme.example>' });
    expect((await svc.sendEmail({ ...mail, tenantId: T1 })).success).toBe(true);
  });

  it('sends through a per-tenant SendGrid client, not the shared global key', async () => {
    const { svc, sgInstances, sgMail } = await setup({ tenants: { [T1]: { provider: 'sendgrid', fromAddress: 'help@acme.example', sendgridKey: SG } }, serverEnv: { SENDGRID_API_KEY: 'SG.server-wide-key-000000' } });
    const res = await svc.sendEmail({ ...mail, tenantId: T1 });
    expect(res).toMatchObject({ success: true, provider: 'sendgrid', source: 'tenant' });
    expect(sgInstances).toHaveLength(1);
    expect(sgInstances[0].setApiKey).toHaveBeenCalledWith(SG);
    expect(sgInstances[0].send.mock.calls[0][0]).toMatchObject({ from: 'help@acme.example', to: mail.to });
    expect(sgMail.send).not.toHaveBeenCalled();
    expect(sgMail.setApiKey).toHaveBeenCalledWith('SG.server-wide-key-000000'); // the shared key was only configured, never used for this mail
  });

  it('never puts the password in a delivery error', async () => {
    const { svc, tenantNm } = await setup();
    tenantNm.sendMail.mockRejectedValue(new Error(`Invalid login for mailer / ${PASS}`));
    const res = await svc.sendEmail({ ...mail, tenantId: T1 });
    expect(res.success).toBe(false);
    expect(JSON.stringify(res)).not.toContain(PASS);
    expect(res.error).toContain('[redacted]');
  });

  it('refuses to fall back to the shared server when the tenant\'s stored secret cannot be decrypted', async () => {
    const { svc, pool } = await setup({ serverEnv: { SMTP_HOST: 'shared.example.test', EMAIL_FROM: 'noreply@operator.example' } });
    pool.rows.get(T1).secret_sealed = 'v1:00:00:00';
    svc.tenantEmail.invalidate(T1);
    expect(await svc.sendEmail({ ...mail, tenantId: T1 })).toMatchObject({ success: false, code: 'EMAIL_SECRET_UNREADABLE' });
  });

  it('invitation mail carries the tenant id so it uses the tenant settings', async () => {
    const sendEmail = vi.fn(async () => ({ success: true }));
    await deliverLink({ mailer: { sendEmail }, message: { subject: 's', text: 't' }, to: 'a@b.co', link: 'https://x/y', tenantId: T1 });
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ tenantId: T1 }));
  });
});

describe('Settings > Email routes', () => {
  const build = async (role) => {
    const { pool, store: s } = store();
    const sent = [];
    const emailService = {
      tenantEmail: s,
      getStatus: () => ({ configured: false, provider: null, from: null }),
      getStatusFor: async (tenantId) => { const r = await s.resolve(tenantId); return r ? { source: 'tenant', configured: true, provider: r.provider, from: r.from.address } : { source: 'none', configured: false, provider: null, from: null }; },
      sendEmail: vi.fn(async (o) => { sent.push(o); return o.tenantId === T1 ? { success: true, provider: 'smtp', source: 'tenant', provider_message_id: '<abc@x>' } : { success: false, error: `Invalid login ${PASS}` }; })
    };
    const app = express();
    app.use(express.json());
    app.use(createRouteGuard({ authenticate: (req, res, next) => { req.user = { id: U1, tenantId: T1, role, email: 'admin@acme.example' }; next(); }, rules: effectiveRules('notification-service'), defaultLevel: 'admin' }));
    app.use(createEmailSettingsRoutes({ emailService, pool: { query: async () => ({ rows: [] }) }, rateLimit: () => (req, res, next) => next(), rateLimitUserKey: () => 'k', logger: { warn() {}, error() {} } }));
    return { app, sent, emailService };
  };
  const calls = [['get', '/api/email/settings'], ['put', '/api/email/settings'], ['delete', '/api/email/settings'], ['post', '/api/email/settings/test']];

  it.each(['viewer', 'customer', 'agent'])('answers 403 to a %s on every route', async (role) => {
    const { app } = await build(role);
    for (const [m, p] of calls) expect((await request(app)[m](p).send({})).status, `${m} ${p}`).toBe(403);
  });

  it('shows "Not set up", saves, tests with the real result to the admin\'s own address, and never returns a secret', async () => {
    const { app, sent } = await build('tenant_admin');
    const first = await request(app).get('/api/email/settings');
    expect(first.body.data.active).toMatchObject({ source: 'none', label: 'Not set up' });
    expect((await request(app).post('/api/email/settings/test')).body.data).toMatchObject({ ok: false, source: 'none' });

    const saved = await request(app).put('/api/email/settings').send(smtpInput());
    expect(saved.status).toBe(200);
    expect(saved.text).not.toContain(PASS);
    expect(saved.body.data.active).toMatchObject({ source: 'tenant', label: 'Using your server' });
    expect(saved.body.data.settings.smtp.passwordSet).toBe(true);

    const test = await request(app).post('/api/email/settings/test');
    expect(test.body.data).toMatchObject({ ok: true, source: 'tenant', to: 'admin@acme.example', provider: 'smtp' });
    expect(sent.at(-1)).toMatchObject({ tenantId: T1, to: 'admin@acme.example', transactional: true });
    expect((await request(app).get('/api/email/settings')).body.data.settings.lastTest).toMatchObject({ ok: true });

    expect((await request(app).put('/api/email/settings').send(smtpInput({ smtpHost: '127.0.0.1' }))).status).toBe(400);
    expect((await request(app).delete('/api/email/settings')).body.data.active.source).toBe('none');
  });
});
