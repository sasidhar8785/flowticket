/**
 * Saved ticket views on top of the search service's saved searches (/api/search/saved*).
 *
 * A saved view stores the ticket list filters as
 *   query   -> free text
 *   filters -> { status[], priority[], category[], assignee?, unassigned?, updated?, created?, from?, to?, overdue?, slaBreached? }
 *   sort    -> [{ field, direction }]
 * which is also the shape of the demo data, so views saved elsewhere open here too.
 */
import { apiClient } from '@/lib/api-client';
import { DEFAULT_VIEW, type TicketViewState } from '@/lib/ticket-views';
import { isTicketStatus, TICKET_PRIORITIES } from '@/lib/ticket-meta';

export interface SavedTicketView {
  id: string;
  name: string;
  description: string | null;
  /** Shared with the team (public flag) */
  isPublic: boolean;
  /** The caller's default view for the ticket list */
  isDefault: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  view: TicketViewState;
}

interface SavedSearchRow {
  id: string;
  name: string;
  description?: string | null;
  entityType: string;
  query?: string;
  filters?: unknown;
  sort?: unknown;
  isPublic: boolean;
  isDefault?: boolean;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []);

/** Stored search -> list view. Unknown or malformed parts are ignored. */
export function viewFromSavedSearch(row: Pick<SavedSearchRow, 'query' | 'filters' | 'sort'>): TicketViewState {
  const f = (row.filters && typeof row.filters === 'object' && !Array.isArray(row.filters) ? row.filters : {}) as Record<string, unknown>;
  const sortEntry = Array.isArray(row.sort) ? (row.sort[0] as { field?: string; direction?: string } | undefined) : undefined;
  const assignee = f.unassigned ? 'unassigned' : typeof f.assignee === 'string' ? f.assignee : '';
  const created = ['today', '7d', '30d', 'custom'].includes(String(f.created)) ? (f.created as TicketViewState['created']) : '';
  const updated = ['1d', '7d', '30d'].includes(String(f.updated)) ? (f.updated as TicketViewState['updated']) : '';
  return {
    ...DEFAULT_VIEW,
    q: String(row.query ?? '').slice(0, 200),
    status: asList(f.status).filter(isTicketStatus),
    priority: asList(f.priority).filter((p) => (TICKET_PRIORITIES as readonly string[]).includes(p)),
    category: asList(f.category)[0] ?? '',
    assignee,
    updated,
    created,
    createdFrom: created === 'custom' ? String(f.from ?? '') : '',
    createdTo: created === 'custom' ? String(f.to ?? '') : '',
    overdue: f.overdue === true,
    slaBreached: f.slaBreached === true,
    sort: sortEntry?.field && ['id', 'title', 'status', 'priority', 'assignee_name', 'category', 'created_at', 'updated_at', 'due_date'].includes(sortEntry.field) ? sortEntry.field : DEFAULT_VIEW.sort,
    dir: sortEntry?.direction === 'asc' ? 'asc' : 'desc',
  };
}

/** List view -> the stored parts of a saved search. */
export function toSavedSearchBody(view: TicketViewState) {
  const filters: Record<string, unknown> = {};
  if (view.status.length) filters.status = view.status;
  if (view.priority.length) filters.priority = view.priority;
  if (view.category) filters.category = [view.category];
  if (view.assignee === 'unassigned') filters.unassigned = true;
  else if (view.assignee) filters.assignee = view.assignee;
  if (view.updated) filters.updated = view.updated;
  if (view.overdue) filters.overdue = true;
  if (view.slaBreached) filters.slaBreached = true;
  if (view.created) {
    filters.created = view.created;
    if (view.created === 'custom') {
      if (view.createdFrom) filters.from = view.createdFrom;
      if (view.createdTo) filters.to = view.createdTo;
    }
  }
  return { query: view.q.trim(), filters, sort: [{ field: view.sort, direction: view.dir }] };
}

const toSaved = (row: SavedSearchRow): SavedTicketView => ({
  id: row.id,
  name: row.name,
  description: row.description ?? null,
  isPublic: !!row.isPublic,
  isDefault: !!row.isDefault,
  createdBy: row.createdBy ?? null,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  view: viewFromSavedSearch(row),
});

const rowsOf = (payload: unknown): SavedSearchRow[] => {
  const searches = (payload as { searches?: SavedSearchRow[] } | undefined)?.searches;
  return Array.isArray(searches) ? searches : [];
};

export const savedTicketViews = {
  /** The caller's own views plus the ones shared by the team (staff only; customers get a 403-free own list). */
  async list(includeTeam: boolean): Promise<SavedTicketView[]> {
    const requests = [apiClient.request('/api/search/saved?entityType=tickets')];
    if (includeTeam) requests.push(apiClient.request('/api/search/saved?entityType=tickets&public=true'));
    const results = await Promise.all(requests);
    const byId = new Map<string, SavedTicketView>();
    results.flatMap(rowsOf).forEach((row) => byId.set(row.id, toSaved(row)));
    return [...byId.values()];
  },

  async save(input: { name: string; description?: string; view: TicketViewState; isPublic: boolean; makeDefault?: boolean }): Promise<SavedTicketView> {
    const created = (await apiClient.request('/api/search/saved', {
      method: 'POST',
      body: JSON.stringify({
        name: input.name.trim(),
        description: input.description?.trim() || undefined,
        entityType: 'tickets',
        isPublic: input.isPublic,
        ...toSavedSearchBody(input.view),
      }),
    })) as SavedSearchRow;
    if (input.makeDefault) await this.setDefault(created.id);
    return toSaved({ ...created, isDefault: !!input.makeDefault });
  },

  async setShared(id: string, isPublic: boolean): Promise<void> {
    await apiClient.request(`/api/search/saved/${id}`, { method: 'PUT', body: JSON.stringify({ isPublic }) });
  },

  /** `null` clears the default. */
  async setDefault(id: string | null): Promise<void> {
    await apiClient.request('/api/search/saved/default', { method: 'PUT', body: JSON.stringify({ id, entityType: 'tickets' }) });
  },

  async remove(id: string): Promise<void> {
    await apiClient.request(`/api/search/saved/${id}`, { method: 'DELETE' });
  },

  /** The caller's default view for the ticket list, or null. Never throws: a missing default must not block the list. */
  async loadDefault(includeTeam: boolean): Promise<SavedTicketView | null> {
    try {
      return (await this.list(includeTeam)).find((v) => v.isDefault) ?? null;
    } catch {
      return null;
    }
  },
};
