import { describe, it, expect } from 'vitest';
import {
  parseRawHeaders, parseAddress, parseAddressList, parseMessageIds, normalizeSendGrid, normalizeMailgun, normalizePostmark,
  stripQuotedReply, htmlToText, cleanEmailBody, cleanSubject, classifyAutomatedMail, extractTicketRef, ticketRefFromMessageIds
} from '../../microservices/integration-engine/lib/inbound/email.js';
import { verifyMailgunSignature, signMailgun } from '../../microservices/integration-engine/lib/inbound/signatures.js';
import { subjectWithTicketRef, threadRootMessageId, buildOutboundMessageId, inboundAddress, messageIdDomain } from '../../shared/inbound-email.js';
import { mapWebhookPayload } from '../../microservices/integration-engine/lib/inbound/webhook-mapping.js';
import { parseSlackText } from '../../microservices/integration-engine/lib/inbound/processor.js';

describe('address and header parsing', () => {
  it('parses names, bare addresses and lists', () => {
    expect(parseAddress('Jane "JD" Doe <Jane.Doe@Example.COM>')).toEqual({ email: 'jane.doe@example.com', name: 'Jane "JD" Doe' });
    expect(parseAddress('bob@x.io')).toEqual({ email: 'bob@x.io', name: '' });
    expect(parseAddress('garbage')).toEqual({ email: '', name: '' });
    expect(parseAddressList('"Doe, Jane" <j@x.io>, b@y.io')).toEqual(['j@x.io', 'b@y.io']);
  });
  it('unfolds raw header blocks and joins repeated headers', () => {
    const h = parseRawHeaders('Subject: a very\r\n long subject\r\nReceived: one\r\nReceived: two\r\nMessage-ID: <abc@x>');
    expect(h.subject).toBe('a very long subject');
    expect(h.received).toBe('one\ntwo');
    expect(parseMessageIds(h['message-id'])).toEqual(['abc@x']);
  });
});

describe('provider normalizers', () => {
  it('SendGrid Inbound Parse', () => {
    const e = normalizeSendGrid(
      {
        headers: 'Message-ID: <sg1@mail.x>\nIn-Reply-To: <o1@x>\nReferences: <o0@x> <o1@x>\nAuto-Submitted: no',
        from: 'Jane <jane@acme.io>', to: 'support@in.example', subject: 'Hello', text: 'body', SPF: 'pass', dkim: '{@acme.io : pass}',
        'attachment-info': JSON.stringify({ attachment1: { filename: 'a.txt', type: 'text/plain' } })
      },
      [{ fieldname: 'attachment1', originalname: 'x', mimetype: 'text/plain', buffer: Buffer.from('hi') }]
    );
    expect(e).toMatchObject({ provider: 'sendgrid', messageId: 'sg1@mail.x', inReplyTo: ['o1@x'], references: ['o0@x', 'o1@x'], auth: 'pass' });
    expect(e.from.email).toBe('jane@acme.io');
    expect(e.attachments).toHaveLength(1);
    expect(e.attachments[0]).toMatchObject({ filename: 'a.txt', contentType: 'text/plain', size: 2 });
  });
  it('SendGrid: failing SPF/DKIM is reported as fail', () => {
    expect(normalizeSendGrid({ from: 'a@b.io', subject: 's', SPF: 'softfail', dkim: 'none', headers: '' }).auth).toBe('fail');
    expect(normalizeSendGrid({ from: 'a@b.io', subject: 's', headers: '' }).auth).toBe('unknown');
  });
  it('Mailgun route forward', () => {
    const e = normalizeMailgun({
      from: 'Bob <bob@mg.io>', recipient: 'support@in.example', subject: 'Hi', 'body-plain': 'text', 'body-html': '<p>h</p>',
      'message-headers': JSON.stringify([['Message-Id', '<mg1@x>'], ['In-Reply-To', '<o@x>'], ['X-Mailgun-Spf', 'Pass']])
    });
    expect(e).toMatchObject({ provider: 'mailgun', messageId: 'mg1@x', inReplyTo: ['o@x'], auth: 'pass', text: 'text' });
  });
  it('Postmark inbound JSON', () => {
    const e = normalizePostmark({
      FromFull: { Email: 'Pat@Pm.io', Name: 'Pat' }, ToFull: [{ Email: 'support@in.example' }], Subject: 'S', TextBody: 't', HtmlBody: '',
      Headers: [{ Name: 'Message-ID', Value: '<pm1@x>' }, { Name: 'Received-SPF', Value: 'Pass (ok)' }],
      Attachments: [{ Name: 'f.pdf', Content: Buffer.from('pdf').toString('base64'), ContentType: 'application/pdf' }]
    });
    expect(e).toMatchObject({ provider: 'postmark', messageId: 'pm1@x', auth: 'pass' });
    expect(e.from.email).toBe('pat@pm.io');
    expect(e.attachments[0].content.toString()).toBe('pdf');
  });
});

describe('Mailgun signature', () => {
  const key = 'k'.repeat(32);
  const now = 1_800_000_000_000;
  const timestamp = String(now / 1000);
  it('accepts a correct signature and rejects tampering, stale timestamps and a missing key', () => {
    const signature = signMailgun({ timestamp, token: 'tok', signingKey: key });
    expect(verifyMailgunSignature({ timestamp, token: 'tok', signature, signingKey: key, now })).toEqual({ valid: true });
    expect(verifyMailgunSignature({ timestamp, token: 'tok2', signature, signingKey: key, now }).valid).toBe(false);
    expect(verifyMailgunSignature({ timestamp, token: 'tok', signature, signingKey: key, now: now + 3600_000 }).reason).toMatch(/tolerance/);
    expect(verifyMailgunSignature({ timestamp, token: 'tok', signature, signingKey: '', now }).reason).toMatch(/not configured/);
  });
});

describe('quoted reply and signature stripping', () => {
  it('cuts at "On ... wrote:" (also wrapped over lines) and keeps the answer', () => {
    expect(stripQuotedReply('Thanks, fixed.\n\nOn Mon, 3 Mar 2025 at 10:00, Support Team\n<support@x.io> wrote:\n> was it broken?')).toBe('Thanks, fixed.');
  });
  it('cuts at Outlook header blocks and original-message separators', () => {
    expect(stripQuotedReply('Yes please.\n\n________________________________\nFrom: Support\nSent: Monday\nTo: Me\nSubject: Re: x\n\nold')).toBe('Yes please.');
    expect(stripQuotedReply('Done\n-----Original Message-----\nFrom: a\nold')).toBe('Done');
  });
  it('cuts trailing > quotes, the "-- " signature delimiter and mobile signatures', () => {
    expect(stripQuotedReply('Reply\n\n> old 1\n> old 2')).toBe('Reply');
    expect(stripQuotedReply('Body line\n-- \nJane\nAcme')).toBe('Body line');
    expect(stripQuotedReply('Will do\n\nSent from my iPhone')).toBe('Will do');
    expect(stripQuotedReply('Von: x\n\nhi')).toContain('hi');
  });
  it('keeps inline replies that interleave quotes and never returns an empty body', () => {
    expect(stripQuotedReply('> question\nanswer\n> more\nanswer 2')).toContain('answer 2');
    expect(stripQuotedReply('> only quoted text')).toBe('> only quoted text');
    expect(stripQuotedReply('')).toBe('');
  });
});

describe('html to text', () => {
  it('drops scripts/styles/markup, keeps links and structure, removes gmail quote blocks', () => {
    const html = '<html><head><style>p{}</style></head><body><script>alert(1)</script><p>Hi <b>there</b></p><ul><li>one</li><li>two</li></ul><a href="https://e.io/x">docs</a><div class="gmail_quote">On Mon X wrote:<blockquote>old</blockquote></div></body></html>';
    const text = htmlToText(html);
    expect(text).not.toMatch(/[<>]|alert|p\{\}/);
    expect(text).toContain('Hi there');
    expect(text).toContain('one\n');
    expect(text).toContain('docs (https://e.io/x)');
    expect(cleanEmailBody({ text: '', html })).not.toContain('old');
  });
  it('prefers the text part, caps very long bodies', () => {
    expect(cleanEmailBody({ text: 'plain', html: '<p>html</p>' })).toBe('plain');
    expect(cleanEmailBody({ text: 'x'.repeat(60_000), html: '' })).toMatch(/\[message truncated\]$/);
  });
});

describe('subjects and ticket references', () => {
  it('cleans reply prefixes and the ticket tag, extracts the reference', () => {
    expect(cleanSubject('RE: Fwd: AW: [#TICK-012] Printer  broken')).toBe('Printer broken');
    expect(cleanSubject('   ')).toBe('(no subject)');
    expect(cleanSubject('x'.repeat(500)).length).toBeLessThanOrEqual(200);
    expect(extractTicketRef('Re: [#tick-12] hi')).toBe('TICK-12');
    expect(extractTicketRef('no tag')).toBeNull();
  });
  it('round-trips outbound ids and the thread root', () => {
    const root = threadRootMessageId('t1', 'TICK-5', 'd.io');
    expect(ticketRefFromMessageIds(['x@y', root])).toBe('TICK-5');
    expect(threadRootMessageId('t1', 'TICK-5', 'd.io')).toBe(root);
    expect(threadRootMessageId('t2', 'TICK-5', 'd.io')).not.toBe(root);
    expect(ticketRefFromMessageIds([buildOutboundMessageId('TICK-9', 'd.io')])).toBe('TICK-9');
    expect(subjectWithTicketRef('Re: [#TICK-5] hi', 'TICK-5')).toBe('[#TICK-5] Re: hi');
  });
  it('derives the inbound address', () => {
    expect(inboundAddress({ address_slug: 'in-abc' }, { INBOUND_EMAIL_DOMAIN: 'In.Example.com' })).toBe('in-abc@in.example.com');
    expect(inboundAddress({ address_slug: 'in-abc', custom_address: 'Support@Acme.com' }, {})).toBe('support@acme.com');
    expect(inboundAddress({ address_slug: 'in-abc' }, {})).toBeNull();
    expect(messageIdDomain({ EMAIL_FROM: 'Helpdesk <help@acme.com>' })).toBe('acme.com');
  });
});

describe('loop and auto-reply protection', () => {
  const mail = (headers = {}, over = {}) => ({ from: { email: 'jane@acme.io' }, subject: 'Hi', headers, ...over });
  it.each([
    ['Auto-Submitted', { 'auto-submitted': 'auto-replied' }],
    ['Precedence', { precedence: 'bulk' }],
    ['X-Auto-Response-Suppress', { 'x-auto-response-suppress': 'All' }],
    ['mailing list', { 'list-id': '<l.x>' }],
    ['own outbound marker', { 'x-flowticket-outbound': '1' }],
    ['bounce report', { 'content-type': 'multipart/report; report-type=delivery-status' }],
    ['null return path', { 'return-path': '<>' }]
  ])('ignores %s', (_n, headers) => expect(classifyAutomatedMail(mail(headers)).ignore).toBe(true));
  it('ignores system senders, auto-reply subjects and our own addresses; accepts normal mail', () => {
    expect(classifyAutomatedMail(mail({}, { from: { email: 'mailer-daemon@x.io' } })).ignore).toBe(true);
    expect(classifyAutomatedMail(mail({}, { from: { email: 'noreply@x.io' } })).ignore).toBe(true);
    expect(classifyAutomatedMail(mail({}, { subject: 'Automatic reply: Hi' })).ignore).toBe(true);
    expect(classifyAutomatedMail(mail(), { ownAddresses: ['jane@acme.io'] }).ignore).toBe(true);
    expect(classifyAutomatedMail(mail({ 'auto-submitted': 'no' })).ignore).toBe(false);
  });
});

describe('webhook payload mapping', () => {
  it('maps aliases and validates', () => {
    const r = mapWebhookPayload({ summary: 'Disk full', body: 'details', priority: 'P1', external_id: 77, requester_email: 'A@B.io', tags: ['x', 'x', 'y'] });
    expect(r.ok).toBe(true);
    expect(r.fields).toMatchObject({ title: 'Disk full', description: 'details', priority: 'critical', external_id: '77', requester_email: 'a@b.io', tags: ['x', 'y'] });
  });
  it('reports every problem', () => {
    const r = mapWebhookPayload({ title: 'x'.repeat(300), priority: 'meh', status: 'done', requester_email: 'nope', tags: 'a', custom_fields: [] });
    expect(r.ok).toBe(false);
    expect(r.errors.length).toBe(6);
    expect(mapWebhookPayload([]).ok).toBe(false);
  });
});

describe('slack slash command text', () => {
  it('parses priority flag, title and description', () => {
    expect(parseSlackText('!urgent VPN down | all of EMEA')).toEqual({ title: 'VPN down', description: 'all of EMEA', priority: 'critical' });
    expect(parseSlackText('Just a title')).toEqual({ title: 'Just a title', description: '', priority: null });
    expect(parseSlackText('   ').title).toBe('');
  });
});
