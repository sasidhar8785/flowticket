import { describe, it, expect } from 'vitest';
import { ensureTicketCategories, TENANT_ID, GLOBEX_TENANT_ID } from '../../scripts/demo/lib.js';
import { TEMPLATES, CATEGORIES } from '../../scripts/demo/ticket-content.js';

describe('demo seed: ticket categories agree with the tenant category list', () => {
  it('every category the demo tickets use is a known demo category', () => {
    for (const t of TEMPLATES) expect(CATEGORIES, `template ${t.id}`).toContain(t.cat);
  });

  it('adds the missing categories to the tenant settings, once each, in order, and creates the row when missing', async () => {
    const calls = [];
    const client = { async query(sql, params) { calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params }); return { rows: [{ ticket_categories: ['General', 'Hardware'] }] }; } };
    const result = await ensureTicketCategories(client, TENANT_ID, ['Hardware', 'hardware', ' Network ', null, 'Network', 'Security']);
    expect(result).toEqual(['General', 'Hardware']);
    expect(calls[0].sql).toMatch(/^INSERT INTO tenant_settings \(tenant_id\) VALUES \(\$1\) ON CONFLICT \(tenant_id\) DO NOTHING/);
    expect(calls[1].params).toEqual([TENANT_ID, ['Hardware', 'Network', 'Security']]);
    // only categories that are not in the list yet (compared in lower case) are appended, so running the seed again changes nothing
    expect(calls[1].sql).toMatch(/NOT EXISTS \(SELECT 1 FROM unnest\(COALESCE\(ts\.ticket_categories, '\{\}'\)\) e WHERE lower\(e\) = lower\(n\.c\)\)/);
    expect(calls[1].sql).toMatch(/WHERE ts\.tenant_id = \$1/);
  });

  it('does nothing without categories and stays within one tenant', async () => {
    const calls = [];
    const client = { async query(sql, params) { calls.push(params); return { rows: [] }; } };
    expect(await ensureTicketCategories(client, GLOBEX_TENANT_ID, [])).toEqual([]);
    expect(calls).toHaveLength(0);
    await ensureTicketCategories(client, GLOBEX_TENANT_ID, ['Facilities']);
    expect(calls.every((p) => p[0] === GLOBEX_TENANT_ID)).toBe(true);
  });
});
