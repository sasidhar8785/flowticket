import { describe, it, expect } from 'vitest';
import {
  TICKET_EVENTS,
  applyTenantChannels,
  buildInAppNotification,
  buildTicketEmail,
  commentToPlainText,
  filterChannelsByPreferences,
  planRecipients,
  resolveChannels,
} from '../../microservices/notification-service/services/ticketNotificationRules.js';
import { listEmailTemplates, renderEmailHtml } from '../../microservices/notification-service/services/emailRenderer.js';
import notificationHelper from '../../microservices/shared/notificationHelper.js';
import { verifyCsatToken } from '../../shared/csat.js';

const person = (id, role, extra = {}) => ({ userId: `u-${id}`, email: `${id}@example.test`, name: id[0].toUpperCase() + id.slice(1), role, ...extra });
const customer = person('casey', 'viewer');
const agent = person('alex', 'agent');
const otherAgent = person('blake', 'agent');
const admin = person('dana', 'tenant_admin');
const ids = (plan) => plan.map((r) => r.userId).sort();

describe('ticket notification matrix', () => {
  it('created: requester gets the acknowledgement (even as the actor) and the assignee gets the ticket', () => {
    const plan = planRecipients({ event: TICKET_EVENTS.CREATED, people: { requester: customer, assignee: agent }, actor: { userId: customer.userId } });
    expect(plan.map((r) => [r.userId, r.audience, r.variant])).toEqual([
      [customer.userId, 'requester', 'received'],
      [agent.userId, 'assignee', 'new_ticket'],
    ]);
  });

  it('created: an agent who opens a ticket for someone does not get a confirmation about their own action', () => {
    const plan = planRecipients({ event: TICKET_EVENTS.CREATED, people: { requester: agent, assignee: agent }, actor: { userId: agent.userId } });
    expect(plan).toEqual([]);
  });

  it('created by e-mail: an external requester (no account) is acknowledged by address', () => {
    const external = { userId: null, email: 'someone@outside.test', name: 'Someone', role: null };
    const plan = planRecipients({ event: TICKET_EVENTS.CREATED, people: { requester: external, assignee: agent }, actor: { userId: 'system' } });
    expect(plan.map((r) => r.email)).toEqual(['someone@outside.test', agent.email]);
  });

  it('assigned: only the new assignee, never the person who assigned', () => {
    expect(ids(planRecipients({ event: TICKET_EVENTS.ASSIGNED, people: { requester: customer, assignee: agent }, actor: { userId: admin.userId } }))).toEqual([agent.userId]);
    expect(planRecipients({ event: TICKET_EVENTS.ASSIGNED, people: { requester: customer, assignee: agent }, actor: { userId: agent.userId } })).toEqual([]);
    expect(planRecipients({ event: TICKET_EVENTS.ASSIGNED, people: { requester: customer, assignee: null }, actor: null })).toEqual([]);
  });

  it('public comment by an agent: requester, assignee, earlier public commenters and watchers; not the author', () => {
    const participants = [
      { ...otherAgent, publicComments: 2, internalComments: 0, watcher: false },
      { ...admin, publicComments: 0, internalComments: 0, watcher: true },
      { ...person('erin', 'agent'), publicComments: 0, internalComments: 1, watcher: false }, // only wrote internal notes
    ];
    const plan = planRecipients({
      event: TICKET_EVENTS.COMMENTED, people: { requester: customer, assignee: agent }, participants,
      actor: { userId: agent.userId }, comment: { is_internal: false },
    });
    expect(ids(plan)).toEqual([admin.userId, customer.userId, otherAgent.userId].sort());
  });

  it('public comment by the requester: assignee and participants, not the requester', () => {
    const plan = planRecipients({
      event: TICKET_EVENTS.COMMENTED, people: { requester: customer, assignee: agent },
      participants: [{ ...otherAgent, publicComments: 1, internalComments: 0, watcher: false }],
      actor: { userId: customer.userId }, comment: { is_internal: false },
    });
    expect(ids(plan)).toEqual([agent.userId, otherAgent.userId].sort());
  });

  it('internal note: assignee and other staff involved only; never the requester or any customer', () => {
    const watcherCustomer = { ...person('walt', 'viewer'), publicComments: 3, internalComments: 0, watcher: true };
    const plan = planRecipients({
      event: TICKET_EVENTS.COMMENTED, people: { requester: customer, assignee: agent },
      participants: [
        { ...otherAgent, publicComments: 0, internalComments: 2, watcher: false },
        { ...admin, publicComments: 0, internalComments: 0, watcher: false }, // involved in nothing: not told
        watcherCustomer,
        { ...customer, publicComments: 4, internalComments: 0, watcher: true },
      ],
      actor: { userId: admin.userId }, comment: { is_internal: true },
    });
    expect(ids(plan)).toEqual([agent.userId, otherAgent.userId].sort());
    expect(plan.every((r) => r.variant === 'internal')).toBe(true);
  });

  it('internal note: a staff-role requester is still excluded', () => {
    const staffRequester = person('rae', 'agent');
    const plan = planRecipients({
      event: TICKET_EVENTS.COMMENTED, people: { requester: staffRequester, assignee: agent },
      participants: [{ ...staffRequester, publicComments: 1, internalComments: 0, watcher: true }],
      actor: { userId: otherAgent.userId }, comment: { is_internal: true },
    });
    expect(ids(plan)).toEqual([agent.userId]);
  });

  it('status change: requester (specific copy for resolved / closed) and assignee, not the actor', () => {
    const base = { event: TICKET_EVENTS.STATUS_CHANGED, people: { requester: customer, assignee: agent }, previousStatus: 'open' };
    expect(planRecipients({ ...base, newStatus: 'resolved', actor: { userId: agent.userId } }).map((r) => [r.userId, r.variant]))
      .toEqual([[customer.userId, 'resolved']]);
    expect(planRecipients({ ...base, newStatus: 'closed', actor: { userId: admin.userId } }).map((r) => [r.userId, r.variant]))
      .toEqual([[customer.userId, 'closed'], [agent.userId, 'changed']]);
    expect(planRecipients({ ...base, newStatus: 'in_progress', actor: { userId: customer.userId } }).map((r) => r.userId)).toEqual([agent.userId]);
    expect(planRecipients({ ...base, newStatus: 'open', actor: null })).toEqual([]);
  });

  it('one person in several roles is notified once', () => {
    const plan = planRecipients({ event: TICKET_EVENTS.STATUS_CHANGED, people: { requester: agent, assignee: agent }, previousStatus: 'open', newStatus: 'closed', actor: { userId: admin.userId } });
    expect(plan).toHaveLength(1);
  });
});

describe('preference filtering', () => {
  it('defaults to everything on and only turns a channel off for an explicit false', () => {
    expect(resolveChannels(null, 'comment_added')).toEqual({ email: true, in_app: true });
    expect(resolveChannels({ notification_types: {} }, 'comment_added')).toEqual({ email: true, in_app: true });
  });

  it('per-event switches are independent', () => {
    const prefs = { email_enabled: true, in_app_enabled: true, notification_types: { comment_added: { email: false, in_app: true }, ticket_assigned: { email: true, in_app: false } } };
    expect(resolveChannels(prefs, 'comment_added')).toEqual({ email: false, in_app: true });
    expect(resolveChannels(prefs, 'ticket_assigned')).toEqual({ email: true, in_app: false });
    expect(resolveChannels(prefs, 'ticket_created')).toEqual({ email: true, in_app: true });
  });

  it('a channel switched off globally wins over per-event settings; JSON strings are accepted', () => {
    expect(resolveChannels({ email_enabled: false, notification_types: '{"comment_added":{"email":true}}' }, 'comment_added').email).toBe(false);
    expect(resolveChannels({ in_app_enabled: false }, 'ticket_created').in_app).toBe(false);
  });

  it('filters the generic POST /api/notifications channels the same way', () => {
    const prefs = { email_enabled: true, sms_enabled: false, in_app_enabled: true, notification_types: { ticket_assigned: { email: false } } };
    expect(filterChannelsByPreferences(['in_app', 'email', 'sms'], prefs, 'ticket_assigned')).toEqual(['in_app']);
    expect(filterChannelsByPreferences(['in_app', 'email'], null, 'ticket_assigned')).toEqual(['in_app', 'email']);
  });
});

describe('organization-wide channel switches', () => {
  it('turns a channel off for everybody and leaves unrestricted events alone', () => {
    const personal = { email: true, in_app: true };
    const tenantEvents = { ticket_created: { email: false, in_app: true } };
    expect(applyTenantChannels(personal, tenantEvents, 'ticket_created')).toEqual({ email: false, in_app: true });
    expect(applyTenantChannels(personal, tenantEvents, 'comment_added')).toEqual({ email: true, in_app: true });
    expect(applyTenantChannels({ email: false, in_app: true }, { ticket_created: { email: true } }, 'ticket_created')).toEqual({ email: false, in_app: true });
    expect(applyTenantChannels(personal, undefined, 'ticket_created')).toEqual(personal);
  });
});

describe('ticket e-mail content', () => {
  const ticket = { id: 'TICK-123', title: 'Printer <b>on fire</b>', description: 'It is smoking', status: 'open', priority: 'high', assignee_name: 'Alex' };
  const tenant = { name: 'Acme Support' };
  const mail = (overrides) => buildTicketEmail({ ticket, tenant, baseUrl: 'https://help.example.test', ...overrides });

  it('ships all templates', () => {
    for (const name of ['ticket-created', 'ticket-assigned', 'ticket-comment-added', 'ticket-status-updated', 'invitation', 'set-password', 'test-email']) {
      expect(listEmailTemplates()).toContain(name);
    }
  });

  it('puts the ticket reference in every subject so replies thread back', () => {
    const cases = [
      { event: TICKET_EVENTS.CREATED, recipient: { ...customer, audience: 'requester', variant: 'received' } },
      { event: TICKET_EVENTS.CREATED, recipient: { ...agent, audience: 'assignee', variant: 'new_ticket' } },
      { event: TICKET_EVENTS.ASSIGNED, recipient: { ...agent, audience: 'assignee', variant: 'assigned' } },
      { event: TICKET_EVENTS.COMMENTED, recipient: { ...customer, audience: 'requester', variant: 'public' }, comment: { content: 'Hello', author_name: 'Alex' } },
      { event: TICKET_EVENTS.COMMENTED, recipient: { ...agent, audience: 'participant', variant: 'internal' }, comment: { content: 'Note', is_internal: true } },
      { event: TICKET_EVENTS.STATUS_CHANGED, recipient: { ...customer, audience: 'requester', variant: 'resolved' }, previousStatus: 'open', newStatus: 'resolved' },
      { event: TICKET_EVENTS.STATUS_CHANGED, recipient: { ...customer, audience: 'requester', variant: 'closed' }, previousStatus: 'resolved', newStatus: 'closed' },
      { event: TICKET_EVENTS.STATUS_CHANGED, recipient: { ...agent, audience: 'assignee', variant: 'changed' }, previousStatus: 'open', newStatus: 'in_progress' },
    ];
    for (const c of cases) {
      const m = mail(c);
      expect(m.subject).toContain('[#TICK-123]');
      expect(m.text.length).toBeGreaterThan(20);
      expect(m.html).toContain('<!DOCTYPE html>');
    }
  });

  it('uses specific copy for resolved and closed tickets', () => {
    const resolved = mail({ event: TICKET_EVENTS.STATUS_CHANGED, recipient: { ...customer, audience: 'requester', variant: 'resolved' }, previousStatus: 'open', newStatus: 'resolved' });
    expect(resolved.subject).toMatch(/was resolved/);
    expect(resolved.intro).toMatch(/resolved/);
    const closed = mail({ event: TICKET_EVENTS.STATUS_CHANGED, recipient: { ...customer, audience: 'requester', variant: 'closed' }, previousStatus: 'resolved', newStatus: 'closed' });
    expect(closed.subject).toMatch(/was closed/);
    const changed = mail({ event: TICKET_EVENTS.STATUS_CHANGED, recipient: { ...agent, audience: 'assignee', variant: 'changed' }, actor: { name: 'Dana' }, previousStatus: 'open', newStatus: 'in_progress' });
    expect(changed.subject).toContain('In progress');
    expect(changed.intro).toBe('Dana changed the status from Open to In progress.');
  });

  it('escapes user supplied text in the HTML and never lets a title inject headers', () => {
    const m = mail({
      ticket: { ...ticket, title: 'Hello\r\nBcc: evil@example.test <script>alert(1)</script>' },
      event: TICKET_EVENTS.COMMENTED,
      recipient: { ...customer, audience: 'requester', variant: 'public' },
      comment: { content: '<img src=x onerror=alert(1)> hi & bye', author_name: '<i>Eve</i>' },
    });
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.html).not.toContain('<script>');
    expect(m.html).not.toContain('<img src=x');
    expect(m.html).not.toContain('<i>Eve</i>');
  });

  it('adds the reply hint only for public mail; an internal note never invites an e-mail reply', () => {
    const pub = mail({ event: TICKET_EVENTS.COMMENTED, recipient: { ...customer, audience: 'requester', variant: 'public' }, comment: { content: 'Hi' }, replyTo: 'support@in.example.test' });
    expect(pub.text).toContain('Reply to this email');
    const internal = mail({ event: TICKET_EVENTS.COMMENTED, recipient: { ...agent, audience: 'participant', variant: 'internal' }, comment: { content: 'Hi', is_internal: true }, replyTo: 'support@in.example.test' });
    expect(internal.text).not.toContain('Reply to this email');
    expect(internal.subject).toContain('Internal note');
  });

  it('gives external requesters no account link and account holders a ticket link', () => {
    const external = mail({ event: TICKET_EVENTS.CREATED, recipient: { userId: null, email: 'x@y.test', name: 'X', audience: 'requester', variant: 'received' } });
    expect(external.html).not.toContain('/tickets/');
    const member = mail({ event: TICKET_EVENTS.CREATED, recipient: { ...customer, audience: 'requester', variant: 'received' } });
    expect(member.html).toContain('https://help.example.test/tickets/TICK-123');
  });

  it('strips markup from comment bodies and truncates them', () => {
    expect(commentToPlainText('<p>One</p><p>Two &amp; three</p>')).toBe('One\nTwo & three');
    expect(commentToPlainText('x'.repeat(5000)).length).toBeLessThanOrEqual(1500);
  });

  describe('satisfaction survey (CSAT) in the resolved mail', () => {
    const TENANT = '11111111-1111-4111-8111-111111111111';
    const env = { NODE_ENV: 'test', CSAT_LINK_SECRET: 'c'.repeat(8) + 'Zq9!'.repeat(6) };
    const resolvedFor = (recipient, extra = {}) => buildTicketEmail({
      event: TICKET_EVENTS.STATUS_CHANGED, recipient, ticket, tenant, baseUrl: 'https://help.example.test', tenantId: TENANT, env,
      previousStatus: 'open', newStatus: 'resolved', ...extra,
    });

    it('adds three signed rating links for the requester only', () => {
      const m = resolvedFor({ ...customer, audience: 'requester', variant: 'resolved' });
      // Handlebars HTML-escapes attribute values (& and =); a mail client decodes them again.
      const decode = (v) => v.replace(/&amp;/g, '&').replace(/&#x3D;/g, '=');
      const links = [...m.html.matchAll(/href="(https:\/\/help\.example\.test\/csat\?[^"]+)"/g)].map((x) => decode(x[1]));
      expect(links).toHaveLength(3);
      const ratings = links.map((l) => new URL(l).searchParams.get('rating')).sort();
      expect(ratings).toEqual(['bad', 'good', 'neutral']);
      const verified = verifyCsatToken(new URL(links[0]).searchParams.get('token'), { env });
      expect(verified).toMatchObject({ ok: true, ticketId: 'TICK-123', tenantId: TENANT });
      expect(m.text).toContain('How did we do?');
      expect(m.text).toMatch(/Good: https:\/\/help\.example\.test\/csat\?token=/);
    });

    it('also reaches an external requester without an account', () => {
      const m = resolvedFor({ userId: null, email: 'x@y.test', name: 'X', audience: 'requester', variant: 'resolved' });
      expect(m.html).toMatch(/\/csat\?token(=|&#x3D;)/);
    });

    it('is never sent to agents, nor for other statuses', () => {
      expect(resolvedFor({ ...agent, audience: 'assignee', variant: 'changed' }).html).not.toContain('/csat');
      expect(resolvedFor({ ...customer, audience: 'requester', variant: 'closed' }, { newStatus: 'closed' }).html).not.toContain('/csat');
      expect(resolvedFor({ ...customer, audience: 'requester', variant: 'changed' }, { newStatus: 'in_progress' }).text).not.toContain('How did we do?');
      const created = buildTicketEmail({ event: TICKET_EVENTS.CREATED, recipient: { ...customer, audience: 'requester', variant: 'received' }, ticket, tenant, baseUrl: 'https://help.example.test', tenantId: TENANT, env });
      expect(created.html).not.toContain('/csat');
    });

    it('sends the resolved mail without a survey when it cannot be signed or has no public URL', () => {
      const recipient = { ...customer, audience: 'requester', variant: 'resolved' };
      expect(resolvedFor(recipient, { baseUrl: '' }).html).not.toContain('/csat');
      expect(resolvedFor(recipient, { tenantId: null, ticket: { ...ticket, tenant_id: undefined } }).html).not.toContain('/csat');
      const broken = resolvedFor(recipient, { env: { NODE_ENV: 'production' } }); // no usable secret in production
      expect(broken.html).not.toContain('/csat');
      expect(broken.subject).toContain('was resolved');
    });
  });

  it('renders the shared layout with the footer', () => {
    const html = renderEmailHtml('test-email', { subject: 'S', heading: 'H', intro: 'I', tenant: { name: 'Acme' } });
    expect(html).toContain('Sent by Acme using FlowTicket.');
  });

  it('builds in-app copy for the notification center', () => {
    const n = buildInAppNotification({ event: TICKET_EVENTS.STATUS_CHANGED, recipient: { variant: 'resolved' }, ticket, previousStatus: 'open', newStatus: 'resolved' });
    expect(n).toMatchObject({ notificationType: 'ticket_status_changed', actionUrl: '/tickets/TICK-123' });
    expect(n.title).toContain('TICK-123');
  });
});

describe('notificationHelper -> notification-service ticket events', () => {
  it('notifyTicketCommented posts one service-authenticated event with the actor and the internal flag', async () => {
    const calls = [];
    const realFetch = globalThis.fetch;
    process.env.SERVICE_KEY = 'k'.repeat(40);
    globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ success: true }) }; };
    try {
      await notificationHelper.notifyTicketCommented({
        ticket: { id: 'TICK-9', tenant_id: '11111111-1111-4111-8111-111111111111' },
        comment: { id: 5, content: 'hi', is_internal: true },
        actor: { id: 'u-1', name: 'Alex', email: 'alex@example.test' },
      });
    } finally {
      globalThis.fetch = realFetch;
    }
    // the same event also goes to the integration-engine (/internal/events, best effort); this test is about notification-service
    expect(calls.some((c) => /\/internal\/events$/.test(c.url))).toBe(true);
    const notified = calls.filter((c) => /\/api\/notifications\/ticket-event$/.test(c.url));
    expect(notified).toHaveLength(1);
    expect(notified[0].init.headers['X-Service-Key']).toBe('k'.repeat(40));
    expect(JSON.parse(notified[0].init.body)).toMatchObject({ event: 'commented', ticketId: 'TICK-9', commentId: 5, actorUserId: 'u-1', actorEmail: 'alex@example.test', comment: { is_internal: true } });
  });

  it('never throws into the caller when notification-service is down', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('ECONNREFUSED'); };
    try {
      await expect(notificationHelper.notifyTicketStatusChanged('11111111-1111-4111-8111-111111111111', { id: 'TICK-1' }, 'u', 'open', 'closed', { userId: 'a' })).resolves.toBeNull();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('emits the status event type the queue processor and UI expect', async () => {
    const bodies = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => { if (/\/api\/notifications\/ticket-event$/.test(url)) bodies.push(JSON.parse(init.body)); return { ok: true, json: async () => ({}) }; };
    try {
      await notificationHelper.notifyTicketStatusChanged('11111111-1111-4111-8111-111111111111', { id: 'TICK-1' }, 'u', 'open', 'resolved', { userId: 'a' });
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(bodies[0]).toMatchObject({ event: 'status_changed', previousStatus: 'open', actorUserId: 'a' });
  });
});
