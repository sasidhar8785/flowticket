/**
 * A few ticket attachments. Files are written to the files-service local upload directory (UPLOAD_DIR, default
 * backend-ex/uploads) so downloads work; rows go to ticket_attachments. Skipped when another storage provider is set.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { BACKEND_ROOT, loadEnv } from '../lib/env.js';
import { TENANT_ID, uid, J, MIN } from './lib.js';

function png(w, h, rgb) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; const f = y < 14 ? 0.55 : 1; raw[o] = rgb[0] * f; raw[o + 1] = rgb[1] * f; raw[o + 2] = rgb[2] * f + (x % 24 === 0 ? 20 : 0); } }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const FILES = [
  { tpl: 'vpn-connect', name: 'vpn-client-diagnostics.log', mime: 'text/plain', body: () => '2026-11-06 08:44:12 INFO  ike: initiating IKE_SA to vpn.demo.flowticket.local\n2026-11-06 08:44:14 WARN  ike: no response from peer, retransmit 1\n2026-11-06 08:44:20 ERROR ike: giving up after 5 retransmits (error 809)\n2026-11-06 08:44:20 INFO  client: version 5.2.1 build 7731\n' },
  { tpl: 'vpn-connect', name: 'error-809-screenshot.png', mime: 'image/png', body: () => png(160, 90, [180, 190, 210]) },
  { tpl: 'sap', name: 'ST22-short-dump.txt', mime: 'text/plain', body: () => 'ABAP runtime errors  RAISE_EXCEPTION\nTransaction: FB50\nProgram: SAPLFACI\nException: CX_SY_AUTHORIZATION_ERROR\nUser: FI-USER\n' },
  { tpl: 'printer', name: 'print-queue-export.csv', mime: 'text/csv', body: () => 'job_id,document,user,status\n1001,contract_q4.pdf,finance01,stuck\n1002,invoice_run.pdf,finance02,stuck\n1003,labels.xlsx,ops03,stuck\n' },
  { tpl: 'phishing', name: 'reported-phishing-email.eml', mime: 'message/rfc822', body: () => 'From: "HR Payroll" <payroll@flowticket-hr-support.co>\nSubject: Action required: confirm payroll details\n\nPlease confirm your details at https://flowticket-hr-support.co/login\n' },
  { tpl: 'laptop-boot', name: 'boot-loop-photo.png', mime: 'image/png', body: () => png(200, 120, [60, 60, 90]) },
  { tpl: 'fileshare', name: 'dfs-namespace-health.txt', mime: 'text/plain', body: () => 'DFSN root \\\\demo\\department\nTarget \\\\fs01\\department: offline (error 53)\nTarget \\\\fs02\\department: online\n' },
];

export async function seedAttachments(client, { users, now, tickets }) {
  const env = loadEnv();
  if ((env.STORAGE_PROVIDER || 'local') !== 'local') return 'skipped (STORAGE_PROVIDER is not local)';
  const dir = path.resolve(BACKEND_ROOT, env.UPLOAD_DIR || './uploads');
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  const used = new Set();
  for (const f of FILES) {
    const t = Object.entries(tickets.byId).find(([id, info]) => info.tplId === f.tpl && info.status !== 'cancelled' && !used.has(id) && id.startsWith('TICK-1') && info.created < now - 2 * 3600_000);
    if (!t) continue;
    const [ticketId, info] = t; used.add(ticketId);
    const id = uid(`attachment:${ticketId}:${f.name}`);
    const fileName = `${id}_${f.name}`;
    const body = f.body();
    fs.writeFileSync(path.join(dir, fileName), body);
    const at = new Date(info.created + 12 * MIN);
    await client.query(
      `INSERT INTO ticket_attachments (id, ticket_id, tenant_id, file_name, original_name, file_size, mime_type, storage_provider, storage_key, uploaded_by, uploaded_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'local',$8,$9,$10,$10,$10)
       ON CONFLICT (id) DO UPDATE SET file_size = EXCLUDED.file_size, storage_key = EXCLUDED.storage_key, uploaded_at = EXCLUDED.uploaded_at`,
      [id, ticketId, TENANT_ID, fileName, f.name, body.length, f.mime, path.join(dir, fileName), info.requester?.email ? users.admin : (info.requester?.id || users.admin), at]);
    await client.query('INSERT INTO ticket_activities (id, ticket_id, user_id, action, details, created_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [uid(`act:attach:${id}`), ticketId, info.requester?.email ? users.admin : (info.requester?.id || users.admin), 'attachment_added', JSON.stringify({ fileId: id, filename: f.name, size: body.length, mimeType: f.mime, is_internal: false }), at]);
    n++;
  }
  return `${n} attachments written to ${dir}`;
}
