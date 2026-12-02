/**
 * "Return after sign-in": a safe `next` path for /login?next=/somewhere, kept in sessionStorage so it survives the
 * round trip through Google / OpenID Connect sign-in (which leaves the app and comes back to /auth/callback).
 *
 * Only same-origin relative paths are ever accepted (no scheme, no host, no protocol-relative `//`, no backslash tricks),
 * which rules out open redirects. A stored value is single use and expires after 30 minutes.
 */
const NEXT_KEY = 'flowticket-post-login';
const INVITE_KEY = 'flowticket-pending-invite';
const TTL_MS = 30 * 60 * 1000;
const MAX_PATH_LENGTH = 512;

/** Returns a normalized "/path?query" when `raw` is a safe in-app path, otherwise null. The fragment is dropped. */
export function safeNextPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > MAX_PATH_LENGTH) return null;
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
  try {
    const base = 'http://app.invalid';
    const url = new URL(value, base);
    if (url.origin !== base) return null;
    // Never bounce back into the sign-in pages.
    if (url.pathname === '/login' || url.pathname.startsWith('/auth/')) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

function write(key: string, payload: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ value: payload, at: Date.now() }));
  } catch {
    // storage unavailable (private mode): the round trip simply falls back to the default page
  }
}

function take<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { value?: T; at?: number };
    if (typeof parsed.at !== 'number' || Date.now() - parsed.at > TTL_MS) return null;
    return parsed.value ?? null;
  } catch {
    return null;
  }
}

/** Remember where to go after sign-in. Ignores anything that is not a safe path. */
export function rememberNextPath(raw: unknown): boolean {
  const path = safeNextPath(raw);
  if (!path) return false;
  write(NEXT_KEY, path);
  return true;
}

/** The remembered path (validated again, single use) or `fallback`. */
export function consumePostLoginPath(fallback = '/dashboard'): string {
  return safeNextPath(take<string>(NEXT_KEY)) || fallback;
}

/** The invitation token lives in the URL fragment, which a sign-in round trip loses: carry it here. */
export function stashPendingInvite(token: string) {
  if (token) write(INVITE_KEY, token);
}

const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;

/** The stashed invitation token without removing it (safe to call while rendering; see clearPendingInvite). */
export function peekPendingInvite(): string {
  try {
    const raw = sessionStorage.getItem(INVITE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { value?: unknown; at?: number };
    if (typeof parsed.at !== 'number' || Date.now() - parsed.at > TTL_MS) return '';
    return typeof parsed.value === 'string' && TOKEN_RE.test(parsed.value) ? parsed.value : '';
  } catch {
    return '';
  }
}

/** Remove the stashed token once the page has taken it over. */
export function clearPendingInvite() {
  try {
    sessionStorage.removeItem(INVITE_KEY);
  } catch {
    // nothing to clear
  }
}
