import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { scanConfig, scanUpload } = require('../../shared/upload-scan.cjs');

// A fake clamd: reads zINSTREAM, counts the streamed bytes, answers with `reply`.
function fakeClamd(reply, { hang = false } = {}) {
  const seen = { bytes: 0, command: '' };
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let started = false;
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!started) {
        if (buf.length < 10) return;
        seen.command = buf.subarray(0, 10).toString('latin1');
        buf = buf.subarray(10);
        started = true;
      }
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len === 0) { if (!hang) socket.end(`${reply}\0`); return; }
        if (buf.length < 4 + len) return;
        seen.bytes += len;
        buf = buf.subarray(4 + len);
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

describe('upload virus scan (clamd INSTREAM)', () => {
  let open;
  afterEach(() => { open?.close(); open = null; });

  it('is off unless UPLOAD_SCAN_CLAMD is set', async () => {
    expect(scanConfig({})).toBeNull();
    expect(await scanUpload(Buffer.from('x'), 'a.txt', {})).toEqual({ ok: true, scanned: false });
  });

  it('parses host:port, defaults and the fail mode', () => {
    expect(scanConfig({ UPLOAD_SCAN_CLAMD: 'clamav' })).toMatchObject({ host: 'clamav', port: 3310, failOpen: false, timeoutMs: 15000 });
    expect(scanConfig({ UPLOAD_SCAN_CLAMD: '10.0.0.5:3311', UPLOAD_SCAN_FAIL_MODE: 'open', UPLOAD_SCAN_TIMEOUT_MS: '2000' })).toMatchObject({ host: '10.0.0.5', port: 3311, failOpen: true, timeoutMs: 2000 });
    expect(scanConfig({ UPLOAD_SCAN_CLAMD: 'host:99999' })).toBeNull();
  });

  it('streams the whole file and accepts a clean answer', async () => {
    const c = await fakeClamd('stream: OK'); open = c.server;
    const data = Buffer.alloc(200 * 1024, 7);
    const r = await scanUpload(data, 'big.pdf', { UPLOAD_SCAN_CLAMD: `127.0.0.1:${c.port}` });
    expect(r).toEqual({ ok: true, scanned: true });
    expect(c.seen.command).toBe('zINSTREAM\0');
    expect(c.seen.bytes).toBe(data.length);
  });

  it('rejects an infected file with 422', async () => {
    const c = await fakeClamd('stream: Eicar-Test-Signature FOUND'); open = c.server;
    const r = await scanUpload(Buffer.from('x'), 'eicar.txt', { UPLOAD_SCAN_CLAMD: `127.0.0.1:${c.port}` });
    expect(r).toMatchObject({ ok: false, status: 422, code: 'MALWARE_DETECTED' });
  });

  it('fails closed (503) when clamd is down, open when configured', async () => {
    const down = net.createServer(); await new Promise((res) => down.listen(0, '127.0.0.1', res));
    const port = down.address().port; await new Promise((res) => down.close(res));
    const env = { UPLOAD_SCAN_CLAMD: `127.0.0.1:${port}` };
    expect(await scanUpload(Buffer.from('x'), 'a.txt', env)).toMatchObject({ ok: false, status: 503, code: 'SCAN_UNAVAILABLE' });
    expect(await scanUpload(Buffer.from('x'), 'a.txt', { ...env, UPLOAD_SCAN_FAIL_MODE: 'open' })).toEqual({ ok: true, scanned: false });
  });

  it('treats a clamd error answer and a timeout as an outage', async () => {
    const e = await fakeClamd('INSTREAM size limit exceeded. ERROR'); open = e.server;
    expect(await scanUpload(Buffer.from('x'), 'a.txt', { UPLOAD_SCAN_CLAMD: `127.0.0.1:${e.port}` })).toMatchObject({ ok: false, status: 503 });
    e.server.close();
    const h = await fakeClamd('', { hang: true }); open = h.server;
    const r = await scanUpload(Buffer.from('x'), 'a.txt', { UPLOAD_SCAN_CLAMD: `127.0.0.1:${h.port}`, UPLOAD_SCAN_TIMEOUT_MS: '500' });
    expect(r).toMatchObject({ ok: false, status: 503 });
  });
});
