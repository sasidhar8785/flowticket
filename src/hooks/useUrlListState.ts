import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import {
  countActiveFilters,
  defaultListState,
  mergeListState,
  parseListState,
  type ListState,
  type ListStateOptions,
} from '@/lib/list-state';

/**
 * URL-backed list state (see lib/list-state). Any change except a page change returns to page 1; changes replace
 * the history entry so typing in the search box does not flood the back button.
 */
export function useUrlListState(options: ListStateOptions) {
  const [searchParams, setSearchParams] = useSearchParams();
  // options are constants at the call site; the serialized form keeps the memo stable if an inline object is passed
  const optionsKey = JSON.stringify(options);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useMemo(() => options, [optionsKey]);
  const state = useMemo(() => parseListState(searchParams, stable), [searchParams, stable]);

  const replace = useCallback((next: ListState) => {
    setSearchParams((current) => mergeListState(current, next, stable), { replace: true });
  }, [setSearchParams, stable]);

  const update = useCallback((changes: Partial<Omit<ListState, 'filters'>> & { filters?: Record<string, string> }) => {
    const current = parseListState(searchParams, stable);
    replace({
      ...current,
      ...changes,
      filters: { ...current.filters, ...(changes.filters ?? {}) },
      page: changes.page ?? 1,
    });
  }, [searchParams, stable, replace]);

  const setFilter = useCallback((name: string, value: string) => update({ filters: { [name]: value } }), [update]);
  const setPage = useCallback((page: number) => update({ page }), [update]);
  const setSize = useCallback((size: number) => update({ size }), [update]);
  const setQuery = useCallback((q: string) => update({ q }), [update]);
  const setSort = useCallback((sort: string, dir?: 'asc' | 'desc') => {
    const current = parseListState(searchParams, stable);
    replace({ ...current, sort, dir: dir ?? (current.sort === sort && current.dir === 'asc' ? 'desc' : 'asc'), page: 1 });
  }, [searchParams, stable, replace]);
  /** Clears the search and every filter; sort and page size stay. */
  const clearFilters = useCallback(() => {
    const current = parseListState(searchParams, stable);
    replace({ ...defaultListState(stable), sort: current.sort, dir: current.dir, size: current.size });
  }, [searchParams, stable, replace]);

  return {
    state,
    activeCount: countActiveFilters(state, stable),
    update, setFilter, setPage, setSize, setQuery, setSort, clearFilters,
  };
}
