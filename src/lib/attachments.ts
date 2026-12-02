import { apiClient } from '@/lib/api-client';
import { acceptAttribute, checkFiles, DEFAULT_UPLOAD_POLICY, type UploadPolicy } from '@/lib/upload-policy';
import { loadUploadPolicy } from '@/hooks/useUploadPolicy';

/** Types that can be previewed inline. Everything else is download-only. SVG and HTML are never previewed. */
export const PREVIEWABLE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export const PDF_TYPE = 'application/pdf';

export type PreviewKind = 'image' | 'pdf' | null;

export function previewKind(mimeType: string | null | undefined): PreviewKind {
  const type = String(mimeType ?? '').split(';')[0].trim().toLowerCase();
  if ((PREVIEWABLE_IMAGE_TYPES as readonly string[]).includes(type)) return 'image';
  if (type === PDF_TYPE) return 'pdf';
  return null;
}

export const isPreviewable = (mimeType: string | null | undefined): boolean => previewKind(mimeType) !== null;

export function formatFileSize(bytes: number | string | null | undefined): string {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  const value = n / 1024 ** i;
  return `${i === 0 ? value : value.toFixed(value >= 10 ? 0 : 1)} ${units[i]}`;
}

/** The server is trusted for the type, but a preview of a "PDF" that is not one would only confuse the browser. */
export async function looksLikePdf(blob: Blob): Promise<boolean> {
  try {
    const head = blob.slice(0, 5);
    const text = typeof head.text === 'function'
      ? await head.text()
      : await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(head);
      });
    return text === '%PDF-';
  } catch {
    return false;
  }
}

/** Fetches an attachment through the authenticated client (the token never goes into a URL). */
export function fetchAttachmentBlob(fileId: string): Promise<Blob> {
  return apiClient.requestBlob(`/api/files/${encodeURIComponent(fileId)}/download`);
}

/** A file name without path separators, reserved characters or control characters. */
export function safeFileName(name: string): string {
  return Array.from(String(name ?? ''))
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .slice(0, 200) || 'download';
}

/** Saves a blob as a file: always as a download, never navigated to, so nothing in it can run in the app origin. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.style.display = 'none';
  link.href = url;
  link.download = safeFileName(fileName);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export async function downloadAttachment(fileId: string, fileName: string): Promise<void> {
  saveBlob(await fetchAttachmentBlob(fileId), fileName);
}

// The allow-list, size and count limits live in src/lib/upload-policy.ts (mirrored from the server, which also sends
// the live values through GET /api/files/policy; see useUploadPolicy). These aliases keep older imports working.
export const ALLOWED_UPLOAD_TYPES = acceptAttribute(DEFAULT_UPLOAD_POLICY).split(',');
export const MAX_UPLOAD_BYTES = DEFAULT_UPLOAD_POLICY.maxFileBytes;

/** Splits picked files into uploadable ones and human readable problems ("name: reason"). */
export function validateUploads(
  files: File[],
  maxFiles: number = DEFAULT_UPLOAD_POLICY.maxFiles,
  policy: UploadPolicy = DEFAULT_UPLOAD_POLICY,
  existing: readonly { size: number }[] = []
): { ok: File[]; problems: string[] } {
  const { ok, problems } = checkFiles(files, { ...policy, maxFiles }, existing);
  return { ok, problems: problems.map((p) => `${p.name}: ${p.message}`) };
}

/** One file the server (or the browser) refused, with a sentence the person can act on. */
export interface UploadFailure { name: string; message: string }

/** Thrown when nothing could be stored; `failures` lists each file's reason. */
export class UploadError extends Error {
  failures: UploadFailure[];
  constructor(message: string, failures: UploadFailure[] = []) {
    super(message);
    this.name = 'UploadError';
    this.failures = failures;
  }
}

export interface UploadResult { stored: number; failures: UploadFailure[] }

interface PostedForm { status: number; body: any }

/** multipart POST with upload progress (fetch cannot report it). Auth and tenant headers come from the api client. */
function postForm(url: string, form: FormData, onProgress?: (fraction: number) => void): Promise<PostedForm> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${apiClient.getBaseUrl()}${url}`);
    Object.entries(apiClient.getAuthHeaders()).forEach(([name, value]) => xhr.setRequestHeader(name, value));
    xhr.responseType = 'text';
    xhr.upload.onprogress = (event) => {
      if (onProgress && event.lengthComputable && event.total > 0) onProgress(Math.min(event.loaded / event.total, 1));
    };
    xhr.onerror = () => reject(new UploadError("The upload didn't go through. Check your connection and try again."));
    xhr.ontimeout = xhr.onerror;
    xhr.onload = () => {
      let body: any = null;
      try { body = JSON.parse(xhr.responseText); } catch { body = null; }
      resolve({ status: xhr.status, body });
    };
    xhr.send(form);
  });
}

/**
 * Uploads files to a ticket, optionally linked to a comment, and reports per-file results.
 * Files the server refuses come back in `failures`; a request-level problem (not signed in, ticket gone, quota,
 * request too large) throws an UploadError with a sentence for the person.
 */
export async function uploadTicketFilesDetailed(
  ticketId: string,
  files: File[],
  commentId?: string | number,
  onProgress?: (fraction: number) => void
): Promise<UploadResult> {
  if (files.length === 0) return { stored: 0, failures: [] };
  // A cheap authenticated call first: it refreshes an expired session before the (progress-reporting) upload starts.
  await loadUploadPolicy();
  const form = new FormData();
  form.append('ticketId', ticketId);
  if (commentId !== undefined) form.append('commentId', String(commentId));
  files.forEach((file) => form.append('files', file));
  const { status, body } = await postForm('/api/files/upload', form, onProgress);
  const failures: UploadFailure[] = Array.isArray(body?.errors)
    ? body.errors.map((e: any) => ({ name: String(e.filename ?? ''), message: String(e.error ?? 'The file was refused.') }))
    : [];
  const stored = Array.isArray(body?.files) ? body.files.length : 0;
  if (status >= 200 && status < 300) return { stored, failures };
  if (failures.length > 0 && stored === 0) {
    throw new UploadError(failures.length === 1 ? `${failures[0].name}: ${failures[0].message}` : `${failures.length} files could not be attached.`, failures);
  }
  // A proxy in front of the app can answer 413 / 502 with an HTML page that has no `error` field
  const fallback = status === 401 ? 'Your session has ended. Sign in again.'
    : status === 413 ? 'The files are too large to send together. Remove some, or send them in smaller groups.'
    : status === 429 ? 'Your storage is full. Remove some attachments or upgrade your plan.'
    : `The upload failed (error ${status}). Try again in a moment.`;
  throw new UploadError(body?.error || fallback);
}

/**
 * Uploads files to a ticket, optionally linked to a comment. Returns how many were stored; throws an UploadError when
 * any file was refused (the message names the first one, `failures` lists them all), so callers that only catch errors
 * still tell the person something went wrong.
 */
export async function uploadTicketFiles(ticketId: string, files: File[], commentId?: string | number): Promise<number> {
  const { stored, failures } = await uploadTicketFilesDetailed(ticketId, files, commentId);
  if (failures.length > 0) {
    const first = `${failures[0].name}: ${failures[0].message}`;
    throw new UploadError(stored === 0 ? first : `${stored} of ${stored + failures.length} files were attached. ${first}`, failures);
  }
  return stored;
}
