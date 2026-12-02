/**
 * Custom field features beyond the basic definitions CRUD in server.js. The ticket-service owns custom fields
 * (custom_field_definitions / custom_field_values / data sources), so these live here and the gateway forwards them
 * through its generic /api/custom-fields rule.
 *
 *   GET    /custom-fields/dynamic                 list fields (UI shape)              ?category=
 *   POST   /custom-fields/dynamic                 create                               (admin)
 *   GET    /custom-fields/dynamic/:id
 *   PUT    /custom-fields/dynamic/:id             update                               (admin)
 *   DELETE /custom-fields/dynamic/:id                                                  (admin)
 *   GET    /custom-fields/dynamic/:id/data        selectable options (static or cached data source)   ?search&limit&include=<value>
 *   POST   /custom-fields/dynamic/:id/validate    { value } -> { isValid, error? }
 *   GET    /custom-fields/templates               built-in field sets                  ?category=
 *   POST   /custom-fields/templates/:id/apply     create the missing fields of a set   (admin)
 *   GET    /custom-fields/analytics               usage per field                      ?fieldId=
 *   GET    /custom-fields/export/json             portable JSON of the tenant's fields ?category=
 *   POST   /custom-fields/import/json             { fields: [...], mode?: 'skip'|'update', dryRun? }   (admin)
 *   GET    /custom-fields/validate-name           ?name&category&excludeId -> { isUnique, suggestion? }
 *
 * A "dynamic" field is a row of custom_field_definitions. Properties the table has no column for (description, validation,
 * display hints, the UI field type when it differs from the enum) are kept in the field_config jsonb column.
 */

import { successResponse } from '../shared/utils.js';
import { TENANT_ADMIN_ROLES } from '../shared/auth.js';
import { FIELD_TEMPLATES, getTemplate } from './custom-field-templates.js';
import { refreshDataSourceCache, readCachedOptions } from './data-sources-routes.js';
import { DataSourceError } from './data-source-fetch.js';
import { toDefinitionView, isFieldActive, isStaffOnly, appliesToCategory } from './lib/custom-field-values.js';
import { isCustomer } from './lib/permissions.js';
import { UI_TO_DB, DB_TO_UI, dbTypeToUi, validateFieldValue } from '../../shared/custom-field-validation.js';

export { dbTypeToUi, validateFieldValue };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IMPORT_FIELDS = 500;

export const UI_FIELD_TYPES = Object.keys(UI_TO_DB);
const TYPE_ALIASES = { multi_select: 'multiselect', boolean: 'checkbox' };

/** Drop null/undefined keys (null means "clear" in a partial update). */
const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, val]) => val !== null && val !== undefined));

/**
 * The older /custom-fields/definitions API speaks column names (field_type, required, order_index, options, ...).
 * Turn such a body into the UI shape normalizeFieldInput() understands; keys that are absent stay absent.
 */
export function legacyBodyToInput(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const map = {
    name: 'name', field_type: 'fieldType', required: 'isRequired', is_required: 'isRequired', order_index: 'displayOrder',
    display_order: 'displayOrder', category: 'category', description: 'description', default_value: 'defaultValue', validation_rules: 'validation',
    is_active: 'isActive', staff_only: 'staffOnly', data_source_id: 'dataSourceId',
  };
  const out = {};
  for (const [from, to] of Object.entries(map)) if (b[from] !== undefined) out[to] = b[from];
  if (b.ui_type !== undefined) out.fieldType = b.ui_type;
  if (b.options !== undefined) out.staticOptions = b.options === null ? [] : Array.isArray(b.options) ? b.options : Array.isArray(b.options?.options) ? b.options.options : b.options;
  if (Array.isArray(out.staticOptions)) out.staticOptions = out.staticOptions.map((o) => (o && typeof o === 'object' ? o.value ?? o.label : o));
  if (out.validation === '') out.validation = null;
  return out;
}

export const uiTypeToDb = (type) => UI_TO_DB[type] || null;

export const slugify = (name) => String(name).toLowerCase().trim().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');

/** custom_field_definitions row -> DynamicCustomField (the shape the settings UI uses). */
export function rowToDynamic(row) {
  const cfg = row.field_config || {};
  const options = Array.isArray(row.options) ? row.options : [];
  return {
    id: row.id,
    name: row.name,
    fieldKey: cfg.fieldKey || slugify(row.name),
    fieldType: dbTypeToUi(row.field_type, cfg),
    category: row.category || '',
    description: cfg.description || undefined,
    isRequired: Boolean(row.required),
    isUnique: cfg.isUnique || undefined,
    isActive: cfg.isActive !== false,
    staffOnly: cfg.visibility === 'staff',
    defaultValue: cfg.defaultValue ?? undefined,
    displayOrder: row.order_index ?? 0,
    staticOptions: options.length ? options.map((o) => (o && typeof o === 'object' ? String(o.label ?? o.value) : String(o))) : undefined,
    dataSourceId: row.data_source_id || undefined,
    validation: cfg.validation || undefined,
    display: cfg.display || undefined,
    businessRules: cfg.businessRules || undefined,
    tenantId: row.tenant_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: cfg.createdBy || ''
  };
}

/**
 * Validate + normalise user input (UI shape) for create/update/import.
 * @returns {{ errors: string[], value: object }} value: columns { name, field_type, options, required, order_index, category, data_source_id, field_config }
 */
export function normalizeFieldInput(input, { partial = false } = {}) {
  const errors = [];
  const v = {};
  const cfg = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { errors: ['field must be an object'], value: {} };

  if (!partial || input.name !== undefined) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) errors.push('name is required');
    else if (name.length > 100) errors.push('name must be at most 100 characters');
    else v.name = name;
  }
  if (!partial || input.fieldType !== undefined) {
    const db = uiTypeToDb(input.fieldType);
    if (!db) errors.push(`fieldType must be one of: ${UI_FIELD_TYPES.join(', ')}`);
    else {
      v.field_type = db;
      // Remember the UI type only when the enum value alone would read back differently (dynamic_select, file, ...).
      const canonical = TYPE_ALIASES[input.fieldType] || input.fieldType;
      cfg.uiType = (DB_TO_UI[db] || db) !== canonical ? canonical : null;
    }
  }
  if (input.category !== undefined) {
    if (input.category !== null && (typeof input.category !== 'string' || input.category.length > 100)) errors.push('category must be a string of at most 100 characters');
    else v.category = input.category ? input.category.trim() : null;
  }
  if (input.isRequired !== undefined) v.required = Boolean(input.isRequired);
  if (input.displayOrder !== undefined) {
    const n = Number(input.displayOrder);
    if (Number.isInteger(n) && n >= 0 && n < 100000) v.order_index = n;
    else errors.push('displayOrder must be a non-negative integer');
  }
  if (input.staticOptions !== undefined) {
    if (!Array.isArray(input.staticOptions) || input.staticOptions.length > 500 || input.staticOptions.some((o) => typeof o !== 'string' || !o.trim() || o.length > 200)) {
      errors.push('staticOptions must be an array of up to 500 non-empty strings');
    } else v.options = [...new Set(input.staticOptions.map((o) => o.trim()))];
  }
  if (input.dataSourceId !== undefined) {
    if (input.dataSourceId === null || input.dataSourceId === '') v.data_source_id = null;
    else if (typeof input.dataSourceId === 'string' && UUID_RE.test(input.dataSourceId)) v.data_source_id = input.dataSourceId;
    else errors.push('dataSourceId must be a data source id');
  }
  for (const key of ['description', 'fieldKey']) {
    if (input[key] === null) cfg[key] = null; // null clears the value
    else if (input[key] !== undefined) {
      if (typeof input[key] !== 'string' || input[key].length > 500) errors.push(`${key} must be a string of at most 500 characters`);
      else cfg[key] = input[key].trim();
    }
  }
  if (input.isUnique !== undefined) cfg.isUnique = Boolean(input.isUnique);
  if (input.isActive !== undefined) cfg.isActive = Boolean(input.isActive);
  if (input.staffOnly !== undefined) cfg.visibility = input.staffOnly ? 'staff' : null;
  if (input.defaultValue !== undefined) {
    const dv = input.defaultValue;
    const simple = dv === null || ['string', 'number', 'boolean'].includes(typeof dv);
    const list = Array.isArray(dv) && dv.length <= 100 && dv.every((x) => typeof x === 'string' && x.length <= 200);
    if (!simple && !list) errors.push('defaultValue must be a text, number, yes/no value or a list of text values');
    else cfg.defaultValue = dv === '' ? null : dv;
  }
  for (const key of ['validation', 'display', 'businessRules']) {
    if (input[key] !== undefined) {
      if (input[key] === null || (typeof input[key] === 'object' && !Array.isArray(input[key]) && JSON.stringify(input[key]).length <= 5000)) cfg[key] = input[key];
      else errors.push(`${key} must be an object`);
    }
  }
  if (cfg.validation?.pattern !== undefined) {
    try {
      if (typeof cfg.validation.pattern !== 'string' || cfg.validation.pattern.length > 200) throw new Error('too long');
      new RegExp(cfg.validation.pattern);
    } catch {
      errors.push('validation.pattern must be a valid regular expression of at most 200 characters');
    }
  }
  if (cfg.validation && typeof cfg.validation === 'object') {
    for (const key of ['min', 'max', 'minLength', 'maxLength']) {
      const x = cfg.validation[key];
      if (x !== undefined && x !== null && x !== '' && !Number.isFinite(Number(x))) errors.push(`validation.${key} must be a number`);
    }
    const { min, max, minLength, maxLength } = cfg.validation;
    const num = (x) => (x === undefined || x === null || x === '' ? null : Number(x));
    if (num(min) !== null && num(max) !== null && num(min) > num(max)) errors.push('The smallest allowed number is larger than the largest');
    if (num(minLength) !== null && num(maxLength) !== null && num(minLength) > num(maxLength)) errors.push('The shortest allowed length is larger than the longest');
  }
  if (!partial) {
    // A dropdown needs somewhere to get its options from.
    const uiType = cfg.uiType || input.fieldType;
    const hasOptions = Array.isArray(v.options) && v.options.length > 0;
    if (['dynamic_select', 'searchable_select', 'cascading_select'].includes(uiType)) {
      if (!v.data_source_id && !hasOptions) errors.push('Choose a data source (or add options) for this dropdown');
    } else if (['select', 'multiselect', 'multi_select'].includes(input.fieldType) && !hasOptions && !v.data_source_id) {
      errors.push('Add at least one option');
    }
    if (cfg.defaultValue !== undefined && cfg.defaultValue !== null && v.field_type) {
      const check = validateFieldValue({ name: v.name || 'Default value', field_type: v.field_type, options: v.options || null, required: false, field_config: { ...cfg, uiType: cfg.uiType || undefined } }, cfg.defaultValue);
      if (!check.isValid) errors.push(`The default value is not valid: ${check.error}`);
    }
  }
  v.field_config = cfg; // null values clear a key on merge (see compact())
  return { errors, value: v };
}

/** First free "<name> 2", "<name> 3", ... given the names already taken (case-insensitive). */
export function suggestName(name, taken) {
  const lower = new Set([...taken].map((n) => String(n).toLowerCase()));
  for (let i = 2; i < 1000; i++) {
    const candidate = `${name} ${i}`;
    if (!lower.has(candidate.toLowerCase())) return candidate;
  }
  return `${name} ${Date.now()}`;
}

export function registerCustomFieldRoutes(app, { pool, authenticateToken, getRequestTenantId }) {
  const send = (res, status, body) => res.status(status).json(body);
  const fail = (res, status, error, extra = {}) => send(res, status, { success: false, error, ...extra });
  const serverError = (res, error, what) => {
    console.error(`custom fields: ${what}: ${error.message}`);
    return fail(res, 500, `Failed to ${what}`);
  };
  const requireAdmin = (req, res, next) =>
    TENANT_ADMIN_ROLES.includes(req.user?.role) ? next() : fail(res, 403, 'Admin access required to change custom fields');
  const idOk = (req, res) => (UUID_RE.test(req.params.id) ? true : (fail(res, 404, 'Custom field not found'), false));

  const loadField = async (tenantId, id) => (await pool.query('SELECT * FROM custom_field_definitions WHERE id = $1 AND tenant_id = $2', [id, tenantId])).rows[0] || null;

  const nameTaken = async (tenantId, name, category, excludeId = null) => {
    const r = await pool.query(
      `SELECT id FROM custom_field_definitions
        WHERE tenant_id = $1 AND lower(name) = lower($2) AND COALESCE(category, '') = COALESCE($3, '')
          AND ($4::uuid IS NULL OR id <> $4)`,
      [tenantId, name, category || null, excludeId]
    );
    return r.rows.length > 0;
  };

  async function insertField(db, tenantId, v) {
    const r = await db.query(
      `INSERT INTO custom_field_definitions
         (tenant_id, name, field_type, options, required, order_index, category, data_source_id, data_source_type, dynamic_options, field_config)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [
        tenantId, v.name, v.field_type, v.options ? JSON.stringify(v.options) : null, v.required ?? false, v.order_index ?? 0,
        v.category ?? null, v.data_source_id ?? null, v.data_source_id ? 'api' : 'none', Boolean(v.data_source_id), JSON.stringify(v.field_config || {})
      ]
    );
    return r.rows[0];
  }

  // ---- dynamic fields ----------------------------------------------------------------------------------------------
  const listFields = async (req, res) => {
    try {
      const params = [getRequestTenantId(req)];
      let where = 'tenant_id = $1';
      if (typeof req.query.category === 'string' && req.query.category) {
        params.push(req.query.category);
        where += ` AND category = $${params.length}`;
      }
      const r = await pool.query(`SELECT * FROM custom_field_definitions WHERE ${where} ORDER BY order_index, name`, params);
      send(res, 200, successResponse(r.rows.map(rowToDynamic)));
    } catch (error) {
      serverError(res, error, 'load custom fields');
    }
  };
  app.get('/custom-fields/dynamic', authenticateToken, listFields);

  /** Create a field from UI-shaped input. */
  const createField = async (req, res, input, { legacy = false } = {}) => {
    try {
      const tenantId = getRequestTenantId(req);
      const { errors, value } = normalizeFieldInput(input);
      if (errors.length) return fail(res, 400, errors.join('; '), { errors });
      value.field_config = compact({ ...value.field_config, createdBy: req.user.userId || req.user.id });
      if (await nameTaken(tenantId, value.name, value.category)) return fail(res, 409, `A field named "${value.name}" already exists in this category`);
      if (value.data_source_id && !(await dataSourceExists(tenantId, value.data_source_id))) return fail(res, 400, 'The data source does not exist');
      if (value.order_index === undefined) {
        value.order_index = Number((await pool.query('SELECT COALESCE(MAX(order_index), 0) AS m FROM custom_field_definitions WHERE tenant_id = $1', [tenantId])).rows[0].m) + 1;
      }
      const row = await insertField(pool, tenantId, value);
      send(res, 201, successResponse(legacy ? toDefinitionView(row) : rowToDynamic(row), 'Custom field created'));
    } catch (error) {
      serverError(res, error, 'create the custom field');
    }
  };

  /** Update a field from partial UI-shaped input. */
  const updateField = async (req, res, input, { legacy = false } = {}) => {
    try {
      if (!idOk(req, res)) return;
      const tenantId = getRequestTenantId(req);
      const existing = await loadField(tenantId, req.params.id);
      if (!existing) return fail(res, 404, 'Custom field not found');
      const { errors, value } = normalizeFieldInput(input, { partial: true });
      if (errors.length) return fail(res, 400, errors.join('; '), { errors });

      const name = value.name ?? existing.name;
      const category = value.category !== undefined ? value.category : existing.category;
      if ((value.name !== undefined || value.category !== undefined) && (await nameTaken(tenantId, name, category, existing.id))) {
        return fail(res, 409, `A field named "${name}" already exists in this category`);
      }
      if (value.data_source_id && !(await dataSourceExists(tenantId, value.data_source_id))) return fail(res, 400, 'The data source does not exist');
      if (value.field_type && value.field_type !== existing.field_type) {
        const used = (await pool.query('SELECT COUNT(*)::int AS n FROM custom_field_values WHERE field_id = $1 AND tenant_id = $2', [existing.id, tenantId])).rows[0].n;
        if (used > 0) return fail(res, 409, `${used} ticket${used === 1 ? ' has' : 's have'} a value for this field, so its type cannot change. Add a new field instead, or turn this one off.`);
      }
      const nextConfig = compact({ ...(existing.field_config || {}), ...value.field_config });
      const nextType = value.field_type ?? existing.field_type;
      const nextOptions = value.options !== undefined ? value.options : existing.options;
      if (nextConfig.defaultValue !== undefined && nextConfig.defaultValue !== null && (value.field_config?.defaultValue !== undefined || value.field_type || value.options !== undefined)) {
        const check = validateFieldValue({ name, field_type: nextType, options: nextOptions, required: false, field_config: nextConfig }, nextConfig.defaultValue);
        if (!check.isValid) return fail(res, 400, `The default value is not valid: ${check.error}`, { errors: [check.error] });
      }
      const dataSourceId = value.data_source_id !== undefined ? value.data_source_id : existing.data_source_id;
      const r = await pool.query(
        `UPDATE custom_field_definitions SET name = $3, field_type = $4, options = $5, required = $6, order_index = $7, category = $8,
                data_source_id = $9, data_source_type = $10, dynamic_options = $11, field_config = $12, updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2 RETURNING *`,
        [
          existing.id, tenantId, name, nextType,
          value.options !== undefined ? JSON.stringify(value.options) : existing.options === null ? null : JSON.stringify(existing.options),
          value.required ?? existing.required, value.order_index ?? existing.order_index, category ?? null,
          dataSourceId, dataSourceId ? existing.data_source_type === 'none' ? 'api' : existing.data_source_type : 'none', Boolean(dataSourceId),
          JSON.stringify(nextConfig)
        ]
      );
      send(res, 200, successResponse(legacy ? toDefinitionView(r.rows[0]) : rowToDynamic(r.rows[0]), 'Custom field updated'));
    } catch (error) {
      serverError(res, error, 'update the custom field');
    }
  };

  const dataSourceExists = async (tenantId, id) => (await pool.query('SELECT 1 FROM custom_field_data_sources WHERE id = $1 AND tenant_id = $2', [id, tenantId])).rowCount > 0;

  app.post('/custom-fields/dynamic', authenticateToken, requireAdmin, (req, res) => createField(req, res, req.body));

  // Moving fields: { ids: [<field id>, ...] } lists the fields in their new order. Registered before /:id.
  app.put('/custom-fields/dynamic/reorder', authenticateToken, requireAdmin, async (req, res) => {
    const client = await pool.connect();
    try {
      const tenantId = getRequestTenantId(req);
      const ids = req.body?.ids;
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > 1000 || ids.some((x) => typeof x !== 'string' || !UUID_RE.test(x)) || new Set(ids).size !== ids.length) {
        return fail(res, 400, 'ids must be a list of field ids without repeats');
      }
      await client.query('BEGIN');
      const known = (await client.query('SELECT id FROM custom_field_definitions WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [tenantId, ids])).rows.length;
      if (known !== ids.length) {
        await client.query('ROLLBACK');
        return fail(res, 404, 'Custom field not found');
      }
      for (const [index, id] of ids.entries()) {
        await client.query('UPDATE custom_field_definitions SET order_index = $3, updated_at = NOW() WHERE id = $1 AND tenant_id = $2', [id, tenantId, index + 1]);
      }
      await client.query('COMMIT');
      send(res, 200, successResponse({ updated: ids.length }, 'Order saved'));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      serverError(res, error, 'save the field order');
    } finally {
      client.release();
    }
  });

  app.get('/custom-fields/dynamic/:id', authenticateToken, async (req, res) => {
    try {
      if (!idOk(req, res)) return;
      const row = await loadField(getRequestTenantId(req), req.params.id);
      if (!row) return fail(res, 404, 'Custom field not found');
      send(res, 200, successResponse(rowToDynamic(row)));
    } catch (error) {
      serverError(res, error, 'load the custom field');
    }
  });

  app.put('/custom-fields/dynamic/:id', authenticateToken, requireAdmin, (req, res) => updateField(req, res, req.body));

  app.delete('/custom-fields/dynamic/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
      if (!idOk(req, res)) return;
      const tenantId = getRequestTenantId(req);
      const used = (await pool.query('SELECT COUNT(*)::int AS n FROM custom_field_values WHERE field_id = $1 AND tenant_id = $2', [req.params.id, tenantId])).rows[0].n;
      const r = await pool.query('DELETE FROM custom_field_definitions WHERE id = $1 AND tenant_id = $2', [req.params.id, tenantId]);
      if (!r.rowCount) return fail(res, 404, 'Custom field not found');
      send(res, 200, successResponse({ valuesRemoved: used }, 'Custom field deleted'));
    } catch (error) {
      serverError(res, error, 'delete the custom field');
    }
  });

  // ---- the older definitions API (column names), used by the ticket forms and the basic field list -----------------------
  // GET is open to everybody (forms need it): customers only get the fields they may see, inactive fields only go to admins who ask.
  app.get('/custom-fields/definitions', authenticateToken, async (req, res) => {
    try {
      const admin = TENANT_ADMIN_ROLES.includes(req.user?.role);
      const customer = isCustomer(req.user);
      const rows = (await pool.query('SELECT * FROM custom_field_definitions WHERE tenant_id = $1 ORDER BY order_index, name', [getRequestTenantId(req)])).rows;
      const category = typeof req.query.category === 'string' && req.query.category ? req.query.category : null;
      const includeInactive = admin && ['true', '1'].includes(String(req.query.includeInactive));
      const list = rows.filter(
        (r) => (includeInactive || isFieldActive(r)) && !(customer && isStaffOnly(r)) && (category === null || appliesToCategory(r, category))
      );
      send(res, 200, successResponse(list.map(toDefinitionView)));
    } catch (error) {
      serverError(res, error, 'load custom field definitions');
    }
  });
  app.post('/custom-fields/definitions', authenticateToken, requireAdmin, (req, res) => createField(req, res, legacyBodyToInput(req.body), { legacy: true }));
  app.put('/custom-fields/definitions/:id', authenticateToken, requireAdmin, (req, res) => updateField(req, res, legacyBodyToInput(req.body), { legacy: true }));
  app.delete('/custom-fields/definitions/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
      if (!idOk(req, res)) return;
      const tenantId = getRequestTenantId(req);
      const used = (await pool.query('SELECT COUNT(*)::int AS n FROM custom_field_values WHERE field_id = $1 AND tenant_id = $2', [req.params.id, tenantId])).rows[0].n;
      const r = await pool.query('DELETE FROM custom_field_definitions WHERE id = $1 AND tenant_id = $2', [req.params.id, tenantId]);
      if (!r.rowCount) return fail(res, 404, 'Custom field not found');
      send(res, 200, successResponse({ valuesRemoved: used }, 'Custom field deleted'));
    } catch (error) {
      serverError(res, error, 'delete the custom field');
    }
  });

  app.get('/custom-fields/dynamic/:id/data', authenticateToken, async (req, res) => {
    try {
      if (!idOk(req, res)) return;
      const tenantId = getRequestTenantId(req);
      const field = await loadField(tenantId, req.params.id);
      // Ticket forms load options too (open to every role), so hidden fields behave as if they did not exist.
      const hidden = field && !TENANT_ADMIN_ROLES.includes(req.user?.role) && (!isFieldActive(field) || (isCustomer(req.user) && isStaffOnly(field)));
      if (!field || hidden) return fail(res, 404, 'Custom field not found');
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

      let items = (Array.isArray(field.options) ? field.options : []).map((o) =>
        o && typeof o === 'object' ? { value: o.value ?? o.label, label: String(o.label ?? o.value) } : { value: o, label: String(o) }
      );
      let source = 'static_options';
      let sourceError = null;
      if (field.data_source_id) {
        // Cached options first; when missing or expired, refresh them from the data source (guarded fetch).
        let fromSource = await readCachedOptions(pool, tenantId, field.data_source_id);
        source = 'data_source_cache';
        if (!fromSource) {
          const ds = (await pool.query('SELECT * FROM custom_field_data_sources WHERE id = $1 AND tenant_id = $2', [field.data_source_id, tenantId])).rows[0];
          try {
            if (!ds) throw new DataSourceError('The data source of this field no longer exists');
            fromSource = (await refreshDataSourceCache(pool, tenantId, ds)).options;
            source = 'data_source_live';
          } catch (error) {
            source = 'data_source_unavailable';
            sourceError = error instanceof DataSourceError ? error.message : 'The data source is unavailable';
            if (!(error instanceof DataSourceError)) console.error(`custom fields: data source refresh failed: ${error.message}`);
          }
        }
        if (fromSource) items = fromSource;
      }
      if (search) items = items.filter((i) => i.label.toLowerCase().includes(search) || String(i.value).toLowerCase().includes(search));
      // ?include=<value> (repeatable): these options are always part of the answer, so the dropdown of a long list can show the
      // label of the value that is already chosen even when it is beyond the first `limit` entries
      const include = [].concat(req.query.include ?? []).filter((v) => typeof v === 'string').slice(0, 50);
      const page = items.slice(0, limit);
      for (const v of include) {
        const hit = items.find((i) => String(i.value) === v);
        if (hit && !page.includes(hit)) page.push(hit);
      }
      send(res, 200, { ...successResponse(page), meta: { total: items.length, source, ...(sourceError && { error: sourceError }) } });
    } catch (error) {
      serverError(res, error, 'load field options');
    }
  });

  app.post('/custom-fields/dynamic/:id/validate', authenticateToken, async (req, res) => {
    try {
      if (!idOk(req, res)) return;
      const field = await loadField(getRequestTenantId(req), req.params.id);
      if (!field) return fail(res, 404, 'Custom field not found');
      send(res, 200, successResponse(validateFieldValue(field, req.body?.value)));
    } catch (error) {
      serverError(res, error, 'validate the value');
    }
  });

  // ---- templates -----------------------------------------------------------------------------------------------------
  const templateView = (t, existingNames) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    category: t.category,
    industry: t.industry,
    isGlobal: true,
    fields: t.fields.map((fld, i) => ({ ...fld, fieldKey: slugify(fld.name), category: t.category, isRequired: Boolean(fld.isRequired), displayOrder: i + 1 })),
    alreadyApplied: t.fields.filter((fld) => existingNames.has(`${t.category.toLowerCase()}\u0000${fld.name.toLowerCase()}`)).length
  });

  app.get('/custom-fields/templates', authenticateToken, async (req, res) => {
    try {
      const r = await pool.query('SELECT lower(name) AS name, lower(COALESCE(category, \'\')) AS category FROM custom_field_definitions WHERE tenant_id = $1', [getRequestTenantId(req)]);
      const names = new Set(r.rows.map((x) => `${x.category}\u0000${x.name}`));
      const category = typeof req.query.category === 'string' ? req.query.category.toLowerCase() : '';
      const list = FIELD_TEMPLATES.filter((t) => !category || t.category.toLowerCase() === category).map((t) => templateView(t, names));
      send(res, 200, successResponse(list));
    } catch (error) {
      serverError(res, error, 'load templates');
    }
  });

  /** Create the fields that do not exist yet (name + category), in one transaction. */
  async function createMissing(tenantId, userId, fields, { category, mode = 'skip', dryRun = false } = {}) {
    const created = [];
    const updated = [];
    const skipped = [];
    const errors = [];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let order = (await client.query('SELECT COALESCE(MAX(order_index), 0) AS m FROM custom_field_definitions WHERE tenant_id = $1', [tenantId])).rows[0].m;
      for (const [index, input] of fields.entries()) {
        const { errors: e, value } = normalizeFieldInput({ ...input, category: category ?? input.category });
        if (e.length) {
          errors.push({ index, name: typeof input?.name === 'string' ? input.name : null, error: e.join('; ') });
          continue;
        }
        const existing = (
          await client.query(
            `SELECT * FROM custom_field_definitions WHERE tenant_id = $1 AND lower(name) = lower($2) AND COALESCE(category, '') = COALESCE($3, '')`,
            [tenantId, value.name, value.category ?? null]
          )
        ).rows[0];
        if (existing && mode !== 'update') {
          skipped.push({ name: value.name, reason: 'already exists' });
          continue;
        }
        if (dryRun) {
          (existing ? updated : created).push({ name: value.name });
          continue;
        }
        if (existing) {
          const merged = compact({ ...(existing.field_config || {}), ...value.field_config });
          const r = await client.query(
            `UPDATE custom_field_definitions SET field_type = $3, options = $4, required = $5, field_config = $6, updated_at = NOW()
              WHERE id = $1 AND tenant_id = $2 RETURNING *`,
            [existing.id, tenantId, value.field_type, value.options ? JSON.stringify(value.options) : null, value.required ?? existing.required, JSON.stringify(merged)]
          );
          updated.push(rowToDynamic(r.rows[0]));
        } else {
          order += 1;
          value.order_index = value.order_index ?? order;
          value.field_config = compact({ ...value.field_config, createdBy: userId });
          created.push(rowToDynamic(await insertField(client, tenantId, value)));
        }
      }
      await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return { created, updated, skipped, errors };
  }

  app.post('/custom-fields/templates/:id/apply', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const template = getTemplate(req.params.id);
      if (!template) return fail(res, 404, 'Template not found');
      const override = typeof req.body?.categoryOverride === 'string' && req.body.categoryOverride.trim() ? req.body.categoryOverride.trim().slice(0, 100) : null;
      const result = await createMissing(getRequestTenantId(req), req.user.userId || req.user.id, template.fields, { category: override || template.category });
      send(res, 200, { ...successResponse(result.created, `Created ${result.created.length} field(s) from "${template.name}"`), skipped: result.skipped, errors: result.errors });
    } catch (error) {
      serverError(res, error, 'apply the template');
    }
  });

  // ---- analytics -----------------------------------------------------------------------------------------------------
  app.get('/custom-fields/analytics', authenticateToken, async (req, res) => {
    try {
      const tenantId = getRequestTenantId(req);
      const fieldId = typeof req.query.fieldId === 'string' && UUID_RE.test(req.query.fieldId) ? req.query.fieldId : null;
      const defs = await pool.query('SELECT id, name FROM custom_field_definitions WHERE tenant_id = $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY order_index, name', [tenantId, fieldId]);
      if (!defs.rows.length) return send(res, 200, successResponse([]));
      const ids = defs.rows.map((d) => d.id);
      const total = (await pool.query('SELECT COUNT(*)::int AS n FROM tickets WHERE tenant_id = $1', [tenantId])).rows[0].n;
      const usage = await pool.query(
        `SELECT field_id, COUNT(*)::int AS used, COUNT(DISTINCT value)::int AS uniques
           FROM custom_field_values WHERE tenant_id = $1 AND field_id = ANY($2::uuid[]) AND value IS NOT NULL AND value <> ''
          GROUP BY field_id`,
        [tenantId, ids]
      );
      const top = await pool.query(
        `SELECT field_id, value, n FROM (
           SELECT field_id, value, COUNT(*)::int AS n, ROW_NUMBER() OVER (PARTITION BY field_id ORDER BY COUNT(*) DESC, value) AS rn
             FROM custom_field_values WHERE tenant_id = $1 AND field_id = ANY($2::uuid[]) AND value IS NOT NULL AND value <> ''
            GROUP BY field_id, value) ranked
          WHERE rn <= 5 ORDER BY field_id, n DESC, value`,
        [tenantId, ids]
      );
      const usageBy = new Map(usage.rows.map((u) => [u.field_id, u]));
      const data = defs.rows.map((d) => {
        const u = usageBy.get(d.id) || { used: 0, uniques: 0 };
        return {
          fieldId: d.id,
          fieldName: d.name,
          usageCount: u.used,
          completionRate: total ? Math.round((u.used / total) * 1000) / 10 : 0,
          uniqueValues: u.uniques,
          mostCommonValues: top.rows.filter((t) => t.field_id === d.id).map((t) => ({ value: t.value, count: t.n, percentage: u.used ? Math.round((t.n / u.used) * 1000) / 10 : 0 }))
        };
      });
      send(res, 200, successResponse(data));
    } catch (error) {
      serverError(res, error, 'load field analytics');
    }
  });

  // ---- export / import (JSON) ------------------------------------------------------------------------------------------
  app.get('/custom-fields/export/json', authenticateToken, async (req, res) => {
    try {
      const params = [getRequestTenantId(req)];
      let where = 'tenant_id = $1';
      if (typeof req.query.category === 'string' && req.query.category) {
        params.push(req.query.category);
        where += ` AND category = $${params.length}`;
      }
      const r = await pool.query(`SELECT * FROM custom_field_definitions WHERE ${where} ORDER BY order_index, name`, params);
      // Portable: no ids, tenant ids, users or data source links (those only exist in this tenant).
      const fields = r.rows.map(rowToDynamic).map(({ id, tenantId, createdAt, updatedAt, createdBy, dataSourceId, ...rest }) => rest);
      const doc = { format: 'flowticket.custom-fields', version: 1, exportedAt: new Date().toISOString(), fields };
      res.set('Content-Disposition', 'attachment; filename="custom-fields.json"');
      send(res, 200, doc);
    } catch (error) {
      serverError(res, error, 'export custom fields');
    }
  });

  app.post('/custom-fields/import/json', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const fields = Array.isArray(req.body) ? req.body : req.body?.fields;
      if (!Array.isArray(fields)) return fail(res, 400, 'Body must contain a "fields" array (the output of the JSON export)');
      if (fields.length === 0) return fail(res, 400, 'No fields to import');
      if (fields.length > MAX_IMPORT_FIELDS) return fail(res, 400, `At most ${MAX_IMPORT_FIELDS} fields can be imported at once`);
      const mode = req.body?.mode === 'update' ? 'update' : 'skip';
      const dryRun = req.body?.dryRun === true;
      const result = await createMissing(getRequestTenantId(req), req.user.userId || req.user.id, fields, { mode, dryRun });
      send(res, 200, {
        success: true,
        data: {
          success: result.errors.length === 0,
          dryRun,
          fieldsCreated: result.created.length,
          fieldsUpdated: result.updated.length,
          skipped: result.skipped,
          errors: result.errors.map((e) => `${e.name || `#${e.index + 1}`}: ${e.error}`)
        }
      });
    } catch (error) {
      serverError(res, error, 'import custom fields');
    }
  });

  // ---- name validation ---------------------------------------------------------------------------------------------------
  app.get('/custom-fields/validate-name', authenticateToken, async (req, res) => {
    try {
      const tenantId = getRequestTenantId(req);
      const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
      if (!name) return fail(res, 400, 'name is required');
      const category = typeof req.query.category === 'string' && req.query.category ? req.query.category : null;
      const excludeId = typeof req.query.excludeId === 'string' && UUID_RE.test(req.query.excludeId) ? req.query.excludeId : null;
      const taken = await nameTaken(tenantId, name, category, excludeId);
      if (!taken) return send(res, 200, successResponse({ isUnique: true }));
      const names = await pool.query(`SELECT name FROM custom_field_definitions WHERE tenant_id = $1 AND COALESCE(category, '') = COALESCE($2, '')`, [tenantId, category]);
      send(res, 200, successResponse({ isUnique: false, suggestion: suggestName(name, names.rows.map((x) => x.name)) }));
    } catch (error) {
      serverError(res, error, 'validate the field name');
    }
  });
}
