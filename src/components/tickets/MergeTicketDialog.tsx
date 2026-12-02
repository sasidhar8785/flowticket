import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { TicketSearchPicker, type PickedTicket } from '@/components/tickets/TicketSearchPicker';
import { ticketLinksApi, type MergeResult } from '@/services/ticketFeaturesService';
import { getErrorMessage } from '@/lib/form-errors';

interface MergeTicketDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The ticket that will be merged away (and closed). */
  ticketId: string;
  ticketTitle?: string;
  /** Called after a successful merge. */
  onMerged: (result: MergeResult) => void;
}

/**
 * "Merge into #…": pick the ticket to keep. Comments and attachments move to it, this ticket is closed with a link,
 * and its requester is notified. Merging cannot be undone, so the confirm button is the red destructive one.
 */
export const MergeTicketDialog: React.FC<MergeTicketDialogProps> = ({ open, onOpenChange, ticketId, ticketTitle, onMerged }) => {
  const [target, setTarget] = useState<PickedTicket | null>(null);
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setTarget(null);
      setError(null);
      setMerging(false);
    }
  }, [open]);

  const handleMerge = async () => {
    if (!target) return;
    setMerging(true);
    setError(null);
    try {
      const result = await ticketLinksApi.merge(ticketId, target.id);
      onMerged(result);
      onOpenChange(false);
    } catch (e) {
      setError(getErrorMessage(e, "The tickets couldn't be merged."));
    } finally {
      setMerging(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!merging) onOpenChange(next); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Merge {ticketId} into another ticket</DialogTitle>
          <DialogDescription>
            {ticketTitle ? `“${ticketTitle}” ` : 'This ticket '}
            will be closed and linked to the ticket you choose.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <TicketSearchPicker excludeIds={[ticketId]} selected={target} onSelect={setTarget} autoFocus label="Ticket to merge into" />

          {target && (
            <Alert>
              <AlertDescription>
                All comments and attachments of {ticketId} move to {target.id}. {ticketId} is closed with a note that points to {target.id}, and its requester is notified. You can't undo a merge.
              </AlertDescription>
            </Alert>
          )}

          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)} disabled={merging}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            className="min-h-[44px]"
            onClick={handleMerge}
            disabled={!target || merging}
          >
            {merging ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />Merging…</>) : target ? `Merge into ${target.id}` : 'Merge tickets'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default MergeTicketDialog;
