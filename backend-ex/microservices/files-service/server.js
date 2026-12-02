const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const { Pool } = require('pg');
const storageManager = require('./services/StorageManager');
const { isSafeFileName, attachmentDisposition } = require('./safe-path');
const access = require('./ticket-access');
const { requireUsageLimit, checkUsageLimit } = require('../../shared/feature-gating.js');
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const policy = require('../../shared/upload-policy.cjs');
const { registerUploadRoutes, keyNeeds } = require('./upload-routes');
const { multerFailure } = require('./upload-pipeline');

const app = express();
const PORT = process.env.FILES_SERVICE_PORT || 3010;

// Initialize database connection
const db = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5434,
    database: process.env.DB_NAME || 'flowticket',
    user: process.env.DB_USER || 'flowticket',
    password: process.env.DB_PASSWORD, // no built-in default; set DB_PASSWORD
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
});
require('../../shared/business-metrics.cjs').instrumentPool(db); // pool size and query timing for Prometheus

// Upload limits and the allow-list come from backend-ex/shared/upload-policy.cjs (env: MAX_FILE_SIZE, MAX_FILES, ...)
const uploadLimits = policy.resolveLimits(process.env);
const policyAllowedTypes = [...new Set(policy.FILE_TYPES.map((t) => t.mime))];

// Security middleware
app.use(helmet());
app.use(cors({
    origin: process.env.CORS_ORIGINS?.split(',') || ['http://localhost:3080', 'http://localhost:8080', 'http://localhost:5173'],
    credentials: true
}));

// Body parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'files-service');
app.use(metricsMiddleware);

// Request logging
app.use((req, res, next) => {
    console.log(`${new Date().toISOString()} - ${req.method} ${req.path}`);
    next();
});

// Initialize storage
const initializeStorage = async () => {
    try {
        console.log('🔧 Initializing storage manager...');
        
        // Storage provider comes from env (STORAGE_PROVIDER=local|aws|azure); defaults to local disk.
        const { config: storageConfig, warning } = storageManager.configFromEnv(process.env, {
            maxFileSize: uploadLimits.maxFileBytes,
            allowedTypes: policyAllowedTypes,
            config: {
                uploadDir: process.env.UPLOAD_DIR || './uploads',
                baseUrl: (process.env.FILES_PUBLIC_URL || 'http://localhost:3010/files')
            }
        });
        if (warning) console.warn(`⚠️ ${warning}`);

        try {
            await storageManager.initialize(storageConfig);
        } catch (providerError) {
            if (storageConfig.provider === 'local') throw providerError;
            // Misconfigured/unreachable cloud storage must not take the service down: degrade to local disk.
            console.error(`⚠️ ${storageConfig.provider} storage unavailable (${providerError.message}); falling back to local storage`);
            await storageManager.initialize({ ...storageConfig, provider: 'local' });
        }
        console.log('✅ File storage initialized successfully');
        
    } catch (error) {
        console.error('💥 Storage initialization error:', error);
        throw error;
    }
};

// Auth: verified JWT (pinned algorithm, expiry required, revocation checked) from the shared
// middleware. There is no unsigned-token / default-user fallback.
const { authenticateToken: verifiedAuth, requireAdmin } = require('../shared/authMiddleware.cjs');
const authenticateToken = verifiedAuth;

// Health check
app.get('/health', (req, res) => {
    res.json({
        status: 'healthy',
        service: 'files-service',
        storage: storageManager.getConfiguration(),
        timestamp: new Date().toISOString()
    });
});

// Storage quota of the tenant's plan. The pre-flight check below only knows the Content-Length of the request; the
// upload route calls req.checkTotalStorage(bytes) again with the size of what would really be stored.
function quotaBlock(usage, bytes) {
    const gb = (n) => (n / (1024 ** 3)).toFixed(2);
    if (!usage.allowed) {
        return {
            status: 429,
            body: {
                success: false,
                error: 'Your storage is full. Remove some attachments or upgrade your plan.',
                current_gb: gb(usage.current),
                limit_gb: gb(usage.limit),
                upgrade_required: true
            }
        };
    }
    // limit -1 = unlimited, also what a fail-open check returns
    if (!usage.unlimited && usage.limit !== -1 && usage.remaining < bytes) {
        return {
            status: 429,
            body: {
                success: false,
                error: `There is not enough storage left for this upload (${policy.formatBytes(Math.max(usage.remaining, 0))} free). Remove some attachments or upgrade your plan.`,
                current_gb: gb(usage.current),
                limit_gb: gb(usage.limit),
                required_gb: gb(bytes),
                remaining_gb: gb(Math.max(usage.remaining, 0)),
                upgrade_required: true
            }
        };
    }
    return null;
}

const checkStorageQuota = async (req, res, next) => {
    try {
        const tenantId = req.user.tenantId;
        const usage = await checkUsageLimit(tenantId, 'storage');
        const uploadSize = parseInt(req.headers['content-length'] || 0, 10) || 0;
        const blocked = quotaBlock(usage, uploadSize);
        if (blocked) return res.status(blocked.status).json(blocked.body);
        req.checkTotalStorage = async (bytes) => quotaBlock(await checkUsageLimit(tenantId, 'storage'), bytes);
        return next();
    } catch (error) {
        console.error('Storage quota check error:', error);
        // The plan check is a billing control, not a safety control: if it cannot run the upload still goes through the
        // size, type and per-request limits.
        return next();
    }
};

// GET /policy and POST /upload (ticket + comment attachments)
registerUploadRoutes(app, { db, storageManager, access, authenticateToken, checkStorageQuota, getLimits: () => uploadLimits });

// Service-to-service attachment upload for inbound e-mail (X-Service-Key; not routed through the gateway)
require('./internal-upload').registerInternalUpload(app, { db, storageManager, checkUsageLimit });

// Profile pictures (before the generic /:fileId routes)
require('./avatar-routes').registerAvatarRoutes(app, { db, storageManager, authenticateToken });

// Storage configuration endpoints
app.get('/config', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const config = storageManager.getConfiguration();
        
        res.json({
            success: true,
            provider: config.provider,
            maxFileSize: config.maxFileSize,
            allowedTypes: config.allowedTypes,
            config: config.providerConfig,
            initialized: config.isInitialized,
            // false unless STORAGE_ALLOW_RUNTIME_CONFIG=true: the settings page then shows the values read-only
            runtimeConfigEnabled: process.env.STORAGE_ALLOW_RUNTIME_CONFIG === 'true'
        });

    } catch (error) {
        console.error('💥 Get config error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get configuration'
        });
    }
});

app.post('/config', authenticateToken, requireAdmin, async (req, res) => {
    // Storage (and its cloud credentials) is configured through environment variables. Changing it at
    // runtime from the API is off by default: it is lost on restart and would let any authenticated user
    // redirect every upload.
    if (process.env.STORAGE_ALLOW_RUNTIME_CONFIG !== 'true') {
        return res.status(403).json({
            success: false,
            error: 'Storage is configured via environment variables (STORAGE_PROVIDER, ...). Runtime changes are disabled.'
        });
    }
    try {
        const { provider, maxFileSize, allowedTypes, config } = req.body;
        
        console.log(`🔧 Updating storage configuration to ${provider}`);
        
        const newConfig = {
            provider,
            // Only ever narrower than the policy: a runtime change can not add types or raise the size limit
            maxFileSize: Math.min(Number(maxFileSize) || uploadLimits.maxFileBytes, uploadLimits.maxFileBytes),
            allowedTypes: Array.isArray(allowedTypes) ? allowedTypes.filter((t) => policyAllowedTypes.includes(t)) : policyAllowedTypes,
            config
        };
        
        // Update storage manager
        await storageManager.updateConfiguration(newConfig);
        
        res.json({
            success: true,
            message: 'Configuration updated successfully',
            config: storageManager.getConfiguration()
        });
        
    } catch (error) {
        console.error('💥 Update config error:', error);
        res.status(500).json({
            success: false,
            error: 'Configuration update failed'
        });
    }
});

// Test storage connection endpoint
app.post('/config/test', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { provider, config } = req.body;
        
        console.log('🧪 Testing storage configuration');
        
        // Tests the provider that is actually in use (a real round trip), not the one named in the body.
        const connectionTest = await storageManager.testConnection();

        res.json({
            success: connectionTest.success,
            message: connectionTest.message,
            error: connectionTest.success ? undefined : connectionTest.error,
            provider: storageManager.getConfiguration().provider
        });
        
    } catch (error) {
        console.error('💥 Storage test error:', error);
        res.status(500).json({
            success: false,
            error: 'Configuration test failed'
        });
    }
});

// Shared by GET /files/:fileName and GET /:fileId/download: stream one attachment to the client.
async function sendAttachment(res, file) {
    const fileData = await storageManager.downloadFile(file.id, file.file_name);

    // Always a download, never rendered: the stored type is only used when it is one of the allow-listed types
    // (older rows may carry a client-sent type such as text/html), and the sandbox CSP stops anything from running.
    res.setHeader('Content-Type', policy.safeDownloadType(file.mime_type));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', attachmentDisposition(file.original_name));

    if (fileData && fileData.buffer) {
        // LocalStorageProvider returns { buffer, fileName, mimeType }
        res.setHeader('Content-Length', fileData.buffer.length);
        res.send(fileData.buffer);
    } else if (fileData instanceof Buffer) {
        res.setHeader('Content-Length', fileData.length);
        res.send(fileData);
    } else {
        // For streams
        res.setHeader('Content-Length', file.file_size);
        fileData.pipe(res);
    }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ticketBelongsToTenant(ticketId, tenantId) {
    const r = await db.query('SELECT 1 FROM tickets WHERE id = $1 AND tenant_id = $2', [String(ticketId), tenantId]);
    return r.rowCount > 0;
}

// Legacy URL form returned by upload (`url: <FILES_PUBLIC_URL>/<stored name>`). It used to serve anything under
// ./uploads to anyone; it now needs the same verified token and tenant ownership as /:fileId/download, and the name
// must be a single plain segment that matches an attachment row of the caller's tenant.
app.get('/files/:fileName', authenticateToken, async (req, res) => {
    const { fileName } = req.params;
    if (!isSafeFileName(fileName)) {
        return res.status(400).json({ success: false, error: 'Invalid file name' });
    }
    try {
        const result = await db.query(
            'SELECT * FROM ticket_attachments WHERE file_name = $1 AND tenant_id = $2 LIMIT 1',
            [fileName, req.user.tenantId]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'File not found or access denied' });
        }
        if (!(await access.canViewAttachment(db, req.user, result.rows[0]))) {
            return res.status(404).json({ success: false, error: 'File not found or access denied' });
        }
        await sendAttachment(res, result.rows[0]);
    } catch (error) {
        console.error('Serve file error:', error);
        if (!res.headersSent) res.status(500).json({ success: false, error: 'Failed to read file' });
    }
});

// Download file by ID
app.get('/:fileId/download', authenticateToken, async (req, res) => {
    try {
        const { fileId } = req.params;
        if (!UUID_RE.test(fileId)) {
            return res.status(404).json({ success: false, error: 'File not found or access denied' });
        }

        console.log(`📥 Downloading file ${fileId}`);

        // Get file metadata from database
        const query = `
            SELECT * FROM ticket_attachments 
            WHERE id = $1 AND tenant_id = $2
        `;

        const result = await db.query(query, [fileId, req.user.tenantId]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'File not found or access denied'
            });
        }

        if (!(await access.canViewAttachment(db, req.user, result.rows[0]))) {
            return res.status(404).json({ success: false, error: 'File not found or access denied' });
        }
        await sendAttachment(res, result.rows[0]);
        console.log(`✅ File ${fileId} download started`);

    } catch (error) {
        console.error('💥 Download file error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to download file'
        });
    }
});

// Delete file by ID
app.delete('/:fileId', authenticateToken, async (req, res) => {
    try {
        const { fileId } = req.params;
        if (!UUID_RE.test(fileId)) {
            return res.status(404).json({ success: false, error: 'File not found or access denied' });
        }

        console.log(`🗑️ Deleting file ${fileId}`);

        // Get file metadata from database
        const query = `
            SELECT * FROM ticket_attachments 
            WHERE id = $1 AND tenant_id = $3 AND ($2::text IS NULL OR uploaded_by::text = $2)
        `;

        const result = await db.query(query, [fileId, access.isAdminUser(req.user) ? null : String(req.user.userId), req.user.tenantId]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'File not found or access denied'
            });
        }

        const file = result.rows[0];

        // Delete from storage
        await storageManager.deleteFile(file.id, file.file_name);

        // Delete from database
        const deleteQuery = `
            DELETE FROM ticket_attachments 
            WHERE id = $1 AND tenant_id = $3 AND ($2::text IS NULL OR uploaded_by::text = $2)
        `;

        await db.query(deleteQuery, [fileId, access.isAdminUser(req.user) ? null : String(req.user.userId), req.user.tenantId]);
        await access.recordAttachmentActivity(db, {
            action: 'attachment_removed',
            ticketId: file.ticket_id,
            userId: req.user.userId,
            file: { id: file.id, name: file.original_name, size: file.file_size, mimeType: file.mime_type },
            commentRow: null
        });

        console.log(`✅ File ${fileId} deleted successfully`);

        res.json({
            success: true,
            message: 'File deleted successfully'
        });

    } catch (error) {
        console.error('💥 Delete file error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to delete file'
        });
    }
});

// Get attachments for a ticket
app.get('/ticket/:ticketId', authenticateToken, async (req, res) => {
    try {
        const { ticketId } = req.params;

        console.log(`📎 Getting attachments for ticket ${ticketId}`);

        const found = await access.getTicketForUser(db, ticketId, req.user);
        if (found.status !== 'ok') {
            return res.status(404).json({ success: false, error: 'Ticket not found' });
        }

        const query = `
            SELECT * FROM ticket_attachments 
            WHERE ticket_id = $1 AND tenant_id = $2${access.isCustomer(req.user) ? ' AND (comment_id IS NULL OR NOT EXISTS (SELECT 1 FROM comments c WHERE c.id = ticket_attachments.comment_id AND c.is_internal))' : ''}
            ORDER BY uploaded_at DESC
        `;

        const result = await db.query(query, [ticketId, req.user.tenantId]);

        console.log(`✅ Found ${result.rows.length} attachment(s) for ticket ${ticketId}`);

        res.json({
            success: true,
            files: result.rows
        });

    } catch (error) {
        console.error('💥 Get ticket attachments error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to get ticket attachments'
        });
    }
});

// Attachments of one ticket, the routes API keys use (gateway: /api/tickets/:id/attachments, scope tickets:read). Same ticket access
// rule as everywhere: staff see their tenant's tickets, customers (and customer-bound keys) only their own, never internal notes.
app.get('/tickets/:ticketId/attachments', authenticateToken, keyNeeds('tickets:read'), async (req, res) => {
    try {
        const found = await access.getTicketForUser(db, req.params.ticketId, req.user);
        if (found.status !== 'ok') return res.status(404).json({ success: false, error: 'Ticket not found' });
        const result = await db.query(
            `SELECT id, original_name, file_size, mime_type, comment_id, uploaded_by, uploaded_at FROM ticket_attachments
              WHERE ticket_id = $1 AND tenant_id = $2${access.isCustomer(req.user) ? ' AND (comment_id IS NULL OR NOT EXISTS (SELECT 1 FROM comments c WHERE c.id = ticket_attachments.comment_id AND c.is_internal))' : ''}
              ORDER BY uploaded_at DESC LIMIT 200`,
            [req.params.ticketId, req.user.tenantId]
        );
        res.json({
            success: true,
            files: result.rows.map((r) => ({
                id: r.id, name: r.original_name, size: Number(r.file_size), mimeType: r.mime_type, commentId: r.comment_id, uploadedAt: r.uploaded_at,
                url: `/api/tickets/${encodeURIComponent(req.params.ticketId)}/attachments/${r.id}`,
            })),
        });
    } catch (error) {
        console.error('Get ticket attachments (by path) error:', error);
        res.status(500).json({ success: false, error: 'Failed to get ticket attachments' });
    }
});

app.get('/tickets/:ticketId/attachments/:fileId', authenticateToken, keyNeeds('tickets:read'), async (req, res) => {
    try {
        const { ticketId, fileId } = req.params;
        if (!UUID_RE.test(fileId)) return res.status(404).json({ success: false, error: 'File not found or access denied' });
        const found = await access.getTicketForUser(db, ticketId, req.user);
        if (found.status !== 'ok') return res.status(404).json({ success: false, error: 'File not found or access denied' });
        const result = await db.query('SELECT * FROM ticket_attachments WHERE id = $1 AND ticket_id = $2 AND tenant_id = $3', [fileId, ticketId, req.user.tenantId]);
        if (result.rows.length === 0 || !(await access.canViewAttachment(db, req.user, result.rows[0]))) {
            return res.status(404).json({ success: false, error: 'File not found or access denied' });
        }
        await sendAttachment(res, result.rows[0]);
    } catch (error) {
        console.error('Download ticket attachment error:', error);
        if (!res.headersSent) res.status(500).json({ success: false, error: 'Failed to download file' });
    }
});

// Associate file with ticket
app.post('/:fileId/associate', authenticateToken, async (req, res) => {
    try {
        const { fileId } = req.params;
        const { ticketId } = req.body;

        if (!ticketId) {
            return res.status(400).json({
                success: false,
                error: 'Ticket ID is required'
            });
        }

        if (!UUID_RE.test(fileId) || (await access.getTicketForUser(db, ticketId, req.user)).status !== 'ok') {
            return res.status(404).json({ success: false, error: 'File or ticket not found or access denied' });
        }

        console.log(`🔗 Associating file ${fileId} with ticket ${ticketId}`);

        // Update the file record to associate it with the ticket
        const query = `
            UPDATE ticket_attachments 
            SET ticket_id = $1 
            WHERE id = $2 AND uploaded_by = $3 AND tenant_id = $4
            RETURNING *
        `;

        const result = await db.query(query, [ticketId, fileId, req.user.userId, req.user.tenantId]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'File not found or access denied'
            });
        }

        console.log(`✅ File ${fileId} successfully associated with ticket ${ticketId}`);

        res.json({
            success: true,
            message: 'File associated with ticket successfully',
            attachment: result.rows[0]
        });

    } catch (error) {
        console.error('💥 Associate file error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to associate file with ticket'
        });
    }
});

// Error handling middleware
app.use((error, req, res, next) => {
    console.error('💥 Files service error:', error);
    
    const failure = multerFailure(error, uploadLimits);
    if (failure) return res.status(failure.status).json(failure.body);

    res.status(500).json({ 
        success: false,
        error: 'Internal server error'
    });
});

// Graceful shutdown
process.on('SIGTERM', async () => {
    console.log('🛑 SIGTERM received, shutting down gracefully...');
    
    try {
        await db.end();
        console.log('✅ Database connections closed');
    } catch (error) {
        console.error('❌ Error closing database:', error);
    }
    
    process.exit(0);
});

// Start server
const startServer = async () => {
    try {
        // Initialize storage first
        await initializeStorage();
        
        // Start HTTP server
        app.listen(PORT, () => {
            console.log(`\n📁 === FlowTicket Files Service ===`);
            console.log(`🚀 Server running on port ${PORT}`);
            console.log(`📋 Health check: http://localhost:${PORT}/health`);
            console.log(`🔧 Storage provider: ${storageManager.getConfiguration().provider}`);
            console.log(`======================================\n`);
        });
        
    } catch (error) {
        console.error('💥 Failed to start files service:', error);
        process.exit(1);
    }
};

startServer();
