import React, { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  createAssistantKey, listMembers, roleLabel, SCOPE_OPTIONS,
  type Member,
} from './mcpServerApi';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Called with the new key (shown once by the parent) after it was created. */
  onCreated: (apiKey: string) => void;
}

const DEFAULT_SCOPES = SCOPE_OPTIONS.filter((s) => s.defaultOn).map((s) => s.id);
const SELECT_CLASS = 'h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** "Connect an assistant": name, what it may do (read-only by default), who it acts as. */
export const McpCreateKeyDialog = ({ open, onClose, onCreated }: Props) => {
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(DEFAULT_SCOPES);
  const [actsAs, setActsAs] = useState('');
  const [expires, setExpires] = useState('');
  const [members, setMembers] = useState<Member[] | null>(null);
  const [membersError, setMembersError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || members) return;
    listMembers().then(setMembers).catch(() => { setMembersError(true); setMembers([]); });
  }, [open, members]);

  const reset = () => { setName(''); setScopes(DEFAULT_SCOPES); setActsAs(''); setExpires(''); setError(null); };
  const close = () => { reset(); onClose(); };

  const actor = members?.find((m) => m.id === actsAs) ?? null;
  const customerKey = actor ? roleLabel(actor.role) === 'customer' : false;
  const options = useMemo(
    () => SCOPE_OPTIONS.filter((s) => !(customerKey && s.staffOnly)),
    [customerKey]
  );
  const effective = useMemo(() => scopes.filter((s) => options.some((o) => o.id === s)), [scopes, options]);

  const toggle = (id: string, on: boolean) => setScopes((prev) => (on ? [...new Set([...prev, id])] : prev.filter((s) => s !== id)));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setError('Give the assistant a name so you can recognise its key later, for example "Claude Desktop (Sam)".'); return; }
    if (effective.length === 0) { setError('Choose at least one thing the assistant may do.'); return; }
    setSaving(true);
    setError(null);
    try {
      const created = await createAssistantKey({ name, scopes: effective, actsAsUserId: actsAs || null, expiresOn: expires || undefined });
      reset();
      onCreated(created.api_key);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't create the key. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) close(); }}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <form onSubmit={submit} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle>Connect an assistant</DialogTitle>
            <DialogDescription>Create a key for one assistant. It can only do what you tick below, and you can revoke it at any time.</DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="mcp-key-name">Name</Label>
            <Input id="mcp-key-name" className="h-11" value={name} maxLength={120} placeholder="Claude Desktop (Sam)" onChange={(e) => setName(e.target.value)} aria-invalid={!!error && !name.trim()} autoFocus />
          </div>

          <div className="space-y-2">
            <Label htmlFor="mcp-key-actas">Acts as</Label>
            <select id="mcp-key-actas" className={SELECT_CLASS} value={actsAs} onChange={(e) => setActsAs(e.target.value)} disabled={members === null}>
              <option value="">Me: same access as my account, as an agent</option>
              {(members ?? []).map((m) => (
                <option key={m.id} value={m.id}>{m.name} ({roleLabel(m.role)})</option>
              ))}
            </select>
            <p className="text-sm text-muted-foreground">
              {membersError
                ? "People couldn't be loaded, so the key will act as you."
                : customerKey
                  ? 'This key sees only that customer\'s own tickets and published articles, and can never post internal notes.'
                  : 'Pick a customer to give an assistant the view of a single customer. Staff keys never act as an administrator.'}
            </p>
          </div>

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">What it may do</legend>
            {options.map((s) => (
              <div key={s.id} className="flex items-start gap-3">
                <Checkbox id={`mcp-scope-${s.id}`} className="mt-1 h-5 w-5" checked={scopes.includes(s.id)} onCheckedChange={(c) => toggle(s.id, c === true)} />
                <Label htmlFor={`mcp-scope-${s.id}`} className="min-h-6 cursor-pointer space-y-0.5 font-normal">
                  <span className="block font-medium">{s.label}</span>
                  <span className="block text-sm text-muted-foreground">{s.hint}</span>
                </Label>
              </div>
            ))}
          </fieldset>

          <div className="space-y-2">
            <Label htmlFor="mcp-key-expires">Expires (optional)</Label>
            <Input id="mcp-key-expires" type="date" className="h-11 w-48" value={expires} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setExpires(e.target.value)} />
          </div>

          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" className="min-h-11" onClick={close} disabled={saving}>Cancel</Button>
            <Button type="submit" className="min-h-11" disabled={saving}>{saving ? 'Creating…' : 'Create key'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
