import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, ImagePlus, Loader2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { LIMITS, email as emailFormatError, url as urlFormatError, focusFirstInvalidSoon } from '@/lib/validation';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/common/appToast';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { useTenant } from '@/hooks/useTenant';
import { useUploadPolicy } from '@/hooks/useUploadPolicy';
import { formatBytes } from '@/lib/upload-policy';
import { SettingsError, SettingsLayout, SettingsLoading } from '@/components/settings/SettingsLayout';
import {
  WEEKDAYS,
  messageOf,
  organizationApi,
  type BusinessHours,
  type Organization,
  type Weekday,
} from '@/services/organizationSettingsService';

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

const DEFAULT_HOURS: BusinessHours = {
  monday: { enabled: true, start: '09:00', end: '17:00' },
  tuesday: { enabled: true, start: '09:00', end: '17:00' },
  wednesday: { enabled: true, start: '09:00', end: '17:00' },
  thursday: { enabled: true, start: '09:00', end: '17:00' },
  friday: { enabled: true, start: '09:00', end: '17:00' },
  saturday: { enabled: false, start: '09:00', end: '13:00' },
  sunday: { enabled: false, start: '09:00', end: '13:00' },
};

const LOCALES: Array<[string, string]> = [
  ['en-US', 'English (United States)'],
  ['en-GB', 'English (United Kingdom)'],
  ['en-AU', 'English (Australia)'],
  ['en-IN', 'English (India)'],
  ['de-DE', 'Deutsch (Deutschland)'],
  ['fr-FR', 'Français (France)'],
  ['es-ES', 'Español (España)'],
  ['pt-BR', 'Português (Brasil)'],
  ['it-IT', 'Italiano (Italia)'],
  ['nl-NL', 'Nederlands (Nederland)'],
  ['ja-JP', '日本語 (日本)'],
];

const dayLabel = (day: Weekday) => day.charAt(0).toUpperCase() + day.slice(1);

function allTimeZones(): string[] {
  try {
    const list = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone');
    if (list?.length) return ['UTC', ...list.filter((z) => z !== 'UTC')];
  } catch {
    /* older browsers: fall through */
  }
  return ['UTC', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Kolkata', 'Asia/Tokyo', 'Australia/Sydney'];
}

interface FormState {
  name: string;
  logoUrl: string;
  supportEmail: string;
  timezone: string;
  locale: string;
  hours: BusinessHours;
}

function toForm(org: Organization): FormState {
  const s = org.settings ?? {};
  const hours = { ...DEFAULT_HOURS };
  for (const day of WEEKDAYS) hours[day] = { ...DEFAULT_HOURS[day], ...(s.business_hours?.[day] ?? {}) };
  return {
    name: org.name ?? '',
    logoUrl: org.logo_url ?? '',
    supportEmail: s.support_email ?? '',
    timezone: s.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC',
    locale: s.locale ?? 'en-US',
    hours,
  };
}

const readAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The image couldn't be read."));
    reader.readAsDataURL(file);
  });

/**
 * Settings > General: organization name, logo, support address, time zone, language and business hours.
 * Stored by the tenant service (tenants.name / logo_url / settings). Business hours are the working week of
 * your support team; the time zone is the one they are expressed in.
 */
const GeneralSettings: React.FC = () => {
  const { refreshTenants } = useTenant();
  const uploadPolicy = useUploadPolicy(); // the logo limit comes from the server (TENANT_LOGO_MAX_BYTES)
  const [org, setOrg] = useState<Organization | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [saved, setSaved] = useState<FormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const zones = useMemo(allTimeZones, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await organizationApi.get();
      const next = toForm(data);
      setOrg(data);
      setForm(next);
      setSaved(next);
    } catch (e) {
      setError(messageOf(e, "Your organization settings couldn't be loaded."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => !!form && !!saved && JSON.stringify(form) !== JSON.stringify(saved), [form, saved]);
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({ when: dirty });

  const patch = (changes: Partial<FormState>) => setForm((current) => (current ? { ...current, ...changes } : current));
  const patchDay = (day: Weekday, changes: Partial<BusinessHours[Weekday]>) =>
    setForm((current) => (current ? { ...current, hours: { ...current.hours, [day]: { ...current.hours[day], ...changes } } } : current));

  const onLogoFile = async (file: File | undefined) => {
    setLogoError(null);
    if (!file) return;
    if (!LOGO_TYPES.includes(file.type)) return setLogoError('Use a PNG, JPEG, WebP or GIF image.');
    if (file.size > uploadPolicy.logoMaxBytes) return setLogoError(`The image is too large. Keep it under ${formatBytes(uploadPolicy.logoMaxBytes)}.`);
    try {
      patch({ logoUrl: await readAsDataUrl(file) });
    } catch (e) {
      setLogoError(messageOf(e, "The image couldn't be read."));
    }
  };

  // Field by field, so each message sits next to the field it is about (shown after the first save attempt)
  const problems = useMemo(() => {
    const out: Record<string, string> = {};
    if (!form) return out;
    if (form.name.trim().length < 2) out.name = 'Enter your organization name (at least 2 characters).';
    const emailProblem = emailFormatError(form.supportEmail);
    if (emailProblem) out.supportEmail = emailProblem;
    if (form.logoUrl && !form.logoUrl.startsWith('data:image/')) {
      const logoProblem = urlFormatError(form.logoUrl);
      if (logoProblem) out.logoUrl = 'The logo must be an uploaded image or a web address starting with https://.';
    }
    for (const day of WEEKDAYS) {
      const d = form.hours[day];
      if (d.enabled && (!d.start || !d.end)) out[`hours-${day}`] = `Set when ${dayLabel(day)} opens and closes.`;
      else if (d.enabled && d.end <= d.start) out[`hours-${day}`] = `${dayLabel(day)} closes before it opens.`;
    }
    return out;
  }, [form]);
  const problemCount = Object.keys(problems).length;
  const shown = (key: string) => (showErrors ? problems[key] : undefined);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!form) return;
    setSaveError(null);
    setShowErrors(true);
    if (problemCount > 0) {
      focusFirstInvalidSoon(formRef.current);
      return;
    }
    setSaving(true);
    try {
      const updated = await organizationApi.update({
        name: form.name.trim(),
        logo_url: form.logoUrl.trim() || null,
        settings: {
          support_email: form.supportEmail.trim() || null,
          timezone: form.timezone,
          locale: form.locale,
          business_hours: form.hours,
        },
      });
      const next = toForm(updated);
      setOrg(updated);
      setForm(next);
      setSaved(next);
      toast.success('General settings saved');
      void refreshTenants();
    } catch (e) {
      setSaveError(messageOf(e, 'We could not save your settings. Your changes are still here. Try again in a moment.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsLayout title="General" description="Your organization’s name, logo, language and working hours.">
      {error ? (
        <SettingsError message={error} onRetry={load} />
      ) : !form || !org ? (
        <SettingsLoading label="Loading settings…" />
      ) : (
        <form ref={formRef} onSubmit={save} className="space-y-6" noValidate>
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Organization</CardTitle>
              <CardDescription>Shown to your customers in emails and on the portal.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <FormField label="Name" id="org-name" required error={shown('name')}>
                {(f) => <Input {...f} className="h-11" autoComplete="organization" value={form.name} maxLength={LIMITS.short} onChange={(e) => patch({ name: e.target.value })} />}
              </FormField>

              <div className="space-y-2">
                <Label htmlFor="org-domain">Domain</Label>
                <Input id="org-domain" className="h-11" value={org.domain ?? ''} readOnly disabled aria-describedby="org-domain-help" />
                <p id="org-domain-help" className="text-sm text-muted-foreground">The domain is set when the organization is created.</p>
              </div>

              <FormField label="Support email" id="org-support" error={shown('supportEmail')}>
                {(f) => (
                  <Input
                    {...f}
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={LIMITS.email}
                    className="h-11"
                    placeholder="support@yourcompany.com"
                    value={form.supportEmail}
                    onChange={(e) => patch({ supportEmail: e.target.value })}
                  />
                )}
              </FormField>

              <div className="space-y-2">
                <Label htmlFor="org-logo-url">Logo</Label>
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted">
                    {form.logoUrl ? (
                      <img src={form.logoUrl} alt="Organization logo preview" className="h-full w-full object-contain" />
                    ) : (
                      <Building2 className="h-6 w-6 text-muted-foreground" aria-hidden={true} />
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      ref={fileRef}
                      type="file"
                      accept={LOGO_TYPES.join(',')}
                      className="sr-only"
                      aria-label="Upload a logo image"
                      onChange={(e) => {
                        void onLogoFile(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => fileRef.current?.click()}>
                      <ImagePlus className="mr-2 h-4 w-4" aria-hidden={true} />
                      Upload image
                    </Button>
                    {form.logoUrl && (
                      <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => patch({ logoUrl: '' })}>
                        <Trash2 className="mr-2 h-4 w-4" aria-hidden={true} />
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
                <Input
                  id="org-logo-url"
                  type="url"
                  inputMode="url"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={LIMITS.url}
                  className="h-11"
                  placeholder="Or paste an image address (https://…)"
                  value={form.logoUrl.startsWith('data:') ? '' : form.logoUrl}
                  aria-invalid={!!shown('logoUrl')}
                  aria-describedby="org-logo-message"
                  onChange={(e) => patch({ logoUrl: e.target.value })}
                />
                {shown('logoUrl') ? (
                  <p id="org-logo-message" className="text-sm text-destructive">{shown('logoUrl')}</p>
                ) : logoError ? (
                  <p id="org-logo-message" role="alert" className="text-sm text-destructive">{logoError}</p>
                ) : (
                  <p id="org-logo-message" className="text-sm text-muted-foreground">PNG, JPEG, WebP or GIF, up to {formatBytes(uploadPolicy.logoMaxBytes)}. A square image works best.</p>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Language and time zone</CardTitle>
              <CardDescription>Used for dates, times and the working hours below.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-6 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="org-timezone">Time zone</Label>
                <Select value={form.timezone} onValueChange={(value) => patch({ timezone: value })}>
                  <SelectTrigger id="org-timezone" className="h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {(zones.includes(form.timezone) ? zones : [form.timezone, ...zones]).map((zone) => (
                      <SelectItem key={zone} value={zone}>{zone.replace(/_/g, ' ')}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="org-locale">Language and region</Label>
                <Select value={form.locale} onValueChange={(value) => patch({ locale: value })}>
                  <SelectTrigger id="org-locale" className="h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LOCALES.map(([code, label]) => (
                      <SelectItem key={code} value={code}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Business hours</CardTitle>
              <CardDescription>When your support team is available, in the time zone above.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y">
                {WEEKDAYS.map((day) => {
                  const d = form.hours[day];
                  return (
                    <li key={day} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                      <div className="flex min-h-[44px] w-40 items-center gap-3">
                        <Switch id={`hours-${day}`} checked={d.enabled} onCheckedChange={(checked) => patchDay(day, { enabled: checked })} aria-label={`${dayLabel(day)} open`} />
                        <Label htmlFor={`hours-${day}`} className="font-medium">{dayLabel(day)}</Label>
                      </div>
                      {d.enabled ? (
                        <div className="flex items-center gap-2">
                          <Input type="time" aria-label={`${dayLabel(day)} opens`} aria-invalid={!!shown(`hours-${day}`)} className="h-11 w-32" value={d.start} onChange={(e) => patchDay(day, { start: e.target.value })} />
                          <span className="text-muted-foreground" aria-hidden={true}>to</span>
                          <Input type="time" aria-label={`${dayLabel(day)} closes`} className="h-11 w-32" value={d.end} onChange={(e) => patchDay(day, { end: e.target.value })} />
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground">Closed</span>
                      )}
                      {shown(`hours-${day}`) && <p className="basis-full text-sm text-destructive">{shown(`hours-${day}`)}</p>}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>

          <FormAlert message={saveError} />

          <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center justify-between gap-3 border-t bg-background/95 px-1 py-4 backdrop-blur">
            <p role={showErrors && problemCount ? 'alert' : 'status'} className={`text-sm ${showErrors && problemCount ? 'text-destructive' : 'text-muted-foreground'}`}>
              {showErrors && problemCount ? `Fix ${problemCount} ${problemCount === 1 ? 'field' : 'fields'} marked above to save.` : dirty ? 'You have unsaved changes.' : 'All changes saved.'}
            </p>
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={!dirty || saving} onClick={() => setForm(saved)}>
                Discard changes
              </Button>
              <Button type="submit" className="min-h-[44px]" disabled={!dirty || saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                Save changes
              </Button>
            </div>
          </div>
        </form>
      )}
      <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
    </SettingsLayout>
  );
};

export default GeneralSettings;
