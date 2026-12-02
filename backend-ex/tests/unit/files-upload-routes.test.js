import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import zlib from 'node:zlib';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const policy = require('../../shared/upload-policy.cjs');
const { registerUploadRoutes } = require('../../microservices/files-service/upload-routes.js');
const { registerInternalUpload } = require('../../microservices/files-service/internal-upload.js');
const { registerAvatarRoutes } = require('../../microservices/files-service/avatar-routes.js');

const PNG = (() => {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.alloc(4))), chunk('IEND', Buffer.alloc(0))]);
})();
const PDF = Buffer.from('%PDF-1.4\n%%EOF');

function harness({ limits = policy.resolveLimits({}), user = { userId: 'u1', tenantId: 't1', role: 'agent' }, ticketStatus = 'ok', dbFails = false } = {}) {
  const stored = [];
  const deleted = [];
  const rows = [];
  const storageManager = {
    uploadFile: vi.fn(async (file) => {
      const fileId = `id-${stored.length + 1}`;
      const filename = `${fileId}_${file.originalname}`;
      stored.push({ fileId, filename, file });
      return { fileId, filename, path: `/up/${filename}`, url: `http://files/${filename}` };
    }),
    deleteFile: vi.fn(async (id, name) => { deleted.push(name); }),
    getConfiguration: () => ({ provider: 'local' }),
  };
  const db = {
    query: vi.fn(async (sql, params) => {
      if (/INSERT INTO ticket_attachments/.test(sql)) {
        if (dbFails) throw new Error('db down');
        rows.push(params);
        return { rows: [] };
      }
      if (/FROM tickets/.test(sql)) return { rows: [{ '?column?': 1 }] };
      if (/INSERT INTO user_avatars/.test(sql)) return { rows: [{ updated_at: '2026-01-01T00:00:00Z' }] };
      return { rows: [] };
    }),
  };
  const access = {
    getTicketForUser: vi.fn(async () => ({ status: ticketStatus })),
    getCommentForAttachment: vi.fn(async () => ({ id: 7, is_internal: false })),
    recordAttachmentActivity: vi.fn(async () => {}),
  };
  const authenticateToken = (req, res, next) => { req.user = user; next(); };
  const app = express();
  const checkStorageQuota = (req, res, next) => next();
  registerUploadRoutes(app, { db, storageManager, access, authenticateToken, checkStorageQuota, getLimits: () => limits });
  registerInternalUpload(app, { db, storageManager, checkUsageLimit: async () => ({ allowed: true }) });
  registerAvatarRoutes(app, { db, storageManager, authenticateToken });
  return { app, stored, deleted, rows, storageManager, access };
}

describe('GET /policy', () => {
  it('returns the live limits and the accept list', async () => {
    const { app } = harness({ limits: policy.resolveLimits({ MAX_FILE_SIZE: String(5 * 1024 * 1024), MAX_FILES: '4' }) });
    const res = await request(app).get('/policy');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ maxFileBytes: 5 * 1024 * 1024, maxFiles: 4, maxFileLabel: '5 MB' });
    expect(res.body.data.accept).toContain('.pdf');
  });
});

describe('POST /upload', () => {
  it('stores a real PNG under a server-generated name with the sniffed type', async () => {
    const { app, stored, rows } = harness();
    const res = await request(app).post('/upload').field('ticketId', 'TICK-1').attach('files', PNG, { filename: '../../my screenshot.png', contentType: 'text/html' });
    expect(res.status).toBe(200);
    expect(res.body.files[0]).toMatchObject({ originalName: 'my screenshot.png', mimeType: 'image/png' });
    expect(stored[0].file.originalname).toBe('file.png'); // no user text in the stored name
    expect(stored[0].file.mimetype).toBe('image/png');
    expect(rows[0][3]).toBe('my screenshot.png'); // original_name column
    expect(rows[0][5]).toBe('image/png');
  });

  it('refuses disguised and dangerous files with a plain message and the right status', async () => {
    const { app, stored } = harness();
    const cases = [
      ['invoice.pdf.exe', Buffer.from('MZ....'), 415, /\.exe/],
      ['fake.png', Buffer.from('<html><script>alert(1)</script>'), 415, /real image/],
      ['shell.php.txt', Buffer.from('<?php'), 415, /program or script/],
      ['empty.txt', Buffer.alloc(0), 400, /empty/],
    ];
    for (const [name, data, status, message] of cases) {
      const res = await request(app).post('/upload').field('ticketId', 'TICK-1').attach('files', data, { filename: name, contentType: 'application/pdf' });
      expect(res.status, name).toBe(status);
      expect(res.body.success).toBe(false);
      expect(res.body.error, name).toMatch(message);
    }
    expect(stored).toHaveLength(0);
  });

  it('accepts the good files of a mixed upload and reports the bad ones per file', async () => {
    const { app, stored } = harness();
    const res = await request(app).post('/upload').field('ticketId', 'TICK-1')
      .attach('files', PDF, 'ok.pdf').attach('files', Buffer.from('MZ'), 'bad.exe');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.files).toHaveLength(1);
    expect(res.body.errors).toMatchObject([{ filename: 'bad.exe', code: 'TYPE_NOT_ALLOWED' }]);
    expect(stored).toHaveLength(1);
  });

  it('enforces the per-file limit (413), file count (400) and request size (413) on the server', async () => {
    const limits = policy.resolveLimits({ MAX_FILE_SIZE: '2048', MAX_FILES: '2', MAX_UPLOAD_REQUEST_SIZE: '3000' });
    const { app, stored } = harness({ limits });
    const big = await request(app).post('/upload').field('ticketId', 'T').attach('files', Buffer.alloc(4096, 97), 'big.txt');
    expect(big.status).toBe(413);
    expect(big.body.error).toMatch(/2 KB/);
    const many = await request(app).post('/upload').field('ticketId', 'T')
      .attach('files', PDF, '1.pdf').attach('files', PDF, '2.pdf').attach('files', PDF, '3.pdf');
    expect(many.status).toBe(400);
    expect(many.body.error).toMatch(/up to 2 files/);
    // a declared body bigger than the limit is refused before anything is read
    const server = app.listen(0);
    const status = await new Promise((resolve) => {
      const req = http.request({ port: server.address().port, method: 'POST', path: '/upload', headers: { 'Content-Type': 'multipart/form-data; boundary=x', 'Content-Length': String(5 * 1024 * 1024) } });
      req.on('response', (res) => { resolve(res.statusCode); req.destroy(); });
      req.on('error', () => {});
      req.write('--x\r\n');
    });
    server.close();
    expect(status).toBe(413);
    expect(stored).toHaveLength(0);
  });

  it('needs a ticket, hides tickets the user cannot see, and needs at least one file', async () => {
    expect((await request(harness().app).post('/upload').attach('files', PDF, 'a.pdf')).body.code).toBe('TICKET_REQUIRED');
    const hidden = harness({ ticketStatus: 'not_found' });
    expect((await request(hidden.app).post('/upload').field('ticketId', 'TICK-9').attach('files', PDF, 'a.pdf')).status).toBe(404);
    expect(hidden.stored).toHaveLength(0);
    expect((await request(harness().app).post('/upload').field('ticketId', 'TICK-1')).status).toBe(400);
  });

  it('removes the stored object when its database row cannot be written', async () => {
    const { app, deleted, stored } = harness({ dbFails: true });
    const res = await request(app).post('/upload').field('ticketId', 'TICK-1').attach('files', PDF, 'a.pdf');
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/could not be saved/);
    expect(deleted).toEqual([stored[0].filename]);
  });

  describe('virus scan hook', () => {
    beforeEach(() => { delete process.env.UPLOAD_SCAN_CLAMD; delete process.env.UPLOAD_SCAN_FAIL_MODE; });
    it('blocks the upload (503) when the scanner is configured, unreachable and the mode is closed', async () => {
      process.env.UPLOAD_SCAN_CLAMD = '127.0.0.1:1';
      process.env.UPLOAD_SCAN_TIMEOUT_MS = '1000';
      const { app, stored } = harness();
      const res = await request(app).post('/upload').field('ticketId', 'TICK-1').attach('files', PDF, 'a.pdf');
      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/virus scanner/);
      expect(stored).toHaveLength(0);
      process.env.UPLOAD_SCAN_FAIL_MODE = 'open';
      expect((await request(app).post('/upload').field('ticketId', 'TICK-1').attach('files', PDF, 'a.pdf')).status).toBe(200);
      delete process.env.UPLOAD_SCAN_CLAMD; delete process.env.UPLOAD_SCAN_FAIL_MODE; delete process.env.UPLOAD_SCAN_TIMEOUT_MS;
    });
  });
});

describe('POST /avatar', () => {
  it('sniffs the picture, ignores the client type and refuses other content', async () => {
    const { app, stored } = harness();
    const ok = await request(app).post('/avatar').attach('avatar', PNG, { filename: 'blob', contentType: 'application/octet-stream' });
    expect(ok.status).toBe(200);
    expect(stored[0].file.mimetype).toBe('image/png');
    const bad = await request(app).post('/avatar').attach('avatar', Buffer.from('<svg onload=alert(1)>'), { filename: 'me.png', contentType: 'image/png' });
    expect(bad.status).toBe(415);
    expect(bad.body.error).toMatch(/PNG, JPEG, GIF or WebP/);
  });
});

describe('POST /internal/upload (inbound e-mail attachments)', () => {
  const key = 'k'.repeat(40);
  const ids = { tenantId: '10000000-0000-0000-0000-000000000001', userId: '10000000-0000-0000-0000-0000000000a1', ticketId: 'TICK-1' };
  it('needs the service key', async () => {
    process.env.SERVICE_KEY = key;
    const { app } = harness();
    expect((await request(app).post('/internal/upload').attach('files', PDF, 'a.pdf')).status).toBe(403);
  });

  it('applies the same inspection per file and keeps the rest of the message', async () => {
    process.env.SERVICE_KEY = key;
    const h = harness();
    const res = await request(h.app).post('/internal/upload').set('X-Service-Key', key)
      .field('tenantId', ids.tenantId).field('userId', ids.userId).field('ticketId', ids.ticketId)
      .attach('files', Buffer.from('MZ'), 'virus.exe').attach('files', PDF, 'ok.pdf');
    expect(res.status).toBe(200);
    expect(res.body.files).toMatchObject([{ originalName: 'ok.pdf', mimeType: 'application/pdf' }]);
    expect(res.body.errors).toMatchObject([{ filename: 'virus.exe' }]);
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0].file.originalname).toBe('file.pdf');
  });
});

describe('POST /tickets/:ticketId/attachments (the route API keys use)', () => {
  const key = (scopes) => ({ userId: 'u1', tenantId: 't1', role: 'agent', authType: 'api_key', scopes });

  it('stores under the ticket of the path with the same policy and answers with an authenticated download path', async () => {
    const { app, stored, rows, access } = harness({ user: key(['tickets:read', 'tickets:write']) });
    const res = await request(app).post('/tickets/TICK-9/attachments').attach('files', PDF, { filename: 'report.pdf' });
    expect(res.status).toBe(200);
    expect(access.getTicketForUser.mock.calls[0][1]).toBe('TICK-9');
    expect(rows[0][1]).toBe('TICK-9');
    expect(stored).toHaveLength(1);
    expect(res.body.files[0].url).toBe(`/api/tickets/TICK-9/attachments/${res.body.files[0].id}`);
  });

  it('refuses a read-only key and keeps the policy for the rest (executables, wrong content)', async () => {
    const readOnly = harness({ user: key(['tickets:read']) });
    const denied = await request(readOnly.app).post('/tickets/TICK-9/attachments').attach('files', PDF, { filename: 'report.pdf' });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('API_KEY_SCOPE');
    expect(readOnly.stored).toHaveLength(0);

    const writer = harness({ user: key(['tickets:write']) });
    const exe = await request(writer.app).post('/tickets/TICK-9/attachments').attach('files', Buffer.from('MZ\x90\x00'), { filename: 'tool.exe' });
    expect(exe.status).toBe(415);
    const fake = await request(writer.app).post('/tickets/TICK-9/attachments').attach('files', Buffer.from('not a pdf'), { filename: 'fake.pdf' });
    expect(fake.status).toBeGreaterThanOrEqual(400);
    expect(writer.stored).toHaveLength(0);
  });

  it('is a 404 for a ticket the principal may not see (other tenant, or a customer key on someone else\'s ticket)', async () => {
    const { app, stored } = harness({ user: key(['tickets:write']), ticketStatus: 'not_found' });
    const res = await request(app).post('/tickets/TICK-9/attachments').attach('files', PDF, { filename: 'report.pdf' });
    expect(res.status).toBe(404);
    expect(stored).toHaveLength(0);
  });

  it('does not let an API key use the session upload route', async () => {
    const { app, stored } = harness({ user: key(['tickets:write']) });
    const res = await request(app).post('/upload').field('ticketId', 'TICK-9').attach('files', PDF, { filename: 'report.pdf' });
    expect(res.status).toBe(403);
    expect(stored).toHaveLength(0);
  });
});
