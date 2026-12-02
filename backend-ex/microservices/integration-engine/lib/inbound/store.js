/**
 * Data access for inbound channels (email / webhook / slack) and the inbound message ledger.
 *
 * The URL token is stored hashed (token_hash, for lookup) AND inside the encrypted secrets blob so the settings UI can
 * show the URL again. HMAC secrets / provider signing keys only ever live in the encrypted blob and are returned to the
 * client exactly once (at creation / rotation) - never by list/get.
 */

import crypto from 'node:crypto';
import { decryptCredentials, EncryptionNotConfiguredError, isEncryptionConfigured } from '../credentials.js';
import { seal, open } from '../../../../shared/secret-box.js';
import { inboundAddress } from '../../../../shared/inbound-email.js';
import { getPreset } from './presets.js';
import { normalizeAttachmentCaps, normalizeFormConfig } from './form.js';

export const CHANNEL_TYPES = ['email', 'webhook', 'slack', 'form', 'teams'];

// Channel secrets (URL token, HMAC secret, provider signing keys) are sealed with the tenant id as additional
// authenticated data (shared/secret-box.js): a blob copied to another tenant's row does not open. Rows written before that
// (plain credentials.js blobs, same key and format) are still read and re-sealed the next time the channel is saved.
const aad = (tenantId) => `inbound-channel:${tenantId}`;

export function sealSecrets(data, tenantId, env = process.env) {
  if (!isEncryptionConfigured(env)) throw new EncryptionNotConfiguredError();
  return seal(JSON.stringify(data), aad(tenantId), { ...env, SSO_ENCRYPTION_KEY: '' }); // always the integration key
}

export function openSecrets(blob, tenantId, env = process.env) {
  if (!isEncryptionConfigured(env)) throw new EncryptionNotConfiguredError();
  try {
    return JSON.parse(open(blob, aad(tenantId), { ...env, SSO_ENCRYPTION_KEY: '' }));
  } catch {
    return decryptCredentials(blob, env); // legacy row without tenant binding
  }
}

export const generateToken = () => crypto.randomBytes(24).toString('base64url'); // 32 chars, 192 bits
export const generateSecret = () => `whsec_${crypto.randomBytes(24).toString('base64url')}`;
export const generateAddressSlug = () => `in-${crypto.randomBytes(6).toString('hex')}`;
export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

export const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

export function createInboundStore({ pool, env = process.env }) {
  const decrypt = (row) => openSecrets(row.encrypted_secrets, row.tenant_id, env);

  async function listChannels(tenantId) {
    const { rows } = await pool.query(
      `SELECT * FROM inbound_channels WHERE tenant_id = $1 ORDER BY channel_type, created_at`,
      [tenantId]
    );
    return rows;
  }

  async function getChannel(tenantId, id) {
    const { rows } = await pool.query(`SELECT * FROM inbound_channels WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    return rows[0] || null;
  }

  /** Active channel of the given type for a URL token (tenant is derived from the channel, never from the request). */
  async function findByToken(token, channelType) {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
    const { rows } = await pool.query(
      `SELECT * FROM inbound_channels WHERE token_hash = $1 AND channel_type = $2 AND is_active = true`,
      [hashToken(token), channelType]
    );
    return rows[0] || null;
  }

  async function createChannel({ tenantId, channelType, name = 'default', config = {}, secrets = {}, createdBy = null }) {
    const token = generateToken();
    const stored = { token, ...secrets };
    const { rows } = await pool.query(
      `INSERT INTO inbound_channels (tenant_id, channel_type, name, token_hash, encrypted_secrets, config, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [tenantId, channelType, name, hashToken(token), sealSecrets(stored, tenantId, env), JSON.stringify(config), createdBy]
    );
    return { row: rows[0], token, secrets: stored };
  }

  async function updateChannel(tenantId, id, { config, secrets, isActive, token, name } = {}) {
    const existing = await getChannel(tenantId, id);
    if (!existing) return null;
    const nextConfig = config ? { ...existing.config, ...config } : existing.config;
    let stored = decrypt(existing);
    if (secrets) stored = { ...stored, ...secrets };
    let tokenHash = existing.token_hash;
    if (token) {
      stored = { ...stored, token };
      tokenHash = hashToken(token);
    }
    const { rows } = await pool.query(
      `UPDATE inbound_channels
          SET config = $3, encrypted_secrets = $4, token_hash = $5,
              is_active = COALESCE($6, is_active), name = COALESCE($7, name), updated_at = CURRENT_TIMESTAMP
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenantId, id, JSON.stringify(nextConfig), sealSecrets(stored, tenantId, env), tokenHash, isActive ?? null, name ?? null]
    );
    return { row: rows[0], secrets: stored };
  }

  async function deleteChannel(tenantId, id) {
    const result = await pool.query(`DELETE FROM inbound_channels WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    return result.rowCount > 0;
  }

  async function touchChannel(id, { error = null } = {}) {
    try {
      await pool.query(
        error
          ? `UPDATE inbound_channels SET last_error = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1`
          : `UPDATE inbound_channels SET received_count = received_count + 1, last_received_at = CURRENT_TIMESTAMP, last_error = NULL WHERE id = $1`,
        error ? [id, String(error).slice(0, 500)] : [id]
      );
    } catch (e) {
      console.error(`inbound: failed to update channel stats: ${e.message}`);
    }
  }

  // ---- message ledger ------------------------------------------------------------------------------------------

  /** Claim a message id. Returns false when it was already seen (duplicate delivery / provider retry). */
  async function reserveMessage({ tenantId, channelId, source, messageId, sender = null, direction = 'inbound', clientHash = null, attachmentBytes = 0, attachmentFiles = 0 }) {
    const { rowCount } = await pool.query(
      `INSERT INTO inbound_messages (tenant_id, channel_id, source, direction, message_id, sender, client_hash, attachment_bytes, attachment_files)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (tenant_id, source, message_id) DO NOTHING`,
      [tenantId, channelId, source, direction, String(messageId).slice(0, 998), sender, clientHash, attachmentBytes, attachmentFiles]
    );
    return rowCount > 0;
  }

  async function finishMessage({ tenantId, source, messageId, status, ticketId = null, commentId = null, reason = null }) {
    await pool.query(
      `UPDATE inbound_messages SET status = $4, ticket_id = $5, comment_id = $6, reason = $7
        WHERE tenant_id = $1 AND source = $2 AND message_id = $3`,
      [tenantId, source, String(messageId).slice(0, 998), status, ticketId, commentId, reason ? String(reason).slice(0, 500) : null]
    );
  }

  /** Forget a reservation so a failed delivery can be retried by the provider. */
  async function releaseMessage({ tenantId, source, messageId }) {
    await pool.query(`DELETE FROM inbound_messages WHERE tenant_id = $1 AND source = $2 AND message_id = $3 AND status = 'processing'`, [
      tenantId,
      source,
      String(messageId).slice(0, 998)
    ]);
  }

  /** Messages received from `sender` (or via `channelId`) in the last `seconds` - for rate limiting. */
  async function countRecent({ tenantId, sender = null, channelId = null, clientHash = null, seconds }) {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM inbound_messages
        WHERE tenant_id = $1 AND direction = 'inbound'
          AND ($2::text IS NULL OR sender = $2) AND ($3::uuid IS NULL OR channel_id = $3)
          AND ($5::text IS NULL OR client_hash = $5)
          AND created_at > CURRENT_TIMESTAMP - make_interval(secs => $4)`,
      [tenantId, sender, channelId, seconds, clientHash]
    );
    return rows[0].n;
  }

  /** Attachment volume accepted through a form (optionally by one visitor) in the last `seconds`: { bytes, files }. */
  async function sumAttachments({ tenantId, channelId, clientHash = null, seconds }) {
    const { rows } = await pool.query(
      `SELECT COALESCE(SUM(attachment_bytes), 0)::bigint AS bytes, COALESCE(SUM(attachment_files), 0)::int AS files FROM inbound_messages
        WHERE tenant_id = $1 AND channel_id = $2 AND attachment_files > 0 AND ($3::text IS NULL OR client_hash = $3)
          AND created_at > CURRENT_TIMESTAMP - make_interval(secs => $4)`,
      [tenantId, channelId, clientHash, seconds]
    );
    return { bytes: Number(rows[0].bytes), files: rows[0].files };
  }

  /** Ticket a reply belongs to, via the Message-IDs listed in In-Reply-To / References. */
  async function findTicketByMessageIds(tenantId, messageIds) {
    if (!messageIds.length) return null;
    const { rows } = await pool.query(
      `SELECT ticket_id FROM inbound_messages
        WHERE tenant_id = $1 AND source = 'email' AND message_id = ANY($2::text[]) AND ticket_id IS NOT NULL
        ORDER BY created_at DESC LIMIT 1`,
      [tenantId, messageIds]
    );
    return rows[0]?.ticket_id || null;
  }

  /** Ticket created for one specific message (e.g. a form session), or null. */
  async function findTicketForMessage(tenantId, source, messageId) {
    const { rows } = await pool.query(
      `SELECT ticket_id FROM inbound_messages WHERE tenant_id = $1 AND source = $2 AND message_id = $3 AND ticket_id IS NOT NULL`,
      [tenantId, source, String(messageId).slice(0, 998)]
    );
    return rows[0]?.ticket_id || null;
  }

  async function recentActivity(tenantId, channelId, limit = 10) {
    const { rows } = await pool.query(
      `SELECT source, sender, status, reason, ticket_id, created_at FROM inbound_messages
        WHERE tenant_id = $1 AND channel_id = $2 ORDER BY created_at DESC LIMIT $3`,
      [tenantId, channelId, limit]
    );
    return rows;
  }

  async function loadSlackCredentials(tenantId) {
    const { rows } = await pool.query(
      `SELECT encrypted_credentials FROM integration_credentials
        WHERE integration_name = 'slack' AND tenant_id = $1 AND is_active = true ORDER BY created_at DESC LIMIT 1`,
      [tenantId]
    );
    return rows[0] ? decryptCredentials(rows[0].encrypted_credentials, env) : null;
  }

  return {
    listChannels, getChannel, findByToken, createChannel, updateChannel, deleteChannel, touchChannel,
    reserveMessage, finishMessage, releaseMessage, countRecent, sumAttachments, findTicketByMessageIds, findTicketForMessage, recentActivity,
    loadSlackCredentials, decrypt
  };
}

/** Client-facing description of a channel. Never includes secrets; URL paths embed the (re-readable) token. */
export function describeChannel(row, secrets, env = process.env) {
  const token = secrets?.token;
  const base = {
    id: row.id,
    type: row.channel_type,
    name: row.name,
    isActive: row.is_active,
    receivedCount: row.received_count,
    lastReceivedAt: row.last_received_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    config: {
      defaultCategory: row.config?.default_category || null,
      defaultPriority: row.config?.default_priority || null,
      defaultCreatorId: row.config?.default_creator_id || null,
      allowedSenderDomains: row.config?.allowed_sender_domains || [],
      blockedSenders: row.config?.blocked_senders || [],
      maxPerSenderPerHour: row.config?.max_per_sender_per_hour || null
    }
  };
  if (row.channel_type === 'email') {
    return {
      ...base,
      inboundAddress: inboundAddress(row.config, env),
      customAddress: row.config?.custom_address || null,
      inboundDomainConfigured: Boolean(env.INBOUND_EMAIL_DOMAIN),
      mailgunSigningKeySet: Boolean(secrets?.mailgun_signing_key),
      paths: token
        ? {
            sendgrid: `/api/inbound/email/sendgrid/${token}`,
            mailgun: `/api/inbound/email/mailgun/${token}`,
            postmark: `/api/inbound/email/postmark/${token}`
          }
        : {}
    };
  }
  if (row.channel_type === 'webhook') {
    const preset = getPreset(row.config?.preset);
    return {
      ...base,
      preset: preset.id,
      auth: preset.auth,
      secretSet: Boolean(secrets?.secret),
      paths: token ? { webhook: `/api/inbound/webhooks/${token}` } : {}
    };
  }
  if (row.channel_type === 'form') {
    return {
      ...base,
      form: normalizeFormConfig(row.config?.form),
      allowedOrigins: row.config?.allowed_origins || [],
      maxPerIpPerHour: row.config?.max_per_ip_per_hour || null,
      maxPerHour: row.config?.max_per_hour || null,
      attachmentCaps: normalizeAttachmentCaps(row.config),
      paths: token ? { form: `/api/inbound/forms/${token}`, page: `/submit/${token}` } : {}
    };
  }
  if (row.channel_type === 'teams') {
    return {
      ...base,
      securityTokenSet: Boolean(secrets?.security_token),
      paths: token ? { teams: `/api/inbound/teams/${token}` } : {}
    };
  }
  return { ...base, paths: token ? { slack: `/api/inbound/slack/${token}` } : {} };
}
