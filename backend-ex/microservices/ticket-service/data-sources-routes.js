/**
 * Test / sync endpoints of custom field data sources (REST/JSON APIs that supply a field's selectable options).
 *
 *   POST /custom-fields/data-sources/test          test an UNSAVED configuration (flat body: url, method, headers,
 *                                                  query_params, request_body, data_path, auth_config, value_field, label_field)
 *   POST /custom-fields/data-sources/:id/test      test a saved data source
 *   POST /custom-fields/data-sources/:id/sync      fetch it and refresh the cached options that dynamic fields read
 *
 * All outbound HTTP goes through data-source-fetch.js (SSRF guard, timeouts, size limits). Admin only: these make the
 * server call out with the tenant's stored credentials. The CRUD routes of data sources stay in server.js.
 */

import rateLimit from 'express-rate-limit';
import { successResponse } from '../shared/utils.js';
import { TENANT_ADMIN_ROLES } from '../shared/auth.js';
import { buildSpec, fetchDataSource, DataSourceError } from './data-source-fetch.js';
import { fetchDatabaseOptions, fetchStoredDatabaseOptions, storedConnectionString } from './data-source-types.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Options of any stored data source: REST API and database sources are fetched live; file and webhook sources have no
 * upstream, their options are whatever was last uploaded / pushed into the cache.
 * @throws DataSourceError
 */
export async function loadSourceOptions(pool, tenantId, row, deps = {}) {
  if (row.source_type === 'file' || row.source_type === 'webhook') {
    const cached = await readCachedOptions(pool, tenantId, row.id);
    if (!cached) {
      throw new DataSourceError(row.source_type === 'file' ? 'No file has been uploaded to this data source yet' : 'Nothing has been pushed to this data source yet');
    }
    return { options: cached, recordCount: cached.length, statusCode: null, responseTime: 0, dataSize: 0 };
  }
  if (row.source_type === 'database') return fetchStoredDatabaseOptions(row, deps);
  return fetchDataSource(buildSpec(row), deps);
}

/**
 * Fetch the data source and replace its cache (value/label pairs). On failure the previous cache is kept and the
 * source is marked as errored. @throws DataSourceError
 */
export async function refreshDataSourceCache(pool, tenantId, row, deps = {}) {
  try {
    const result = await loadSourceOptions(pool, tenantId, row, deps);
    if (row.source_type === 'file' || row.source_type === 'webhook') return result; // nothing to refresh: the cache IS the data
    const ttlMs = row.cache_mode === 'cache' && row.cache_ttl_hours ? row.cache_ttl_hours * 3_600_000 : row.cache_duration_ms || 300_000;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM data_source_cache WHERE data_source_id = $1 AND tenant_id = $2', [row.id, String(tenantId)]);
      await client.query(
        `INSERT INTO data_source_cache (data_source_id, tenant_id, cache_key, value_field, label_field, raw_data, cached_at, expires_at)
         VALUES ($1, $2, 'options', 'value', 'label', $3, NOW(), NOW() + ($4 * interval '1 millisecond'))`,
        [row.id, String(tenantId), JSON.stringify(result.options), ttlMs]
      );
      await client.query(
        `UPDATE custom_field_data_sources SET last_sync_at = NOW(), sync_status = 'success', cached_record_count = $3, updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        [row.id, tenantId, result.recordCount]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return result;
  } catch (error) {
    await pool
      .query(`UPDATE custom_field_data_sources SET sync_status = 'error', updated_at = NOW() WHERE id = $1 AND tenant_id = $2`, [row.id, tenantId])
      .catch(() => {});
    throw error;
  }
}

/** Cached, unexpired options of a data source ([{ value, label }]) or null. */
export async function readCachedOptions(pool, tenantId, dataSourceId) {
  const r = await pool.query(
    `SELECT raw_data FROM data_source_cache
      WHERE data_source_id = $1 AND tenant_id = $2 AND (expires_at IS NULL OR expires_at > NOW())
      ORDER BY cached_at DESC LIMIT 1`,
    [dataSourceId, String(tenantId)]
  );
  return Array.isArray(r.rows[0]?.raw_data) ? r.rows[0].raw_data : null;
}

export function registerDataSourceRoutes(app, { pool, authenticateToken, getRequestTenantId, deps = {} }) {
  const requireAdmin = (req, res, next) =>
    TENANT_ADMIN_ROLES.includes(req.user?.role) ? next() : res.status(403).json({ success: false, error: 'Admin access required' });

  // These calls make the server fetch tenant-chosen URLs: keep them modest per tenant.
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: parseInt(process.env.DATA_SOURCE_CALLS_PER_MINUTE, 10) || 20,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `ds:${req.user?.tenantId || 'anon'}`,
    message: { success: false, error: 'Too many data source tests or syncs, try again in a minute' }
  });

  const failure = (error) => {
    if (error instanceof DataSourceError) return { message: error.message, statusCode: error.statusCode };
    throw error;
  };

  app.post('/custom-fields/data-sources/test', authenticateToken, requireAdmin, limiter, async (req, res) => {
    const started = Date.now();
    try {
      const body = req.body || {};
      let result;
      if (body.source_type === 'database') {
        // an unsaved form, or a saved source whose connection string the form did not re-enter ({ id })
        let connectionString = body.db_config?.connection_string;
        if (!connectionString && body.id) {
          const stored = (await pool.query('SELECT * FROM custom_field_data_sources WHERE id = $1 AND tenant_id = $2', [body.id, getRequestTenantId(req)])).rows[0];
          if (!stored || stored.source_type !== 'database') throw new DataSourceError('Data source not found');
          connectionString = storedConnectionString(stored);
        }
        result = await fetchDatabaseOptions({ connectionString, query: body.db_config?.query, valueField: body.value_field, labelField: body.label_field }, deps);
      } else {
        result = await fetchDataSource(buildSpec(body), deps);
      }
      res.json(successResponse({
        success: true,
        recordCount: result.recordCount,
        sampleData: result.options.slice(0, 10),
        performance: { responseTime: result.responseTime, dataSize: result.dataSize }
      }));
    } catch (error) {
      try {
        const f = failure(error);
        res.json(successResponse({ success: false, recordCount: 0, sampleData: [], errors: [f.message], performance: { responseTime: Date.now() - started, dataSize: 0 } }));
      } catch (unexpected) {
        console.error('data source test failed:', unexpected);
        res.status(500).json({ success: false, error: 'Failed to test data source' });
      }
    }
  });

  const loadRow = async (req, res) => {
    if (!UUID_RE.test(req.params.id)) {
      res.status(404).json({ success: false, error: 'Data source not found' });
      return null;
    }
    const r = await pool.query('SELECT * FROM custom_field_data_sources WHERE id = $1 AND tenant_id = $2', [req.params.id, getRequestTenantId(req)]);
    if (!r.rows[0]) {
      res.status(404).json({ success: false, error: 'Data source not found' });
      return null;
    }
    return r.rows[0];
  };

  app.post('/custom-fields/data-sources/:id/test', authenticateToken, requireAdmin, limiter, async (req, res) => {
    const started = Date.now();
    try {
      const row = await loadRow(req, res);
      if (!row) return;
      try {
        const result = await loadSourceOptions(pool, getRequestTenantId(req), row, deps);
        res.json({
          success: true,
          statusCode: result.statusCode,
          data: result.options.slice(0, 10),
          responseTime: result.responseTime,
          sampleData: result.options[0] ?? null,
          totalRecords: result.recordCount
        });
      } catch (error) {
        const f = failure(error);
        res.json({ success: false, statusCode: f.statusCode, error: f.message, responseTime: Date.now() - started });
      }
    } catch (error) {
      console.error('data source test failed:', error);
      res.status(500).json({ success: false, error: 'Failed to test data source' });
    }
  });

  app.post('/custom-fields/data-sources/:id/sync', authenticateToken, requireAdmin, limiter, async (req, res) => {
    try {
      const row = await loadRow(req, res);
      if (!row) return;
      try {
        const result = await refreshDataSourceCache(pool, getRequestTenantId(req), row, deps);
        res.json(successResponse({ success: true, recordCount: result.recordCount }, `Synced ${result.recordCount} records`));
      } catch (error) {
        const f = failure(error);
        res.json(successResponse({ success: false, recordCount: 0, errors: [f.message] }));
      }
    } catch (error) {
      console.error('data source sync failed:', error);
      res.status(500).json({ success: false, error: 'Failed to sync data source' });
    }
  });
}
