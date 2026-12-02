import React, { useCallback, useEffect, useState } from 'react';
import { format } from 'date-fns';
import {
  ArrowRightLeft, Flag, History, Loader2, Lock, MessageSquare, Paperclip, Pencil, PlusCircle, User as UserIcon, Workflow, Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { TicketService, type TicketActivity } from '@/services/ticketService';
import { useTickets } from '@/contexts/TicketContext';
import { describeActivity, withCreatedEvent, type ActivityKind } from '@/lib/ticket-activity';
import { getErrorMessage } from '@/lib/form-errors';

const PAGE_SIZE = 15;

const ICONS: Record<ActivityKind, React.ComponentType<{ className?: string }>> = {
  created: PlusCircle,
  status: ArrowRightLeft,
  priority: Flag,
  assignee: UserIcon,
  category: Pencil,
  edit: Pencil,
  comment: MessageSquare,
  'internal-note': Lock,
  attachment: Paperclip,
  workflow: Workflow,
  other: Zap,
};

interface TicketTimelineProps {
  ticket: { id: string; createdAt?: string; created_at?: string; created_by_name?: string | null };
  /** Change this value to reload the history (after a comment, status change, upload ...) */
  refreshKey?: number;
}

export function TicketTimeline({ ticket, refreshKey = 0 }: TicketTimelineProps) {
  const { users } = useTickets();
  const resolveUser = useCallback((id: string) => users.find((u: { id: string; name?: string }) => u.id === id)?.name, [users]);
  const [items, setItems] = useState<TicketActivity[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFirstPage = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await TicketService.getActivities(ticket.id, 1, PAGE_SIZE);
      setItems(result.activities);
      setPage(1);
      setHasMore(result.pagination.hasNext);
    } catch (e) {
      setError(getErrorMessage(e, "The history couldn't be loaded."));
    } finally {
      setLoading(false);
    }
  }, [ticket.id]);

  useEffect(() => { loadFirstPage(); }, [loadFirstPage, refreshKey]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const result = await TicketService.getActivities(ticket.id, page + 1, PAGE_SIZE);
      setItems((prev) => {
        const known = new Set(prev.map((a) => a.id));
        return [...prev, ...result.activities.filter((a) => !known.has(a.id))];
      });
      setPage(page + 1);
      setHasMore(result.pagination.hasNext);
    } catch (e) {
      setError(getErrorMessage(e, "The next page couldn't be loaded."));
    } finally {
      setLoadingMore(false);
    }
  };

  // Tickets from before the history existed have no "created" row: add it once the last page is in.
  const events = hasMore ? items : withCreatedEvent(items, ticket);

  return (
    <Card className="border-border">
      <CardHeader className="border-b border-border bg-muted/50">
        <CardTitle className="flex items-center gap-2 text-lg text-foreground">
          <History className="h-5 w-5" aria-hidden="true" />
          History
        </CardTitle>
      </CardHeader>
      <CardContent className="p-6">
        {loading ? (
          <div role="status" className="flex items-center justify-center gap-2 py-6 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            Loading history…
          </div>
        ) : error && items.length === 0 ? (
          <div role="alert" className="py-4 text-center">
            <p className="text-sm text-muted-foreground">We couldn't load the history. {error}</p>
            <Button variant="outline" className="mt-3 h-11" onClick={loadFirstPage}>Try again</Button>
          </div>
        ) : events.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">Nothing has happened on this ticket yet.</p>
        ) : (
          <>
            <ol className="relative space-y-5 border-l border-border pl-6" aria-label="Ticket history, newest first">
              {events.map((activity) => {
                const description = describeActivity(activity, resolveUser);
                const Icon = ICONS[description.kind];
                const when = new Date(activity.createdAt);
                return (
                  <li key={activity.id} className="relative">
                    <span
                      className={cn(
                        'absolute -left-[2.15rem] flex h-7 w-7 items-center justify-center rounded-full border bg-background',
                        description.internal ? 'border-amber-500/50 bg-amber-500/15' : 'border-border',
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                    </span>
                    <p className="text-sm font-medium text-foreground">
                      {description.internal && <Lock className="mr-1 inline h-3 w-3 align-[-1px]" aria-label="Internal" />}
                      {description.title}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {description.byline} ·{' '}
                      <time dateTime={activity.createdAt} title={format(when, 'PPpp')}>{format(when, "MMM d, yyyy 'at' h:mm a")}</time>
                    </p>
                    {description.detail && (
                      <p className="mt-1 line-clamp-3 break-words rounded-md bg-muted/50 px-2 py-1 text-sm text-muted-foreground">{description.detail}</p>
                    )}
                  </li>
                );
              })}
            </ol>
            {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
            {hasMore && (
              <div className="mt-5 flex justify-center">
                <Button variant="outline" className="h-11" onClick={loadMore} disabled={loadingMore}>
                  {loadingMore && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  {loadingMore ? 'Loading…' : 'Show older activity'}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default TicketTimeline;
