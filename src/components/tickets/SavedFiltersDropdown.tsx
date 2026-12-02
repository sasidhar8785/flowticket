import React, { useCallback, useEffect, useState } from 'react';
import { Bookmark, BookmarkCheck, BookmarkPlus, ChevronDown, Loader2, Star, Trash2, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { countActiveFilters, DEFAULT_VIEW, sameFilters, type TicketViewState } from '@/lib/ticket-views';
import { savedTicketViews, type SavedTicketView } from '@/services/savedTicketViews';

interface SavedFiltersDropdownProps {
  /** The view currently shown in the ticket list */
  view: TicketViewState;
  /** Applies a saved view (replaces the current filters; sort and page size come from the saved view) */
  onApply: (view: TicketViewState) => void;
  /** Staff can share views with the team */
  canShare: boolean;
  className?: string;
}

/** Summary of what a saved view filters on, e.g. "Open, Waiting · Critical". */
function describeView(v: TicketViewState): string {
  const parts: string[] = [];
  if (v.q) parts.push(`“${v.q}”`);
  if (v.status.length) parts.push(`${v.status.length} status${v.status.length > 1 ? 'es' : ''}`);
  if (v.priority.length) parts.push(v.priority.join(', '));
  if (v.category) parts.push(v.category);
  if (v.assignee) parts.push(v.assignee === 'unassigned' ? 'Unassigned' : v.assignee === 'me' ? 'Mine' : 'Assignee');
  if (v.created) parts.push('Created date');
  if (v.updated) parts.push('Updated date');
  if (v.overdue) parts.push('Overdue');
  if (v.slaBreached) parts.push('SLA breached');
  return parts.join(' · ') || 'All tickets';
}

export const SavedFiltersDropdown: React.FC<SavedFiltersDropdownProps> = ({ view, onApply, canShare, className }) => {
  const { user } = useAuth();
  const { confirm, confirmDialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<SavedTicketView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState('');
  const [share, setShare] = useState(false);
  const [makeDefault, setMakeDefault] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setViews(await savedTicketViews.list(canShare));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Try again.');
    }
  }, [canShare]);

  // Loaded once (so the button can show which view is applied) and again every time the list opens
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  // The applied view is the one whose filters equal what is on screen
  const activeId = (views || []).find((v) => sameFilters(v.view, view))?.id ?? null;

  const mine = (views || []).filter((v) => v.createdBy === user?.id);
  const team = (views || []).filter((v) => v.createdBy !== user?.id && v.isPublic);
  const filterCount = countActiveFilters(view);

  const apply = (saved: SavedTicketView) => {
    onApply({ ...DEFAULT_VIEW, ...saved.view, size: view.size, page: 1 });
    setOpen(false);
  };

  const openSave = () => {
    setName('');
    setShare(false);
    setMakeDefault(false);
    setOpen(false);
    setSaveOpen(true);
  };

  const submitSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await savedTicketViews.save({ name, view, isPublic: canShare && share, makeDefault });
      await load();
      setSaveOpen(false);
      toast.success('View saved', canShare && share ? 'Your team can now use it.' : undefined);
    } catch (err) {
      toast.error("Couldn't save the view", err instanceof Error ? err.message : 'Try again.');
    } finally {
      setSaving(false);
    }
  };

  const act = async (saved: SavedTicketView, work: () => Promise<void>, failure: string) => {
    setBusyId(saved.id);
    try {
      await work();
      await load();
    } catch (err) {
      toast.error(failure, err instanceof Error ? err.message : 'Try again.');
    } finally {
      setBusyId(null);
    }
  };

  const toggleDefault = (saved: SavedTicketView) =>
    act(saved, () => savedTicketViews.setDefault(saved.isDefault ? null : saved.id), "Couldn't change the default view");

  const toggleShare = (saved: SavedTicketView) =>
    act(saved, () => savedTicketViews.setShared(saved.id, !saved.isPublic), "Couldn't change sharing");

  const remove = async (saved: SavedTicketView) => {
    const ok = await confirm({
      title: `Delete “${saved.name}”?`,
      description: saved.isPublic ? 'Your team will no longer see this view.' : 'This saved view will be removed.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    await act(saved, () => savedTicketViews.remove(saved.id), "Couldn't delete the view");
  };

  const row = (saved: SavedTicketView, own: boolean) => (
    <li key={saved.id} className="flex items-center gap-1 rounded-md hover:bg-accent/60">
      <button
        type="button"
        onClick={() => apply(saved)}
        className="flex min-h-[44px] min-w-0 flex-1 flex-col items-start justify-center rounded-md px-3 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex max-w-full items-center gap-2">
          <span className="truncate text-sm font-medium">{saved.name}</span>
          {saved.isDefault && <Badge variant="secondary" className="shrink-0">Default</Badge>}
          {activeId === saved.id && <Badge variant="outline" className="shrink-0">Applied</Badge>}
        </span>
        <span className="max-w-full truncate text-xs text-muted-foreground">{describeView(saved.view)}</span>
      </button>
      {busyId === saved.id ? (
        <Loader2 className="mr-3 h-4 w-4 animate-spin text-muted-foreground" aria-label="Working" />
      ) : (
        <>
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11 shrink-0"
            aria-label={saved.isDefault ? `Stop using ${saved.name} as default` : `Use ${saved.name} as default`}
            aria-pressed={saved.isDefault}
            onClick={() => void toggleDefault(saved)}
          >
            <Star className={cn('h-4 w-4', saved.isDefault && 'fill-current text-amber-500')} aria-hidden="true" />
          </Button>
          {own && canShare && (
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0"
              aria-label={saved.isPublic ? `Stop sharing ${saved.name} with the team` : `Share ${saved.name} with the team`}
              aria-pressed={saved.isPublic}
              onClick={() => void toggleShare(saved)}
            >
              <Users className={cn('h-4 w-4', saved.isPublic && 'text-primary')} aria-hidden="true" />
            </Button>
          )}
          {own && (
            <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 text-destructive hover:text-destructive" aria-label={`Delete ${saved.name}`} onClick={() => void remove(saved)}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          )}
        </>
      )}
    </li>
  );

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" className={cn('h-11 gap-2', className)} aria-label="Saved views">
            {activeId ? <BookmarkCheck className="h-4 w-4" aria-hidden="true" /> : <Bookmark className="h-4 w-4" aria-hidden="true" />}
            Saved views
            <ChevronDown className="h-4 w-4 opacity-60" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(26rem,calc(100vw-2rem))] p-2">
          <Button variant="ghost" className="h-11 w-full justify-start gap-2" onClick={openSave} disabled={filterCount === 0}>
            <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
            Save current view…
            {filterCount === 0 && <span className="ml-auto text-xs text-muted-foreground">Set a filter first</span>}
          </Button>
          <div className="my-1 border-t" />
          {error ? (
            <div role="alert" className="space-y-2 p-3 text-sm">
              <p className="text-destructive">Couldn't load saved views. {error}</p>
              <Button variant="outline" className="min-h-[44px]" onClick={() => void load()}>Try again</Button>
            </div>
          ) : views === null ? (
            <div role="status" className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading saved views…
            </div>
          ) : mine.length === 0 && team.length === 0 ? (
            <div className="p-4 text-center text-sm text-muted-foreground">
              <Bookmark className="mx-auto mb-2 h-6 w-6 opacity-50" aria-hidden="true" />
              No saved views yet. Set some filters and choose “Save current view”.
            </div>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              {mine.length > 0 && (
                <section aria-label="My views">
                  <h3 className="px-3 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">My views</h3>
                  <ul>{mine.map((v) => row(v, true))}</ul>
                </section>
              )}
              {team.length > 0 && (
                <section aria-label="Shared with the team">
                  <h3 className="px-3 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Shared with the team</h3>
                  <ul>{team.map((v) => row(v, false))}</ul>
                </section>
              )}
            </div>
          )}
        </PopoverContent>
      </Popover>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={submitSave} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Save this view</DialogTitle>
              <DialogDescription>{describeView(view)}</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="saved-view-name">Name</Label>
              <Input id="saved-view-name" className="min-h-[44px]" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Critical and open" autoFocus />
            </div>
            {canShare && (
              <div className="flex min-h-[44px] items-center gap-3">
                <Checkbox id="saved-view-share" checked={share} onCheckedChange={(c) => setShare(c === true)} />
                <Label htmlFor="saved-view-share" className="cursor-pointer">Share with my team</Label>
              </div>
            )}
            <div className="flex min-h-[44px] items-center gap-3">
              <Checkbox id="saved-view-default" checked={makeDefault} onCheckedChange={(c) => setMakeDefault(c === true)} />
              <Label htmlFor="saved-view-default" className="cursor-pointer">Open the ticket list with this view</Label>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setSaveOpen(false)}>Cancel</Button>
              <Button type="submit" className="min-h-[44px]" disabled={!name.trim() || saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Save view
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </>
  );
};

export default SavedFiltersDropdown;
