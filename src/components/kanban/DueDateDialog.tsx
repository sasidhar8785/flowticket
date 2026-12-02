import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { BoardCard } from '@/services/BoardService';
import { dueDateForSave, dueDateProblem, dueState, toDateInputValue } from '@/components/kanban/board-helpers';

interface DueDateDialogProps {
  card: BoardCard | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Saves the new due date (an ISO instant) or clears it (null). Rejects with an Error whose message is shown. */
  onSave: (card: BoardCard, due: string | null) => Promise<void>;
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayFromNow = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** "Set due date" for one card: a date picker, quick picks, a clear option, and a check that the date is a real one. */
export function DueDateDialog({ card, open, onOpenChange, onSave }: DueDateDialogProps) {
  const [value, setValue] = useState('');
  const [badInput, setBadInput] = useState(false);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open && card) {
      setValue(toDateInputValue(card.due_date));
      setBadInput(false);
      setServerError(null);
    }
  }, [open, card]);

  const problem = dueDateProblem(value, badInput);
  const hadDate = Boolean(card?.due_date);
  const preview = !problem && value ? dueState(dueDateForSave(value), card?.status) : null;

  const save = async (clear = false) => {
    if (!card || saving) return;
    if (!clear && problem) return;
    setSaving(true);
    setServerError(null);
    try {
      await onSave(card, clear ? null : dueDateForSave(value));
      onOpenChange(false);
    } catch (e) {
      setServerError(e instanceof Error && e.message ? e.message : "The due date couldn't be saved. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const quick = (days: number) => { setValue(dayFromNow(days)); setBadInput(false); };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Set due date</DialogTitle>
          <DialogDescription>
            {card ? `${card.ticket_id ? `${card.ticket_id}: ` : ''}${card.title}` : ''}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-3"
          onSubmit={(e) => { e.preventDefault(); save(); }}
        >
          <div className="space-y-1">
            <Label htmlFor="due-date-input">Due date</Label>
            <Input
              id="due-date-input"
              ref={input}
              className="min-h-[44px]"
              type="date"
              min="1900-01-01"
              max="2200-12-31"
              value={value}
              aria-invalid={Boolean(problem)}
              aria-describedby="due-date-help"
              onChange={(e) => { setValue(e.target.value); setBadInput(e.target.validity.badInput); }}
              onBlur={(e) => setBadInput(e.target.validity.badInput)}
            />
            <p id="due-date-help" className={`text-xs ${problem ? 'font-medium text-destructive' : 'text-muted-foreground'}`} role={problem ? 'alert' : undefined}>
              {problem
                || (preview && preview.tone === 'overdue' ? 'This date has passed, so the card will show as overdue.' : '')
                || (card?.ticket_id ? 'The change is saved on the ticket and appears in its history.' : 'Leave empty for no due date.')}
            </p>
          </div>

          <div className="flex flex-wrap gap-2" role="group" aria-label="Quick picks">
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => quick(0)}>Today</Button>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => quick(1)}>Tomorrow</Button>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => quick(7)}>In a week</Button>
          </div>

          {serverError && <p className="text-sm font-medium text-destructive" role="alert">{serverError}</p>}

          <DialogFooter className="gap-2 sm:gap-0">
            {hadDate && (
              <Button type="button" variant="outline" className="min-h-[44px] sm:mr-auto" onClick={() => save(true)} disabled={saving}>
                Clear due date
              </Button>
            )}
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
            <Button type="submit" className="min-h-[44px]" disabled={saving || Boolean(problem) || (!value && !hadDate)}>
              {saving ? 'Saving…' : value ? 'Save due date' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
