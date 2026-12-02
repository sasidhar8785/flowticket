import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const lib = require('../../microservices/docs-engine/docs-library.cjs');

const admin = { role: 'tenant_admin' };
const agent = { role: 'agent' };
const customer = { role: 'viewer' };

describe('docs library', () => {
  it('lists documents and hides admin-only ones from lower roles', () => {
    const forAdmin = lib.listLibrary(admin).documents;
    const forAgent = lib.listLibrary(agent).documents;
    const forCustomer = lib.listLibrary(customer).documents;
    expect(forAdmin.length).toBeGreaterThan(forAgent.length);
    expect(forAgent.length).toBeGreaterThan(forCustomer.length);
    expect(forCustomer.every((d) => d.audience === 'any')).toBe(true);
    expect(forAgent.some((d) => d.audience === 'admin')).toBe(false);
  });

  it('reads a document by category and slug and refuses one above the caller role', () => {
    const doc = lib.getDocument(customer, 'guides', 'ENTERPRISE_USER_GUIDE');
    expect(doc.content.length).toBeGreaterThan(100);
    expect(lib.getDocument(customer, 'api', 'API_KEYS')).toEqual({ forbidden: true });
    expect(lib.getDocument(admin, 'api', 'API_KEYS').title).toBeTruthy();
  });

  it('never resolves paths outside the whitelist', () => {
    expect(lib.getDocument(admin, 'guides', '../../package')).toBeNull();
    expect(lib.getDocument(admin, '..', 'README')).toBeNull();
    expect(lib.getDocument(admin, 'guides', 'NOPE')).toBeNull();
  });

  it('searches whole words and only what the caller may read', () => {
    const hits = lib.search(admin, 'sla');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].title.toLowerCase()).toContain('sla');
    expect(lib.search(customer, 'deployment').every((r) => r.audience === 'any')).toBe(true);
    expect(lib.search(admin, 'xyzzyq')).toEqual([]);
  });
});
