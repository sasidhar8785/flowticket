import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import path from 'path';

const require = createRequire(import.meta.url);
const { isSafeFileName, resolveInside, contentDispositionName } = require('../../microservices/files-service/safe-path.js');

describe('files-service safe-path', () => {
  it('accepts stored object names', () => {
    expect(isSafeFileName('3f2b8c1e-aaaa-bbbb-cccc-0123456789ab_report..final.pdf')).toBe(true);
  });

  it.each([
    '..', '.', '../etc/passwd', '..%2f..%2fetc%2fpasswd', '%2e%2e', '%252e%252e%252fsecret', 'a/b', 'a\\b', '/etc/passwd',
    'C:\\windows\\win.ini', 'name\0.png', '', '%zz',
  ])('rejects %j', (name) => {
    expect(isSafeFileName(name)).toBe(false);
  });

  it('resolveInside stays within the base directory', () => {
    const base = path.resolve('/tmp/uploads-test');
    expect(resolveInside(base, 'abc_file.png')).toBe(path.join(base, 'abc_file.png'));
    expect(() => resolveInside(base, '../x')).toThrow();
    expect(() => resolveInside(base, '..%2fx')).toThrow();
  });

  it('contentDispositionName strips header-breaking characters', () => {
    expect(contentDispositionName('a"\r\nSet-Cookie: x=1.png')).not.toMatch(/["\r\n]/);
  });
});

describe('attachmentDisposition', () => {
  const { attachmentDisposition } = require('../../microservices/files-service/safe-path.js');
  it('is always an attachment with an ASCII fallback and an RFC 5987 name', () => {
    expect(attachmentDisposition('résumé.pdf')).toBe("attachment; filename=\"r_sum_.pdf\"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf");
  });
  it('keeps control characters, quotes and bidi overrides out of the header', () => {
    const value = attachmentDisposition('a"\r\nSet-Cookie: x=1‮gnp.exe');
    expect(value).not.toMatch(/[\r\n‮]/);
    expect(value.split('"').length).toBe(3); // only the two quotes around filename=
  });
});
