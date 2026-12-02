/**
 * Best-effort row in tenant_audit_logs (Settings > Audit logs). `details` must hold names and flags only: never a secret,
 * a prompt or a message body. Never throws; an audit failure must not undo or block the action it describes.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_KEY_RE = /(pass(word)?|secret|token|api[-_]?key|authorization|credential)/i;

/** Drops any property whose NAME looks like a secret (defence in depth, callers should not pass them anyway). */
export function stripSecrets(value, depth = 0) {
  if (depth > 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => stripSecrets(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    if (SECRET_KEY_RE.test(k) && typeof v !== 'boolean') continue; // flags like keyChanged: true are fine
    out[k] = stripSecrets(v, depth + 1);
  }
  return out;
}

export async function recordTenantAudit(pool, { tenantId, user, action, entityType, details, ip }, log = console) {
  try {
    await pool.query(
      `INSERT INTO tenant_audit_logs (tenant_id, user_id, user_email, action, action_category, entity_type, details, ip_address)
       VALUES ($1, $2, $3, $4, 'settings', $5, $6, $7)`,
      [tenantId, user?.id && UUID_RE.test(String(user.id)) ? user.id : null, user?.email || null, action, entityType, JSON.stringify(stripSecrets(details || {})), ip && /^[0-9a-f:.]+$/i.test(ip) ? ip : null]
    );
  } catch (error) {
    log.warn?.(`audit row not written: ${error.message}`);
  }
}
