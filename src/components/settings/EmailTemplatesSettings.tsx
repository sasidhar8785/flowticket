import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Loader2, Mail, Pencil, Plus, Search, Send, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { Link } from 'react-router';
import { FormField } from '@/components/ui-patterns/FormField';
import { focusFirstInvalidSoon } from '@/lib/validation';
import { useAuth } from '@/contexts/AuthContext';
import { SettingsError, SettingsLayout, SettingsLoading } from '@/components/settings/SettingsLayout';
import {
  messageOf,
  notificationAdminApi,
  templatesApi,
  type NotificationTemplate,
  type RenderedTemplate,
  type TemplateInput,
  type TemplateTypeInfo,
} from '@/services/organizationSettingsService';

const CHANNELS: Array<[string, string]> = [
  ['email', 'Email'],
  ['in_app', 'In-app'],
  ['sms', 'SMS'],
  ['webhook', 'Webhook'],
];
const channelLabel = (c: string) => CHANNELS.find(([v]) => v === c)?.[1] ?? c;

const SAMPLES: Record<string, string> = {
  id: 'TKT-1042',
  title: 'Printer on floor 2 is offline',
  name: 'Alex Morgan',
  email: 'alex.morgan@example.com',
  priority: 'High',
  status: 'In progress',
  oldStatus: 'Open',
  newStatus: 'In progress',
  category: 'Hardware',
  description: 'The shared printer shows an offline error since this morning.',
  ticketUrl: 'https://app.example.com/tickets/TKT-1042',
  timeRemaining: '45',
  comment: 'We replaced the toner and restarted the print queue.',
  escalationReason: 'No response within the target time',
  escalationLevel: '2',
};

function sampleFor(key: string, kind: unknown): unknown {
  if (kind && typeof kind === 'object') {
    return Object.fromEntries(Object.entries(kind as Record<string, unknown>).map(([k, v]) => [k, sampleFor(k, v)]));
  }
  if (kind === 'datetime') return new Date(Date.now() + 3_600_000).toISOString();
  if (kind === 'number') return 2;
  return SAMPLES[key] ?? 'Sample text';
}

/** Flatten {ticket: {id, title}, ticketUrl} into ['ticket.id', 'ticket.title', 'ticketUrl']. */
function variablePaths(variables: Record<string, unknown> | null | undefined, prefix = ''): string[] {
  if (!variables) return [];
  return Object.entries(variables).flatMap(([key, value]) =>
    value && typeof value === 'object' ? variablePaths(value as Record<string, unknown>, `${prefix}${key}.`) : [`${prefix}${key}`],
  );
}

interface Draft {
  id: string | null;
  templateName: string;
  templateType: string;
  channel: string;
  subjectTemplate: string;
  bodyTemplate: string;
  htmlTemplate: string;
  isActive: boolean;
  system: boolean;
}

const emptyDraft = (type: string): Draft => ({
  id: null,
  templateName: '',
  templateType: type,
  channel: 'email',
  subjectTemplate: '',
  bodyTemplate: '',
  htmlTemplate: '',
  isActive: true,
  system: false,
});

const toDraft = (t: NotificationTemplate): Draft => ({
  id: t.id,
  templateName: t.template_name,
  templateType: t.template_type,
  channel: String(t.channel),
  subjectTemplate: t.subject_template ?? '',
  bodyTemplate: t.body_template,
  htmlTemplate: t.html_template ?? '',
  isActive: t.is_active,
  system: t.is_system_template,
});

/**
 * Settings > Email templates: the message templates of your organization (notification-service /api/templates).
 * Built-in templates are read-only; duplicate one to make your own. The editor previews the rendered message with
 * sample data as you type and can send the saved template to your own address.
 */
const EmailTemplatesSettings: React.FC = () => {
  const { user } = useAuth();
  const { confirm, confirmDialog } = useConfirm();
  const [templates, setTemplates] = useState<NotificationTemplate[] | null>(null);
  const [types, setTypes] = useState<TemplateTypeInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [original, setOriginal] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [tplProblems, setTplProblems] = useState<{ name?: string; body?: string }>({});
  const [deleting, setDeleting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [preview, setPreview] = useState<RenderedTemplate | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [sendTo, setSendTo] = useState('');
  const [sending, setSending] = useState(false);
  const [emailReady, setEmailReady] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [list, typeList] = await Promise.all([templatesApi.list(), templatesApi.types()]);
      setTemplates(list);
      setTypes(typeList);
      // Only used to explain why "Send test" is unavailable; failing to read it must not block the page.
      setEmailReady((await notificationAdminApi.channels().catch(() => null))?.email.status === 'configured');
    } catch (e) {
      setError(messageOf(e, "Your templates couldn't be loaded."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const typeInfo = useMemo(() => types.find((t) => t.type === draft?.templateType), [types, draft?.templateType]);
  const typeName = (type: string) => types.find((t) => t.type === type)?.name ?? type.replace(/_/g, ' ');
  const paths = useMemo(() => {
    const own = templates?.find((t) => t.id === draft?.id)?.variables;
    return variablePaths((typeInfo?.variables as Record<string, unknown> | undefined) ?? (own as Record<string, unknown> | null | undefined));
  }, [typeInfo, templates, draft?.id]);
  const sampleData = useMemo(() => sampleFor('', typeInfo?.variables ?? {}), [typeInfo]);

  const dirty = !!draft && JSON.stringify(draft) !== original;
  const readOnly = !!draft?.system;

  const open = (next: Draft) => {
    setDraft(next);
    setOriginal(JSON.stringify(next));
    setFormError(null);
    setTplProblems({});
    setPreview(null);
    setPreviewError(null);
    setSendTo(user?.email ?? '');
  };

  // Live preview of the text being edited (nothing is saved).
  useEffect(() => {
    if (!draft || !draft.bodyTemplate.trim()) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const rendered = await templatesApi.preview({
          subjectTemplate: draft.subjectTemplate || undefined,
          bodyTemplate: draft.bodyTemplate,
          htmlTemplate: draft.htmlTemplate || undefined,
          testData: sampleData,
        });
        if (!cancelled) {
          setPreview(rendered);
          setPreviewError(null);
        }
      } catch (e) {
        if (!cancelled) setPreviewError(messageOf(e, "The preview couldn't be rendered."));
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft, sampleData]);

  const insertVariable = (path: string) => {
    if (!draft || readOnly) return;
    const token = `{{${path}}}`;
    const el = bodyRef.current;
    const start = el?.selectionStart ?? draft.bodyTemplate.length;
    const end = el?.selectionEnd ?? draft.bodyTemplate.length;
    const next = draft.bodyTemplate.slice(0, start) + token + draft.bodyTemplate.slice(end);
    setDraft({ ...draft, bodyTemplate: next });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const requestClose = async () => {
    if (saving || deleting) return;
    if (dirty && !readOnly && !(await confirm({ title: 'Discard your changes?', description: "What you typed won't be saved.", confirmLabel: 'Discard changes', destructive: true }))) return;
    setDraft(null);
  };

  const input = (d: Draft): TemplateInput => ({
    templateName: d.templateName.trim(),
    templateType: d.templateType,
    channel: d.channel,
    subjectTemplate: d.subjectTemplate.trim() || undefined,
    bodyTemplate: d.bodyTemplate,
    htmlTemplate: d.htmlTemplate.trim() || undefined,
    variables: (typeInfo?.variables as Record<string, unknown> | undefined) ?? {},
  });

  const save = async () => {
    if (!draft || readOnly) return;
    const found: typeof tplProblems = {};
    if (!draft.templateName.trim()) found.name = 'Give the template a name.';
    if (!draft.bodyTemplate.trim()) found.body = 'Write the message body.';
    setTplProblems(found);
    if (Object.keys(found).length > 0) { setFormError(null); focusFirstInvalidSoon(); return; }
    setSaving(true);
    setFormError(null);
    try {
      let saved: NotificationTemplate;
      if (draft.id) {
        saved = await templatesApi.update(draft.id, { ...input(draft), isActive: draft.isActive });
        setTemplates((list) => (list ?? []).map((t) => (t.id === saved.id ? saved : t)));
      } else {
        saved = await templatesApi.create(input(draft));
        setTemplates((list) => [...(list ?? []), saved]);
      }
      const next = toDraft(saved);
      setDraft(next);
      setOriginal(JSON.stringify(next));
      toast.success('Template saved');
    } catch (e) {
      setFormError(messageOf(e, "The template couldn't be saved."));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!draft?.id || readOnly) return;
    const ok = await confirm({ title: `Delete “${draft.templateName}”?`, description: 'This can’t be undone.', confirmLabel: 'Delete template', destructive: true });
    if (!ok) return;
    setDeleting(true);
    try {
      await templatesApi.remove(draft.id);
      setTemplates((list) => (list ?? []).filter((t) => t.id !== draft.id));
      setDraft(null);
      toast.success('Template deleted');
    } catch (e) {
      setFormError(messageOf(e, "The template couldn't be deleted."));
    } finally {
      setDeleting(false);
    }
  };

  const sendTest = async () => {
    if (!draft?.id) return;
    setSending(true);
    try {
      const res = await templatesApi.sendTest(draft.id, { testData: sampleData, email: sendTo.trim() || undefined });
      toast.success('Test email sent', res?.message);
    } catch (e) {
      toast.error("The test email wasn't sent", messageOf(e, 'Try again in a moment.'));
    } finally {
      setSending(false);
    }
  };

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (templates ?? []).filter(
      (t) => !term || t.template_name.toLowerCase().includes(term) || typeName(t.template_type).toLowerCase().includes(term) || String(t.channel).includes(term),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templates, query, types]);

  const custom = visible.filter((t) => !t.is_system_template);
  const builtIn = visible.filter((t) => t.is_system_template);

  const row = (t: NotificationTemplate) => (
    <li key={t.id}>
      <button
        type="button"
        onClick={() => open(toDraft(t))}
        className="flex min-h-[56px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="min-w-0">
          <span className="block truncate font-medium">{t.template_name}</span>
          <span className="block truncate text-sm text-muted-foreground">{typeName(t.template_type)}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <Badge variant="outline">{channelLabel(String(t.channel))}</Badge>
          {t.is_system_template ? <Badge variant="secondary">Built in</Badge> : <Pencil className="h-4 w-4 text-muted-foreground" aria-hidden={true} />}
        </span>
      </button>
    </li>
  );

  return (
    <SettingsLayout
      width="wide"
      title="Email templates"
      description="Message templates for your notifications. Preview them with sample data and send yourself a test."
      actions={
        <Button className="min-h-[44px]" onClick={() => open(emptyDraft(types.find((t) => t.type === 'ticket_created')?.type ?? types[0]?.type ?? 'ticket_created'))} disabled={templates === null}>
          <Plus className="mr-2 h-4 w-4" aria-hidden={true} />
          New template
        </Button>
      }
    >
      {error ? (
        <SettingsError message={error} onRetry={load} />
      ) : templates === null ? (
        <SettingsLoading label="Loading templates…" />
      ) : (
        <>
          <div className="relative sm:w-80">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden={true} />
            <Input type="search" aria-label="Search templates" placeholder="Search templates" className="h-11 pl-9" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>

          <section aria-labelledby="custom-templates" className="space-y-3">
            <h2 id="custom-templates" className="text-sm font-medium uppercase tracking-wide text-muted-foreground">Your templates</h2>
            {custom.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center gap-2 p-8 text-center">
                  <Mail className="h-8 w-8 text-muted-foreground" aria-hidden={true} />
                  <p className="font-medium">{query ? `No templates match “${query}”` : 'No custom templates yet'}</p>
                  {!query && <p className="text-sm text-muted-foreground">Create one, or open a built-in template and duplicate it.</p>}
                </CardContent>
              </Card>
            ) : (
              <Card><CardContent className="p-0"><ul className="divide-y">{custom.map(row)}</ul></CardContent></Card>
            )}
          </section>

          {builtIn.length > 0 && (
            <section aria-labelledby="builtin-templates" className="space-y-3">
              <h2 id="builtin-templates" className="text-sm font-medium uppercase tracking-wide text-muted-foreground">Built-in templates</h2>
              <Card><CardContent className="p-0"><ul className="divide-y">{builtIn.map(row)}</ul></CardContent></Card>
            </section>
          )}
        </>
      )}

      <Dialog open={!!draft} onOpenChange={(isOpen) => { if (!isOpen) void requestClose(); }}>
        <DialogContent className="max-h-[92vh] max-w-5xl overflow-y-auto">
          {draft && (
            <>
              <DialogHeader>
                <DialogTitle>{draft.id ? (readOnly ? draft.templateName : 'Edit template') : 'New template'}</DialogTitle>
                <DialogDescription>
                  {readOnly
                    ? 'Built-in templates can’t be changed. Duplicate it to make your own copy.'
                    : <>Use <code className="rounded bg-muted px-1">{'{{ticket.title}}'}</code> to insert a value. The preview uses sample data.</>}
                </DialogDescription>
              </DialogHeader>

              <div className="grid gap-6 lg:grid-cols-2">
                <div className="space-y-4">
                  <FormField label="Name" id="tpl-name" required={!readOnly} error={tplProblems.name}>
                    {(f) => <Input {...f} className="h-11" onKeyDown={(e) => { if (e.key === 'Enter' && !readOnly && !saving && !deleting && (!draft.id || dirty)) { e.preventDefault(); void save(); } }} value={draft.templateName} disabled={readOnly} maxLength={120} onChange={(e) => { setDraft({ ...draft, templateName: e.target.value }); setTplProblems((p) => ({ ...p, name: undefined })); }} />}
                  </FormField>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="tpl-type">Used for</Label>
                      <Select value={draft.templateType} disabled={readOnly || !!draft.id} onValueChange={(value) => setDraft({ ...draft, templateType: value })}>
                        <SelectTrigger id="tpl-type" className="h-11"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {(types.some((t) => t.type === draft.templateType) ? types : [{ type: draft.templateType, name: typeName(draft.templateType), description: '', variables: {} }, ...types]).map((t) => (
                            <SelectItem key={t.type} value={t.type}>{t.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="tpl-channel">Channel</Label>
                      <Select value={draft.channel} disabled={readOnly || !!draft.id} onValueChange={(value) => setDraft({ ...draft, channel: value })}>
                        <SelectTrigger id="tpl-channel" className="h-11"><SelectValue /></SelectTrigger>
                        <SelectContent>{CHANNELS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                  </div>
                  {draft.channel === 'email' && (
                    <div className="space-y-2">
                      <Label htmlFor="tpl-subject">Subject</Label>
                      <Input id="tpl-subject" className="h-11" onKeyDown={(e) => { if (e.key === 'Enter' && !readOnly && !saving && !deleting && (!draft.id || dirty)) { e.preventDefault(); void save(); } }} maxLength={300} value={draft.subjectTemplate} disabled={readOnly} onChange={(e) => setDraft({ ...draft, subjectTemplate: e.target.value })} />
                    </div>
                  )}
                  <div className="space-y-2">
                    <Label htmlFor="tpl-body">Message{!readOnly && <span aria-hidden="true" className="ml-0.5 text-destructive">*</span>}</Label>
                    <Textarea id="tpl-body" ref={bodyRef} rows={9} maxLength={20000} aria-required={!readOnly || undefined} aria-invalid={!!tplProblems.body} aria-describedby={tplProblems.body ? 'tpl-body-error' : undefined} className="font-mono text-sm" value={draft.bodyTemplate} disabled={readOnly} onChange={(e) => { setDraft({ ...draft, bodyTemplate: e.target.value }); setTplProblems((p) => ({ ...p, body: undefined })); }} />
                    {tplProblems.body && <p id="tpl-body-error" className="text-sm text-destructive">{tplProblems.body}</p>}
                  </div>
                  {draft.channel === 'email' && (draft.htmlTemplate || !readOnly) && (
                    <div className="space-y-2">
                      <Label htmlFor="tpl-html">HTML version <span className="font-normal text-muted-foreground">(optional)</span></Label>
                      <Textarea id="tpl-html" rows={5} className="font-mono text-sm" value={draft.htmlTemplate} disabled={readOnly} onChange={(e) => setDraft({ ...draft, htmlTemplate: e.target.value })} />
                    </div>
                  )}
                  {paths.length > 0 && !readOnly && (
                    <div className="space-y-2">
                      <p className="text-sm font-medium">Insert a value</p>
                      <div className="flex flex-wrap gap-2">
                        {paths.map((p) => (
                          <button key={p} type="button" onClick={() => insertVariable(p)} className="min-h-[32px] rounded-full border bg-muted/50 px-3 font-mono text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            {p}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {draft.id && !readOnly && (
                    <div className="flex min-h-[44px] items-center gap-3">
                      <Switch id="tpl-active" checked={draft.isActive} onCheckedChange={(checked) => setDraft({ ...draft, isActive: checked })} />
                      <Label htmlFor="tpl-active">Active</Label>
                    </div>
                  )}
                </div>

                <div className="space-y-4">
                  <h3 className="text-sm font-medium uppercase tracking-wide text-muted-foreground">Preview</h3>
                  <Card>
                    <CardContent className="space-y-3 p-4">
                      {previewError ? (
                        <p role="alert" className="text-sm text-destructive">{previewError}</p>
                      ) : !preview ? (
                        <p className="text-sm text-muted-foreground">Write a message to see the preview.</p>
                      ) : (
                        <>
                          {preview.subject && <p className="font-semibold">{preview.subject}</p>}
                          <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed">{preview.body}</pre>
                          {preview.html && (
                            <iframe title="HTML preview" sandbox="" srcDoc={preview.html} className="h-56 w-full rounded-md border bg-white" />
                          )}
                        </>
                      )}
                    </CardContent>
                  </Card>

                  {draft.channel === 'email' && draft.id && (
                    <div className="space-y-2">
                      <Label htmlFor="tpl-send-to">Send a test email</Label>
                      <div className="flex gap-2">
                        <Input id="tpl-send-to" type="email" className="h-11" value={sendTo} onChange={(e) => setSendTo(e.target.value)} />
                        <Button type="button" variant="outline" className="min-h-[44px] shrink-0" disabled={sending || dirty || !emailReady || !sendTo.trim()} onClick={sendTest}>
                          {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} /> : <Send className="mr-2 h-4 w-4" aria-hidden={true} />}
                          Send test
                        </Button>
                      </div>
                      <p className="text-sm text-muted-foreground">
                        {!emailReady
                          ? <>Email isn’t connected yet. <Link to="/settings/organization-notifications" className="underline underline-offset-2">Connect it in Organization notifications.</Link></>
                          : dirty ? 'Save your changes first. The test uses the saved template.' : 'Sends the saved template with the sample data above.'}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}

              <DialogFooter className="gap-2 sm:justify-between">
                <div>
                  {draft.id && !readOnly && (
                    <Button type="button" variant="ghost" className="min-h-[44px] text-destructive hover:text-destructive" disabled={deleting || saving} onClick={remove}>
                      <Trash2 className="mr-2 h-4 w-4" aria-hidden={true} />
                      Delete
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {readOnly ? (
                    <Button
                      type="button"
                      className="min-h-[44px]"
                      onClick={() => open({ ...draft, id: null, system: false, templateName: `${draft.templateName} (copy)` })}
                    >
                      <Copy className="mr-2 h-4 w-4" aria-hidden={true} />
                      Duplicate to customize
                    </Button>
                  ) : (
                    <Button type="button" className="min-h-[44px]" disabled={saving || deleting || (!!draft.id && !dirty)} onClick={save}>
                      {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                      {draft.id ? 'Save changes' : 'Create template'}
                    </Button>
                  )}
                  <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => void requestClose()}>Close</Button>
                </div>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </SettingsLayout>
  );
};

export default EmailTemplatesSettings;
