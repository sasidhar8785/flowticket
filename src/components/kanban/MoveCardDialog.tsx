import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { toast } from '@/hooks/use-toast';
import { boardService, type Board, type BoardCard } from '@/services/BoardService';
import { ticketStatusLabel } from '@/lib/ticket-meta';
import { explainMove, moveDestinations } from '@/components/kanban/board-helpers';

interface MoveCardDialogProps {
  card: BoardCard | null;
  /** The board the card is on now. */
  board: Board | null;
  boards: Board[];
  /** Pre-selects a board, e.g. the one a card was dropped on. */
  initialBoardId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the card moved; the board behind the dialog reloads. */
  onMoved: () => void;
}

const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/**
 * "Move to another board": choose the destination board, then the column, read what will happen, confirm.
 * Works with keyboard and touch (radio lists, no dragging needed). Ticket cards can go to boards you fill by hand only;
 * boards that show tickets by status are listed with the reason.
 */
export function MoveCardDialog({ card, board, boards, initialBoardId, open, onOpenChange, onMoved }: MoveCardDialogProps) {
  const [targetId, setTargetId] = useState('');
  const [columnId, setColumnId] = useState('');
  const [target, setTarget] = useState<Board | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const destinations = useMemo(() => (card ? moveDestinations(card, boards, board?.id) : []), [card, boards, board?.id]);

  useEffect(() => {
    if (!open) return;
    const initial = destinations.find((d) => d.board.id === initialBoardId && d.allowed)?.board.id || '';
    setTargetId(initial);
    setColumnId('');
    setTarget(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, card?.id, initialBoardId]);

  useEffect(() => {
    if (!open || !targetId) return undefined;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setTarget(null);
    setColumnId('');
    boardService.getBoard(targetId, { allDone: true })
      .then((response) => { if (!cancelled) setTarget(response.data); })
      .catch((e) => { if (!cancelled) setError(errorText(e, "The columns couldn't be loaded.")); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, targetId]);

  const column = target?.columns.find((c) => c.id === columnId) || null;
  const explanation = card && target && column ? explainMove({ card, source: board, target, column }) : null;

  const move = async () => {
    if (!card || !target || !column || busy || explanation?.blocked) return;
    setBusy(true);
    try {
      const result = await boardService.moveCardToBoard(card.id, target.id, column.id, board?.id);
      toast({
        title: card.ticket_id ? `Ticket moved to "${target.name}"` : `Card moved to "${target.name}"`,
        description: [`In "${column.name}".`, ...(result.data?.notes || [])].join(' '),
      });
      onOpenChange(false);
      onMoved();
    } catch (e) {
      toast({ title: "Couldn't move the card", description: `${errorText(e, 'Try again.')} Nothing was changed.`, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Move to another board</DialogTitle>
          <DialogDescription>
            {card ? `Choose where "${card.title}" should go.` : 'Choose where the card should go.'}
          </DialogDescription>
        </DialogHeader>

        {destinations.length === 0 ? (
          <p className="rounded-lg border p-4 text-sm text-muted-foreground" role="status">There is no other board to move this card to. Ask an admin to create one.</p>
        ) : (
          <div className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">Board</legend>
              <RadioGroup value={targetId} onValueChange={setTargetId} aria-label="Destination board">
                {destinations.map(({ board: b, allowed, reason }) => (
                  <Label
                    key={b.id}
                    htmlFor={`move-board-${b.id}`}
                    className={`flex min-h-[44px] items-start gap-3 rounded-lg border p-3 font-normal ${allowed ? 'cursor-pointer hover:bg-muted/50' : 'cursor-not-allowed opacity-60'} ${targetId === b.id ? 'border-primary bg-primary/5' : ''}`}
                  >
                    <RadioGroupItem id={`move-board-${b.id}`} value={b.id} disabled={!allowed} className="mt-0.5" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{b.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {allowed ? (b.isManual ? 'Filled by hand' : 'Shows tickets by status') : reason}
                      </span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
            </fieldset>

            {targetId && (
              <fieldset className="space-y-2" aria-busy={loading}>
                <legend className="mb-1 text-sm font-medium">Column</legend>
                {loading ? (
                  <div className="space-y-2" role="status">
                    <span className="sr-only">Loading columns…</span>
                    {[0, 1, 2].map((i) => <Skeleton key={i} className="h-11 w-full" />)}
                  </div>
                ) : error ? (
                  <div className="flex items-center gap-3 rounded-lg border border-destructive/40 p-3 text-sm" role="alert">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
                    <span className="flex-1">{error}</span>
                    <Button variant="outline" className="min-h-[44px]" onClick={() => { const id = targetId; setTargetId(''); setTimeout(() => setTargetId(id), 0); }}>Try again</Button>
                  </div>
                ) : target && target.columns.length === 0 ? (
                  <p className="text-sm text-muted-foreground">This board has no columns yet.</p>
                ) : (
                  <RadioGroup value={columnId} onValueChange={setColumnId} aria-label="Destination column">
                    {(target?.columns || []).map((c) => {
                      const full = Boolean(c.wipLimit) && c.cards.length >= (c.wipLimit || 0) && !c.cards.some((x) => x.id === card?.id);
                      return (
                        <Label
                          key={c.id}
                          htmlFor={`move-col-${c.id}`}
                          className={`flex min-h-[44px] items-center gap-3 rounded-lg border p-3 font-normal ${full ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-muted/50'} ${columnId === c.id ? 'border-primary bg-primary/5' : ''}`}
                        >
                          <RadioGroupItem id={`move-col-${c.id}`} value={c.id} disabled={full} />
                          <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: c.color || '#6B7280' }} aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{c.name}</span>
                            <span className="block text-xs text-muted-foreground">
                              {c.mappedStatus ? `Shows ${ticketStatusLabel(c.mappedStatus).toLowerCase()} tickets` : 'Any status'}
                            </span>
                          </span>
                          <Badge variant={full ? 'destructive' : 'outline'} className="shrink-0 text-xs">
                            {full ? `Full ${c.cards.length}/${c.wipLimit}` : `${c.cards.length}${c.wipLimit ? ` / ${c.wipLimit}` : ''}`}
                          </Badge>
                        </Label>
                      );
                    })}
                  </RadioGroup>
                )}
              </fieldset>
            )}

            {explanation && (
              <div className="space-y-1 rounded-lg bg-muted/60 p-3 text-sm" role="status" aria-live="polite">
                <p className="font-medium">What will happen</p>
                {explanation.lines.map((line) => <p key={line} className="text-muted-foreground">{line}</p>)}
                {explanation.blocked && <p className="font-medium text-destructive">{explanation.blocked}</p>}
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button className="min-h-[44px]" onClick={move} disabled={!column || busy || Boolean(explanation?.blocked)}>
            {busy ? 'Moving…' : 'Move card'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
