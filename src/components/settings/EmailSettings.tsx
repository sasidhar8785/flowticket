import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, Info, KeyRound, Loader2, Mail, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { LIMITS, email as emailFormatError, focusFirstInvalidSoon } from '@/lib/validation';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from '@/components/common/appToast';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { useAuth } from '@/contexts/AuthContext';
import { SettingsError, SettingsLayout, SettingsLoading } from '@/components/settings/SettingsLayout';
import { cn } from '@/lib/utils';
import {
  emailSettingsApi, errorText,
  type EmailProviderId, type EmailSettings as EmailData, type EmailSource, type EmailTestResult, type SmtpSecurity,
} from '@/services/tenantSettingsService';

const STATUS_TEXT: Record<EmailSource, string> = {
  tenant: 'Invitations, password setup links, ticket notifications and workflow emails from your organization are sent through your settings below.',
  server: 'Your organization sends through the mail server the person who runs FlowTicket set up. Add your own below to send from your domain.',
  none: 'No outgoing email is set up, so nobody receives email from FlowTicket yet. Invitations show a link you can copy instead.',
};

const PORTS: Record<SmtpSecurity, number> = { starttls: 587, tls: 465, none: 25 };

interface FormState {
  provider: EmailProviderId;
  fromName: string;
  fromAddress: string;
  replyTo: string;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: SmtpSecurity;
  smtpUser: string;
  smtpPassword: string;
  sendgridKey: string;
}

const fromSettings = (d: EmailData): FormState => ({
  provider: d.settings.provider ?? 'smtp',
  fromName: d.settings.fromName ?? '',
  fromAddress: d.settings.fromAddress ?? '',
  replyTo: d.settings.replyTo ?? '',
  smtpHost: d.settings.smtp?.host ?? '',
  smtpPort: String(d.settings.smtp?.port ?? PORTS.starttls),
  smtpSecurity: d.settings.smtp?.security ?? 'starttls',
  smtpUser: d.settings.smtp?.user ?? '',
  smtpPassword: '',
  sendgridKey: '',
});

const SecretField: React.FC<{ id: string; label: string; value: string; onChange: (v: string) => void; placeholder: string; hint: React.ReactNode }> = ({ id, label, value, onChange, placeholder, hint }) => {
  const [visible, setVisible] = useState(false);
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} className="h-11" type={visible ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" spellCheck={false} placeholder={placeholder} />
        <Button type="button" variant="outline" className="h-11 w-11 shrink-0 p-0" onClick={() => setVisible((v) => !v)} aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`} aria-pressed={visible}>
          {visible ? <EyeOff className="h-4 w-4" aria-hidden={true} /> : <Eye className="h-4 w-4" aria-hidden={true} />}
        </Button>
      </div>
      <p className="flex items-center gap-2 text-sm text-muted-foreground"><KeyRound className="h-4 w-4 shrink-0" aria-hidden={true} />{hint}</p>
    </div>
  );
};

/**
 * Settings > Email (tenant administrators): the SMTP server or SendGrid account the organization's mail goes through, the sender
 * and a real test email to the admin's own address. Passwords and keys are stored encrypted and never shown again.
 */
const EmailSettings: React.FC = () => {
  const { user } = useAuth();
  const [data, setData] = useState<EmailData | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [saved, setSaved] = useState<FormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const formRef = React.useRef<HTMLFormElement>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<EmailTestResult | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const apply = useCallback((d: EmailData) => {
    setData(d);
    setForm(fromSettings(d));
    setSaved(fromSettings(d));
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      apply(await emailSettingsApi.get());
    } catch (e) {
      setError(errorText(e, "The email settings couldn't be loaded."));
    }
  }, [apply]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => !!form && !!saved && JSON.stringify(form) !== JSON.stringify(saved), [form, saved]);
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({ when: dirty });
  const set = (patch: Partial<FormState>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    // Editing a field clears its message
    setProblems((p) => {
      const next = { ...p };
      for (const key of Object.keys(patch)) delete next[key];
      return next;
    });
  };

  const validate = (f: FormState): Record<string, string> => {
    const out: Record<string, string> = {};
    if (f.provider === 'smtp') {
      const host = f.smtpHost.trim();
      if (!host) out.smtpHost = 'Enter the name of your mail server, like smtp.example.com.';
      else if (/\s|\/|:\/\//.test(host)) out.smtpHost = 'Enter only the server name, like smtp.example.com, without https:// or spaces.';
      const port = Number(f.smtpPort);
      if (!f.smtpPort.trim()) out.smtpPort = 'Enter a port.';
      else if (!Number.isInteger(port) || port < 1 || port > 65535) out.smtpPort = 'Port must be a whole number from 1 to 65535.';
    }
    if (!f.fromAddress.trim()) out.fromAddress = 'Enter the address mail is sent from.';
    else if (emailFormatError(f.fromAddress)) out.fromAddress = emailFormatError(f.fromAddress) as string;
    if (f.replyTo.trim() && emailFormatError(f.replyTo)) out.replyTo = emailFormatError(f.replyTo) as string;
    return out;
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || !data) return;
    setFormError(null);
    setTest(null);
    const found = validate(form);
    setProblems(found);
    if (Object.keys(found).length > 0) {
      focusFirstInvalidSoon(formRef.current);
      return;
    }
    setSaving(true);
    try {
      const smtp = form.provider === 'smtp';
      const next = await emailSettingsApi.save({
        provider: form.provider,
        fromName: form.fromName.trim(),
        fromAddress: form.fromAddress.trim(),
        replyTo: form.replyTo.trim(),
        ...(smtp ? { smtpHost: form.smtpHost.trim(), smtpPort: Number(form.smtpPort), smtpSecurity: form.smtpSecurity, smtpUser: form.smtpUser.trim() } : {}),
        ...(smtp && form.smtpPassword ? { smtpPassword: form.smtpPassword } : {}),
        ...(!smtp && form.sendgridKey ? { sendgridKey: form.sendgridKey } : {}),
      });
      apply(next);
      toast.success('Email settings saved');
    } catch (err) {
      setFormError(errorText(err, "The settings couldn't be saved."));
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await emailSettingsApi.test());
      setData(await emailSettingsApi.get());
    } catch (err) {
      setTest({ ok: false, source: 'none', label: '', error: errorText(err, "The test email couldn't be sent.") });
    } finally {
      setTesting(false);
    }
  };

  const removeOwn = async () => {
    setConfirmRemove(false);
    try {
      apply(await emailSettingsApi.remove());
      setTest(null);
      toast.success('Your email settings were removed');
    } catch (err) {
      toast.error("Couldn't remove the settings", errorText(err, 'Try again in a moment.'));
    }
  };

  const own = data?.settings.configured === true;
  const canTest = !!data && data.active.source !== 'none' && !dirty;

  return (
    <SettingsLayout title="Email" description="Choose the mail server or provider your organization's email is sent through, and who it comes from.">
      {error ? (
        <SettingsError message={error} onRetry={load} />
      ) : !data || !form ? (
        <SettingsLoading label="Loading email settings…" />
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-start justify-between gap-4 p-6">
              <div className="flex min-w-0 items-start gap-3">
                <Mail className="mt-0.5 h-6 w-6 shrink-0 text-primary" aria-hidden={true} />
                <div className="min-w-0">
                  <p className="text-sm text-muted-foreground">Sending now</p>
                  <p className="text-lg font-semibold" data-testid="email-active-label">{data.active.label}</p>
                  <p className="mt-1 max-w-prose text-sm text-muted-foreground">{STATUS_TEXT[data.active.source]}</p>
                  {data.active.from && <p className="mt-1 break-all text-sm text-muted-foreground">From: {data.active.from}</p>}
                </div>
              </div>
              <Badge variant={data.active.source === 'none' ? 'secondary' : 'default'} className="shrink-0">
                {data.active.source === 'tenant' ? 'Your settings' : data.active.source === 'server' ? 'Shared server' : 'Not set up'}
              </Badge>
            </CardContent>
          </Card>

          <form ref={formRef} onSubmit={save} className="space-y-6" noValidate>
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">How to send</CardTitle>
                <CardDescription>Passwords and keys are stored encrypted and are never shown again.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                {!data.settings.encryptionAvailable && (
                  <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} />
                    Passwords can't be stored yet: the person who runs the server needs to set INTEGRATION_ENCRYPTION_KEY first.
                  </p>
                )}
                <div className="space-y-2 md:max-w-sm">
                  <Label htmlFor="email-provider">Provider</Label>
                  <Select value={form.provider} onValueChange={(v) => set({ provider: v as EmailProviderId })}>
                    <SelectTrigger id="email-provider" className="h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="smtp">Your own mail server (SMTP)</SelectItem>
                      <SelectItem value="sendgrid">SendGrid</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {form.provider === 'smtp' ? (
                  <>
                    <p className="max-w-prose text-sm text-muted-foreground">
                      Works with Microsoft 365, Google Workspace, Amazon SES, Mailgun, Postmark and any mail server. Ask whoever runs your mail for the server name, port and a user name and password for sending.
                    </p>
                    <div className="grid gap-5 md:grid-cols-2">
                      <FormField label="Server" id="smtp-host" required error={problems.smtpHost}>
                        {(f) => <Input {...f} className="h-11" maxLength={253} autoCapitalize="none" value={form.smtpHost} onChange={(e) => set({ smtpHost: e.target.value })} placeholder="smtp.example.com" autoComplete="off" spellCheck={false} />}
                      </FormField>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-2">
                          <Label htmlFor="smtp-security">Security</Label>
                          <Select value={form.smtpSecurity} onValueChange={(v) => set({ smtpSecurity: v as SmtpSecurity, smtpPort: String(PORTS[v as SmtpSecurity]) })}>
                            <SelectTrigger id="smtp-security" className="h-11"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="starttls">STARTTLS</SelectItem>
                              <SelectItem value="tls">TLS</SelectItem>
                              <SelectItem value="none">None</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <FormField label="Port" id="smtp-port" required error={problems.smtpPort}>
                          {(f) => <Input {...f} className="h-11" type="number" min={1} max={65535} inputMode="numeric" value={form.smtpPort} onChange={(e) => set({ smtpPort: e.target.value })} />}
                        </FormField>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="smtp-user">User name (optional)</Label>
                        <Input id="smtp-user" className="h-11" maxLength={LIMITS.email} autoCapitalize="none" value={form.smtpUser} onChange={(e) => set({ smtpUser: e.target.value })} autoComplete="off" spellCheck={false} />
                      </div>
                      <SecretField
                        id="smtp-password" label="Password" value={form.smtpPassword} onChange={(v) => set({ smtpPassword: v })}
                        placeholder={data.settings.smtp?.passwordSet ? 'A password is saved. Enter a new one to replace it.' : 'Password'}
                        hint={data.settings.smtp?.passwordSet ? 'A password is saved. Changing the server needs it again.' : 'No password saved.'}
                      />
                    </div>
                    <p className="text-sm text-muted-foreground">Use STARTTLS on port 587 or TLS on port 465 whenever your server offers it. {data.settings.privateHostsAllowed ? '' : 'Servers on private or local addresses are blocked unless the person who runs FlowTicket allows them.'}</p>
                  </>
                ) : (
                  <>
                    <p className="max-w-prose text-sm text-muted-foreground">
                      Create an API key in your SendGrid account with the Mail Send permission, and verify the sender address or domain there first. SendGrid refuses mail from senders it doesn't know.
                    </p>
                    <div className="md:max-w-xl">
                      <SecretField
                        id="sendgrid-key" label="SendGrid API key" value={form.sendgridKey} onChange={(v) => set({ sendgridKey: v })}
                        placeholder={data.settings.sendgrid?.keySet ? 'A key is saved. Enter a new one to replace it.' : 'SG.…'}
                        hint={data.settings.sendgrid?.keySet ? 'A key is saved.' : 'No key saved.'}
                      />
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Sender</CardTitle>
                <CardDescription>What people see in their inbox.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-5 md:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="from-name">From name</Label>
                  <Input id="from-name" className="h-11" maxLength={LIMITS.short} value={form.fromName} onChange={(e) => set({ fromName: e.target.value })} placeholder="Acme support" autoComplete="off" />
                </div>
                <FormField label="From address" id="from-address" required error={problems.fromAddress}>
                  {(f) => <Input {...f} className="h-11" type="email" inputMode="email" autoCapitalize="none" maxLength={LIMITS.email} value={form.fromAddress} onChange={(e) => set({ fromAddress: e.target.value })} placeholder="help@example.com" autoComplete="off" spellCheck={false} />}
                </FormField>
                <FormField label="Reply-to address (optional)" id="reply-to" error={problems.replyTo}>
                  {(f) => <Input {...f} className="h-11" type="email" inputMode="email" autoCapitalize="none" maxLength={LIMITS.email} value={form.replyTo} onChange={(e) => set({ replyTo: e.target.value })} placeholder="Same as From" autoComplete="off" spellCheck={false} />}
                </FormField>
              </CardContent>
            </Card>

            <FormAlert message={formError} />
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" className="min-h-[44px]" disabled={saving || (!dirty && own)}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                Save changes
              </Button>
              {own && (
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setConfirmRemove(true)}>
                  Remove my settings
                </Button>
              )}
              {!dirty && own && <span className="flex items-center gap-2 text-sm text-muted-foreground"><Info className="h-4 w-4" aria-hidden={true} />Nothing to save.</span>}
            </div>
          </form>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Send a test email</CardTitle>
              <CardDescription>Sends a real message to {user?.email ?? 'your own address'} with what is active right now and shows the result.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" variant="outline" className="min-h-[44px]" disabled={!canTest || testing} onClick={runTest}>
                  {testing && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                  Send test email
                </Button>
                {dirty && <span className="text-sm text-muted-foreground">Save your changes before testing.</span>}
                {data.active.source === 'none' && !dirty && <span className="text-sm text-muted-foreground">Set up email first.</span>}
              </div>
              {test && (
                <p role={test.ok ? 'status' : 'alert'} className={cn('flex items-start gap-2 text-sm', test.ok ? 'text-green-700 dark:text-green-400' : 'text-destructive')}>
                  {test.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} />}
                  {test.ok ? `Test email sent to ${test.to}. ${test.label}.` : test.error || 'The test email could not be delivered.'}
                </p>
              )}
              {!test && data.settings.lastTest && (
                <p className="text-sm text-muted-foreground">
                  Last test on {new Date(data.settings.lastTest.at).toLocaleString()}: {data.settings.lastTest.ok ? 'delivered' : `failed${data.settings.lastTest.error ? `, ${data.settings.lastTest.error}` : ''}`}.
                </p>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove your email settings?</AlertDialogTitle>
            <AlertDialogDescription>
              Your organization's mail then goes through the shared server if there is one. Otherwise no email is sent until you set it up again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]">Keep settings</AlertDialogCancel>
            <AlertDialogAction className="min-h-[44px]" onClick={removeOwn}>Remove settings</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
    </SettingsLayout>
  );
};

export default EmailSettings;
