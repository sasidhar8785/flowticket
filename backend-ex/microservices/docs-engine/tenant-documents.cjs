'use strict';
/**
 * Tenant documents: documents a workspace generates (incident reports, post-mortems, ...) kept by the docs-engine.
 *   POST /internal/documents            workflow-service (action create_document, storage "docs"); X-Service-Key + X-Tenant-Id
 *   GET  /api/docs/tenant-documents     staff: this tenant's documents (newest first, optional ?ticketId=)
 *   GET  /api/docs/tenant-documents/:id staff: one document with its content
 * The product manual served by /api/docs/library is separate and read-only.
 */
const express = require('express');
const { requireServiceKey } = require('../../shared/service-key.cjs');

const DOC_TYPES = ['report', 'postmortem', 'summary', 'timeline'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CONTENT = 200_000;

/** Validate a document write. Returns { error } or { value }. */
function parseDocument(body = {}) {
  const title = String(body.title ?? '').trim();
  if (!title) return { error: 'title is required' };
  if (title.length > 255) return { error: 'title is too long (max 255 characters)' };
  const content = String(body.content ?? '');
  if (!content.trim()) return { error: 'content is required' };
  if (content.length > MAX_CONTENT) return { error: `content is too long (max ${MAX_CONTENT} characters)` };
  const docType = String(body.docType ?? 'report').trim().toLowerCase();
  if (!DOC_TYPES.includes(docType)) return { error: `docType must be one of ${DOC_TYPES.join(', ')}` };
  const text = (v) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, 100));
  return { value: { title, content, docType, ticketId: text(body.ticketId), workflowId: text(body.workflowId), executionId: text(body.executionId) } };
}

function createTenantDocumentRoutes({ pool, authenticate, log = console }) {
  const router = express.Router();

  router.post('/internal/documents', requireServiceKey, async (req, res) => {
    const parsed = parseDocument(req.body);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const d = parsed.value;
    try {
      const r = await pool.query(
        `INSERT INTO tenant_documents (tenant_id, title, doc_type, content, ticket_id, workflow_id, execution_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, created_at`,
        [req.serviceCall.tenantId, d.title, d.docType, d.content, d.ticketId, d.workflowId, d.executionId, req.serviceCall.actorUserId]
      );
      res.status(201).json({ success: true, data: { id: r.rows[0].id, createdAt: r.rows[0].created_at, url: `/api/docs/tenant-documents/${r.rows[0].id}` } });
    } catch (error) {
      if (error.code === '42P01') return res.status(503).json({ success: false, error: 'tenant_documents table is missing (run the database migrations)' });
      log.error?.('tenant document insert failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not store the document' });
    }
  });

  router.get('/api/docs/tenant-documents', authenticate, async (req, res) => {
    const tenantId = req.user?.tenantId;
    if (!tenantId) return res.status(400).json({ success: false, error: 'Tenant required' });
    const params = [tenantId];
    let filter = '';
    if (req.query.ticketId) { params.push(String(req.query.ticketId).slice(0, 100)); filter = ' AND ticket_id = $2'; }
    try {
      const r = await pool.query(
        `SELECT id, title, doc_type AS "docType", ticket_id AS "ticketId", workflow_id AS "workflowId", created_at AS "createdAt"
           FROM tenant_documents WHERE tenant_id = $1${filter} ORDER BY created_at DESC LIMIT 100`, params);
      res.json({ success: true, data: { documents: r.rows } });
    } catch (error) {
      if (error.code === '42P01') return res.json({ success: true, data: { documents: [] } });
      log.error?.('tenant documents list failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not load documents' });
    }
  });

  router.get('/api/docs/tenant-documents/:id', authenticate, async (req, res) => {
    const tenantId = req.user?.tenantId;
    if (!tenantId) return res.status(400).json({ success: false, error: 'Tenant required' });
    if (!UUID_RE.test(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid document id' });
    try {
      const r = await pool.query(
        `SELECT id, title, doc_type AS "docType", content, ticket_id AS "ticketId", workflow_id AS "workflowId", created_at AS "createdAt"
           FROM tenant_documents WHERE id = $1 AND tenant_id = $2`, [req.params.id, tenantId]);
      if (r.rows.length === 0) return res.status(404).json({ success: false, error: 'Document not found' });
      res.json({ success: true, data: r.rows[0] });
    } catch (error) {
      if (error.code === '42P01') return res.status(404).json({ success: false, error: 'Document not found' });
      log.error?.('tenant document read failed:', error.message);
      res.status(500).json({ success: false, error: 'Could not load the document' });
    }
  });

  return router;
}

module.exports = { createTenantDocumentRoutes, parseDocument, DOC_TYPES };
