import { describe, it, expect, afterEach } from 'vitest';
import { assertSafeUrl, isBlockedAddress, SsrfError, safeLookup } from '../../shared/ssrf-guard.js';

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '0.0.0.0', '100.64.0.1', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00:ec2::254', '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe', '64:ff9b::7f00:1'
  ])('blocks %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '93.184.216.34', '2606:4700:4700::1111'])('allows %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
});

describe('assertSafeUrl', () => {
  afterEach(() => {
    delete process.env.OUTBOUND_ALLOW_HTTP;
    delete process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS;
  });

  it('rejects the cloud metadata endpoint and loopback literals', async () => {
    await expect(assertSafeUrl('https://169.254.169.254/latest/meta-data')).rejects.toBeInstanceOf(SsrfError);
    await expect(assertSafeUrl('https://127.0.0.1/hook')).rejects.toBeInstanceOf(SsrfError);
    await expect(assertSafeUrl('https://[::1]/hook')).rejects.toBeInstanceOf(SsrfError);
    await expect(assertSafeUrl('https://[::ffff:169.254.169.254]/')).rejects.toBeInstanceOf(SsrfError);
  });

  it('rejects encoded IPv4 forms that normalise to private addresses', async () => {
    await expect(assertSafeUrl('https://2130706433/')).rejects.toBeInstanceOf(SsrfError); // 127.0.0.1
    await expect(assertSafeUrl('https://0x7f.1/')).rejects.toBeInstanceOf(SsrfError);
  });

  it('rejects internal hostnames, http, embedded credentials and junk', async () => {
    await expect(assertSafeUrl('https://localhost/hook')).rejects.toBeInstanceOf(SsrfError);
    await expect(assertSafeUrl('https://db.internal/hook')).rejects.toBeInstanceOf(SsrfError);
    await expect(assertSafeUrl('http://example.com/hook')).rejects.toThrow(/https/);
    await expect(assertSafeUrl('https://user:pw@example.com/hook')).rejects.toThrow(/credentials/);
    await expect(assertSafeUrl('not a url')).rejects.toBeInstanceOf(SsrfError);
    await expect(assertSafeUrl('file:///etc/passwd')).rejects.toBeInstanceOf(SsrfError);
  });

  it('allows public literals and honours explicit opt-ins', async () => {
    await expect(assertSafeUrl('https://8.8.8.8/hook')).resolves.toBeInstanceOf(URL);
    process.env.OUTBOUND_ALLOW_HTTP = 'true';
    await expect(assertSafeUrl('http://8.8.8.8/hook')).resolves.toBeInstanceOf(URL);
    process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS = 'true';
    await expect(assertSafeUrl('https://127.0.0.1/hook')).resolves.toBeInstanceOf(URL);
  });

  it('enforces an allowed-host list', async () => {
    await expect(assertSafeUrl('https://8.8.8.8/x', { allowedHosts: ['hooks.slack.com'] })).rejects.toThrow(/not allowed/);
  });

  it('safeLookup refuses names that resolve to loopback', async () => {
    const result = await new Promise((resolve) => safeLookup('localhost', {}, (err) => resolve(err)));
    expect(result).toBeInstanceOf(SsrfError);
  });
});
