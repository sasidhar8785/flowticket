import React, { useEffect, useMemo, useState } from 'react';
import { ClipboardList, ExternalLink, Loader2, Plus } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/hooks/use-toast';
import { inboundBaseUrl, inboundChannelsService, type AttachmentCaps, type FormOptions, type InboundChannel, type InboundOverview, type IntakeFormSettings } from '@/services/inboundChannelsService';
import { formatBytes } from '@/lib/upload-policy';
import CopyField from './CopyField';
import CodeExamples, { CodeSnippet } from './CodeExamples';
import { formApiExamples, formEmbedSnippets } from './intakeExamples';
import { ActiveBadge, ActivityList, ChannelSettingsForm, Mono, TestOutcome, errorMessage, useChannelActions, type ChannelCommon } from './inboundShared';

/**
 * Web request forms: a public "Submit a request" page and widget for customers who have no account. Everything a
 * tenant admin decides lives here: the questions, which websites may embed the form, the limits, and a test button.
 */

const splitLines = (text: string) => text.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);

const ToggleRow = ({ id, label, hint, checked, onChange, disabled }: { id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled: boolean }) => (
  <div className="flex min-h-11 items-start justify-between gap-4">
    <div className="space-y-0.5">
      <Label htmlFor={id} className="text-sm font-medium">{label}</Label>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
    </div>
    <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
  </div>
);

// ---------------------------------------------------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------------------------------------------------

const QuestionsEditor = ({ channel, options, disabled, saving, onSave }: { channel: InboundChannel; options: FormOptions | null; disabled: boolean; saving: boolean; onSave: (form: Partial<IntakeFormSettings>) => void }) => {
  const form = channel.form;
  const [title, setTitle] = useState(form?.title ?? '');
  const [intro, setIntro] = useState(form?.intro ?? '');
  const [submitLabel, setSubmitLabel] = useState(form?.submitLabel ?? '');
  const [successMessage, setSuccessMessage] = useState(form?.successMessage ?? '');
  const [askName, setAskName] = useState(form?.askName ?? true);
  const [askPriority, setAskPriority] = useState(form?.askPriority ?? false);
  const [askCategory, setAskCategory] = useState(form?.askCategory ?? false);
  const [categories, setCategories] = useState((form?.categories ?? []).join('\n'));
  const [chosen, setChosen] = useState<Record<string, { required: boolean }>>(() =>
    Object.fromEntries((form?.customFields ?? []).map((c) => [c.name, { required: c.required }]))
  );
  const id = (name: string) => `${channel.id}-q-${name}`;

  // Fields that were set up earlier but no longer exist stay visible so they can be removed.
  const known = useMemo(() => new Set((options?.customFields ?? []).map((f) => f.name)), [options]);
  const orphaned = Object.keys(chosen).filter((n) => options && !known.has(n));
  const available = [...(options?.customFields ?? []).map((f) => ({ name: f.name, missing: false })), ...orphaned.map((name) => ({ name, missing: true }))];

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const list = splitLines(categories);
    onSave({
      title: title.trim() || undefined,
      intro: intro.trim(),
      submitLabel: submitLabel.trim() || undefined,
      successMessage: successMessage.trim() || undefined,
      askName,
      askPriority,
      askCategory: askCategory && list.length > 0,
      categories: list,
      customFields: Object.entries(chosen).map(([name, v]) => ({ name, label: name, required: v.required })),
    });
  };

  return (
    <form onSubmit={submit} className="space-y-6">
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor={id('title')}>Form title</Label>
          <Input id={id('title')} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} disabled={disabled} className="h-11" />
        </div>
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor={id('intro')}>Short introduction <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Textarea id={id('intro')} value={intro} onChange={(e) => setIntro(e.target.value)} maxLength={1000} disabled={disabled} className="min-h-[80px]" />
        </div>
        <div className="space-y-2">
          <Label htmlFor={id('button')}>Button text</Label>
          <Input id={id('button')} value={submitLabel} onChange={(e) => setSubmitLabel(e.target.value)} maxLength={80} disabled={disabled} className="h-11" />
        </div>
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor={id('success')}>Message after sending</Label>
          <Textarea id={id('success')} value={successMessage} onChange={(e) => setSuccessMessage(e.target.value)} maxLength={500} disabled={disabled} className="min-h-[80px]" />
          <p className="text-sm text-muted-foreground">The person always also sees their ticket reference. Say what will happen next, for example when to expect an answer.</p>
        </div>
      </div>

      <div className="space-y-4 rounded-lg border p-4">
        <h4 className="text-sm font-semibold">What people are asked</h4>
        <p className="text-sm text-muted-foreground">E-mail address, title and description are always asked.</p>
        <ToggleRow id={id('name')} label="Ask for their name" checked={askName} onChange={setAskName} disabled={disabled} />
        <ToggleRow id={id('priority')} label="Let them say how urgent it is" hint="Off: every request gets the default priority below." checked={askPriority} onChange={setAskPriority} disabled={disabled} />
        <ToggleRow id={id('cat-on')} label="Let them choose a category" checked={askCategory} onChange={setAskCategory} disabled={disabled} />
        {askCategory && (
          <div className="space-y-2">
            <Label htmlFor={id('cats')}>Categories to choose from (one per line)</Label>
            <Textarea id={id('cats')} value={categories} onChange={(e) => setCategories(e.target.value)} placeholder={'Hardware\nSoftware\nAccess'} disabled={disabled} className="min-h-[96px]" />
          </div>
        )}
      </div>

      <fieldset className="space-y-3 rounded-lg border p-4" disabled={disabled}>
        <legend className="px-1 text-sm font-semibold">Extra questions (your custom fields)</legend>
        {!options ? (
          <p className="text-sm text-muted-foreground">Loading your custom fields…</p>
        ) : available.length === 0 ? (
          <p className="text-sm text-muted-foreground">You have no custom fields yet. Create some under Settings, Custom fields, and they can be asked here (up to 10).</p>
        ) : (
          <ul className="space-y-1">
            {available.map(({ name, missing }) => {
              const on = Boolean(chosen[name]);
              return (
                <li key={name} className="flex min-h-11 flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Checkbox
                      id={id(`cf-${name}`)}
                      checked={on}
                      onCheckedChange={(v) => setChosen((prev) => { const next = { ...prev }; if (v) next[name] = { required: false }; else delete next[name]; return next; })}
                      className="h-5 w-5"
                    />
                    <Label htmlFor={id(`cf-${name}`)} className="text-sm">{name}{missing && <span className="ml-1 text-muted-foreground">(no longer exists)</span>}</Label>
                  </div>
                  {on && (
                    <div className="flex items-center gap-2">
                      <Switch id={id(`req-${name}`)} checked={chosen[name].required} onCheckedChange={(v) => setChosen((prev) => ({ ...prev, [name]: { required: v } }))} aria-label={`${name} is required`} />
                      <Label htmlFor={id(`req-${name}`)} className="text-sm text-muted-foreground">Required</Label>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </fieldset>

      <Button type="submit" className="min-h-11" disabled={disabled || saving}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {saving ? 'Saving…' : 'Save questions'}
      </Button>
    </form>
  );
};

// ---------------------------------------------------------------------------------------------------------------------
// Protection
// ---------------------------------------------------------------------------------------------------------------------

const ProtectionEditor = ({ channel, disabled, saving, onSave }: { channel: InboundChannel; disabled: boolean; saving: boolean; onSave: (s: { allowedOrigins: string[]; maxPerIpPerHour: number | null; maxPerHour: number | null }) => void }) => {
  const [origins, setOrigins] = useState((channel.allowedOrigins ?? []).join('\n'));
  const [perIp, setPerIp] = useState(channel.maxPerIpPerHour ? String(channel.maxPerIpPerHour) : '');
  const [perHour, setPerHour] = useState(channel.maxPerHour ? String(channel.maxPerHour) : '');
  const id = (name: string) => `${channel.id}-p-${name}`;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({ allowedOrigins: splitLines(origins), maxPerIpPerHour: perIp.trim() ? Number(perIp) : null, maxPerHour: perHour.trim() ? Number(perHour) : null });
  };

  return (
    <form onSubmit={submit} className="space-y-6">
      <div className="space-y-2">
        <Label htmlFor={id('origins')}>Websites allowed to embed it</Label>
        <Textarea id={id('origins')} value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder={'https://intranet.example.com\nhttps://www.example.com'} disabled={disabled} className="min-h-[96px] font-mono text-sm" spellCheck={false} />
        <p className="text-sm text-muted-foreground">
          One address per line, as people see it in the browser (https://intranet.example.com, no path). The shared link and the iframe always work. This list decides which websites may use the <strong>script</strong> or call the form from their own JavaScript; other websites are refused by the browser and by the server.
        </p>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor={id('ip')}>Requests per visitor per hour</Label>
          <Input id={id('ip')} type="number" min={1} max={100} inputMode="numeric" value={perIp} onChange={(e) => setPerIp(e.target.value)} placeholder="10" disabled={disabled} className="h-11" />
        </div>
        <div className="space-y-2">
          <Label htmlFor={id('hour')}>Requests per hour for the whole form</Label>
          <Input id={id('hour')} type="number" min={1} max={5000} inputMode="numeric" value={perHour} onChange={(e) => setPerHour(e.target.value)} placeholder="120" disabled={disabled} className="h-11" />
        </div>
      </div>
      <div className="space-y-1 rounded-lg border bg-muted/30 p-4 text-sm">
        <p className="font-medium">Always on</p>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>A hidden trap field and a one-time form session that stop most bots.</li>
          <li>Pressing Send twice never creates two tickets.</li>
          <li>Visitors are counted by a one-way hash of their network address; the address itself is not stored.</li>
          <li>Every request is listed under Recent activity below. Use New URL if the link leaks.</li>
        </ul>
      </div>
      <Button type="submit" className="min-h-11" disabled={disabled || saving}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {saving ? 'Saving…' : 'Save protection'}
      </Button>
    </form>
  );
};

// ---------------------------------------------------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------------------------------------------------

const NumberField = ({ id, label, hint, value, onChange, max, disabled }: { id: string; label: string; hint?: string; value: string; onChange: (v: string) => void; max: number; disabled: boolean }) => (
  <div className="space-y-2">
    <Label htmlFor={id}>{label}</Label>
    <Input id={id} type="number" min={1} max={max} inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} className="h-11" />
    {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
  </div>
);

const AttachmentsEditor = ({ channel, limits, disabled, saving, onSave }: {
  channel: InboundChannel;
  limits: InboundOverview['uploadLimits'];
  disabled: boolean;
  saving: boolean;
  onSave: (s: { form: Partial<IntakeFormSettings>; attachmentCaps: AttachmentCaps }) => void;
}) => {
  const form = channel.form;
  const caps = channel.attachmentCaps;
  const serverFiles = limits?.maxFiles ?? 10;
  const serverMb = Math.max(1, Math.floor((limits?.maxFileBytes ?? 25 * 1024 * 1024) / (1024 * 1024)));
  const [enabled, setEnabled] = useState(form?.allowAttachments ?? false);
  const [maxFiles, setMaxFiles] = useState(String(form?.attachmentMaxFiles ?? 3));
  const [maxMb, setMaxMb] = useState(String(form?.attachmentMaxFileMb ?? 5));
  const [visitorMb, setVisitorMb] = useState(String(caps?.visitorMbPerHour ?? 20));
  const [visitorFiles, setVisitorFiles] = useState(String(caps?.visitorFilesPerHour ?? 10));
  const [formMb, setFormMb] = useState(String(caps?.formMbPerHour ?? 500));
  const [formFiles, setFormFiles] = useState(String(caps?.formFilesPerHour ?? 200));
  const [problem, setProblem] = useState<string | null>(null);
  const id = (name: string) => `${channel.id}-a-${name}`;

  const whole = (text: string, min: number, max: number) => {
    const n = Number(text);
    return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : null;
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const values = {
      files: whole(maxFiles, 1, serverFiles),
      mb: whole(maxMb, 1, serverMb),
      vMb: whole(visitorMb, 1, 1_000_000),
      vFiles: whole(visitorFiles, 1, 1_000_000),
      fMb: whole(formMb, 1, 1_000_000),
      fFiles: whole(formFiles, 1, 1_000_000),
    };
    if (values.files === null) return setProblem(`Files per request must be a whole number from 1 to ${serverFiles} (the limit of this server).`);
    if (values.mb === null) return setProblem(`File size must be a whole number of megabytes from 1 to ${serverMb} (the limit of this server).`);
    if (values.vMb === null || values.vFiles === null || values.fMb === null || values.fFiles === null) return setProblem('The hourly limits must be whole numbers of 1 or more.');
    setProblem(null);
    return onSave({
      form: { allowAttachments: enabled, attachmentMaxFiles: values.files, attachmentMaxFileMb: values.mb },
      attachmentCaps: { visitorMbPerHour: values.vMb, visitorFilesPerHour: values.vFiles, formMbPerHour: values.fMb, formFilesPerHour: values.fFiles },
    });
  };

  return (
    <form onSubmit={submit} className="space-y-6">
      <ToggleRow
        id={id('on')}
        label="Allow attachments"
        hint="Off by default. When on, people can add screenshots or logs. They use the same allowed file types and safety checks as attachments everywhere else in FlowTicket, and only your staff can open them."
        checked={enabled}
        onChange={setEnabled}
        disabled={disabled}
      />
      <fieldset className="space-y-4 rounded-lg border p-4" disabled={disabled || !enabled}>
        <legend className="px-1 text-sm font-semibold">Limits for one request</legend>
        <p className="text-sm text-muted-foreground">
          This server allows at most {serverFiles} files of {formatBytes(limits?.maxFileBytes ?? 25 * 1024 * 1024)} each; a form can only be stricter.
        </p>
        <div className="grid gap-5 sm:grid-cols-2">
          <NumberField id={id('files')} label="Files per request" value={maxFiles} onChange={setMaxFiles} max={serverFiles} disabled={disabled || !enabled} />
          <NumberField id={id('mb')} label="Largest file (MB)" value={maxMb} onChange={setMaxMb} max={serverMb} disabled={disabled || !enabled} />
        </div>
      </fieldset>
      <fieldset className="space-y-4 rounded-lg border p-4" disabled={disabled || !enabled}>
        <legend className="px-1 text-sm font-semibold">Protection against misuse (per hour)</legend>
        <p className="text-sm text-muted-foreground">A public form needs tighter limits than a signed-in team. A visitor is counted by a one-way hash of their network address.</p>
        <div className="grid gap-5 sm:grid-cols-2">
          <NumberField id={id('vmb')} label="Per visitor: megabytes" value={visitorMb} onChange={setVisitorMb} max={1_000_000} disabled={disabled || !enabled} />
          <NumberField id={id('vfiles')} label="Per visitor: files" value={visitorFiles} onChange={setVisitorFiles} max={1_000_000} disabled={disabled || !enabled} />
          <NumberField id={id('fmb')} label="Whole form: megabytes" value={formMb} onChange={setFormMb} max={1_000_000} disabled={disabled || !enabled} />
          <NumberField id={id('ffiles')} label="Whole form: files" value={formFiles} onChange={setFormFiles} max={1_000_000} disabled={disabled || !enabled} />
        </div>
      </fieldset>
      {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}
      <Button type="submit" className="min-h-11" disabled={disabled || saving}>
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {saving ? 'Saving…' : 'Save attachment settings'}
      </Button>
    </form>
  );
};

// ---------------------------------------------------------------------------------------------------------------------
// One form
// ---------------------------------------------------------------------------------------------------------------------

const FormCard = ({ channel, options, ...common }: { channel: InboundChannel; options: FormOptions | null } & ChannelCommon) => {
  const { overview, isAdmin } = common;
  const a = useChannelActions(channel, common);
  const [showApi, setShowApi] = useState(false);
  const apiBase = inboundBaseUrl(overview.publicBaseUrl);
  const token = (channel.paths.page || '').split('/').pop() || '';
  const snippets = formEmbedSnippets({ appOrigin: window.location.origin, apiBase, token });
  const pageUrl = snippets[0].code;
  const apiUrl = `${apiBase}${channel.paths.form || ''}`;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <ClipboardList className="h-5 w-5" aria-hidden="true" />
            {channel.name}
          </CardTitle>
          <div className="flex items-center gap-3">
            <ActiveBadge channel={channel} />
            {isAdmin && <Switch checked={channel.isActive} onCheckedChange={a.setActive} disabled={a.busy === 'active'} aria-label={`Accept requests on ${channel.name}`} />}
          </div>
        </div>
        <CardDescription>
          {channel.receivedCount} request{channel.receivedCount === 1 ? '' : 's'} received
          {channel.lastReceivedAt ? `, last ${new Date(channel.lastReceivedAt).toLocaleString()}` : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-3">
          <CopyField id={`${channel.id}-page`} label="Link to your form" value={pageUrl} mono={false} hint="Anyone with this link can send a request: no account needed. The link contains a secret token." />
          <Button asChild variant="outline" className="min-h-11 gap-2">
            <a href={pageUrl} target="_blank" rel="noopener noreferrer">
              Open the form <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          </Button>
        </div>

        <Tabs defaultValue="share">
          <TabsList className="h-auto max-w-full flex-wrap justify-start">
            <TabsTrigger value="share" className="min-h-11">Put it on your website</TabsTrigger>
            <TabsTrigger value="questions" className="min-h-11">Questions</TabsTrigger>
            <TabsTrigger value="attachments" className="min-h-11">Attachments</TabsTrigger>
            <TabsTrigger value="protection" className="min-h-11">Protection</TabsTrigger>
            <TabsTrigger value="defaults" className="min-h-11">Ticket defaults</TabsTrigger>
          </TabsList>

          <TabsContent value="share" className="space-y-5 pt-3">
            <p className="text-sm text-muted-foreground">Choose how your customers reach the form.</p>
            <section className="space-y-2">
              <h4 className="text-sm font-semibold">Embed it in a page (iframe)</h4>
              <p className="text-sm text-muted-foreground">Paste this into the page where the form should appear. Works on any website; the form resizes itself.</p>
              <CodeSnippet code={snippets[1].code} label="iframe embed code" />
            </section>
            <section className="space-y-2">
              <h4 className="text-sm font-semibold">Embed it with a script</h4>
              <p className="text-sm text-muted-foreground">
                Draws the form inside your page, in your page&apos;s layout. Add the website under <strong>Protection</strong> first. Add <Mono>data-mode=&quot;button&quot;</Mono> for a floating &quot;Get help&quot; button.
              </p>
              <CodeSnippet code={snippets[2].code} label="script embed code" />
            </section>
            <section className="space-y-2">
              <Button type="button" variant="outline" className="min-h-11" aria-expanded={showApi} onClick={() => setShowApi((v) => !v)}>
                {showApi ? 'Hide the API' : 'Build your own page with the API'}
              </Button>
              {showApi && (
                <div className="space-y-2">
                  <p className="text-sm text-muted-foreground">Load the form to get a one-time session, then post the answers. The same rules apply: allowed websites, limits, trap field.</p>
                  <CodeExamples examples={formApiExamples(apiUrl)} name="Form API" />
                </div>
              )}
            </section>
          </TabsContent>

          <TabsContent value="questions" className="pt-3">
            <QuestionsEditor channel={channel} options={options} disabled={!isAdmin} saving={a.busy === 'save'} onSave={(form) => a.save({ form })} />
          </TabsContent>

          <TabsContent value="attachments" className="pt-3">
            <AttachmentsEditor channel={channel} limits={overview.uploadLimits} disabled={!isAdmin} saving={a.busy === 'save'} onSave={(s) => a.save(s)} />
          </TabsContent>

          <TabsContent value="protection" className="pt-3">
            <ProtectionEditor channel={channel} disabled={!isAdmin} saving={a.busy === 'save'} onSave={(s) => a.save(s)} />
          </TabsContent>

          <TabsContent value="defaults" className="pt-3">
            <p className="mb-4 text-sm text-muted-foreground">Used when the person is not asked (or for the fields they are not asked).</p>
            <ChannelSettingsForm channel={channel} disabled={!isAdmin} saving={a.busy === 'save'} onSave={a.save} showEmailRules={false} />
          </TabsContent>
        </Tabs>

        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => a.test(true)} disabled={!isAdmin || a.busy === 'test' || !channel.isActive}>
              {a.busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Send a test request
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">Creates a real ticket marked [Test] so you can see how it looks and delete it.</p>
          <TestOutcome result={a.testResult} />
          <ActivityList channelId={channel.id} refreshKey={a.activityKey + channel.receivedCount} />
        </div>

        {isAdmin && (
          <div className="flex flex-wrap gap-3 border-t pt-5">
            <Button type="button" variant="outline" className="min-h-11" onClick={a.rotateUrl}>New link</Button>
            <Button type="button" variant="ghost" className="min-h-11 text-destructive hover:text-destructive" onClick={() => a.remove(`form "${channel.name}"`)}>
              Remove
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

const NewForm = ({ disabled, onCreated }: { disabled: boolean; onCreated: () => Promise<void> }) => {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await inboundChannelsService.createForm(name.trim());
      setName('');
      toast({ title: 'Form created', description: 'Review the questions, then copy the link or the embed code.' });
      await onCreated();
    } catch (error) {
      toast({ title: "Couldn't create the form", description: errorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <div className="min-w-[14rem] flex-1 space-y-2">
        <Label htmlFor="new-form-name">New form name</Label>
        <Input id="new-form-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="IT help desk" maxLength={100} disabled={disabled} className="h-11" />
      </div>
      <Button type="submit" className="min-h-11" disabled={disabled || saving || !name.trim()}>
        {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
        Add form
      </Button>
    </form>
  );
};

export const WebFormSection = ({ forms, encryptionOff, ...common }: { forms: InboundChannel[]; encryptionOff: boolean } & ChannelCommon) => {
  const [options, setOptions] = useState<FormOptions | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!common.isAdmin) return undefined;
    inboundChannelsService.formOptions().then((o) => !cancelled && setOptions(o)).catch(() => !cancelled && setOptions({ customFields: [] }));
    return () => {
      cancelled = true;
    };
  }, [common.isAdmin]);

  return (
    <div className="space-y-4">
      {forms.map((f) => (
        <FormCard key={f.id} channel={f} options={options} {...common} />
      ))}
      {forms.length === 0 && (
        <p className="max-w-3xl text-sm text-muted-foreground">
          No form yet. A form gives you a public page where people without an account can describe their problem, plus code to put it on your own website or intranet.
        </p>
      )}
      {common.isAdmin && !encryptionOff && (
        <Card>
          <CardContent className="pt-6">
            <NewForm disabled={!common.isAdmin} onCreated={common.reload} />
          </CardContent>
        </Card>
      )}
    </div>
  );
};

export default WebFormSection;
