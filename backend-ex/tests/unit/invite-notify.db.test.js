/**
 * Database backed tests for invitations (token lifecycle, accept flow, HTTP endpoints) and the ticket notification
 * matrix end to end (recipients, preferences, in-app rows, real SMTP delivery into a local sink).
 *
 * Skipped unless NOTIFY_TEST_DB names a THROWAWAY database that already has the migrations applied:
 *   DB_NAME=flowticket_notify_test npm run migrate
 *   set -a; . ./.env; set +a; NOTIFY_TEST_DB=flowticket_notify_test npx vitest run --config vitest.unit.config.js tests/unit/invite-notify.db.test.js
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import net from 'node:net';
import express from 'express';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import jsonwebtoken from 'jsonwebtoken';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import {
  acceptInvitation,
  deliverInvitation,
  deliverSetPassword,
  issueInvitation,
  issueSetPasswordToken,
  listPendingInvitations,
  lookupInvitation,
  reissueInvitation,
  revokeInvitation,
  sha256Hex,
} from '../../shared/invitations.js';
import { createInviteRouter } from '../../microservices/auth-service/invite-routes.js';
import EmailService from '../../microservices/notification-service/services/emailService.js';
import TicketNotificationService from '../../microservices/notification-service/services/ticketNotificationService.js';

const require = createRequire(import.meta.url);
const jwtConfig = require('../../shared/jwt-config.cjs');

const DB = process.env.NOTIFY_TEST_DB;
const suite = DB ? describe : describe.skip;

/** Minimal SMTP server that records every message (no TLS, no auth). */
function startSmtpSink() {
  const messages = [];
  const server = net.createServer((socket) => {
    let buffer = ''; let inData = false; let data = ''; let rcpt = []; let from = '';
    socket.write('220 sink ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) { data += buffer; buffer = buffer.slice(-4); data = data.slice(0, data.length - Math.min(4, buffer.length)); return; }
          data += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          messages.push({ from, rcpt, raw: data });
          data = ''; rcpt = [];
          socket.write('250 OK queued\r\n');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl); buffer = buffer.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') socket.write('250-sink\r\n250 8BITMIME\r\n');
        else if (cmd === 'MAIL') { from = line; socket.write('250 OK\r\n'); }
        else if (cmd === 'RCPT') { rcpt.push(line.replace(/^RCPT TO:\s*<?|>?\s*$/gi, '')); socket.write('250 OK\r\n'); }
        else if (cmd === 'DATA') { inData = true; socket.write('354 go\r\n'); }
        else if (cmd === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); return; }
        else socket.write('250 OK\r\n');
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ messages, port: server.address().port, close: () => new Promise((r) => server.close(r)) })));
}

/** Decodes quoted-printable / base64 bodies enough for substring assertions. */
const decoded = (raw) => raw
  .replace(/=\r\n/g, '')
  .replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
const header = (raw, name) => (new RegExp(`^${name}:\\s*(.+)$`, 'im').exec(raw.replace(/\r\n[ \t]+/g, ' ')) || [])[1];

suite('invitations and ticket notifications (database)', () => {
  let pool; let sink; let tenantId; let otherTenantId;
  const users = {};
  const uniq = crypto.randomBytes(4).toString('hex');
  const email = (name) => `${name}.${uniq}@example.test`;

  async function mkUser(name, role, tenant = tenantId, isActive = true) {
    const r = await pool.query(
      `INSERT INTO users (email, name, password_hash, is_active, email_verified) VALUES ($1, $2, 'x', $3, true) RETURNING id`,
      [email(name), name[0].toUpperCase() + name.slice(1), isActive]
    );
    await pool.query('INSERT INTO tenant_memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)', [tenant, r.rows[0].id, role]);
    users[name] = { id: r.rows[0].id, email: email(name) };
    return users[name];
  }

  beforeAll(async () => {
    pool = new pg.Pool({ host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5444), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: DB });
    sink = await startSmtpSink();
    tenantId = (await pool.query(`INSERT INTO tenants (name, domain) VALUES ('Acme Support', $1) RETURNING id`, [`acme-${uniq}.test`])).rows[0].id;
    otherTenantId = (await pool.query(`INSERT INTO tenants (name, domain) VALUES ('Other Co', $1) RETURNING id`, [`other-${uniq}.test`])).rows[0].id;
    await mkUser('dana', 'tenant_admin');
  });

  afterAll(async () => {
    await sink?.close();
    await pool?.end();
  });

  describe('invitation token lifecycle', () => {
    it('stores only the hash, is single use and consumed atomically', async () => {
      const { invitation, token } = await issueInvitation(pool, { tenantId, email: `New.Person.${uniq}@Example.test`, role: 'agent', invitedBy: users.dana.id });
      expect(invitation.email).toBe(`new.person.${uniq}@example.test`);
      expect(invitation).not.toHaveProperty('token_hash');
      const stored = await pool.query('SELECT token_hash FROM tenant_invitations WHERE id = $1', [invitation.id]);
      expect(stored.rows[0].token_hash).toBe(sha256Hex(token));
      expect(stored.rows[0].token_hash).not.toContain(token);
      expect(new Date(invitation.expires_at).getTime() - Date.now()).toBeGreaterThan(6.9 * 86400_000);
      expect(new Date(invitation.expires_at).getTime() - Date.now()).toBeLessThan(7.1 * 86400_000);

      const info = await lookupInvitation(pool, token);
      expect(info).toMatchObject({ tenant_name: 'Acme Support', role: 'agent', account_exists: false });
      expect(await lookupInvitation(pool, 'x'.repeat(43))).toBeNull();

      const passwordHash = await bcrypt.hash('Correct-horse-9', 10);
      const [a, b] = await Promise.all([
        acceptInvitation(pool, { token, name: 'New Person', passwordHash }),
        acceptInvitation(pool, { token, name: 'New Person', passwordHash }),
      ]);
      expect([a.ok, b.ok].sort()).toEqual([false, true]);
      const winner = a.ok ? a : b;
      expect(winner).toMatchObject({ createdAccount: true, role: 'agent', tenantId });
      const membership = await pool.query('SELECT role FROM tenant_memberships WHERE user_id = $1 AND tenant_id = $2', [winner.userId, tenantId]);
      expect(membership.rows.map((r) => r.role)).toEqual(['agent']);
      expect(await lookupInvitation(pool, token)).toBeNull();
      expect(await acceptInvitation(pool, { token, name: 'Again', passwordHash })).toEqual({ ok: false, code: 'INVALID' });
      const account = await pool.query('SELECT email_verified, is_active FROM users WHERE id = $1', [winner.userId]);
      expect(account.rows[0]).toEqual({ email_verified: true, is_active: true });
    });

    it('rejects expired and revoked invitations', async () => {
      const expired = await issueInvitation(pool, { tenantId, email: email('expired'), role: 'viewer', invitedBy: users.dana.id });
      await pool.query(`UPDATE tenant_invitations SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [expired.invitation.id]);
      expect(await lookupInvitation(pool, expired.token)).toBeNull();
      expect(await acceptInvitation(pool, { token: expired.token, name: 'E', passwordHash: 'h' })).toEqual({ ok: false, code: 'INVALID' });
      // an expired invitation is still listed (flagged) so it can be re-sent
      const listed = (await listPendingInvitations(pool, tenantId)).find((r) => r.id === expired.invitation.id);
      expect(listed.expired).toBe(true);
      expect(listed).not.toHaveProperty('token_hash');

      const revoked = await issueInvitation(pool, { tenantId, email: email('revoked'), role: 'viewer', invitedBy: users.dana.id });
      expect(await revokeInvitation(pool, { tenantId, invitationId: revoked.invitation.id })).toMatchObject({ email: email('revoked') });
      expect(await acceptInvitation(pool, { token: revoked.token, name: 'R', passwordHash: 'h' })).toEqual({ ok: false, code: 'INVALID' });
      expect(await revokeInvitation(pool, { tenantId, invitationId: revoked.invitation.id })).toBeNull(); // already revoked
      expect(await reissueInvitation(pool, { tenantId, invitationId: revoked.invitation.id })).toBeNull(); // cannot resurrect
      expect((await listPendingInvitations(pool, tenantId)).some((r) => r.id === revoked.invitation.id)).toBe(false);
    });

    it('cannot be revoked or re-sent across tenants', async () => {
      const inv = await issueInvitation(pool, { tenantId, email: email('crosstenant'), role: 'viewer', invitedBy: users.dana.id });
      expect(await revokeInvitation(pool, { tenantId: otherTenantId, invitationId: inv.invitation.id })).toBeNull();
      expect(await reissueInvitation(pool, { tenantId: otherTenantId, invitationId: inv.invitation.id })).toBeNull();
      expect(await lookupInvitation(pool, inv.token)).not.toBeNull();
    });

    it('re-send replaces the token: the old link stops working, the new one works and gets a fresh 7 days', async () => {
      const first = await issueInvitation(pool, { tenantId, email: email('resend'), role: 'agent', invitedBy: users.dana.id });
      await pool.query(`UPDATE tenant_invitations SET expires_at = NOW() + INTERVAL '1 hour' WHERE id = $1`, [first.invitation.id]);
      const again = await reissueInvitation(pool, { tenantId, invitationId: first.invitation.id });
      expect(again.token).not.toBe(first.token);
      expect(await lookupInvitation(pool, first.token)).toBeNull();
      expect(await lookupInvitation(pool, again.token)).not.toBeNull();
      expect(new Date(again.invitation.expires_at).getTime() - Date.now()).toBeGreaterThan(6.9 * 86400_000);
      // inviting the same address again also rotates the token and takes the new role
      const second = await issueInvitation(pool, { tenantId, email: email('resend').toUpperCase(), role: 'viewer', invitedBy: users.dana.id });
      expect(second.invitation.id).toBe(first.invitation.id);
      expect(second.invitation.role).toBe('viewer');
      expect(await lookupInvitation(pool, again.token)).toBeNull();
    });

    it('existing account: needs that account signed in, otherwise the token is NOT consumed', async () => {
      const casey = await mkUser('casey-existing', 'viewer', otherTenantId);
      const mallory = await mkUser('mallory', 'viewer', otherTenantId);
      const inv = await issueInvitation(pool, { tenantId, email: casey.email, role: 'agent', invitedBy: users.dana.id });
      expect(await lookupInvitation(pool, inv.token)).toMatchObject({ account_exists: true });

      expect(await acceptInvitation(pool, { token: inv.token })).toEqual({ ok: false, code: 'SIGN_IN_REQUIRED' });
      expect(await acceptInvitation(pool, { token: inv.token, signedInUserId: mallory.id })).toEqual({ ok: false, code: 'SIGN_IN_REQUIRED' });
      expect(await lookupInvitation(pool, inv.token)).not.toBeNull(); // still usable

      const ok = await acceptInvitation(pool, { token: inv.token, signedInUserId: casey.id });
      expect(ok).toMatchObject({ ok: true, createdAccount: false, role: 'agent', tenantId });
      const role = await pool.query('SELECT role FROM tenant_memberships WHERE user_id = $1 AND tenant_id = $2', [casey.id, tenantId]);
      expect(role.rows[0].role).toBe('agent');
      const other = await pool.query('SELECT role FROM tenant_memberships WHERE user_id = $1 AND tenant_id = $2', [casey.id, otherTenantId]);
      expect(other.rows[0].role).toBe('viewer'); // the other membership is untouched
    });

    it('delivery: link is handed back only when the e-mail did not go out, and is not logged outside development', async () => {
      const inv = await issueInvitation(pool, { tenantId, email: email('delivery'), role: 'agent', invitedBy: users.dana.id });
      const log = { warn: vi.fn(), log: vi.fn(), error: vi.fn() };
      const env = { APP_URL: 'https://help.example.test/', NODE_ENV: 'production' };

      const sent = await deliverInvitation({ db: pool, env, log, invitation: inv.invitation, token: inv.token, tenantName: 'Acme Support', inviterName: 'Dana', mailer: { sendEmail: async () => ({ success: true }) } });
      expect(sent).toEqual({ status: 'sent' });
      expect((await pool.query('SELECT send_count, last_sent_at FROM tenant_invitations WHERE id = $1', [inv.invitation.id])).rows[0].send_count).toBe(1);

      const unconfigured = await deliverInvitation({ db: pool, env, log, invitation: inv.invitation, token: inv.token, tenantName: 'Acme Support', inviterName: 'Dana', mailer: { sendEmail: async () => ({ success: false, code: 'EMAIL_NOT_CONFIGURED' }) } });
      expect(unconfigured.status).toBe('email_not_configured');
      expect(unconfigured.link).toBe(`https://help.example.test/accept-invite#token=${inv.token}`);
      expect(log.warn).not.toHaveBeenCalled();
      expect(JSON.stringify([...log.warn.mock.calls, ...log.log.mock.calls, ...log.error.mock.calls])).not.toContain(inv.token);

      const failed = await deliverInvitation({ db: pool, env, log, invitation: inv.invitation, token: inv.token, tenantName: 'Acme Support', inviterName: 'Dana', mailer: { sendEmail: async () => ({ success: false, error: 'boom' }) } });
      expect(failed.status).toBe('send_failed');
      expect(failed.link).toContain('#token=');

      const noBase = await deliverInvitation({ db: pool, env: { NODE_ENV: 'production' }, log, invitation: inv.invitation, token: inv.token, tenantName: 'Acme', inviterName: 'Dana', mailer: { sendEmail: async () => ({ success: true }) } });
      expect(noBase.status).toBe('link_unavailable');
      expect(noBase.link).toBeUndefined();
    });

    it('delivers a real invitation e-mail through SMTP with tenant, inviter, role and the fragment link', async () => {
      const smtpEmail = new EmailService({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(sink.port), EMAIL_FROM: 'helpdesk@example.test', NODE_ENV: 'test' });
      const inv = await issueInvitation(pool, { tenantId, email: email('smtp-invitee'), role: 'tenant_admin', invitedBy: users.dana.id });
      const before = sink.messages.length;
      const outcome = await deliverInvitation({ db: pool, env: { APP_URL: 'https://help.example.test' }, invitation: inv.invitation, token: inv.token, tenantName: 'Acme Support', inviterName: 'Dana', mailer: smtpEmail });
      expect(outcome).toEqual({ status: 'sent' });
      const msg = sink.messages[before];
      const body = decoded(msg.raw);
      expect(header(msg.raw, 'Subject')).toContain('Dana invited you to join Acme Support');
      expect(body).toContain(`https://help.example.test/accept-invite#token=${inv.token}`);
      expect(body).toContain('an administrator');
      expect(msg.rcpt.join(' ')).toContain(email('smtp-invitee'));
    });

    it('set-password link for admin created accounts is hashed, single use and 7 days', async () => {
      const u = await mkUser('setpw', 'agent');
      const { token, expiresAt } = await issueSetPasswordToken(pool, { userId: u.id });
      expect(new Date(expiresAt).getTime() - Date.now()).toBeGreaterThan(6.9 * 86400_000);
      const row = await pool.query('SELECT token_hash, used_at FROM auth_password_resets WHERE user_id = $1 AND used_at IS NULL', [u.id]);
      expect(row.rows).toHaveLength(1);
      expect(row.rows[0].token_hash).toBe(sha256Hex(token));
      const out = await deliverSetPassword({ db: pool, env: { APP_URL: 'https://help.example.test' }, user: { id: u.id, name: 'Setpw', email: u.email }, tenantName: 'Acme', mailer: { sendEmail: async () => ({ success: false, code: 'EMAIL_NOT_CONFIGURED' }) } });
      expect(out.status).toBe('email_not_configured');
      expect(out.link).toMatch(/^https:\/\/help\.example\.test\/reset-password#token=/);
      // issuing a new link retired the earlier one
      expect((await pool.query('SELECT 1 FROM auth_password_resets WHERE token_hash = $1 AND used_at IS NULL', [sha256Hex(token)])).rows).toHaveLength(0);
    });
  });

  describe('public accept endpoints', () => {
    let server; let base;
    beforeAll(async () => {
      const app = express();
      app.use(express.json());
      app.use(createInviteRouter({ pool, jwt: jsonwebtoken, bcrypt, jwtConfig, env: { NODE_ENV: 'test', BCRYPT_ROUNDS: '10', INVITE_INFO_MAX_PER_IP: '1000', INVITE_ACCEPT_MAX_PER_IP: '1000' }, log: { log() {}, error() {}, warn() {} } }));
      await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
      base = `http://127.0.0.1:${server.address().port}`;
    });
    afterAll(() => new Promise((r) => server.close(r)));
    const post = async (path, body, headers = {}) => {
      const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };

    it('info returns the minimum and answers every bad token the same way', async () => {
      const inv = await issueInvitation(pool, { tenantId, email: email('http-info'), role: 'viewer', invitedBy: users.dana.id });
      const ok = await post('/invite/info', { token: inv.token });
      expect(ok.status).toBe(200);
      expect(Object.keys(ok.body.data).sort()).toEqual(['account_exists', 'email', 'expires_at', 'role', 'tenant_name']);
      const bad = await post('/invite/info', { token: 'nope' });
      const unknown = await post('/invite/info', { token: 'a'.repeat(43) });
      expect(bad.status).toBe(404);
      expect(unknown).toEqual(bad);
    });

    it('new person: weak password does not burn the link; a good one creates the account and membership with the invited role', async () => {
      const inv = await issueInvitation(pool, { tenantId, email: email('http-new'), role: 'agent', invitedBy: users.dana.id });
      expect((await post('/invite/accept', { token: inv.token, name: 'Nia', password: 'short' })).status).toBe(400);
      expect((await post('/invite/accept', { token: inv.token, password: 'Correct-horse-9' })).body.code).toBe('NAME_REQUIRED');
      expect(await lookupInvitation(pool, inv.token)).not.toBeNull();

      const done = await post('/invite/accept', { token: inv.token, name: 'Nia', password: 'Correct-horse-9' });
      expect(done.status).toBe(201);
      expect(done.body.data).toMatchObject({ created_account: true, role: 'agent', tenant_name: 'Acme Support' });
      expect(done.body).not.toHaveProperty('data.accessToken');
      const row = await pool.query(`SELECT u.password_hash, tm.role FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id AND tm.tenant_id = $2 WHERE lower(u.email) = $1`, [email('http-new'), tenantId]);
      expect(row.rows[0].role).toBe('agent');
      expect(await bcrypt.compare('Correct-horse-9', row.rows[0].password_hash)).toBe(true);
      expect((await post('/invite/accept', { token: inv.token, name: 'Nia', password: 'Correct-horse-9' })).status).toBe(400); // single use
    });

    it('existing account: 401 SIGN_IN_REQUIRED without a session, success with their own access token, not with someone else’s', async () => {
      const casey = await mkUser('http-existing', 'viewer', otherTenantId);
      const mallory = await mkUser('http-mallory', 'viewer', otherTenantId);
      const inv = await issueInvitation(pool, { tenantId, email: casey.email, role: 'viewer', invitedBy: users.dana.id });
      const sign = (u) => jsonwebtoken.sign({ userId: u.id, email: u.email, role: 'viewer', tenantId: otherTenantId, jti: crypto.randomUUID() }, jwtConfig.getJwtSecret({ NODE_ENV: 'test' }), { algorithm: 'HS256', expiresIn: '5m' });

      const anon = await post('/invite/accept', { token: inv.token });
      expect(anon.status).toBe(401);
      expect(anon.body.code).toBe('SIGN_IN_REQUIRED');
      const wrong = await post('/invite/accept', { token: inv.token }, { Authorization: `Bearer ${sign(mallory)}` });
      expect(wrong.status).toBe(401);
      expect(await lookupInvitation(pool, inv.token)).not.toBeNull();
      const ok = await post('/invite/accept', { token: inv.token }, { Authorization: `Bearer ${sign(casey)}` });
      expect(ok.status).toBe(200);
      expect(ok.body.data.created_account).toBe(false);
    });
  });

  describe('ticket notification delivery', () => {
    let service; let ticketId; let smtp;
    const sent = (from) => sink.messages.slice(from);
    const recipients = (msgs) => msgs.flatMap((m) => m.rcpt).map((r) => r.toLowerCase()).sort();
    const inApp = async (userName) => (await pool.query(`SELECT notification_type, title FROM in_app_notifications WHERE user_id = $1 AND source_entity_id = $2 ORDER BY created_at`, [users[userName].id, ticketId])).rows;

    beforeAll(async () => {
      await mkUser('casey', 'viewer');
      await mkUser('alex', 'agent');
      await mkUser('blake', 'agent');
      ticketId = `TICK-${Math.floor(Math.random() * 9e8) + 1e8}`;
      await pool.query(
        `INSERT INTO tickets (id, title, description, status, priority, assigned_to, created_by, tenant_id) VALUES ($1, 'Printer jam <b>again</b>', 'Page 3 is stuck', 'open', 'high', $2, $3, $4)`,
        [ticketId, users.alex.id, users.casey.id, tenantId]
      );
      smtp = new EmailService({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(sink.port), EMAIL_FROM: 'helpdesk@example.test', NODE_ENV: 'test' });
      service = new TicketNotificationService({ db: pool, emailService: smtp, env: { APP_URL: 'https://help.example.test', INBOUND_EMAIL_DOMAIN: 'in.example.test', NODE_ENV: 'test', CSAT_LINK_SECRET: 'Zq9!'.repeat(10) }, log: { error() {}, warn() {}, log() {} } });
    });

    it('created: requester gets the acknowledgement, assignee gets the ticket; both get in-app items', async () => {
      const from = sink.messages.length;
      const result = await service.dispatch({ tenantId, event: 'created', ticketId, actorUserId: users.casey.id });
      expect(result.recipients.map((r) => r.email_status)).toEqual(['sent', 'sent']);
      const msgs = sent(from);
      expect(recipients(msgs)).toEqual([users.alex.email, users.casey.email].sort());
      const toCasey = msgs.find((m) => m.rcpt.join().includes(users.casey.email));
      expect(header(toCasey.raw, 'Subject')).toContain(`[#${ticketId}] We received your request`);
      expect(decoded(toCasey.raw)).toContain(`https://help.example.test/tickets/${ticketId}`);
      expect(decoded(toCasey.raw)).toContain('Printer jam &lt;b&gt;again&lt;/b&gt;'); // HTML part escapes the title
      expect((await inApp('casey')).map((n) => n.notification_type)).toContain('ticket_created');
      expect((await inApp('alex')).map((n) => n.notification_type)).toContain('ticket_created');
    });

    it('assigned: only the new assignee; the actor is never told about their own assignment', async () => {
      const from = sink.messages.length;
      await service.dispatch({ tenantId, event: 'assigned', ticketId, actorUserId: users.dana.id });
      expect(recipients(sent(from))).toEqual([users.alex.email]);
      const selfFrom = sink.messages.length;
      const self = await service.dispatch({ tenantId, event: 'assigned', ticketId, actorUserId: users.alex.id });
      expect(self.recipients).toEqual([]);
      expect(sink.messages.length).toBe(selfFrom);
    });

    it('public comment: requester + assignee + earlier commenters + watchers, minus the author; internal note: staff only', async () => {
      await pool.query(`INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal) VALUES ($1, $2, $3, 'I looked at it', false)`, [ticketId, users.blake.id, tenantId]);
      const dana = users.dana;
      await pool.query('INSERT INTO ticket_watchers (ticket_id, user_id) VALUES ($1, $2)', [ticketId, dana.id]);
      const publicComment = (await pool.query(`INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal) VALUES ($1, $2, $3, '<p>Try <b>again</b> now</p>', false) RETURNING id`, [ticketId, users.alex.id, tenantId])).rows[0];

      const from = sink.messages.length;
      const result = await service.dispatch({ tenantId, event: 'commented', ticketId, commentId: publicComment.id, actorUserId: users.alex.id });
      expect(result.recipients).toHaveLength(3);
      expect(recipients(sent(from))).toEqual([users.blake.email, users.casey.email, dana.email].sort());
      const toCasey = sent(from).find((m) => m.rcpt.join().includes(users.casey.email));
      expect(header(toCasey.raw, 'Subject')).toContain(`[#${ticketId}] New reply`);
      expect(decoded(toCasey.raw)).toContain('Try again now');

      const note = (await pool.query(`INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal) VALUES ($1, $2, $3, 'customer is rude', true) RETURNING id`, [ticketId, users.dana.id, tenantId])).rows[0];
      const noteFrom = sink.messages.length;
      const internal = await service.dispatch({ tenantId, event: 'commented', ticketId, commentId: note.id, actorUserId: users.dana.id });
      const got = recipients(sent(noteFrom));
      expect(got).toEqual([users.alex.email, users.blake.email].sort());
      expect(got).not.toContain(users.casey.email);
      expect(internal.recipients.every((r) => r.variant === 'internal')).toBe(true);
      expect(await inApp('casey')).not.toContainEqual(expect.objectContaining({ title: expect.stringMatching(/Internal note/) }));
    });

    it('status changes: resolved has its own copy for the requester; other changes tell the assignee', async () => {
      await pool.query(`UPDATE tickets SET status = 'resolved' WHERE id = $1`, [ticketId]);
      const from = sink.messages.length;
      await service.dispatch({ tenantId, event: 'status_changed', ticketId, actorUserId: users.alex.id, previousStatus: 'open' });
      const msgs = sent(from);
      expect(recipients(msgs)).toEqual([users.casey.email]); // alex is the actor
      expect(header(msgs[0].raw, 'Subject')).toContain('Your ticket was resolved');
      expect(decoded(msgs[0].raw)).toContain('How did we do?'); // CSAT survey, requester only
      expect(decoded(msgs[0].raw)).toMatch(/\/csat\?token/);
      await pool.query(`UPDATE tickets SET status = 'in_progress' WHERE id = $1`, [ticketId]);
      const next = sink.messages.length;
      await service.dispatch({ tenantId, event: 'status_changed', ticketId, actorUserId: users.casey.id, previousStatus: 'resolved' });
      expect(recipients(sent(next))).toEqual([users.alex.email]);
      expect(decoded(sent(next)[0].raw)).not.toContain('/csat');
    });

    it('respects per-user preferences per event and channel', async () => {
      await pool.query(
        `INSERT INTO notification_preferences (user_id, tenant_id, email_enabled, in_app_enabled, notification_types)
         VALUES ($1, $2, true, true, $3) ON CONFLICT (user_id) DO UPDATE SET notification_types = EXCLUDED.notification_types`,
        [users.alex.id, tenantId, JSON.stringify({ ticket_assigned: { email: false, in_app: true }, ticket_status_changed: { email: true, in_app: false } })]
      );
      const before = (await inApp('alex')).length;
      const from = sink.messages.length;
      const assigned = await service.dispatch({ tenantId, event: 'assigned', ticketId, actorUserId: users.dana.id });
      expect(recipients(sent(from))).toEqual([]); // e-mail off for this event
      expect(assigned.recipients[0]).toMatchObject({ email_status: 'disabled_by_preferences', in_app: true });
      expect((await inApp('alex')).length).toBe(before + 1);

      const afterStatus = (await inApp('alex')).length;
      const mailFrom = sink.messages.length;
      await service.dispatch({ tenantId, event: 'status_changed', ticketId, actorUserId: users.casey.id, previousStatus: 'resolved' });
      expect(recipients(sent(mailFrom))).toEqual([users.alex.email]); // e-mail on...
      expect((await inApp('alex')).length).toBe(afterStatus); // ...in-app off

      await pool.query(`UPDATE notification_preferences SET email_enabled = false WHERE user_id = $1`, [users.alex.id]);
      const offFrom = sink.messages.length;
      await service.dispatch({ tenantId, event: 'status_changed', ticketId, actorUserId: users.casey.id, previousStatus: 'resolved' });
      expect(recipients(sent(offFrom))).toEqual([]);
    });

    it('sets Reply-To to the tenant inbound address and threading headers on public mail only; failed sends are queued for retry', async () => {
      await pool.query('DELETE FROM notification_preferences WHERE user_id = $1', [users.alex.id]);
      await pool.query(
        `INSERT INTO inbound_channels (tenant_id, channel_type, name, token_hash, encrypted_secrets, config) VALUES ($1, 'email', 'default', $2, 'x', $3)`,
        [tenantId, sha256Hex(`ch-${uniq}`), JSON.stringify({ address_slug: `support-${uniq}` })]
      );
      const pub = (await pool.query(`INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal) VALUES ($1, $2, $3, 'hello', false) RETURNING id`, [ticketId, users.blake.id, tenantId])).rows[0];
      const from = sink.messages.length;
      await service.dispatch({ tenantId, event: 'commented', ticketId, commentId: pub.id, actorUserId: users.blake.id });
      const toCasey = sent(from).find((m) => m.rcpt.join().includes(users.casey.email));
      expect(header(toCasey.raw, 'Reply-To')).toContain(`support-${uniq}@in.example.test`);
      expect(header(toCasey.raw, 'References')).toContain(`ft.${ticketId}.`); // threading headers from the e-mail-to-ticket module
      expect(header(toCasey.raw, 'Auto-Submitted')).toBe('auto-generated');

      const note = (await pool.query(`INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal) VALUES ($1, $2, $3, 'psst', true) RETURNING id`, [ticketId, users.dana.id, tenantId])).rows[0];
      const noteFrom = sink.messages.length;
      await service.dispatch({ tenantId, event: 'commented', ticketId, commentId: note.id, actorUserId: users.dana.id });
      expect(sent(noteFrom).length).toBeGreaterThan(0);
      for (const m of sent(noteFrom)) expect(header(m.raw, 'Reply-To')).toBeUndefined();

      const failing = new TicketNotificationService({ db: pool, emailService: { sendEmail: async () => ({ success: false, error: 'smtp down' }) }, env: { APP_URL: 'https://help.example.test', INBOUND_EMAIL_DOMAIN: 'in.example.test' }, log: { error() {}, warn() {}, log() {} } });
      const r = await failing.dispatch({ tenantId, event: 'assigned', ticketId, actorUserId: users.dana.id });
      expect(r.recipients[0].email_status).toBe('queued_for_retry');
      const queued = await pool.query(`SELECT status, retry_count, html_message FROM notification_queue WHERE tenant_id = $1 AND channel = 'email' AND status = 'pending' AND source_entity_id = $2`, [tenantId, ticketId]);
      expect(queued.rows.length).toBeGreaterThan(0);
      expect(queued.rows[0].html_message).toContain('<!DOCTYPE html>');
    });

    it('e-mailed reply from an external requester: the assignee is told, the author is not, whoever the comment is stored under', async () => {
      const mailTicket = `TICK-${Math.floor(Math.random() * 9e8) + 1e8}`;
      const external = `outsider.${uniq}@outside.test`;
      await pool.query(
        `INSERT INTO tickets (id, title, status, priority, assigned_to, created_by, tenant_id, requester_email, requester_name, source) VALUES ($1, 'Via mail', 'open', 'low', $2, $3, $4, $5, 'Outsider', 'email')`,
        [mailTicket, users.alex.id, users.dana.id, tenantId, external]
      );
      const comment = (await pool.query(
        `INSERT INTO comments (ticket_id, user_id, tenant_id, content, author_email, author_name, source) VALUES ($1, $2, $3, 'Still broken', $4, 'Outsider', 'email') RETURNING id`,
        [mailTicket, users.dana.id, tenantId, external]
      )).rows[0];
      const from = sink.messages.length;
      const result = await service.dispatch({ tenantId, event: 'commented', ticketId: mailTicket, commentId: comment.id, actorUserId: users.dana.id, actorEmail: external });
      expect(recipients(sent(from))).toEqual([users.alex.email]);
      expect(result.recipients.map((r) => r.email)).not.toContain(external);
    });

    it('never notifies people from another tenant, and reports an unconfigured provider honestly', async () => {
      const stranger = await mkUser('stranger', 'agent', otherTenantId);
      await pool.query(`INSERT INTO ticket_watchers (ticket_id, user_id) VALUES ($1, $2)`, [ticketId, stranger.id]);
      const from = sink.messages.length;
      const pub = (await pool.query(`INSERT INTO comments (ticket_id, user_id, tenant_id, content, is_internal) VALUES ($1, $2, $3, 'x', false) RETURNING id`, [ticketId, users.blake.id, tenantId])).rows[0];
      await service.dispatch({ tenantId, event: 'commented', ticketId, commentId: pub.id, actorUserId: users.blake.id });
      expect(recipients(sent(from))).not.toContain(stranger.email);

      const unconfigured = new TicketNotificationService({ db: pool, emailService: new EmailService({ NODE_ENV: 'test' }), env: { APP_URL: 'https://help.example.test' }, log: { error() {}, warn() {}, log() {} } });
      const r = await unconfigured.dispatch({ tenantId, event: 'assigned', ticketId, actorUserId: users.dana.id });
      expect(r.recipients[0]).toMatchObject({ email_status: 'email_not_configured' });
      expect((await unconfigured.dispatch({ tenantId: otherTenantId, event: 'assigned', ticketId, actorUserId: null })).error).toBe('Ticket not found');
    });
  });
});
