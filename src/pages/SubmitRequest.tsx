import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { AlertCircle, Check, CheckCircle2, Copy, Loader2, Lock, Paperclip, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import {
  IntakeFormError, intakeFormService,
  type FormAnswers, type PublicForm, type PublicFormAttachments, type PublicFormField, type SubmitResult,
} from '@/services/intakeFormService';
import { DEFAULT_UPLOAD_POLICY, checkFiles, formatBytes, type UploadPolicy } from '@/lib/upload-policy';

/**
 * Public "Submit a request" page (/submit/<token>). No login: the token in the address selects the form that a tenant
 * administrator set up under Settings > Integrations > Connect your systems. `?embed=1` drops the page chrome so the same
 * page works inside an iframe and tells the parent page its height.
 */

const NATIVE_SELECT =
  'flex h-11 w-full rounded-md border border-input bg-background px-3 text-base ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm';
const INPUT = 'h-11 text-base md:text-sm';

const PRIORITIES: { value: string; label: string; hint: string }[] = [
  { value: 'low', label: 'Low', hint: 'Whenever you have time' },
  { value: 'medium', label: 'Medium', hint: 'Normal' },
  { value: 'high', label: 'High', hint: 'It is slowing me down' },
  { value: 'critical', label: 'Urgent', hint: 'I cannot work' },
];

const emptyAnswers = (): FormAnswers => ({
  name: '', email: '', subject: '', description: '', category: '', priority: 'medium', custom_fields: {}, website: '',
});

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Phase =
  | { name: 'loading' }
  | { name: 'unavailable'; title: string; message: string; retry: boolean }
  | { name: 'ready' }
  | { name: 'done'; reference: string; attachments?: SubmitResult['attachments'] };

/** A file the visitor picked. `file` is missing for one that was refused: it stays in the list with its reason until removed. */
interface PickedFile {
  id: string;
  name: string;
  size: number;
  file?: File;
  error?: string;
}

/** The form's own attachment limits as an upload policy (same checks as every other upload in the app, names and sizes only). */
const attachmentPolicy = (a: PublicFormAttachments): UploadPolicy => {
  const maxFiles = a.maxFiles ?? DEFAULT_UPLOAD_POLICY.maxFiles;
  const maxFileBytes = a.maxFileBytes ?? DEFAULT_UPLOAD_POLICY.maxFileBytes;
  return { ...DEFAULT_UPLOAD_POLICY, maxFiles, maxFileBytes, maxRequestBytes: maxFiles * maxFileBytes, extensions: a.extensions?.length ? a.extensions : DEFAULT_UPLOAD_POLICY.extensions };
};

let pickedCounter = 0;
const nextPickedId = () => `picked-${(pickedCounter += 1)}`;

const AttachmentsField = ({
  attachments, files, onChange, disabled, progress, announce,
}: {
  attachments: PublicFormAttachments;
  files: PickedFile[];
  onChange: (next: PickedFile[]) => void;
  disabled: boolean;
  progress: number | null;
  announce: string;
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const policy = attachmentPolicy(attachments);
  const accept = policy.extensions.map((e) => `.${e}`).join(',');

  const add = (picked: FileList | File[] | null) => {
    const list = Array.from(picked || []);
    if (list.length === 0) return;
    const existing = files.filter((f) => f.file);
    const { ok, problems } = checkFiles(list, policy, existing.map((f) => ({ size: f.size })));
    const next: PickedFile[] = [
      ...files,
      ...ok.map((file) => ({ id: nextPickedId(), name: file.name, size: file.size, file })),
      ...problems.map((p) => ({ id: nextPickedId(), name: p.name, size: 0, error: p.message })),
    ];
    onChange(next);
    if (inputRef.current) inputRef.current.value = '';
  };

  const remove = (id: string) => {
    onChange(files.filter((f) => f.id !== id));
    window.setTimeout(() => inputRef.current?.parentElement?.querySelector<HTMLButtonElement>('[data-add-files]')?.focus(), 0);
  };

  const sending = progress !== null;
  const pct = Math.round((progress ?? 0) * 100);

  return (
    <div role="group" aria-labelledby="req-files-label" className="space-y-2">
      <p id="req-files-label" className="text-base font-medium leading-none md:text-sm">
        Attachments <span className="font-normal text-muted-foreground">(optional)</span>
      </p>
      <div
        className={cn('rounded-lg border border-dashed p-4 transition-colors', dragging && 'border-primary bg-primary/5')}
        onDragOver={(e) => { if (disabled) return; e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); if (!disabled) add(e.dataTransfer.files); }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" className="min-h-11" data-add-files disabled={disabled || files.filter((f) => f.file).length >= policy.maxFiles} onClick={() => inputRef.current?.click()}>
            <Paperclip className="h-4 w-4" aria-hidden="true" />
            Add files
          </Button>
          <p id="req-files-hint" className="min-w-0 basis-full text-sm text-muted-foreground sm:basis-0 sm:flex-1">
            Screenshots, logs or documents help us solve it faster. Up to {policy.maxFiles} file{policy.maxFiles === 1 ? '' : 's'}, {formatBytes(policy.maxFileBytes)} each.
            {attachments.summary ? ` Supported: ${attachments.summary}.` : ''}
          </p>
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={accept}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => add(e.target.files)}
        />
        {files.length > 0 && (
          <ul className="mt-3 space-y-2" aria-label="Files to send">
            {files.map((f) => (
              <li key={f.id} className={cn('flex items-start gap-3 rounded-md border bg-background p-2 pl-3', f.error && 'border-destructive/50')}>
                <div className="min-w-0 flex-1 py-1.5">
                  <p className="break-words text-sm font-medium">{f.name}{f.file ? <span className="font-normal text-muted-foreground"> ({formatBytes(f.size)})</span> : null}</p>
                  {f.error && (
                    <p className="mt-0.5 flex items-start gap-1.5 text-sm text-destructive">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{f.error}</span>
                    </p>
                  )}
                </div>
                <Button type="button" variant="ghost" className="h-11 w-11 shrink-0 p-0" onClick={() => remove(f.id)} disabled={sending} aria-label={`Remove ${f.name}`}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {sending && (
          <div className="mt-3 space-y-1">
            <div
              role="progressbar"
              aria-label="Upload progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              className="h-2 overflow-hidden rounded-full bg-muted"
            >
              <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
            </div>
            <p className="text-sm text-muted-foreground">{pct < 100 ? `Sending files… ${pct}%` : 'Files sent. Creating your request…'}</p>
          </div>
        )}
      </div>
      <p className="sr-only" role="status" aria-live="polite">{announce}</p>
    </div>
  );
};

const FieldError = ({ id, message }: { id: string; message?: string }) =>
  message ? (
    <p id={id} className="flex items-start gap-1.5 text-sm text-destructive" role="alert">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      {message}
    </p>
  ) : null;

const Field = ({
  id, label, error, hint, optional, children,
}: { id: string; label: string; error?: string; hint?: string; optional?: boolean; children: React.ReactNode }) => (
  <div className="space-y-2">
    <Label htmlFor={id} className="text-base md:text-sm">
      {label}
      {optional && <span className="font-normal text-muted-foreground"> (optional)</span>}
    </Label>
    {children}
    {hint && !error && <p id={`${id}-hint`} className="text-sm text-muted-foreground">{hint}</p>}
    <FieldError id={`${id}-error`} message={error} />
  </div>
);

const describedBy = (id: string, error?: string, hint?: string) => [error ? `${id}-error` : '', hint && !error ? `${id}-hint` : ''].filter(Boolean).join(' ') || undefined;

const CustomField = ({
  field, value, error, onChange,
}: { field: PublicFormField; value: string; error?: string; onChange: (value: string) => void }) => {
  const id = `cf-${field.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
  const common = { id, 'aria-invalid': Boolean(error), 'aria-describedby': describedBy(id, error) };
  return (
    <Field id={id} label={field.label} error={error} optional={!field.required}>
      {field.type === 'select' ? (
        <select {...common} className={NATIVE_SELECT} value={value} onChange={(e) => onChange(e.target.value)} required={field.required}>
          <option value="">Choose one</option>
          {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : field.type === 'textarea' ? (
        <Textarea {...common} className="min-h-[96px] text-base md:text-sm" value={value} onChange={(e) => onChange(e.target.value)} maxLength={1000} required={field.required} />
      ) : (
        <Input
          {...common}
          className={INPUT}
          type={field.type === 'number' ? 'text' : field.type}
          inputMode={field.type === 'number' ? 'decimal' : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={1000}
          required={field.required}
        />
      )}
    </Field>
  );
};

const SubmitRequest: React.FC = () => {
  const { token = '' } = useParams();
  const [search] = useSearchParams();
  const embed = search.get('embed') === '1';

  const [phase, setPhase] = useState<Phase>({ name: 'loading' });
  const [form, setForm] = useState<PublicForm | null>(null);
  const [session, setSession] = useState('');
  const [answers, setAnswers] = useState<FormAnswers>(emptyAnswers);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [announce, setAnnounce] = useState('');
  const [canRetry, setCanRetry] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const doneHeading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    setPhase({ name: 'loading' });
    try {
      const def = await intakeFormService.load(token);
      setForm(def.form);
      setSession(def.session);
      setAnswers((prev) => ({ ...prev, priority: prev.priority || 'medium' }));
      setPhase({ name: 'ready' });
      return def;
    } catch (error) {
      const e = error instanceof IntakeFormError ? error : new IntakeFormError('Something went wrong.', 'unavailable');
      setPhase({
        name: 'unavailable',
        title: e.kind === 'not_found' || e.kind === 'forbidden' ? 'This form is not available' : 'We could not open the form',
        message: e.message,
        retry: e.kind === 'network' || e.kind === 'unavailable' || e.kind === 'rate_limited',
      });
      return null;
    }
  }, [token]);

  useEffect(() => {
    document.title = 'Submit a request';
    load();
  }, [load]);

  useEffect(() => {
    if (form?.title) document.title = form.title;
  }, [form?.title]);

  // Inside an iframe: tell the host page how tall the form is so it can resize without scroll bars.
  useEffect(() => {
    if (!embed || !rootRef.current || typeof ResizeObserver === 'undefined') return undefined;
    const send = () => window.parent?.postMessage({ type: 'flowticket-form-height', height: Math.ceil(document.documentElement.scrollHeight) }, '*');
    const observer = new ResizeObserver(send);
    observer.observe(rootRef.current);
    send();
    return () => observer.disconnect();
  }, [embed, phase.name]);

  const set = <K extends keyof FormAnswers>(key: K, value: FormAnswers[K]) => {
    setAnswers((prev) => ({ ...prev, [key]: value }));
    if (errors[key as string]) setErrors((prev) => ({ ...prev, [key]: '' }));
  };
  const setCustom = (name: string, value: string) => {
    setAnswers((prev) => ({ ...prev, custom_fields: { ...prev.custom_fields, [name]: value } }));
    if (errors[`custom_fields.${name}`]) setErrors((prev) => ({ ...prev, [`custom_fields.${name}`]: '' }));
  };

  const focusFirstError = (fields: Record<string, string>) => {
    const first = Object.keys(fields)[0];
    if (!first) return;
    const id = first.startsWith('custom_fields.') ? `cf-${first.slice(14).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}` : `req-${first}`;
    window.setTimeout(() => document.getElementById(id)?.focus(), 0);
  };

  /** Quick client-side check for the things the server will insist on, so people see problems before sending. */
  const validate = (): Record<string, string> => {
    const found: Record<string, string> = {};
    if (form?.askName && !answers.name.trim()) found.name = 'Please tell us your name.';
    if (!answers.email.trim()) found.email = 'Please enter your e-mail address so we can reach you.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(answers.email.trim())) found.email = 'That e-mail address does not look right.';
    if (answers.subject.trim().length < 3) found.subject = 'Please give your request a short title (at least 3 characters).';
    if (answers.description.trim().length < 5) found.description = 'Please describe what you need (at least a few words).';
    if (form?.askCategory && !answers.category) found.category = 'Please choose a category.';
    for (const f of form?.customFields || []) {
      if (f.required && !(answers.custom_fields[f.name] || '').trim()) found[`custom_fields.${f.name}`] = `${f.label} is required.`;
    }
    return found;
  };

  const send = async (currentSession: string, attempt = 0): Promise<void> => {
    const toSend = picked.filter((f) => f.file && !f.error);
    try {
      const result = await intakeFormService.submit(token, currentSession, answers, toSend.map((f) => f.file as File), toSend.length ? setProgress : undefined);
      setPhase({ name: 'done', reference: result.reference, attachments: result.attachments });
      window.setTimeout(() => doneHeading.current?.focus(), 0);
    } catch (error) {
      const e = error instanceof IntakeFormError ? error : new IntakeFormError('Something went wrong.', 'unavailable');
      if (e.kind === 'session' && attempt === 0) {
        // Expired or sent faster than a person could: fetch a new session and send the same answers once more.
        const def = await intakeFormService.load(token).catch(() => null);
        if (def) {
          setSession(def.session);
          await delay(2300);
          return send(def.session, 1);
        }
      }
      setCanRetry(e.kind === 'network' || e.kind === 'unavailable');
      if (e.kind === 'invalid') {
        setErrors(e.fields);
        if (e.fileErrors.length) {
          // the server numbers the files it received; only valid-looking files were sent, in list order
          setPicked((prev) => {
            const sent = prev.filter((f) => f.file && !f.error);
            const byId = new Map(e.fileErrors.map((fe) => [sent[fe.index]?.id, fe.message]));
            return prev.map((f) => (byId.has(f.id) ? { ...f, error: byId.get(f.id) } : f));
          });
          setAnnounce('Some files cannot be attached. Remove them or choose other files.');
        }
        setSubmitError(Object.keys(e.fields).length ? 'Please check the highlighted answers.' : e.message);
        focusFirstError(e.fields);
      } else {
        setSubmitError(e.message);
      }
    }
  };

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitError(null);
    setNotice(null);
    setCanRetry(false);
    if (picked.some((f) => f.error)) {
      setSubmitError('Some files cannot be attached. Remove them (or choose other files), then send again.');
      window.setTimeout(() => rootRef.current?.querySelector<HTMLButtonElement>('ul[aria-label="Files to send"] button')?.focus(), 0);
      return;
    }
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setSubmitError('Please check the highlighted answers.');
      focusFirstError(found);
      return;
    }
    setSubmitting(true);
    setProgress(picked.some((f) => f.file) ? 0 : null);
    await send(session);
    setProgress(null);
    setSubmitting(false);
  };

  const copyReference = async (reference: string) => {
    try {
      await navigator.clipboard.writeText(reference);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard blocked: the reference is on screen to read or select
    }
  };

  const another = async () => {
    setPicked([]);
    setAnswers(emptyAnswers());
    setErrors({});
    setSubmitError(null);
    await load();
  };

  const shell = (children: React.ReactNode) => (
    <main className={cn(embed ? 'bg-transparent px-0 py-0' : 'min-h-screen bg-muted/30 px-4 py-8 sm:py-12')}>
      <div ref={rootRef} className={cn('mx-auto w-full max-w-xl', embed && 'max-w-none')}>
        <div className={cn('rounded-2xl border bg-card p-5 shadow-sm sm:p-8', embed && 'rounded-xl shadow-none')}>{children}</div>
        {!embed && (
          <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-sm text-muted-foreground">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            Your answers are sent securely and used only to deal with your request.
          </p>
        )}
      </div>
    </main>
  );

  if (phase.name === 'loading') {
    return shell(
      <div className="space-y-5" aria-busy="true" aria-label="Loading the form">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (phase.name === 'unavailable') {
    return shell(
      <div className="space-y-4 text-center" role="alert">
        <AlertCircle className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
        <h1 className="text-xl font-semibold">{phase.title}</h1>
        <p className="text-muted-foreground">{phase.message}</p>
        {phase.retry && <Button className="min-h-11" onClick={load}>Try again</Button>}
      </div>
    );
  }

  if (phase.name === 'done' && form) {
    return shell(
      <div className="space-y-6" role="status" aria-live="polite">
        <div className="flex flex-col items-center gap-3 text-center">
          <CheckCircle2 className="h-12 w-12 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <h1 ref={doneHeading} tabIndex={-1} className="text-2xl font-semibold tracking-tight focus:outline-none">Request sent</h1>
          <p className="text-muted-foreground">{form.successMessage}</p>
        </div>
        {phase.attachments && (phase.attachments.stored > 0 || phase.attachments.skipped.length > 0) && (
          <div className="space-y-2 text-sm">
            {phase.attachments.stored > 0 && (
              <p className="text-center text-muted-foreground">{phase.attachments.stored} file{phase.attachments.stored === 1 ? '' : 's'} attached.</p>
            )}
            {phase.attachments.skipped.length > 0 && (
              <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3" role="alert">
                <p className="font-medium">Your request was sent, but we could not attach {phase.attachments.skipped.length === 1 ? 'this file' : 'these files'}:</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {phase.attachments.skipped.map((f) => <li key={f.name}>{f.name}: {f.reason}</li>)}
                </ul>
                <p className="mt-1 text-muted-foreground">You can send {phase.attachments.skipped.length === 1 ? 'it' : 'them'} by replying to our e-mail once we get in touch.</p>
              </div>
            )}
          </div>
        )}
        <div className="rounded-xl border bg-muted/40 p-4 text-center">
          <p className="text-sm text-muted-foreground">Your reference</p>
          <div className="mt-1 flex items-center justify-center gap-2">
            <span className="select-all font-mono text-2xl font-semibold tracking-wide" data-testid="ticket-reference">{phase.reference}</span>
            <Button type="button" variant="outline" className="h-11 w-11 shrink-0 p-0" onClick={() => copyReference(phase.reference)} aria-label={copied ? 'Reference copied' : 'Copy reference'}>
              {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
            </Button>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">Quote this if you contact us about your request.</p>
        </div>
        <div className="space-y-2">
          <h2 className="text-base font-semibold">What happens next</h2>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground marker:font-medium marker:text-foreground">
            <li>Your request is now with our team.</li>
            <li>Someone will review it and get in touch using the details you gave.</li>
            <li>There is nothing else you need to do.</li>
          </ol>
        </div>
        <div className="text-center">
          <Button type="button" variant="outline" className="min-h-11" onClick={another}>Send another request</Button>
        </div>
      </div>
    );
  }

  if (!form) return null;

  return shell(
    <form onSubmit={onSubmit} noValidate className="space-y-6" aria-labelledby="form-title">
      <div className="space-y-2">
        <h1 id="form-title" className="text-2xl font-semibold tracking-tight">{form.title}</h1>
        {form.intro && <p className="text-muted-foreground">{form.intro}</p>}
        <p className="text-sm text-muted-foreground">No account needed. It takes about a minute.</p>
      </div>

      {notice && (
        <p className="rounded-lg border bg-muted/50 p-3 text-sm" role="status">{notice}</p>
      )}

      <div className="space-y-5">
        {form.askName && (
          <Field id="req-name" label="Your name" error={errors.name}>
            <Input id="req-name" className={INPUT} autoComplete="name" value={answers.name} onChange={(e) => set('name', e.target.value)} maxLength={100} aria-invalid={Boolean(errors.name)} aria-describedby={describedBy('req-name', errors.name)} />
          </Field>
        )}
        <Field id="req-email" label="Your e-mail address" error={errors.email} hint="So we can reach you about this request.">
          <Input id="req-email" className={INPUT} type="email" inputMode="email" autoComplete="email" value={answers.email} onChange={(e) => set('email', e.target.value)} maxLength={254} aria-invalid={Boolean(errors.email)} aria-describedby={describedBy('req-email', errors.email, 'x')} />
        </Field>
        <Field id="req-subject" label="What do you need help with?" error={errors.subject}>
          <Input id="req-subject" className={INPUT} value={answers.subject} onChange={(e) => set('subject', e.target.value)} maxLength={200} placeholder="A short title" aria-invalid={Boolean(errors.subject)} aria-describedby={describedBy('req-subject', errors.subject)} />
        </Field>
        <Field id="req-description" label="Tell us more" error={errors.description} hint="What happened, and what did you expect? Include any error message.">
          <Textarea id="req-description" className="min-h-[140px] text-base md:text-sm" value={answers.description} onChange={(e) => set('description', e.target.value)} maxLength={10000} aria-invalid={Boolean(errors.description)} aria-describedby={describedBy('req-description', errors.description, 'x')} />
        </Field>

        {form.askCategory && (
          <Field id="req-category" label="Category" error={errors.category}>
            <select id="req-category" className={NATIVE_SELECT} value={answers.category} onChange={(e) => set('category', e.target.value)} aria-invalid={Boolean(errors.category)} aria-describedby={describedBy('req-category', errors.category)}>
              <option value="">Choose a category</option>
              {form.categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
        )}

        {form.askPriority && (
          <fieldset className="space-y-2">
            <legend className="text-base font-medium leading-none md:text-sm">How urgent is it?</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {PRIORITIES.map((p) => (
                <label
                  key={p.value}
                  className={cn(
                    'flex min-h-11 cursor-pointer flex-col justify-start rounded-lg border px-3 py-2 text-sm transition-colors focus-within:ring-2 focus-within:ring-ring',
                    answers.priority === p.value ? 'border-primary bg-primary/5' : 'hover:bg-accent/40'
                  )}
                >
                  <input type="radio" name="priority" value={p.value} checked={answers.priority === p.value} onChange={() => set('priority', p.value)} className="sr-only" />
                  <span className="font-medium">{p.label}</span>
                  <span className="text-xs text-muted-foreground">{p.hint}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {form.customFields.map((f) => (
          <CustomField key={f.name} field={f} value={answers.custom_fields[f.name] || ''} error={errors[`custom_fields.${f.name}`]} onChange={(v) => setCustom(f.name, v)} />
        ))}

        {form.attachments?.enabled && (
          <AttachmentsField attachments={form.attachments} files={picked} onChange={(next) => { setPicked(next); setSubmitError(null); setAnnounce(next.length > picked.length ? 'File added.' : 'File removed.'); }} disabled={submitting} progress={progress} announce={announce} />
        )}

        {/* Honeypot: hidden from people and from assistive technology; bots that fill every field give themselves away. */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
          <label htmlFor="req-website">Leave this field empty</label>
          <input id="req-website" name="website" type="text" tabIndex={-1} autoComplete="off" value={answers.website} onChange={(e) => set('website', e.target.value)} />
        </div>
      </div>

      {submitError && (
        <p className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{submitError}</span>
          {canRetry && !submitting && (
            <Button type="submit" variant="outline" size="sm" className="min-h-11 shrink-0">Try again</Button>
          )}
        </p>
      )}

      <Button type="submit" size="lg" className="min-h-11 w-full text-base sm:w-auto" disabled={submitting}>
        {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {submitting ? 'Sending…' : form.submitLabel}
      </Button>
    </form>
  );
};

export default SubmitRequest;
