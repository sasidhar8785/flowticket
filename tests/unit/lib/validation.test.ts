import { describe, it, expect } from 'vitest';
import { isValidIp, ipList, email, url, phone, required, maxLength, numberInRange, firstError, passwordMeetsPolicy, isBlank, cleanText, focusFirstInvalid } from '@/lib/validation';

describe('validation', () => {
  it('flags blank and whitespace-only values', () => {
    expect(isBlank('   ')).toBe(true);
    expect(required('a name')('  ')).toBe('Enter a name.');
    expect(required('a name')('Ada')).toBeUndefined();
  });

  it('checks email format but lets an empty optional field through', () => {
    expect(email('')).toBeUndefined();
    expect(email('ada@example.com')).toBeUndefined();
    expect(email('ada@')).toMatch(/valid email/);
    expect(email('ada example@x.com')).toMatch(/valid email/);
    expect(email(`${'a'.repeat(250)}@x.com`)).toMatch(/valid email/);
  });

  it('checks urls', () => {
    expect(url('')).toBeUndefined();
    expect(url('https://example.com/a?b=1')).toBeUndefined();
    expect(url('example.com')).toMatch(/https:\/\//);
    expect(url('javascript:alert(1)')).toMatch(/https:\/\//);
    expect(url('ftp://x.org', ['ftp:'])).toBeUndefined();
  });

  it('checks phone numbers', () => {
    expect(phone('')).toBeUndefined();
    expect(phone('+1 (555) 010-0199')).toBeUndefined();
    expect(phone('abc')).toMatch(/phone/);
    expect(phone('1234')).toMatch(/phone/);
  });

  it('checks IP addresses and ranges', () => {
    expect(isValidIp('203.0.113.10')).toBe(true);
    expect(isValidIp('10.0.0.0/24')).toBe(true);
    expect(isValidIp('2001:db8::1')).toBe(true);
    expect(isValidIp('256.1.1.1')).toBe(false);
    expect(isValidIp('10.0.0.0/33')).toBe(false);
    expect(isValidIp('hello')).toBe(false);
    expect(ipList('')).toBeUndefined();
    expect(ipList('1.2.3.4, 5.6.7.8\n9.9.9.9')).toBeUndefined();
    expect(ipList('1.2.3.4, nope')).toMatch(/"nope" is not a valid IP/);
  });

  it('checks length and number range', () => {
    expect(maxLength(5, 'The title')('123456')).toMatch(/at most 5/);
    expect(maxLength(5)('12345')).toBeUndefined();
    const days = numberInRange('Days', 1, 30, { integer: true });
    expect(days('0')).toMatch(/between 1 and 30/);
    expect(days('1.5')).toMatch(/whole number/);
    expect(days('abc')).toMatch(/number/);
    expect(days('7')).toBeUndefined();
    expect(days('')).toBeUndefined();
  });

  it('firstError returns the first message only', () => {
    expect(firstError('', required('a name'), maxLength(3))).toBe('Enter a name.');
    expect(firstError('abcd', required('a name'), maxLength(3))).toMatch(/at most 3/);
    expect(firstError('abc', required('a name'), maxLength(3))).toBeUndefined();
  });

  it('applies the password policy', () => {
    expect(passwordMeetsPolicy('short1A')).toBe(false);
    expect(passwordMeetsPolicy('alllowercase123')).toBe(false);
    expect(passwordMeetsPolicy('Longenough123')).toBe(true);
  });

  it('strips control characters but keeps emoji and newlines', () => {
    expect(cleanText('  hi\u0000 there 😀\nline  ')).toBe('hi there 😀\nline');
  });

  it('focuses the first invalid field', () => {
    document.body.innerHTML = '<input id="a" /><input id="b" aria-invalid="true" /><input id="c" aria-invalid="true" />';
    expect(focusFirstInvalid(document)).toBe(true);
    expect(document.activeElement?.id).toBe('b');
    document.body.innerHTML = '<input id="a" />';
    expect(focusFirstInvalid(document)).toBe(false);
  });
});
