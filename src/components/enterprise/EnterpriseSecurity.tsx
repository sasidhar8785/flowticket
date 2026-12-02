import React, { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Lock, Key, Shield, RefreshCw, Info } from 'lucide-react';
import { SsoSettingsCard } from '@/components/enterprise/SsoSettingsCard';
import { tenantService } from '@/services/TenantService';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';

interface SecuritySettings {
  two_factor_required: boolean;
  /** Idle timeout: sign out after this many minutes without activity. */
  session_timeout_minutes: number;
  /** Hard cap on a session in hours; 0 = no limit. */
  max_session_age_hours: number;
  password_policy: {
    min_length: number;
    require_uppercase: boolean;
    require_lowercase: boolean;
    require_numbers: boolean;
    require_symbols: boolean;
    /** Reject the last N passwords; 0 = off. */
    history_count: number;
  };
  audit_log_retention_days: number;
}

interface EnterpriseSecurityProps {
  tenantId?: string;
}

const DEFAULT_SETTINGS: SecuritySettings = {
  two_factor_required: false,
  session_timeout_minutes: 480,
  max_session_age_hours: 0,
  password_policy: {
    min_length: 10,
    require_uppercase: true,
    require_lowercase: true,
    require_numbers: true,
    require_symbols: false,
    history_count: 0,
  },
  audit_log_retention_days: 90,
};

const IP_PATTERN = /^[0-9a-fA-F:.]+(\/\d{1,3})?$/;

const EnterpriseSecurity: React.FC<EnterpriseSecurityProps> = ({ tenantId }) => {
  const [settings, setSettings] = useState<SecuritySettings>(DEFAULT_SETTINGS);
  const [ipAllowlistText, setIpAllowlistText] = useState('');
  // The address this browser reaches the server from, so an admin can add it before turning the allowlist on
  const [currentIp, setCurrentIp] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The form is only editable once the stored policy has been loaded, so saving can never overwrite it with defaults.
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const { confirm, confirmDialog } = useConfirm();

  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    setLoadState('loading');
    tenantService.getSecuritySettings(tenantId)
      .then((policy) => {
        if (cancelled) return;
        setSettings({
          two_factor_required: Boolean(policy.two_factor_required),
          session_timeout_minutes: policy.session_timeout_minutes ?? DEFAULT_SETTINGS.session_timeout_minutes,
          max_session_age_hours: policy.max_session_age_hours ?? DEFAULT_SETTINGS.max_session_age_hours,
          password_policy: { ...DEFAULT_SETTINGS.password_policy, ...(policy.password_policy || {}) },
          audit_log_retention_days: policy.audit_log_retention_days ?? DEFAULT_SETTINGS.audit_log_retention_days,
        });
        setIpAllowlistText((policy.ip_whitelist || []).join('\n'));
        setCurrentIp(policy.current_ip ?? null);
        setLoadState('ready');
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Error loading security settings:', error);
        setLoadState('error');
      });
    return () => { cancelled = true; };
  }, [tenantId, loadAttempt]);

  const updatePasswordPolicy = (field: keyof SecuritySettings['password_policy'], value: number | boolean) => {
    setSettings((prev) => ({ ...prev, password_policy: { ...prev.password_policy, [field]: value } }));
  };

  if (!tenantId) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          Choose a tenant above to edit its security policy.
        </CardContent>
      </Card>
    );
  }

  const handleSave = async () => {
    if (loadState !== 'ready') return;
    const ipAllowlist = ipAllowlistText.split('\n').map((ip) => ip.trim()).filter(Boolean);
    const badIp = ipAllowlist.find((ip) => !IP_PATTERN.test(ip));
    if (badIp) {
      toast.error('Check the IP allowlist', `"${badIp}" is not a valid IP address or CIDR range.`);
      return;
    }
    if (settings.session_timeout_minutes < 15 || settings.session_timeout_minutes > 1440) {
      toast.error('Idle timeout out of range', 'Use a value between 15 and 1440 minutes.');
      return;
    }
    if (settings.max_session_age_hours < 0 || settings.max_session_age_hours > 720) {
      toast.error('Maximum session length out of range', 'Use 0 for no limit, or up to 720 hours.');
      return;
    }
    if (settings.password_policy.min_length < 10 || settings.password_policy.min_length > 128) {
      toast.error('Minimum length out of range', 'Use a value between 10 and 128 characters.');
      return;
    }
    if (settings.password_policy.history_count < 0 || settings.password_policy.history_count > 24) {
      toast.error('Password history out of range', 'Use a value between 0 and 24.');
      return;
    }
    if (settings.audit_log_retention_days < 30 || settings.audit_log_retention_days > 2555) {
      toast.error('Retention out of range', 'Use a value between 30 and 2555 days.');
      return;
    }

    const ok = await confirm({
      title: 'Replace the security policy?',
      description: 'The saved policy for this tenant is replaced with the values on this page. It applies to new sign-ins at once and to signed-in people within a minute.',
      confirmLabel: 'Save policy',
    });
    if (!ok) return;

    setSaving(true);
    try {
      await tenantService.updateSecuritySettings({ ...settings, ip_whitelist: ipAllowlist }, tenantId);
      toast.success('Security policy saved');
    } catch (error) {
      console.error('Error saving security settings:', error);
      // The server explains refusals such as an allowlist that would lock the admin out
      toast.error("Couldn't save the security policy", error instanceof Error && error.message && error.message !== 'Failed to update security settings'
        ? error.message
        : 'Check your connection and permissions, then try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-xl font-semibold">Security policy</h2>
          <p className="text-muted-foreground">Sign-in, password and retention rules for the selected tenant.</p>
        </div>
        <Button className="min-h-[44px]" onClick={handleSave} disabled={saving || loadState !== 'ready'}>
          {saving && <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {saving ? 'Saving…' : 'Save policy'}
        </Button>
      </div>

      <div role="note" className="flex items-start gap-3 rounded-lg border bg-muted/50 p-4 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>
          {loadState === 'loading' && 'Loading the saved policy…'}
          {loadState === 'ready' && 'These rules are enforced: password rules when passwords are set, session limits and the allowlist at sign-in and on every request, and audit entries are removed after the retention period. Platform administrators are exempt from the allowlist.'}
          {loadState === 'error' && (
            <>
              Couldn&apos;t load the saved policy, so editing is turned off to avoid overwriting it.{' '}
              <button type="button" className="underline" onClick={() => setLoadAttempt((n) => n + 1)}>Try again</button>
            </>
          )}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Lock className="h-5 w-5" aria-hidden="true" />
              Sign-in and access
            </CardTitle>
            <CardDescription>Authentication requirements and network limits.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="sec-2fa" className="text-base">Require two-factor authentication</Label>
                <div className="text-sm text-muted-foreground">People without it must set it up at their next sign-in.</div>
              </div>
              <Switch
                id="sec-2fa"
                checked={settings.two_factor_required}
                onCheckedChange={(checked) => setSettings((prev) => ({ ...prev, two_factor_required: checked }))}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="sec-timeout">Idle timeout (minutes)</Label>
              <Input
                id="sec-timeout"
                type="number"
                className="min-h-[44px]"
                value={settings.session_timeout_minutes}
                onChange={(e) => setSettings((prev) => ({ ...prev, session_timeout_minutes: parseInt(e.target.value, 10) || 0 }))}
                min={15}
                max={1440}
              />
              <p className="text-sm text-muted-foreground">Sign out inactive users after 15 to 1440 minutes.</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="sec-maxage">Maximum session length (hours)</Label>
              <Input
                id="sec-maxage"
                type="number"
                className="min-h-[44px]"
                value={settings.max_session_age_hours}
                onChange={(e) => setSettings((prev) => ({ ...prev, max_session_age_hours: Math.max(0, parseInt(e.target.value, 10) || 0) }))}
                min={0}
                max={720}
              />
              <p className="text-sm text-muted-foreground">Sign everyone out after this long, however active they are. 0 means no limit.</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="sec-ips">IP allowlist</Label>
              <Textarea
                id="sec-ips"
                placeholder={'One address or CIDR range per line\n192.168.1.0/24'}
                value={ipAllowlistText}
                onChange={(e) => setIpAllowlistText(e.target.value)}
                rows={4}
              />
              <p className="text-sm text-muted-foreground">
                Optional. Leave empty to allow any address. When set, only these addresses can sign in or use the app.
                You can&apos;t save a list that leaves out your own address.
              </p>
              {currentIp && (
                <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <span>Your address: <span className="font-mono text-foreground">{currentIp}</span></span>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-[44px]"
                    disabled={ipAllowlistText.split('\n').map((ip) => ip.trim()).includes(currentIp)}
                    onClick={() => setIpAllowlistText((prev) => (prev.trim() ? `${prev.trim()}\n${currentIp}` : currentIp))}
                  >
                    Add my address
                  </Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Key className="h-5 w-5" aria-hidden="true" />
              Password policy
            </CardTitle>
            <CardDescription>Requirements for passwords in this tenant.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="sec-minlen">Minimum length</Label>
              <Input
                id="sec-minlen"
                type="number"
                className="min-h-[44px]"
                value={settings.password_policy.min_length}
                onChange={(e) => updatePasswordPolicy('min_length', parseInt(e.target.value, 10) || 0)}
                min={10}
                max={128}
              />
              <p className="text-sm text-muted-foreground">At least 10 characters, up to 128.</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="sec-history">Don&apos;t allow reusing the last passwords</Label>
              <Input
                id="sec-history"
                type="number"
                className="min-h-[44px]"
                value={settings.password_policy.history_count}
                onChange={(e) => updatePasswordPolicy('history_count', Math.max(0, parseInt(e.target.value, 10) || 0))}
                min={0}
                max={24}
              />
              <p className="text-sm text-muted-foreground">How many previous passwords are remembered. 0 turns this off.</p>
            </div>

            <div className="space-y-3">
              {([
                ['require_uppercase', 'Uppercase letters (A–Z)'],
                ['require_lowercase', 'Lowercase letters (a–z)'],
                ['require_numbers', 'Numbers (0–9)'],
                ['require_symbols', 'Symbols (!@#$)'],
              ] as const).map(([field, label]) => (
                <div key={field} className="flex items-center justify-between gap-4">
                  <Label htmlFor={`sec-${field}`} className="text-sm font-normal">{label}</Label>
                  <Switch
                    id={`sec-${field}`}
                    checked={settings.password_policy[field]}
                    onCheckedChange={(checked) => updatePasswordPolicy(field, checked)}
                  />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5" aria-hidden="true" />
              Audit retention
            </CardTitle>
            <CardDescription>How long audit entries are kept.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Label htmlFor="sec-retention">Retention (days)</Label>
            <Input
              id="sec-retention"
              type="number"
              className="min-h-[44px]"
              value={settings.audit_log_retention_days}
              onChange={(e) => setSettings((prev) => ({ ...prev, audit_log_retention_days: parseInt(e.target.value, 10) || 0 }))}
              min={30}
              max={2555}
            />
            <p className="text-sm text-muted-foreground">Between 30 and 2555 days. Older entries are deleted automatically every day.</p>
          </CardContent>
        </Card>
      </div>

      <SsoSettingsCard tenantId={tenantId} />
      {confirmDialog}
    </div>
  );
};

export default EnterpriseSecurity;
