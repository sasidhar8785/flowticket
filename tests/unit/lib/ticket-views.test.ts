import { describe, it, expect } from 'vitest';
import {
  CUSTOMER_QUICK_VIEWS, DEFAULT_VIEW, STAFF_QUICK_VIEWS, applyQuickView, applyTicketView, countActiveFilters, hasViewParams,
  lastViewKey, loadLastView, matchQuickView, mergeViewIntoParams, parseView, saveLastView, serializeView,
} from '@/lib/ticket-views';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const t = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: `Ticket ${id}`, description: '', status: 'open', priority: 'medium', category: 'General',
  assigned_to: null, updated_at: daysAgo(1), created_at: daysAgo(10), ...over,
});

describe('view <-> URL', () => {
  it('round-trips a view and omits defaults', () => {
    const view = { ...DEFAULT_VIEW, q: 'printer', status: ['open', 'waiting'], priority: ['high'], assignee: 'me', sort: 'priority', dir: 'asc' as const, size: 50, page: 3 };
    const query = serializeView(view).toString();
    expect(query).toBe('q=printer&status=open%2Cwaiting&priority=high&assignee=me&sort=priority&dir=asc&size=50&page=3');
    expect(parseView(query)).toEqual(view);
    expect(serializeView(DEFAULT_VIEW).toString()).toBe('');
    expect(parseView('')).toEqual(DEFAULT_VIEW);
  });

  it('drops invalid values from hand-edited links', () => {
    const parsed = parseView('status=open,bogus,on_hold&priority=urgent,low&sort=password&dir=sideways&size=7&page=-2&updated=forever');
    expect(parsed.status).toEqual(['open']);
    expect(parsed.priority).toEqual(['low']);
    expect(parsed.sort).toBe(DEFAULT_VIEW.sort);
    expect(parsed.dir).toBe('desc');
    expect(parsed.size).toBe(25);
    expect(parsed.page).toBe(1);
    expect(parsed.updated).toBe('');
  });

  it('keeps unrelated query parameters when merging', () => {
    const merged = mergeViewIntoParams(new URLSearchParams('utm=abc&status=closed&page=4'), { ...DEFAULT_VIEW, status: ['open'] });
    expect(merged.get('utm')).toBe('abc');
    expect(merged.get('status')).toBe('open');
    expect(merged.has('page')).toBe(false);
    expect(hasViewParams(new URLSearchParams('utm=abc'))).toBe(false);
    expect(hasViewParams(new URLSearchParams('q=x'))).toBe(true);
  });
});

describe('quick views', () => {
  it('offers My tickets, My open, Urgent, Unassigned, Open, Overdue and Recently updated to staff', () => {
    expect(STAFF_QUICK_VIEWS.map((q) => q.label)).toEqual(['My tickets', 'My open', 'Urgent', 'Unassigned', 'Open', 'Overdue', 'Recently updated']);
  });

  it('applies and recognises a quick view, keeping sort and page size', () => {
    const current = { ...DEFAULT_VIEW, q: 'old', priority: ['low'], size: 100, sort: 'title', dir: 'asc' as const, page: 5 };
    const mine = STAFF_QUICK_VIEWS.find((q) => q.id === 'my-open')!;
    const next = applyQuickView(current, mine);
    expect(next).toMatchObject({ assignee: 'me', status: ['open', 'in_progress', 'waiting'], q: '', priority: [], size: 100, sort: 'title', dir: 'asc', page: 1 });
    expect(matchQuickView(next, STAFF_QUICK_VIEWS)?.id).toBe('my-open');
    expect(matchQuickView({ ...next, priority: ['high'] }, STAFF_QUICK_VIEWS)).toBeNull();
    expect(matchQuickView(DEFAULT_VIEW, STAFF_QUICK_VIEWS)).toBeNull();
    expect(applyQuickView(current, STAFF_QUICK_VIEWS.find((q) => q.id === 'recent')!)).toMatchObject({ updated: '7d', sort: 'updated_at', dir: 'desc' });
  });

  it('customers get their own short list', () => {
    expect(CUSTOMER_QUICK_VIEWS.map((q) => q.label)).toEqual(['Open', 'Resolved', 'Recently updated']);
    expect(CUSTOMER_QUICK_VIEWS.every((q) => !q.view.assignee)).toBe(true);
  });

  it('counts active filters', () => {
    expect(countActiveFilters(DEFAULT_VIEW)).toBe(0);
    expect(countActiveFilters({ ...DEFAULT_VIEW, q: 'x', status: ['open'], assignee: 'me', sort: 'title' })).toBe(3);
  });
});

describe('applyTicketView', () => {
  const tickets = [
    t('A', { assigned_to: 'me-id', status: 'open', updated_at: daysAgo(1) }),
    t('B', { assigned_to: null, status: 'waiting', updated_at: daysAgo(3) }),
    t('C', { assigned_to: 'other', status: 'resolved', updated_at: daysAgo(20), priority: 'critical' }),
    t('D', { assigned_to: null, status: 'closed', updated_at: daysAgo(40), title: 'Printer jam', requester_email: 'ann@example.test' }),
    t('E', { assigned_to: 'me-id', status: 'in_progress', updated_at: daysAgo(0.5), priority: 'high' }),
  ];
  const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);
  const run = (over: Record<string, unknown>) => applyTicketView(tickets, { ...DEFAULT_VIEW, ...over }, { userId: 'me-id', now: NOW });

  it('My open = assigned to me and still open, newest update first', () => {
    expect(ids(run({ assignee: 'me', status: ['open', 'in_progress', 'waiting'] }))).toEqual(['E', 'A']);
  });

  it('Unassigned only returns tickets without an assignee', () => {
    expect(ids(run({ assignee: 'unassigned', status: ['open', 'in_progress', 'waiting'] }))).toEqual(['B']);
    expect(ids(run({ assignee: 'unassigned' })).sort()).toEqual(['B', 'D']);
  });

  it('All open spans open, in progress and waiting', () => {
    expect(ids(run({ status: ['open', 'in_progress', 'waiting'] })).sort()).toEqual(['A', 'B', 'E']);
  });

  it('Recently updated keeps the last 7 days, newest first', () => {
    expect(ids(run({ updated: '7d' }))).toEqual(['E', 'A', 'B']);
  });

  it('filters by a specific assignee, priority and text (id, title, requester)', () => {
    expect(ids(run({ assignee: 'other' }))).toEqual(['C']);
    expect(ids(run({ priority: ['critical', 'high'] })).sort()).toEqual(['C', 'E']);
    expect(ids(run({ q: 'printer' }))).toEqual(['D']);
    expect(ids(run({ q: 'ANN@example' }))).toEqual(['D']);
    expect(ids(run({ q: 'ticket c' }))).toEqual(['C']);
  });

  it('"me" matches nothing when the user is unknown instead of everything', () => {
    expect(applyTicketView(tickets, { ...DEFAULT_VIEW, assignee: 'me' }, {})).toEqual([]);
  });

  it('sorts by priority rank and status order, stably, in both directions', () => {
    expect(ids(run({ sort: 'priority', dir: 'desc' }))).toEqual(['C', 'E', 'A', 'B', 'D']);
    expect(ids(run({ sort: 'priority', dir: 'asc' }))[0]).toBe('A');
    expect(ids(run({ sort: 'status', dir: 'asc' }))).toEqual(['A', 'E', 'B', 'C', 'D']);
    expect(ids(run({ sort: 'title', dir: 'asc' }))[0]).toBe('D'); // "Printer jam" sorts before "Ticket ..."
  });

  it('does not mutate its input', () => {
    const copy = [...tickets];
    run({ sort: 'priority' });
    expect(tickets).toEqual(copy);
  });
});

describe('last view memory', () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, v); },
      removeItem: (k: string) => { data.delete(k); },
      data,
    };
  };

  it('remembers filters, sort and size but not the page', () => {
    const storage = memory();
    const key = lastViewKey('u1', 't1');
    saveLastView(storage, key, { ...DEFAULT_VIEW, status: ['open'], sort: 'priority', size: 50, page: 4 });
    expect(loadLastView(storage, key)).toEqual({ ...DEFAULT_VIEW, status: ['open'], sort: 'priority', size: 50, page: 1 });
  });

  it('forgets the view when it is back to the defaults and is keyed per user and tenant', () => {
    const storage = memory();
    saveLastView(storage, lastViewKey('u1', 't1'), { ...DEFAULT_VIEW, q: 'x' });
    saveLastView(storage, lastViewKey('u1', 't1'), DEFAULT_VIEW);
    expect(storage.data.size).toBe(0);
    expect(lastViewKey('u1', 't1')).not.toBe(lastViewKey('u2', 't1'));
    expect(lastViewKey('u1', 't1')).not.toBe(lastViewKey('u1', 't2'));
  });

  it('survives missing, broken or throwing storage', () => {
    expect(loadLastView(undefined, 'k')).toBeNull();
    const broken = { getItem: () => '{not json', setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
    expect(loadLastView(broken, 'k')).toBeNull();
    expect(() => saveLastView(broken, 'k', { ...DEFAULT_VIEW, q: 'x' })).not.toThrow();
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => {}, removeItem: () => {} };
    expect(loadLastView(throwing, 'k')).toBeNull();
  });

  it('sanitises a tampered stored view', () => {
    const storage = memory();
    storage.setItem('k', JSON.stringify('status=open,drop_table&size=99999'));
    expect(loadLastView(storage, 'k')).toMatchObject({ status: ['open'], size: 25 });
  });
});

describe('created date filter', () => {
  const tickets = [
    { id: 'a', created_at: '2026-12-02T10:00:00Z', status: 'open' },
    { id: 'b', created_at: '2026-11-28T10:00:00Z', status: 'open' },
    { id: 'c', created_at: '2026-10-15T10:00:00Z', status: 'open' },
    { id: 'd', status: 'open' },
  ];
  const now = Date.parse('2026-12-02T12:00:00Z');
  const base = { ...DEFAULT_VIEW };

  it('round-trips through the URL and drops invalid values', () => {
    const view = parseView('created=custom&from=2026-11-01&to=2026-11-30');
    expect(view).toMatchObject({ created: 'custom', createdFrom: '2026-11-01', createdTo: '2026-11-30' });
    expect(serializeView(view).toString()).toBe('created=custom&from=2026-11-01&to=2026-11-30');
    expect(parseView('created=custom&from=banana').created).toBe('');
    expect(parseView('created=yesterday').created).toBe('');
    expect(parseView('created=7d&from=2026-01-01')).toMatchObject({ created: '7d', createdFrom: '' });
  });

  it('filters today, 7 and 30 days and custom ranges (tickets without a date never match)', () => {
    const ids = (view: object) => applyTicketView(tickets, { ...base, ...view }, { now }).map((t) => t.id).sort();
    expect(ids({ created: 'today' })).toEqual(['a']);
    expect(ids({ created: '7d' })).toEqual(['a', 'b']);
    expect(ids({ created: '30d' })).toEqual(['a', 'b']);
    expect(ids({ created: 'custom', createdFrom: '2026-10-01', createdTo: '2026-11-30' })).toEqual(['b', 'c']);
    expect(ids({ created: 'custom', createdFrom: '2026-11-29' })).toEqual(['a']);
    expect(ids({})).toEqual(['a', 'b', 'c', 'd']);
  });

  it('counts as an active filter and carries the HEAD quick filters', () => {
    expect(countActiveFilters({ ...base, created: '7d' })).toBe(1);
    expect(STAFF_QUICK_VIEWS.map((q) => q.id)).toEqual(expect.arrayContaining(['my-tickets', 'urgent', 'all-open']));
    expect(matchQuickView({ ...base, priority: ['high', 'critical'] }, STAFF_QUICK_VIEWS)?.id).toBe('urgent');
  });
});
