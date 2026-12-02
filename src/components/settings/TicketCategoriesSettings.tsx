import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, FolderOpen, Loader2, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { toast } from '@/components/common/appToast';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { SettingsError, SettingsLayout, SettingsLoading } from '@/components/settings/SettingsLayout';
import { messageOf, organizationApi } from '@/services/organizationSettingsService';

const MAX_CATEGORIES = 50;
const MAX_NAME = 60;

interface Row {
  key: number;
  name: string;
}

/**
 * Settings > Ticket categories: the list people choose from when they open a ticket (GET /tenant/categories feeds
 * the new-ticket form; PUT /tenant/categories saves it). Renaming a category does not change tickets that already use
 * the old name; they keep the text they were filed under.
 */
const TicketCategoriesSettings: React.FC = () => {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [nextKey, setNextKey] = useState(1);

  const load = useCallback(async () => {
    setError(null);
    try {
      const names = await organizationApi.categories();
      setRows(names.map((name, i) => ({ key: i + 1, name })));
      setNextKey(names.length + 1);
      setSaved(names);
    } catch (e) {
      setError(messageOf(e, "Your ticket categories couldn't be loaded."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const names = useMemo(() => (rows ?? []).map((r) => r.name.trim().replace(/\s+/g, ' ')), [rows]);
  const dirty = rows !== null && JSON.stringify(names.filter(Boolean)) !== JSON.stringify(saved);
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({ when: dirty });

  const problem = useMemo(() => {
    if (!rows) return null;
    const filled = names.filter(Boolean);
    if (filled.length === 0) return 'Keep at least one category.';
    const lower = filled.map((n) => n.toLowerCase());
    const dupe = lower.find((n, i) => lower.indexOf(n) !== i);
    if (dupe) return `“${filled[lower.indexOf(dupe)]}” appears more than once.`;
    return null;
  }, [rows, names]);

  const add = () => {
    const name = draft.trim().replace(/\s+/g, ' ');
    if (!name) {
      setAddError('Enter a category name.');
      return;
    }
    if (names.some((n) => n.toLowerCase() === name.toLowerCase())) {
      setAddError(`"${name}" is already in the list.`);
      return;
    }
    if ((rows?.length ?? 0) >= MAX_CATEGORIES) {
      setAddError(`You can have up to ${MAX_CATEGORIES} categories.`);
      return;
    }
    setAddError(null);
    setRows((current) => [...(current ?? []), { key: nextKey, name }]);
    setNextKey((k) => k + 1);
    setDraft('');
  };

  const move = (index: number, delta: -1 | 1) =>
    setRows((current) => {
      if (!current) return current;
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const copy = current.slice();
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return copy;
    });

  const save = async () => {
    if (problem) return;
    setSaveError(null);
    setSaving(true);
    try {
      const stored = await organizationApi.saveCategories(names.filter(Boolean));
      setSaved(stored);
      setRows(stored.map((name, i) => ({ key: i + 1, name })));
      setNextKey(stored.length + 1);
      toast.success('Ticket categories saved');
    } catch (e) {
      setSaveError(messageOf(e, 'We could not save the categories. Your changes are still here. Try again in a moment.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsLayout title="Ticket categories" description="The categories people choose from when they open a ticket.">
      {error ? (
        <SettingsError message={error} onRetry={load} />
      ) : rows === null ? (
        <SettingsLoading label="Loading categories…" />
      ) : (
        <>
          <form
            className="space-y-2"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Label htmlFor="new-category">Add a category</Label>
            <div className="flex gap-2">
              <Input
                id="new-category"
                placeholder="For example Hardware"
                className="h-11"
                maxLength={MAX_NAME}
                value={draft}
                aria-invalid={!!addError}
                aria-describedby={addError ? 'new-category-error' : undefined}
                onChange={(e) => { setDraft(e.target.value); if (addError) setAddError(null); }}
              />
              <Button type="submit" className="min-h-[44px]">
                <Plus className="mr-2 h-4 w-4" aria-hidden={true} />
                Add
              </Button>
            </div>
            {addError && <p id="new-category-error" className="text-sm text-destructive">{addError}</p>}
          </form>

          {rows.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center gap-2 p-10 text-center">
                <FolderOpen className="h-8 w-8 text-muted-foreground" aria-hidden={true} />
                <h2 className="font-medium">No categories yet</h2>
                <p className="text-sm text-muted-foreground">Add the first one above. Ticket forms need at least one.</p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="p-0">
                <ul className="divide-y">
                  {rows.map((row, index) => (
                    <li key={row.key} className="flex items-center gap-2 p-3">
                      <Input
                        aria-label={`Category ${index + 1} name`}
                        className="h-11 flex-1 border-transparent bg-transparent shadow-none hover:border-input focus-visible:border-input"
                        maxLength={MAX_NAME}
                        value={row.name}
                        onChange={(e) => setRows((current) => (current ?? []).map((r) => (r.key === row.key ? { ...r, name: e.target.value } : r)))}
                      />
                      <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label={`Move ${row.name} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                        <ArrowUp className="h-4 w-4" aria-hidden={true} />
                      </Button>
                      <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label={`Move ${row.name} down`} disabled={index === rows.length - 1} onClick={() => move(index, 1)}>
                        <ArrowDown className="h-4 w-4" aria-hidden={true} />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-11 w-11 text-destructive hover:text-destructive"
                        aria-label={`Remove ${row.name}`}
                        disabled={rows.length === 1}
                        onClick={() => setRows((current) => (current ?? []).filter((r) => r.key !== row.key))}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden={true} />
                      </Button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          <p className="text-sm text-muted-foreground">Tickets that already use a category keep their text if you rename or remove it here.</p>

          <FormAlert message={saveError} />

          <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t bg-background/95 py-4 backdrop-blur">
            <p role={problem ? 'alert' : 'status'} className={`text-sm ${problem ? 'text-destructive' : 'text-muted-foreground'}`}>
              {problem ?? (dirty ? 'You have unsaved changes.' : `${rows.length} ${rows.length === 1 ? 'category' : 'categories'}`)}
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                disabled={!dirty || saving}
                onClick={() => {
                  setRows(saved.map((name, i) => ({ key: i + 1, name })));
                  setNextKey(saved.length + 1);
                }}
              >
                Discard changes
              </Button>
              <Button type="button" className="min-h-[44px]" disabled={!dirty || saving || !!problem} onClick={save}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                Save categories
              </Button>
            </div>
          </div>
        </>
      )}
      <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
    </SettingsLayout>
  );
};

export default TicketCategoriesSettings;
