/**
 * `trust proxy` setting for services that sit behind the API gateway.
 *
 * The gateway always overwrites X-Forwarded-For with the address it actually saw, so an internal service may trust
 * that header when the TCP peer is the gateway: loopback (dev), or a private address (Docker / Kubernetes pod
 * networks). A peer on a public address is never trusted, so a client that reaches a service port directly cannot
 * spoof its address. Override per service (e.g. AUTH_TRUST_PROXY=2 or a CIDR list); "false" disables it.
 */
export const INTERNAL_TRUST_PROXY = 'loopback, linklocal, uniquelocal';

export function resolveTrustProxy(value, fallback = INTERNAL_TRUST_PROXY) {
  const raw = value === undefined || value === '' ? fallback : String(value).trim();
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  if (raw.toLowerCase() === 'false') return false;
  return raw;
}
