import { describe, it, expect, vi } from 'vitest';
import { buildTicketThreading } from '../../microservices/notification-service/services/emailThreading.js';
import EmailService from '../../microservices/notification-service/services/emailService.js';

describe('outbound ticket e-mail threading', () => {
  const db = (config) => ({ query: vi.fn(async () => ({ rows: config ? [{ config }] : [] })) });
  const env = { INBOUND_EMAIL_DOMAIN: 'in.example.com', EMAIL_FROM: 'Desk <desk@co.io>' };

  it('adds the ticket tag, Reply-To, thread headers and loop markers', async () => {
    const t = await buildTicketThreading({ db: db({ address_slug: 'in-abc' }), tenantId: 't1', ticketId: 'TICK-7', subject: 'Re: [#TICK-7] Printer', env });
    expect(t.subject).toBe('[#TICK-7] Re: Printer');
    expect(t.replyTo).toBe('in-abc@in.example.com');
    expect(t.headers['X-FlowTicket-Outbound']).toBe('1');
    expect(t.headers['Auto-Submitted']).toBe('auto-generated');
    expect(t.headers.References).toMatch(/^<ft\.TICK-7\.[0-9a-f-]{36}@in\.example\.com>$/);
    expect(t.messageId).toMatch(/^<ft\.TICK-7\.[0-9a-f-]{36}@in\.example\.com>$/);
  });
  it('still tags the subject without an inbound channel (no Reply-To) and skips non-ticket ids', async () => {
    const t = await buildTicketThreading({ db: db(null), tenantId: 't1', ticketId: 'TICK-7', subject: 'x', env });
    expect(t.subject).toBe('[#TICK-7] x');
    expect(t.replyTo).toBeUndefined();
    expect(await buildTicketThreading({ db: db(null), tenantId: 't1', ticketId: 'not a ticket', subject: 'x', env })).toBeNull();
  });
  it('tolerates the table not existing yet', async () => {
    const missing = { query: vi.fn(async () => { throw Object.assign(new Error('relation does not exist'), { code: '42P01' }); }) };
    expect((await buildTicketThreading({ db: missing, tenantId: 't', ticketId: 'TICK-1', subject: 's', env })).subject).toBe('[#TICK-1] s');
  });
});

describe('EmailService passes threading headers to the transport', () => {
  const threading = { subject: '[#TICK-7] x', replyTo: 'in-abc@in.example.com', headers: { References: '<r@x>', 'X-FlowTicket-Outbound': '1' }, messageId: '<ft.TICK-7.id@x>' };

  it('SMTP: replyTo, headers and messageId reach nodemailer', async () => {
    const sendMail = vi.fn(async () => ({ messageId: 'sent' }));
    const service = new EmailService({ SMTP_HOST: 'smtp.test', EMAIL_FROM: 'desk@co.io' }, { nodemailer: { createTransport: () => ({ sendMail }) } });
    const result = await service.sendEmail({ to: 'a@b.io', subject: threading.subject, html: '<p>x</p>', replyTo: threading.replyTo, headers: threading.headers, messageId: threading.messageId });
    expect(result.success).toBe(true);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ replyTo: threading.replyTo, headers: threading.headers, messageId: threading.messageId, subject: '[#TICK-7] x' });
  });

  it('SendGrid: replyTo and custom headers are sent (Message-ID is assigned by SendGrid)', async () => {
    const send = vi.fn(async () => [{ headers: { 'x-message-id': 'sg' } }]);
    const sgMail = { setApiKey() {}, setTimeout() {}, send };
    const service = new EmailService({ SENDGRID_API_KEY: 'SG.x', EMAIL_FROM: 'desk@co.io' }, { sgMail });
    await service.sendEmail({ to: 'a@b.io', subject: 's', text: 't', replyTo: threading.replyTo, headers: threading.headers, messageId: threading.messageId });
    expect(send.mock.calls[0][0]).toMatchObject({ replyTo: threading.replyTo, headers: threading.headers });
    expect(send.mock.calls[0][0].messageId).toBeUndefined();
  });
});
