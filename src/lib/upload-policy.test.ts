import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import {
  DEFAULT_UPLOAD_POLICY, UPLOAD_FILE_TYPES, acceptAttribute, checkFiles, formatBytes, mergeUploadPolicy, problemWithFile, supportedSummary, supportedText,
} from '@/lib/upload-policy';
import { validateUploads } from '@/lib/attachments';

// The server module is the authority; the browser constants must say the same thing.
const require = createRequire(import.meta.url);
const server = require('../../backend-ex/shared/upload-policy.cjs');

const file = (name: string, size = 100) => ({ name, size } as File);

describe('browser policy mirrors the server policy', () => {
  const serverPolicy = server.describePolicy(server.resolveLimits({}));

  it('same allow-list (extension and canonical type)', () => {
    expect(UPLOAD_FILE_TYPES.map((t) => ({ ext: t.ext, mime: t.mime }))).toEqual(serverPolicy.types);
    expect(acceptAttribute()).toBe(serverPolicy.accept);
  });

  it('same default limits', () => {
    expect(DEFAULT_UPLOAD_POLICY).toMatchObject({
      maxFileBytes: serverPolicy.maxFileBytes,
      maxFiles: serverPolicy.maxFiles,
      maxRequestBytes: serverPolicy.maxRequestBytes,
      maxImagePixels: serverPolicy.maxImagePixels,
      avatarMaxBytes: serverPolicy.avatarMaxBytes,
      logoMaxBytes: serverPolicy.logoMaxBytes,
    });
  });

  it('same wording for the supported list and sizes', () => {
    expect(supportedSummary(DEFAULT_UPLOAD_POLICY.extensions)).toBe(serverPolicy.summary);
    expect(formatBytes(DEFAULT_UPLOAD_POLICY.maxFileBytes)).toBe(serverPolicy.maxFileLabel);
    expect(supportedSummary(['png', 'pdf'])).toBe(server.supportedSummary(['png', 'pdf']));
  });

  it('refuses the same names the server refuses', () => {
    const names = ['setup.exe', 'invoice.pdf.exe', 'invoice.exe.pdf', 'shell.php.txt', 'page.html', 'logo.svg', 'noext', 'ok.PDF', 'photo.JPG', 'a.docx', 'macro.docm'];
    for (const name of names) {
      const browser = problemWithFile(file(name));
      const result = server.inspectUpload({ originalName: name, buffer: Buffer.from('%PDF-1.4 hello') });
      const serverSaysNameIsBad = !result.ok && ['TYPE_NOT_ALLOWED', 'DOUBLE_EXTENSION', 'NO_EXTENSION'].includes(result.code);
      expect(browser !== null, name).toBe(serverSaysNameIsBad);
    }
  });
});

describe('upload hints', () => {
  it('lists the real types and the real limits', () => {
    expect(supportedText()).toBe('Supported: images (JPG, PNG, GIF, WebP), PDF, text files (TXT, LOG, CSV, JSON), Word, Excel, PowerPoint, ZIP. Up to 10 files, 25 MB each.');
  });

  it('follows limits sent by the server', () => {
    const policy = mergeUploadPolicy({ maxFileBytes: 5 * 1024 * 1024, maxFiles: 3, extensions: ['png', 'pdf', 'exe'] });
    expect(supportedText(policy)).toBe('Supported: images (PNG), PDF. Up to 3 files, 5 MB each.');
    expect(acceptAttribute(policy)).toBe('.png,.pdf');
    expect(mergeUploadPolicy(null)).toEqual(DEFAULT_UPLOAD_POLICY);
    expect(mergeUploadPolicy({ maxFiles: -1, extensions: 'x' })).toEqual(DEFAULT_UPLOAD_POLICY);
  });
});

describe('per-file problems in plain language', () => {
  it('too big, empty, wrong type, program names', () => {
    expect(problemWithFile(file('big.pdf', 30 * 1024 * 1024))).toBe('The file is 30 MB. Files can be up to 25 MB.');
    expect(problemWithFile(file('empty.txt', 0))).toBe('The file is empty (0 bytes).');
    expect(problemWithFile(file('tool.exe'))).toMatch(/^\.exe files aren't supported\. Supported: images/);
    expect(problemWithFile(file('a.exe.pdf'))).toMatch(/looks like a program or script/);
    expect(problemWithFile(file('readme'))).toMatch(/no extension/);
    expect(problemWithFile(file('fine.png'))).toBeNull();
  });

  it('checkFiles keeps good files, explains the rest, and applies the count and total size to the whole selection', () => {
    const policy = { ...DEFAULT_UPLOAD_POLICY, maxFiles: 3 };
    const { ok, problems } = checkFiles([file('a.png'), file('b.exe'), file('c.pdf'), file('d.txt'), file('e.txt')], policy, [file('already.txt')]);
    expect(ok.map((f) => f.name)).toEqual(['a.png', 'c.pdf']);
    expect(problems.map((p) => p.name)).toEqual(['b.exe', 'd.txt', 'e.txt']);
    expect(problems[1].message).toBe('Only 3 files can be attached at once.');
    const big = checkFiles([file('1.zip', 20 * 1024 * 1024), file('2.zip', 20 * 1024 * 1024), file('3.zip', 20 * 1024 * 1024)]);
    expect(big.ok).toHaveLength(2);
    expect(big.problems[0].message).toBe('All files together can be up to 50 MB.');
  });

  it('validateUploads keeps its old shape for existing callers', () => {
    const { ok, problems } = validateUploads([file('a.png'), file('b.sh')]);
    expect(ok).toHaveLength(1);
    expect(problems[0]).toMatch(/^b\.sh: \.sh files aren't supported/);
  });
});
