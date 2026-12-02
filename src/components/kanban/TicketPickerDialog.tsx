import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Search } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { boardService, type Board, type PickerTicket } from '@/services/BoardService';
import { TICKET_STATUSES, ticketStatusLabel } from '@/lib/ticket-meta';
import { alsoOnLabel, assignSummary } from '@/components/kanban/board-helpers';

interface TicketPickerDialogProps {
  board: Board;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assignees: { id: string; name: string }[];
  /** Called after tickets were added so the board behind the dialog reloads. */
  onAdded: () => void;
}

const ACTIVE = 'open,in_progress,waiting';
const PAGE = 30;
const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/**
 * "Add existing tickets" for a board you fill by hand: search by ticket number or title, filter by status and assignee,
 * tick several and add them. Tickets already on this board are marked and cannot be picked; tickets that are on other
 * boards say so. A ticket is not copied: the board only points at it, and it lands in the column that shows its status.
 */
export function TicketPickerDialog({ board, open, onOpenChange, assignees, onAdded }: TicketPickerDialogProps) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState(ACTIVE);
  const [assignee, setAssignee] = useState('any');
  const [tickets, setTickets] = useState<PickerTicket[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Map<string, PickerTicket>>(new Map());
  const [adding, setAdding] = useState(false);
  const request = useRef(0);

  const load = useCallback(async (offset: number) => {
    const mine = ++request.current;
    if (offset === 0) { setLoading(true); setError(null); } else setLoadingMore(true);
    try {
      const result = await boardService.getTicketPicker(board.id, {
        q: query.trim(),
        status: status === 'any' ? '' : status,
        assignee: assignee === 'any' ? '' : assignee,
        limit: PAGE,
        offset,
      });
      if (mine !== request.current) return;
      setTickets((prev) => (offset === 0 ? result.tickets : [...prev, ...result.tickets]));
      setTotal(result.total);
      setHasMore(result.hasMore);
    } catch (e) {
      if (mine !== request.current) return;
      setError(errorText(e, "The tickets couldn't be loaded."));
    } finally {
      if (mine === request.current) { setLoading(false); setLoadingMore(false); }
    }
  }, [board.id, query, status, assignee]);

  // Reset when the dialog opens
  useEffect(() => {
    if (open) {
      setQuery('');
      setStatus(ACTIVE);
      setAssignee('any');
      setSelected(new Map());
    }
  }, [open]);

  // Search as the person types (short pause), and whenever a filter changes
  useEffect(() => {
    if (!open) return undefined;
    const timer = setTimeout(() => { load(0); }, query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [open, load, query]);

  const toggle = (ticket: PickerTicket, checked: boolean) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (checked) next.set(ticket.id, ticket); else next.delete(ticket.id);
      return next;
    });
  };

  const chosen = [...selected.values()];
  const noColumn = chosen.filter((t) => !t.landsIn);

  const add = async () => {
    if (chosen.length === 0 || adding) return;
    setAdding(true);
    try {
      const result = await boardService.assignTickets(board.id, chosen.map((t) => t.id));
      const summary = assignSummary(result.added.length, result.skipped, board.name);
      toast({ title: summary.title, description: summary.description, variant: result.added.length === 0 ? 'destructive' : undefined });
      if (result.added.length > 0) {
        onAdded();
        onOpenChange(false);
      } else {
        load(0);
      }
    } catch (e) {
      toast({ title: "Couldn't add the tickets", description: errorText(e, 'Try again.'), variant: 'destructive' });
    } finally {
      setAdding(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add existing tickets</DialogTitle>
          <DialogDescription>
            Pick tickets to show on "{board.name}". A ticket is not copied: it stays one ticket, and it appears in the column that shows its status.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
          <div className="space-y-1">
            <Label htmlFor="picker-search">Search</Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                id="picker-search"
                className="min-h-[44px] pl-9"
                placeholder="Ticket number or title"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                autoComplete="off"
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="picker-status">Status</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger id="picker-status" className="min-h-[44px] sm:w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ACTIVE}>Not finished</SelectItem>
                <SelectItem value="any">Any status</SelectItem>
                {TICKET_STATUSES.map((s) => <SelectItem key={s} value={s}>{ticketStatusLabel(s)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="picker-assignee">Assignee</Label>
            <Select value={assignee} onValueChange={setAssignee}>
              <SelectTrigger id="picker-assignee" className="min-h-[44px] sm:w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Anyone</SelectItem>
                <SelectItem value="unassigned">Unassigned</SelectItem>
                {assignees.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="min-h-40 rounded-lg border" aria-busy={loading}>
          {loading ? (
            <div className="space-y-2 p-3" role="status">
              <span className="sr-only">Loading tickets…</span>
              {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full" />)}
            </div>
          ) : error ? (
            <div className="flex flex-col items-center gap-3 p-6 text-center" role="alert">
              <AlertTriangle className="h-6 w-6 text-destructive" aria-hidden="true" />
              <p className="text-sm">{error}</p>
              <Button variant="outline" className="min-h-[44px]" onClick={() => load(0)}>Try again</Button>
            </div>
          ) : tickets.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {query || status !== ACTIVE || assignee !== 'any' ? 'No tickets match. Try a different search or filter.' : 'There are no open tickets to add.'}
            </p>
          ) : (
            <ul className="max-h-[min(24rem,45vh)] divide-y overflow-y-auto" aria-label="Tickets">
              {tickets.map((ticket) => {
                const checked = selected.has(ticket.id);
                const also = alsoOnLabel(ticket.otherBoards);
                const disabled = ticket.onThisBoard;
                return (
                  <li key={ticket.id}>
                    <label className={`flex min-h-[56px] items-start gap-3 p-3 ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-muted/50'}`}>
                      <Checkbox
                        className="mt-1"
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(value) => toggle(ticket, value === true)}
                        aria-label={`Select ticket ${ticket.id}: ${ticket.title}`}
                      />
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="flex flex-wrap items-baseline gap-x-2">
                          <span className="font-mono text-xs text-muted-foreground">{ticket.id}</span>
                          <span className="break-words text-sm font-medium">{ticket.title}</span>
                        </span>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <Badge variant="outline" className="text-xs">{ticketStatusLabel(ticket.status)}</Badge>
                          <span>{ticket.assignee_name || 'Unassigned'}</span>
                          {ticket.onThisBoard && <Badge variant="secondary" className="text-xs">Already on this board</Badge>}
                          {!ticket.onThisBoard && ticket.landsIn && (
                            <span className={ticket.landsIn.full ? 'font-medium text-destructive' : ''}>
                              {ticket.landsIn.full ? `"${ticket.landsIn.name}" is full` : `Goes in "${ticket.landsIn.name}"`}
                            </span>
                          )}
                          {!ticket.onThisBoard && !ticket.landsIn && (
                            <span className="font-medium text-amber-700 dark:text-amber-400">No column shows this status</span>
                          )}
                        </span>
                        {also && (
                          <span className="block text-xs">
                            <span className="rounded bg-amber-500/10 px-1.5 py-0.5 font-medium text-amber-800 dark:text-amber-300">Also on: {also}</span>
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {!loading && !error && tickets.length > 0 && (
            <div className="flex items-center justify-between gap-2 border-t p-2 text-xs text-muted-foreground" role="status">
              <span>Showing {tickets.length} of {total}</span>
              {hasMore && (
                <Button variant="ghost" className="min-h-[44px]" onClick={() => load(tickets.length)} disabled={loadingMore}>
                  {loadingMore ? 'Loading…' : 'Show more'}
                </Button>
              )}
            </div>
          )}
        </div>

        {noColumn.length > 0 && (
          <p className="text-sm text-amber-700 dark:text-amber-400" role="status">
            {noColumn.length === 1 ? 'One selected ticket' : `${noColumn.length} selected tickets`} can't be added: no column on this board shows their status.
          </p>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)} disabled={adding}>Cancel</Button>
          <Button className="min-h-[44px]" onClick={add} disabled={chosen.length === 0 || adding}>
            {adding ? 'Adding…' : chosen.length === 0 ? 'Add tickets' : `Add ${chosen.length} ${chosen.length === 1 ? 'ticket' : 'tickets'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
