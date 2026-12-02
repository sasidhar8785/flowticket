/**
 * Tenant invitations and "set your password" links: token lifecycle, e-mail delivery and the atomic accept.
 *
 * Token handling mirrors the password reset flow (auth-service): a random 256-bit value that only ever travels in
 * the URL fragment (<APP_URL>/accept-invite#token=...), stored as a SHA-256 hash, single use, 7 days, revocable and
 * re-sendable (a re-send replaces the token, so only the newest link works).
 *
 * The functions take a pg-compatible `db` ({ query, connect }) so they are shared by tenant-service (create / resend /
 * revoke / list), auth-service (public lookup + accept) and user-service (set-password link for admin created
 * accounts), and can be tested against a throwaway database.
 */
import crypto from 'node:crypto';

export const INVITE_TTL_DAYS = 7;
export const SET_PASSWORD_TTL_DAYS = 7;
export const INVITE_ASSIGNABLE_ROLES = Object.freeze(['tenant_admin', 'agent', 'viewer']);
const EMAIL_RE = /^[^\s@<>;,"]+@[^\s@<>;,"]+\.[^\s@<>;,"]+$/; // no ; or , (an HTML-escaped "&lt;x&gt;@y.com" is not an address)

export const sha256Hex = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const looksLikeToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{20,128}$/.test(value);

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

/** Public base URL for links in e-mails. Empty string in production-like environments when not configured. */
export function appBaseUrl(env = process.env) {
  const configured = String(env.APP_URL || env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  return ['production', 'staging'].includes(String(env.NODE_ENV || '').toLowerCase()) ? '' : 'http://localhost:5173';
}

export const buildInviteLink = (base, token) => `${base}/accept-invite#token=${token}`;
export const buildSetPasswordLink = (base, token) => `${base}/reset-password#token=${token}`;

const singleLine = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
const roleLabel = (role) => ({ tenant_admin: 'an administrator', admin: 'an administrator', agent: 'an agent', viewer: 'a customer' }[role] || `a ${String(role).replace(/_/g, ' ')}`);
const longDate = (date) => new Date(date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

const PUBLIC_COLUMNS = `ti.id, ti.tenant_id, ti.email, ti.role, ti.invited_by, ti.invited_at, ti.expires_at, ti.accepted_at,
  ti.revoked_at, ti.last_sent_at, ti.send_count`;

/** Never expose token_hash. */
const toPublic = (row) => (row ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'token_hash')) : row);

// ---------------------------------------------------------------------------------------------------------------
// Admin side (tenant-service)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Creates the invitation for (tenant, e-mail) or refreshes the existing one with a NEW token and a full 7 days.
 * @returns {Promise<{invitation: object, token: string}>}
 */
export async function issueInvitation(db, { tenantId, email, role, invitedBy }) {
  const normalized = normalizeEmail(email);
  if (!normalized) throw Object.assign(new Error('A valid email address is required'), { code: 'INVALID_EMAIL' });
  const token = newToken();
  const hash = sha256Hex(token);

  const refresh = () => db.query(
    `UPDATE tenant_invitations
        SET role = $3, invited_by = $4, invited_at = NOW(), expires_at = NOW() + ($6 || ' days')::interval,
            accepted_at = NULL, accepted_by = NULL, revoked_at = NULL, token_hash = $5, last_sent_at = NULL, send_count = 0
      WHERE tenant_id = $1 AND lower(email) = $2
  RETURNING *`,
    [tenantId, normalized, role, invitedBy || null, hash, String(INVITE_TTL_DAYS)]
  );

  let result = await refresh();
  if (result.rows.length === 0) {
    try {
      result = await db.query(
        `INSERT INTO tenant_invitations (tenant_id, email, role, invited_by, invited_at, expires_at, token_hash)
         VALUES ($1, $2, $3, $4, NOW(), NOW() + ($6 || ' days')::interval, $5)
         RETURNING *`,
        [tenantId, normalized, role, invitedBy || null, hash, String(INVITE_TTL_DAYS)]
      );
    } catch (error) {
      if (error?.code !== '23505') throw error;
      result = await refresh(); // lost a race with a concurrent invite for the same address
    }
  }
  return { invitation: toPublic(result.rows[0]), token };
}

/** New token + fresh 7 days for a pending (not accepted, not revoked) invitation. Null when there is none. */
export async function reissueInvitation(db, { tenantId, invitationId }) {
  const token = newToken();
  const result = await db.query(
    `UPDATE tenant_invitations
        SET token_hash = $3, expires_at = NOW() + ($4 || ' days')::interval, last_sent_at = NULL
      WHERE id = $1 AND tenant_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
  RETURNING *`,
    [invitationId, tenantId, sha256Hex(token), String(INVITE_TTL_DAYS)]
  );
  return result.rows[0] ? { invitation: toPublic(result.rows[0]), token } : null;
}

export async function markInvitationSent(db, invitationId) {
  await db.query('UPDATE tenant_invitations SET last_sent_at = NOW(), send_count = send_count + 1 WHERE id = $1', [invitationId]);
}

/** Revoked invitations can never be accepted again. */
export async function revokeInvitation(db, { tenantId, invitationId }) {
  const result = await db.query(
    `UPDATE tenant_invitations SET revoked_at = NOW(), token_hash = NULL
      WHERE id = $1 AND tenant_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
  RETURNING email`,
    [invitationId, tenantId]
  );
  return result.rows[0] || null;
}

/** Pending invitations (expired ones included, flagged, so an admin can re-send them). */
export async function listPendingInvitations(db, tenantId) {
  const result = await db.query(
    `SELECT ${PUBLIC_COLUMNS}, (ti.expires_at <= NOW()) AS expired, inviter.name AS invited_by_name, inviter.email AS invited_by_email
       FROM tenant_invitations ti
       LEFT JOIN users inviter ON inviter.id = ti.invited_by
      WHERE ti.tenant_id = $1 AND ti.accepted_at IS NULL AND ti.revoked_at IS NULL
      ORDER BY ti.invited_at DESC`,
    [tenantId]
  );
  return result.rows;
}

// ---------------------------------------------------------------------------------------------------------------
// Public side (auth-service)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Minimal facts for the accept page. Null for an unknown, expired, revoked or already used token (the caller must
 * not reveal which).
 */
export async function lookupInvitation(db, token) {
  if (!looksLikeToken(token)) return null;
  const result = await db.query(
    `SELECT ti.id, ti.tenant_id, ti.email, ti.role, ti.expires_at, t.name AS tenant_name,
            EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = lower(ti.email)) AS account_exists
       FROM tenant_invitations ti
       JOIN tenants t ON t.id = ti.tenant_id
      WHERE ti.token_hash = $1 AND ti.accepted_at IS NULL AND ti.revoked_at IS NULL AND ti.expires_at > NOW()`,
    [sha256Hex(token)]
  );
  return result.rows[0] || null;
}

/**
 * Consumes the token atomically and creates the membership (and the account for a new user) in ONE transaction.
 *
 *  - new e-mail address: creates the account with `name` + `passwordHash` (the e-mail was proven by receiving the link)
 *  - existing account:   only when `signedInUserId` is that account (they signed in first); otherwise SIGN_IN_REQUIRED
 *                        and the token is NOT consumed
 *
 * @returns {Promise<{ok: true, userId: string, tenantId: string, role: string, createdAccount: boolean}
 *                   | {ok: false, code: 'INVALID'|'SIGN_IN_REQUIRED'|'NAME_REQUIRED'|'PASSWORD_REQUIRED'}>}
 */
export async function acceptInvitation(db, { token, name = null, passwordHash = null, signedInUserId = null }) {
  if (!looksLikeToken(token)) return { ok: false, code: 'INVALID' };
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Single use: the first caller flips accepted_at; a concurrent second caller matches no row.
    const consumed = await client.query(
      `UPDATE tenant_invitations
          SET accepted_at = NOW(), token_hash = NULL
        WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()
    RETURNING id, tenant_id, email, role`,
      [sha256Hex(token)]
    );
    const invitation = consumed.rows[0];
    if (!invitation) { await client.query('ROLLBACK'); return { ok: false, code: 'INVALID' }; }

    const existing = await client.query('SELECT id, is_active FROM users WHERE lower(email) = lower($1) LIMIT 1', [invitation.email]);
    let userId;
    let createdAccount = false;
    if (existing.rows.length > 0) {
      const account = existing.rows[0];
      if (account.is_active === false) { await client.query('ROLLBACK'); return { ok: false, code: 'INVALID' }; }
      if (!signedInUserId || signedInUserId !== account.id) { await client.query('ROLLBACK'); return { ok: false, code: 'SIGN_IN_REQUIRED' }; }
      userId = account.id;
    } else {
      if (!name) { await client.query('ROLLBACK'); return { ok: false, code: 'NAME_REQUIRED' }; }
      if (!passwordHash) { await client.query('ROLLBACK'); return { ok: false, code: 'PASSWORD_REQUIRED' }; }
      const created = await client.query(
        `INSERT INTO users (email, name, password_hash, is_active, email_verified)
         VALUES ($1, $2, $3, true, true) RETURNING id`,
        [invitation.email.toLowerCase(), name, passwordHash]
      );
      userId = created.rows[0].id;
      createdAccount = true;
    }

    // Already a member (e.g. added by another route in the meantime): keep the existing membership untouched.
    await client.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, role, joined_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_id, tenant_id) DO NOTHING`,
      [invitation.tenant_id, userId, invitation.role]
    );
    await client.query('UPDATE tenant_invitations SET accepted_by = $2 WHERE id = $1', [invitation.id, userId]);

    await client.query('COMMIT');
    return { ok: true, userId, tenantId: invitation.tenant_id, role: invitation.role, createdAccount };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
    if (error?.code === '23505') return { ok: false, code: 'SIGN_IN_REQUIRED' }; // the address registered meanwhile
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Set-password link for accounts an admin creates / approves (replaces temporary passwords)
// ---------------------------------------------------------------------------------------------------------------

/** Writes a 7 day single-use token into auth_password_resets (the /reset-password page consumes it). */
export async function issueSetPasswordToken(db, { userId, ttlDays = SET_PASSWORD_TTL_DAYS }) {
  const token = newToken();
  await db.query('UPDATE auth_password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL', [userId]);
  const result = await db.query(
    `INSERT INTO auth_password_resets (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + ($3 || ' days')::interval) RETURNING expires_at`,
    [userId, sha256Hex(token), String(ttlDays)]
  );
  return { token, expiresAt: result.rows[0].expires_at };
}

// ---------------------------------------------------------------------------------------------------------------
// E-mail delivery
// ---------------------------------------------------------------------------------------------------------------

async function renderWithTemplate(name, context) {
  try {
    const renderer = await import('../microservices/notification-service/services/emailRenderer.js');
    return renderer.renderEmailHtml(name, context);
  } catch {
    return null; // plain-text only when the notification-service dependencies are not installed
  }
}

/** { subject, text, html } for the invitation e-mail. */
export async function buildInvitationEmail({ tenantName, inviterName, role, link, expiresAt }) {
  const tenant = singleLine(tenantName) || 'your team';
  const inviter = singleLine(inviterName) || 'A teammate';
  const subject = `${inviter} invited you to join ${tenant} on FlowTicket`;
  const intro = `${inviter} invited you to join ${tenant} on FlowTicket.`;
  const expiresOn = longDate(expiresAt);
  const text = [
    intro, '', `You will join as ${roleLabel(role)}. This invitation can be used once and expires on ${expiresOn}.`, '',
    `Accept the invitation: ${link}`, '', 'If you were not expecting this invitation, you can ignore this email.',
  ].join('\n');
  const html = await renderWithTemplate('invitation', {
    subject, preheader: intro, tenant: { name: tenant }, heading: `Join ${tenant}`, intro,
    role_label: roleLabel(role), expires_on: expiresOn, cta: { label: 'Accept invitation', url: link },
  });
  return { subject, text, html };
}

export async function buildSetPasswordEmail({ name, tenantName, link, expiresAt }) {
  const tenant = singleLine(tenantName) || 'FlowTicket';
  const subject = `Set your password for ${tenant}`;
  const intro = `An account was created for you on ${tenant}. Choose a password to start using it.`;
  const expiresOn = longDate(expiresAt);
  const text = [`Hi ${singleLine(name) || 'there'},`, '', intro, '', `This link can be used once and expires on ${expiresOn}.`, '', `Set your password: ${link}`].join('\n');
  const html = await renderWithTemplate('set-password', {
    subject, preheader: intro, tenant: { name: tenant }, recipient: { name: singleLine(name) || 'there' }, heading: 'Set your password', intro,
    expires_on: expiresOn, cta: { label: 'Set your password', url: link },
  });
  return { subject, text, html };
}

let defaultMailerPromise = null;
async function getDefaultMailer() {
  defaultMailerPromise = defaultMailerPromise || import('./mailer.js').then((m) => m.createMailer());
  return defaultMailerPromise;
}

/**
 * Sends an e-mail and classifies the outcome for the API response.
 * `link` is only handed back (for the admin to copy) when the e-mail could not be delivered.
 *
 * @returns {Promise<{status: 'sent'|'email_not_configured'|'send_failed'|'link_unavailable', link?: string, error?: string}>}
 */
export async function deliverLink({ mailer, message, to, link, tenantId = null }) {
  if (!link) return { status: 'link_unavailable', error: 'APP_URL is not configured on the server, so a link cannot be created.' };
  let result;
  try {
    result = await (mailer || await getDefaultMailer()).sendEmail({ to, subject: message.subject, text: message.text, html: message.html || undefined, tenantId: tenantId || undefined });
  } catch (error) {
    result = { success: false, error: error.message };
  }
  if (result?.success) return { status: 'sent' };
  if (result?.code === 'EMAIL_NOT_CONFIGURED') return { status: 'email_not_configured', link };
  return { status: 'send_failed', link, error: 'The email could not be delivered.' };
}

/**
 * E-mails the invitation and records the send. Returns the delivery outcome; the clear link is part of it ONLY
 * for `email_not_configured` / `send_failed`, for the inviting admin to pass on manually.
 */
export async function deliverInvitation({ db, mailer, env = process.env, invitation, token, tenantName, inviterName, log = console }) {
  const base = appBaseUrl(env);
  const link = base ? buildInviteLink(base, token) : null;
  const message = await buildInvitationEmail({ tenantName, inviterName, role: invitation.role, link: link || '', expiresAt: invitation.expires_at });
  // sent through the organization's own email settings when it has some (Settings > Email)
  const outcome = await deliverLink({ mailer, message, to: invitation.email, link, tenantId: invitation.tenant_id });
  if (outcome.status === 'sent') await markInvitationSent(db, invitation.id).catch(() => {});
  // Development convenience only; never log a usable link in any other environment.
  if (outcome.link && String(env.NODE_ENV || '').toLowerCase() === 'development') {
    log.warn?.(`INVITE [development only] link for ${invitation.email}: ${outcome.link}`);
  }
  return outcome;
}

/** E-mails a set-password link to an account created by an admin (same outcome contract as deliverInvitation). */
export async function deliverSetPassword({ db, mailer, env = process.env, user, tenantName, tenantId = null, log = console }) {
  const { token, expiresAt } = await issueSetPasswordToken(db, { userId: user.id });
  const base = appBaseUrl(env);
  const link = base ? buildSetPasswordLink(base, token) : null;
  const message = await buildSetPasswordEmail({ name: user.name, tenantName, link: link || '', expiresAt });
  const outcome = await deliverLink({ mailer, message, to: user.email, link, tenantId });
  if (outcome.link && String(env.NODE_ENV || '').toLowerCase() === 'development') {
    log.warn?.(`SET-PASSWORD [development only] link for ${user.email}: ${outcome.link}`);
  }
  return outcome;
}
