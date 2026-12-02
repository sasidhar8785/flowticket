/**
 * Persistence of MCP servers and their audit trail (tables of migration 380). Every query is scoped by tenant_id, and the
 * credential is encrypted with shared/secret-box.js using "mcp:<tenant>:<server>" as additional authenticated data, so a
 * ciphertext copied to another row or tenant does not decrypt.
 */
import crypto from 'node:crypto';
import { seal, open, isSecretBoxConfigured } from '../../../../shared/secret-box.js';

const COLUMNS = `id, tenant_id, name, url, transport, auth_type, auth_header_name, encrypted_secret, enabled, tools, tools_fetched_at,
  server_info, last_status, last_error, last_checked_at, last_call_at, last_call_tool, last_call_status, last_call_ms, created_at, updated_at`;

const aad = (tenantId, serverId) => `mcp:${tenantId}:${serverId}`;

export class DuplicateServerNameError extends Error {
  constructor() {
    super('A server with this name already exists');
    this.name = 'DuplicateServerNameError';
  }
}

export function createMcpStore({ pool, env = process.env }) {
  const canEncrypt = () => isSecretBoxConfigured(env);

  async function list(tenantId) {
    const r = await pool.query(`SELECT ${COLUMNS} FROM mcp_client_servers WHERE tenant_id = $1 ORDER BY LOWER(name)`, [tenantId]);
    return r.rows;
  }

  async function get(tenantId, id) {
    const r = await pool.query(`SELECT ${COLUMNS} FROM mcp_client_servers WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
    return r.rows[0] || null;
  }

  async function create(tenantId, userId, { name, url, transport, authType, authHeaderName, secret, enabled }) {
    const id = crypto.randomUUID();
    const encrypted = authType !== 'none' && secret ? seal(secret, aad(tenantId, id), env) : null;
    try {
      const r = await pool.query(
        `INSERT INTO mcp_client_servers (id, tenant_id, name, url, transport, auth_type, auth_header_name, encrypted_secret, enabled, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) RETURNING ${COLUMNS}`,
        [id, tenantId, name, url, transport, authType, authType === 'header' ? authHeaderName : null, encrypted, enabled, userId]
      );
      return r.rows[0];
    } catch (error) {
      if (error.code === '23505') throw new DuplicateServerNameError();
      throw error;
    }
  }

  /**
   * @param {object} patch only the keys present are changed. `secret`: a new value replaces the stored one, undefined keeps it.
   * Changing the address, transport or credential invalidates the cached tool list status (the next test refreshes it).
   */
  async function update(tenantId, userId, existing, patch) {
    const next = {
      name: patch.name ?? existing.name,
      url: patch.url ?? existing.url,
      transport: patch.transport ?? existing.transport,
      authType: patch.authType ?? existing.auth_type,
      authHeaderName: patch.authHeaderName ?? existing.auth_header_name,
      enabled: patch.enabled ?? existing.enabled
    };
    let encrypted = existing.encrypted_secret;
    if (next.authType === 'none') encrypted = null;
    else if (patch.secret) encrypted = seal(patch.secret, aad(tenantId, existing.id), env);
    const connectionChanged = next.url !== existing.url || next.transport !== existing.transport || next.authType !== existing.auth_type
      || next.authHeaderName !== existing.auth_header_name || Boolean(patch.secret);
    try {
      const r = await pool.query(
        `UPDATE mcp_client_servers
            SET name = $3, url = $4, transport = $5, auth_type = $6, auth_header_name = $7, encrypted_secret = $8, enabled = $9,
                last_status = CASE WHEN $10 THEN NULL ELSE last_status END,
                last_error = CASE WHEN $10 THEN NULL ELSE last_error END,
                updated_by = $11, updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2 RETURNING ${COLUMNS}`,
        [existing.id, tenantId, next.name, next.url, next.transport, next.authType, next.authType === 'header' ? next.authHeaderName : null, encrypted, next.enabled, connectionChanged, userId]
      );
      return r.rows[0] || null;
    } catch (error) {
      if (error.code === '23505') throw new DuplicateServerNameError();
      throw error;
    }
  }

  async function remove(tenantId, id) {
    const r = await pool.query('DELETE FROM mcp_client_servers WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
    return r.rowCount > 0;
  }

  /** Decrypted credential of a server row (null when it has none). Throws when the key is missing or the row was tampered with. */
  function secretOf(row) {
    if (!row.encrypted_secret) return null;
    return open(row.encrypted_secret, aad(row.tenant_id, row.id), env);
  }

  /** Store a fresh tool list; the admin's enabled choice survives for tools that still exist, new tools start disabled. */
  async function saveTools(tenantId, row, { tools, serverInfo }) {
    const previous = new Map((Array.isArray(row.tools) ? row.tools : []).map((t) => [t.name, t.enabled === true]));
    const merged = tools.map((t) => ({ ...t, enabled: previous.get(t.name) === true }));
    const r = await pool.query(
      `UPDATE mcp_client_servers SET tools = $3, server_info = $4, tools_fetched_at = NOW(), last_status = 'connected', last_error = NULL,
              last_checked_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2 RETURNING ${COLUMNS}`,
      [row.id, tenantId, JSON.stringify(merged), serverInfo ? JSON.stringify(serverInfo) : null]
    );
    return r.rows[0] || null;
  }

  async function setEnabledTools(tenantId, row, enabledNames) {
    const wanted = new Set(enabledNames);
    const tools = (Array.isArray(row.tools) ? row.tools : []).map((t) => ({ ...t, enabled: wanted.has(t.name) }));
    const r = await pool.query(
      'UPDATE mcp_client_servers SET tools = $3, updated_at = NOW() WHERE id = $1 AND tenant_id = $2 RETURNING ' + COLUMNS,
      [row.id, tenantId, JSON.stringify(tools)]
    );
    return r.rows[0] || null;
  }

  async function recordFailure(tenantId, id, message) {
    await pool.query(
      `UPDATE mcp_client_servers SET last_status = 'error', last_error = $3, last_checked_at = NOW() WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId, String(message).slice(0, 500)]
    );
  }

  /** Audit entry for a call or a connection test. Never stores argument values, results or credentials. */
  async function logCall(entry) {
    try {
      await pool.query(
        `INSERT INTO mcp_client_call_log (tenant_id, server_id, server_name, tool_name, operation, source, actor_user_id, ticket_id, workflow_id, status, error_message, duration_ms, argument_names, result_bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          entry.tenantId, entry.serverId || null, entry.serverName || null, entry.toolName || null, entry.operation || 'call_tool', entry.source || 'api',
          entry.actorUserId || null, entry.ticketId ? String(entry.ticketId).slice(0, 50) : null, entry.workflowId ? String(entry.workflowId).slice(0, 100) : null,
          entry.status, entry.errorMessage ? String(entry.errorMessage).slice(0, 500) : null, entry.durationMs ?? null,
          JSON.stringify(entry.argumentNames || []), entry.resultBytes ?? null
        ]
      );
    } catch (error) {
      console.error(`Failed to write the MCP audit log: ${error.message}`);
    }
  }

  async function touchLastCall(tenantId, id, { tool, status, durationMs }) {
    try {
      await pool.query(
        `UPDATE mcp_client_servers SET last_call_at = NOW(), last_call_tool = $3, last_call_status = $4, last_call_ms = $5 WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId, String(tool).slice(0, 200), status, durationMs]
      );
    } catch (error) {
      console.error(`Failed to update the MCP last-call status: ${error.message}`);
    }
  }

  async function recentCalls(tenantId, serverId, limit) {
    const r = await pool.query(
      `SELECT tool_name, operation, source, status, error_message, duration_ms, result_bytes, created_at
         FROM mcp_client_call_log WHERE tenant_id = $1 AND server_id = $2 ORDER BY created_at DESC, id DESC LIMIT $3`,
      [tenantId, serverId, limit]
    );
    return r.rows;
  }

  return { canEncrypt, list, get, create, update, remove, secretOf, saveTools, setEnabledTools, recordFailure, logCall, touchLastCall, recentCalls };
}
