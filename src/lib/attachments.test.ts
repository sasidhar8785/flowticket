import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    request: vi.fn(async () => ({})),
    getBaseUrl: () => 'http://api.test',
    getAuthHeaders: () => ({ Authorization: 'Bearer t', 'x-tenant-id': 'tenant-1' }),
  },
}));

import { UploadError, uploadTicketFiles, uploadTicketFilesDetailed } from '@/lib/attachments';

type Reply = { status: number; text: string };
let reply: Reply = { status: 200, text: '{}' };
let sent: { url?: string; headers: Record<string, string>; form?: FormData } = { headers: {} };

class FakeXhr {
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  responseType = '';
  status = 0;
  responseText = '';
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  open(_method: string, url: string) { sent = { url, headers: {} }; }
  setRequestHeader(name: string, value: string) { sent.headers[name] = value; }
  send(form: FormData) {
    sent.form = form;
    this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
    this.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
    this.status = reply.status;
    this.responseText = reply.text;
    this.onload?.();
  }
}

beforeEach(() => { vi.stubGlobal('XMLHttpRequest', FakeXhr); });
afterEach(() => { vi.unstubAllGlobals(); });

const file = (name: string) => new File(['x'], name);

describe('uploadTicketFilesDetailed', () => {
  it('posts ticket, comment and files with the auth headers and reports progress', async () => {
    reply = { status: 200, text: JSON.stringify({ success: true, files: [{ id: '1' }, { id: '2' }] }) };
    const progress: number[] = [];
    const result = await uploadTicketFilesDetailed('TICK-1', [file('a.png'), file('b.pdf')], 7, (f) => progress.push(f));
    expect(result).toEqual({ stored: 2, failures: [] });
    expect(sent.url).toBe('http://api.test/api/files/upload');
    expect(sent.headers).toMatchObject({ Authorization: 'Bearer t', 'x-tenant-id': 'tenant-1' });
    expect(sent.form?.get('ticketId')).toBe('TICK-1');
    expect(sent.form?.get('commentId')).toBe('7');
    expect(sent.form?.getAll('files')).toHaveLength(2);
    expect(progress).toEqual([0.5, 1]);
  });

  it('returns per-file failures of a partly accepted upload', async () => {
    reply = { status: 200, text: JSON.stringify({ success: false, files: [{ id: '1' }], errors: [{ filename: 'x.exe', error: ".exe files aren't supported." }] }) };
    const result = await uploadTicketFilesDetailed('TICK-1', [file('a.png'), file('x.exe')]);
    expect(result.stored).toBe(1);
    expect(result.failures).toEqual([{ name: 'x.exe', message: ".exe files aren't supported." }]);
    await expect(uploadTicketFiles('TICK-1', [file('a.png')])).rejects.toThrow(/1 of 2 files were attached/);
  });

  it('throws an UploadError naming the refused file when nothing was stored', async () => {
    reply = { status: 415, text: JSON.stringify({ success: false, error: "fake.png: The content isn't a real image.", files: [], errors: [{ filename: 'fake.png', error: "The content isn't a real image." }] }) };
    const error = await uploadTicketFilesDetailed('TICK-1', [file('fake.png')]).catch((e) => e);
    expect(error).toBeInstanceOf(UploadError);
    expect(error.message).toBe("fake.png: The content isn't a real image.");
    expect(error.failures).toHaveLength(1);
  });

  it('turns a proxy error page into a sentence', async () => {
    reply = { status: 413, text: '<html>413 Request Entity Too Large</html>' };
    await expect(uploadTicketFilesDetailed('TICK-1', [file('a.zip')])).rejects.toThrow('The files are too large to send together. Remove some, or send them in smaller groups.');
    reply = { status: 429, text: JSON.stringify({ success: false, error: 'Your storage is full. Remove some attachments or upgrade your plan.' }) };
    await expect(uploadTicketFilesDetailed('TICK-1', [file('a.zip')])).rejects.toThrow('Your storage is full.');
  });

  it('does nothing without files', async () => {
    expect(await uploadTicketFilesDetailed('TICK-1', [])).toEqual({ stored: 0, failures: [] });
  });
});
