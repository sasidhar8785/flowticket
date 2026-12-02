/**
 * SSRF guard for user-supplied outbound URLs (webhooks, Slack/Teams/Zapier hooks, ...).
 *
 * Two layers of protection:
 *   1. assertSafeUrl()  - validates scheme/credentials and resolves the hostname up front,
 *                         rejecting loopback, private, link-local (cloud metadata 169.254.169.254),
 *                         CGNAT, multicast and reserved ranges (IPv4 and IPv6).
 *   2. ssrfSafeAxiosOptions() - agents whose DNS lookup re-validates every address at connect time,
 *                         which closes the DNS-rebinding window between check and use. Redirects are
 *                         disabled so a public host cannot bounce the request to an internal one.
 *
 * Environment (all optional):
 *   OUTBOUND_ALLOW_HTTP=true            allow plain http:// targets (default: https only)
 *   OUTBOUND_ALLOW_PRIVATE_HOSTS=true   allow private/loopback targets (self-hosted setups that
 *                                       webhook to internal tools). Never enable on shared hosting.
 */

import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';

const blocked = new net.BlockList();

const V4_RANGES = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
];
const V6_RANGES = [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8]
];
for (const [addr, prefix] of V4_RANGES) blocked.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of V6_RANGES) blocked.addSubnet(addr, prefix, 'ipv6');

export class SsrfError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SsrfError';
    this.code = 'SSRF_BLOCKED';
  }
}

const flag = (name) => process.env[name] === 'true';

/** True when the IP literal is in a range an outbound webhook must never reach. */
export function isBlockedAddress(ip) {
  if (!ip) return true;
  const bare = ip.replace(/^\[|\]$/g, '').split('%')[0];
  const family = net.isIP(bare);
  if (family === 0) return true;
  if (family === 6) {
    // IPv4-mapped IPv6 (::ffff:a.b.c.d or ::ffff:aabb:ccdd) -> evaluate the embedded IPv4 address
    const mapped = bare.toLowerCase().match(/^::ffff:(.+)$/);
    if (mapped) {
      const rest = mapped[1];
      if (net.isIPv4(rest)) return isBlockedAddress(rest);
      const hex = rest.split(':');
      if (hex.length === 2) {
        const hi = parseInt(hex[0], 16);
        const lo = parseInt(hex[1], 16);
        return isBlockedAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
      }
      return true;
    }
    return blocked.check(bare, 'ipv6');
  }
  return blocked.check(bare, 'ipv4');
}

/**
 * Validate a user-supplied outbound URL. Resolves with the parsed URL, or throws SsrfError.
 * @param {string} rawUrl
 * @param {{allowHttp?: boolean, allowPrivate?: boolean, allowedHosts?: (string|RegExp)[]}} [opts]
 */
export async function assertSafeUrl(rawUrl, opts = {}) {
  const allowHttp = opts.allowHttp ?? flag('OUTBOUND_ALLOW_HTTP');
  const allowPrivate = opts.allowPrivate ?? flag('OUTBOUND_ALLOW_PRIVATE_HOSTS');

  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    throw new SsrfError('Invalid URL');
  }

  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new SsrfError(allowHttp ? 'URL must use http or https' : 'URL must use https');
  }
  if (url.username || url.password) {
    throw new SsrfError('URLs with embedded credentials are not allowed');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new SsrfError('URL has no host');

  if (opts.allowedHosts && opts.allowedHosts.length > 0) {
    const ok = opts.allowedHosts.some((rule) =>
      rule instanceof RegExp ? rule.test(host) : host === rule || host.endsWith(`.${rule}`)
    );
    if (!ok) throw new SsrfError(`Host ${host} is not allowed for this integration`);
  }

  if (allowPrivate) return url;

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new SsrfError('Internal hostnames are not allowed');
  }

  if (net.isIP(host)) {
    if (isBlockedAddress(host)) throw new SsrfError('Target address is not allowed');
    return url;
  }

  let addresses;
  try {
    addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new SsrfError(`Could not resolve host ${host}`);
  }
  if (addresses.length === 0 || addresses.some((a) => isBlockedAddress(a.address))) {
    throw new SsrfError('Target address is not allowed');
  }
  return url;
}

/** dns.lookup replacement that refuses to connect to blocked addresses (anti DNS-rebinding). */
export function safeLookup(hostname, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  const wantAll = options && options.all;
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const bad = addresses.find((a) => isBlockedAddress(a.address));
    if (bad) return callback(new SsrfError('Target address is not allowed'));
    if (wantAll) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

/**
 * Axios options to merge into every request whose URL is user-controlled:
 *   axios.post(url, body, { ...ssrfSafeAxiosOptions(), timeout: 10000 })
 */
export function ssrfSafeAxiosOptions() {
  if (flag('OUTBOUND_ALLOW_PRIVATE_HOSTS')) {
    return { maxRedirects: 0, proxy: false };
  }
  return {
    httpAgent: new http.Agent({ lookup: safeLookup }),
    httpsAgent: new https.Agent({ lookup: safeLookup }),
    maxRedirects: 0,
    proxy: false
  };
}

export default { assertSafeUrl, isBlockedAddress, safeLookup, ssrfSafeAxiosOptions, SsrfError };
