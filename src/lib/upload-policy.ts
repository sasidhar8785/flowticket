/**
 * What the app accepts as an upload, in one place for every upload widget.
 *
 * The server decides (backend-ex/shared/upload-policy.cjs: allow-list, size limits, content checks) and tells the browser
 * through GET /api/files/policy. These defaults mirror the server defaults so the widgets work before that answer
 * arrives; src/lib/upload-policy.test.ts keeps the two in step. The browser can only check names and sizes: the
 * server always checks the real content again.
 */

export const UPLOAD_FILE_TYPES = [
  { ext: 'jpg', mime: 'image/jpeg' },
  { ext: 'jpeg', mime: 'image/jpeg' },
  { ext: 'png', mime: 'image/png' },
  { ext: 'gif', mime: 'image/gif' },
  { ext: 'webp', mime: 'image/webp' },
  { ext: 'pdf', mime: 'application/pdf' },
  { ext: 'txt', mime: 'text/plain' },
  { ext: 'log', mime: 'text/plain' },
  { ext: 'csv', mime: 'text/csv' },
  { ext: 'json', mime: 'application/json' },
  { ext: 'doc', mime: 'application/msword' },
  { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  { ext: 'xls', mime: 'application/vnd.ms-excel' },
  { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  { ext: 'ppt', mime: 'application/vnd.ms-powerpoint' },
  { ext: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  { ext: 'zip', mime: 'application/zip' },
] as const;

const MB = 1024 * 1024;

export interface UploadPolicy {
  maxFileBytes: number;
  maxFiles: number;
  maxRequestBytes: number;
  maxImagePixels: number;
  avatarMaxBytes: number;
  logoMaxBytes: number;
  /** allowed extensions without the dot */
  extensions: string[];
}

export const DEFAULT_UPLOAD_POLICY: UploadPolicy = {
  maxFileBytes: 25 * MB,
  maxFiles: 10,
  maxRequestBytes: 50 * MB,
  maxImagePixels: 64_000_000,
  avatarMaxBytes: 2 * MB,
  logoMaxBytes: 200 * 1024,
  extensions: UPLOAD_FILE_TYPES.map((t) => t.ext),
};

/** Extensions that are programs or scripts; also refused anywhere in the name (invoice.exe.pdf). Mirrors the server list. */
const BLOCKED_EXTENSIONS = new Set([
  'exe', 'dll', 'com', 'bat', 'cmd', 'scr', 'pif', 'msi', 'msp', 'mst', 'jar', 'war', 'class', 'js', 'mjs', 'cjs', 'jse',
  'vbs', 'vbe', 'wsf', 'wsh', 'ps1', 'psm1', 'psd1', 'hta', 'lnk', 'url', 'reg', 'cpl', 'inf', 'scf', 'gadget', 'chm',
  'sh', 'bash', 'zsh', 'csh', 'ksh', 'command', 'php', 'php3', 'php4', 'php5', 'php7', 'phtml', 'phar', 'asp', 'aspx',
  'jsp', 'jspx', 'cgi', 'pl', 'py', 'rb', 'html', 'htm', 'xhtml', 'shtml', 'svg', 'svgz', 'swf', 'dmg', 'pkg', 'app',
  'deb', 'rpm', 'apk', 'ipa', 'iso', 'img', 'docm', 'xlsm', 'pptm', 'dotm', 'xltm', 'potm', 'sys', 'ocx', 'vb', 'wsc',
]);

export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp'] as const;

/** Merges a server answer (GET /api/files/policy `data`) over the defaults; anything malformed keeps the default. */
export function mergeUploadPolicy(remote: unknown): UploadPolicy {
  const r = (remote && typeof remote === 'object' ? remote : {}) as Record<string, unknown>;
  const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback);
  const known = new Set<string>(UPLOAD_FILE_TYPES.map((t) => t.ext));
  const extensions = Array.isArray(r.extensions) ? r.extensions.filter((e): e is string => typeof e === 'string' && known.has(e)) : [];
  return {
    maxFileBytes: num(r.maxFileBytes, DEFAULT_UPLOAD_POLICY.maxFileBytes),
    maxFiles: num(r.maxFiles, DEFAULT_UPLOAD_POLICY.maxFiles),
    maxRequestBytes: num(r.maxRequestBytes, DEFAULT_UPLOAD_POLICY.maxRequestBytes),
    maxImagePixels: num(r.maxImagePixels, DEFAULT_UPLOAD_POLICY.maxImagePixels),
    avatarMaxBytes: num(r.avatarMaxBytes, DEFAULT_UPLOAD_POLICY.avatarMaxBytes),
    logoMaxBytes: num(r.logoMaxBytes, DEFAULT_UPLOAD_POLICY.logoMaxBytes),
    extensions: extensions.length > 0 ? extensions : DEFAULT_UPLOAD_POLICY.extensions,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes >= MB) return `${Number((bytes / MB).toFixed(bytes >= 10 * MB ? 0 : 1))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** Value for <input accept>: the allowed extensions, e.g. ".jpg,.png,.pdf". */
export function acceptAttribute(policy: UploadPolicy = DEFAULT_UPLOAD_POLICY): string {
  return policy.extensions.map((e) => `.${e}`).join(',');
}

/** "images (JPG, PNG, GIF, WebP), PDF, text files (TXT, LOG, CSV, JSON), Word, Excel, PowerPoint, ZIP" (same wording as the server). */
export function supportedSummary(extensions: readonly string[]): string {
  const has = (e: string) => extensions.includes(e);
  const parts: string[] = [];
  const labels: Record<string, string> = { jpg: 'JPG', png: 'PNG', gif: 'GIF', webp: 'WebP' };
  const img = ['jpg', 'png', 'gif', 'webp'].filter(has).map((e) => labels[e]);
  if (img.length) parts.push(`images (${img.join(', ')})`);
  if (has('pdf')) parts.push('PDF');
  const text = ['txt', 'log', 'csv', 'json'].filter(has).map((e) => e.toUpperCase());
  if (text.length) parts.push(`text files (${text.join(', ')})`);
  const office: string[] = [];
  if (has('doc') || has('docx')) office.push('Word');
  if (has('xls') || has('xlsx')) office.push('Excel');
  if (has('ppt') || has('pptx')) office.push('PowerPoint');
  if (office.length) parts.push(office.join(', '));
  if (has('zip')) parts.push('ZIP');
  return parts.join(', ');
}

/** The hint under every upload widget: real types, real count and size limits. */
export function supportedText(policy: UploadPolicy = DEFAULT_UPLOAD_POLICY): string {
  return `Supported: ${supportedSummary(policy.extensions)}. Up to ${policy.maxFiles} files, ${formatBytes(policy.maxFileBytes)} each.`;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
}

export interface FileProblem {
  name: string;
  message: string;
}

/** Plain-language reason a file cannot be attached, or null when it looks fine (names and sizes only). */
export function problemWithFile(file: { name: string; size: number }, policy: UploadPolicy = DEFAULT_UPLOAD_POLICY): string | null {
  if (file.size === 0) return 'The file is empty (0 bytes).';
  if (file.size > policy.maxFileBytes) return `The file is ${formatBytes(file.size)}. Files can be up to ${formatBytes(policy.maxFileBytes)}.`;
  const ext = extensionOf(file.name);
  if (!ext) return `The file has no extension, so its type can't be checked. ${supportedText(policy).replace(/ Up to .*$/, '')}`;
  const parts = file.name.split('.');
  const inner = parts.length > 2 ? parts.slice(1, -1).map((p) => p.trim().toLowerCase()).find((p) => BLOCKED_EXTENSIONS.has(p)) : undefined;
  if (inner) return `The name contains ".${inner}", which looks like a program or script. Rename the file and try again.`;
  if (BLOCKED_EXTENSIONS.has(ext) || !policy.extensions.includes(ext)) return `.${ext} files aren't supported. ${supportedText(policy).replace(/ Up to .*$/, '')}`;
  return null;
}

/**
 * Splits newly picked files into those that can be added and per-file problems. `existing` are the files already in the
 * list, so the file-count and total-size limits apply to the whole selection.
 */
export function checkFiles(files: readonly File[], policy: UploadPolicy = DEFAULT_UPLOAD_POLICY, existing: readonly { size: number }[] = []): { ok: File[]; problems: FileProblem[] } {
  const ok: File[] = [];
  const problems: FileProblem[] = [];
  let total = existing.reduce((sum, f) => sum + f.size, 0);
  for (const file of files) {
    const reason = problemWithFile(file, policy);
    if (reason) { problems.push({ name: file.name, message: reason }); continue; }
    if (existing.length + ok.length >= policy.maxFiles) {
      problems.push({ name: file.name, message: `Only ${policy.maxFiles} files can be attached at once.` });
      continue;
    }
    if (total + file.size > policy.maxRequestBytes) {
      problems.push({ name: file.name, message: `All files together can be up to ${formatBytes(policy.maxRequestBytes)}.` });
      continue;
    }
    total += file.size;
    ok.push(file);
  }
  return { ok, problems };
}
