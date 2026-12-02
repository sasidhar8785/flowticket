import { describe, it, expect } from 'vitest';
import { parseProfileFields, splitName, isValidTimeZone } from '../../microservices/user-service/profile-fields.js';

describe('PUT /users/me profile fields', () => {
  it('accepts the profile fields and turns empty strings into NULL', () => {
    const r = parseProfileFields({ first_name: ' Ada ', last_name: 'Lovelace', phone: '+44 20 7946 0958', department: '', job_title: 'Engineer', timezone: 'Europe/London', language: 'en', date_format: 'dmy' });
    expect(r.error).toBeUndefined();
    expect(r.values).toEqual({ first_name: 'Ada', last_name: 'Lovelace', phone: '+44 20 7946 0958', department: null, job_title: 'Engineer', timezone: 'Europe/London', language: 'en', date_format: 'dmy' });
  });
  it('only returns the keys that were sent (a partial update never clears the rest)', () => {
    expect(parseProfileFields({ phone: '555 0100' }).values).toEqual({ phone: '555 0100' });
    expect(parseProfileFields({}).values).toEqual({});
  });
  it('clears time zone, language and format with an empty value', () => {
    expect(parseProfileFields({ timezone: '', language: null, date_format: '' }).values).toEqual({ timezone: null, language: null, date_format: null });
  });
  it.each([
    [{ timezone: 'Mars/Base' }, /time zone/],
    [{ language: 'tlh' }, /Language/],
    [{ date_format: 'weird' }, /Date format/],
    [{ phone: 'call me' }, /phone/],
    [{ first_name: 'x'.repeat(101) }, /at most 100/],
    [{ job_title: 42 }, /must be text/]
  ])('rejects %j', (body, message) => {
    expect(parseProfileFields(body).error).toMatch(message);
  });
  it('splits a display name into first and last name', () => {
    expect(splitName('Ada Lovelace King')).toEqual({ first_name: 'Ada', last_name: 'Lovelace King' });
    expect(splitName('Cher')).toEqual({ first_name: 'Cher', last_name: null });
    expect(splitName('')).toEqual({ first_name: null, last_name: null });
  });
  it('validates IANA zones', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Not/AZone')).toBe(false);
  });
});
