import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const fts = require('../../microservices/search-service/fts.js');

const TENANT = '10000000-0000-0000-0000-000000000001';
const FULL = { ticketVector: true, commentVector: true, commentInternal: true, kbTable: 'kb_articles', kbVector: true, kbSummary: true };
const staff = { id: 'u-agent', role: 'agent', email: 'agent@x.io' };
const customer = { id: '20000000-0000-0000-0000-000000000002', role: 'viewer', email: 'Cust@X.io' };

const build = (user, schema = FULL, query = 'printer jam') =>
  fts.buildTicketSearch({ user, tenantId: TENANT, query, limit: 20, offset: 0, schema });

describe('parseSearchQuery', () => {
  it('ANDs words and prefix-matches the last one', () => {
    expect(fts.parseSearchQuery('  Printer not wor ')).toMatchObject({ mode: 'prefix', text: 'Printer & not & wor:*' });
  });
  it('uses websearch syntax for quotes, OR and exclusions', () => {
    expect(fts.parseSearchQuery('"vpn error" -mac').mode).toBe('web');
    expect(fts.parseSearchQuery('vpn or wifi').mode).toBe('web');
  });
  it('strips tsquery metacharacters from plain queries', () => {
    expect(fts.parseSearchQuery("a&b | c:*) ' ! <->").text).toBe('a & b & c:*');
    expect(fts.parseSearchQuery('!!! ???')).toBeNull();
    expect(fts.parseSearchQuery('   ')).toBeNull();
  });
  it('caps the number and length of terms', () => {
    const q = fts.parseSearchQuery(Array.from({ length: 30 }, (_, i) => `w${i}`).join(' '));
    expect(q.tokens).toHaveLength(8);
  });
});

describe('ticket search role rules', () => {
  it('staff: whole tenant, comments included (internal notes searchable)', () => {
    const { text, params } = build(staff);
    expect(text).not.toContain('created_by');
    expect(text).not.toContain('is_internal = false');
    expect(params[0]).toBe(TENANT);
  });

  it('customer: only own tickets and public comments, email matched case-insensitively', () => {
    const { text, params } = build(customer);
    expect(text).toContain('t.created_by = $2::uuid');
    expect(text).toContain('lower(t.requester_email) = $3');
    expect(text).toContain('c.is_internal = false');
    expect(params[1]).toBe(customer.id);
    expect(params[2]).toBe('cust@x.io');
  });

  it('customer without comments.is_internal gets no comment matches at all (fail closed)', () => {
    const { text } = build(customer, { ...FULL, commentInternal: false });
    expect(text).toContain('WHERE false');
    expect(text).not.toContain('FROM comments c JOIN tickets');
  });

  it('unknown / missing roles are treated as customers', () => {
    expect(build({ id: 'x', role: 'something' }).text).toContain('c.is_internal = false');
    expect(build({}).text).toContain('t.created_by');
  });

  it('is always tenant scoped and never interpolates the user query into SQL', () => {
    const { text, params } = build(staff, FULL, "x'; DROP TABLE tickets; --");
    expect(text).not.toContain('DROP TABLE');
    expect(text).toContain('t.tenant_id = $1');
    expect(params).toContain("x'; DROP TABLE tickets; --"); // bound as a parameter, never part of the SQL text
  });

  it('falls back to inline vectors when the generated columns are missing', () => {
    const { text } = build(staff, { ...FULL, ticketVector: false, commentVector: false });
    expect(text).toContain("to_tsvector('english', coalesce(t.title, ''))");
    expect(text).not.toContain('t.search_vector');
  });

  it('looks up exact ticket numbers', () => {
    const { params } = build(staff, FULL, 'tick-12');
    expect(params.find(Array.isArray)).toEqual(['tick-12', 'TICK-12']);
  });

  it('returns null for an empty query', () => {
    expect(build(staff, FULL, '   ')).toBeNull();
  });
});

describe('knowledge-base search role rules', () => {
  const kb = (user, schema = FULL) => fts.buildKnowledgeSearch({ user, tenantId: TENANT, query: 'reset password', limit: 10, offset: 0, schema });
  it('customers only see published articles, staff everything but archived', () => {
    expect(kb(customer).text).toContain("k.status = 'published'");
    expect(kb(staff).text).toContain("k.status IS DISTINCT FROM 'archived'");
  });
  it('is skipped when there is no article table', () => {
    expect(kb(staff, { ...FULL, kbTable: null })).toBeNull();
  });
  it('uses whichever article table exists', () => {
    expect(kb(staff, { ...FULL, kbTable: 'knowledge_base_articles', kbSummary: false }).text).toContain('FROM knowledge_base_articles k');
  });
});

describe('searchFullText', () => {
  beforeEach(() => fts.resetSchemaCache());
  it('detects the schema once and returns highlighted results with markers, not HTML', async () => {
    const calls = [];
    const pool = {
      query: async (text, params) => {
        calls.push(text);
        if (text.includes('information_schema')) {
          return { rows: [{ table_name: 'tickets', column_name: 'search_vector' }, { table_name: 'comments', column_name: 'search_vector' }, { table_name: 'comments', column_name: 'is_internal' }] };
        }
        return { rows: [{ id: 'TICK-1', score: 0.5, total: '1', comment_id: 7, title: 'Printer', title_hl: `${fts.HL_START}Printer${fts.HL_STOP}`, description_hl: 'no match here', comment_hl: `a ${fts.HL_START}jam${fts.HL_STOP}`, status: 'open', priority: 'low', category: 'IT', comment_internal: false, created_at: 'a', updated_at: 'b' }] };
      },
    };
    const out = await fts.searchFullText({ pool, user: staff, tenantId: TENANT, query: 'printer', types: ['tickets', 'knowledge_base'], limit: 20, page: 1 });
    expect(out.total).toBe(1);
    expect(out.results[0]).toMatchObject({ id: 'TICK-1', entityType: 'tickets', url: '/tickets/TICK-1', description: 'no match here' });
    expect(out.results[0].highlights).toEqual({ title: [`${fts.HL_START}Printer${fts.HL_STOP}`], comment: [`a ${fts.HL_START}jam${fts.HL_STOP}`] });
    expect(out.results[0].metadata.matchedInComment).toBe(true);
    await fts.searchFullText({ pool, user: staff, tenantId: TENANT, query: 'printer', types: ['tickets'], limit: 20, page: 1 });
    expect(calls.filter((c) => c.includes('information_schema'))).toHaveLength(1);
  });
});
