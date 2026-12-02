'use strict';

/**
 * Path-safety helpers for the local storage provider and the file-serving route.
 * A stored object name is "<uuid>_<sanitized original name>": a single path segment.
 */
const path = require('path');

/** Decode a URL-encoded name, returning null if it is malformed. Decodes at most twice so that
 *  "%252e%252e" cannot sneak past a single decode. */
function safeDecode(name) {
    let value = String(name);
    for (let i = 0; i < 2; i += 1) {
        try {
            const decoded = decodeURIComponent(value);
            if (decoded === value) break;
            value = decoded;
        } catch {
            return null;
        }
    }
    return value;
}

/** True when `name` is a plain single-segment file name. */
function isSafeFileName(name) {
    if (typeof name !== 'string' || name.length === 0 || name.length > 300) return false;
    const decoded = safeDecode(name);
    if (decoded === null) return false;
    for (const candidate of [name, decoded]) {
        if (candidate === '.' || candidate === '..') return false;
        if (/[\\/\0]/.test(candidate)) return false;
        if (path.isAbsolute(candidate) || path.win32.isAbsolute(candidate)) return false;
    }
    return true;
}

/** Resolve `name` inside `baseDir`; throws if it is not a safe single segment or escapes baseDir. */
function resolveInside(baseDir, name) {
    if (!isSafeFileName(name)) throw new Error('Invalid file name');
    const base = path.resolve(baseDir);
    const full = path.resolve(base, name);
    if (full !== base && !full.startsWith(base + path.sep)) throw new Error('Invalid file name');
    return full;
}

/** Make a value safe inside a quoted Content-Disposition filename parameter. */
function contentDispositionName(name) {
    return String(name || 'download').replace(/[\r\n"\\/\0]/g, '_').replace(/[^\x20-\x7e]/g, '_').slice(0, 200) || 'download';
}

/**
 * Content-Disposition value for a download: always "attachment", an ASCII fallback in filename= and the real name
 * (RFC 5987) in filename*=. Control, bidi-override and path characters never reach the header.
 */
function attachmentDisposition(name) {
    const clean = String(name || 'download')
        .normalize('NFC')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\\/:*?"<>|]/g, '_')
        .slice(0, 200) || 'download';
    const ascii = clean.replace(/[^\x20-\x7e]/g, '_').replace(/%/g, '_');
    const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

module.exports = { safeDecode, isSafeFileName, resolveInside, contentDispositionName, attachmentDisposition };
