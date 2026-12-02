import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { boardService, type Board, type BoardColumn } from '@/services/BoardService';
import { TICKET_STATUSES, ticketStatusLabel } from '@/lib/ticket-meta';

interface BoardSettingsDialogProps {
  board: Board;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after any change was saved, so the board behind the dialog can reload. */
  onChanged: () => void;
}

const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/**
 * Board settings for admins: rename the board, and add, rename, reorder, re-map (which ticket status a column shows),
 * set the work-in-progress limit of, and delete columns. Every change is saved as soon as it is made.
 */
export function BoardSettingsDialog({ board, open, onOpenChange, onChanged }: BoardSettingsDialogProps) {
  const { confirm, confirmDialog } = useConfirm();
  const [name, setName] = useState(board.name);
  const [description, setDescription] = useState(board.description || '');
  const [columns, setColumns] = useState<BoardColumn[]>(board.columns);
  const [busy, setBusy] = useState(false);
  const [newColumn, setNewColumn] = useState({ name: '', status: 'open' });

  // Start from the saved board each time the dialog opens; edits made while it is open are kept locally.
  useEffect(() => {
    if (open) {
      setName(board.name);
      setDescription(board.description || '');
      setColumns(board.columns);
      setNewColumn({ name: '', status: 'open' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const run = async (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    try {
      await action();
      onChanged();
    } catch (error) {
      toast({ title: failure, description: errorText(error, 'Try again.'), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  const saveBoard = () => run(async () => {
    if (!name.trim()) throw new Error('Give the board a name.');
    await boardService.updateBoard(board.id, { name: name.trim(), description });
    toast({ title: 'Board saved' });
  }, "Couldn't save the board");

  const patchColumn = (id: string, patch: Partial<BoardColumn>) => setColumns((cols) => cols.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const saveColumn = (column: BoardColumn, data: { name?: string; mapped_status?: string; wipLimit?: number | null; color?: string }) =>
    run(async () => {
      await boardService.updateColumn(column.id, data);
    }, `Couldn't save "${column.name}"`);

  const move = (index: number, delta: -1 | 1) => {
    const next = [...columns];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    const previous = columns;
    setColumns(next);
    run(async () => {
      try {
        await boardService.reorderColumns(board.id, next.map((c) => c.id));
      } catch (error) {
        setColumns(previous);
        throw error;
      }
    }, "Couldn't reorder the columns");
  };

  const removeColumn = async (column: BoardColumn) => {
    const ok = await confirm({
      title: `Delete the "${column.name}" column?`,
      description: 'Only an empty column can be deleted, and tickets must still have a column that shows their status.',
      confirmLabel: 'Delete column',
      destructive: true,
    });
    if (!ok) return;
    run(async () => {
      await boardService.deleteColumn(column.id);
      setColumns((cols) => cols.filter((c) => c.id !== column.id));
    }, `Couldn't delete "${column.name}"`);
  };

  const addColumn = () => run(async () => {
    if (!newColumn.name.trim()) throw new Error('Give the column a name.');
    const response = await boardService.addColumn(board.id, { name: newColumn.name.trim(), mapped_status: newColumn.status });
    setColumns((cols) => [...cols, { ...(response.data as BoardColumn), cards: [] }]);
    setNewColumn({ name: '', status: 'open' });
  }, "Couldn't add the column");

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Board settings</DialogTitle>
            <DialogDescription>
              Each column shows the tickets with one status. Dropping a ticket on a column gives it that status.
            </DialogDescription>
          </DialogHeader>

          <section className="space-y-3" aria-labelledby="board-settings-details">
            <h3 id="board-settings-details" className="text-sm font-semibold">Board</h3>
            <div className="space-y-2">
              <Label htmlFor="settings-board-name">Name</Label>
              <Input
                id="settings-board-name"
                className="min-h-[44px]"
                value={name}
                disabled={board.isSystem}
                onChange={(e) => setName(e.target.value)}
                maxLength={100}
              />
              {board.isSystem && <p className="text-xs text-muted-foreground">The Tickets Board is a system board, so its name is fixed.</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="settings-board-description">Description</Label>
              <Textarea id="settings-board-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this board is for" />
            </div>
            <Button className="min-h-[44px]" onClick={saveBoard} disabled={busy || (name === board.name && description === (board.description || ''))}>
              Save board
            </Button>
          </section>

          <section className="space-y-3" aria-labelledby="board-settings-columns">
            <h3 id="board-settings-columns" className="text-sm font-semibold">Columns</h3>
            <ul className="space-y-3">
              {columns.map((column, index) => (
                <li key={column.id} className="rounded-lg border p-3">
                  <div className="grid gap-3 sm:grid-cols-[1fr_12rem_7rem_auto]">
                    <div className="space-y-1">
                      <Label htmlFor={`col-name-${column.id}`} className="text-xs text-muted-foreground">Name</Label>
                      <Input
                        id={`col-name-${column.id}`}
                        className="min-h-[44px]"
                        value={column.name}
                        maxLength={100}
                        onChange={(e) => patchColumn(column.id, { name: e.target.value })}
                        onBlur={() => {
                          const original = board.columns.find((c) => c.id === column.id);
                          if (original && original.name !== column.name && column.name.trim()) saveColumn(column, { name: column.name.trim() });
                        }}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`col-status-${column.id}`} className="text-xs text-muted-foreground">Shows tickets that are</Label>
                      <Select
                        value={column.mappedStatus || 'open'}
                        onValueChange={(value) => {
                          patchColumn(column.id, { mappedStatus: value });
                          saveColumn(column, { mapped_status: value });
                        }}
                      >
                        <SelectTrigger id={`col-status-${column.id}`} className="min-h-[44px]"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {TICKET_STATUSES.map((status) => <SelectItem key={status} value={status}>{ticketStatusLabel(status)}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`col-wip-${column.id}`} className="text-xs text-muted-foreground">Card limit</Label>
                      <Input
                        id={`col-wip-${column.id}`}
                        className="min-h-[44px]"
                        type="number"
                        min={1}
                        max={999}
                        inputMode="numeric"
                        placeholder="None"
                        value={column.wipLimit ?? ''}
                        onChange={(e) => patchColumn(column.id, { wipLimit: e.target.value === '' ? undefined : Number(e.target.value) })}
                        onBlur={() => {
                          const original = board.columns.find((c) => c.id === column.id);
                          if ((original?.wipLimit ?? null) !== (column.wipLimit ?? null)) saveColumn(column, { wipLimit: column.wipLimit ?? null });
                        }}
                      />
                    </div>
                    <div className="flex items-end gap-1">
                      <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={`Move ${column.name} earlier`} disabled={busy || index === 0} onClick={() => move(index, -1)}>
                        <ArrowUp className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={`Move ${column.name} later`} disabled={busy || index === columns.length - 1} onClick={() => move(index, 1)}>
                        <ArrowDown className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-11 w-11 text-destructive hover:text-destructive" aria-label={`Delete ${column.name}`} disabled={busy} onClick={() => removeColumn(column)}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              When two columns show the same status, tickets appear in the first one. A column with a card limit refuses new cards once it is full.
            </p>

            <div className="grid gap-3 rounded-lg border border-dashed p-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
              <div className="space-y-1">
                <Label htmlFor="new-column-name" className="text-xs text-muted-foreground">New column</Label>
                <Input
                  id="new-column-name"
                  className="min-h-[44px]"
                  value={newColumn.name}
                  maxLength={100}
                  placeholder="For example, Blocked"
                  onChange={(e) => setNewColumn({ ...newColumn, name: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addColumn(); } }}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="new-column-status" className="text-xs text-muted-foreground">Shows tickets that are</Label>
                <Select value={newColumn.status} onValueChange={(status) => setNewColumn({ ...newColumn, status })}>
                  <SelectTrigger id="new-column-status" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {TICKET_STATUSES.map((status) => <SelectItem key={status} value={status}>{ticketStatusLabel(status)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button className="min-h-[44px]" onClick={addColumn} disabled={busy || !newColumn.name.trim()}>
                <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                Add column
              </Button>
            </div>
          </section>

          <DialogFooter>
            <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </>
  );
}

export default BoardSettingsDialog;
