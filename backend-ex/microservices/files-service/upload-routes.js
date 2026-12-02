'use strict';
/**
 * Ticket / comment attachment upload and the upload policy the browser reads.
 *
 *   GET  /policy   limits and allowed types (any signed-in user); the UI builds accept=, hints and per-file errors from it
 *   POST /upload   multipart: ticketId, optional commentId, files[]  (see shared/upload-policy.cjs for what is accepted)
 *   POST /tickets/:ticketId/attachments   the same upload with the ticket in the path: the route API keys use (gateway:
 *                  POST /api/tickets/:id/attachments, scope tickets:write; a key acts as a member, so a customer key only
 *                  reaches that customer's own tickets). API keys are refused on every other upload route.
 *
 * Roles: any signed-in tenant member may upload to a ticket they can see (staff: every ticket of the tenant; customers:
 * their own tickets, see ticket-access.js). The route needs a ticket: files without one would sit in storage with no owner,
 * no quota accounting and no way to delete them.
 */
const multer = require('multer');
const policy = require('../../shared/upload-policy.cjs');
const { limitRequestBody, multerFailure, prepareFile, storePrepared } = require('./upload-pipeline');

const KEY_SCOPE_MESSAGE = (scope) => `This API key lacks the ${scope} scope.`;

/** Requests made with an API key carry its scopes in the gateway-minted token; ordinary sessions pass. */
function keyNeeds(scope) {
    return (req, res, next) => {
        if (req.user && req.user.authType === 'api_key') {
            const scopes = Array.isArray(req.user.scopes) ? req.user.scopes : [];
            const allowed = scopes.includes(scope) || (scope === 'tickets:read' && scopes.includes('tickets:write'));
            if (!allowed) return res.status(403).json({ success: false, code: 'API_KEY_SCOPE', error: KEY_SCOPE_MESSAGE(scope) });
        }
        return next();
    };
}

const refuseApiKeys = (req, res, next) => {
    if (req.user && req.user.authType === 'api_key') {
        return res.status(403).json({ success: false, code: 'API_KEY_SCOPE', error: 'API keys attach files with POST /api/tickets/<id>/attachments.' });
    }
    return next();
};

function registerUploadRoutes(app, { db, storageManager, access, authenticateToken, checkStorageQuota, getLimits = () => policy.resolveLimits() }) {
    const upload = () => {
        const limits = getLimits();
        return multer({
            storage: multer.memoryStorage(),
            // fileFilter is intentionally absent: the client-sent type is not trusted, every file is inspected below
            limits: { fileSize: limits.maxFileBytes, files: limits.maxFiles, fields: 10, parts: limits.maxFiles + 10, fieldSize: 4096 },
        }).array('files', limits.maxFiles);
    };

    app.get('/policy', authenticateToken, (req, res) => {
        res.set('Cache-Control', 'private, max-age=60');
        res.json({ success: true, data: policy.describePolicy(getLimits()) });
    });

    const parse = (req, res, next) => {
        upload()(req, res, (err) => {
            if (!err) return next();
            const failure = multerFailure(err, getLimits());
            if (failure) return res.status(failure.status).json(failure.body);
            console.error('Upload parse error:', err.message);
            return res.status(400).json({ success: false, code: 'BAD_UPLOAD', error: 'The upload could not be read.' });
        });
    };
    const bodyLimit = limitRequestBody(() => getLimits().maxRequestBytes);

    const handleUpload = async (req, res) => {
        const stored = [];
        try {
            const files = req.files || [];
            if (files.length === 0) return res.status(400).json({ success: false, error: 'No files provided' });

            const ticketId = req.params.ticketId || req.body.ticketId;
            const { commentId } = req.body;
            if (!ticketId) return res.status(400).json({ success: false, code: 'TICKET_REQUIRED', error: 'Choose the ticket to attach the files to.' });

            // Staff may attach to any ticket of the tenant; customers only to tickets they requested. Anything else looks like a missing ticket.
            const found = await access.getTicketForUser(db, ticketId, req.user);
            if (found.status !== 'ok') return res.status(404).json({ success: false, error: 'Ticket not found' });
            let commentRow = null;
            // Attachments sent with a reply / internal note: upload AFTER creating the comment and pass its id.
            if (commentId !== undefined && commentId !== '') {
                commentRow = await access.getCommentForAttachment(db, { commentId, ticketId, user: req.user });
                if (!commentRow) return res.status(404).json({ success: false, error: 'Comment not found' });
            }

            const limits = getLimits();
            const accepted = [];
            const errors = [];
            for (const file of files) {
                const prepared = await prepareFile(file, { limits });
                if (prepared.ok) accepted.push(prepared);
                else errors.push({ filename: policy.sanitizeDisplayName(file.originalname), status: prepared.status, code: prepared.code, error: prepared.message });
            }

            // What would be stored must fit the tenant's plan (the pre-check above only knew the Content-Length)
            if (accepted.length > 0 && req.checkTotalStorage) {
                const blocked = await req.checkTotalStorage(accepted.reduce((sum, f) => sum + f.size, 0));
                if (blocked) return res.status(blocked.status).json(blocked.body);
            }

            for (const prepared of accepted) {
                let result = null;
                try {
                    result = await storePrepared(storageManager, prepared, { ticketId, tenantId: req.user.tenantId, userId: req.user.userId });
                    await db.query(
                        `INSERT INTO ticket_attachments (
                            id, ticket_id, file_name, original_name, file_size,
                            mime_type, storage_provider, storage_key, uploaded_by, tenant_id, comment_id, uploaded_at
                        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())`,
                        [result.fileId, ticketId, result.filename, prepared.name, prepared.size, prepared.mime,
                            storageManager.getConfiguration().provider, result.path, req.user.userId, req.user.tenantId,
                            commentRow ? commentRow.id : null]
                    );
                    await access.recordAttachmentActivity(db, {
                        action: 'attachment_added',
                        ticketId,
                        userId: req.user.userId,
                        file: { id: result.fileId, name: prepared.name, size: prepared.size, mimeType: prepared.mime },
                        commentRow,
                    });
                    stored.push({
                        id: result.fileId, filename: result.filename, originalName: prepared.name, size: prepared.size, mimeType: prepared.mime,
                        // API keys get the path of the authenticated download route, never a storage address
                        url: req.params.ticketId ? `/api/tickets/${encodeURIComponent(ticketId)}/attachments/${result.fileId}` : result.url,
                    });
                } catch (error) {
                    console.error(`Upload error for ${prepared.name}:`, error.message);
                    // never leave a stored object without its row
                    if (result) await storageManager.deleteFile(result.fileId, result.filename).catch(() => {});
                    errors.push({ filename: prepared.name, status: 500, code: 'STORE_FAILED', error: 'The file could not be saved. Try again.' });
                }
            }

            if (stored.length === 0) {
                const first = errors[0] || { status: 400, error: 'No files were uploaded' };
                return res.status(first.status || 400).json({
                    success: false,
                    code: first.code,
                    error: first.filename ? `${first.filename}: ${first.error}` : first.error,
                    files: [],
                    errors,
                });
            }
            return res.json({
                success: errors.length === 0,
                message: `Uploaded ${stored.length} of ${files.length} files`,
                files: stored,
                errors: errors.length > 0 ? errors : undefined,
            });
        } catch (error) {
            console.error('Upload endpoint error:', error);
            return res.status(500).json({ success: false, error: 'Upload failed' });
        }
    };

    app.post('/upload', authenticateToken, refuseApiKeys, bodyLimit, checkStorageQuota, parse, handleUpload);
    app.post('/tickets/:ticketId/attachments', authenticateToken, keyNeeds('tickets:write'), bodyLimit, checkStorageQuota, parse, handleUpload);
}

module.exports = { registerUploadRoutes, keyNeeds };
