/**
 * Data import / export for migrating teams (tenant administrators only).
 *
 *   GET  /api/v2/data-import/entities             what can be imported: fields, aliases (auto-mapping), options
 *   POST /api/v2/data-import/:entity              validate (dryRun: true) or import one chunk of up to 500 records
 *   GET  /api/v2/data-import/:entity/export       one page of rows in the same columns the import accepts
 *
 * Gateway: /api/data-import/* -> /api/v2/data-import/*
 *
 * The browser parses the file (CSV / Excel / JSON), applies the administrator's column mapping and sends canonical
 * records in chunks. Every chunk runs in ONE transaction with a savepoint per record: a bad record is reported with its
 * row number and does not stop the rest; a dry run executes exactly the same statements and rolls the transaction back, so
 * its answer (created / updated / skipped / error) is what the real import will do. The tenant always comes from the
 * verified token, never from the request.
 */

import express from 'express';
import rateLimit from 'express-rate-limit';
import { entities } from './entities.js';
import { RowError, describeEntity } from './util.js';

export const MAX_CHUNK = 500;
export const MAX_EXPORT_PAGE = 1000;

const OPTION_KEY_RE = /^[a-z_]{1,40}$/;

function cleanOptions(entity, input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const def of entity.options || []) {
    const raw = input[def.key];
    if (raw === undefined || !OPTION_KEY_RE.test(def.key)) continue;
    if (def.type === 'boolean') out[def.key] = raw === true || raw === 'true';
    else if (def.type === 'select') out[def.key] = def.choices.includes(raw) ? raw : def.default;
    else out[def.key] = String(raw).slice(0, 64);
  }
  return out;
}

export function createDataImportRoutes({ pool, authenticate, env = process.env, mailer = null, deliverSetPassword = null, checkUsageLimit = null }) {
  const router = express.Router();
  router.use('/api/v2/data-import', express.json({ limit: '8mb' }));

  const requireAdmin = (req, res, next) => {
    // Service keys are deliberately NOT accepted: imports are done by a person and are attributed to them.
    if (req.user?.role === 'service' || !['tenant_admin', 'admin', 'global_admin'].includes(req.user?.role)) {
      return res.status(403).json({ success: false, error: 'Administrator access required' });
    }
    return next();
  };

  const limiter = rateLimit({
    windowMs: 60_000,
    limit: Number(env.DATA_IMPORT_CALLS_PER_MINUTE) || 240,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `import:${req.user?.tenantId || 'anon'}`,
    message: { success: false, error: 'Too many import requests, wait a moment and continue' }
  });

  const guard = [authenticate, requireAdmin, limiter];
  const lookupEntity = (req, res, next) => {
    const entity = Object.hasOwn(entities, req.params.entity) ? entities[req.params.entity] : null;
    if (!entity) return res.status(404).json({ success: false, error: 'Unknown data type' });
    req.entity = entity;
    return next();
  };

  router.get('/api/v2/data-import/entities', ...guard, (req, res) => {
    res.json({ success: true, data: Object.values(entities).map(describeEntity), limits: { chunk: MAX_CHUNK, exportPage: MAX_EXPORT_PAGE } });
  });

  router.post('/api/v2/data-import/:entity', ...guard, lookupEntity, async (req, res) => {
    const entity = req.entity;
    const body = req.body || {};
    const records = body.records;
    if (!Array.isArray(records) || records.length === 0) return res.status(400).json({ success: false, error: 'records must be a non-empty array' });
    if (records.length > MAX_CHUNK) return res.status(400).json({ success: false, error: `At most ${MAX_CHUNK} records per request` });
    const dryRun = body.dryRun !== false; // importing for real must be asked for explicitly
    const startRow = Number.isInteger(body.startRow) && body.startRow > 0 ? body.startRow : 1;
    const options = cleanOptions(entity, body.options);

    const client = await pool.connect();
    const results = [];
    const afterCommit = [];
    let committed = false;
    try {
      const me = await client.query('SELECT name FROM users WHERE id = $1', [req.user.id || req.user.userId]);
      let seatsRemaining = null;
      if (entity.id === 'users' && checkUsageLimit) {
        const usage = await checkUsageLimit(req.user.tenantId, 'users').catch(() => null);
        if (usage && usage.limit >= 0) seatsRemaining = Math.max(usage.remaining ?? usage.limit - usage.current, 0);
      }
      const ctx = {
        tenantId: req.user.tenantId,
        userId: req.user.id || req.user.userId,
        userName: me.rows[0]?.name || null,
        role: req.user.role,
        options,
        dryRun,
        cache: new Map(),
        afterCommit,
        seatsRemaining,
        warn: () => {}
      };

      await client.query('BEGIN');
      for (let i = 0; i < records.length; i++) {
        const rowNumber = startRow + i;
        const warnings = [];
        ctx.warn = (message) => warnings.push(message);
        const raw = records[i] && typeof records[i] === 'object' && !Array.isArray(records[i]) ? records[i] : null;
        if (!raw) {
          results.push({ row: rowNumber, status: 'error', errors: [{ message: 'Row is empty or not an object' }], warnings });
          continue;
        }
        let prepared;
        try {
          prepared = entity.prepare(raw, ctx);
        } catch (error) {
          if (!(error instanceof RowError)) throw error;
          results.push({ row: rowNumber, status: 'error', errors: [{ field: error.field, message: error.message }], warnings });
          continue;
        }
        await client.query('SAVEPOINT import_row');
        try {
          const outcome = await entity.commit(client, prepared, ctx);
          await client.query('RELEASE SAVEPOINT import_row');
          results.push({ row: rowNumber, status: outcome.action, id: outcome.id, errors: [], warnings });
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT import_row');
          if (error instanceof RowError) {
            results.push({ row: rowNumber, status: 'error', errors: [{ field: error.field, message: error.message }], warnings });
          } else {
            console.error(`data import (${entity.id}) row ${rowNumber}: ${error.message}`);
            results.push({ row: rowNumber, status: 'error', errors: [{ message: databaseMessage(error) }], warnings });
          }
        }
      }

      if (dryRun) {
        await client.query('ROLLBACK');
      } else {
        const summary = summarize(results);
        await client.query(
          `INSERT INTO audit_logs (tenant_id, user_id, action, resource_type, resource_id, new_values, details)
           VALUES ($1, $2, 'data_import', $3, $4, $5, $6)`,
          [ctx.tenantId, ctx.userId, entity.id, `rows ${startRow}-${startRow + records.length - 1}`, JSON.stringify(summary), JSON.stringify({ options })]
        ).catch(() => {});
        await client.query('COMMIT');
        committed = true;
      }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error(`data import (${entity.id}) failed: ${error.message}`);
      client.release();
      return res.status(500).json({ success: false, error: 'The import chunk failed and was rolled back; nothing from it was saved' });
    }
    client.release();

    // Side effects only after a real commit: invitation e-mails.
    if (committed && afterCommit.length > 0 && deliverSetPassword) {
      const tenantName = await pool.query('SELECT name FROM tenants WHERE id = $1', [req.user.tenantId]).then((r) => r.rows[0]?.name || '').catch(() => '');
      for (const task of afterCommit) {
        const result = results.find((r) => r.id === task.userId && r.status === 'created');
        let outcome;
        try {
          outcome = await deliverSetPassword({ db: pool, mailer, user: { id: task.userId, name: task.name, email: task.email }, tenantName, tenantId: req.user.tenantId });
        } catch {
          outcome = { status: 'send_failed' };
        }
        if (result) result.invite = outcome.status; // sent | email_not_configured | send_failed | link_unavailable
      }
    }

    res.json({ success: true, dryRun, summary: summarize(results), results });
  });

  router.get('/api/v2/data-import/:entity/export', ...guard, lookupEntity, async (req, res) => {
    if (!req.entity.exportPage) return res.status(404).json({ success: false, error: 'This data type cannot be exported' });
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || MAX_EXPORT_PAGE, 1), MAX_EXPORT_PAGE);
      const after = typeof req.query.after === 'string' && req.query.after.length <= 64 ? req.query.after : null;
      const page = await req.entity.exportPage(pool, req.user.tenantId, { after, limit });
      const rows = page.rows.map(({ _id, ...row }) => row);
      res.json({ success: true, rows, next: page.next });
    } catch (error) {
      if (error.code === '22P02') return res.status(400).json({ success: false, error: 'Invalid cursor' });
      console.error(`data export (${req.entity.id}) failed: ${error.message}`);
      res.status(500).json({ success: false, error: 'Export failed' });
    }
  });

  return router;
}

export function summarize(results) {
  const summary = { total: results.length, created: 0, updated: 0, skipped: 0, errors: 0, warnings: 0 };
  for (const r of results) {
    if (r.status === 'created') summary.created += 1;
    else if (r.status === 'updated') summary.updated += 1;
    else if (r.status === 'skipped') summary.skipped += 1;
    else summary.errors += 1;
    if (r.warnings?.length) summary.warnings += 1;
  }
  return summary;
}

/** Database errors reach the admin as a sentence, never as SQL. */
function databaseMessage(error) {
  switch (error.code) {
    case '23505': return 'A record with the same unique value already exists';
    case '23502': return 'A required value is missing';
    case '23503': return 'The row refers to something that does not exist';
    case '22P02':
    case '22007':
    case '22008': return 'A value has the wrong format';
    case '22001': return 'A value is too long';
    default: return 'The row could not be saved';
  }
}
