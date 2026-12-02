/**
 * Per-tenant outgoing email settings (Settings > Email): the SMTP server or SendGrid account a tenant sends its mail
 * through, with the sender identity (From name / address, Reply-To).
 *
 * Resolution for mail that belongs to a tenant (EmailService.sendEmail({ tenantId })):
 *   1. the tenant's own settings (table tenant_email_settings)
 *   2. the server-wide configuration of the environment (SENDGRID_API_KEY / SMTP_*)
 *   3. "not configured": the app keeps working and says so
 * Mail where the tenant is not known yet (password reset by e-mail address, sign-up) keeps using 2.
 *
 * The SMTP password / SendGrid key is sealed with shared/secret-box.js (AES-256-GCM, the tenant id is bound as additional
 * authenticated data) and never returned: the public view only says `passwordSet` / `keySet`.
 *
 * SMTP hosts pass the SSRF guard: private, loopback, link-local and metadata addresses are refused unless the operator sets
 * EMAIL_ALLOW_PRIVATE_HOSTS=true (self-hosted installs that send through an internal relay). The host is resolved once, checked,
 * and the connection goes to that checked address (no DNS rebinding between check and use).
 */
import dns from 'node:dns';
import net from 'node:net';
import { seal, open, isSecretBoxConfigured } from './secret-box.js';
import { assertSafeUrl, isBlockedAddress } from './ssrf-guard.js';

export const EMAIL_PROVIDERS = Object.freeze({
  smtp: { id: 'smtp', label: 'Your own mail server (SMTP)' },
  sendgrid: { id: 'sendgrid', label: 'SendGrid' }
});
export const SMTP_SECURITY = Object.freeze(['starttls', 'tls', 'none']);
export const DEFAULT_PORT = Object.freeze({ starttls: 587, tls: 465, none: 25 });

export class EmailSettingsError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'EmailSettingsError';
    this.status = status;
  }
}

export const aadFor = (tenantId) => `email-secret:${tenantId}`;
export const emailPolicy = (env = process.env) => ({ allowPrivateHosts: env.EMAIL_ALLOW_PRIVATE_HOSTS === 'true' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@<>"',;:()[\]\\]+@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** Removes the given secrets from a message (provider errors must never carry a credential into a response or log). */
export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (secret && String(secret).length >= 4) out = out.split(String(secret)).join('[redacted]');
  }
  return out.replace(/\bSG\.[A-Za-z0-9_-]{10,}/g, '[redacted]');
}

/**
 * Checks an SMTP host and returns the address to connect to. Throws EmailSettingsError for refused hosts.
 * With allowPrivate the host is used as typed.
 */
export async function resolveSmtpTarget(host, { allowPrivate = false } = {}) {
  const name = String(host ?? '').trim();
  const refused = (why) => new EmailSettingsError(
    `This mail server address is not allowed: ${why}.${allowPrivate ? '' : ' Private and local addresses are blocked unless the server operator sets EMAIL_ALLOW_PRIVATE_HOSTS=true.'}`);
  if (!name || (!HOST_RE.test(name) && !net.isIP(name))) throw new EmailSettingsError('Enter the mail server as a host name or IP address, for example smtp.example.com');
  if (allowPrivate) return { host: name, address: name };
  if (net.isIP(name)) {
    if (isBlockedAddress(name)) throw refused('Target address is not allowed');
    return { host: name, address: name };
  }
  try {
    await assertSafeUrl(`https://${name}`, { allowPrivate: false, allowHttp: false });
  } catch (error) {
    throw refused(error.message);
  }
  let addresses;
  try {
    addresses = await dns.promises.lookup(name, { all: true, verbatim: true });
  } catch {
    throw refused(`Could not resolve host ${name}`);
  }
  if (addresses.length === 0 || addresses.some((a) => isBlockedAddress(a.address))) throw refused('Target address is not allowed');
  return { host: name, address: addresses[0].address };
}

function cleanEmail(value, label, { required = false } = {}) {
  const v = String(value ?? '').trim();
  if (!v) {
    if (required) throw new EmailSettingsError(`${label} is required`);
    return null;
  }
  if (v.length > 254 || !EMAIL_RE.test(v)) throw new EmailSettingsError(`${label} must be an email address like help@example.com`);
  return v;
}

/**
 * Validates a save request against the stored row. Returns the columns to write and `secret` (the new secret to seal, or
 * undefined to keep the stored one, or null to drop it).
 */
export async function validateEmailInput(input, row, env = process.env) {
  const body = input && typeof input === 'object' ? input : {};
  const provider = body.provider ?? row?.provider;
  if (!EMAIL_PROVIDERS[provider]) throw new EmailSettingsError(`Choose a provider: ${Object.keys(EMAIL_PROVIDERS).join(' or ')}`);

  const fromAddress = cleanEmail(body.fromAddress ?? row?.from_address, 'The From address', { required: true });
  const replyTo = body.replyTo === undefined ? (row?.reply_to ?? null) : cleanEmail(body.replyTo, 'The Reply-To address');
  let fromName = body.fromName === undefined ? (row?.from_name ?? null) : String(body.fromName ?? '').trim();
  if (fromName) {
    if (fromName.length > 120 || CONTROL_RE.test(fromName) || /[<>"]/.test(fromName)) throw new EmailSettingsError('The From name can be up to 120 characters and may not contain < > or quotes');
  } else fromName = null;

  const cols = { provider, from_name: fromName, from_address: fromAddress, reply_to: replyTo, smtp_host: null, smtp_port: null, smtp_security: null, smtp_user: null };
  const providerChanged = Boolean(row) && row.provider !== provider;
  let secret; // undefined = keep

  if (provider === 'smtp') {
    const sameProvider = row?.provider === 'smtp';
    const host = String(body.smtpHost ?? (sameProvider ? row.smtp_host : '') ?? '').trim();
    const security = body.smtpSecurity ?? (sameProvider ? row.smtp_security : 'starttls');
    if (!SMTP_SECURITY.includes(security)) throw new EmailSettingsError('Security must be starttls, tls or none');
    const portRaw = body.smtpPort ?? (sameProvider ? row.smtp_port : DEFAULT_PORT[security]);
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new EmailSettingsError('The port must be a number from 1 to 65535');
    const policy = emailPolicy(env);
    await resolveSmtpTarget(host, { allowPrivate: policy.allowPrivateHosts });
    const user = String(body.smtpUser ?? (sameProvider ? row.smtp_user : '') ?? '').trim();
    if (user.length > 255 || CONTROL_RE.test(user)) throw new EmailSettingsError('The user name is too long or contains control characters');
    Object.assign(cols, { smtp_host: host.toLowerCase(), smtp_port: port, smtp_security: security, smtp_user: user || null });

    // The stored password belongs to the old server: it is only kept while host, port and provider stay as they were.
    const moved = providerChanged || (sameProvider && (row.smtp_host !== cols.smtp_host || row.smtp_port !== port));
    const typed = body.smtpPassword !== undefined && body.smtpPassword !== null && body.smtpPassword !== '';
    if (!user) secret = null;
    else if (typed) {
      const pass = String(body.smtpPassword);
      if (pass.length > 500 || CONTROL_RE.test(pass)) throw new EmailSettingsError('That password cannot be used (control characters or longer than 500 characters)');
      secret = { smtpPass: pass };
    } else if (moved || !row?.secret_sealed) {
      throw new EmailSettingsError(moved ? 'Enter the password again: it is only saved for the mail server it was entered for' : 'Enter the password for that user name');
    }
    if (user && security === 'none' && !policy.allowPrivateHosts) throw new EmailSettingsError('A password is not sent without encryption. Choose starttls or tls.');
  } else {
    const typed = body.sendgridKey !== undefined && body.sendgridKey !== null && body.sendgridKey !== '';
    if (typed) {
      const key = String(body.sendgridKey);
      if (key.length < 10 || key.length > 500 || /\s/.test(key) || CONTROL_RE.test(key)) throw new EmailSettingsError('That does not look like a SendGrid API key (it starts with SG. and has no spaces)');
      secret = { sendgridKey: key };
    } else if (providerChanged || !row?.secret_sealed) {
      throw new EmailSettingsError('Enter your SendGrid API key');
    }
  }
  return { cols, secret };
}

/**
 * @param {{query: Function}} deps.pool
 */
export function createTenantEmailStore({ pool, env = process.env, log = console, ttlMs = 5000 } = {}) {
  const cache = new Map(); // tenantId -> { at, value }
  const invalidate = (tenantId) => cache.delete(String(tenantId));

  async function loadRow(tenantId) {
    const r = await pool.query('SELECT * FROM tenant_email_settings WHERE tenant_id = $1', [tenantId]);
    return r.rows[0] || null;
  }

  function publicView(row) {
    if (!row) return { configured: false, provider: null, fromName: null, fromAddress: null, replyTo: null, smtp: null, sendgrid: null, lastTest: null, updatedAt: null, encryptionAvailable: isSecretBoxConfigured(env), privateHostsAllowed: emailPolicy(env).allowPrivateHosts };
    return {
      configured: true,
      provider: row.provider,
      fromName: row.from_name,
      fromAddress: row.from_address,
      replyTo: row.reply_to,
      smtp: row.provider === 'smtp' ? { host: row.smtp_host, port: row.smtp_port, security: row.smtp_security, user: row.smtp_user, passwordSet: Boolean(row.smtp_user && row.secret_sealed) } : null,
      sendgrid: row.provider === 'sendgrid' ? { keySet: Boolean(row.secret_sealed) } : null,
      lastTest: row.last_test_at ? { at: row.last_test_at, ok: row.last_test_ok, error: row.last_test_error } : null,
      updatedAt: row.updated_at,
      encryptionAvailable: isSecretBoxConfigured(env),
      privateHostsAllowed: emailPolicy(env).allowPrivateHosts
    };
  }

  const getSettings = async (tenantId) => publicView(await loadRow(tenantId));

  async function save(tenantId, actorId, input) {
    const row = await loadRow(tenantId);
    const { cols, secret } = await validateEmailInput(input, row, env);
    let sealed = row?.secret_sealed ?? null;
    if (secret === null) sealed = null;
    else if (secret !== undefined) {
      if (!isSecretBoxConfigured(env)) throw new EmailSettingsError('Passwords and keys cannot be stored: the server operator has to set INTEGRATION_ENCRYPTION_KEY first.', 503);
      sealed = seal(JSON.stringify(secret), aadFor(tenantId), env);
    } else if (row && row.provider !== cols.provider) sealed = null;
    const actor = actorId && UUID_RE.test(String(actorId)) ? actorId : null;
    await pool.query(
      `INSERT INTO tenant_email_settings (tenant_id, provider, from_name, from_address, reply_to, smtp_host, smtp_port, smtp_security, smtp_user, secret_sealed, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (tenant_id) DO UPDATE SET provider = EXCLUDED.provider, from_name = EXCLUDED.from_name, from_address = EXCLUDED.from_address,
         reply_to = EXCLUDED.reply_to, smtp_host = EXCLUDED.smtp_host, smtp_port = EXCLUDED.smtp_port, smtp_security = EXCLUDED.smtp_security,
         smtp_user = EXCLUDED.smtp_user, secret_sealed = EXCLUDED.secret_sealed, updated_by = EXCLUDED.updated_by, updated_at = now(),
         last_test_at = NULL, last_test_ok = NULL, last_test_error = NULL`,
      [tenantId, cols.provider, cols.from_name, cols.from_address, cols.reply_to, cols.smtp_host, cols.smtp_port, cols.smtp_security, cols.smtp_user, sealed, actor]
    );
    invalidate(tenantId);
    return {
      settings: await getSettings(tenantId),
      // names and flags for the audit trail, never a value of a secret
      audit: { provider: cols.provider, fromAddress: cols.from_address, replyTo: cols.reply_to, smtpHost: cols.smtp_host, smtpPort: cols.smtp_port, smtpSecurity: cols.smtp_security, smtpUser: cols.smtp_user, secretChanged: secret !== undefined }
    };
  }

  async function remove(tenantId) {
    const r = await pool.query('DELETE FROM tenant_email_settings WHERE tenant_id = $1', [tenantId]);
    invalidate(tenantId);
    if (r.rowCount === 0) throw new EmailSettingsError('This organization has no email settings of its own', 404);
  }

  /** Decrypted settings for sending, or null when the tenant has none. Cached for a few seconds. */
  async function resolve(tenantId) {
    if (!tenantId || !UUID_RE.test(String(tenantId))) return null;
    const key = String(tenantId);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const row = await loadRow(key);
    let value = null;
    if (row) {
      let secret = {};
      if (row.secret_sealed) {
        try { secret = JSON.parse(open(row.secret_sealed, aadFor(key), env)); } catch {
          // keep the tenant's choice: a stored password that cannot be read must not send its mail through someone else's server
          log.error?.(`tenant ${key}: stored email secret cannot be decrypted`);
          secret = { unreadable: true };
        }
      }
      value = {
        source: 'tenant', tenantId: key, provider: row.provider, updatedAt: new Date(row.updated_at).getTime(),
        from: { name: row.from_name, address: row.from_address }, replyTo: row.reply_to,
        smtp: row.provider === 'smtp' ? { host: row.smtp_host, port: row.smtp_port, security: row.smtp_security, user: row.smtp_user, pass: secret.smtpPass || null } : null,
        sendgridKey: row.provider === 'sendgrid' ? secret.sendgridKey || null : null,
        unreadable: Boolean(secret.unreadable)
      };
    }
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  }

  async function recordTest(tenantId, ok, error) {
    try {
      await pool.query('UPDATE tenant_email_settings SET last_test_at = now(), last_test_ok = $2, last_test_error = $3 WHERE tenant_id = $1', [tenantId, ok, ok ? null : String(error || 'failed').slice(0, 300)]);
      invalidate(tenantId);
    } catch (e) { log.warn?.(`email test result not stored: ${e.message}`); }
  }

  return { getSettings, save, remove, resolve, recordTest, invalidate, loadRow };
}
