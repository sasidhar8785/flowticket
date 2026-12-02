'use strict';
/**
 * Upload policy: the ONE place that decides what FlowTicket accepts as a file upload.
 *
 * Used by files-service (ticket / comment attachments, profile pictures, inbound e-mail attachments) and by the
 * tenant logo check. The browser mirrors the allow-list and the default limits in src/lib/upload-policy.ts
 * (a unit test keeps the two in step) and reads the live limits from GET /api/files/policy.
 *
 * What is checked, in order (the client-sent Content-Type is never trusted or stored):
 *   1. not empty, not larger than the per-file limit
 *   2. a sanitised display name (no path, control or bidi characters, no reserved names, bounded length)
 *   3. the extension is on the allow-list, and no earlier ".part" of the name is an executable/script extension
 *      (invoice.pdf.exe, shell.php.txt)
 *   4. the CONTENT matches that extension (magic bytes, text sniffing, OOXML / ZIP structure); executables, HTML,
 *      SVG and PHP are refused whatever the name says
 *   5. images: pixel-count limit (image bombs), no script polyglots, GPS / XMP metadata removed (JPEG, PNG)
 *   6. ZIP containers: no path traversal (zip-slip), no nested archives, no executables, bounded entry count and
 *      declared size (zip bombs), no Office macros
 *
 * Limits come from the environment with safe defaults, see resolveLimits().
 */

const MB = 1024 * 1024;

const DEFAULTS = Object.freeze({
    maxFileBytes: 25 * MB,
    maxFiles: 10,
    maxRequestBytes: 50 * MB,
    maxImagePixels: 64_000_000,
    avatarMaxBytes: 2 * MB,
    logoMaxBytes: 200 * 1024,
    zipMaxEntries: 5000,
    zipMaxUncompressedBytes: 1024 * MB,
    zipAllowExecutables: false,
});

/** Allow-list. `detect` names the content check; several extensions can share a mime type. */
const FILE_TYPES = Object.freeze([
    { ext: 'jpg', mime: 'image/jpeg', detect: 'jpeg', group: 'image' },
    { ext: 'jpeg', mime: 'image/jpeg', detect: 'jpeg', group: 'image' },
    { ext: 'png', mime: 'image/png', detect: 'png', group: 'image' },
    { ext: 'gif', mime: 'image/gif', detect: 'gif', group: 'image' },
    { ext: 'webp', mime: 'image/webp', detect: 'webp', group: 'image' },
    { ext: 'pdf', mime: 'application/pdf', detect: 'pdf', group: 'pdf' },
    { ext: 'txt', mime: 'text/plain', detect: 'text', group: 'text' },
    { ext: 'log', mime: 'text/plain', detect: 'text', group: 'text' },
    { ext: 'csv', mime: 'text/csv', detect: 'text', group: 'text' },
    { ext: 'json', mime: 'application/json', detect: 'text', group: 'text' },
    { ext: 'doc', mime: 'application/msword', detect: 'ole', group: 'word' },
    { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', detect: 'ooxml:word/', group: 'word' },
    { ext: 'xls', mime: 'application/vnd.ms-excel', detect: 'ole', group: 'excel' },
    { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', detect: 'ooxml:xl/', group: 'excel' },
    { ext: 'ppt', mime: 'application/vnd.ms-powerpoint', detect: 'ole', group: 'powerpoint' },
    { ext: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', detect: 'ooxml:ppt/', group: 'powerpoint' },
    { ext: 'zip', mime: 'application/zip', detect: 'zip', group: 'archive' },
]);

const TYPE_BY_EXT = new Map(FILE_TYPES.map((t) => [t.ext, t]));
const IMAGE_EXTENSIONS = FILE_TYPES.filter((t) => t.group === 'image').map((t) => t.ext);
const CANONICAL_MIMES = new Set(FILE_TYPES.map((t) => t.mime));

/** Executable / script / active-content extensions. Refused as the extension and as any earlier part of the name. */
const BLOCKED_EXTENSIONS = new Set([
    'exe', 'dll', 'com', 'bat', 'cmd', 'scr', 'pif', 'msi', 'msp', 'mst', 'jar', 'war', 'class', 'js', 'mjs', 'cjs', 'jse',
    'vbs', 'vbe', 'wsf', 'wsh', 'ps1', 'psm1', 'psd1', 'hta', 'lnk', 'url', 'reg', 'cpl', 'inf', 'scf', 'gadget', 'chm',
    'sh', 'bash', 'zsh', 'csh', 'ksh', 'command', 'php', 'php3', 'php4', 'php5', 'php7', 'phtml', 'phar', 'asp', 'aspx',
    'jsp', 'jspx', 'cgi', 'pl', 'py', 'rb', 'html', 'htm', 'xhtml', 'shtml', 'svg', 'svgz', 'swf', 'dmg', 'pkg', 'app',
    'deb', 'rpm', 'apk', 'ipa', 'iso', 'img', 'docm', 'xlsm', 'pptm', 'dotm', 'xltm', 'potm', 'sys', 'ocx', 'vb', 'wsc',
]);
/** Programs that may not travel inside a ZIP (scripts such as .js / .py / .sh are fine in an archive of logs or code). */
const PROGRAM_EXTENSIONS = new Set([
    'exe', 'dll', 'com', 'bat', 'cmd', 'scr', 'pif', 'msi', 'msp', 'jar', 'class', 'vbs', 'vbe', 'wsf', 'wsh', 'ps1', 'hta',
    'lnk', 'cpl', 'reg', 'dmg', 'pkg', 'app', 'apk', 'ipa', 'iso', 'sys', 'ocx', 'docm', 'xlsm', 'pptm',
]);
const ARCHIVE_EXTENSIONS = new Set(['zip', '7z', 'rar', 'gz', 'tgz', 'tar', 'bz2', 'xz', 'jar', 'war', 'cab', 'iso']);

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
// control characters, zero-width / bidi marks (U+200B-200F, U+202A-202E, U+2060-206F), BOM, line / paragraph separators
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g;

// ---------------------------------------------------------------------------------------------------------------
// Limits and the public description of the policy
// ---------------------------------------------------------------------------------------------------------------

function envInt(env, name, fallback, min, max) {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const n = Number.parseInt(String(raw), 10);
    if (!Number.isFinite(n) || n < min || n > max) return fallback;
    return n;
}

/**
 * Limits from the environment:
 *   MAX_FILE_SIZE (bytes per file, 25 MB), MAX_FILES (files per request, 10), MAX_UPLOAD_REQUEST_SIZE (bytes per request, 50 MB),
 *   UPLOAD_MAX_IMAGE_PIXELS (64 million), AVATAR_MAX_BYTES (2 MB), TENANT_LOGO_MAX_BYTES (200 KB),
 *   UPLOAD_ZIP_MAX_ENTRIES (5000), UPLOAD_ZIP_MAX_UNCOMPRESSED_MB (1024), UPLOAD_ZIP_ALLOW_EXECUTABLES (false),
 *   UPLOAD_ALLOWED_EXTENSIONS (comma list narrowing the built-in allow-list; unknown names are ignored).
 */
function resolveLimits(env = process.env) {
    const maxFileBytes = envInt(env, 'MAX_FILE_SIZE', DEFAULTS.maxFileBytes, 1024, 1024 * MB);
    const maxRequestBytes = Math.max(envInt(env, 'MAX_UPLOAD_REQUEST_SIZE', DEFAULTS.maxRequestBytes, 1024, 4096 * MB), maxFileBytes);
    let extensions = FILE_TYPES.map((t) => t.ext);
    const narrow = String(env.UPLOAD_ALLOWED_EXTENSIONS || '').split(',').map((s) => s.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
    if (narrow.length > 0) {
        const kept = extensions.filter((e) => narrow.includes(e));
        if (kept.length > 0) extensions = kept;
    }
    return {
        maxFileBytes,
        maxFiles: envInt(env, 'MAX_FILES', DEFAULTS.maxFiles, 1, 50),
        maxRequestBytes,
        maxImagePixels: envInt(env, 'UPLOAD_MAX_IMAGE_PIXELS', DEFAULTS.maxImagePixels, 10_000, 1_000_000_000),
        avatarMaxBytes: envInt(env, 'AVATAR_MAX_BYTES', DEFAULTS.avatarMaxBytes, 1024, 50 * MB),
        logoMaxBytes: envInt(env, 'TENANT_LOGO_MAX_BYTES', DEFAULTS.logoMaxBytes, 1024, 5 * MB),
        zipMaxEntries: envInt(env, 'UPLOAD_ZIP_MAX_ENTRIES', DEFAULTS.zipMaxEntries, 1, 100_000),
        zipMaxUncompressedBytes: envInt(env, 'UPLOAD_ZIP_MAX_UNCOMPRESSED_MB', DEFAULTS.zipMaxUncompressedBytes / MB, 1, 1024 * 1024) * MB,
        zipAllowExecutables: String(env.UPLOAD_ZIP_ALLOW_EXECUTABLES || '').toLowerCase() === 'true',
        extensions,
    };
}

function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '0 B';
    if (n >= MB) return `${Number((n / MB).toFixed(n >= 10 * MB ? 0 : 1))} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
}

/** Plain-language list of the allowed types, e.g. "images (JPG, PNG, GIF, WebP), PDF, text, CSV and JSON, Word, Excel, PowerPoint and ZIP". */
function supportedSummary(extensions) {
    const has = (e) => extensions.includes(e);
    const parts = [];
    const img = ['jpg', 'png', 'gif', 'webp'].filter(has).map((e) => ({ jpg: 'JPG', png: 'PNG', gif: 'GIF', webp: 'WebP' }[e]));
    if (img.length) parts.push(`images (${img.join(', ')})`);
    if (has('pdf')) parts.push('PDF');
    const text = ['txt', 'log', 'csv', 'json'].filter(has).map((e) => e.toUpperCase());
    if (text.length) parts.push(`text files (${text.join(', ')})`);
    const office = [];
    if (has('doc') || has('docx')) office.push('Word');
    if (has('xls') || has('xlsx')) office.push('Excel');
    if (has('ppt') || has('pptx')) office.push('PowerPoint');
    if (office.length) parts.push(office.join(', '));
    if (has('zip')) parts.push('ZIP');
    return parts.join(', ');
}

/** What GET /api/files/policy returns: everything the browser needs to build accept=, hints and per-file errors. */
function describePolicy(limits = resolveLimits()) {
    const types = FILE_TYPES.filter((t) => limits.extensions.includes(t.ext));
    return {
        maxFileBytes: limits.maxFileBytes,
        maxFiles: limits.maxFiles,
        maxRequestBytes: limits.maxRequestBytes,
        maxImagePixels: limits.maxImagePixels,
        avatarMaxBytes: limits.avatarMaxBytes,
        logoMaxBytes: limits.logoMaxBytes,
        extensions: types.map((t) => t.ext),
        types: types.map((t) => ({ ext: t.ext, mime: t.mime })),
        accept: types.map((t) => `.${t.ext}`).join(','),
        summary: supportedSummary(limits.extensions),
        maxFileLabel: formatBytes(limits.maxFileBytes),
    };
}

// ---------------------------------------------------------------------------------------------------------------
// File names
// ---------------------------------------------------------------------------------------------------------------

/**
 * A name that is safe to store in the database, show in the UI and put in a header: NFC-normalised, no directory part,
 * no control / bidi / zero-width characters, no characters Windows or shells treat specially, no reserved device
 * names, no leading dots, at most `maxLength` characters with the extension kept.
 */
/**
 * multer (busboy) reads multipart file names as Latin-1 although browsers send UTF-8, so "résumé.pdf" arrives as
 * "rÃ©sumÃ©.pdf". When every character is below U+0100 and the bytes form valid UTF-8, the name is decoded again.
 */
function repairUtf8Name(name) {
    if (!/[\u0080-\u00ff]/.test(name) || /[^\u0000-\u00ff]/.test(name)) return name;
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(name, 'latin1'));
    } catch {
        return name;
    }
}

function sanitizeDisplayName(input, maxLength = 150) {
    let name = repairUtf8Name(String(input === undefined || input === null ? '' : input));
    try { name = name.normalize('NFC'); } catch { /* keep as is */ }
    name = name.replace(/\0/g, '');
    name = name.split(/[\\/]/).pop() || '';
    name = name.replace(UNSAFE_NAME_CHARS, '').replace(/[<>:"|?*]/g, '_');
    name = name.replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    if (WINDOWS_RESERVED.test(base.trim())) name = `_${name}`;
    if (name.length > maxLength) {
        const keep = ext.length > 0 && ext.length <= 12 ? ext : '';
        name = `${name.slice(0, maxLength - keep.length)}${keep}`;
    }
    return name || 'file';
}

/** Lower-case final extension without the dot ('' when there is none). */
function extensionOf(name) {
    const s = String(name || '');
    const dot = s.lastIndexOf('.');
    return dot > 0 && dot < s.length - 1 ? s.slice(dot + 1).toLowerCase() : '';
}

/** Earlier ".parts" of the name that are executable / script extensions (invoice.exe.pdf -> ['exe']). */
function blockedInnerExtensions(name) {
    const parts = String(name || '').split('.');
    if (parts.length < 3) return [];
    return parts.slice(1, -1).map((p) => p.trim().toLowerCase()).filter((p) => BLOCKED_EXTENSIONS.has(p));
}

// ---------------------------------------------------------------------------------------------------------------
// Content sniffing
// ---------------------------------------------------------------------------------------------------------------

const startsWith = (buf, bytes, offset = 0) => buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

/** Real type of binary content from its first bytes; 'exe' covers PE, ELF, Mach-O, Java class and #! scripts; null = unknown / text. */
function sniffBinary(buf) {
    if (!buf || buf.length < 2) return null;
    if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
    if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'jpeg';
    if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'gif';
    if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
    if (buf.subarray(0, 1024).includes('%PDF-')) return 'pdf';
    if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) || startsWith(buf, [0x50, 0x4b, 0x05, 0x06]) || startsWith(buf, [0x50, 0x4b, 0x07, 0x08])) return 'zip';
    if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole';
    if (startsWith(buf, [0x4d, 0x5a])) return 'exe'; // MZ
    if (startsWith(buf, [0x7f, 0x45, 0x4c, 0x46])) return 'exe'; // ELF
    if (startsWith(buf, [0xfe, 0xed, 0xfa, 0xce]) || startsWith(buf, [0xfe, 0xed, 0xfa, 0xcf]) || startsWith(buf, [0xce, 0xfa, 0xed, 0xfe]) || startsWith(buf, [0xcf, 0xfa, 0xed, 0xfe]) || startsWith(buf, [0xca, 0xfe, 0xba, 0xbe])) return 'exe';
    if (startsWith(buf, [0x23, 0x21])) return 'exe'; // #!
    return null;
}

function hasUtf16Bom(buf) {
    return startsWith(buf, [0xff, 0xfe]) || startsWith(buf, [0xfe, 0xff]);
}

/** Plain text (UTF-8 / UTF-16 with BOM / single-byte): no NUL bytes and almost no control characters in the first 8 KB. */
function looksLikeText(buf) {
    const sample = buf.subarray(0, 8192);
    if (sample.length === 0) return true;
    if (hasUtf16Bom(sample)) return true;
    let control = 0;
    for (const byte of sample) {
        if (byte === 0) return false;
        if ((byte < 9 || (byte > 13 && byte < 32)) && byte !== 27) control += 1;
    }
    return control / sample.length < 0.02;
}

/** Text that is really a web page, SVG, PHP or script: refused for .txt / .csv / .json / .log. */
function looksLikeActiveText(buf) {
    let head;
    if (hasUtf16Bom(buf)) head = buf.subarray(2, 4098).toString(buf[0] === 0xff ? 'utf16le' : 'latin1');
    else head = buf.subarray(0, 2048).toString('utf8').replace(/^\ufeff/, '');
    head = head.trimStart().toLowerCase();
    if (/^(<!doctype\s+html|<html|<head|<body|<script|<svg|<iframe|<meta|<\?php|<%|#!)/.test(head)) return true;
    if (head.startsWith('<?xml') && /<svg[\s>]/.test(head)) return true;
    return false;
}

// ---------------------------------------------------------------------------------------------------------------
// Image parsing (dimensions) and metadata removal
// ---------------------------------------------------------------------------------------------------------------

/** { width, height } from the file header; null when it cannot be read. */
function imageSize(buf, kind) {
    try {
        if (kind === 'png') {
            if (buf.length < 24 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
            return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
        }
        if (kind === 'gif') {
            if (buf.length < 10) return null;
            return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
        }
        if (kind === 'jpeg') {
            let i = 2;
            while (i + 9 < buf.length) {
                if (buf[i] !== 0xff) { i += 1; continue; }
                const marker = buf[i + 1];
                if (marker === 0xff) { i += 1; continue; }
                if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
                const length = buf.readUInt16BE(i + 2);
                if (length < 2) return null;
                const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
                if (isSof) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
                i += 2 + length;
            }
            return null;
        }
        if (kind === 'webp') {
            const tag = buf.toString('latin1', 12, 16);
            if (tag === 'VP8X' && buf.length >= 30) return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
            if (tag === 'VP8 ' && buf.length >= 30) return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
            if (tag === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
                const b = buf.subarray(21, 25);
                return { width: 1 + (b[0] | ((b[1] & 0x3f) << 8)), height: 1 + ((b[1] >> 6) | (b[2] << 2) | ((b[3] & 0x0f) << 10)) };
            }
        }
    } catch { /* fall through */ }
    return null;
}

const TIFF_TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

/** Empties the GPS IFD of an Exif block in place (tags, their out-of-line values and the entry count), keeps the rest. */
function wipeGpsIfd(segment, tiffStart) {
    const big = segment.toString('latin1', tiffStart, tiffStart + 2) === 'MM';
    const u16 = (o) => (big ? segment.readUInt16BE(o) : segment.readUInt16LE(o));
    const u32 = (o) => (big ? segment.readUInt32BE(o) : segment.readUInt32LE(o));
    const ifd0 = tiffStart + u32(tiffStart + 4);
    if (ifd0 + 2 > segment.length) return false;
    const count = u16(ifd0);
    for (let n = 0; n < count; n += 1) {
        const entry = ifd0 + 2 + n * 12;
        if (entry + 12 > segment.length) return false;
        if (u16(entry) !== 0x8825) continue;
        const gps = tiffStart + u32(entry + 8);
        if (gps + 2 > segment.length) return false;
        const gpsCount = u16(gps);
        if (gps + 2 + gpsCount * 12 > segment.length) return false;
        for (let g = 0; g < gpsCount; g += 1) {
            const e = gps + 2 + g * 12;
            const size = (TIFF_TYPE_SIZE[u16(e + 2)] || 1) * u32(e + 4);
            if (size > 4) {
                const at = tiffStart + u32(e + 8);
                if (at >= 0 && at + size <= segment.length) segment.fill(0, at, at + size);
            }
        }
        segment.fill(0, gps + 2, gps + 2 + gpsCount * 12);
        segment.writeUInt16BE(0, gps); // count 0 in either byte order
        return true;
    }
    return true;
}

/** JPEG without GPS position, XMP and Photoshop/IPTC blocks (orientation, camera model and the pixels are untouched). */
function stripJpegMetadata(buf) {
    const out = [buf.subarray(0, 2)];
    let i = 2;
    while (i + 4 <= buf.length) {
        if (buf[i] !== 0xff) return buf;
        const marker = buf[i + 1];
        if (marker === 0xff) { i += 1; continue; }
        if (marker === 0xda) { out.push(buf.subarray(i)); return Buffer.concat(out); } // start of scan: the rest is image data
        if (marker === 0xd9) { out.push(buf.subarray(i)); return Buffer.concat(out); }
        const length = buf.readUInt16BE(i + 2);
        if (length < 2 || i + 2 + length > buf.length) return buf;
        const segment = buf.subarray(i, i + 2 + length);
        const data = segment.subarray(4);
        if (marker === 0xe1 && data.toString('latin1', 0, 6) === 'Exif\0\0') {
            const copy = Buffer.from(segment);
            try { if (!wipeGpsIfd(copy.subarray(4), 6)) return buf; } catch { return buf; }
            out.push(copy);
        } else if (marker === 0xe1 && data.toString('latin1', 0, 28).startsWith('http://ns.adobe.com/xap/')) {
            // XMP packet: dropped
        } else if (marker === 0xed) {
            // Photoshop / IPTC: dropped
        } else {
            out.push(segment);
        }
        i += 2 + length;
    }
    return buf;
}

/** PNG without eXIf chunks and XMP text chunks. */
function stripPngMetadata(buf) {
    const out = [buf.subarray(0, 8)];
    let i = 8;
    while (i + 12 <= buf.length) {
        const length = buf.readUInt32BE(i);
        const type = buf.toString('latin1', i + 4, i + 8);
        const end = i + 12 + length;
        if (end > buf.length) return buf;
        const isXmp = type === 'iTXt' && buf.toString('latin1', i + 8, i + 8 + 17) === 'XML:com.adobe.xmp';
        if (type !== 'eXIf' && !isXmp) out.push(buf.subarray(i, end));
        i = end;
        if (type === 'IEND') break;
    }
    return Buffer.concat(out);
}

// ---------------------------------------------------------------------------------------------------------------
// ZIP containers
// ---------------------------------------------------------------------------------------------------------------

/** Entries of the central directory: [{ name, compressed, uncompressed, encrypted }] or { error }. Nothing is inflated. */
function readZipEntries(buf, maxEntries) {
    const min = Math.max(0, buf.length - 65557);
    let eocd = -1;
    for (let i = buf.length - 22; i >= min; i -= 1) {
        if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) return { error: 'the ZIP structure is damaged' };
    const total = buf.readUInt16LE(eocd + 10);
    const dirSize = buf.readUInt32LE(eocd + 12);
    const dirOffset = buf.readUInt32LE(eocd + 16);
    if (total === 0xffff || dirOffset === 0xffffffff || dirSize === 0xffffffff) return { error: 'ZIP64 archives are not supported' };
    if (total > maxEntries) return { error: `it contains more than ${maxEntries} files` };
    if (dirOffset + dirSize > buf.length) return { error: 'the ZIP structure is damaged' };
    const entries = [];
    let p = dirOffset;
    for (let n = 0; n < total; n += 1) {
        if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return { error: 'the ZIP structure is damaged' };
        const flags = buf.readUInt16LE(p + 8);
        const nameLength = buf.readUInt16LE(p + 28);
        const extraLength = buf.readUInt16LE(p + 30);
        const commentLength = buf.readUInt16LE(p + 32);
        if (p + 46 + nameLength > buf.length) return { error: 'the ZIP structure is damaged' };
        entries.push({
            name: buf.toString((flags & 0x800) ? 'utf8' : 'latin1', p + 46, p + 46 + nameLength),
            compressed: buf.readUInt32LE(p + 20),
            uncompressed: buf.readUInt32LE(p + 24),
            encrypted: (flags & 1) === 1,
        });
        p += 46 + nameLength + extraLength + commentLength;
    }
    return { entries };
}

function zipEntryProblem(name) {
    if (/\0/.test(name)) return 'a file name inside it is invalid';
    const normalised = name.replace(/\\/g, '/');
    if (normalised.startsWith('/') || /^[a-zA-Z]:/.test(normalised)) return 'it contains files with absolute paths';
    if (normalised.split('/').includes('..')) return 'it contains files that would be extracted outside their folder';
    return null;
}

/** null when the ZIP is acceptable, otherwise a plain-language reason. `kind` is 'zip' or an OOXML part prefix ('word/'). */
function inspectZip(buf, kind, limits) {
    const read = readZipEntries(buf, limits.zipMaxEntries);
    if (read.error) return read.error;
    const { entries } = read;
    let uncompressed = 0;
    let compressed = 0;
    for (const entry of entries) {
        const bad = zipEntryProblem(entry.name);
        if (bad) return bad;
        uncompressed += entry.uncompressed;
        compressed += entry.compressed;
        if (entry.uncompressed > 10 * MB && entry.compressed > 0 && entry.uncompressed / entry.compressed > 1000) return 'it expands to a suspicious size (a ZIP bomb)';
    }
    if (uncompressed > limits.zipMaxUncompressedBytes) return `it expands to more than ${formatBytes(limits.zipMaxUncompressedBytes)}`;
    if (compressed > 0 && uncompressed / compressed > 5000) return 'it expands to a suspicious size (a ZIP bomb)';
    const names = entries.map((e) => e.name.replace(/\\/g, '/'));
    if (kind === 'zip') {
        const nested = names.find((n) => ARCHIVE_EXTENSIONS.has(extensionOf(n)));
        if (nested) return 'it contains another archive; please attach the files without nesting archives';
        if (!limits.zipAllowExecutables) {
            const exe = names.find((n) => PROGRAM_EXTENSIONS.has(extensionOf(n)));
            if (exe) return 'it contains a program or script file that cannot be attached';
        }
        return null;
    }
    if (!names.includes('[Content_Types].xml') || !names.some((n) => n.startsWith(kind))) return 'it is not a valid Office document';
    if (names.some((n) => /(^|\/)vbaProject\.bin$/i.test(n))) return 'it contains macros';
    return null;
}

// ---------------------------------------------------------------------------------------------------------------
// The inspection pipeline
// ---------------------------------------------------------------------------------------------------------------

const fail = (status, code, message) => ({ ok: false, status, code, message });

function describeDetected(kind) {
    return { png: 'a PNG image', jpeg: 'a JPEG image', gif: 'a GIF image', webp: 'a WebP image', pdf: 'a PDF', zip: 'a ZIP archive', ole: 'an old Office document', exe: 'a program' }[kind] || 'another kind of file';
}

/**
 * Decide whether an uploaded file may be stored.
 * @param {{ originalName: string, buffer: Buffer }} file  raw upload (the client-sent mimetype is deliberately not an input)
 * @param {{ limits?: object, only?: string[] }} [options]  `only` = restrict the extensions (avatars: images)
 * @returns {{ ok: true, name: string, ext: string, mime: string, kind: string, buffer: Buffer, size: number, stripped: boolean }
 *          | { ok: false, status: number, code: string, message: string }}
 */
function inspectUpload(file, options = {}) {
    const limits = options.limits || resolveLimits();
    const buffer = file && Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.alloc(0);
    const name = sanitizeDisplayName(file && file.originalName);
    const ext = extensionOf(name);
    const allowedExts = options.only ? limits.extensions.filter((e) => options.only.includes(e)) : limits.extensions;

    if (buffer.length === 0) return fail(400, 'EMPTY_FILE', 'The file is empty (0 bytes).');
    const maxBytes = options.maxBytes || limits.maxFileBytes;
    if (buffer.length > maxBytes) return fail(413, 'FILE_TOO_LARGE', `The file is ${formatBytes(buffer.length)}. Files can be up to ${formatBytes(maxBytes)}.`);

    if (!ext) return fail(415, 'NO_EXTENSION', `The file has no extension, so its type can't be checked. Supported: ${supportedSummary(allowedExts)}.`);
    const inner = blockedInnerExtensions(name);
    if (inner.length > 0) return fail(415, 'DOUBLE_EXTENSION', `The name contains ".${inner[0]}", which looks like a program or script. Rename the file and try again.`);
    const type = TYPE_BY_EXT.get(ext);
    if (BLOCKED_EXTENSIONS.has(ext) || !type || !allowedExts.includes(ext)) {
        return fail(415, 'TYPE_NOT_ALLOWED', `.${ext} files aren't supported. Supported: ${supportedSummary(allowedExts)}.`);
    }

    const sniffed = sniffBinary(buffer);
    if (sniffed === 'exe') return fail(415, 'EXECUTABLE_CONTENT', `The content of this file is a program or script, not a .${ext} file.`);

    let finalExt = ext;
    let finalType = type;
    let kind = type.detect;

    if (type.group === 'image') {
        const imageKinds = ['png', 'jpeg', 'gif', 'webp'];
        if (!imageKinds.includes(sniffed)) return fail(415, 'CONTENT_MISMATCH', `The content isn't a real image (it looks like ${sniffed ? describeDetected(sniffed) : 'text or another kind of file'}).`);
        if (sniffed !== type.detect) {
            // A PNG called .jpg: accept it under its real type so the stored name and type are right
            finalExt = sniffed === 'jpeg' ? 'jpg' : sniffed;
            finalType = TYPE_BY_EXT.get(finalExt);
            if (!allowedExts.includes(finalExt)) return fail(415, 'TYPE_NOT_ALLOWED', `.${finalExt} files aren't supported. Supported: ${supportedSummary(allowedExts)}.`);
            kind = sniffed;
        }
        for (const marker of ['<script', '<SCRIPT', '<?php', '<html', '<HTML', '<!DOCTYPE html', '<svg', 'javascript:']) {
            if (buffer.includes(marker)) return fail(415, 'ACTIVE_CONTENT', 'The image contains hidden script or web page content.');
        }
        const size = imageSize(buffer, kind);
        if (!size || size.width < 1 || size.height < 1) return fail(415, 'CONTENT_MISMATCH', "The image is damaged or can't be read.");
        if (size.width * size.height > limits.maxImagePixels) {
            return fail(413, 'IMAGE_TOO_LARGE', `The image is ${size.width} x ${size.height} pixels. Images can be up to ${Math.round(limits.maxImagePixels / 1_000_000)} megapixels; please shrink it first.`);
        }
        let cleaned = buffer;
        if (kind === 'jpeg') cleaned = stripJpegMetadata(buffer);
        else if (kind === 'png') cleaned = stripPngMetadata(buffer);
        return { ok: true, name: replaceExtension(name, finalExt), ext: finalExt, mime: finalType.mime, kind, buffer: cleaned, size: cleaned.length, stripped: cleaned !== buffer };
    }

    if (type.group === 'pdf') {
        if (sniffed !== 'pdf') return fail(415, 'CONTENT_MISMATCH', `The content isn't a real PDF (it looks like ${sniffed ? describeDetected(sniffed) : 'text or another kind of file'}).`);
    } else if (type.detect === 'text') {
        if (sniffed || !looksLikeText(buffer)) return fail(415, 'CONTENT_MISMATCH', `The content isn't plain text${sniffed ? ` (it looks like ${describeDetected(sniffed)})` : ''}.`);
        if (looksLikeActiveText(buffer)) return fail(415, 'ACTIVE_CONTENT', 'The file is a web page, script or SVG image, which cannot be attached. Attach a screenshot or PDF instead.');
    } else if (type.detect === 'ole') {
        if (sniffed !== 'ole') return fail(415, 'CONTENT_MISMATCH', `The content isn't a real .${ext} document (it looks like ${sniffed ? describeDetected(sniffed) : 'text or another kind of file'}).`);
    } else {
        // zip and the OOXML formats are ZIP containers
        if (sniffed !== 'zip') return fail(415, 'CONTENT_MISMATCH', `The content isn't a real .${ext} file (it looks like ${sniffed ? describeDetected(sniffed) : 'text or another kind of file'}).`);
        const problem = inspectZip(buffer, type.detect === 'zip' ? 'zip' : type.detect.slice('ooxml:'.length), limits);
        if (problem) return fail(415, 'UNSAFE_ARCHIVE', `This file can't be attached: ${problem}.`);
    }
    return { ok: true, name, ext: finalExt, mime: type.mime, kind, buffer, size: buffer.length, stripped: false };
}

function replaceExtension(name, ext) {
    const dot = name.lastIndexOf('.');
    return `${dot > 0 ? name.slice(0, dot) : name}.${ext}`;
}

/** A name for the stored object that contains no user text: "file.<ext>" (the real name lives in the database). */
function storageLabel(ext) {
    return `file.${/^[a-z0-9]{1,8}$/.test(ext) ? ext : 'bin'}`;
}

/** Content-Type to send on download: the canonical type for a known mime, otherwise a generic binary type. */
function safeDownloadType(mime) {
    const base = String(mime || '').split(';')[0].trim().toLowerCase();
    return CANONICAL_MIMES.has(base) ? base : 'application/octet-stream';
}

/**
 * Checks a `data:image/...;base64,` URI (tenant logo): the declared type is one of PNG / JPEG / GIF / WebP, the bytes
 * really are that type, the size is within `maxBytes` and the pixel count within the image limit.
 * Returns the value to store (metadata removed), or a { error } message.
 */
function inspectImageDataUri(value, options = {}) {
    const limits = options.limits || resolveLimits();
    const match = /^data:image\/(png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(value));
    if (!match) return { error: 'Use a PNG, JPEG, GIF or WebP image.' };
    const buffer = Buffer.from(match[2], 'base64');
    const wanted = match[1] === 'jpg' ? 'jpeg' : match[1];
    const result = inspectUpload({ originalName: `logo.${wanted === 'jpeg' ? 'jpg' : wanted}`, buffer }, { limits, only: IMAGE_EXTENSIONS, maxBytes: options.maxBytes || limits.logoMaxBytes });
    if (!result.ok) return { error: result.message };
    return { value: `data:${result.mime};base64,${result.buffer.toString('base64')}` };
}

module.exports = {
    MB,
    DEFAULTS,
    FILE_TYPES,
    BLOCKED_EXTENSIONS,
    IMAGE_EXTENSIONS,
    resolveLimits,
    describePolicy,
    supportedSummary,
    formatBytes,
    sanitizeDisplayName,
    repairUtf8Name,
    extensionOf,
    blockedInnerExtensions,
    sniffBinary,
    looksLikeText,
    looksLikeActiveText,
    imageSize,
    stripJpegMetadata,
    stripPngMetadata,
    readZipEntries,
    inspectZip,
    inspectUpload,
    inspectImageDataUri,
    storageLabel,
    safeDownloadType,
};
