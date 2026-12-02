import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const policy = require('../../shared/upload-policy.cjs');

// ---- fixtures built in memory -------------------------------------------------------------------------------------
const crc32 = (buf) => {
  let c; let crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const png = (w = 1, h = 1, extraChunks = []) => {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...extraChunks, chunk('IDAT', zlib.deflateSync(Buffer.alloc(10))), chunk('IEND', Buffer.alloc(0))]);
};

// little-endian TIFF: IFD0 { Orientation=6, GPSInfo -> GPS IFD { GPSLatitudeRef 'N', GPSLatitude 3 rationals } }
const exifWithGps = () => {
  const tiff = Buffer.alloc(8 + 2 + 2 * 12 + 4 + 2 + 2 * 12 + 4 + 24);
  tiff.write('II', 0, 'latin1'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  tiff.writeUInt16LE(0x0112, 10); tiff.writeUInt16LE(3, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt16LE(6, 18); // Orientation
  tiff.writeUInt16LE(0x8825, 22); tiff.writeUInt16LE(4, 24); tiff.writeUInt32LE(1, 26); tiff.writeUInt32LE(8 + 2 + 24 + 4, 30); // GPS pointer
  const gps = 8 + 2 + 24 + 4;
  tiff.writeUInt16LE(2, gps);
  tiff.writeUInt16LE(1, gps + 2); tiff.writeUInt16LE(2, gps + 4); tiff.writeUInt32LE(2, gps + 6); tiff.write('N\0', gps + 10, 'latin1');
  const value = gps + 2 + 24 + 4;
  tiff.writeUInt16LE(2, gps + 14); tiff.writeUInt16LE(5, gps + 16); tiff.writeUInt32LE(3, gps + 18); tiff.writeUInt32LE(value, gps + 22);
  for (let i = 0; i < 6; i++) tiff.writeUInt32LE(i % 2 === 0 ? 4000 + i : 100, value + i * 4); // 40.00 deg ...
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
};
const app = (marker, data) => { const len = Buffer.alloc(2); len.writeUInt16BE(data.length + 2); return Buffer.concat([Buffer.from([0xff, marker]), len, data]); };
const jpeg = (segments = [], w = 4, h = 3) => {
  const sof = Buffer.alloc(15); sof[0] = 8; sof.writeUInt16BE(h, 1); sof.writeUInt16BE(w, 3); sof[5] = 3;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments, app(0xc0, sof), app(0xda, Buffer.from([1, 2, 3, 4])), Buffer.from([1, 2, 3, 0xff, 0xd9])]);
};

// ZIP with a stored (uncompressed) entry list; declared sizes can be forged for the bomb tests
const zip = (entries) => {
  const locals = []; const central = []; let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data ?? '');
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt32LE(e.compressed ?? data.length, 20); cd.writeUInt32LE(e.uncompressed ?? data.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    locals.push(local, name, data); central.push(cd, name);
    offset += 30 + name.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
};
const docx = (extra = []) => zip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: '<w/>' }, ...extra]);

const check = (originalName, buffer, options) => policy.inspectUpload({ originalName, buffer }, options);
const fails = (originalName, buffer, code, options) => {
  const r = check(originalName, buffer, options);
  expect(r.ok, `${originalName} should be refused`).toBe(false);
  expect(r.code).toBe(code);
  return r;
};

describe('allow-list and limits', () => {
  it('has safe defaults (25 MB per file, 10 files, 50 MB per request) that the environment can change', () => {
    const d = policy.resolveLimits({});
    expect([d.maxFileBytes, d.maxFiles, d.maxRequestBytes]).toEqual([25 * 1024 * 1024, 10, 50 * 1024 * 1024]);
    const t = policy.resolveLimits({ MAX_FILE_SIZE: '1048576', MAX_FILES: '3', MAX_UPLOAD_REQUEST_SIZE: '2048', UPLOAD_ALLOWED_EXTENSIONS: '.png, pdf, exe' });
    expect(t.maxFileBytes).toBe(1048576);
    expect(t.maxFiles).toBe(3);
    expect(t.maxRequestBytes).toBe(1048576); // never below one file
    expect(t.extensions).toEqual(['png', 'pdf']); // narrows, cannot add
    expect(policy.resolveLimits({ MAX_FILE_SIZE: 'abc', MAX_FILES: '-4' }).maxFiles).toBe(10);
  });

  it('describes the policy for the browser', () => {
    const p = policy.describePolicy(policy.resolveLimits({}));
    expect(p.accept).toContain('.docx');
    expect(p.accept).not.toMatch(/\.(exe|html|svg|js)\b/);
    expect(p.maxFileLabel).toBe('25 MB');
    expect(p.summary).toMatch(/PDF/);
  });
});

describe('accepted files (content must match the extension)', () => {
  it.each([
    ['photo.png', png(), 'image/png'],
    ['photo.jpg', jpeg(), 'image/jpeg'],
    ['photo.JPEG', jpeg(), 'image/jpeg'],
    ['scan.pdf', Buffer.from('%PDF-1.7\n%%EOF'), 'application/pdf'],
    ['notes.txt', Buffer.from('hello\nworld\n'), 'text/plain'],
    ['unicode.txt', Buffer.from('こんにちは résumé', 'utf8'), 'text/plain'],
    ['export.csv', Buffer.from('a,b\n=1+1,x\n'), 'text/csv'],
    ['data.json', Buffer.from('{"a":1}'), 'application/json'],
    ['letter.docx', docx(), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['logs.zip', zip([{ name: 'a.log', data: 'x' }, { name: 'dir/b.js', data: 'console.log(1)' }]), 'application/zip'],
    ['old.doc', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]), 'application/msword'],
  ])('%s', (name, buf, mime) => {
    const r = check(name, buf);
    expect(r.ok).toBe(true);
    expect(r.mime).toBe(mime);
  });

  it('stores the canonical type, whatever the client claimed, and fixes a wrong image extension', () => {
    const r = check('screenshot.jpg', png());
    expect(r.ok).toBe(true);
    expect(r.name).toBe('screenshot.png');
    expect(r.mime).toBe('image/png');
  });
});

describe('refused files', () => {
  it('empty and oversized', () => {
    fails('a.txt', Buffer.alloc(0), 'EMPTY_FILE');
    const r = fails('a.txt', Buffer.alloc(2048, 97), 'FILE_TOO_LARGE', { limits: policy.resolveLimits({ MAX_FILE_SIZE: '1024' }) });
    expect(r.status).toBe(413);
    expect(r.message).toMatch(/1 KB/);
  });

  it.each([
    'setup.exe', 'run.bat', 'run.sh', 'app.js', 'page.html', 'page.htm', 'logo.svg', 'shell.php', 'tool.jar', 'x.msi', 'x.dmg', 'x.ps1', 'x.hta', 'x.lnk', 'macro.docm', 'x.dll',
  ])('extension %s', (name) => {
    fails(name, Buffer.from('plain text'), 'TYPE_NOT_ALLOWED');
  });

  it('double extensions and tricks in the name', () => {
    fails('invoice.pdf.exe', Buffer.from('%PDF-1.4'), 'TYPE_NOT_ALLOWED');
    fails('invoice.exe.pdf', Buffer.from('%PDF-1.4'), 'DOUBLE_EXTENSION');
    fails('shell.php.txt', Buffer.from('hi'), 'DOUBLE_EXTENSION');
    fails('report.pdf\u202Etxt.exe', Buffer.from('MZ'), 'TYPE_NOT_ALLOWED'); // RTL override stripped, .exe revealed
    fails('noextension', Buffer.from('hi'), 'NO_EXTENSION');
    fails('.htaccess', Buffer.from('hi'), 'NO_EXTENSION');
  });

  it('content that is not what the name says', () => {
    fails('fake.png', Buffer.from('<html><script>alert(1)</script></html>'), 'CONTENT_MISMATCH');
    fails('fake.pdf', Buffer.from('<html>'), 'CONTENT_MISMATCH');
    fails('fake.docx', Buffer.from('plain'), 'CONTENT_MISMATCH');
    fails('fake.doc', zip([{ name: 'a', data: 'b' }]), 'CONTENT_MISMATCH');
    fails('notes.txt', png(), 'CONTENT_MISMATCH');
    fails('notes.txt', Buffer.from([0x68, 0x00, 0x69, 0x00, 0x01, 0x02]), 'CONTENT_MISMATCH');
  });

  it('programs and scripts hidden under allowed names', () => {
    fails('invoice.pdf', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)]), 'EXECUTABLE_CONTENT');
    fails('notes.txt', Buffer.from('#!/bin/sh\nrm -rf /\n'), 'EXECUTABLE_CONTENT');
    fails('notes.txt', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]), 'EXECUTABLE_CONTENT');
    fails('photo.png', Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0]), 'EXECUTABLE_CONTENT');
  });

  it('web pages, SVG, PHP and XXE payloads named as text', () => {
    fails('a.txt', Buffer.from('<!DOCTYPE html><html>'), 'ACTIVE_CONTENT');
    fails('a.txt', Buffer.from('  \n<script>alert(1)</script>'), 'ACTIVE_CONTENT');
    fails('a.txt', Buffer.from('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&e;</svg>'), 'ACTIVE_CONTENT');
    fails('a.csv', Buffer.from('<?php system($_GET[0]); ?>'), 'ACTIVE_CONTENT');
    fails('a.json', Buffer.from('\uFEFF<svg onload=alert(1)>'), 'ACTIVE_CONTENT');
  });
});

describe('images', () => {
  it('refuses image bombs by pixel count and unreadable headers', () => {
    const r = fails('bomb.png', png(30000, 30000), 'IMAGE_TOO_LARGE');
    expect(r.status).toBe(413);
    expect(check('ok.png', png(8000, 8000)).ok).toBe(true); // exactly the 64 megapixel default
    fails('big.jpg', jpeg([], 20000, 20000), 'IMAGE_TOO_LARGE');
    fails('broken.png', png().subarray(0, 20), 'CONTENT_MISMATCH');
    const strict = policy.resolveLimits({ UPLOAD_MAX_IMAGE_PIXELS: '1000000' });
    fails('mid.png', png(2000, 2000), 'IMAGE_TOO_LARGE', { limits: strict });
  });

  it('refuses script polyglots', () => {
    fails('poly.png', Buffer.concat([png(), Buffer.from('<script>alert(1)</script>')]), 'ACTIVE_CONTENT');
    fails('poly.jpg', jpeg([app(0xfe, Buffer.from('<?php echo 1; ?>'))]), 'ACTIVE_CONTENT');
  });

  it('removes GPS from JPEG Exif and keeps orientation and pixels', () => {
    const original = jpeg([app(0xe1, exifWithGps())]);
    expect(original.includes(Buffer.from([0xa0, 0x0f, 0, 0]))).toBe(true); // 4000 = latitude data present
    const r = check('gps.jpg', original);
    expect(r.ok).toBe(true);
    expect(r.stripped).toBe(true);
    const out = r.buffer;
    expect(out.length).toBe(original.length);
    expect(out.includes(Buffer.from([0xa0, 0x0f, 0, 0]))).toBe(false);
    expect(out.includes(Buffer.from('N\0', 'latin1'))).toBe(false);
    const at = out.indexOf('Exif\0\0', 0, 'latin1') + 6;
    expect(out.readUInt16LE(at + 10 + 8)).toBe(6); // Orientation still 6
    const gpsAt = at + 8 + 2 + 24 + 4;
    expect(out.readUInt16LE(gpsAt)).toBe(0); // GPS IFD is empty
    expect(policy.imageSize(out, 'jpeg')).toEqual({ width: 4, height: 3 });
    expect(out.subarray(out.length - 6).equals(original.subarray(original.length - 6))).toBe(true); // scan data untouched
  });

  it('drops XMP and Photoshop blocks from JPEG and the eXIf chunk from PNG', () => {
    const xmp = app(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><gps>51.5</gps></x:xmpmeta>', 'latin1'));
    const r = check('x.jpg', jpeg([xmp, app(0xed, Buffer.from('Photoshop 3.0\0secret'))]));
    expect(r.ok).toBe(true);
    expect(r.buffer.includes('xmpmeta')).toBe(false);
    expect(r.buffer.includes('secret')).toBe(false);
    const p = check('x.png', png(2, 2, [chunk('eXIf', Buffer.from('GPSDATA')), chunk('tEXt', Buffer.from('Comment\0hi'))]));
    expect(p.ok).toBe(true);
    expect(p.buffer.includes('GPSDATA')).toBe(false);
    expect(p.buffer.includes('Comment')).toBe(true);
    expect(policy.imageSize(p.buffer, 'png')).toEqual({ width: 2, height: 2 });
  });

  it('leaves a JPEG it cannot parse exactly as it was', () => {
    const odd = Buffer.concat([jpeg(), Buffer.from([0x00])]);
    expect(check('odd.jpg', odd).ok).toBe(true);
  });
});

describe('archives and Office files', () => {
  it('zip-slip, absolute paths and backslash traversal', () => {
    fails('a.zip', zip([{ name: '../../evil.txt', data: 'x' }]), 'UNSAFE_ARCHIVE');
    fails('a.zip', zip([{ name: 'ok/../../evil.txt', data: 'x' }]), 'UNSAFE_ARCHIVE');
    fails('a.zip', zip([{ name: '/etc/cron.d/x', data: 'x' }]), 'UNSAFE_ARCHIVE');
    fails('a.zip', zip([{ name: '..\\..\\evil.txt', data: 'x' }]), 'UNSAFE_ARCHIVE');
    fails('a.zip', zip([{ name: 'C:\\Windows\\x', data: 'x' }]), 'UNSAFE_ARCHIVE');
    fails('a.docx', docx([{ name: '../x', data: 'x' }]), 'UNSAFE_ARCHIVE');
  });

  it('zip bombs: forged expansion ratio, huge declared size and too many entries', () => {
    fails('bomb.zip', zip([{ name: 'a.bin', data: 'x', compressed: 1000, uncompressed: 500 * 1024 * 1024 }]), 'UNSAFE_ARCHIVE');
    fails('big.zip', zip([{ name: 'a.bin', data: 'x', compressed: 900 * 1024 * 1024, uncompressed: 1200 * 1024 * 1024 }]), 'UNSAFE_ARCHIVE');
    const many = zip(Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })));
    fails('many.zip', many, 'UNSAFE_ARCHIVE', { limits: policy.resolveLimits({ UPLOAD_ZIP_MAX_ENTRIES: '10' }) });
    fails('damaged.zip', Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40)]), 'UNSAFE_ARCHIVE');
  });

  it('nested archives, programs and macros', () => {
    fails('a.zip', zip([{ name: 'inner.zip', data: 'x' }]), 'UNSAFE_ARCHIVE');
    fails('a.zip', zip([{ name: 'setup.exe', data: 'x' }]), 'UNSAFE_ARCHIVE');
    expect(check('a.zip', zip([{ name: 'setup.exe', data: 'x' }]), { limits: policy.resolveLimits({ UPLOAD_ZIP_ALLOW_EXECUTABLES: 'true' }) }).ok).toBe(true);
    fails('a.docx', docx([{ name: 'word/vbaProject.bin', data: 'x' }]), 'UNSAFE_ARCHIVE');
    fails('a.xlsx', docx(), 'UNSAFE_ARCHIVE'); // a Word package called .xlsx
    fails('a.docx', zip([{ name: 'readme.txt', data: 'x' }]), 'UNSAFE_ARCHIVE'); // plain zip called .docx
  });
});

describe('file names', () => {
  it.each([
    ['../../etc/passwd', 'passwd'],
    ['..\\..\\boot.ini', 'boot.ini'],
    ['C:\\Users\\me\\report.pdf', 'report.pdf'],
    ['a\0b.txt', 'ab.txt'],
    ['report\u202Egnp.exe', 'reportgnp.exe'],
    ['CON.txt', '_CON.txt'],
    ['nul', '_nul'],
    ['.hidden.txt', 'hidden.txt'],
    ['  spaced   name .txt', 'spaced name .txt'],
    ['a<b>c:d"e|f?g*.txt', 'a_b_c_d_e_f_g_.txt'],
    ['', 'file'],
    ['...', 'file'],
  ])('%j -> %j', (input, expected) => {
    expect(policy.sanitizeDisplayName(input)).toBe(expected);
  });

  it('keeps the extension when a very long name is shortened and normalises unicode', () => {
    const long = policy.sanitizeDisplayName(`${'a'.repeat(600)}.pdf`);
    expect(long.length).toBe(150);
    expect(long.endsWith('.pdf')).toBe(true);
    expect(policy.sanitizeDisplayName('Cafe\u0301.txt')).toBe('Caf\u00e9.txt');
  });

  it('repairs UTF-8 names that multer read as Latin-1', () => {
    expect(policy.sanitizeDisplayName(Buffer.from('résumé 文.pdf', 'utf8').toString('latin1'))).toBe('résumé 文.pdf');
    expect(policy.sanitizeDisplayName('café.pdf')).toBe('café.pdf');
  });

  it('stored object names contain no user text', () => {
    expect(policy.storageLabel('pdf')).toBe('file.pdf');
    expect(policy.storageLabel('../x')).toBe('file.bin');
  });

  it('download type is the canonical type or a generic binary type', () => {
    expect(policy.safeDownloadType('image/png')).toBe('image/png');
    expect(policy.safeDownloadType('text/html')).toBe('application/octet-stream');
    expect(policy.safeDownloadType('image/svg+xml')).toBe('application/octet-stream');
    expect(policy.safeDownloadType(null)).toBe('application/octet-stream');
  });
});

describe('logo data URIs', () => {
  const uri = (buf, type = 'png') => `data:image/${type};base64,${buf.toString('base64')}`;
  it('accepts a real image and rejects wrong content, oversize and other types', () => {
    expect(policy.inspectImageDataUri(uri(png())).value).toMatch(/^data:image\/png;base64,/);
    expect(policy.inspectImageDataUri(uri(Buffer.from('<svg onload=alert(1)>'))).error).toMatch(/real image/);
    expect(policy.inspectImageDataUri(uri(png(), 'jpeg')).value).toMatch(/^data:image\/png;/); // declared jpeg, really png: stored as png
    expect(policy.inspectImageDataUri('data:image/svg+xml;base64,PHN2Zz4=').error).toBeTruthy();
    expect(policy.inspectImageDataUri(uri(Buffer.concat([png(), Buffer.alloc(300 * 1024)]))).error).toMatch(/up to 200 KB/);
  });
});
