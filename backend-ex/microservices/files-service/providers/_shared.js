'use strict';

/**
 * Helpers shared by the cloud storage adapters (S3 / Azure Blob).
 *
 * Object naming matches LocalStorageProvider so the files-service database contract is unchanged:
 *   fileName = "<uuid>_<sanitized original name>"   (stored in ticket_attachments.file_name)
 *   object key = <STORAGE_KEY_PREFIX><fileName>
 * Download/delete receive the stored fileName and rebuild the key from it. Names are restricted to
 * [A-Za-z0-9._-] so a caller can never address another prefix or container path.
 */

const SAFE_NAME = /^[A-Za-z0-9._-]{1,255}$/;

function sanitizeFileName(fileName) {
    const base = String(fileName || 'file').split(/[\\/]/).pop();
    return base.replace(/[^a-zA-Z0-9.-]/g, '_').replace(/_{2,}/g, '_').substring(0, 200) || 'file';
}

function normalizePrefix(prefix) {
    const p = String(prefix === undefined ? 'attachments/' : prefix).replace(/^\/+/, '');
    return p === '' || p.endsWith('/') ? p : `${p}/`;
}

function assertSafeName(fileName) {
    if (!SAFE_NAME.test(String(fileName || ''))) {
        throw new Error('Invalid file name');
    }
    return fileName;
}

// Cloud object metadata values must be ASCII-safe; keep only defined values.
function buildObjectMetadata(file, metadata, fileId) {
    const entries = {
        originalname: encodeURIComponent(file.originalname || ''),
        fileid: fileId,
        tenantid: metadata && metadata.tenantId,
        ticketid: metadata && metadata.ticketId,
        uploadedby: metadata && (metadata.uploadedBy || metadata.userId)
    };
    const out = {};
    for (const [k, v] of Object.entries(entries)) {
        if (v !== undefined && v !== null && v !== '') out[k] = String(v);
    }
    return out;
}

function originalNameFrom(storedName, metadata) {
    if (metadata && metadata.originalname) {
        try { return decodeURIComponent(metadata.originalname); } catch (e) { /* fall through */ }
    }
    return storedName.length > 37 ? storedName.substring(37) : storedName;
}

module.exports = { sanitizeFileName, normalizePrefix, assertSafeName, buildObjectMetadata, originalNameFrom };
