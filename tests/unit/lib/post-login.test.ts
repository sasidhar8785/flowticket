import { describe, it, expect, beforeEach } from 'vitest';
import { consumePostLoginPath, peekPendingInvite, clearPendingInvite, rememberNextPath, safeNextPath, stashPendingInvite } from '@/lib/post-login';

describe('safeNextPath (no open redirects)', () => {
  it.each([
    ['/accept-invite', '/accept-invite'],
    ['/tickets/TICK-1?tab=comments', '/tickets/TICK-1?tab=comments'],
    ['/settings#secret', '/settings'], // fragment dropped
  ])('accepts %s', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    'https://evil.example/phish',
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    'javascript:alert(1)',
    'accept-invite',
    '',
    '   ',
    '/ok\nLocation: evil',
    '/login',
    '/auth/callback',
    `/${'a'.repeat(600)}`,
    null,
    undefined,
    42,
  ])('rejects %j', (input) => {
    expect(safeNextPath(input as unknown)).toBeNull();
  });
});

describe('remembering the next path', () => {
  beforeEach(() => sessionStorage.clear());

  it('is single use and falls back to the default', () => {
    expect(rememberNextPath('/accept-invite')).toBe(true);
    expect(consumePostLoginPath()).toBe('/accept-invite');
    expect(consumePostLoginPath()).toBe('/dashboard');
  });

  it('never stores an unsafe path', () => {
    expect(rememberNextPath('https://evil.example')).toBe(false);
    expect(consumePostLoginPath()).toBe('/dashboard');
  });

  it('re-validates what it reads and expires after 30 minutes', () => {
    sessionStorage.setItem('flowticket-post-login', JSON.stringify({ value: 'https://evil.example', at: Date.now() }));
    expect(consumePostLoginPath()).toBe('/dashboard');
    sessionStorage.setItem('flowticket-post-login', JSON.stringify({ value: '/tickets', at: Date.now() - 31 * 60 * 1000 }));
    expect(consumePostLoginPath()).toBe('/dashboard');
  });

  it('carries an invitation token across sign-in until it is cleared', () => {
    const token = 'a'.repeat(43);
    stashPendingInvite(token);
    expect(peekPendingInvite()).toBe(token);
    expect(peekPendingInvite()).toBe(token); // safe to read while rendering twice
    clearPendingInvite();
    expect(peekPendingInvite()).toBe('');
    sessionStorage.setItem('flowticket-pending-invite', JSON.stringify({ value: '<script>', at: Date.now() }));
    expect(peekPendingInvite()).toBe('');
  });
});
