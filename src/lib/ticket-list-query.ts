/**
 * The ticket list view (see ticket-views) as the query of GET /api/tickets. Filtering, sorting and paging happen on the
 * server; this only translates names and drops what is empty.
 */
import type { TicketViewState } from '@/lib/ticket-views';
import { resolveTimeZone } from '@/lib/datetime';

export interface TicketQueryOptions {
  /** Time zone used for "today" and plain dates (default: the user's preference) */
  timeZone?: string;
  /** Extras the server computes for the whole filtered set */
  include?: Array<'stats' | 'ids' | 'categories'>;
}

/** Filter parameters only (no paging / sort): what "the current filter" means for export and select-all. */
export function ticketFilterParams(view: TicketViewState, options: TicketQueryOptions = {}): Record<string, string> {
  const params: Record<string, string> = {};
  if (view.q.trim()) params.q = view.q.trim();
  if (view.status.length) params.status = view.status.join(',');
  if (view.priority.length) params.priority = view.priority.join(',');
  if (view.category) params.category = view.category;
  if (view.assignee) params.assignee = view.assignee;
  if (view.updated) params.updated_within = view.updated;
  if (view.created === 'custom') {
    if (view.createdFrom) params.created_from = view.createdFrom;
    if (view.createdTo) params.created_to = view.createdTo;
  } else if (view.created) {
    params.created_within = view.created;
  }
  if (view.overdue) params.overdue = 'true';
  if (view.slaBreached) params.sla_breached = 'true';
  if (view.created === 'today' || view.created === 'custom') params.tz = options.timeZone ?? resolveTimeZone();
  return params;
}

/** Filter, sort and page of a view as query parameters. */
export function ticketListParams(view: TicketViewState, options: TicketQueryOptions = {}): Record<string, string> {
  return {
    ...ticketFilterParams(view, options),
    sort: view.sort,
    dir: view.dir,
    page: String(view.page),
    limit: String(view.size),
    ...(options.include?.length ? { include: options.include.join(',') } : {}),
  };
}
