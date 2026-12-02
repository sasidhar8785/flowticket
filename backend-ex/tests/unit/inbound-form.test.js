import { describe, it, expect } from 'vitest';
import {
  normalizeFormConfig, readFormConfigInput, readAllowedOrigins, normalizeOrigin, originAllowed, issueSession, checkSession,
  validateSubmission, formatFormDescription, cleanText, clientHash, SESSION_MIN_SECONDS, SESSION_MAX_SECONDS
} from '../../microservices/integration-engine/lib/inbound/form.js';

const KEY = 'k'.repeat(64);
const NOW = Date.UTC(2026, 11, 2, 10, 0, 0);

describe('form configuration', () => {
  it('applies defaults and drops category choice without categories', () => {
    const f = normalizeFormConfig({ askCategory: true, categories: [] });
    expect(f).toMatchObject({ title: 'Submit a request', askName: true, askCategory: false, askPriority: false, customFields: [] });
    expect(normalizeFormConfig({ askCategory: true, categories: ['A'] }).askCategory).toBe(true);
    expect(normalizeFormConfig(null).submitLabel).toBe('Send request');
  });

  it('validates admin input and reports every problem', () => {
    expect(readFormConfigInput({ title: 'IT help', categories: ['A', 'A', ' B '], askPriority: true }).form).toEqual({ title: 'IT help', categories: ['A', 'B'], askPriority: true });
    const bad = readFormConfigInput({ title: '', askName: 'yes', categories: 'x', customFields: [{ label: 'no name' }] });
    expect(bad.errors.length).toBe(4);
    expect(readFormConfigInput({ askCategory: true, categories: [] }).errors[0]).toMatch(/category/i);
    expect(readFormConfigInput('x').errors).toHaveLength(1);
    expect(readFormConfigInput({ customFields: Array.from({ length: 11 }, (_, i) => ({ name: `f${i}` })) }).errors).toHaveLength(1);
  });

  it('strips control characters and markup-free text only', () => {
    expect(cleanText('a\u0000b\r\nc\u0007', 100)).toBe('ab\nc');
    expect(cleanText(42, 10)).toBe('');
  });
});

describe('allowed origins', () => {
  it('normalises, de-duplicates and refuses wildcards and non-http schemes', () => {
    expect(normalizeOrigin('HTTPS://Intranet.Example.com/path?q=1')).toBe('https://intranet.example.com');
    expect(normalizeOrigin('http://localhost:3000/')).toBe('http://localhost:3000');
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeOrigin('*')).toBeNull();
    const r = readAllowedOrigins(['https://a.example.com', 'https://A.example.com/x', '*']);
    expect(r.origins).toEqual(['https://a.example.com']);
    expect(r.errors).toHaveLength(1);
    expect(readAllowedOrigins('x').errors).toHaveLength(1);
    expect(readAllowedOrigins(Array.from({ length: 21 }, (_, i) => `https://s${i}.example.com`)).errors).toHaveLength(1);
  });

  it('allows no Origin header, first party pages and listed sites only', () => {
    const list = ['https://a.example.com'];
    expect(originAllowed(undefined, list)).toBe(true);
    expect(originAllowed('https://a.example.com', list)).toBe(true);
    expect(originAllowed('https://A.EXAMPLE.com', list)).toBe(true);
    expect(originAllowed('https://b.example.com', list)).toBe(false);
    expect(originAllowed('https://b.example.com', [])).toBe(false);
    expect(originAllowed('https://b.example.com', [], { firstParty: true })).toBe(true);
    expect(originAllowed('null', list)).toBe(false);
  });
});

describe('form session', () => {
  const issue = (at = NOW) => issueSession({ channelId: 'ch1', secret: KEY, now: at });
  const check = (session, at, extra = {}) => checkSession({ session, channelId: 'ch1', secret: KEY, now: at, ...extra });

  it('accepts a session between the minimum age and the maximum age', () => {
    const s = issue();
    expect(check(s, NOW + (SESSION_MIN_SECONDS + 1) * 1000)).toMatchObject({ valid: true, nonce: expect.any(String) });
    expect(check(s, NOW + 1000).tooFast).toBe(true);
    expect(check(s, NOW + (SESSION_MAX_SECONDS + 5) * 1000).valid).toBe(false);
  });

  it('rejects tampering, other forms, other keys and garbage', () => {
    const s = issue();
    const later = NOW + 10_000;
    expect(check(s.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')), later).valid).toBe(false);
    expect(checkSession({ session: s, channelId: 'other', secret: KEY, now: later }).valid).toBe(false);
    expect(checkSession({ session: s, channelId: 'ch1', secret: 'z'.repeat(64), now: later }).valid).toBe(false);
    for (const bad of [undefined, '', 'v1.a.b', 'v2.x.1.y', 42, 'v1.!!.1.zz']) expect(check(bad, later).valid).toBe(false);
  });

  it('every session has its own nonce (the idempotency key)', () => {
    expect(issue()).not.toBe(issue());
  });
});

describe('submission validation', () => {
  const form = normalizeFormConfig({ askCategory: true, categories: ['Hardware'], askPriority: true, customFields: [{ name: 'Office', required: true }, { name: 'Seats' }, { name: 'Gone' }] });
  const defs = [
    { name: 'Office', field_type: 'select', options: ['Berlin', 'Paris'], required: false },
    { name: 'Seats', field_type: 'number', options: null, required: false }
  ];
  const good = { name: 'Ann', email: 'Ann@Example.com', subject: 'Laptop broken', description: 'It will not boot at all.', category: 'Hardware', priority: 'high', custom_fields: { Office: 'Paris', Seats: '4' } };

  it('accepts a good submission and normalises it', () => {
    const r = validateSubmission(good, form, defs);
    expect(r.ok).toBe(true);
    expect(r.values).toMatchObject({ email: 'ann@example.com', category: 'Hardware', priority: 'high', customFields: { Office: 'Paris', Seats: 4 } });
  });

  it('reports each wrong field in plain language', () => {
    const r = validateSubmission({ email: 'x', subject: 'a', description: '', category: 'Nope', priority: 'urgent', custom_fields: { Office: 'Rome', Seats: 'many' } }, form, defs);
    expect(r.ok).toBe(false);
    expect(Object.keys(r.errors).sort()).toEqual(['category', 'custom_fields.Office', 'custom_fields.Seats', 'description', 'email', 'name', 'priority', 'subject']);
  });

  it('requires required custom fields, ignores unknown ones and fields deleted from the tenant', () => {
    expect(validateSubmission({ ...good, custom_fields: {} }, form, defs).errors['custom_fields.Office']).toMatch(/required/);
    const r = validateSubmission({ ...good, custom_fields: { Office: 'Paris', Hacker: 'x', Gone: 'y' } }, form, defs);
    expect(r.ok).toBe(true);
    expect(Object.keys(r.values.customFields)).toEqual(['Office']);
  });

  it('does not ask for what the form does not offer', () => {
    const plain = normalizeFormConfig({ askName: false });
    const r = validateSubmission({ email: 'a@b.co', subject: 'Hello there', description: 'Some words here', priority: 'critical', category: 'Whatever' }, plain);
    expect(r.ok).toBe(true);
    expect(r.values.priority).toBeUndefined();
    expect(r.values.category).toBeUndefined();
  });

  it('caps lengths and rejects non-object bodies', () => {
    expect(validateSubmission({ ...good, subject: 'x'.repeat(201) }, form, defs).errors.subject).toBeTruthy();
    expect(validateSubmission({ ...good, description: 'x'.repeat(10_001) }, form, defs).errors.description).toBeTruthy();
    expect(validateSubmission(null, form).ok).toBe(false);
    expect(validateSubmission([], form).ok).toBe(false);
  });

  it('formats the description and hashes the visitor per form', () => {
    expect(formatFormDescription({ description: 'D', name: 'Ann', email: 'a@b.co' })).toContain('by Ann <a@b.co>');
    expect(formatFormDescription({ description: 'D', name: '', email: 'a@b.co' })).toContain('by a@b.co');
    expect(clientHash('1.2.3.4', 'c1')).toHaveLength(32);
    expect(clientHash('1.2.3.4', 'c1')).not.toBe(clientHash('1.2.3.4', 'c2'));
    expect(clientHash('1.2.3.4', 'c1')).not.toContain('1.2.3.4');
  });
});
