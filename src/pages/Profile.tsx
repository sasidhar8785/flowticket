import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useAuth } from '@/contexts/AuthContext';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { apiClient } from '@/lib/api-client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { PasswordInput } from '@/components/ui-patterns/PasswordInput';
import { PasswordRequirements } from '@/components/ui-patterns/PasswordRequirements';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { getErrorMessage, getFieldErrors } from '@/lib/form-errors';
import { formatBytes } from '@/lib/upload-policy';
import { useUploadPolicy } from '@/hooks/useUploadPolicy';
import { LIMITS, firstError, isBlank, phone as phoneError, passwordMeetsPolicy, focusFirstInvalidSoon } from '@/lib/validation';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/common/appToast';
import { TwoFactorSettings } from '@/components/auth/TwoFactorSettings';
import UserNotificationPreferences from '@/components/notifications/UserNotificationPreferences';
import { ActiveSessions } from '@/components/profile/ActiveSessions';
import { McpMyConnections } from '@/components/settings/integrations/mcp/McpMyConnections';
import { UserAvatar, clearAvatarCache } from '@/components/common/UserAvatar';
import {
  browserTimeZone,
  describeTimeZone,
  formatDateTime,
  LANGUAGE_LOCALES,
  type DateFormatPreference,
} from '@/lib/datetime';
import { Bell, Building2, Camera, Globe, Loader2, RefreshCw, Shield, Trash2, User as UserIcon } from 'lucide-react';

const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese', it: 'Italian', nl: 'Dutch', ja: 'Japanese', zh: 'Chinese', hi: 'Hindi',
};

const DATE_FORMAT_LABELS: Record<DateFormatPreference, string> = {
  locale: 'Match my language',
  mdy: 'Month/day/year',
  dmy: 'Day/month/year',
  ymd: 'Year-month-day',
};

const AUTO = 'auto';

function supportedTimeZones(): string[] {
  try {
    const list = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone');
    if (list && list.length) return list.includes('UTC') ? list : ['UTC', ...list];
  } catch {
    /* fall through */
  }
  return ['UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'Europe/Paris', 'Asia/Kolkata', 'Asia/Tokyo', 'Asia/Shanghai', 'Australia/Sydney'];
}

const Profile = () => {
  const { user, refreshUser } = useAuth();
  const uploadPolicy = useUploadPolicy();
  const { tenantName } = useEffectiveTenant();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = ['profile', 'security', 'notifications', 'preferences'].includes(searchParams.get('tab') || '')
    ? (searchParams.get('tab') as string)
    : 'profile';

  // ---- personal information ----
  const [form, setForm] = useState({ first_name: '', last_name: '', phone: '', department: '', job_title: '' });
  const [saved, setSaved] = useState(form);
  const lastServerProfile = useRef<typeof form | null>(null);
  const lastServerPrefs = useRef<{ timezone: string; language: string; date_format: DateFormatPreference } | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileErrors, setProfileErrors] = useState<Record<string, string>>({});
  const [profileFormError, setProfileFormError] = useState<string | null>(null);
  const [prefsFormError, setPrefsFormError] = useState<string | null>(null);
  const [passwordFormError, setPasswordFormError] = useState<string | null>(null);
  const profileFormRef = useRef<HTMLFormElement>(null);
  const passwordFormRef = useRef<HTMLFormElement>(null);

  // ---- preferences ----
  const [prefs, setPrefs] = useState({ timezone: AUTO, language: 'en', date_format: 'locale' as DateFormatPreference });
  const [savedPrefs, setSavedPrefs] = useState(prefs);
  const [savingPrefs, setSavingPrefs] = useState(false);

  // ---- avatar ----
  const fileInput = useRef<HTMLInputElement>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);

  // ---- password ----
  const [passwordData, setPasswordData] = useState({ current_password: '', new_password: '', confirm_password: '' });
  const [passwordErrors, setPasswordErrors] = useState<{ current?: string; next?: string; confirm?: string }>({});
  const [savingPassword, setSavingPassword] = useState(false);

  useEffect(() => {
    if (!user) return;
    const fallbackParts = (user.name || '').trim().split(/\s+/).filter(Boolean);
    const next = {
      first_name: user.first_name || fallbackParts[0] || '',
      last_name: user.last_name || fallbackParts.slice(1).join(' '),
      phone: user.phone || '',
      department: user.department || '',
      job_title: user.job_title || '',
    };
    // A refreshed `user` object with the same values must not wipe what the person is typing
    if (JSON.stringify(next) !== JSON.stringify(lastServerProfile.current)) {
      lastServerProfile.current = next;
      setForm(next);
      setSaved(next);
    }
    const nextPrefs = {
      timezone: user.timezone || AUTO,
      language: user.language || 'en',
      date_format: (user.date_format || 'locale') as DateFormatPreference,
    };
    if (JSON.stringify(nextPrefs) !== JSON.stringify(lastServerPrefs.current)) {
      lastServerPrefs.current = nextPrefs;
      setPrefs(nextPrefs);
      setSavedPrefs(nextPrefs);
    }
  }, [user]);

  const timeZones = useMemo(supportedTimeZones, []);
  const profileDirty = (Object.keys(form) as Array<keyof typeof form>).some((k) => form[k].trim() !== saved[k]);
  const prefsDirty = prefs.timezone !== savedPrefs.timezone || prefs.language !== savedPrefs.language || prefs.date_format !== savedPrefs.date_format;

  const passwordDirty = !!(passwordData.current_password || passwordData.new_password || passwordData.confirm_password);
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({ when: profileDirty || prefsDirty || passwordDirty });

  const displayName = [saved.first_name, saved.last_name].filter(Boolean).join(' ') || user?.name || user?.email || '';
  const initials =
    [saved.first_name, saved.last_name].filter(Boolean).map((part) => part.charAt(0)).join('').slice(0, 2).toUpperCase() ||
    user?.email?.charAt(0).toUpperCase() ||
    'U';

  const putProfile = async (body: Record<string, unknown>) => {
    await apiClient.request('/api/profile', { method: 'PUT', body: JSON.stringify(body) });
    try {
      await refreshUser();
    } catch (refreshError) {
      console.error('Could not refresh the user after saving the profile:', refreshError);
      toast.info('Saved', 'Reload the page to see the change everywhere.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileFormError(null);
    const problems: Record<string, string> = {};
    if (isBlank(form.first_name) && isBlank(form.last_name)) problems.first_name = 'Enter your first or last name.';
    const phoneProblem = firstError(form.phone, phoneError);
    if (phoneProblem) problems.phone = phoneProblem;
    setProfileErrors(problems);
    if (Object.keys(problems).length > 0) {
      focusFirstInvalidSoon(profileFormRef.current);
      return;
    }
    setSavingProfile(true);
    try {
      const trimmed = {
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim(),
        phone: form.phone.trim(),
        department: form.department.trim(),
        job_title: form.job_title.trim(),
      };
      await putProfile(trimmed);
      setForm(trimmed);
      setSaved(trimmed); // clears the unsaved-changes guard even when the user refresh was slow
      toast.success('Profile updated', 'Your details are now shown across the app.');
    } catch (error) {
      const fields = getFieldErrors(error);
      if (Object.keys(fields).length > 0) setProfileErrors(fields);
      setProfileFormError(getErrorMessage(error, 'We could not update your profile. Your changes are still here. Try again.'));
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSavePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setPrefsFormError(null);
    setSavingPrefs(true);
    try {
      await putProfile({
        timezone: prefs.timezone === AUTO ? '' : prefs.timezone,
        language: prefs.language,
        date_format: prefs.date_format === 'locale' ? '' : prefs.date_format,
      });
      setSavedPrefs(prefs);
      toast.success('Preferences saved', 'Dates and times now follow your choices.');
    } catch (error) {
      setPrefsFormError(getErrorMessage(error, 'We could not save your preferences. Your choices are still here. Try again.'));
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleAvatarChosen = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!AVATAR_TYPES.includes(file.type)) {
      toast.error('Unsupported picture', 'Use a PNG, JPEG, GIF or WebP image.');
      return;
    }
    if (file.size > uploadPolicy.avatarMaxBytes) {
      toast.error('Picture is too large', `Choose a picture under ${formatBytes(uploadPolicy.avatarMaxBytes)}.`);
      return;
    }
    setAvatarBusy(true);
    try {
      const body = new FormData();
      body.append('avatar', file);
      await apiClient.request('/api/files/avatar', { method: 'POST', body });
      clearAvatarCache();
      await refreshUser();
      toast.success('Photo updated');
    } catch (error) {
      toast.error("Couldn't update your photo", getErrorMessage(error, 'Try again.'));
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setAvatarBusy(true);
    try {
      await apiClient.request('/api/files/avatar', { method: 'DELETE' });
      clearAvatarCache();
      await refreshUser();
      toast.success('Photo removed');
    } catch (error) {
      toast.error("Couldn't remove your photo", getErrorMessage(error, 'Try again.'));
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordFormError(null);
    const errors: typeof passwordErrors = {};
    if (!passwordData.current_password) errors.current = 'Enter your current password.';
    if (!passwordData.new_password) {
      errors.next = 'Enter a new password.';
    } else if (!passwordMeetsPolicy(passwordData.new_password)) {
      errors.next = 'Choose a password that meets every requirement below.';
    } else if (passwordData.new_password === passwordData.current_password) {
      errors.next = 'Choose a password different from your current one.';
    }
    if (passwordData.confirm_password !== passwordData.new_password) errors.confirm = 'The passwords do not match.';
    setPasswordErrors(errors);
    if (Object.keys(errors).length > 0) {
      focusFirstInvalidSoon(passwordFormRef.current);
      return;
    }

    setSavingPassword(true);
    try {
      await apiClient.request('/api/profile', {
        method: 'PUT',
        body: JSON.stringify({
          currentPassword: passwordData.current_password,
          newPassword: passwordData.new_password,
        }),
      });
      toast.success('Password changed', 'You have been signed out on your other devices.');
      setPasswordData({ current_password: '', new_password: '', confirm_password: '' });
    } catch (error) {
      const message = getErrorMessage(error, 'We could not change your password. Check your current password and try again.');
      // The server tells a wrong current password apart from a weak new one; put it next to the field it is about
      if (/current password/i.test(message)) setPasswordErrors({ current: message });
      else setPasswordFormError(message);
      if (/current password/i.test(message)) focusFirstInvalidSoon(passwordFormRef.current);
    } finally {
      setSavingPassword(false);
    }
  };

  const roleVariant = (role?: string): 'default' | 'secondary' | 'destructive' | 'outline' => {
    switch (role) {
      case 'global_admin': return 'destructive';
      case 'tenant_admin': return 'default';
      case 'agent': return 'secondary';
      default: return 'outline';
    }
  };

  const setField = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((prev) => ({ ...prev, [key]: e.target.value }));
    if (profileErrors[key]) setProfileErrors((prev) => ({ ...prev, [key]: '' }));
    if (profileFormError) setProfileFormError(null);
  };

  const previewZone = prefs.timezone === AUTO ? browserTimeZone() : prefs.timezone;
  const previewLocale =
    prefs.date_format === 'mdy' ? 'en-US' : prefs.date_format === 'dmy' ? 'en-GB' : prefs.date_format === 'ymd' ? 'en-CA' : (LANGUAGE_LOCALES[prefs.language] || undefined);
  const preview = (() => {
    try {
      return new Intl.DateTimeFormat(previewLocale, prefs.date_format === 'locale' ? { dateStyle: 'full', timeStyle: 'short', timeZone: previewZone } : { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: previewZone }).format(new Date());
    } catch {
      return formatDateTime(new Date());
    }
  })();

  return (
    <div className="page-form space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Profile</h1>
        <p className="mt-1 text-muted-foreground">Your details, sign-in security, notifications and regional preferences.</p>
      </div>

      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-wrap items-center gap-4">
            <UserAvatar
              avatarUrl={user?.avatar_url}
              version={user?.avatar_updated_at}
              initials={initials}
              alt={`Photo of ${displayName}`}
              className="h-20 w-20"
              fallbackClassName="text-2xl"
            />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-xl font-semibold">{displayName}</h2>
              <p className="truncate text-muted-foreground">{user?.email}</p>
              {(saved.job_title || saved.department) && (
                <p className="truncate text-sm text-muted-foreground">{[saved.job_title, saved.department].filter(Boolean).join(' · ')}</p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Badge variant={roleVariant(user?.role)} className="capitalize">
                  {user?.role?.replace(/_/g, ' ') || 'Viewer'}
                </Badge>
                {tenantName && (
                  <Badge variant="outline">
                    <Building2 className="mr-1 h-3 w-3" aria-hidden="true" />
                    {tenantName}
                  </Badge>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                ref={fileInput}
                type="file"
                accept={AVATAR_TYPES.join(',')}
                className="sr-only"
                aria-label="Choose a profile photo"
                aria-describedby="avatar-hint"
                onChange={(e) => void handleAvatarChosen(e)}
              />
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={avatarBusy} onClick={() => fileInput.current?.click()}>
                {avatarBusy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Camera className="mr-2 h-4 w-4" aria-hidden="true" />}
                {user?.avatar_url ? 'Change photo' : 'Add photo'}
              </Button>
              {user?.avatar_url && (
                <Button type="button" variant="ghost" className="min-h-[44px]" disabled={avatarBusy} onClick={() => void handleRemoveAvatar()}>
                  <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                  Remove
                </Button>
              )}
              <p id="avatar-hint" className="basis-full text-xs text-muted-foreground">PNG, JPEG, GIF or WebP, up to {formatBytes(uploadPolicy.avatarMaxBytes)}.</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={(value) => setSearchParams(value === 'profile' ? {} : { tab: value }, { replace: true })} className="space-y-6">
        <TabsList className="grid h-auto w-full grid-cols-2 sm:grid-cols-4">
          <TabsTrigger value="profile" className="min-h-[44px] gap-2"><UserIcon className="h-4 w-4" aria-hidden="true" />Profile</TabsTrigger>
          <TabsTrigger value="security" className="min-h-[44px] gap-2"><Shield className="h-4 w-4" aria-hidden="true" />Security</TabsTrigger>
          <TabsTrigger value="notifications" className="min-h-[44px] gap-2"><Bell className="h-4 w-4" aria-hidden="true" />Notifications</TabsTrigger>
          <TabsTrigger value="preferences" className="min-h-[44px] gap-2"><Globe className="h-4 w-4" aria-hidden="true" />Preferences</TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="mt-0">
          <Card>
            <CardHeader>
              <CardTitle>Personal information</CardTitle>
              <CardDescription>Your name is shown on tickets and comments.</CardDescription>
            </CardHeader>
            <CardContent>
              <form ref={profileFormRef} onSubmit={handleSaveProfile} className="space-y-4" noValidate>
                <FormAlert message={profileFormError} />
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label="First name" id="profile-first-name" error={profileErrors.first_name}>
                    {(f) => <Input {...f} className="min-h-[44px]" value={form.first_name} onChange={setField('first_name')} autoComplete="given-name" maxLength={LIMITS.short} />}
                  </FormField>
                  <FormField label="Last name" id="profile-last-name" error={profileErrors.last_name}>
                    {(f) => <Input {...f} className="min-h-[44px]" value={form.last_name} onChange={setField('last_name')} autoComplete="family-name" maxLength={LIMITS.short} />}
                  </FormField>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="profile-email">Email</Label>
                  <Input id="profile-email" type="email" value={user?.email || ''} disabled className="min-h-[44px] bg-muted" aria-describedby="profile-email-hint" />
                  <p id="profile-email-hint" className="text-xs text-muted-foreground">Ask your administrator to change your email address.</p>
                </div>
                <FormField label="Phone" id="profile-phone" error={profileErrors.phone}>
                  {(f) => <Input {...f} type="tel" inputMode="tel" className="min-h-[44px]" value={form.phone} onChange={setField('phone')} autoComplete="tel" maxLength={LIMITS.phone} placeholder="+1 555 0100" />}
                </FormField>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label="Department" id="profile-department" error={profileErrors.department}>
                    {(f) => <Input {...f} className="min-h-[44px]" value={form.department} onChange={setField('department')} autoComplete="organization" maxLength={LIMITS.short} placeholder="Engineering" />}
                  </FormField>
                  <FormField label="Job title" id="profile-job-title" error={profileErrors.job_title}>
                    {(f) => <Input {...f} className="min-h-[44px]" value={form.job_title} onChange={setField('job_title')} autoComplete="organization-title" maxLength={LIMITS.short} placeholder="Support engineer" />}
                  </FormField>
                </div>
                <div className="flex justify-end">
                  <Button type="submit" className="min-h-[44px]" disabled={savingProfile || !profileDirty}>
                    {savingProfile && <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                    {savingProfile ? 'Saving…' : 'Save changes'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="security" className="mt-0 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Change password</CardTitle>
              <CardDescription>Changing your password signs you out on your other devices.</CardDescription>
            </CardHeader>
            <CardContent>
              <form ref={passwordFormRef} onSubmit={handleChangePassword} className="space-y-4" noValidate>
                <FormAlert message={passwordFormError} />
                <FormField label="Current password" id="current_password" required error={passwordErrors.current}>
                  {(f) => (
                    <PasswordInput
                      {...f}
                      autoComplete="current-password"
                      maxLength={LIMITS.passwordMax}
                      className="min-h-[44px]"
                      value={passwordData.current_password}
                      onChange={(e) => {
                        setPasswordData((prev) => ({ ...prev, current_password: e.target.value }));
                        if (passwordErrors.current) setPasswordErrors((p) => ({ ...p, current: undefined }));
                        if (passwordFormError) setPasswordFormError(null);
                      }}
                    />
                  )}
                </FormField>

                <FormField label="New password" id="new_password" required error={passwordErrors.next}>
                  {(f) => (
                    <PasswordInput
                      {...f}
                      autoComplete="new-password"
                      maxLength={LIMITS.passwordMax}
                      className="min-h-[44px]"
                      value={passwordData.new_password}
                      onChange={(e) => {
                        setPasswordData((prev) => ({ ...prev, new_password: e.target.value }));
                        if (passwordErrors.next) setPasswordErrors((p) => ({ ...p, next: undefined }));
                        if (passwordFormError) setPasswordFormError(null);
                      }}
                    />
                  )}
                </FormField>
                <PasswordRequirements password={passwordData.new_password} className="-mt-2" />

                <FormField label="Confirm new password" id="confirm_password" required error={passwordErrors.confirm}>
                  {(f) => (
                    <PasswordInput
                      {...f}
                      autoComplete="new-password"
                      maxLength={LIMITS.passwordMax}
                      className="min-h-[44px]"
                      value={passwordData.confirm_password}
                      onChange={(e) => {
                        setPasswordData((prev) => ({ ...prev, confirm_password: e.target.value }));
                        if (passwordErrors.confirm) setPasswordErrors((p) => ({ ...p, confirm: undefined }));
                      }}
                    />
                  )}
                </FormField>

                <div className="flex justify-end">
                  <Button type="submit" className="min-h-[44px]" disabled={savingPassword}>
                    {savingPassword && <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                    {savingPassword ? 'Changing…' : 'Change password'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <TwoFactorSettings />
          <ActiveSessions />
          <McpMyConnections />
        </TabsContent>

        <TabsContent value="notifications" className="mt-0">
          <UserNotificationPreferences embedded />
        </TabsContent>

        <TabsContent value="preferences" className="mt-0">
          <Card>
            <CardHeader>
              <CardTitle>Regional preferences</CardTitle>
              <CardDescription>Choose how dates and times are shown to you across the app.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSavePrefs} className="space-y-4" noValidate>
                <FormAlert message={prefsFormError} />
                <div className="space-y-2">
                  <Label htmlFor="pref-timezone">Time zone</Label>
                  <Select value={prefs.timezone} onValueChange={(value) => setPrefs((p) => ({ ...p, timezone: value }))}>
                    <SelectTrigger id="pref-timezone" className="min-h-[44px]">
                      <SelectValue placeholder="Select a time zone" />
                    </SelectTrigger>
                    <SelectContent className="max-h-72">
                      <SelectItem value={AUTO}>Automatic ({describeTimeZone(browserTimeZone())})</SelectItem>
                      {timeZones.map((zone) => (
                        <SelectItem key={zone} value={zone}>{describeTimeZone(zone)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="pref-language">Language</Label>
                    <Select value={prefs.language} onValueChange={(value) => setPrefs((p) => ({ ...p, language: value }))}>
                      <SelectTrigger id="pref-language" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Object.entries(LANGUAGE_NAMES).map(([code, label]) => (
                          <SelectItem key={code} value={code}>{label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">Sets month names and number style. Screen text is English for now.</p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="pref-date-format">Date format</Label>
                    <Select value={prefs.date_format} onValueChange={(value) => setPrefs((p) => ({ ...p, date_format: value as DateFormatPreference }))}>
                      <SelectTrigger id="pref-date-format" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {(Object.keys(DATE_FORMAT_LABELS) as DateFormatPreference[]).map((key) => (
                          <SelectItem key={key} value={key}>{DATE_FORMAT_LABELS[key]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="rounded-lg border bg-muted/40 p-4" aria-live="polite">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Preview</p>
                  <p className="mt-1 text-sm">{preview}</p>
                </div>
                <div className="flex justify-end">
                  <Button type="submit" className="min-h-[44px]" disabled={savingPrefs || !prefsDirty}>
                    {savingPrefs && <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                    {savingPrefs ? 'Saving…' : 'Save preferences'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
    </div>
  );
};

export default Profile;
