import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { GitMerge, Link2, Loader2, Plus, X } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuth } from '@/contexts/AuthContext';
import { isStaff } from '@/lib/permissions';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { toast } from '@/components/common/appToast';
import { TicketSearchPicker, type PickedTicket } from '@/components/tickets/TicketSearchPicker';
import { MergeTicketDialog } from '@/components/tickets/MergeTicketDialog';
import { ticketLinksApi, type LinkRelation, type TicketLink, type TicketLinkRelation } from '@/services/ticketFeaturesService';
import { getErrorMessage } from '@/lib/form-errors';

/** How the OTHER ticket relates to this one, in sentence case. */
const RELATION_LABEL: Record<TicketLinkRelation, string> = {
  related: 'Related',
  duplicate_of: 'This ticket duplicates',
  has_duplicate: 'Duplicated by',
  parent: 'Parent',
  child: 'Child',
  merged_into: 'Merged into',
  merged_from: 'Merged from',
};

const ADD_OPTIONS: Array<{ value: LinkRelation; label: string; hint: string }> = [
  { value: 'related', label: 'Related to', hint: 'The tickets are connected but independent.' },
  { value: 'duplicate_of', label: 'Duplicate of', hint: 'This ticket repeats the one you pick.' },
  { value: 'has_duplicate', label: 'Has duplicate', hint: 'The ticket you pick repeats this one.' },
  { value: 'parent', label: 'Child of', hint: 'The ticket you pick is the parent of this one.' },
  { value: 'child', label: 'Parent of', hint: 'The ticket you pick is a child of this one.' },
];

const statusLabel = (status: string) => status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

interface RelatedTicketsProps {
  ticketId: string;
  ticketTitle?: string;
  /** Called after a merge so the page can reload the ticket (it is now closed and has new comments). */
  onMerged?: () => void;
}

/** Related tickets card (agents and admins): add or remove links with a search picker, and merge into another ticket. */
export const RelatedTickets: React.FC<RelatedTicketsProps> = ({ ticketId, ticketTitle, onMerged }) => {
  const { user } = useAuth();
  const staff = isStaff(user?.role);
  const { confirm, confirmDialog } = useConfirm();

  const [links, setLinks] = useState<TicketLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setLinks(await ticketLinksApi.list(ticketId));
    } catch (e) {
      setError(getErrorMessage(e, "Related tickets couldn't be loaded."));
    }
  }, [ticketId]);

  useEffect(() => {
    setLinks(null);
    if (staff) void load();
  }, [staff, load]);

  if (!staff) return null;

  const mergedInto = links?.find((l) => l.relation === 'merged_into');

  const handleRemove = async (link: TicketLink) => {
    const ok = await confirm({
      title: `Remove the link to ${link.ticket.id}?`,
      description: 'Both tickets stay as they are; only the link between them is removed.',
      confirmLabel: 'Remove link',
      destructive: true,
    });
    if (!ok) return;
    setRemovingId(link.id);
    try {
      await ticketLinksApi.remove(ticketId, link.id);
      setLinks((current) => (current ? current.filter((l) => l.id !== link.id) : current));
    } catch (e) {
      toast.error("Couldn't remove the link", e instanceof Error ? e.message : undefined);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <Card className="border-border">
      <CardHeader className="border-b border-border bg-muted/50">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 whitespace-nowrap text-lg text-foreground">
            <Link2 className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden={true} />
            Related tickets
          </CardTitle>
          <div className="flex flex-wrap gap-1">
            <Button type="button" variant="ghost" size="sm" className="min-h-[44px]" onClick={() => setMergeOpen(true)} disabled={!!mergedInto}>
              <GitMerge className="mr-2 h-4 w-4" aria-hidden={true} />
              Merge
            </Button>
            <Button type="button" variant="outline" size="sm" className="min-h-[44px]" onClick={() => setAddOpen(true)}>
              <Plus className="mr-2 h-4 w-4" aria-hidden={true} />
              Add link
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 p-4">
        {mergedInto && (
          <Alert>
            <AlertDescription>
              This ticket was merged into{' '}
              <Link to={`/tickets/${mergedInto.ticket.id}`} className="font-medium underline">{mergedInto.ticket.id}</Link>.
            </AlertDescription>
          </Alert>
        )}

        {links === null && !error && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} /> Loading…
          </p>
        )}

        {error && (
          <div className="flex items-center justify-between gap-3">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={load}>Try again</Button>
          </div>
        )}

        {links && links.length === 0 && (
          <p className="text-sm text-muted-foreground">No linked tickets yet. Link duplicates, parents and related requests so nothing gets lost.</p>
        )}

        {links && links.length > 0 && (
          <ul className="divide-y divide-border">
            {links.map((link) => (
              <li key={link.id} className="flex items-start justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">{RELATION_LABEL[link.relation]}</p>
                  <Link to={`/tickets/${link.ticket.id}`} className="block min-h-[24px] text-sm font-medium hover:underline">
                    <span className="text-muted-foreground">{link.ticket.id}</span> {link.ticket.title}
                  </Link>
                  <Badge variant="outline" className="mt-1 text-xs">{statusLabel(link.ticket.status)}</Badge>
                </div>
                {link.removable && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-11 w-11 shrink-0"
                    aria-label={`Remove link to ${link.ticket.id}`}
                    onClick={() => handleRemove(link)}
                    disabled={removingId === link.id}
                  >
                    {removingId === link.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} /> : <X className="h-4 w-4" aria-hidden={true} />}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <AddLinkDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        ticketId={ticketId}
        excludeIds={links?.map((l) => l.ticket.id) ?? []}
        onAdded={() => { setAddOpen(false); void load(); }}
      />
      <MergeTicketDialog
        open={mergeOpen}
        onOpenChange={setMergeOpen}
        ticketId={ticketId}
        ticketTitle={ticketTitle}
        onMerged={(result) => {
          toast.success(`Merged into ${result.targetTicketId}`, `${result.commentsMoved} comments and ${result.attachmentsMoved} attachments moved.`);
          void load();
          onMerged?.();
        }}
      />
      {confirmDialog}
    </Card>
  );
};

interface AddLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ticketId: string;
  excludeIds: string[];
  onAdded: () => void;
}

const AddLinkDialog: React.FC<AddLinkDialogProps> = ({ open, onOpenChange, ticketId, excludeIds, onAdded }) => {
  const [relation, setRelation] = useState<LinkRelation>('related');
  const [target, setTarget] = useState<PickedTicket | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setRelation('related');
      setTarget(null);
      setError(null);
      setSaving(false);
    }
  }, [open]);

  const hint = ADD_OPTIONS.find((o) => o.value === relation)?.hint;

  const handleAdd = async () => {
    if (!target) return;
    setSaving(true);
    setError(null);
    try {
      await ticketLinksApi.add(ticketId, target.id, relation);
      onAdded();
    } catch (e) {
      setError(getErrorMessage(e, "The link couldn't be added."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Link {ticketId} to another ticket</DialogTitle>
          <DialogDescription>Pick how the tickets are connected, then find the other ticket.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="link-relation">This ticket is</Label>
            <Select value={relation} onValueChange={(v) => setRelation(v as LinkRelation)}>
              <SelectTrigger id="link-relation" className="h-11"><SelectValue /></SelectTrigger>
              <SelectContent>
                {ADD_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
          </div>

          <TicketSearchPicker excludeIds={[ticketId, ...excludeIds]} selected={target} onSelect={setTarget} label="Ticket to link" />

          {error && (
            <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button type="button" className="min-h-[44px]" onClick={handleAdd} disabled={!target || saving}>
            {saving ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />Adding…</>) : 'Add link'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default RelatedTickets;
