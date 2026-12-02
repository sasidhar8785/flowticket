import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, RefreshCw, Settings } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { platformService, type PlatformSettings, type PlatformSettingsPatch } from '@/services/platformService';
import { getErrorMessage } from '@/lib/form-errors';

type FlagKey = 'maintenance_mode' | 'debug_mode' | 'email_notifications' | 'auto_approve_users';

const ROWS: Array<{ key: FlagKey; label: string; description: string }> = [
  { key: 'maintenance_mode', label: 'Maintenance mode', description: 'Everyone except platform administrators sees a "we\'ll be right back" page until you turn it off.' },
  { key: 'debug_mode', label: 'Debug mode', description: 'Verbose request logging on the API gateway and diagnostics in the service logs. Leave off in normal operation.' },
  { key: 'email_notifications', label: 'Email notifications', description: 'Platform-wide switch for notification e-mail. Password resets and invitations are always sent.' },
  { key: 'auto_approve_users', label: 'Auto-approve users', description: 'When self-service sign-up is open, new accounts are created at once. Turn off to review each request under User approvals.' },
];

/** Admin > Settings > Quick settings: platform-wide switches stored in platform_settings and enforced by the services. */
export const QuickSettings: React.FC = () => {
  const { confirm, confirmDialog } = useConfirm();
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [saving, setSaving] = useState<FlagKey | null>(null);
  const [message, setMessage] = useState('');
  const [savedMessage, setSavedMessage] = useState('');

  const load = useCallback(async () => {
    setState('loading');
    try {
      const s = await platformService.getSettings();
      setSettings(s);
      setMessage(s.maintenance_mode.message);
      setSavedMessage(s.maintenance_mode.message);
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (key: FlagKey, patch: PlatformSettingsPatch, success: string) => {
    setSaving(key);
    try {
      const next = await platformService.updateSettings(patch);
      setSettings(next);
      setMessage(next.maintenance_mode.message);
      setSavedMessage(next.maintenance_mode.message);
      toast.success(success);
    } catch (e) {
      toast.error("Couldn't save the setting", getErrorMessage(e, 'Try again.'));
    } finally {
      setSaving(null);
    }
  };

  const toggle = async (key: FlagKey, enabled: boolean) => {
    if (key === 'maintenance_mode' && enabled) {
      const ok = await confirm({
        title: 'Turn on maintenance mode?',
        description: 'Everyone except platform administrators is locked out immediately. You can turn it off here at any time.',
        confirmLabel: 'Turn on',
        destructive: true,
      });
      if (!ok) return;
    }
    const patch: PlatformSettingsPatch = key === 'maintenance_mode'
      ? { maintenance_mode: { enabled, message: message.trim() || undefined } }
      : ({ [key]: { enabled } } as PlatformSettingsPatch);
    const row = ROWS.find((r) => r.key === key)!;
    await save(key, patch, `${row.label} ${enabled ? 'on' : 'off'}`);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg"><Settings className="h-5 w-5" aria-hidden="true" />Quick settings</CardTitle>
        <CardDescription>Platform-wide switches. Changes take effect within a few seconds.</CardDescription>
      </CardHeader>
      <CardContent>
        {state === 'loading' && <div className="space-y-4" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>}
        {state === 'error' && (
          <div role="alert" className="flex flex-col items-center gap-3 p-6 text-center">
            <AlertCircle className="h-6 w-6 text-destructive" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">Quick settings could not be loaded.</p>
            <Button variant="outline" className="min-h-[44px] gap-2" onClick={() => void load()}><RefreshCw className="h-4 w-4" aria-hidden="true" />Try again</Button>
          </div>
        )}
        {state === 'ready' && settings && (
          <div className="space-y-5">
            {ROWS.map((row, index) => (
              <React.Fragment key={row.key}>
                {index > 0 && <Separator />}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5">
                      <Label htmlFor={`qs-${row.key}`} className="text-sm font-medium">{row.label}</Label>
                      <p id={`qs-${row.key}-hint`} className="text-xs text-muted-foreground">{row.description}</p>
                    </div>
                    <Switch
                      id={`qs-${row.key}`}
                      aria-describedby={`qs-${row.key}-hint`}
                      checked={settings[row.key].enabled}
                      disabled={saving !== null}
                      onCheckedChange={(checked) => void toggle(row.key, checked)}
                    />
                  </div>
                  {row.key === 'maintenance_mode' && (
                    <div className="space-y-2">
                      <Label htmlFor="qs-maintenance-message" className="text-xs text-muted-foreground">Message shown to visitors</Label>
                      <Textarea id="qs-maintenance-message" rows={2} maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} />
                      {message.trim() !== savedMessage && message.trim() !== '' && (
                        <Button size="sm" variant="outline" className="min-h-[44px]" disabled={saving !== null}
                          onClick={() => void save('maintenance_mode', { maintenance_mode: { enabled: settings.maintenance_mode.enabled, message: message.trim() } }, 'Maintenance message saved')}>
                          Save message
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </React.Fragment>
            ))}
          </div>
        )}
      </CardContent>
      {confirmDialog}
    </Card>
  );
};

export default QuickSettings;
