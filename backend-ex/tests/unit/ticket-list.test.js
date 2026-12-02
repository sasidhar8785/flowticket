import { describe, expect, it } from 'vitest';
import {
  parseTicketListQuery, buildTicketFilter, orderByFor, statsSql, statsFromRow, MAX_LIST_LIMIT,
} from '../../microservices/ticket-service/lib/ticket-list.js';

const TENANT = '10000000-0000-0000-0000-000000000001';
const USER = '84246417-826b-491e-8145-1b7a05bf327d';
const ctx = (over = {}) => ({ tenantId: TENANT, userId: USER, customer: false, requesterColumns: true, owner: () => ({ sql: '', params: [] }), ...over });
const build = (query, over = {}) => {
  const parsed = parseTicketListQuery(query, { customer: Boolean(over.customer) });
  expect(parsed.error, parsed.error).toBeUndefined();
  return { parsed, ...buildTicketFilter(parsed, ctx(over)) };
};
const owner = (i) => ({ sql: `(t.created_by = $${i})`, params: ['cust-1'] });

describe('parseTicketListQuery', () => {
  it('keeps the old defaults when no parameter is given', () => {
    const p = parseTicketListQuery({});
    expect(p).toMatchObject({ page: 1, limit: 10, offset: 0, sort: 'created_at', dir: 'desc', q: '', status: [], priority: [] });
    expect(orderByFor(p)).toBe('ORDER BY t.created_at DESC NULLS LAST, t.id DESC');
  });

  it('caps the page size at the old maximum and accepts the legacy parameters', () => {
    expect(parseTicketListQuery({ limit: '100000' }).limit).toBe(MAX_LIST_LIMIT);
    expect(parseTicketListQuery({ search: 'vpn', assignee_id: USER, created_by: USER })).toMatchObject({ q: 'vpn', assigneeId: USER, createdBy: USER });
  });

  it('rejects bad values with a plain 400', () => {
    for (const q of [
      { status: 'bogus' }, { status: 'open,deleted' }, { priority: 'urgent' }, { sort: 'password_hash' }, { sort: 'created_at; DROP TABLE tickets' },
      { dir: 'sideways' }, { page: 'x' }, { limit: '-1' }, { assignee: 'someone' }, { assignee_id: 'x' }, { requester: 'not an email' },
      { created_from: 'yesterday' }, { created_from: '2026-02-01', created_to: '2026-01-01' }, { tz: 'Mars/Base' }, { overdue: 'maybe' },
      { include: 'everything' }, { format: 'xml' }, { created_within: '1y' }, { category: 'x'.repeat(101) },
    ]) {
      expect(parseTicketListQuery(q), JSON.stringify(q)).toMatchObject({ status: 400 });
    }
  });

  it('accepts the public sort names and aliases', () => {
    for (const [sort, expr] of [['number', 't.id'], ['priority', 't.priority'], ['status', 't.status'], ['due_date', 't.due_date'], ['updated', 't.updated_at'], ['assignee', 'LOWER(assignee.name)']]) {
      expect(orderByFor(parseTicketListQuery({ sort, dir: 'asc' }))).toContain(`ORDER BY ${expr} ASC NULLS LAST`);
    }
  });

  it('keeps staff only filters away from customers', () => {
    for (const q of [{ assignee: 'me' }, { tags: 'vip' }, { sla_breached: 'true' }, { has_attachments: 'true' }, { requester: 'a@b.co' }, { include: 'ids' }, { format: 'csv' }]) {
      expect(parseTicketListQuery(q, { customer: true }), JSON.stringify(q)).toMatchObject({ status: 403 });
      expect(parseTicketListQuery(q, { customer: false }).error).toBeUndefined();
    }
    expect(parseTicketListQuery({ status: 'open', q: 'x', overdue: 'true', include: 'stats' }, { customer: true }).error).toBeUndefined();
  });
});

describe('buildTicketFilter', () => {
  it('always scopes to the tenant and binds every value', () => {
    const { where, params } = build({ status: 'open,waiting', priority: 'high', category: 'Hardware,Network', assignee: 'unassigned,me' });
    expect(where).toMatch(/^t\.tenant_id = \$1 AND /);
    expect(params[0]).toBe(TENANT);
    expect(where).toContain('t.status = ANY($2::ticket_status[])');
    expect(params[1]).toEqual(['open', 'waiting']);
    expect(params).toContainEqual(['Hardware', 'Network']);
    expect(where).toMatch(/t\.assigned_to = ANY\(\$\d+::uuid\[\]\) OR t\.assigned_to IS NULL/);
    expect(params).toContainEqual([USER]);
  });

  it('puts the customer ownership condition in front of every filter', () => {
    const { where, params } = build({ status: 'open' }, { customer: true, owner });
    expect(where).toBe('t.tenant_id = $1 AND (t.created_by = $2) AND t.status = ANY($3::ticket_status[])');
    expect(params).toEqual([TENANT, 'cust-1', ['open']]);
  });

  it('never splices user text into SQL, whatever the injection attempt', () => {
    const attack = "x' OR '1'='1'; DROP TABLE tickets;--";
    const { where, params } = build({ q: attack, category: attack, tags: attack });
    expect(where).not.toContain('DROP');
    expect(where).not.toContain("'1'='1'");
    expect(params.some((p) => typeof p === 'string' && p.includes('DROP TABLE'))).toBe(true);
  });

  it('escapes LIKE wildcards of the search text and hides staff only custom fields from customers', () => {
    const staff = build({ q: '100%_done' });
    expect(staff.params).toContain('%100\\%\\_done%');
    expect(staff.where).not.toContain('visibility');
    expect(build({ q: 'x' }, { customer: true, owner }).where).toContain("<> 'staff'");
  });

  it('treats a plain date as a whole day of the given time zone', () => {
    const { where, params } = build({ created_from: '2026-03-01', created_to: '2026-03-31', tz: 'Europe/Berlin' });
    expect(where).toContain('t.created_at >= ($2::date)::timestamp AT TIME ZONE $3');
    expect(where).toContain('t.created_at < ($4::date + 1)::timestamp AT TIME ZONE $3');
    expect(params.slice(1)).toEqual(['2026-03-01', 'Europe/Berlin', '2026-03-31']);
    expect(build({ updated_from: '2026-03-01T10:00:00Z' }).where).toContain('t.updated_at >= $2::timestamptz');
  });

  it('builds overdue, SLA, attachment, tag and window filters', () => {
    const { where } = build({ overdue: 'true', sla_breached: 'true', has_attachments: 'false', tags: 'vip', updated_within: '7d', created_within: 'today', requester: 'A@B.co' });
    expect(where).toContain("t.due_date < now() AND t.status NOT IN ('resolved', 'closed', 'cancelled')");
    expect(where).toContain('COALESCE(t.sla_breached, FALSE)');
    expect(where).toContain('NOT EXISTS (SELECT 1 FROM ticket_attachments');
    expect(where).toContain('t.tags && ');
    expect(where).toContain("t.updated_at >= now() - interval '7 days'");
    expect(where).toContain("date_trunc('day', now() AT TIME ZONE");
  });

  it('searches the number, title, description, requester and custom field values in independent branches', () => {
    const { where } = build({ q: 'printer' });
    expect(where).toContain('s.id ILIKE');
    expect(where).toContain('s.requester_name ILIKE');
    expect(where).toContain('UNION SELECT v.ticket_id FROM custom_field_values');
    expect(build({ q: 'printer' }, { requesterColumns: false }).where).not.toContain('requester_name');
  });
});

describe('stats', () => {
  it('maps the counts row (customers get no SLA count)', () => {
    const row = { total: 5, s_open: 2, s_in_progress: 1, s_waiting: 0, s_resolved: 1, s_closed: 1, s_cancelled: 0, p_low: 1, p_medium: 1, p_high: 2, p_critical: 1, overdue: 2, sla_breached: 3 };
    expect(statsFromRow(row)).toMatchObject({ total: 5, byStatus: { open: 2, closed: 1 }, byPriority: { high: 2 }, overdue: 2, highPriority: 3, slaBreached: 3 });
    expect(statsFromRow(row, { customer: true })).not.toHaveProperty('slaBreached');
    expect(statsSql('t.tenant_id = $1')).toContain('FROM tickets t WHERE t.tenant_id = $1');
  });
});
