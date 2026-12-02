import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Key, Loader2, Plus } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { getErrorMessage } from '@/lib/form-errors';
import { LIMITS, ipList, focusFirstInvalidSoon } from '@/lib/validation';
import { SecretRevealDialog } from '@/components/settings/SecretRevealDialog';

interface ApiKey {
  id: string;
  name: string;
  description: string | null;
  key_prefix: string | null;
  scopes: string[];
  ip_whitelist: string[];
  expires_at: string | null;
  created_at: string;
  last_used_at: string | null;
  usage_count: number | null;
  is_active: boolean;
  revoked_at: string | null;
  /** requests per minute set on the key; null = the default */
  rate_limit_per_minute?: number | null;
  effective_rate_limit?: number;
}

const DEFAULT_RATE_LIMIT = 600;
const MAX_RATE_LIMIT = 100000;

/** Empty = use the default. Returns the number, null for the default, or an error text. */
const parseRateLimit = (text: string): { value: number | null } | { error: string } => {
  const t = text.trim();
  if (!t) return { value: null };
  const n = /^\d+$/.test(t) ? Number(t) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX_RATE_LIMIT) return { error: `Enter a whole number from 1 to ${MAX_RATE_LIMIT.toLocaleString()}, or leave it empty for the default.` };
  return { value: n };
};

const unwrap = <T,>(res: unknown): T => ((res as { data?: T } | null)?.data ?? res) as T;

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');

const SCOPE_LABELS: Record<string, string> = {
  'tickets:write': 'Create and edit tickets',
  'tickets:read': 'Read tickets',
  'workflows:run': 'Run workflows',
  // used by the MCP server only (Integrations > AI assistants)
  'kb:read': 'Search the knowledge base',
  'metrics:read': 'Read support metrics',
  'users:read': 'Look up people',
};
const scopeLabel = (s: string) => SCOPE_LABELS[s] ?? s;

export const ApiKeysSettings: React.FC = () => {
  const { confirm, confirmDialog } = useConfirm();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [write, setWrite] = useState(false);
  const [runWorkflows, setRunWorkflows] = useState(false);
  const [expires, setExpires] = useState('');
  const [ips, setIps] = useState('');
  const [rate, setRate] = useState('');
  const [defaultRate, setDefaultRate] = useState(DEFAULT_RATE_LIMIT);
  const [editing, setEditing] = useState<ApiKey | null>(null);
  const [editRate, setEditRate] = useState('');
  const [editProblem, setEditProblem] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [problems, setProblems] = useState<{ name?: string; expires?: string; ips?: string; rate?: string }>({});
  const formRef = React.useRef<HTMLFormElement>(null);
  const [created, setCreated] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.request('/api/api-keys', { method: 'GET' });
      setKeys(unwrap<ApiKey[]>(res) || []);
      const fallback = (res as { rate_limit?: { default_per_minute?: number } } | null)?.rate_limit?.default_per_minute;
      if (typeof fallback === 'number' && fallback > 0) setDefaultRate(fallback);
    } catch (e) {
      setError(getErrorMessage(e, "Couldn't load API keys."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const reset = () => { setName(''); setWrite(false); setRunWorkflows(false); setExpires(''); setIps(''); setRate(''); setFormError(null); setProblems({}); };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const found: typeof problems = {};
    if (!name.trim()) found.name = 'Give the key a name so you can recognise it later.';
    if (expires && new Date(`${expires}T23:59:59`).getTime() < Date.now()) found.expires = 'Choose a date that is today or later.';
    const ipProblem = ipList(ips);
    if (ipProblem) found.ips = ipProblem;
    const parsedRate = parseRateLimit(rate);
    if ('error' in parsedRate) found.rate = parsedRate.error;
    setProblems(found);
    if (Object.keys(found).length > 0) { focusFirstInvalidSoon(formRef.current); return; }
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
        scopes: [...(write ? ['tickets:read', 'tickets:write'] : ['tickets:read']), ...(runWorkflows ? ['workflows:run'] : [])],
      };
      if (expires) body.expires_at = new Date(`${expires}T23:59:59`).toISOString();
      const list = ips.split(/[\s,]+/).filter(Boolean);
      if (list.length) body.ip_whitelist = list;
      if ('value' in parsedRate && parsedRate.value !== null) body.rate_limit_per_minute = parsedRate.value;
      const res = unwrap<{ api_key: string }>(await apiClient.request('/api/api-keys', { method: 'POST', body: JSON.stringify(body) }));
      setShowCreate(false);
      reset();
      setCreated(res.api_key);
      await load();
    } catch (err) {
      setFormError(getErrorMessage(err, "We couldn't create the key. Your settings are still here. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const revoke = async (key: ApiKey) => {
    const ok = await confirm({
      title: `Revoke "${key.name}"?`,
      description: 'Anything using this key stops working immediately. This cannot be undone.',
      confirmLabel: 'Revoke key',
      destructive: true,
    });
    if (!ok) return;
    try {
      await apiClient.request(`/api/api-keys/${key.id}`, { method: 'DELETE' });
      toast.success('Key revoked');
      await load();
    } catch (err) {
      toast.error("Couldn't revoke the key", getErrorMessage(err, 'Try again.'));
    }
  };

  const openEdit = (key: ApiKey) => {
    setEditing(key);
    setEditRate(key.rate_limit_per_minute ? String(key.rate_limit_per_minute) : '');
    setEditProblem(null);
  };

  const saveRate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const parsed = parseRateLimit(editRate);
    if ('error' in parsed) { setEditProblem(parsed.error); return; }
    setEditSaving(true);
    try {
      await apiClient.request(`/api/api-keys/${editing.id}`, { method: 'PATCH', body: JSON.stringify({ rate_limit_per_minute: parsed.value }) });
      toast.success('Rate limit saved', parsed.value ? `${parsed.value.toLocaleString()} requests per minute.` : `Back to the default of ${defaultRate.toLocaleString()} requests per minute.`);
      setEditing(null);
      await load();
    } catch (err) {
      setEditProblem(getErrorMessage(err, "We couldn't save the limit. Try again."));
    } finally {
      setEditSaving(false);
    }
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-flowticket-host';

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <CardTitle>API keys</CardTitle>
              <CardDescription>
                Let scripts and other systems read or create tickets in your organization. A key can only use the tickets API, and only for this organization.
              </CardDescription>
            </div>
            <Button className="min-h-[44px]" onClick={() => setShowCreate(true)}>
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" /> New key
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {loading ? (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading API keys…
            </div>
          ) : error ? (
            <div className="flex items-center gap-3 text-sm text-destructive">
              {error} <Button variant="outline" size="sm" onClick={load}>Try again</Button>
            </div>
          ) : keys.length === 0 ? (
            <div className="py-8 text-center">
              <Key className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">No API keys yet.</p>
            </div>
          ) : (
            <div className="relative overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Key</TableHead>
                    <TableHead>Access</TableHead>
                    <TableHead>Rate limit</TableHead>
                    <TableHead>Last used</TableHead>
                    <TableHead>Expires</TableHead>
                    <TableHead><span className="sr-only">Actions</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {keys.map((k) => {
                    const revoked = !k.is_active || !!k.revoked_at;
                    const expired = !!k.expires_at && new Date(k.expires_at) < new Date();
                    return (
                      <TableRow key={k.id} className={revoked || expired ? 'opacity-60' : undefined}>
                        <TableCell className="font-medium">
                          {k.name}
                          {revoked && <Badge variant="secondary" className="ml-2">Revoked</Badge>}
                          {!revoked && expired && <Badge variant="secondary" className="ml-2">Expired</Badge>}
                        </TableCell>
                        <TableCell className="font-mono text-sm">{k.key_prefix ? `${k.key_prefix}…` : 'Hidden'}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {(k.scopes || []).filter((s) => s !== 'tickets:read' || !(k.scopes || []).includes('tickets:write')).map((s) => (
                              <Badge key={s} variant="outline">{scopeLabel(s)}</Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className="whitespace-nowrap">{(k.effective_rate_limit ?? k.rate_limit_per_minute ?? defaultRate).toLocaleString()} per minute</span>
                          {!k.rate_limit_per_minute && <span className="block text-xs text-muted-foreground">Default</span>}
                        </TableCell>
                        <TableCell>{fmt(k.last_used_at)}</TableCell>
                        <TableCell>{k.expires_at ? fmt(k.expires_at) : 'Never'}</TableCell>
                        <TableCell className="text-right">
                          {!revoked && (
                            <div className="flex justify-end gap-2">
                              <Button variant="outline" className="min-h-[44px]" onClick={() => openEdit(k)} aria-label={`Change the rate limit of ${k.name}`}>
                                Rate limit
                              </Button>
                              <Button variant="outline" className="min-h-[44px] text-destructive hover:text-destructive" onClick={() => revoke(k)}>
                                Revoke
                              </Button>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          <div className="rounded-md border bg-muted/40 p-4 text-sm">
            <p className="mb-2 font-medium">Using a key</p>
            <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs">{`curl ${origin}/api/tickets \\
  -H "X-API-Key: ft_your_key_here"`}</pre>
            <p className="mt-2 text-muted-foreground">
              You can also send it as <code>Authorization: Bearer ft_…</code>. Tickets created with a key are attributed to the person who created the key.
            </p>
            <p className="mt-2 text-muted-foreground">
              Each key may make {defaultRate.toLocaleString()} requests per minute unless you change it. Above the limit the answer is <code>429</code> with a <code>Retry-After</code> header. A key with the create and edit ability can also attach files: <code>POST /api/tickets/&lt;id&gt;/attachments</code>.
            </p>
          </div>
        </CardContent>
      </Card>

      <Dialog open={showCreate} onOpenChange={(o) => { if (!o) { setShowCreate(false); reset(); } }}>
        <DialogContent className="max-w-lg">
          <form ref={formRef} onSubmit={create} noValidate className="space-y-5">
            <DialogHeader>
              <DialogTitle>New API key</DialogTitle>
              <DialogDescription>The key is shown once after you create it.</DialogDescription>
            </DialogHeader>
            <FormField label="Name" id="key-name" required error={problems.name}>
              {(f) => <Input {...f} className="min-h-[44px]" value={name} maxLength={LIMITS.short} placeholder="CI pipeline" autoComplete="off" onChange={(e) => { setName(e.target.value); setProblems((p) => ({ ...p, name: undefined })); }} />}
            </FormField>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Access</legend>
              <div className="flex items-center gap-2">
                <Checkbox id="scope-read" checked disabled />
                <Label htmlFor="scope-read">Read tickets</Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox id="scope-write" checked={write} onCheckedChange={(c) => setWrite(c === true)} />
                <Label htmlFor="scope-write">Create, update and delete tickets</Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox id="scope-workflows" checked={runWorkflows} onCheckedChange={(c) => setRunWorkflows(c === true)} />
                <Label htmlFor="scope-workflows">Run workflows (API call trigger)</Label>
              </div>
            </fieldset>
            <FormField label="Expires (optional)" id="key-expires" error={problems.expires}>
              {(f) => <Input {...f} type="date" className="min-h-[44px] w-48" value={expires} min={new Date().toISOString().slice(0, 10)} onChange={(e) => { setExpires(e.target.value); setProblems((p) => ({ ...p, expires: undefined })); }} />}
            </FormField>
            <FormField label="Requests per minute (optional)" id="key-rate" error={problems.rate} hint={`Leave empty for the default of ${defaultRate.toLocaleString()}. Above the limit the key gets a "too many requests" answer until the minute is over.`}>
              {(f) => <Input {...f} className="min-h-[44px] w-40" inputMode="numeric" value={rate} placeholder={String(defaultRate)} autoComplete="off" onChange={(e) => { setRate(e.target.value); setProblems((p) => ({ ...p, rate: undefined })); }} />}
            </FormField>
            <FormField label="Allowed IP addresses (optional)" id="key-ips" error={problems.ips} hint="Leave empty to allow any address. Separate several with commas or new lines.">
              {(f) => <Textarea {...f} value={ips} maxLength={LIMITS.summary} placeholder="203.0.113.10, 198.51.100.7" onChange={(e) => { setIps(e.target.value); setProblems((p) => ({ ...p, ips: undefined })); }} />}
            </FormField>
            <FormAlert message={formError} />
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => { setShowCreate(false); reset(); }} disabled={saving}>Cancel</Button>
              <Button type="submit" className="min-h-[44px]" disabled={saving}>{saving ? 'Creating…' : 'Create key'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-md">
          <form onSubmit={saveRate} noValidate className="space-y-5">
            <DialogHeader>
              <DialogTitle>Rate limit for "{editing?.name}"</DialogTitle>
              <DialogDescription>How many requests this key may make per minute. It takes effect on the next request.</DialogDescription>
            </DialogHeader>
            <FormField label="Requests per minute" id="edit-key-rate" error={editProblem ?? undefined} hint={`Leave empty to use the default of ${defaultRate.toLocaleString()}.`}>
              {(f) => <Input {...f} className="min-h-[44px] w-40" inputMode="numeric" value={editRate} placeholder={String(defaultRate)} autoComplete="off" onChange={(e) => { setEditRate(e.target.value); setEditProblem(null); }} />}
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setEditing(null)} disabled={editSaving}>Cancel</Button>
              <Button type="submit" className="min-h-[44px]" disabled={editSaving}>{editSaving ? 'Saving…' : 'Save limit'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <SecretRevealDialog
        open={created !== null}
        title="Your new API key"
        description="Use it in the X-API-Key header of requests to /api/tickets."
        secret={created ?? ''}
        onClose={() => setCreated(null)}
      />
      {confirmDialog}
    </div>
  );
};

export default ApiKeysSettings;
