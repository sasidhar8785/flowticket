/**
 * Small, dependency-free validators shared by every form. Each returns a plain-language message when the
 * value is wrong and `undefined` when it is fine, so they can be dropped straight into an errors object.
 * Empty values are allowed by the format checks (use `required` for that) so optional fields stay optional.
 */

export const LIMITS = {
  /** Names, titles, subjects, labels */
  short: 120,
  /** Emails (RFC 5321 allows 254) */
  email: 254,
  /** URLs */
  url: 2048,
  /** Phone numbers */
  phone: 32,
  /** One-line descriptions */
  summary: 500,
  /** Long text: descriptions, comments, template bodies */
  long: 10000,
  /** Passwords */
  passwordMin: 10,
  passwordMax: 128,
} as const;

export type Validator = (value: string) => string | undefined;

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
const PHONE_RE = /^\+?[0-9][0-9 ()./-]{4,}$/;

export function isBlank(value: unknown): boolean {
  return value === undefined || value === null || String(value).trim() === '';
}

export function required(label: string): Validator {
  return (value) => (isBlank(value) ? `Enter ${label}.` : undefined);
}

export function isValidEmail(value: string): boolean {
  const v = value.trim();
  return v.length <= LIMITS.email && EMAIL_RE.test(v);
}

export function email(value: string): string | undefined {
  if (isBlank(value)) return undefined;
  return isValidEmail(value) ? undefined : 'Enter a valid email address, like name@company.com.';
}

export function isValidUrl(value: string, protocols: string[] = ['http:', 'https:']): boolean {
  try {
    const url = new URL(value.trim());
    return protocols.includes(url.protocol) && !!url.hostname;
  } catch {
    return false;
  }
}

export function url(value: string, protocols?: string[]): string | undefined {
  if (isBlank(value)) return undefined;
  if (value.trim().length > LIMITS.url) return 'That web address is too long.';
  return isValidUrl(value, protocols)
    ? undefined
    : `Enter a full web address, starting with ${protocols ? protocols.map((p) => p.replace(':', '://')).join(' or ') : 'https://'}.`;
}

export function phone(value: string): string | undefined {
  if (isBlank(value)) return undefined;
  const digits = value.replace(/\D/g, '');
  if (!PHONE_RE.test(value.trim()) || digits.length < 5 || digits.length > 15) {
    return 'Enter a valid phone number, like +1 555 010 0199.';
  }
  return undefined;
}

export function isValidIp(value: string): boolean {
  const [addr, mask, ...rest] = value.trim().split('/');
  if (rest.length > 0 || !addr) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (v4) {
    if (!v4.slice(1).every((o) => Number(o) <= 255)) return false;
    return mask === undefined || (/^\d{1,2}$/.test(mask) && Number(mask) <= 32);
  }
  if (/^[0-9a-f:]+$/i.test(addr) && addr.includes(':') && addr.split(':').length <= 8 && !/:{3,}/.test(addr)) {
    return mask === undefined || (/^\d{1,3}$/.test(mask) && Number(mask) <= 128);
  }
  return false;
}

/** A list of IP addresses (or CIDR ranges) separated by commas, spaces or new lines. */
export function ipList(value: string): string | undefined {
  const bad = value.split(/[\s,]+/).filter(Boolean).find((item) => !isValidIp(item));
  return bad ? `"${bad.length > 40 ? `${bad.slice(0, 40)}...` : bad}" is not a valid IP address. Use addresses like 203.0.113.10 or ranges like 10.0.0.0/24.` : undefined;
}

export function maxLength(max: number, label = 'This'): Validator {
  return (value) => (value.length > max ? `${label} can be at most ${max.toLocaleString()} characters. It is ${value.length.toLocaleString()} now.` : undefined);
}

export function numberInRange(label: string, min: number, max: number, opts: { integer?: boolean } = {}): Validator {
  return (value) => {
    if (isBlank(value)) return undefined;
    const n = Number(value);
    if (!Number.isFinite(n)) return `${label} must be a number.`;
    if (opts.integer && !Number.isInteger(n)) return `${label} must be a whole number.`;
    if (n < min || n > max) return `${label} must be between ${min.toLocaleString()} and ${max.toLocaleString()}.`;
    return undefined;
  };
}

/** Runs validators in order and returns the first message. */
export function firstError(value: string, ...validators: Array<Validator | undefined>): string | undefined {
  for (const v of validators) {
    const message = v?.(value);
    if (message) return message;
  }
  return undefined;
}

export const passwordRules = [
  { id: 'length', label: `At least ${LIMITS.passwordMin} characters`, test: (p: string) => p.length >= LIMITS.passwordMin },
  { id: 'case', label: 'Upper and lower case letters', test: (p: string) => /[a-z]/.test(p) && /[A-Z]/.test(p) },
  { id: 'number', label: 'A number', test: (p: string) => /\d/.test(p) },
] as const;

export function passwordMeetsPolicy(password: string): boolean {
  return passwordRules.every((r) => r.test(password)) && password.length <= LIMITS.passwordMax;
}

/** Remove control characters and collapse nothing else; used before sending free text to the server. */
export function cleanText(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

/** Moves focus to the first field marked aria-invalid inside `root` (call after the errors have rendered). */
export function focusFirstInvalid(root: ParentNode | null | undefined = typeof document !== 'undefined' ? document : null): boolean {
  if (!root) return false;
  const el = root.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!el) return false;
  el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  el.focus({ preventScroll: true });
  return true;
}

/** Same as focusFirstInvalid but waits one frame so React has rendered the new aria-invalid attributes. */
export function focusFirstInvalidSoon(root?: ParentNode | null): void {
  if (typeof window === 'undefined') return;
  const run = () => focusFirstInvalid(root ?? document);
  if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(() => window.requestAnimationFrame(run));
  else setTimeout(run, 0);
}
