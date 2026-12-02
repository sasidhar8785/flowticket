/**
 * "Saved views" of the ticket list: filters, sort, page size and page live in the URL query (so a view can be
 * shared as a link) and the last view is remembered in localStorage.
 *
 *   ?q=printer&status=open,waiting&priority=high&assignee=me&sort=updated_at&dir=desc&size=50&page=2
 *
 * Only values that differ from the defaults are written. Unknown / invalid values are dropped when reading, so a
 * hand-edited or stale link never breaks the page.
 */
import { OPEN_TICKET_STATUSES, TICKET_PRIORITIES, TICKET_STATUSES, isTicketStatus } from '@/lib/ticket-meta';
import { resolveTimeZone } from '@/lib/datetime';

export interface TicketViewState {
  /** free text: title, description, id, requester */
  q: string;
  status: string[];
  priority: string[];
  category: string;
  /** '' = anyone, 'me', 'unassigned' or a user id */
  assignee: string;
  /** '' = any time, otherwise the ticket was updated within this window */
  updated: '' | '1d' | '7d' | '30d';
  /** '' = any time; 'today' / '7d' / '30d' = created within that window; 'custom' = createdFrom..createdTo (inclusive) */
  created: '' | 'today' | '7d' | '30d' | 'custom';
  /** YYYY-MM-DD (user's time zone), only used with created = 'custom'; either end may be empty */
  createdFrom: string;
  createdTo: string;
  /** Only tickets past their due date that are still open */
  overdue: boolean;
  /** Only tickets that missed an SLA target (staff) */
  slaBreached: boolean;
  sort: string;
  dir: 'asc' | 'desc';
  size: number;
  page: number;
}

export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const SORTABLE_FIELDS = ['id', 'title', 'status', 'priority', 'assignee_name', 'category', 'created_at', 'updated_at', 'due_date'] as const;
export const UPDATED_WINDOWS: Record<string, number> = { '1d': 1, '7d': 7, '30d': 30 };
export const CREATED_WINDOWS: Record<string, number> = { '7d': 7, '30d': 30 };
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_VIEW: TicketViewState = {
  q: '', status: [], priority: [], category: '', assignee: '', updated: '', created: '', createdFrom: '', createdTo: '', overdue: false, slaBreached: false, sort: 'updated_at', dir: 'desc', size: 25, page: 1,
};

/** Query parameters that make up a view (anything else in the URL is left alone). */
export const VIEW_PARAMS = ['q', 'status', 'priority', 'category', 'assignee', 'updated', 'created', 'from', 'to', 'overdue', 'sla', 'sort', 'dir', 'size', 'page'] as const;

const list = (value: string | null): string[] =>
  (value ?? '').split(',').map((v) => v.trim()).filter(Boolean);

export function parseView(input: URLSearchParams | string): TicketViewState {
  const params = typeof input === 'string' ? new URLSearchParams(input) : input;
  const size = parseInt(params.get('size') ?? '', 10);
  const page = parseInt(params.get('page') ?? '', 10);
  const sort = params.get('sort') ?? '';
  const updated = params.get('updated') ?? '';
  const created = params.get('created') ?? '';
  const createdKind = (['today', '7d', '30d', 'custom'].includes(created) ? created : '') as TicketViewState['created'];
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const fromKey = DATE_KEY_RE.test(from) ? from : '';
  const toKey = DATE_KEY_RE.test(to) ? to : '';
  return {
    q: (params.get('q') ?? '').slice(0, 200),
    status: [...new Set(list(params.get('status')).filter(isTicketStatus))],
    priority: [...new Set(list(params.get('priority')).filter((p) => (TICKET_PRIORITIES as readonly string[]).includes(p)))],
    category: (params.get('category') ?? '').slice(0, 100),
    assignee: (params.get('assignee') ?? '').slice(0, 64),
    updated: (updated in UPDATED_WINDOWS ? updated : '') as TicketViewState['updated'],
    created: createdKind === 'custom' && !fromKey && !toKey ? '' : createdKind,
    createdFrom: createdKind === 'custom' ? fromKey : '',
    createdTo: createdKind === 'custom' ? toKey : '',
    overdue: params.get('overdue') === '1',
    slaBreached: params.get('sla') === 'breached',
    sort: (SORTABLE_FIELDS as readonly string[]).includes(sort) ? sort : DEFAULT_VIEW.sort,
    dir: params.get('dir') === 'asc' ? 'asc' : 'desc',
    size: (PAGE_SIZES as readonly number[]).includes(size) ? size : DEFAULT_VIEW.size,
    page: Number.isFinite(page) && page > 0 ? page : 1,
  };
}

export function serializeView(view: TicketViewState): URLSearchParams {
  const params = new URLSearchParams();
  if (view.q.trim()) params.set('q', view.q.trim());
  if (view.status.length) params.set('status', view.status.join(','));
  if (view.priority.length) params.set('priority', view.priority.join(','));
  if (view.category) params.set('category', view.category);
  if (view.assignee) params.set('assignee', view.assignee);
  if (view.updated) params.set('updated', view.updated);
  if (view.created) {
    params.set('created', view.created);
    if (view.created === 'custom') {
      if (view.createdFrom) params.set('from', view.createdFrom);
      if (view.createdTo) params.set('to', view.createdTo);
    }
  }
  if (view.overdue) params.set('overdue', '1');
  if (view.slaBreached) params.set('sla', 'breached');
  if (view.sort !== DEFAULT_VIEW.sort) params.set('sort', view.sort);
  if (view.dir !== DEFAULT_VIEW.dir) params.set('dir', view.dir);
  if (view.size !== DEFAULT_VIEW.size) params.set('size', String(view.size));
  if (view.page > 1) params.set('page', String(view.page));
  return params;
}

/** True when the URL carries at least one view parameter. */
export const hasViewParams = (params: URLSearchParams): boolean => VIEW_PARAMS.some((key) => params.has(key));

/** Replaces the view parameters of `params` with `view`, keeping every other parameter. */
export function mergeViewIntoParams(params: URLSearchParams, view: TicketViewState): URLSearchParams {
  const next = new URLSearchParams(params);
  VIEW_PARAMS.forEach((key) => next.delete(key));
  serializeView(view).forEach((value, key) => next.set(key, value));
  return next;
}

// ---------------------------------------------------------------------------------------------------------------
// Quick views
// ---------------------------------------------------------------------------------------------------------------

export interface QuickView {
  id: string;
  label: string;
  description: string;
  /** The filters of this view; sort / size are kept from the current view except where the view sets them */
  view: Partial<TicketViewState>;
}

const openStatuses = [...OPEN_TICKET_STATUSES] as string[];

export const STAFF_QUICK_VIEWS: QuickView[] = [
  { id: 'my-tickets', label: 'My tickets', description: 'Every ticket assigned to you', view: { assignee: 'me' } },
  { id: 'my-open', label: 'My open', description: 'Open tickets assigned to you', view: { assignee: 'me', status: openStatuses } },
  { id: 'urgent', label: 'Urgent', description: 'High and critical priority tickets', view: { priority: ['high', 'critical'] } },
  { id: 'unassigned', label: 'Unassigned', description: 'Open tickets nobody owns yet', view: { assignee: 'unassigned', status: openStatuses } },
  { id: 'all-open', label: 'Open', description: 'Everything that still needs work', view: { status: openStatuses } },
  { id: 'overdue', label: 'Overdue', description: 'Open tickets past their due date', view: { overdue: true } },
  { id: 'recent', label: 'Recently updated', description: 'Tickets with activity in the last 7 days', view: { updated: '7d', sort: 'updated_at', dir: 'desc' } },
];

export const CUSTOMER_QUICK_VIEWS: QuickView[] = [
  { id: 'all-open', label: 'Open', description: 'Your tickets that are still being handled', view: { status: openStatuses } },
  { id: 'done', label: 'Resolved', description: 'Resolved, closed or cancelled tickets', view: { status: ['resolved', 'closed', 'cancelled'] } },
  { id: 'recent', label: 'Recently updated', description: 'Tickets with activity in the last 7 days', view: { updated: '7d', sort: 'updated_at', dir: 'desc' } },
];

/** The filters a quick view controls; used to decide which quick view (if any) the current view equals. */
const FILTER_KEYS: Array<keyof TicketViewState> = ['status', 'priority', 'category', 'assignee', 'updated', 'created', 'createdFrom', 'createdTo', 'overdue', 'slaBreached', 'q'];

const sameList = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** True when two views filter on exactly the same things (sort, page size and page are ignored). */
export function sameFilters(a: TicketViewState, b: TicketViewState): boolean {
  return FILTER_KEYS.every((key) => {
    const x = a[key];
    const y = b[key];
    return Array.isArray(x) && Array.isArray(y) ? sameList(x, y) : x === y;
  });
}

export function matchQuickView(view: TicketViewState, quickViews: QuickView[]): QuickView | null {
  for (const quick of quickViews) {
    const expected: TicketViewState = { ...DEFAULT_VIEW, ...quick.view };
    const same = FILTER_KEYS.every((key) => {
      const a = view[key];
      const b = expected[key];
      return Array.isArray(a) && Array.isArray(b) ? sameList(a, b) : a === b;
    });
    if (same) return quick;
  }
  return null;
}

/** Applies a quick view: its filters replace the current filters, sort / page size stay unless the view sets them. */
export function applyQuickView(current: TicketViewState, quick: QuickView): TicketViewState {
  return { ...current, ...DEFAULT_VIEW, sort: current.sort, dir: current.dir, size: current.size, ...quick.view, page: 1 };
}

export const countActiveFilters = (view: TicketViewState): number =>
  (view.q.trim() ? 1 : 0) + (view.status.length ? 1 : 0) + (view.priority.length ? 1 : 0) + (view.category ? 1 : 0) +
  (view.assignee ? 1 : 0) + (view.updated ? 1 : 0) + (view.created ? 1 : 0) + (view.overdue ? 1 : 0) + (view.slaBreached ? 1 : 0);

// ---------------------------------------------------------------------------------------------------------------
// Filtering and sorting loaded tickets
// ---------------------------------------------------------------------------------------------------------------

export interface ViewTicket {
  id: string;
  title?: string;
  description?: string;
  status?: string;
  priority?: string;
  category?: string;
  assigned_to?: string | null;
  assignee_id?: string | null;
  assignee_name?: string | null;
  created_by_name?: string | null;
  requester_email?: string | null;
  requester_name?: string | null;
  updated_at?: string;
  updatedAt?: string;
  created_at?: string;
  createdAt?: string;
  due_date?: string | null;
  dueDate?: string | null;
  [key: string]: unknown;
}

const PRIORITY_RANK: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };
const STATUS_RANK: Record<string, number> = Object.fromEntries(TICKET_STATUSES.map((s, i) => [s, i]));

const assigneeIdOf = (t: ViewTicket) => (t.assigned_to ?? t.assignee_id ?? null) || null;
const updatedOf = (t: ViewTicket) => t.updated_at ?? t.updatedAt;
const sortValue = (t: ViewTicket, field: string): string | number => {
  switch (field) {
    case 'updated_at': return new Date(updatedOf(t) ?? 0).getTime() || 0;
    case 'created_at': return new Date(t.created_at ?? t.createdAt ?? 0).getTime() || 0;
    case 'due_date': { const d = t.due_date ?? t.dueDate; return d ? new Date(d).getTime() || Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER; }
    case 'priority': return PRIORITY_RANK[String(t.priority)] ?? 0;
    case 'status': return STATUS_RANK[String(t.status)] ?? 99;
    default: return String(t[field] ?? '').toLowerCase();
  }
};

/** YYYY-MM-DD of an instant in the user's time zone (Profile > Preferences), so "today" means the user's today. */
export function dateKeyInZone(ms: number, timeZone: string = resolveTimeZone()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

export function applyTicketView<T extends ViewTicket>(tickets: T[], view: TicketViewState, ctx: { userId?: string | null; now?: number } = {}): T[] {
  const now = ctx.now ?? Date.now();
  const q = view.q.trim().toLowerCase();
  const todayKey = dateKeyInZone(now);
  const windowMs = view.updated ? UPDATED_WINDOWS[view.updated] * 24 * 60 * 60 * 1000 : 0;

  const filtered = tickets.filter((t) => {
    if (view.status.length && !view.status.includes(String(t.status))) return false;
    if (view.priority.length && !view.priority.includes(String(t.priority))) return false;
    if (view.category && t.category !== view.category) return false;
    if (view.assignee) {
      const assignee = assigneeIdOf(t);
      if (view.assignee === 'unassigned') { if (assignee) return false; }
      else if (view.assignee === 'me') { if (!ctx.userId || assignee !== ctx.userId) return false; }
      else if (assignee !== view.assignee) return false;
    }
    if (view.created) {
      const created = new Date(t.created_at ?? t.createdAt ?? 0).getTime();
      if (!created) return false;
      if (view.created === 'today') { if (dateKeyInZone(created) !== todayKey) return false; }
      else if (view.created === 'custom') {
        const key = dateKeyInZone(created);
        if (view.createdFrom && key < view.createdFrom) return false;
        if (view.createdTo && key > view.createdTo) return false;
      } else if (now - created > CREATED_WINDOWS[view.created] * 24 * 60 * 60 * 1000) return false;
    }
    if (view.overdue) {
      const due = new Date(t.due_date ?? t.dueDate ?? 0).getTime();
      if (!due || due >= now || ['closed', 'resolved', 'cancelled'].includes(String(t.status))) return false;
    }
    if (view.slaBreached && !t.sla_breached) return false;
    if (windowMs) {
      const updated = new Date(updatedOf(t) ?? 0).getTime();
      if (!updated || now - updated > windowMs) return false;
    }
    if (q) {
      const haystack = [t.id, t.title, t.description, t.requester_email, t.requester_name, t.created_by_name]
        .filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  const direction = view.dir === 'asc' ? 1 : -1;
  return filtered
    .map((ticket, index) => ({ ticket, index }))
    .sort((a, b) => {
      const av = sortValue(a.ticket, view.sort);
      const bv = sortValue(b.ticket, view.sort);
      if (av === bv) return a.index - b.index; // stable
      return (av > bv ? 1 : -1) * direction;
    })
    .map(({ ticket }) => ticket);
}

// ---------------------------------------------------------------------------------------------------------------
// Last view (localStorage)
// ---------------------------------------------------------------------------------------------------------------

export const lastViewKey = (userId: string | null | undefined, tenantId?: string | null): string =>
  `flowticket.ticketView.${tenantId || 'tenant'}.${userId || 'user'}`;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Reads the remembered view (page is never restored). Storage can be unavailable or hold junk: both mean "none". */
export function loadLastView(storage: StorageLike | undefined, key: string): TicketViewState | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const parsed = parseView(new URLSearchParams(String(JSON.parse(raw))));
    return { ...parsed, page: 1 };
  } catch {
    return null;
  }
}

export function saveLastView(storage: StorageLike | undefined, key: string, view: TicketViewState): void {
  try {
    const query = serializeView({ ...view, page: 1 }).toString();
    if (!query) storage?.removeItem(key);
    else storage?.setItem(key, JSON.stringify(query));
  } catch {
    /* private mode or quota: the view simply is not remembered */
  }
}
