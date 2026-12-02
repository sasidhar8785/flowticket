import { describe, it, expect } from 'vitest';
import { getErrorMessage, getFieldErrors, isNetworkError, NETWORK_ERROR_MESSAGE, TIMEOUT_ERROR_MESSAGE } from '@/lib/form-errors';

describe('getErrorMessage', () => {
  it('keeps a plain-language server message', () => {
    expect(getErrorMessage(new Error('That email is already registered.'))).toBe('That email is already registered.');
    expect(getErrorMessage('Name is required')).toBe('Name is required');
  });

  it('turns a dropped connection into a plain sentence', () => {
    expect(getErrorMessage(new TypeError('Failed to fetch'))).toBe(NETWORK_ERROR_MESSAGE);
    expect(getErrorMessage(new TypeError('Load failed'))).toBe(NETWORK_ERROR_MESSAGE);
    expect(isNetworkError(new Error('NetworkError when attempting to fetch resource.'))).toBe(true);
  });

  it('explains a timeout', () => {
    const abort = Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' });
    expect(getErrorMessage(abort)).toBe(TIMEOUT_ERROR_MESSAGE);
  });

  it('never shows developer text', () => {
    expect(getErrorMessage(new Error('[object Object]'), 'Could not save.')).toBe('Could not save.');
    expect(getErrorMessage(new Error('{"error":"x"}'), 'Could not save.')).toBe('Could not save.');
    expect(getErrorMessage(new Error('Unexpected token < in JSON at position 0'), 'Could not save.')).toBe('Could not save.');
    expect(getErrorMessage(new Error('duplicate key value violates unique constraint "users_email_key"'), 'Could not save.')).toBe('Could not save.');
    expect(getErrorMessage(new Error('Cannot read properties of undefined (reading "id")'), 'Could not save.')).toBe('Could not save.');
  });

  it('uses a status message when the server only sent "HTTP 403"', () => {
    const err = Object.assign(new Error('HTTP 403'), { status: 403 });
    expect(getErrorMessage(err)).toMatch(/permission/);
    const server = Object.assign(new Error('HTTP 500'), { status: 500 });
    expect(getErrorMessage(server)).toMatch(/server/i);
  });

  it('reads the common API envelopes', () => {
    expect(getErrorMessage({ error: 'Bad title' })).toBe('Bad title');
    expect(getErrorMessage({ error: { message: 'Nope' } })).toBe('Nope');
    expect(getErrorMessage({ details: [{ field: 'email', message: 'Email is not valid' }] })).toBe('Email is not valid');
  });

  it('falls back for empty values and truncates very long text', () => {
    expect(getErrorMessage(undefined, 'Fallback')).toBe('Fallback');
    expect(getErrorMessage(new Error('x'.repeat(1000))).length).toBeLessThanOrEqual(300);
  });
});

describe('getFieldErrors', () => {
  it('maps a details array to fields', () => {
    const err = { body: { details: [{ field: 'email', message: 'Not valid' }, { path: 'name', msg: 'Too short' }] } };
    expect(getFieldErrors(err)).toEqual({ email: 'Not valid', name: 'Too short' });
  });
  it('maps an errors object to fields', () => {
    expect(getFieldErrors({ body: { errors: { email: ['Taken'], name: 'Required' } } })).toEqual({ email: 'Taken', name: 'Required' });
  });
  it('returns nothing when no fields are named', () => {
    expect(getFieldErrors(new Error('boom'))).toEqual({});
  });
});
