import { describe, expect, it } from 'vitest';
import {
  countActiveFilters, defaultListState, mergeListState, pageWindow, parseListState, rangeLabel, serializeListState,
} from './list-state';

const options = {
  filters: { status: { allowed: ['active', 'inactive'] as const }, role: {} },
  sorts: ['name', 'created_at'],
  defaultSort: 'created_at',
  defaultDir: 'desc' as const,
  defaultSize: 25,
};

describe('list state in the URL', () => {
  it('reads defaults from an empty query', () => {
    expect(parseListState('', options)).toEqual({ q: '', filters: { status: '', role: '' }, sort: 'created_at', dir: 'desc', size: 25, page: 1 });
  });

  it('drops unknown values instead of failing', () => {
    const state = parseListState('status=bogus&sort=password&size=9999&page=-3&dir=sideways&role=agent', options);
    expect(state.filters).toEqual({ status: '', role: 'agent' });
    expect(state.sort).toBe('created_at');
    expect(state.size).toBe(25);
    expect(state.page).toBe(1);
    expect(state.dir).toBe('desc');
  });

  it('round-trips and writes only non-default values', () => {
    const state = { ...defaultListState(options), q: ' printer ', filters: { status: 'active', role: '' }, sort: 'name', dir: 'asc' as const, size: 50, page: 3 };
    const params = serializeListState(state, options);
    expect(params.toString()).toBe('q=printer&status=active&sort=name&dir=asc&size=50&page=3');
    expect(parseListState(params, options)).toEqual({ ...state, q: 'printer' });
    expect(serializeListState(defaultListState(options), options).toString()).toBe('');
  });

  it('supports a prefix so several lists can share one page', () => {
    const prefixed = { ...options, prefix: 'ci' };
    const params = serializeListState({ ...defaultListState(prefixed), q: 'db', page: 2 }, prefixed);
    expect(params.toString()).toBe('ci_q=db&ci_page=2');
    expect(parseListState('q=db&ci_q=web', prefixed).q).toBe('web');
  });

  it('keeps unrelated parameters when merging', () => {
    const merged = mergeListState(new URLSearchParams('tab=items&q=old&page=4'), { ...defaultListState(options), q: 'new' }, options);
    expect(merged.get('tab')).toBe('items');
    expect(merged.get('q')).toBe('new');
    expect(merged.has('page')).toBe(false);
  });

  it('counts active filters including the search', () => {
    expect(countActiveFilters(defaultListState(options), options)).toBe(0);
    expect(countActiveFilters({ ...defaultListState(options), q: 'x', filters: { status: 'active', role: '' } }, options)).toBe(2);
  });
});

describe('range label and page window', () => {
  it('formats the visible range', () => {
    expect(rangeLabel(1, 25, 312)).toBe('1–25 of 312');
    expect(rangeLabel(13, 25, 312)).toBe('301–312 of 312');
    expect(rangeLabel(1, 25, 0, 'users')).toBe('0 users');
    expect(rangeLabel(1, 25, 1500)).toBe('1–25 of 1,500');
  });

  it('keeps the window inside the page range', () => {
    expect(pageWindow(1, 20)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(10, 20)).toEqual([8, 9, 10, 11, 12]);
    expect(pageWindow(20, 20)).toEqual([16, 17, 18, 19, 20]);
    expect(pageWindow(1, 2)).toEqual([1, 2]);
  });
});
