/**
 * Service-to-service CMDB write for the workflow action "cmdb_update" (X-Service-Key + X-Tenant-Id, see
 * shared/service-key.cjs). Changes one configuration item of the calling tenant and writes an audit_logs row
 * (shown in the CMDB audit log) in the same transaction. Not reachable through the gateway.
 */
import express from 'express';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { requireServiceKey } = require('../../shared/service-key.cjs');

export const CI_FIELDS = ['status', 'owner', 'maintenance_window', 'notes'];
export const CI_STATUSES = ['active', 'inactive', 'maintenance', 'decommissioned'];
const STATUS_ALIASES = { retired: 'decommissioned', 'in maintenance': 'maintenance', under_maintenance: 'maintenance', disabled: 'inactive', enabled: 'active', online: 'active', offline: 'inactive' };
const MAX_LEN = { owner: 200, maintenance_window: 300, notes: 4000 };

/** Validate {field, value}. Returns { error } or { field, value }. */
export function parseCiChange(body = {}) {
  const field = String(body.field ?? '').trim().toLowerCase();
  if (!CI_FIELDS.includes(field)) return { error: `field must be one of ${CI_FIELDS.join(', ')}` };
  const raw = body.value === undefined || body.value === null ? '' : String(body.value).trim();
  if (field === 'status') {
    const key = raw.toLowerCase().replace(/[\s-]+/g, '_');
    const status = STATUS_ALIASES[raw.toLowerCase()] || STATUS_ALIASES[key] || key;
    if (!CI_STATUSES.includes(status)) return { error: `status must be one of ${CI_STATUSES.join(', ')}` };
    return { field, value: status };
  }
  if (raw.length > MAX_LEN[field]) return { error: `${field} is too long (max ${MAX_LEN[field]} characters)` };
  return { field, value: raw };
}

export function createInternalCmdbRoutes({ pool, logger = console }) {
  const router = express.Router();

  router.post('/internal/ci-update', requireServiceKey, async (req, res) => {
    const { tenantId, actorUserId } = req.serviceCall;
    const token = String(req.body?.item ?? '').trim();
    if (!token) return res.status(400).json({ success: false, error: 'item (configuration item id or name) is required' });
    const change = parseCiChange(req.body);
    if (change.error) return res.status(400).json({ success: false, error: change.error });
    const itemType = String(req.body?.itemType ?? '').trim().toLowerCase();
    const context = req.body?.context && typeof req.body.context === 'object' ? req.body.context : {};

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query(
        `SELECT id, name, type, status, properties FROM configuration_items
          WHERE tenant_id = $1 AND (id::text = $2 OR LOWER(name) = LOWER($2)) LIMIT 5 FOR UPDATE`,
        [tenantId, token]
      );
      let candidates = found.rows;
      if (candidates.length > 1 && itemType) {
        const narrowed = candidates.filter((c) => String(c.type).toLowerCase().includes(itemType));
        if (narrowed.length > 0) candidates = narrowed;
      }
      if (candidates.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ success: false, error: `Configuration item "${token}" does not exist in this tenant (matched by id or exact name)` }); }
      if (candidates.length > 1) { await client.query('ROLLBACK'); return res.status(409).json({ success: false, error: `Configuration item name "${token}" is ambiguous; use the id` }); }
      const ci = candidates[0];
      const props = ci.properties && typeof ci.properties === 'object' ? ci.properties : {};

      const current = change.field === 'status' ? ci.status : (props[change.field] ?? null);
      if (String(current ?? '') === change.value) {
        // nothing to change: no write, no audit row
        await client.query('ROLLBACK');
        return res.json({ success: true, data: { id: ci.id, name: ci.name, type: ci.type, field: change.field, oldValue: current, newValue: change.value, changed: false } });
      }

      let oldValue;
      if (change.field === 'status') {
        oldValue = ci.status;
        await client.query('UPDATE configuration_items SET status = $3::ci_status, updated_at = NOW() WHERE id = $1 AND tenant_id = $2', [ci.id, tenantId, change.value]);
      } else {
        oldValue = props[change.field] ?? null;
        await client.query(
          `UPDATE configuration_items SET properties = COALESCE(properties, '{}'::jsonb) || jsonb_build_object($3::text, $4::text), updated_at = NOW()
            WHERE id = $1 AND tenant_id = $2`,
          [ci.id, tenantId, change.field, change.value]
        );
      }
      await client.query(
        `INSERT INTO audit_logs (tenant_id, user_id, action, resource_type, resource_id, old_values, new_values, details)
         VALUES ($1, $2, 'update', 'configuration_item', $3, $4, $5, $6)`,
        [tenantId, actorUserId, String(ci.id), JSON.stringify({ [change.field]: oldValue }), JSON.stringify({ [change.field]: change.value }),
          JSON.stringify({ source: 'workflow', ...Object.fromEntries(['workflowId', 'executionId', 'ticketId'].filter((k) => context[k]).map((k) => [k, String(context[k]).slice(0, 100)])), name: ci.name })]
      );
      await client.query('COMMIT');
      return res.json({ success: true, data: { id: ci.id, name: ci.name, type: ci.type, field: change.field, oldValue, newValue: change.value, changed: String(oldValue ?? '') !== change.value } });
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* connection gone */ }
      logger.error?.('internal ci-update failed:', error);
      return res.status(500).json({ success: false, error: 'Could not update the configuration item' });
    } finally {
      client.release();
    }
  });

  return router;
}
