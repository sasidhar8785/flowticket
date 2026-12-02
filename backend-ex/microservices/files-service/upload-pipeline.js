'use strict';
/**
 * Shared steps of every upload path in files-service (ticket attachments, comment attachments, inbound e-mail attachments,
 * profile pictures): size guard for the whole request, multer error messages, content inspection + optional virus scan, and
 * storing the result under a server-generated name.
 */
const multer = require('multer');
const policy = require('../../shared/upload-policy.cjs');
const scan = require('../../shared/upload-scan.cjs');

/** Rejects a request whose body is larger than `maxBytes` before it is buffered (Content-Length) and while it streams. */
function limitRequestBody(getMaxBytes, overhead = 1024 * 1024) {
    return (req, res, next) => {
        const max = getMaxBytes() + overhead;
        const refuse = () => {
            if (res.headersSent) return;
            res.set('Connection', 'close');
            res.status(413).json({
                success: false,
                code: 'REQUEST_TOO_LARGE',
                error: `The upload is too large. All files together can be up to ${policy.formatBytes(getMaxBytes())}.`,
            });
        };
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > max) {
            refuse();
            req.resume();
            return undefined;
        }
        let seen = 0;
        req.on('data', (chunk) => {
            seen += chunk.length;
            if (seen > max) {
                refuse();
                req.destroy();
            }
        });
        return next();
    };
}

/** { status, body } for an error thrown by multer (or null when it is not a multer error). */
function multerFailure(err, limits) {
    if (!(err instanceof multer.MulterError)) return null;
    if (err.code === 'LIMIT_FILE_SIZE') {
        return { status: 413, body: { success: false, code: 'FILE_TOO_LARGE', error: `A file is larger than the ${policy.formatBytes(limits.maxFileBytes)} limit.` } };
    }
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
        return { status: 400, body: { success: false, code: 'TOO_MANY_FILES', error: `You can attach up to ${limits.maxFiles} files at once.` } };
    }
    if (err.code === 'LIMIT_PART_COUNT' || err.code === 'LIMIT_FIELD_COUNT' || err.code === 'LIMIT_FIELD_KEY' || err.code === 'LIMIT_FIELD_VALUE') {
        return { status: 400, body: { success: false, code: 'BAD_UPLOAD', error: 'The upload form is malformed.' } };
    }
    return { status: 400, body: { success: false, code: 'BAD_UPLOAD', error: 'The upload could not be read.' } };
}

/**
 * Inspect (type, content, size, image limits, metadata) and virus-scan one multer file.
 * @returns {Promise<{ ok: true, name: string, ext: string, mime: string, buffer: Buffer, size: number } | { ok: false, status: number, code: string, message: string }>}
 */
async function prepareFile(file, options = {}) {
    const limits = options.limits || policy.resolveLimits(options.env || process.env);
    const inspected = policy.inspectUpload({ originalName: file.originalname, buffer: file.buffer }, { limits, only: options.only, maxBytes: options.maxBytes });
    if (!inspected.ok) return inspected;
    const scanned = await scan.scanUpload(inspected.buffer, inspected.name, options.env || process.env, options.scanner);
    if (!scanned.ok) return scanned;
    return inspected;
}

/** Stores an inspected file. The stored object name is "<uuid>_file.<ext>": no user text; the real name goes in the database. */
function storePrepared(storageManager, prepared, meta) {
    return storageManager.uploadFile({
        originalname: policy.storageLabel(prepared.ext),
        mimetype: prepared.mime,
        size: prepared.size,
        buffer: prepared.buffer,
    }, meta);
}

module.exports = { limitRequestBody, multerFailure, prepareFile, storePrepared };
