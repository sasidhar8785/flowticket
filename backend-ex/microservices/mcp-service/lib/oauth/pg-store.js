/**
 * PostgreSQL store of the OAuth server (tables: migration 391_mcp_oauth.sql). Everything that must be atomic is one statement or
 * one short transaction with a row lock: redeeming a code, rotating a refresh token. Rows come back in camelCase.
 *
 * The contract oauth-server.js relies on (the unit tests implement the same one in memory):
 *   clients     insertClient, getClient
 *   requests    insertRequest, getRequest, bindRequest, setRequestCsrf, consumeRequest
 *   grants      createGrant, getGrant, activateGrant, revokeGrant, revokeGrantsForClient, listGrants, findGrantByToken
 *   codes       insertCode, redeemCode -> { status: 'ok' | 'reused' | 'expired' | 'missing', code }
 *   tokens      insertToken, redeemRefreshToken -> { status: 'ok' | 'reused' | 'expired' | 'client_mismatch' | 'missing', grant, grantId }
 *   tenants     resolveActor, getTenantName, blocks (isClientBlocked, blockClient, unblockClient), listClientsForTenant
 *   upkeep      audit (best effort), cleanup
 */
import { resolveKeyActor } from '../../../../shared/api-key-auth.js';

const asJson = (v, fallback) => {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return fallback; } }
  return v;
};

const client = (r) => r && ({
  clientId: r.client_id,
  clientName: r.client_name,
  redirectUris: asJson(r.redirect_uris, []),
  grantTypes: asJson(r.grant_types, []),
  scope: r.scope,
  clientUri: r.client_uri,
  createdAt: r.created_at,
});
const request = (r) => r && ({
  idHash: r.id_hash, clientId: r.client_id, redirectUri: r.redirect_uri, state: r.state, codeChallenge: r.code_challenge,
  scopes: r.scopes, resource: r.resource, csrfHash: r.csrf_hash, userId: r.user_id, tenantId: r.tenant_id,
  expiresAt: r.expires_at, consumedAt: r.consumed_at,
});
const grant = (r) => r && ({
  id: r.id, tenantId: r.tenant_id, userId: r.user_id, clientId: r.client_id, scopes: r.scopes, resource: r.resource,
  createdAt: r.created_at, activatedAt: r.activated_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at,
});
const code = (r) => r && ({
  codeHash: r.code_hash, grantId: r.grant_id, clientId: r.client_id, redirectUri: r.redirect_uri, codeChallenge: r.code_challenge,
  resource: r.resource, expiresAt: r.expires_at, usedAt: r.used_at,
});

export function createPgOAuthStore(pool) {
  async function inTransaction(fn) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const result = await fn(c);
      await c.query('COMMIT');
      return result;
    } catch (error) {
      await c.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      c.release();
    }
  }

  return {
    // ------------------------------------------------------------------------------------------------- clients
    async insertClient(c) {
      await pool.query(
        `INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris, grant_types, scope, client_uri, software_id, software_version, registered_ip)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8, $9)`,
        [c.clientId, c.clientName, JSON.stringify(c.redirectUris), JSON.stringify(c.grantTypes), c.scope, c.clientUri, c.softwareId, c.softwareVersion, c.registeredIp]
      );
    },
    async getClient(clientId) {
      const { rows } = await pool.query('SELECT * FROM mcp_oauth_clients WHERE client_id = $1', [clientId]);
      return client(rows[0]);
    },

    // ------------------------------------------------------------------------------------------------ requests
    async insertRequest(r) {
      await pool.query(
        `INSERT INTO mcp_oauth_requests (id_hash, client_id, redirect_uri, state, code_challenge, scopes, resource, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [r.idHash, r.clientId, r.redirectUri, r.state, r.codeChallenge, r.scopes, r.resource, r.expiresAt]
      );
    },
    async getRequest(idHash) {
      const { rows } = await pool.query('SELECT * FROM mcp_oauth_requests WHERE id_hash = $1', [idHash]);
      return request(rows[0]);
    },
    /** First person to open a request owns it; anyone else is refused. */
    async bindRequest(idHash, { userId, tenantId }) {
      const { rowCount } = await pool.query(
        `UPDATE mcp_oauth_requests SET user_id = $2, tenant_id = $3
          WHERE id_hash = $1 AND consumed_at IS NULL AND expires_at > NOW() AND (user_id IS NULL OR user_id = $2)`,
        [idHash, userId, tenantId]
      );
      return rowCount === 1;
    },
    async setRequestCsrf(idHash, csrfHash) {
      await pool.query('UPDATE mcp_oauth_requests SET csrf_hash = $2 WHERE id_hash = $1', [idHash, csrfHash]);
    },
    /** Single use: exactly one caller gets `true`. */
    async consumeRequest(idHash, userId) {
      const { rowCount } = await pool.query(
        `UPDATE mcp_oauth_requests SET consumed_at = NOW()
          WHERE id_hash = $1 AND user_id = $2 AND consumed_at IS NULL AND expires_at > NOW()`,
        [idHash, userId]
      );
      return rowCount === 1;
    },

    // -------------------------------------------------------------------------------------------------- grants
    async createGrant(g) {
      await pool.query(
        `INSERT INTO mcp_oauth_grants (id, tenant_id, user_id, client_id, scopes, resource) VALUES ($1, $2, $3, $4, $5, $6)`,
        [g.id, g.tenantId, g.userId, g.clientId, g.scopes, g.resource]
      );
    },
    async getGrant(id) {
      if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
      const { rows } = await pool.query('SELECT * FROM mcp_oauth_grants WHERE id = $1', [id]);
      return grant(rows[0]);
    },
    /** Marks the grant live once its code was exchanged. null when it was revoked in the meantime. */
    async activateGrant(id) {
      const { rows } = await pool.query(
        'UPDATE mcp_oauth_grants SET activated_at = COALESCE(activated_at, NOW()) WHERE id = $1 AND revoked_at IS NULL RETURNING *',
        [id]
      );
      return grant(rows[0]);
    },
    /** Revokes a grant and removes its tokens. Idempotent. */
    async revokeGrant(id, { reason, by = null }) {
      await inTransaction(async (c) => {
        await c.query(
          'UPDATE mcp_oauth_grants SET revoked_at = NOW(), revoked_by = $3, revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL',
          [id, reason, by]
        );
        await c.query('DELETE FROM mcp_oauth_tokens WHERE grant_id = $1', [id]);
      });
    },
    async revokeGrantsForClient(tenantId, clientId, { by = null } = {}) {
      return inTransaction(async (c) => {
        const { rows } = await c.query(
          `UPDATE mcp_oauth_grants SET revoked_at = NOW(), revoked_by = $3, revoked_reason = 'admin_block'
            WHERE tenant_id = $1 AND client_id = $2 AND revoked_at IS NULL RETURNING id, activated_at`,
          [tenantId, clientId, by]
        );
        if (rows.length) await c.query('DELETE FROM mcp_oauth_tokens WHERE grant_id = ANY($1::uuid[])', [rows.map((r) => r.id)]);
        return rows.filter((r) => r.activated_at).length;
      });
    },
    async listGrants({ tenantId, userId = null }) {
      const { rows } = await pool.query(
        `SELECT g.*, c.client_name, c.redirect_uris, u.name AS user_name, u.email AS user_email, tm.role::text AS user_role
           FROM mcp_oauth_grants g
           JOIN mcp_oauth_clients c ON c.client_id = g.client_id
           JOIN users u ON u.id = g.user_id
           LEFT JOIN tenant_memberships tm ON tm.user_id = g.user_id AND tm.tenant_id = g.tenant_id
          WHERE g.tenant_id = $1 AND g.activated_at IS NOT NULL AND g.revoked_at IS NULL
            AND ($2::uuid IS NULL OR g.user_id = $2::uuid)
          ORDER BY COALESCE(g.last_used_at, g.created_at) DESC
          LIMIT 500`,
        [tenantId, userId]
      );
      return rows.map((r) => ({ ...grant(r), clientName: r.client_name, redirectUris: asJson(r.redirect_uris, []), userName: r.user_name, userEmail: r.user_email, userRole: r.user_role }));
    },
    async findGrantByToken(tokenHash) {
      const { rows } = await pool.query(
        `SELECT g.id, g.client_id FROM mcp_oauth_tokens t JOIN mcp_oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = $1`,
        [tokenHash]
      );
      return rows[0] ? { grantId: rows[0].id, clientId: rows[0].client_id } : null;
    },

    // --------------------------------------------------------------------------------------------------- codes
    async insertCode(c) {
      await pool.query(
        `INSERT INTO mcp_oauth_codes (code_hash, grant_id, client_id, redirect_uri, code_challenge, resource, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [c.codeHash, c.grantId, c.clientId, c.redirectUri, c.codeChallenge, c.resource, c.expiresAt]
      );
    },
    /** Atomic: the code row is locked, so of two simultaneous redemptions one gets 'ok' and the other 'reused'. */
    async redeemCode(codeHash) {
      return inTransaction(async (c) => {
        const { rows } = await c.query('SELECT *, (expires_at <= NOW()) AS expired FROM mcp_oauth_codes WHERE code_hash = $1 FOR UPDATE', [codeHash]);
        const row = rows[0];
        if (!row) return { status: 'missing' };
        if (row.used_at) return { status: 'reused', code: code(row) };
        await c.query('UPDATE mcp_oauth_codes SET used_at = NOW() WHERE code_hash = $1', [codeHash]);
        return { status: row.expired ? 'expired' : 'ok', code: code(row) };
      });
    },

    // -------------------------------------------------------------------------------------------------- tokens
    async insertToken(t) {
      await pool.query('INSERT INTO mcp_oauth_tokens (grant_id, kind, token_hash, expires_at) VALUES ($1, $2, $3, $4)', [t.grantId, t.kind, t.hash, t.expiresAt]);
    },
    /** Rotation: the old refresh token is marked used in the same transaction that checks it. */
    async redeemRefreshToken(tokenHash, { clientId }) {
      return inTransaction(async (c) => {
        const { rows } = await c.query(
          `SELECT t.id AS token_id, t.used_at, (t.expires_at <= NOW()) AS expired, g.*
             FROM mcp_oauth_tokens t JOIN mcp_oauth_grants g ON g.id = t.grant_id
            WHERE t.token_hash = $1 AND t.kind = 'refresh' FOR UPDATE OF t`,
          [tokenHash]
        );
        const row = rows[0];
        if (!row) return { status: 'missing' };
        if (row.used_at) return { status: 'reused', grantId: row.id };
        if (row.revoked_at || !row.activated_at) return { status: 'missing' };
        if (row.client_id !== clientId) return { status: 'client_mismatch' };
        await c.query('UPDATE mcp_oauth_tokens SET used_at = NOW() WHERE id = $1', [row.token_id]);
        if (row.expired) return { status: 'expired' };
        return { status: 'ok', grant: grant(row) };
      });
    },

    // -------------------------------------------------------------------------------------------- organization
    resolveActor: (tenantId, userId) => resolveKeyActor(pool, { acts_as_user_id: userId, tenant_id: tenantId }),
    async getTenantName(tenantId) {
      const { rows } = await pool.query('SELECT name FROM tenants WHERE id = $1', [tenantId]);
      return rows[0]?.name || null;
    },
    async isClientBlocked(tenantId, clientId) {
      const { rowCount } = await pool.query('SELECT 1 FROM mcp_oauth_client_blocks WHERE tenant_id = $1 AND client_id = $2', [tenantId, clientId]);
      return rowCount > 0;
    },
    async blockClient(tenantId, clientId, by) {
      await pool.query(
        `INSERT INTO mcp_oauth_client_blocks (tenant_id, client_id, blocked_by) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, client_id) DO UPDATE SET blocked_by = EXCLUDED.blocked_by, blocked_at = NOW()`,
        [tenantId, clientId, by]
      );
    },
    async unblockClient(tenantId, clientId) {
      await pool.query('DELETE FROM mcp_oauth_client_blocks WHERE tenant_id = $1 AND client_id = $2', [tenantId, clientId]);
    },
    /** Apps with at least one connection in this organization, plus the ones its administrators blocked. */
    async listClientsForTenant(tenantId) {
      const { rows } = await pool.query(
        `SELECT c.client_id, c.client_name, c.redirect_uris, c.created_at,
                COUNT(g.id) FILTER (WHERE g.activated_at IS NOT NULL AND g.revoked_at IS NULL) AS active_grants,
                MAX(g.last_used_at) AS last_used_at, b.blocked_at
           FROM mcp_oauth_clients c
           LEFT JOIN mcp_oauth_grants g ON g.client_id = c.client_id AND g.tenant_id = $1 AND g.activated_at IS NOT NULL
           LEFT JOIN mcp_oauth_client_blocks b ON b.client_id = c.client_id AND b.tenant_id = $1
          GROUP BY c.client_id, b.blocked_at
         HAVING COUNT(g.id) > 0 OR b.blocked_at IS NOT NULL
          ORDER BY MAX(g.last_used_at) DESC NULLS LAST, c.created_at DESC
          LIMIT 200`,
        [tenantId]
      );
      return rows.map((r) => ({ ...client(r), activeGrants: r.active_grants, lastUsedAt: r.last_used_at, blockedAt: r.blocked_at }));
    },

    // --------------------------------------------------------------------------------------------------- upkeep
    /** Best effort: the audit trail must never break a sign-in. Rows are never deleted by this module. */
    async audit({ tenantId, userId, action, resourceId, details, ip }) {
      await pool.query(
        `INSERT INTO audit_logs (tenant_id, user_id, action, resource_type, resource_id, details, ip_address)
         VALUES ($1, $2, $3, 'mcp_oauth', $4, $5::jsonb, NULLIF($6, '')::inet)`,
        [tenantId, userId, action, resourceId || null, JSON.stringify(details || {}), /^[0-9a-f:.]+$/i.test(ip || '') ? ip : '']
      );
    },
    /** Expired requests, codes and tokens, connections that never got past the approval, apps nobody ever approved. */
    async cleanup() {
      await pool.query(`DELETE FROM mcp_oauth_requests WHERE expires_at < NOW() - INTERVAL '1 hour'`);
      await pool.query(`DELETE FROM mcp_oauth_codes WHERE expires_at < NOW() - INTERVAL '1 hour'`);
      await pool.query(`DELETE FROM mcp_oauth_tokens WHERE expires_at < NOW() - INTERVAL '1 day'`);
      await pool.query(`DELETE FROM mcp_oauth_grants WHERE activated_at IS NULL AND created_at < NOW() - INTERVAL '1 day'`);
      await pool.query(`DELETE FROM mcp_oauth_grants WHERE revoked_at < NOW() - INTERVAL '30 days'`);
      await pool.query(
        `DELETE FROM mcp_oauth_clients c WHERE c.created_at < NOW() - INTERVAL '1 day'
            AND NOT EXISTS (SELECT 1 FROM mcp_oauth_grants g WHERE g.client_id = c.client_id)
            AND NOT EXISTS (SELECT 1 FROM mcp_oauth_client_blocks b WHERE b.client_id = c.client_id)`
      );
    },
  };
}
