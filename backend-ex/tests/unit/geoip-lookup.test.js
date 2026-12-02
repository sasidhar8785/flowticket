import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

// The zero-trust gateway locates client IPs with geoip-lite (device registration, risk scoring). geoip-lite 2.x reads the
// same bundled MaxMind-derived data files and no longer pulls in a vulnerable ip-address at lookup time; these tests pin
// the shape of the result the gateway reads (country, timezone, ll).
const require = createRequire(import.meta.url);
const geoip = require('geoip-lite');

describe('geoip-lite lookup (zero-trust gateway)', () => {
  it('resolves a public IPv4 address to a country, timezone and coordinates', () => {
    const geo = geoip.lookup('8.8.8.8');
    expect(geo).toBeTruthy();
    expect(geo.country).toBe('US');
    expect(typeof geo.timezone).toBe('string');
    expect(Array.isArray(geo.ll)).toBe(true);
    expect(geo.ll).toHaveLength(2);
  });

  it('resolves a public IPv6 address and an IPv4-mapped IPv6 address', () => {
    expect(geoip.lookup('2001:4860:4860::8888')?.country).toBe('US');
    expect(geoip.lookup('::ffff:8.8.8.8')?.country).toBe('US');
  });

  it('returns null for private, loopback and malformed input instead of throwing', () => {
    for (const ip of ['10.0.0.1', '192.168.1.20', '127.0.0.1', '::1', 'not-an-ip', '', '999.1.1.1']) {
      expect(geoip.lookup(ip)).toBeNull();
    }
  });

  it('copes with very long attacker-chosen text (the ip-address advisories are about such input)', () => {
    const started = Date.now();
    expect(geoip.lookup(`${'1:'.repeat(5000)}%${'a'.repeat(5000)}`)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
