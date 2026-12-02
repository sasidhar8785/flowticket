import { describe, expect, it } from 'vitest';
import { ticketFilterParams, ticketListParams } from '@/lib/ticket-list-query';
import { DEFAULT_VIEW, parseView, serializeView } from '@/lib/ticket-views';
import { parseListState, serializeListState, type ListStateOptions } from '@/lib/list-state';
import { toSavedSearchBody, viewFromSavedSearch } from '@/services/savedTicketViews';

const view = (over: Partial<typeof DEFAULT_VIEW> = {}) => ({ ...DEFAULT_VIEW, ...over });

describe('ticket list query', () => {
  it('sends nothing but sort and paging for the default view', () => {
    expect(ticketListParams(view())).toEqual({ sort: 'updated_at', dir: 'desc', page: '1', limit: '25' });
  });

  it('translates every filter to the server parameters', () => {
    const p = ticketListParams(
      view({ q: ' vpn ', status: ['open', 'waiting'], priority: ['high'], category: 'Network', assignee: 'me', updated: '7d', created: '30d', overdue: true, slaBreached: true, sort: 'priority', dir: 'asc', size: 50, page: 3 }),
      { include: ['stats'], timeZone: 'Europe/Berlin' },
    );
    expect(p).toEqual({
      q: 'vpn', status: 'open,waiting', priority: 'high', category: 'Network', assignee: 'me', updated_within: '7d', created_within: '30d',
      overdue: 'true', sla_breached: 'true', sort: 'priority', dir: 'asc', page: '3', limit: '50', include: 'stats',
    });
  });

  it('sends the time zone only where the server needs it (today, custom dates)', () => {
    expect(ticketFilterParams(view({ created: 'today' }), { timeZone: 'Asia/Tokyo' })).toEqual({ created_within: 'today', tz: 'Asia/Tokyo' });
    expect(ticketFilterParams(view({ created: 'custom', createdFrom: '2026-03-01', createdTo: '2026-03-31' }), { timeZone: 'Asia/Tokyo' }))
      .toEqual({ created_from: '2026-03-01', created_to: '2026-03-31', tz: 'Asia/Tokyo' });
    expect(ticketFilterParams(view({ created: '7d' }))).toEqual({ created_within: '7d' });
  });

  it('leaves paging out of the "current filter" used for export and select all', () => {
    const p = ticketFilterParams(view({ status: ['closed'], page: 4, size: 100 }));
    expect(p).toEqual({ status: 'closed' });
  });
});

describe('ticket view state in the URL', () => {
  const options: ListStateOptions = {
    filters: Object.fromEntries(['status', 'priority', 'category', 'assignee', 'updated', 'created', 'from', 'to', 'overdue', 'sla'].map((n) => [n, {}])),
    sorts: ['id', 'title', 'status', 'priority', 'assignee_name', 'category', 'created_at', 'updated_at', 'due_date'],
    defaultSort: 'updated_at',
    defaultDir: 'desc',
    sizes: [10, 25, 50, 100],
    defaultSize: 25,
  };

  it('reads an old link (before the list moved to the server) into the same view', () => {
    const url = 'status=open,waiting&priority=high&assignee=unassigned&updated=7d&created=custom&from=2026-01-01&sort=priority&dir=asc&size=50&page=2&q=vpn';
    const v = parseView(serializeListState(parseListState(url, options), options));
    expect(v).toEqual(parseView(url));
    expect(v).toMatchObject({ status: ['open', 'waiting'], assignee: 'unassigned', created: 'custom', createdFrom: '2026-01-01', sort: 'priority', dir: 'asc', size: 50, page: 2, q: 'vpn' });
  });

  it('round-trips the new filters', () => {
    const v = view({ overdue: true, slaBreached: true });
    expect(serializeView(v).toString()).toBe('overdue=1&sla=breached');
    expect(parseView(serializeView(v))).toMatchObject({ overdue: true, slaBreached: true });
    expect(parseView('overdue=yes&sla=1')).toMatchObject({ overdue: false, slaBreached: false });
  });
});

describe('saved filters keep their stored shape', () => {
  it('loads a saved filter written before overdue / SLA existed', () => {
    const v = viewFromSavedSearch({
      query: 'vpn',
      filters: { status: ['open'], priority: ['high', 'critical'], category: ['Network'], unassigned: true, updated: '30d' },
      sort: [{ field: 'priority', direction: 'desc' }],
    });
    expect(v).toMatchObject({ q: 'vpn', status: ['open'], priority: ['high', 'critical'], category: 'Network', assignee: 'unassigned', updated: '30d', overdue: false, slaBreached: false, sort: 'priority', dir: 'desc' });
  });

  it('stores the new filters next to the old keys and reads them back', () => {
    const body = toSavedSearchBody(view({ status: ['open'], overdue: true, slaBreached: true }));
    expect(body.filters).toEqual({ status: ['open'], overdue: true, slaBreached: true });
    expect(viewFromSavedSearch(body)).toMatchObject({ status: ['open'], overdue: true, slaBreached: true });
  });
});
