/**
 * One place that turns "whatever was thrown" into a sentence a person can act on.
 * Forms use getErrorMessage(err) instead of ad-hoc `err.message`, so a dropped connection never shows
 * "Failed to fetch", a failed JSON parse never shows "Unexpected token <", and an API body never shows
 * "[object Object]" or a stack trace.
 */

export const NETWORK_ERROR_MESSAGE = 'We could not reach the server. Check your internet connection and try again.';
export const TIMEOUT_ERROR_MESSAGE = 'The server took too long to answer. Try again in a moment.';
export const GENERIC_ERROR_MESSAGE = 'Something went wrong. Try again.';

const NETWORK_PATTERNS = [
  /failed to fetch/i,
  /networkerror/i,
  /network request failed/i,
  /load failed/i, // Safari's spelling of "Failed to fetch"
  /network ?error/i,
  /err_(internet_disconnected|network_changed|connection|name_not_resolved)/i,
  /econnrefused|enotfound|etimedout/i,
];

// Strings that mean the text was produced by code, not written for a person
const DEVELOPER_PATTERNS = [
  /\[object [A-Za-z]+\]/,
  /^\s*[{[]/, // a JSON blob
  /unexpected token/i,
  /is not valid json/i,
  /\bat\s+[\w.<>$]+\s*\(.*:\d+:\d+\)/, // stack frame
  /\b(TypeError|ReferenceError|SyntaxError|RangeError)\b/,
  /cannot read propert/i,
  /undefined is not/i,
  /\bnull\b.*\bis not\b/i,
  /^HTTP \d{3}$/,
  /^Request failed with status code/i,
  /^(ER_|SQLSTATE|ECONN|ENOENT|23505|23502|42P01)/,
  /duplicate key value violates/i,
  /violates (not-null|foreign key|check) constraint/i,
  /\bsequelize\b|\bknex\b|\bpg\b error/i,
];

const STATUS_MESSAGES: Record<number, string> = {
  400: 'Something in the form is not valid. Check the fields and try again.',
  401: 'Your session has ended. Sign in again to continue.',
  403: 'You do not have permission to do this. Ask an administrator if you need access.',
  404: 'We could not find what you were working on. It may have been removed.',
  409: 'This conflicts with something that already exists. Change it and try again.',
  413: 'That is too large to send. Shorten it or remove some content and try again.',
  422: 'Something in the form is not valid. Check the fields and try again.',
  429: 'Too many attempts. Wait a minute and try again.',
  500: 'The server ran into a problem. Try again in a moment.',
  502: 'The server is not reachable right now. Try again in a moment.',
  503: 'The service is temporarily unavailable. Try again in a moment.',
  504: 'The server took too long to answer. Try again in a moment.',
};

/** Plain-language sentence for an HTTP status, or undefined when there is nothing useful to say. */
export function statusMessage(status: number): string | undefined {
  return STATUS_MESSAGES[status] ?? (status >= 500 ? STATUS_MESSAGES[500] : undefined);
}

export function isNetworkError(err: unknown): boolean {
  if (!err) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const name = (err as { name?: string }).name;
  if (name === 'AbortError' || name === 'TimeoutError') return false;
  const message = typeof err === 'string' ? err : (err as { message?: unknown }).message;
  if (typeof message !== 'string') return false;
  return NETWORK_PATTERNS.some((p) => p.test(message));
}

export function isTimeoutError(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === 'AbortError' || name === 'TimeoutError';
}

function looksLikeDeveloperText(text: string): boolean {
  return DEVELOPER_PATTERNS.some((p) => p.test(text));
}

function firstString(...values: unknown[]): string | undefined {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

/** Messages inside the common API envelopes: {error}, {error:{message}}, {message}, {details|errors:[...]} */
function messageFromBody(body: any): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const list = body.details ?? body.errors ?? body.error?.details;
  if (Array.isArray(list) && list.length > 0) {
    const first = list[0];
    const text = typeof first === 'string' ? first : firstString(first?.message, first?.msg);
    if (text) return text;
  }
  return firstString(
    typeof body.error === 'string' ? body.error : undefined,
    body.error?.message,
    body.message,
  );
}

/**
 * Plain-language message for any thrown value.
 * Server messages written for people are kept as they are; developer text is replaced by `fallback`.
 */
export function getErrorMessage(err: unknown, fallback: string = GENERIC_ERROR_MESSAGE): string {
  if (isNetworkError(err)) return NETWORK_ERROR_MESSAGE;
  if (isTimeoutError(err)) return TIMEOUT_ERROR_MESSAGE;

  let text: string | undefined;
  if (typeof err === 'string') text = err.trim();
  else if (err instanceof Error) text = err.message?.trim();
  else if (err && typeof err === 'object') text = messageFromBody(err) ?? messageFromBody((err as any).response?.data);

  const status = (err as { status?: number } | null)?.status;
  if (!text || looksLikeDeveloperText(text)) {
    return (typeof status === 'number' ? statusMessage(status) : undefined) ?? fallback;
  }
  // Keep very long server text from swallowing the form
  return text.length > 300 ? `${text.slice(0, 297).trimEnd()}...` : text;
}

/**
 * Field-level messages from a validation response, e.g. {details: [{field: 'email', message: '...'}]} or
 * {errors: {email: '...'}}. Returns an empty object when the server did not name fields.
 */
export function getFieldErrors(err: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const body: any = (err as any)?.body ?? (err as any)?.response?.data ?? err;
  const list = body?.details ?? body?.errors ?? body?.fieldErrors ?? (err as any)?.fieldErrors;
  if (Array.isArray(list)) {
    for (const item of list) {
      const field = firstString(item?.field, item?.path, item?.param, item?.name);
      const message = firstString(item?.message, item?.msg);
      if (field && message && !out[field]) out[field] = message;
    }
  } else if (list && typeof list === 'object') {
    for (const [field, value] of Object.entries(list)) {
      const message = Array.isArray(value) ? firstString(value[0]) : firstString(value);
      if (message) out[field] = message;
    }
  }
  return out;
}
