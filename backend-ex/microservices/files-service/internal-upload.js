/**
 * Service-to-service attachment upload used by the integration-engine's inbound e-mail channel.
 *
 *   POST /internal/upload   multipart: tenantId, userId, ticketId, files[]   (X-Service-Key)
 *
 * Same storage, validation and ticket_attachments bookkeeping as POST /upload, but authenticated with the shared
 * SERVICE_KEY because there is no user session behind an inbound e-mail. Files the storage layer refuses (type, size) are
 * reported per file in `errors` instead of failing the request, so one bad attachment never loses the whole message.
 * Not routed through the gateway.
 */

const crypto = require('crypto');
const multer = require('multer');
const policy = require('../../shared/upload-policy.cjs');
const { limitRequestBody, multerFailure, prepareFile, storePrepared } = require('./upload-pipeline');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function serviceKeyOk(req) {
    const expected = process.env.SERVICE_KEY;
    if (!expected || expected.length < 32) return { ok: false, status: 503, error: 'Service authentication is not configured' };
    const provided = Buffer.from(String(req.header('X-Service-Key') || ''));
    const wanted = Buffer.from(expected);
    if (provided.length !== wanted.length || !crypto.timingSafeEqual(provided, wanted)) return { ok: false, status: 403, error: 'Service authentication failed' };
    return { ok: true };
}

function registerInternalUpload(app, { db, storageManager, checkUsageLimit }) {
    const limits = policy.resolveLimits(process.env);
    // Same limits and inspection as POST /upload: an e-mail attachment is as untrusted as a browser upload
    const upload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: limits.maxFileBytes, files: limits.maxFiles, fields: 10, parts: limits.maxFiles + 10 }
    });

    app.post('/internal/upload', (req, res, next) => {
        const auth = serviceKeyOk(req);
        if (!auth.ok) return res.status(auth.status).json({ success: false, error: auth.error });
        next();
    }, limitRequestBody(() => limits.maxRequestBytes), (req, res, next) => {
        upload.array('files', limits.maxFiles)(req, res, (err) => {
            if (!err) return next();
            const failure = multerFailure(err, limits);
            return res.status(failure ? failure.status : 400).json(failure ? failure.body : { success: false, error: 'The upload could not be read.' });
        });
    }, async (req, res) => {
        try {
            const { tenantId, userId, ticketId } = req.body;
            if (!UUID_RE.test(String(tenantId)) || !UUID_RE.test(String(userId)) || !ticketId) {
                return res.status(400).json({ success: false, error: 'tenantId, userId and ticketId are required' });
            }
            const owns = await db.query('SELECT 1 FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId]);
            if (owns.rows.length === 0) return res.status(404).json({ success: false, error: 'Ticket not found for this tenant' });

            const usage = await checkUsageLimit(tenantId, 'storage');
            if (!usage.allowed) return res.status(429).json({ success: false, error: 'Storage limit exceeded', code: 'LIMIT_REACHED' });

            const files = [];
            const errors = [];
            for (const file of req.files || []) {
                let result = null;
                try {
                    const prepared = await prepareFile(file, { limits });
                    if (!prepared.ok) throw new Error(prepared.message);
                    result = await storePrepared(storageManager, prepared, { ticketId, tenantId, userId });
                    await db.query(
                        `INSERT INTO ticket_attachments (id, ticket_id, file_name, original_name, file_size, mime_type, storage_provider, storage_key, uploaded_by, tenant_id, uploaded_at)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())`,
                        [result.fileId, ticketId, result.filename, prepared.name, prepared.size, prepared.mime,
                            storageManager.getConfiguration().provider, result.path, userId, tenantId]
                    );
                    files.push({ id: result.fileId, filename: result.filename, originalName: prepared.name, size: prepared.size, mimeType: prepared.mime });
                } catch (error) {
                    if (result) await storageManager.deleteFile(result.fileId, result.filename).catch(() => {});
                    errors.push({ filename: policy.sanitizeDisplayName(file.originalname), error: error.message });
                }
            }
            res.json({ success: errors.length === 0, files, errors: errors.length ? errors : undefined });
        } catch (error) {
            console.error('internal upload failed:', error);
            res.status(500).json({ success: false, error: 'Upload failed' });
        }
    });
}

module.exports = { registerInternalUpload };
