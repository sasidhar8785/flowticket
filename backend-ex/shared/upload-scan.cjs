'use strict';
/**
 * Optional malware scan of uploads through a ClamAV daemon (clamd). OFF by default; nothing is started or installed by
 * FlowTicket: you run clamd yourself (for example the clamav/clamav container) and point FlowTicket at it.
 *
 *   UPLOAD_SCAN_CLAMD=host:port        enables scanning (e.g. clamav:3310). Unset or empty = no scan.
 *   UPLOAD_SCAN_FAIL_MODE=closed|open  what to do when clamd cannot be reached or times out (default closed:
 *                                      the upload is refused with 503; open: the file is accepted and a warning logged)
 *   UPLOAD_SCAN_TIMEOUT_MS=15000       connect + scan time limit
 *
 * Protocol: clamd INSTREAM over TCP (zINSTREAM, length-prefixed chunks, zero-length terminator).
 * Files larger than clamd's StreamMaxLength (default 25 MB) are refused by clamd with "size limit exceeded"; raise
 * StreamMaxLength in clamd.conf to at least MAX_FILE_SIZE, or the scan result is treated like an outage (see fail mode).
 */
const net = require('net');

const CHUNK = 64 * 1024;

/** { host, port, failOpen, timeoutMs } or null when scanning is off. */
function scanConfig(env = process.env) {
    const target = String(env.UPLOAD_SCAN_CLAMD || '').trim();
    if (!target) return null;
    const match = /^(?:\[([^\]]+)\]|([^:\s]+))(?::(\d{1,5}))?$/.exec(target);
    if (!match) return null;
    const port = match[3] ? Number.parseInt(match[3], 10) : 3310;
    if (!(port > 0 && port < 65536)) return null;
    const timeoutMs = Number.parseInt(env.UPLOAD_SCAN_TIMEOUT_MS || '', 10);
    return {
        host: match[1] || match[2],
        port,
        failOpen: String(env.UPLOAD_SCAN_FAIL_MODE || 'closed').toLowerCase() === 'open',
        timeoutMs: Number.isFinite(timeoutMs) && timeoutMs >= 500 ? timeoutMs : 15000,
    };
}

/** Streams `buffer` to clamd. Resolves { status: 'clean' } | { status: 'infected', signature } | { status: 'error', error }. Never rejects. */
function clamdScan(buffer, { host, port, timeoutMs }) {
    return new Promise((resolve) => {
        let settled = false;
        let reply = '';
        const socket = net.createConnection({ host, port });
        const finish = (result) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(result);
        };
        socket.setTimeout(timeoutMs, () => finish({ status: 'error', error: 'timeout' }));
        socket.on('error', (error) => finish({ status: 'error', error: error.code || error.message }));
        socket.on('data', (data) => { reply += data.toString('utf8'); });
        socket.on('close', () => {
            const text = reply.replace(/\0/g, '').trim();
            if (/\bOK$/.test(text)) return finish({ status: 'clean' });
            const found = /^stream:\s*(.+?)\s+FOUND$/.exec(text);
            if (found) return finish({ status: 'infected', signature: found[1] });
            return finish({ status: 'error', error: text || 'no answer from clamd' });
        });
        socket.on('connect', () => {
            socket.write('zINSTREAM\0');
            for (let offset = 0; offset < buffer.length; offset += CHUNK) {
                const chunk = buffer.subarray(offset, Math.min(offset + CHUNK, buffer.length));
                const header = Buffer.alloc(4);
                header.writeUInt32BE(chunk.length, 0);
                socket.write(header);
                socket.write(chunk);
            }
            socket.write(Buffer.alloc(4)); // zero-length chunk ends the stream
        });
    });
}

/**
 * Policy wrapper used by the upload routes.
 * @returns {Promise<{ ok: true, scanned: boolean } | { ok: false, status: number, code: string, message: string }>}
 */
async function scanUpload(buffer, name, env = process.env, scanner = clamdScan) {
    const config = scanConfig(env);
    if (!config) return { ok: true, scanned: false };
    const result = await scanner(buffer, config);
    if (result.status === 'clean') return { ok: true, scanned: true };
    if (result.status === 'infected') {
        console.warn(`upload scan: "${name}" rejected, signature ${result.signature}`);
        return { ok: false, status: 422, code: 'MALWARE_DETECTED', message: 'The file was blocked because the virus scan found malware in it.' };
    }
    if (config.failOpen) {
        console.warn(`upload scan: clamd unavailable (${result.error}); accepting "${name}" because UPLOAD_SCAN_FAIL_MODE=open`);
        return { ok: true, scanned: false };
    }
    console.error(`upload scan: clamd unavailable (${result.error}); refusing "${name}" (UPLOAD_SCAN_FAIL_MODE=closed)`);
    return { ok: false, status: 503, code: 'SCAN_UNAVAILABLE', message: "Files can't be accepted right now because the virus scanner is unavailable. Try again in a moment." };
}

module.exports = { scanConfig, clamdScan, scanUpload };
