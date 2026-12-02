import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { getErrorMessage } from '@/lib/form-errors';
import { LIMITS, url as urlFormatError, focusFirstInvalidSoon } from '@/lib/validation';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Loader2, Plus, Webhook } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { SecretRevealDialog } from '@/components/settings/SecretRevealDialog';

interface WebhookSub {
  id: string;
  name: string;
  url: string;
  events: string[];
  is_active: boolean;
  secret_hint: string | null;
  last_delivery_at: string | null;
  last_status_code: number | null;
  consecutive_failures: number;
}

interface Attempt {
  id: number;
  delivery_id: string;
  event_type: string;
  attempt_no: number;
  status_code: number | null;
  error: string | null;
  duration_ms: number | null;
  attempted_at: string;
  delivery_status: 'pending' | 'retrying' | 'success' | 'failed';
  next_attempt_at: string | null;
  is_test: boolean;
}

const EVENT_LABELS: Record<string, string> = {
  'ticket.created': 'Ticket created',
  'ticket.updated': 'Ticket updated',
  'ticket.resolved': 'Ticket resolved',
  'ticket.closed': 'Ticket closed',
  'ticket.deleted': 'Ticket deleted',
};
const ALL_EVENTS = Object.keys(EVENT_LABELS);

const unwrap = <T,>(res: unknown): T => ((res as { data?: T } | null)?.data ?? res) as T;
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }) : 'Never');

export const OutboundWebhooksSettings: React.FC = () => {
  const { confirm, confirmDialog } = useConfirm();
  const [hooks, setHooks] = useState<WebhookSub[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editing, setEditing] = useState<WebhookSub | 'new' | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(ALL_EVENTS);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [problems, setProblems] = useState<{ name?: string; url?: string; events?: string }>({});
  const formRef = React.useRef<HTMLFormElement>(null);

  const [secret, setSecret] = useState<{ value: string; title: string } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [log, setLog] = useState<{ hook: WebhookSub; attempts: Attempt[] | null; error?: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setHooks(unwrap<WebhookSub[]>(await apiClient.request('/api/webhooks', { method: 'GET' })) || []);
    } catch (e) {
      setError(getErrorMessage(e, "Couldn't load webhooks."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const openEditor = (hook: WebhookSub | 'new') => {
    setEditing(hook);
    setFormError(null);
    setProblems({});
    if (hook === 'new') { setName(''); setUrl(''); setEvents(ALL_EVENTS); }
    else { setName(hook.name); setUrl(hook.url); setEvents(hook.events); }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const found: typeof problems = {};
    if (!name.trim()) found.name = 'Enter a name.';
    if (!url.trim()) found.url = 'Enter the URL that should receive events.';
    else if (urlFormatError(url, ['https:'])) found.url = 'Enter a full web address that starts with https://. Webhooks must use HTTPS.';
    if (events.length === 0) found.events = 'Choose at least one event.';
    setProblems(found);
    setFormError(null);
    if (Object.keys(found).length > 0) { focusFirstInvalidSoon(formRef.current); return; }
    setSaving(true);
    try {
      const body = JSON.stringify({ name: name.trim(), url: url.trim(), events });
      if (editing === 'new') {
        const created = unwrap<WebhookSub & { secret: string }>(await apiClient.request('/api/webhooks', { method: 'POST', body }));
        setSecret({ value: created.secret, title: 'Your webhook signing secret' });
      } else if (editing) {
        await apiClient.request(`/api/webhooks/${editing.id}`, { method: 'PUT', body });
        toast.success('Webhook updated');
      }
      setEditing(null);
      await load();
    } catch (err) {
      setFormError(getErrorMessage(err, "Couldn't save the webhook."));
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (hook: WebhookSub, active: boolean) => {
    setHooks((prev) => prev.map((h) => (h.id === hook.id ? { ...h, is_active: active } : h)));
    try {
      await apiClient.request(`/api/webhooks/${hook.id}`, { method: 'PUT', body: JSON.stringify({ is_active: active }) });
    } catch (err) {
      toast.error("Couldn't change the webhook", getErrorMessage(err, 'Try again.'));
      await load();
    }
  };

  const remove = async (hook: WebhookSub) => {
    const ok = await confirm({
      title: `Delete "${hook.name}"?`,
      description: 'Events stop being sent to this URL and its delivery history is removed.',
      confirmLabel: 'Delete webhook',
      destructive: true,
    });
    if (!ok) return;
    try {
      await apiClient.request(`/api/webhooks/${hook.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      toast.error("Couldn't delete the webhook", getErrorMessage(err, 'Try again.'));
    }
  };

  const rotate = async (hook: WebhookSub) => {
    const ok = await confirm({
      title: `Generate a new secret for "${hook.name}"?`,
      description: 'The current secret stops verifying new deliveries as soon as you do this. Update your receiver with the new secret.',
      confirmLabel: 'Generate new secret',
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = unwrap<{ secret: string }>(await apiClient.request(`/api/webhooks/${hook.id}/rotate-secret`, { method: 'POST' }));
      setSecret({ value: res.secret, title: 'Your new webhook secret' });
      await load();
    } catch (err) {
      toast.error("Couldn't generate a new secret", getErrorMessage(err, 'Try again.'));
    }
  };

  const sendTest = async (hook: WebhookSub) => {
    setTestingId(hook.id);
    try {
      const res = unwrap<{ success: boolean; status_code: number | null; error: string | null }>(
        await apiClient.request(`/api/webhooks/${hook.id}/test`, { method: 'POST' })
      );
      if (res.success) toast.success('Test event delivered', `Your endpoint answered HTTP ${res.status_code}.`);
      else toast.error('Test event failed', res.error || 'No response from your endpoint.');
      await load();
    } catch (err) {
      toast.error("Couldn't send the test event", getErrorMessage(err, 'Try again.'));
    } finally {
      setTestingId(null);
    }
  };

  const showLog = async (hook: WebhookSub) => {
    setLog({ hook, attempts: null });
    try {
      const attempts = unwrap<Attempt[]>(await apiClient.request(`/api/webhooks/${hook.id}/deliveries?limit=50`, { method: 'GET' })) || [];
      setLog({ hook, attempts });
    } catch (err) {
      setLog({ hook, attempts: [], error: getErrorMessage(err, "Couldn't load deliveries.") });
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <CardTitle>Webhooks</CardTitle>
              <CardDescription>
                Send an HTTPS request to your own system when a ticket is created, updated, resolved, closed or deleted. Requests are signed so you can verify they came from FlowTicket.
              </CardDescription>
            </div>
            <Button className="min-h-[44px]" onClick={() => openEditor('new')}>
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" /> Add webhook
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading webhooks…
            </div>
          ) : error ? (
            <div className="flex items-center gap-3 text-sm text-destructive">
              {error} <Button variant="outline" size="sm" onClick={load}>Try again</Button>
            </div>
          ) : hooks.length === 0 ? (
            <div className="py-8 text-center">
              <Webhook className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">No webhooks yet.</p>
            </div>
          ) : (
            <div className="relative overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Events</TableHead>
                    <TableHead>Last delivery</TableHead>
                    <TableHead>Active</TableHead>
                    <TableHead><span className="sr-only">Actions</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {hooks.map((h) => (
                    <TableRow key={h.id}>
                      <TableCell>
                        <div className="font-medium">{h.name}</div>
                        <div className="max-w-[18rem] truncate text-xs text-muted-foreground" title={h.url}>{h.url}</div>
                        <div className="text-xs text-muted-foreground">Secret {h.secret_hint}</div>
                      </TableCell>
                      <TableCell>
                        <div className="flex max-w-[16rem] flex-wrap gap-1">
                          {h.events.map((e) => <Badge key={e} variant="outline">{EVENT_LABELS[e] ?? e}</Badge>)}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">
                        {h.last_delivery_at ? (
                          <>
                            <div>{fmt(h.last_delivery_at)}</div>
                            <Badge variant="outline" className={h.last_status_code && h.last_status_code >= 200 && h.last_status_code < 300 ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'border-destructive/30 bg-destructive/10 text-destructive'}>
                              {h.last_status_code ? `HTTP ${h.last_status_code}` : 'No response'}
                            </Badge>
                            {h.consecutive_failures > 1 && <div className="text-xs text-destructive">{h.consecutive_failures} failures in a row</div>}
                          </>
                        ) : 'Never'}
                      </TableCell>
                      <TableCell>
                        <Switch checked={h.is_active} onCheckedChange={(c) => toggle(h, c)} aria-label={`${h.name} active`} />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button variant="outline" className="min-h-[44px]" disabled={testingId === h.id} onClick={() => sendTest(h)}>
                            {testingId === h.id ? 'Sending…' : 'Send test'}
                          </Button>
                          <Button variant="outline" className="min-h-[44px]" onClick={() => showLog(h)}>Deliveries</Button>
                          <Button variant="outline" className="min-h-[44px]" onClick={() => openEditor(h)}>Edit</Button>
                          <Button variant="outline" className="min-h-[44px]" onClick={() => rotate(h)}>New secret</Button>
                          <Button variant="outline" className="min-h-[44px] text-destructive hover:text-destructive" onClick={() => remove(h)}>Delete</Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-lg">
          <form ref={formRef} onSubmit={save} noValidate className="space-y-5">
            <DialogHeader>
              <DialogTitle>{editing === 'new' ? 'Add webhook' : 'Edit webhook'}</DialogTitle>
              <DialogDescription>
                {editing === 'new' ? 'A signing secret is generated and shown once after you save.' : 'Changes apply to events from now on.'}
              </DialogDescription>
            </DialogHeader>
            <FormField label="Name" id="wh-name" required error={problems.name}>
              {(f) => <Input {...f} className="min-h-[44px]" value={name} maxLength={LIMITS.short} placeholder="Ticket sync" autoComplete="off" onChange={(e) => { setName(e.target.value); setProblems((p) => ({ ...p, name: undefined })); }} />}
            </FormField>
            <FormField label="Endpoint URL" id="wh-url" required error={problems.url} hint="Must use HTTPS and be reachable from the internet. Internal and private addresses are refused.">
              {(f) => <Input {...f} className="min-h-[44px]" type="url" inputMode="url" autoCapitalize="none" spellCheck={false} maxLength={LIMITS.url} value={url} placeholder="https://example.com/hooks/flowticket" onChange={(e) => { setUrl(e.target.value); setProblems((p) => ({ ...p, url: undefined })); }} />}
            </FormField>
            <fieldset className="space-y-2" aria-describedby={problems.events ? 'wh-events-error' : undefined}>
              <legend className="text-sm font-medium">Events<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></legend>
              {ALL_EVENTS.map((ev) => (
                <div key={ev} className="flex items-center gap-2">
                  <Checkbox
                    id={`ev-${ev}`}
                    checked={events.includes(ev)}
                    onCheckedChange={(c) => { setProblems((p) => ({ ...p, events: undefined })); setEvents((prev) => (c === true ? [...new Set([...prev, ev])] : prev.filter((x) => x !== ev))); }}
                  />
                  <Label htmlFor={`ev-${ev}`}>{EVENT_LABELS[ev]} <span className="font-mono text-xs text-muted-foreground">{ev}</span></Label>
                </div>
              ))}
              {problems.events && <p id="wh-events-error" className="text-sm text-destructive">{problems.events}</p>}
            </fieldset>
            <FormAlert message={formError} />
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setEditing(null)} disabled={saving}>Cancel</Button>
              <Button type="submit" className="min-h-[44px]" disabled={saving}>{saving ? 'Saving…' : editing === 'new' ? 'Add webhook' : 'Save changes'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={log !== null} onOpenChange={(o) => { if (!o) setLog(null); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Deliveries for {log?.hook.name}</DialogTitle>
            <DialogDescription>The last 50 attempts, newest first. Failed deliveries are retried up to 5 more times (after 1 minute, 5 minutes, 15 minutes, 1 hour and 6 hours).</DialogDescription>
          </DialogHeader>
          {log?.attempts === null ? (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading…</div>
          ) : log?.error ? (
            <p className="text-sm text-destructive">{log.error}</p>
          ) : (log?.attempts ?? []).length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Nothing has been sent to this webhook yet.</p>
          ) : (
            <div className="max-h-[60vh] overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Event</TableHead>
                    <TableHead>Attempt</TableHead>
                    <TableHead>Result</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {log?.attempts?.map((a) => {
                    const ok = a.status_code != null && a.status_code >= 200 && a.status_code < 300;
                    return (
                      <TableRow key={a.id}>
                        <TableCell className="whitespace-nowrap text-sm">{fmt(a.attempted_at)}</TableCell>
                        <TableCell className="font-mono text-xs">{a.event_type}</TableCell>
                        <TableCell>{a.attempt_no}</TableCell>
                        <TableCell className="text-sm">
                          <Badge variant="outline" className={ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'border-destructive/30 bg-destructive/10 text-destructive'}>
                            {a.status_code ? `HTTP ${a.status_code}` : 'No response'}
                          </Badge>
                          {a.error && !ok && <div className="mt-1 text-xs text-muted-foreground">{a.error}</div>}
                          {a.delivery_status === 'retrying' && a.next_attempt_at && <div className="mt-1 text-xs text-muted-foreground">Retrying {fmt(a.next_attempt_at)}</div>}
                          {a.delivery_status === 'failed' && !ok && <div className="mt-1 text-xs text-muted-foreground">Gave up</div>}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <SecretRevealDialog
        open={secret !== null}
        title={secret?.title ?? ''}
        description="Use it to verify the X-Webhook-Signature header on every request we send."
        secret={secret?.value ?? ''}
        onClose={() => setSecret(null)}
      />
      {confirmDialog}
    </div>
  );
};

export default OutboundWebhooksSettings;
