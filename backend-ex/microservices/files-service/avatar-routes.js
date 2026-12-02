/**
 * Profile pictures (Profile > Photo). One image per user, stored through the same storage provider as ticket
 * attachments; the record lives in `user_avatars` (migration 320) and users.avatar_url points at GET /avatar/:userId.
 *
 *   POST   /avatar            multipart field "avatar" (PNG, JPEG, GIF or WebP, at most 2 MB) - sets the caller's picture
 *   DELETE /avatar            removes the caller's picture
 *   GET    /avatar/:userId    the picture of a user of the caller's tenant (global admins: any user)
 */
const multer = require('multer');
const policy = require('../../shared/upload-policy.cjs');
const { prepareFile } = require('./upload-pipeline');

const MAX_AVATAR_BYTES = policy.resolveLimits(process.env).avatarMaxBytes;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Real type of an image from its first bytes (the client-sent mimetype is not trusted); null when unsupported. */
function sniffImageType(buf) {
    if (!buf || buf.length < 12) return null;
    if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    return null;
}

function registerAvatarRoutes(app, { db, storageManager, authenticateToken }) {
    const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_AVATAR_BYTES, files: 1 } });

    app.post('/avatar', authenticateToken, (req, res, next) => {
        upload.single('avatar')(req, res, (err) => {
            if (!err) return next();
            const tooBig = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE';
            return res.status(tooBig ? 413 : 400).json({ success: false, error: tooBig ? `Choose a picture under ${policy.formatBytes(MAX_AVATAR_BYTES)}` : 'Upload failed' });
        });
    }, async (req, res) => {
        try {
            const file = req.file;
            if (!file) return res.status(400).json({ success: false, error: 'Choose a picture to upload' });
            // Real type from the content (never the client's), pixel limit, GPS / XMP metadata removed, optional virus scan
            // (the name is rebuilt from the content: a cropped picture may arrive with no usable file name)
            const realExt = { png: 'png', jpeg: 'jpg', gif: 'gif', webp: 'webp' }[policy.sniffBinary(file.buffer)];
            if (!realExt) return res.status(415).json({ success: false, code: 'CONTENT_MISMATCH', error: 'Use a PNG, JPEG, GIF or WebP picture' });
            const prepared = await prepareFile({ ...file, originalname: `avatar.${realExt}` }, { only: policy.IMAGE_EXTENSIONS, maxBytes: MAX_AVATAR_BYTES });
            if (!prepared.ok) {
                const message = prepared.code === 'FILE_TOO_LARGE' ? `Choose a picture under ${policy.formatBytes(MAX_AVATAR_BYTES)}`
                    : ['TYPE_NOT_ALLOWED', 'NO_EXTENSION', 'CONTENT_MISMATCH', 'DOUBLE_EXTENSION', 'EXECUTABLE_CONTENT', 'ACTIVE_CONTENT'].includes(prepared.code) ? 'Use a PNG, JPEG, GIF or WebP picture'
                        : prepared.message;
                return res.status(prepared.status).json({ success: false, code: prepared.code, error: message });
            }
            const mimeType = prepared.mime;

            const stored = await storageManager.uploadFile(
                { originalname: policy.storageLabel(prepared.ext), mimetype: mimeType, buffer: prepared.buffer, size: prepared.size },
                { tenantId: req.user.tenantId, userId: req.user.userId, kind: 'avatar' }
            );
            const previous = (await db.query('SELECT file_id, file_name FROM user_avatars WHERE user_id = $1', [req.user.userId])).rows[0];
            const saved = await db.query(
                `INSERT INTO user_avatars (user_id, file_id, file_name, mime_type, file_size, updated_at)
                 VALUES ($1, $2, $3, $4, $5, NOW())
                 ON CONFLICT (user_id) DO UPDATE
                    SET file_id = EXCLUDED.file_id, file_name = EXCLUDED.file_name, mime_type = EXCLUDED.mime_type,
                        file_size = EXCLUDED.file_size, updated_at = NOW()
                 RETURNING updated_at`,
                [req.user.userId, stored.fileId, stored.filename, mimeType, prepared.size]
            );
            const url = `/api/files/avatar/${req.user.userId}`;
            await db.query('UPDATE users SET avatar_url = $1, updated_at = NOW() WHERE id = $2', [url, req.user.userId]);
            if (previous) storageManager.deleteFile(previous.file_id, previous.file_name).catch(() => {});
            return res.json({ success: true, data: { avatar_url: url, avatar_updated_at: saved.rows[0].updated_at } });
        } catch (error) {
            console.error('Avatar upload error:', error);
            return res.status(500).json({ success: false, error: 'Could not save your picture' });
        }
    });

    app.delete('/avatar', authenticateToken, async (req, res) => {
        try {
            const previous = (await db.query('DELETE FROM user_avatars WHERE user_id = $1 RETURNING file_id, file_name', [req.user.userId])).rows[0];
            await db.query('UPDATE users SET avatar_url = NULL, updated_at = NOW() WHERE id = $1', [req.user.userId]);
            if (previous) storageManager.deleteFile(previous.file_id, previous.file_name).catch(() => {});
            return res.json({ success: true });
        } catch (error) {
            console.error('Avatar delete error:', error);
            return res.status(500).json({ success: false, error: 'Could not remove your picture' });
        }
    });

    app.get('/avatar/:userId', authenticateToken, async (req, res) => {
        try {
            const { userId } = req.params;
            if (!UUID_RE.test(userId)) return res.status(404).json({ success: false, error: 'No picture' });
            const row = (await db.query(
                `SELECT ua.file_id, ua.file_name, ua.mime_type
                   FROM user_avatars ua
                  WHERE ua.user_id = $1
                    AND ($3 = 'global_admin' OR EXISTS (
                          SELECT 1 FROM tenant_memberships tm WHERE tm.user_id = ua.user_id AND tm.tenant_id = $2))`,
                [userId, req.user.tenantId, req.user.role]
            )).rows[0];
            if (!row) return res.status(404).json({ success: false, error: 'No picture' });
            const data = await storageManager.downloadFile(row.file_id, row.file_name);
            const buffer = data && data.buffer ? data.buffer : data;
            res.setHeader('Content-Type', policy.safeDownloadType(row.mime_type));
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
            res.setHeader('Cache-Control', 'private, max-age=300');
            if (Buffer.isBuffer(buffer)) return res.send(buffer);
            return buffer.pipe(res);
        } catch (error) {
            console.error('Avatar download error:', error);
            if (!res.headersSent) res.status(500).json({ success: false, error: 'Could not load the picture' });
        }
    });
}

module.exports = { registerAvatarRoutes, sniffImageType, MAX_AVATAR_BYTES };
