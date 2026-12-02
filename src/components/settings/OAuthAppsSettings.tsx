import React, { useCallback, useEffect, useState } from 'react';
import { AppWindow, KeyRound, Loader2, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { getErrorMessage } from '@/lib/form-errors';
import { LIMITS, isValidUrl, focusFirstInvalidSoon } from '@/lib/validation';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { SecretRevealDialog } from '@/components/settings/SecretRevealDialog';
import { apiClient } from '@/lib/api-client';
import { formatDateTime } from '@/lib/datetime';

interface OAuthApp {
  id: string;
  client_id: string;
  name: string;
  description: string | null;
  redirect_uris: string[];
  scopes: string[];
  is_active: boolean;
  created_at: string;
  last_token_issued_at: string | null;
  active_tokens: number;
}

const SCOPES: Array<{ value: string; label: string }> = [
  { value: 'tickets:read', label: 'Read tickets' },
  { value: 'tickets:write', label: 'Create, update and delete tickets' },
  { value: 'workflows:run', label: 'Run workflows' },
];

const unwrap = <T,>(res: unknown): T => ((res as { data?: T } | null)?.data ?? res) as T;
const message = (e: unknown) => getErrorMessage(e, 'Try again.');

/** https, or http for localhost only; no fragment (what the server accepts) */
const redirectProblem = (uri: string): string | undefined => {
  if (!isValidUrl(uri)) return `"${uri.length > 40 ? `${uri.slice(0, 40)}...` : uri}" is not a full web address. Start it with https://.`;
  const u = new URL(uri);
  if (u.hash) return 'Redirect URLs cannot contain a # fragment.';
  if (u.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return 'Use https. Plain http is only allowed for localhost.';
  return undefined;
};

const emptyForm = { name: '', description: '', redirectUris: '', scopes: ['tickets:read'] as string[] };

/** Settings > API access: OAuth 2.0 applications (api-security service, /api/v2/oauth/applications). */
export const OAuthAppsSettings: React.FC = () => {
  const { confirm, confirmDialog } = useConfirm();
  const [apps, setApps] = useState<OAuthApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<OAuthApp | 'new' | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [problems, setProblems] = useState<{ name?: string; uris?: string; scopes?: string }>({});
  const formRef = React.useRef<HTMLFormElement>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ title: string; clientId: string; value: string } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setApps(unwrap<OAuthApp[]>(await apiClient.request('/api/oauth/applications')) || []);
    } catch (e) {
      setError(message(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const open = (target: OAuthApp | 'new') => {
    setFormError(null);
    setProblems({});
    setForm(target === 'new' ? emptyForm : { name: target.name, description: target.description || '', redirectUris: target.redirect_uris.join('\n'), scopes: target.scopes });
    setEditing(target);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const uris = form.redirectUris.split(/[\s,]+/).filter(Boolean);
    const found: typeof problems = {};
    if (!form.name.trim()) found.name = 'Give the application a name.';
    if (uris.length === 0) found.uris = 'Add at least one redirect URL, for example https://app.example.com/callback.';
    else found.uris = uris.map(redirectProblem).find(Boolean);
    if (!found.uris) delete found.uris;
    if (form.scopes.length === 0) found.scopes = 'Choose at least one permission.';
    setProblems(found);
    setFormError(null);
    if (Object.keys(found).length > 0) { focusFirstInvalidSoon(formRef.current); return; }
    setSaving(true);
    try {
      const body = JSON.stringify({ name: form.name.trim(), description: form.description.trim() || undefined, redirect_uris: uris, scopes: form.scopes });
      if (editing === 'new') {
        const created = unwrap<{ client_id: string; client_secret: string; name: string }>(await apiClient.request('/api/oauth/applications', { method: 'POST', body }));
        setSecret({ title: `Client secret for ${created.name}`, clientId: created.client_id, value: created.client_secret });
      } else if (editing) {
        await apiClient.request(`/api/oauth/applications/${editing.id}`, { method: 'PUT', body });
        toast.success('Application updated');
      }
      setEditing(null);
      await load();
    } catch (err) {
      setFormError(message(err));
    } finally {
      setSaving(false);
    }
  };

  const act = async (app: OAuthApp, work: () => Promise<void>, failure: string) => {
    setBusyId(app.id);
    try {
      await work();
      await load();
    } catch (err) {
      toast.error(failure, message(err));
    } finally {
      setBusyId(null);
    }
  };

  const toggle = (app: OAuthApp) =>
    act(app, async () => {
      await apiClient.request(`/api/oauth/applications/${app.id}`, { method: 'PUT', body: JSON.stringify({ is_active: !app.is_active }) });
      toast.success(app.is_active ? 'Application disabled' : 'Application enabled');
    }, "Couldn't change the application");

  const rotate = async (app: OAuthApp) => {
    const ok = await confirm({
      title: `Create a new secret for “${app.name}”?`,
      description: 'The current secret stops working at once. Update the application that uses it.',
      confirmLabel: 'Create new secret',
      destructive: true,
    });
    if (!ok) return;
    await act(app, async () => {
      const res = unwrap<{ client_id: string; client_secret: string }>(await apiClient.request(`/api/oauth/applications/${app.id}/rotate-secret`, { method: 'POST' }));
      setSecret({ title: `New client secret for ${app.name}`, clientId: res.client_id, value: res.client_secret });
    }, "Couldn't create a new secret");
  };

  const remove = async (app: OAuthApp) => {
    const ok = await confirm({
      title: `Delete “${app.name}”?`,
      description: 'Its tokens stop working immediately. This cannot be undone.',
      confirmLabel: 'Delete application',
      destructive: true,
    });
    if (!ok) return;
    await act(app, async () => {
      await apiClient.request(`/api/oauth/applications/${app.id}`, { method: 'DELETE' });
      toast.success('Application deleted');
    }, "Couldn't delete the application");
  };

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <CardTitle>OAuth applications</CardTitle>
              <CardDescription>Register applications that sign in on behalf of people in your organization with OAuth 2.0 authorization codes.</CardDescription>
            </div>
            <Button className="min-h-[44px]" onClick={() => open('new')}>
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" /> New application
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {error ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
              Couldn't load applications. {error} <Button variant="outline" className="min-h-[44px]" onClick={() => void load()}>Try again</Button>
            </div>
          ) : apps === null ? (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading applications…</div>
          ) : apps.length === 0 ? (
            <div className="py-8 text-center">
              <AppWindow className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">No OAuth applications yet.</p>
            </div>
          ) : (
            <ul className="divide-y rounded-lg border">
              {apps.map((app) => (
                <li key={app.id} className={`space-y-3 p-4 ${app.is_active ? '' : 'opacity-70'}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 font-medium">
                        {app.name}
                        {!app.is_active && <Badge variant="secondary">Disabled</Badge>}
                      </div>
                      {app.description && <p className="text-sm text-muted-foreground">{app.description}</p>}
                      <p className="mt-1 break-all font-mono text-xs text-muted-foreground">Client ID {app.client_id}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {busyId === app.id && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Working" />}
                      <div className="flex min-h-[44px] items-center gap-2 pr-1">
                        <Switch id={`oauth-active-${app.id}`} checked={app.is_active} disabled={busyId === app.id} onCheckedChange={() => void toggle(app)} aria-label={`${app.is_active ? 'Disable' : 'Enable'} ${app.name}`} />
                        <Label htmlFor={`oauth-active-${app.id}`} className="text-sm">{app.is_active ? 'Enabled' : 'Disabled'}</Label>
                      </div>
                      <Button variant="outline" size="icon" className="h-11 w-11" aria-label={`Edit ${app.name}`} onClick={() => open(app)}><Pencil className="h-4 w-4" aria-hidden="true" /></Button>
                      <Button variant="outline" size="icon" className="h-11 w-11" aria-label={`New client secret for ${app.name}`} title="New client secret" onClick={() => void rotate(app)}><RefreshCw className="h-4 w-4" aria-hidden="true" /></Button>
                      <Button variant="outline" size="icon" className="h-11 w-11 text-destructive hover:text-destructive" aria-label={`Delete ${app.name}`} onClick={() => void remove(app)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {app.scopes.map((s) => <Badge key={s} variant="outline">{SCOPES.find((x) => x.value === s)?.label ?? s}</Badge>)}
                  </div>
                  <p className="break-all text-xs text-muted-foreground">
                    Redirect: {app.redirect_uris.join(', ')} · {app.active_tokens} active {app.active_tokens === 1 ? 'session' : 'sessions'} · last token {app.last_token_issued_at ? formatDateTime(app.last_token_issued_at) : 'never issued'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-lg">
          <form ref={formRef} onSubmit={submit} noValidate className="space-y-5">
            <DialogHeader>
              <DialogTitle>{editing === 'new' ? 'New OAuth application' : 'Edit application'}</DialogTitle>
              <DialogDescription>{editing === 'new' ? 'The client secret is shown once after you create it.' : 'The client secret does not change.'}</DialogDescription>
            </DialogHeader>
            <FormField label="Name" id="oauth-name" required error={problems.name}>
              {(f) => <Input {...f} className="min-h-[44px]" value={form.name} maxLength={LIMITS.short} placeholder="Reporting dashboard" autoComplete="off" onChange={(e) => { setForm((x) => ({ ...x, name: e.target.value })); setProblems((p) => ({ ...p, name: undefined })); }} />}
            </FormField>
            <FormField label="Description (optional)" id="oauth-description">
              {(f) => <Input {...f} className="min-h-[44px]" maxLength={LIMITS.summary} value={form.description} onChange={(e) => setForm((x) => ({ ...x, description: e.target.value }))} />}
            </FormField>
            <FormField label="Redirect URLs" id="oauth-uris" required error={problems.uris} hint="One per line. Must use https (http only for localhost) and have no fragment.">
              {(f) => <Textarea {...f} value={form.redirectUris} maxLength={LIMITS.long} placeholder="https://app.example.com/oauth/callback" onChange={(e) => { setForm((x) => ({ ...x, redirectUris: e.target.value })); setProblems((p) => ({ ...p, uris: undefined })); }} />}
            </FormField>
            <fieldset className="space-y-1" aria-describedby={problems.scopes ? 'oauth-scopes-error' : undefined}>
              <legend className="mb-1 text-sm font-medium">Permissions<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></legend>
              {SCOPES.map((s) => (
                <div key={s.value} className="flex min-h-[44px] items-center gap-3">
                  <Checkbox id={`oauth-scope-${s.value}`} checked={form.scopes.includes(s.value)} onCheckedChange={(c) => { setProblems((p) => ({ ...p, scopes: undefined })); setForm((f) => ({ ...f, scopes: c === true ? [...f.scopes, s.value] : f.scopes.filter((x) => x !== s.value) })); }} />
                  <Label htmlFor={`oauth-scope-${s.value}`} className="cursor-pointer">{s.label}</Label>
                </div>
              ))}
              {problems.scopes && <p id="oauth-scopes-error" className="text-sm text-destructive">{problems.scopes}</p>}
            </fieldset>
            <FormAlert message={formError} />
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setEditing(null)} disabled={saving}>Cancel</Button>
              <Button type="submit" className="min-h-[44px]" disabled={saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {editing === 'new' ? 'Create application' : 'Save changes'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <SecretRevealDialog
        open={secret !== null}
        title={secret?.title ?? ''}
        description={`Use it together with the client ID ${secret?.clientId ?? ''} when exchanging authorization codes at /api/v2/oauth/token.`}
        secret={secret?.value ?? ''}
        onClose={() => setSecret(null)}
      />
      {confirmDialog}
    </>
  );
};

export default OAuthAppsSettings;
