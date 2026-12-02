/**
 * Per-tenant workflow settings, stored in tenant_settings.settings (JSONB, one row per tenant).
 * Currently: workflowCustomScriptsEnabled (custom_script actions run only when this is true).
 */
export function createTenantSettings({ db }) {
  return {
    /** The tenant's settings object ({} when the tenant has no row). Not cached: a switch takes effect immediately. */
    async get(tenantId) {
      const res = await db.query('SELECT settings FROM tenant_settings WHERE tenant_id = $1', [tenantId]);
      const raw = res.rows[0]?.settings;
      if (!raw) return {};
      if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
      return raw;
    },
    /** Merge `patch` into the tenant's settings (creates the row when missing). */
    async set(tenantId, patch) {
      await db.query(
        `INSERT INTO tenant_settings (tenant_id, settings) VALUES ($1, $2::jsonb)
         ON CONFLICT (tenant_id) DO UPDATE SET settings = COALESCE(tenant_settings.settings, '{}'::jsonb) || $2::jsonb, updated_at = NOW()`,
        [tenantId, JSON.stringify(patch)]
      );
    }
  };
}
