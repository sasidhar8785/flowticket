import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useTickets } from "@/contexts/TicketContext";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { TicketService, type TicketFilters } from "@/services/ticketService";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ImportExportButtons } from '@/components/data-import/ImportExportButtons';
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  PlusCircle,
  MoreHorizontal,
  Eye,
  Edit,
  Trash2,
  Download,
  RefreshCw,
  Clock,
  User,
  Tag,
  AlertTriangle,
  CheckCircle2,
  Circle,
  Pause,
  XCircle,
  TrendingUp,
  BarChart3,
  Grid3X3,
  List,
  Hourglass,
  Mail,
} from "lucide-react";
import { BulkOperationsPanel, BulkOperation } from "@/components/tickets/BulkOperationsPanel";
import { ColumnManager, ColumnConfig, SortConfig } from "@/components/tickets/ColumnManager";
import { TicketFilterBar } from "@/components/tickets/TicketFilterBar";
import { ListEmptyState, ListPagination, SortableHead } from "@/components/list";
import { useConfirm } from "@/components/common/ConfirmDialog";
import { useUrlListState } from "@/hooks/useUrlListState";
import { useTicketCategories, useTicketList, TICKET_LIST_KEY } from "@/hooks/useTicketList";
import { useScrollRestore } from "@/hooks/useScrollRestore";
import { parseListState, serializeListState, type ListStateOptions } from "@/lib/list-state";
import { ticketFilterParams, ticketListParams } from "@/lib/ticket-list-query";
import { savedTicketViews } from "@/services/savedTicketViews";
import { ConnectionStatus, LiveUserCount } from "@/components/notifications/UserActivityIndicator";
import { can, isCustomer, isStaff } from "@/lib/permissions";
import { TICKET_STATUS_STYLES, isTicketStatus, ticketPriorityLabel, ticketStatusLabel } from "@/lib/ticket-meta";
import {
  CUSTOMER_QUICK_VIEWS,
  DEFAULT_VIEW,
  PAGE_SIZES,
  SORTABLE_FIELDS,
  STAFF_QUICK_VIEWS,
  hasViewParams,
  lastViewKey,
  loadLastView,
  mergeViewIntoParams,
  parseView,
  saveLastView,
  serializeView,
  type TicketViewState,
} from "@/lib/ticket-views";
import { cn } from "@/lib/utils";

/** Filter names of the URL (same names as before the list moved to the server, so old links keep working). */
const LIST_OPTIONS: ListStateOptions = {
  filters: Object.fromEntries(['status', 'priority', 'category', 'assignee', 'updated', 'created', 'from', 'to', 'overdue', 'sla'].map((name) => [name, {}])),
  sorts: SORTABLE_FIELDS,
  defaultSort: DEFAULT_VIEW.sort,
  defaultDir: DEFAULT_VIEW.dir,
  sizes: PAGE_SIZES,
  defaultSize: DEFAULT_VIEW.size,
};

/** "Select all matching" acts on at most this many tickets (the server's cap for include=ids). */
const MAX_MATCHING = 5000;
/** The checkbox looks 16px; its touch area is 44px (HIG) */
const CHECKBOX_HIT_AREA = "relative after:absolute after:-inset-3.5 after:content-['']";
/** Tickets per bulk request (server limit) */
const BULK_CHUNK = 500;

interface TicketStats {
  total: number;
  open: number;
  inProgress: number;
  waiting: number;
  resolved: number;
  closed: number;
  cancelled: number;
  overdue: number;
  highPriority: number;
}

const safeStorage = (): Storage | undefined => {
  try { return window.localStorage; } catch { return undefined; }
};

const StatusBadge = ({ status, className }: { status: string; className?: string }) => (
  <Badge variant="outline" className={cn("border", isTicketStatus(status) ? TICKET_STATUS_STYLES[status] : "", className)}>
    {ticketStatusLabel(status)}
  </Badge>
);

const priorityVariant = (priority: string) =>
  priority === 'critical' ? 'destructive' : priority === 'high' ? 'default' : 'outline';

const EnterpriseTicketsList = () => {
  const { deleteTicket, users } = useTickets();
  const [ticketToDelete, setTicketToDelete] = useState<any | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const topRef = useRef<HTMLDivElement>(null);

  const customer = isCustomer(user);
  const staff = isStaff(user);
  const mayEdit = can(user, 'ticket.edit');
  const mayDelete = can(user, 'ticket.delete');
  const mayBulk = can(user, 'ticket.bulkUpdate');
  const mayExport = can(user, 'ticket.export');

  // ---------------------------------------------------------------------------------------------------------
  // View: the URL query is the source of truth (shareable, survives reload and the back button); the last view is
  // remembered per user. Filters, sort and page go to the server; this screen only holds the current page.
  // ---------------------------------------------------------------------------------------------------------
  const [searchParams, setSearchParams] = useSearchParams();
  const { state: listState, update: updateListState } = useUrlListState(LIST_OPTIONS);
  const view = useMemo(() => parseView(serializeListState(listState, LIST_OPTIONS)), [listState]);
  const storageKey = lastViewKey(user?.id, (user as { tenantId?: string } | null)?.tenantId);
  const [viewReady, setViewReady] = useState(false);
  const restoreStartedRef = useRef(false);
  const latestParamsRef = useRef(searchParams);
  latestParamsRef.current = searchParams;

  useEffect(() => {
    if (restoreStartedRef.current || !user) return;
    restoreStartedRef.current = true;
    // A link with a view wins; then the saved view the user marked as default; otherwise come back to where the
    // user left off.
    if (hasViewParams(searchParams)) { setViewReady(true); return; }
    void (async () => {
      const def = await savedTicketViews.loadDefault(isStaff(user));
      const current = latestParamsRef.current;
      if (!hasViewParams(current)) {
        const next = def ? { ...DEFAULT_VIEW, ...def.view } : loadLastView(safeStorage(), storageKey);
        if (next) setSearchParams(mergeViewIntoParams(current, next), { replace: true });
      }
      setViewReady(true);
    })();
  }, [user, storageKey, searchParams, setSearchParams]);

  useEffect(() => {
    if (!viewReady) return;
    saveLastView(safeStorage(), storageKey, view);
  }, [view, storageKey, viewReady]);

  const replaceView = useCallback((next: TicketViewState) => {
    const target = parseListState(serializeView(next), LIST_OPTIONS);
    updateListState({ q: target.q, filters: target.filters, sort: target.sort, dir: target.dir, size: target.size, page: target.page });
  }, [updateListState]);

  const updateView = useCallback((changes: Partial<TicketViewState>) => {
    // any change except a page change starts again at page 1
    replaceView({ ...view, ...changes, page: changes.page ?? 1 });
  }, [replaceView, view]);

  // ---------------------------------------------------------------------------------------------------------
  // Data: one page from the server, plus counts for the whole filtered set (staff)
  // ---------------------------------------------------------------------------------------------------------
  const listParams = useMemo(
    () => ticketListParams(view, { include: staff ? ['stats'] : [] }) as TicketFilters,
    [view, staff]
  );
  // "the current filter" (no paging): export and "select all matching"
  const filterParams = useMemo(
    () => ({ ...ticketFilterParams(view), sort: view.sort, dir: view.dir }) as TicketFilters,
    [view]
  );
  const list = useTicketList(listParams, viewReady);
  const categoriesQuery = useTicketCategories();
  const rows = useMemo<any[]>(() => list.data?.tickets ?? [], [list.data]);
  const total = list.data?.pagination.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / view.size));
  const stale = list.isPlaceholderData; // the previous page stays visible while the next one loads
  const refresh = useCallback(() => { void queryClient.invalidateQueries({ queryKey: [TICKET_LIST_KEY] }); }, [queryClient]);

  // A link to a page that no longer exists (tickets were deleted, filter narrowed) lands on the last page
  useEffect(() => {
    if (list.data && !stale && total > 0 && view.page > totalPages) replaceView({ ...view, page: totalPages });
  }, [list.data, stale, total, totalPages, view, replaceView]);

  useScrollRestore(topRef, `ticketlist.scroll:${location.search}`, Boolean(list.data) && !stale);

  const categories = useMemo(
    () => [...new Set([...(categoriesQuery.data ?? []), ...(view.category ? [view.category] : [])])].sort(),
    [categoriesQuery.data, view.category]
  );
  const assignees = useMemo(
    () => (users || [])
      .filter((u) => u.is_active !== false && isStaff(u.role))
      .map((u) => ({ id: u.id, name: u.name || u.email }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    [users]
  );

  // ---------------------------------------------------------------------------------------------------------
  // View states
  // ---------------------------------------------------------------------------------------------------------
  // Phones start in the card layout (a table with many columns only scrolls sideways there); the toggle still switches.
  const [viewMode, setViewMode] = useState<'list' | 'grid'>(() => (typeof window !== 'undefined' && window.innerWidth < 768 ? 'grid' : 'list'));
  // Selection rule: it applies to the tickets of the current page and is cleared when the page, filters or sort change;
  // "Select all N matching" (staff, up to 5,000) extends it to every page, resolved on the server when an action runs.
  const [selectedTickets, setSelectedTickets] = useState<string[]>([]);
  const [allMatching, setAllMatching] = useState(false);
  const [bulkLoading, setBulkLoading] = useState(false);
  const queryKey = JSON.stringify(listParams);
  useEffect(() => { setSelectedTickets([]); setAllMatching(false); }, [queryKey]);

  const pageIds = useMemo(() => rows.map((t) => t.id as string), [rows]);
  const allOnPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedTickets.includes(id));
  const selectedCount = allMatching ? total : selectedTickets.length;
  const isSelected = (id: string) => allMatching || selectedTickets.includes(id);

  // Column management (customers do not get the internal columns)
  const [columnConfigs, setColumnConfigs] = useState<ColumnConfig[]>([
    { id: 'id', field: 'id', label: 'ID', visible: true, sortable: true, width: 80 },
    { id: 'title', field: 'title', label: 'Title', visible: true, sortable: true, width: 200 },
    { id: 'status', field: 'status', label: 'Status', visible: true, sortable: true, width: 120 },
    { id: 'priority', field: 'priority', label: 'Priority', visible: true, sortable: true, width: 100 },
    { id: 'assignee_name', field: 'assignee_name', label: 'Assignee', visible: true, sortable: true, width: 150 },
    { id: 'category', field: 'category', label: 'Category', visible: true, sortable: true, width: 120 },
    { id: 'created_at', field: 'created_at', label: 'Created', visible: true, sortable: true, width: 120 },
    { id: 'updated_at', field: 'updated_at', label: 'Updated', visible: true, sortable: true, width: 120 },
    { id: 'due_date', field: 'due_date', label: 'Due date', visible: false, sortable: true, width: 120 },
    { id: 'tags', field: 'tags', label: 'Tags', visible: false, sortable: false, width: 150 },
  ]);
  const visibleColumns = columnConfigs.filter((col) => col.visible && (staff || !['assignee_name', 'due_date', 'tags'].includes(col.field)));

  const sortConfigs: SortConfig[] = [{ field: view.sort, direction: view.dir }];
  const handleSortChange = (updated: SortConfig[]) => {
    const first = updated[0];
    if (first && (SORTABLE_FIELDS as readonly string[]).includes(first.field)) updateView({ sort: first.field, dir: first.direction });
  };
  const handleSort = (field: string) => {
    if (view.sort === field) updateView({ dir: view.dir === 'asc' ? 'desc' : 'asc' });
    else updateView({ sort: field, dir: 'asc' });
  };

  // Bulk operations (staff only; the server enforces the same rule)
  const handleBulkAction = async (operation: BulkOperation, params?: any) => {
    if (selectedCount === 0) {
      toast({
        title: "No tickets selected",
        description: "Select tickets first, then choose an action.",
        variant: "destructive",
      });
      return;
    }
    if (operation.id === 'delete' && !mayDelete) return;

    // Everything on every page: say what will happen first (the count is the server's, the ids are read right now)
    if (allMatching || operation.id === 'delete') {
      const count = selectedCount;
      const ok = await confirm({
        title: operation.id === 'delete'
          ? `Delete ${count} ${count === 1 ? 'ticket' : 'tickets'}?`
          : `Apply "${operation.label}" to ${count.toLocaleString('en-US')} tickets?`,
        description: operation.id === 'delete'
          ? "The tickets and their comments are permanently deleted. This can't be undone."
          : allMatching ? 'This changes every ticket that matches the current filters, including the ones on other pages.' : undefined,
        confirmLabel: operation.id === 'delete' ? 'Delete tickets' : 'Apply',
        destructive: operation.id === 'delete',
      });
      if (!ok) return;
    }

    setBulkLoading(true);
    let done = 0;
    let ids = selectedTickets;
    try {
      if (allMatching) {
        const matching = await TicketService.getMatchingTicketIds(filterParams);
        if (matching.truncated) throw new Error(`More than ${MAX_MATCHING.toLocaleString('en-US')} tickets match. Narrow the filters and try again.`);
        ids = matching.ids;
        if (ids.length === 0) throw new Error('No ticket matches the filters any more.');
      }

      // the server takes at most 500 tickets per request
      const inChunks = async (run: (batch: string[]) => Promise<unknown>) => {
        for (let i = 0; i < ids.length; i += BULK_CHUNK) {
          const batch = ids.slice(i, i + BULK_CHUNK);
          await run(batch);
          done += batch.length;
        }
      };

      switch (operation.id) {
        case 'set-status-open':
          await inChunks((b) => TicketService.bulkUpdateStatus(b, 'open'));
          break;
        case 'set-status-progress':
        case 'set-status-in-progress':
          await inChunks((b) => TicketService.bulkUpdateStatus(b, 'in_progress'));
          break;
        case 'set-status-resolved':
          await inChunks((b) => TicketService.bulkUpdateStatus(b, 'resolved'));
          break;
        case 'set-status-closed':
          await inChunks((b) => TicketService.bulkUpdateStatus(b, 'closed'));
          break;
        case 'set-priority-low':
          await inChunks((b) => TicketService.bulkUpdatePriority(b, 'low'));
          break;
        case 'set-priority-medium':
          await inChunks((b) => TicketService.bulkUpdatePriority(b, 'medium'));
          break;
        case 'set-priority-high':
          await inChunks((b) => TicketService.bulkUpdatePriority(b, 'high'));
          break;
        case 'set-priority-critical':
          await inChunks((b) => TicketService.bulkUpdatePriority(b, 'critical'));
          break;
        case 'assign-to-me': {
          const currentUserId = user?.id;
          if (currentUserId) {
            await inChunks((b) => TicketService.bulkAssignTickets(b, currentUserId));
          }
          break;
        }
        case 'assign-to-user': {
          // the prompt takes an e-mail address, a name or an id: find that team member
          const needle = String(params?.userId ?? params?.assigneeId ?? '').trim().toLowerCase();
          const person = (users || []).find((u) => u.id.toLowerCase() === needle || u.email?.toLowerCase() === needle || u.name?.toLowerCase() === needle);
          if (!person) throw new Error(`No team member matches "${needle}". Use their e-mail address or full name.`);
          await inChunks((b) => TicketService.bulkAssignTickets(b, person.id));
          break;
        }
        case 'add-tags':
          if (!params?.tags?.length) throw new Error('Enter at least one tag.');
          await inChunks((b) => TicketService.bulkUpdateTickets(b, { add_tags: params.tags } as never));
          break;
        case 'archive':
          // there is no separate "archived" state: archiving closes the tickets and tags them so they are easy to find again
          await inChunks((b) => TicketService.bulkUpdateTickets(b, { status: 'closed', add_tags: ['archived'] } as never));
          break;
        case 'duplicate': {
          const MAX_COPIES = 50;
          if (ids.length > MAX_COPIES) throw new Error(`Duplicate up to ${MAX_COPIES} tickets at a time. You selected ${ids.length.toLocaleString('en-US')}.`);
          for (const id of ids) {
            const original = await TicketService.getTicket(id);
            const copy = await TicketService.createTicket({
              title: `Copy of ${original.title}`.slice(0, 255),
              description: original.description || '(no description)',
              category: original.category,
              priority: original.priority,
            });
            // creating a ticket does not take tags, so they are added to the copy right after
            const tags = (original as { tags?: string[] }).tags;
            if (copy?.id && Array.isArray(tags) && tags.length > 0) {
              await TicketService.bulkUpdateTickets([copy.id], { add_tags: tags } as never);
            }
            done += 1;
          }
          break;
        }
        case 'unassign':
          await inChunks((b) => TicketService.bulkUpdateTickets(b, { assignee_id: null }));
          break;
        case 'add-comment':
          if (params?.comment) {
            await inChunks((b) => TicketService.bulkAddComment(b, params.comment));
          }
          break;
        case 'delete':
          await inChunks((b) => TicketService.bulkDeleteTickets(b));
          break;
        case 'export':
          if (allMatching) await TicketService.exportMatchingTickets(filterParams);
          else await TicketService.bulkExportTickets(ids);
          break;
        default:
          return;
      }

      toast({
        title: "Done",
        description: `Applied to ${ids.length} ${ids.length === 1 ? 'ticket' : 'tickets'}.`,
      });

      setSelectedTickets([]);
      setAllMatching(false);
      refresh();
    } catch (error) {
      console.error('Bulk operation failed:', error);
      toast({
        title: "Couldn't apply that to the selected tickets",
        description: `${done > 0 ? `${done} of ${ids.length} were changed before it stopped. ` : ''}${(error as Error)?.message || "Something went wrong. Try again."}`,
        variant: "destructive",
      });
      if (done > 0) refresh();
    } finally {
      setBulkLoading(false);
    }
  };

  // Export: the selected tickets when some are selected, otherwise everything the current filter matches (all pages)
  const [exporting, setExporting] = useState(false);
  const handleExportTickets = async () => {
    setExporting(true);
    try {
      if (selectedTickets.length > 0 && !allMatching) await TicketService.bulkExportTickets(selectedTickets);
      else await TicketService.exportMatchingTickets(filterParams);
    } catch (error) {
      toast({ title: "Couldn't export the tickets", description: (error as Error)?.message || 'Try again.', variant: 'destructive' });
    } finally {
      setExporting(false);
    }
  };

  const handleSelectAll = () => {
    setAllMatching(false);
    setSelectedTickets(allOnPageSelected ? [] : pageIds);
  };

  const handleTicketSelect = (ticketId: string) => {
    if (allMatching) {
      // leaving "all matching": keep this page selected except the ticket that was unticked
      setAllMatching(false);
      setSelectedTickets(pageIds.filter((id) => id !== ticketId));
      return;
    }
    setSelectedTickets(prev => prev.includes(ticketId) ? prev.filter(id => id !== ticketId) : [...prev, ticketId]);
  };

  // Counts of the whole filtered set (not just this page), computed by the server
  const stats: TicketStats = useMemo(() => {
    const s = list.data?.stats;
    return {
      total: s?.total ?? total,
      open: s?.byStatus.open ?? 0,
      inProgress: s?.byStatus.in_progress ?? 0,
      waiting: s?.byStatus.waiting ?? 0,
      resolved: s?.byStatus.resolved ?? 0,
      closed: s?.byStatus.closed ?? 0,
      cancelled: s?.byStatus.cancelled ?? 0,
      overdue: s?.overdue ?? 0,
      highPriority: s?.highPriority ?? 0,
    };
  }, [list.data?.stats, total]);

  // Only the very first load replaces the page; later loads keep the filters, open menus and scroll position
  if (!list.data && (list.isPending || !viewReady)) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <RefreshCw className="h-8 w-8 animate-spin mx-auto mb-4" aria-hidden="true" />
          <p role="status">Loading tickets…</p>
        </div>
      </div>
    );
  }

  if (!list.data && list.isError) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <div className="max-w-md text-center" role="alert">
          <AlertTriangle className="mx-auto mb-4 h-8 w-8 text-destructive" aria-hidden="true" />
          <h2 className="text-lg font-semibold">Couldn't load the tickets</h2>
          <p className="mt-1 text-muted-foreground">{list.error instanceof Error ? list.error.message : 'Something went wrong.'}</p>
          <Button className="mt-4 h-11" onClick={() => list.refetch()}>Try again</Button>
        </div>
      </div>
    );
  }

  const statCards = [
    { label: 'Total', value: stats.total, icon: <BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" /> },
    { label: 'Open', value: stats.open, icon: <Circle className="h-4 w-4 text-orange-500" aria-hidden="true" /> },
    { label: 'In progress', value: stats.inProgress, icon: <Pause className="h-4 w-4 text-blue-500" aria-hidden="true" /> },
    { label: 'Waiting', value: stats.waiting, icon: <Hourglass className="h-4 w-4 text-purple-500" aria-hidden="true" /> },
    { label: 'Resolved', value: stats.resolved, icon: <CheckCircle2 className="h-4 w-4 text-green-500" aria-hidden="true" /> },
    { label: 'Closed', value: stats.closed, icon: <XCircle className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> },
    { label: 'Cancelled', value: stats.cancelled, icon: <XCircle className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> },
    { label: 'Overdue', value: stats.overdue, icon: <AlertTriangle className="h-4 w-4 text-red-500" aria-hidden="true" /> },
    { label: 'High priority', value: stats.highPriority, icon: <TrendingUp className="h-4 w-4 text-purple-500" aria-hidden="true" /> },
  ];

  const viaEmail = (ticket: any) => ticket.source === 'email' || Boolean(ticket.requester_email);

  const rowActions = (ticket: any, stop = false) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-11 w-11"
          aria-label={`Actions for ${ticket.title}`}
          onClick={stop ? (e) => e.stopPropagation() : undefined}
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Actions</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => navigate(`/tickets/${ticket.id}`)}>
          <Eye className="h-4 w-4 mr-2" />
          View
        </DropdownMenuItem>
        {mayEdit && (
          <DropdownMenuItem onClick={() => navigate(`/tickets/${ticket.id}/edit`)}>
            <Edit className="h-4 w-4 mr-2" />
            Edit
          </DropdownMenuItem>
        )}
        {mayDelete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setTicketToDelete(ticket)}>
              <Trash2 className="h-4 w-4 mr-2" />
              Delete
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const hasFilters = JSON.stringify({ ...view, sort: '', dir: '', size: 0, page: 1 }) !== JSON.stringify({ ...DEFAULT_VIEW, sort: '', dir: '', size: 0, page: 1 });
  const resetView = () => replaceView({ ...DEFAULT_VIEW, sort: view.sort, dir: view.dir, size: view.size });

  return (
    <div className="space-y-6" ref={topRef}>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">{customer ? 'My tickets' : 'Tickets'}</h1>
          <p className="text-muted-foreground">
            {customer ? 'Follow the requests you have opened' : 'Find, filter and update tickets'}
          </p>
        </div>
        <div className="flex items-center gap-4">
          {staff && <ConnectionStatus />}
          {staff && <LiveUserCount />}
          <Button className="h-11" onClick={() => navigate('/tickets/new')}>
            <PlusCircle className="h-4 w-4 mr-2" aria-hidden="true" />
            New ticket
          </Button>
        </div>
      </div>

      {/* Stats (staff): one compact strip so the tickets themselves stay near the top. Counts cover every ticket the filters match. */}
      {staff && (
        <Card>
          <CardContent className="p-3 sm:p-4">
            <dl className={cn("flex flex-wrap gap-x-6 gap-y-3 transition-opacity", stale && "opacity-60")} aria-label={hasFilters ? 'Counts for the tickets matching the filters' : 'Ticket counts'}>
              {statCards.map((card) => (
                <div key={card.label} className="flex min-w-[5.5rem] items-center gap-2">
                  {card.icon}
                  <div>
                    <dt className="text-xs text-muted-foreground">{card.label}</dt>
                    <dd className="text-lg font-semibold leading-tight">{card.value.toLocaleString('en-US')}</dd>
                  </div>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-4 sm:p-6">
          <div className="flex flex-col lg:flex-row gap-4">
            <div className="min-w-0 flex-1">
              <TicketFilterBar
                view={view}
                onChange={updateView}
                onReplace={replaceView}
                quickViews={customer ? CUSTOMER_QUICK_VIEWS : STAFF_QUICK_VIEWS}
                categories={categories}
                assignees={assignees}
                showAssignee={staff}
                resultCount={total}
              />
            </div>

            <div className="flex flex-wrap items-start gap-2">
              <div className="flex rounded-lg border p-0.5">
                <Button
                  variant={viewMode === 'list' ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-11 w-11 p-0"
                  onClick={() => setViewMode('list')}
                  aria-label="List view"
                  aria-pressed={viewMode === 'list'}
                >
                  <List className="h-4 w-4" />
                </Button>
                <Button
                  variant={viewMode === 'grid' ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-11 w-11 p-0"
                  onClick={() => setViewMode('grid')}
                  aria-label="Grid view"
                  aria-pressed={viewMode === 'grid'}
                >
                  <Grid3X3 className="h-4 w-4" />
                </Button>
              </div>

              <ColumnManager
                columns={columnConfigs}
                onColumnsChange={setColumnConfigs}
                sortConfig={sortConfigs}
                onSortChange={handleSortChange}
              />

              <Button variant="outline" size="sm" className="h-11 w-11 p-0" onClick={() => list.refetch()} aria-label="Refresh tickets" disabled={list.isFetching}>
                <RefreshCw className={cn("h-4 w-4", list.isFetching && "animate-spin")} />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* The list could not be refreshed: the tickets below are the last ones loaded */}
      {list.isError && list.data && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <span>Couldn't refresh the tickets. What you see may be out of date.</span>
          <Button variant="outline" className="h-11" onClick={() => list.refetch()}>Try again</Button>
        </div>
      )}

      {/* Bulk operations (staff) */}
      {mayBulk && selectedCount > 0 && (
        <BulkOperationsPanel
          // stays in view while you scroll the list, and scrolls inside itself on a small screen
          className="sticky bottom-3 z-20 max-h-[60vh] overflow-y-auto bg-card shadow-xl"
          selectedCount={selectedCount}
          onBulkAction={handleBulkAction}
          onClearSelection={() => { setSelectedTickets([]); setAllMatching(false); }}
          canDelete={mayDelete}
          disabled={bulkLoading}
        />
      )}

      {/* Tickets */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>
              {customer ? 'Your tickets' : 'Tickets'} ({total.toLocaleString('en-US')})
              {selectedCount > 0 && (
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  ({selectedCount.toLocaleString('en-US')} selected)
                </span>
              )}
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <ImportExportButtons entityId="tickets" exportLabel="Export all" onImported={refresh} />
              {mayExport && (
                <Button variant="outline" className="h-11" onClick={handleExportTickets} disabled={exporting || total === 0}>
                  <Download className="h-4 w-4 mr-2" aria-hidden="true" />
                  {exporting ? 'Exporting…' : selectedTickets.length > 0 && !allMatching ? 'Export selected' : 'Export results'}
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent aria-busy={list.isFetching}>
          {/* Selecting a whole page offers the rest of the matches (stated plainly: it acts on every page) */}
          {mayBulk && allOnPageSelected && total > rows.length && (
            <div role="status" className="mb-3 flex flex-wrap items-center justify-center gap-2 rounded-md bg-muted px-3 py-2 text-sm">
              {allMatching ? (
                <>
                  <span>All {total.toLocaleString('en-US')} tickets matching these filters are selected.</span>
                  <Button variant="ghost" className="h-11" onClick={() => { setAllMatching(false); setSelectedTickets(pageIds); }}>Select only this page</Button>
                </>
              ) : total <= MAX_MATCHING ? (
                <>
                  <span>All {rows.length} tickets on this page are selected.</span>
                  <Button variant="ghost" className="h-11" onClick={() => setAllMatching(true)}>Select all {total.toLocaleString('en-US')} matching tickets</Button>
                </>
              ) : (
                <span>All {rows.length} tickets on this page are selected. More than {MAX_MATCHING.toLocaleString('en-US')} tickets match; narrow the filters to act on all of them at once.</span>
              )}
            </div>
          )}

          {rows.length === 0 ? (
            <ListEmptyState
              filtered={hasFilters}
              onClear={resetView}
              noun="tickets"
              title={customer ? "You haven't opened a ticket yet" : 'No tickets yet'}
              hint={customer ? 'Open a ticket and the support team will get back to you.' : 'Create a ticket to start tracking work.'}
              action={<Button className="h-11" onClick={() => navigate('/tickets/new')}>New ticket</Button>}
            />
          ) : viewMode === 'list' ? (
            <div className={cn("rounded-md border transition-opacity", stale && "opacity-60")}>
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow>
                    {mayBulk && (
                      <TableHead className="w-12 px-3">
                        <Checkbox
                          className={CHECKBOX_HIT_AREA}
                          aria-label="Select all tickets on this page"
                          checked={allMatching || allOnPageSelected}
                          onCheckedChange={handleSelectAll}
                        />
                      </TableHead>
                    )}
                    {visibleColumns.map(column => column.sortable ? (
                      <SortableHead
                        key={column.id}
                        label={column.label}
                        field={column.field}
                        sort={view.sort}
                        dir={view.dir}
                        onSort={handleSort}
                        className={column.field === 'id' ? 'px-2' : 'px-3'}
                      />
                    ) : (
                      <TableHead key={column.id} className="px-3"><span className="font-medium">{column.label}</span></TableHead>
                    ))}
                    <TableHead className="w-12 p-3"><span className="sr-only">Actions</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((ticket: any) => (
                    <TableRow key={ticket.id} data-state={isSelected(ticket.id) ? 'selected' : undefined}>
                      {mayBulk && (
                        <TableCell className="w-12 px-3 py-3">
                          <Checkbox
                          className={CHECKBOX_HIT_AREA}
                            aria-label={`Select ${ticket.title}`}
                            checked={isSelected(ticket.id)}
                            onCheckedChange={() => handleTicketSelect(ticket.id)}
                          />
                        </TableCell>
                      )}
                      {visibleColumns.map(column => (
                        <TableCell key={column.id} className={`${column.field === 'id' ? 'px-2 py-3' : 'px-3 py-3'}`}>
                          {column.field === 'status' ? (
                            <StatusBadge status={ticket.status} />
                          ) : column.field === 'priority' ? (
                            <Badge variant={priorityVariant(ticket.priority)}>{ticketPriorityLabel(ticket.priority)}</Badge>
                          ) : column.field === 'created_at' || column.field === 'updated_at' ? (
                            <span className="text-sm text-muted-foreground">
                              {ticket[column.field] ? new Date(ticket[column.field]).toLocaleDateString() : '-'}
                            </span>
                          ) : column.field === 'due_date' ? (
                            <span className="text-sm text-muted-foreground">
                              {ticket.due_date ? new Date(ticket.due_date).toLocaleDateString() : '-'}
                            </span>
                          ) : column.field === 'title' ? (
                            <div>
                              <button
                                type="button"
                                className="min-h-[44px] text-left text-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                                onClick={() => navigate(`/tickets/${ticket.id}`)}
                              >
                                {ticket.title}
                              </button>
                              {staff && viaEmail(ticket) && (
                                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                                  <Mail className="h-3 w-3" aria-hidden="true" />
                                  <span className="truncate">{ticket.requester_name || ticket.requester_email || 'Email'} · via email</span>
                                </p>
                              )}
                            </div>
                          ) : column.field === 'id' ? (
                            <span className="whitespace-nowrap text-xs font-mono text-muted-foreground">
                              {(ticket[column.field] as string) || '-'}
                            </span>
                          ) : column.field === 'assignee_name' ? (
                            <span className="text-sm">{ticket.assignee_name || <span className="text-muted-foreground">Unassigned</span>}</span>
                          ) : column.field === 'tags' ? (
                            <span className="text-sm">{Array.isArray(ticket.tags) && ticket.tags.length ? ticket.tags.join(', ') : '-'}</span>
                          ) : (
                            <span className="text-sm">
                              {(ticket[column.field] as string) || '-'}
                            </span>
                          )}
                        </TableCell>
                      ))}
                      <TableCell className="p-3">{rowActions(ticket)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className={cn("grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 transition-opacity", stale && "opacity-60")}>
              {rows.map((ticket: any) => (
                <Card key={ticket.id} className="hover:shadow-md transition-all duration-200">
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between mb-3">
                      {mayBulk ? (
                        <Checkbox
                          className={CHECKBOX_HIT_AREA}
                          aria-label={`Select ${ticket.title}`}
                          checked={isSelected(ticket.id)}
                          onCheckedChange={() => handleTicketSelect(ticket.id)}
                        />
                      ) : <span />}
                      {rowActions(ticket, true)}
                    </div>

                    <button
                      type="button"
                      onClick={() => navigate(`/tickets/${ticket.id}`)}
                      className="block w-full text-left"
                    >
                      <h3 className="font-medium text-sm mb-3 line-clamp-2 leading-relaxed" title={ticket.title}>
                        {ticket.title}
                      </h3>

                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <StatusBadge status={ticket.status} className="text-xs flex-shrink-0" />
                          <Badge variant={priorityVariant(ticket.priority)} className="text-xs flex-shrink-0">
                            {ticketPriorityLabel(ticket.priority)}
                          </Badge>
                        </div>

                        {staff && ticket.assignee_name && (
                          <div className="flex items-center text-xs text-muted-foreground truncate">
                            <User className="h-3 w-3 mr-1 flex-shrink-0" aria-hidden="true" />
                            <span className="truncate">{ticket.assignee_name}</span>
                          </div>
                        )}

                        {staff && viaEmail(ticket) && (
                          <div className="flex items-center text-xs text-muted-foreground truncate">
                            <Mail className="h-3 w-3 mr-1 flex-shrink-0" aria-hidden="true" />
                            <span className="truncate">{ticket.requester_name || ticket.requester_email || 'Email'} · via email</span>
                          </div>
                        )}

                        <div className="flex items-center text-xs text-muted-foreground">
                          <Clock className="h-3 w-3 mr-1 flex-shrink-0" aria-hidden="true" />
                          <span>{ticket.created_at ? new Date(ticket.created_at).toLocaleDateString() : '-'}</span>
                        </div>

                        {ticket.category && (
                          <div className="flex items-center text-xs text-muted-foreground truncate">
                            <Tag className="h-3 w-3 mr-1 flex-shrink-0" aria-hidden="true" />
                            <span className="truncate">{ticket.category}</span>
                          </div>
                        )}
                      </div>
                    </button>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          <ListPagination
            className="mt-4"
            page={view.page}
            size={view.size}
            total={total}
            noun="tickets"
            sizes={PAGE_SIZES}
            onPageChange={(page) => updateView({ page })}
            onSizeChange={(size) => updateView({ size })}
          />
        </CardContent>
      </Card>

      {confirmDialog}

      <AlertDialog open={!!ticketToDelete} onOpenChange={(open) => { if (!open && !deleting) setTicketToDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this ticket?</AlertDialogTitle>
            <AlertDialogDescription>
              "{ticketToDelete?.title}" and its comments will be permanently deleted. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleting}
              onClick={async (e) => {
                e.preventDefault();
                if (!ticketToDelete) return;
                setDeleting(true);
                try {
                  await deleteTicket(ticketToDelete.id);
                  setSelectedTickets(prev => prev.filter(id => id !== ticketToDelete.id));
                  toast({ title: "Ticket deleted" });
                  setTicketToDelete(null);
                  refresh();
                } catch (error) {
                  toast({
                    title: "Couldn't delete the ticket",
                    description: "Something went wrong. Try again.",
                    variant: "destructive",
                  });
                } finally {
                  setDeleting(false);
                }
              }}
            >
              {deleting ? 'Deleting…' : 'Delete ticket'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default EnterpriseTicketsList;
