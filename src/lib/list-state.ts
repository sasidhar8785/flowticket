/**
 * Shared "list view" state for every table/list screen: search text, a few filters, sort, page size and page.
 * It lives in the URL query (shareable, survives reload and the back button); only values that differ from the
 * defaults are written. Unknown or invalid values are dropped when reading so a stale or hand-edited link never
 * breaks the page.
 *
 *   ?q=printer&status=open&sort=updated_at&dir=asc&size=50&page=2
 *
 * `prefix` namespaces the parameters when a page holds several lists (tabs): `ci_q`, `ci_page`, ...
 */

export interface FilterSpec {
  /** Value meaning "no filter" (default ''). */
  default?: string;
  /** When set, any other value is dropped when reading. */
  allowed?: readonly string[];
}

export interface ListStateOptions {
  filters?: Record<string, FilterSpec>;
  sorts?: readonly string[];
  defaultSort?: string;
  defaultDir?: 'asc' | 'desc';
  sizes?: readonly number[];
  defaultSize?: number;
  prefix?: string;
}

export interface ListState {
  q: string;
  filters: Record<string, string>;
  sort: string;
  dir: 'asc' | 'desc';
  size: number;
  page: number;
}

export const DEFAULT_PAGE_SIZES = [10, 25, 50, 100] as const;

const key = (prefix: string | undefined, name: string) => (prefix ? `${prefix}_${name}` : name);

export function defaultListState(options: ListStateOptions): ListState {
  const filters: Record<string, string> = {};
  for (const [name, spec] of Object.entries(options.filters ?? {})) filters[name] = spec.default ?? '';
  return {
    q: '',
    filters,
    sort: options.defaultSort ?? '',
    dir: options.defaultDir ?? 'desc',
    size: options.defaultSize ?? 25,
    page: 1,
  };
}

export function parseListState(input: URLSearchParams | string, options: ListStateOptions): ListState {
  const params = typeof input === 'string' ? new URLSearchParams(input) : input;
  const base = defaultListState(options);
  const sizes = options.sizes ?? DEFAULT_PAGE_SIZES;
  const p = options.prefix;

  const filters: Record<string, string> = {};
  for (const [name, spec] of Object.entries(options.filters ?? {})) {
    const raw = (params.get(key(p, name)) ?? '').slice(0, 200);
    filters[name] = raw && (!spec.allowed || spec.allowed.includes(raw)) ? raw : spec.default ?? '';
  }

  const sort = params.get(key(p, 'sort')) ?? '';
  const size = parseInt(params.get(key(p, 'size')) ?? '', 10);
  const page = parseInt(params.get(key(p, 'page')) ?? '', 10);
  return {
    q: (params.get(key(p, 'q')) ?? '').slice(0, 200),
    filters,
    sort: options.sorts?.includes(sort) ? sort : base.sort,
    dir: params.get(key(p, 'dir')) === 'asc' ? 'asc' : params.get(key(p, 'dir')) === 'desc' ? 'desc' : base.dir,
    size: sizes.includes(size) ? size : base.size,
    page: Number.isFinite(page) && page > 0 ? page : 1,
  };
}

/** The URL parameters a list view owns (so they can be replaced without touching other parameters). */
export function listParamNames(options: ListStateOptions): string[] {
  return [...Object.keys(options.filters ?? {}), 'q', 'sort', 'dir', 'size', 'page'].map((n) => key(options.prefix, n));
}

export function serializeListState(state: ListState, options: ListStateOptions): URLSearchParams {
  const base = defaultListState(options);
  const params = new URLSearchParams();
  const p = options.prefix;
  if (state.q.trim()) params.set(key(p, 'q'), state.q.trim());
  for (const [name, spec] of Object.entries(options.filters ?? {})) {
    const value = state.filters[name] ?? '';
    if (value && value !== (spec.default ?? '')) params.set(key(p, name), value);
  }
  if (state.sort !== base.sort) params.set(key(p, 'sort'), state.sort);
  if (state.dir !== base.dir) params.set(key(p, 'dir'), state.dir);
  if (state.size !== base.size) params.set(key(p, 'size'), String(state.size));
  if (state.page > 1) params.set(key(p, 'page'), String(state.page));
  return params;
}

/** Replaces this list's parameters in `current` with `state`, keeping every other parameter (tab, id, ...). */
export function mergeListState(current: URLSearchParams, state: ListState, options: ListStateOptions): URLSearchParams {
  const next = new URLSearchParams(current);
  listParamNames(options).forEach((name) => next.delete(name));
  serializeListState(state, options).forEach((value, name) => next.set(name, value));
  return next;
}

/** Number of active filters, search included (sort and paging are not filters). */
export function countActiveFilters(state: ListState, options: ListStateOptions): number {
  let count = state.q.trim() ? 1 : 0;
  for (const [name, spec] of Object.entries(options.filters ?? {})) {
    if ((state.filters[name] ?? '') !== (spec.default ?? '')) count += 1;
  }
  return count;
}

/** "1–25 of 312"; "0 results" when empty. */
export function rangeLabel(page: number, size: number, total: number, noun = 'results'): string {
  if (total <= 0) return `0 ${noun}`;
  const from = Math.min((page - 1) * size + 1, total);
  const to = Math.min(page * size, total);
  return `${from}–${to} of ${total.toLocaleString('en-US')}`;
}

export const pageCount = (size: number, total: number) => Math.max(1, Math.ceil(Math.max(total, 0) / size));

/** Up to `width` consecutive page numbers around the current page. */
export function pageWindow(page: number, pages: number, width = 5): number[] {
  const count = Math.min(width, pages);
  const start = Math.max(1, Math.min(page - Math.floor(width / 2), pages - count + 1));
  return Array.from({ length: count }, (_, i) => start + i);
}

/** Values for a server list call: page / limit / offset plus sort. */
export const toOffset = (state: Pick<ListState, 'page' | 'size'>) => (state.page - 1) * state.size;
