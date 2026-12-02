import React, { useEffect, useRef, useState } from 'react';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getErrorMessage } from '@/lib/form-errors';
import { focusFirstInvalidSoon } from '@/lib/validation';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { cannedResponsesApi, type CannedPlaceholder, type CannedResponse } from '@/services/ticketFeaturesService';

const TITLE_MAX = 200;
const BODY_MAX = 10000;

interface CannedResponseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The response being edited, or null to create one. */
  response: CannedResponse | null;
  /** Shared responses can only be created by administrators. */
  canCreateShared: boolean;
  placeholders: CannedPlaceholder[];
  onSaved: (saved: CannedResponse) => void;
}

/** Create / edit a canned response. Closing with unsaved changes asks first. */
export const CannedResponseDialog: React.FC<CannedResponseDialogProps> = ({ open, onOpenChange, response, canCreateShared, placeholders, onSaved }) => {
  const { confirm, confirmDialog } = useConfirm();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [scope, setScope] = useState<'shared' | 'personal'>('personal');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (open) {
      setTitle(response?.title ?? '');
      setBody(response?.body ?? '');
      setScope(response?.scope ?? 'personal');
      setError(null);
      setSaving(false);
      setTouched(false);
    }
  }, [open, response]);

  const dirty = open && (title !== (response?.title ?? '') || body !== (response?.body ?? '') || (!response && scope !== 'personal'));
  const titleError = touched && !title.trim() ? 'Enter a title.' : null;
  const bodyError = touched && !body.trim() ? 'Enter the text of the response.' : null;

  const requestClose = async () => {
    if (saving) return;
    if (dirty && !(await confirm({ title: 'Discard your changes?', description: "What you typed won't be saved.", confirmLabel: 'Discard changes', destructive: true }))) return;
    onOpenChange(false);
  };

  const insertPlaceholder = (key: string) => {
    const token = `{{${key}}}`;
    const el = bodyRef.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    const next = body.slice(0, start) + token + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!title.trim() || !body.trim()) { focusFirstInvalidSoon(); return; }
    setSaving(true);
    setError(null);
    try {
      const saved = response
        ? await cannedResponsesApi.update(response.id, { title: title.trim(), body: body.trim() })
        : await cannedResponsesApi.create({ title: title.trim(), body: body.trim(), scope });
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setError(getErrorMessage(err, "The response couldn't be saved. What you typed is still here. Try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => { if (!next) void requestClose(); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <form onSubmit={handleSave} className="space-y-4" noValidate>
            <DialogHeader>
              <DialogTitle>{response ? 'Edit canned response' : 'New canned response'}</DialogTitle>
              <DialogDescription>Agents insert it into a reply with the placeholders filled in for the ticket.</DialogDescription>
            </DialogHeader>

            <div className="space-y-2">
              <Label htmlFor="canned-title">Title<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></Label>
              <Input id="canned-title" className="h-11" value={title} maxLength={TITLE_MAX} onChange={(e) => setTitle(e.target.value)} aria-required="true" aria-invalid={!!titleError} aria-describedby={titleError ? 'canned-title-error' : undefined} />
              {titleError && <p id="canned-title-error" className="text-sm text-destructive">{titleError}</p>}
            </div>

            {!response && (
              <div className="space-y-2">
                <Label htmlFor="canned-scope">Who can use it</Label>
                <Select value={scope} onValueChange={(v) => setScope(v as 'shared' | 'personal')}>
                  <SelectTrigger id="canned-scope" className="h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="personal">Only me</SelectItem>
                    {canCreateShared && <SelectItem value="shared">Everyone on the team</SelectItem>}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="canned-body">Response<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></Label>
              <Textarea
                id="canned-body"
                ref={bodyRef}
                rows={8}
                value={body}
                maxLength={BODY_MAX}
                onChange={(e) => setBody(e.target.value)}
                aria-required="true"
                aria-invalid={!!bodyError}
                aria-describedby={bodyError ? 'canned-body-error' : 'canned-body-help'}
              />
              {bodyError ? (
                <p id="canned-body-error" className="text-sm text-destructive">{bodyError}</p>
              ) : (
                <p id="canned-body-help" className="text-xs text-muted-foreground">Insert a placeholder at the cursor:</p>
              )}
              <div className="flex flex-wrap gap-2">
                {placeholders.map((p) => (
                  <Button key={p.key} type="button" variant="outline" size="sm" className="min-h-[44px] font-mono text-xs" title={p.description} onClick={() => insertPlaceholder(p.key)}>
                    {`{{${p.key}}}`}
                  </Button>
                ))}
              </div>
            </div>

            {error && (
              <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>
            )}

            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => void requestClose()} disabled={saving}>Cancel</Button>
              <Button type="submit" className="min-h-[44px]" disabled={saving}>
                {saving ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />Saving…</>) : 'Save response'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </>
  );
};

export default CannedResponseDialog;
