import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from '@/components/common/appToast';
import { getErrorMessage } from '@/lib/form-errors';
import { AlertCircle, Copy, Download, ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  EnrollmentSession,
  TwoFactorSetup,
  TwoFactorStatus,
  confirmEnrollment,
  confirmTwoFactorSetup,
  disableTwoFactor,
  getTwoFactorStatus,
  startEnrollmentSetup,
  startTwoFactorSetup,
} from '@/components/auth/twoFactorRequests';

type Step = 'idle' | 'setup' | 'backup-codes';

const groupSecret = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim();

async function copyToClipboard(text: string, successTitle: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(successTitle);
  } catch {
    toast.error("Couldn't copy", 'Select the text and copy it manually.');
  }
}

export interface TwoFactorEnrollment {
  /** Limited token returned by sign-in (`enrollment_token`); only valid for setup + verify. */
  token: string;
  /** Called after the backup codes were saved, with the session that confirming the first code opened. */
  onComplete: (session: EnrollmentSession) => void;
  /** Called when the user gives up (back to sign in). */
  onCancel?: () => void;
}

const ENROLLMENT_STATUS: TwoFactorStatus = { available: true, enabled: false, pending: false, backup_codes_remaining: 0 };

/**
 * Security section of the profile page: turn two-step verification (authenticator app) on or off.
 * No QR library is part of the project, so the account can be added with the otpauth link or by typing the secret.
 *
 * With `enrollment` the same flow runs on the sign-in screens when the organization requires two-step verification:
 * it starts at once, uses the limited enrollment token and ends by handing the new session to `onComplete`.
 */
export const TwoFactorSettings: React.FC<{ enrollment?: TwoFactorEnrollment }> = ({ enrollment }) => {
  const [status, setStatus] = useState<TwoFactorStatus | null>(enrollment ? ENROLLMENT_STATUS : null);
  const [enrolledSession, setEnrolledSession] = useState<EnrollmentSession | null>(null);
  const autoStarted = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('idle');

  const [starting, setStarting] = useState(false);
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [code, setCode] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [savedCodes, setSavedCodes] = useState(false);

  const [disableOpen, setDisableOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disabling, setDisabling] = useState(false);
  const [disableError, setDisableError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (enrollment) return; // there is no session to ask yet
    setLoadError(null);
    try {
      setStatus(await getTwoFactorStatus());
    } catch (error) {
      setLoadError(getErrorMessage(error, 'Try again.'));
    }
  }, [enrollment]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleStart = async () => {
    setStarting(true);
    setSetupError(null);
    try {
      setSetup(enrollment ? await startEnrollmentSetup(enrollment.token) : await startTwoFactorSetup());
      setCode('');
      setStep('setup');
    } catch (error) {
      toast.error("Couldn't start setup", getErrorMessage(error, 'Try again.'));
    } finally {
      setStarting(false);
    }
  };

  // Forced enrollment: there is nothing to decide first, so show the setup key straight away (once).
  useEffect(() => {
    if (!enrollment || autoStarted.current) return;
    autoStarted.current = true;
    void handleStart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enrollment]);

  const handleCancelSetup = () => {
    if (enrollment) {
      enrollment.onCancel?.();
      return;
    }
    setStep('idle');
    setSetup(null);
    setCode('');
    setSetupError(null);
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) return;
    setConfirming(true);
    setSetupError(null);
    try {
      const result = enrollment ? await confirmEnrollment(enrollment.token, code) : await confirmTwoFactorSetup(code);
      const session = (result as { session?: EnrollmentSession }).session;
      if (enrollment && session) setEnrolledSession(session);
      setBackupCodes(result.backup_codes);
      setSavedCodes(false);
      setSetup(null);
      setCode('');
      setStep('backup-codes');
      await loadStatus();
    } catch (error) {
      setSetupError(getErrorMessage(error, 'That code is not valid. Try again.'));
      setCode('');
    } finally {
      setConfirming(false);
    }
  };

  const downloadBackupCodes = () => {
    const text = [
      'FlowTicket backup codes',
      'Each code works once. Keep this file somewhere safe.',
      '',
      ...backupCodes,
      '',
    ].join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'flowticket-backup-codes.txt';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disablePassword || !disableCode.trim()) {
      setDisableError('Enter your password and a code.');
      return;
    }
    setDisabling(true);
    setDisableError(null);
    try {
      await disableTwoFactor(disablePassword, disableCode.trim());
      setDisableOpen(false);
      setDisablePassword('');
      setDisableCode('');
      toast.success('Two-step verification turned off', 'You have been signed out on your other devices.');
      await loadStatus();
    } catch (error) {
      setDisableError(getErrorMessage(error, 'The password or code is not correct.'));
    } finally {
      setDisabling(false);
    }
  };

  const closeDisableDialog = (open: boolean) => {
    if (disabling) return;
    setDisableOpen(open);
    if (!open) {
      setDisablePassword('');
      setDisableCode('');
      setDisableError(null);
    }
  };

  const enabled = status?.enabled === true;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{enrollment ? 'Set up two-step verification' : 'Two-step verification'}</CardTitle>
          {status && !enrollment && (
            <Badge variant={enabled ? 'default' : 'outline'}>{enabled ? 'On' : 'Off'}</Badge>
          )}
        </div>
        <CardDescription>
          {enrollment
            ? 'Your organization requires a code from an authenticator app when you sign in. Set it up once to continue.'
            : 'Ask for a code from an authenticator app every time you sign in, on top of your password.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!status && !loadError && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading…
          </div>
        )}

        {loadError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/20 bg-destructive/10 p-3">
            <AlertCircle className="h-4 w-4 flex-shrink-0 text-destructive" aria-hidden="true" />
            <p className="flex-1 text-sm text-destructive">{loadError}</p>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => void loadStatus()}>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
              Try again
            </Button>
          </div>
        )}

        {status && !status.available && !enabled && (
          <p className="text-sm text-muted-foreground">
            Two-step verification isn&apos;t available on this server. An administrator needs to set
            <code className="mx-1 rounded bg-muted px-1 py-0.5 text-xs">TWO_FACTOR_ENCRYPTION_KEY</code>
            first.
          </p>
        )}

        {status && step === 'idle' && !enabled && status.available && (
          <div className="flex justify-end">
            <Button type="button" className="min-h-[44px]" onClick={handleStart} disabled={starting}>
              {starting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="mr-2 h-4 w-4" aria-hidden="true" />}
              {starting ? 'Preparing…' : enrollment ? 'Try again' : 'Turn on'}
            </Button>
          </div>
        )}

        {step === 'setup' && setup && (
          <form onSubmit={handleConfirm} className="space-y-5" noValidate>
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">1. Add this account to your authenticator app</h3>
              <p className="text-sm text-muted-foreground">
                Open an authenticator app such as 1Password, Authy or Google Authenticator and add an account with this link,
                or type the key in by hand.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" className="min-h-[44px]" asChild>
                  <a href={setup.otpauth_uri}>
                    <ExternalLink className="mr-2 h-4 w-4" aria-hidden="true" />
                    Open in authenticator app
                  </a>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  onClick={() => void copyToClipboard(setup.otpauth_uri, 'Link copied')}
                >
                  <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
                  Copy link
                </Button>
              </div>
              <div className="space-y-1">
                <Label htmlFor="two-factor-secret">Setup key</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="two-factor-secret"
                    readOnly
                    value={groupSecret(setup.secret)}
                    className="min-h-[44px] max-w-xs font-mono tracking-wider"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-[44px]"
                    onClick={() => void copyToClipboard(setup.secret, 'Key copied')}
                  >
                    <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
                    Copy key
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">Time-based, 6 digits. Anyone with this key can create your codes, so keep it private.</p>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold">2. Enter the 6-digit code</h3>
              <Label htmlFor="two-factor-code" className="sr-only">Verification code</Label>
              <Input
                id="two-factor-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                maxLength={6}
                value={code}
                onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setSetupError(null); }}
                className="min-h-[44px] max-w-[12rem] font-mono tracking-widest"
                aria-invalid={!!setupError}
                aria-describedby={setupError ? 'two-factor-code-error' : undefined}
                disabled={confirming}
              />
              {setupError && <p id="two-factor-code-error" role="alert" className="text-sm text-destructive">{setupError}</p>}
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" className="min-h-[44px]" onClick={handleCancelSetup} disabled={confirming}>
                {enrollment ? 'Back to sign in' : 'Cancel'}
              </Button>
              <Button type="submit" className="min-h-[44px]" disabled={confirming || code.length !== 6}>
                {confirming && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {confirming ? 'Verifying…' : 'Verify and turn on'}
              </Button>
            </div>
          </form>
        )}

        {step === 'backup-codes' && (
          <div className="space-y-4">
            <div role="status" className="rounded-lg border bg-muted/50 p-3">
              <p className="text-sm font-semibold">Two-step verification is on</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Save these backup codes now. If you lose your phone, each code lets you sign in once. They won&apos;t be shown again.
              </p>
            </div>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label="Backup codes">
              {backupCodes.map((backupCode) => (
                <li key={backupCode} className="rounded-md border bg-card px-3 py-2 font-mono text-sm tracking-wider">
                  {backupCode}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                onClick={() => void copyToClipboard(backupCodes.join('\n'), 'Backup codes copied')}
              >
                <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
                Copy codes
              </Button>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={downloadBackupCodes}>
                <Download className="mr-2 h-4 w-4" aria-hidden="true" />
                Download as text
              </Button>
            </div>
            <div className="flex min-h-[44px] items-center gap-3">
              <Checkbox
                id="two-factor-saved"
                checked={savedCodes}
                onCheckedChange={(value) => setSavedCodes(value === true)}
              />
              <Label htmlFor="two-factor-saved" className="cursor-pointer text-sm">I&apos;ve saved my backup codes</Label>
            </div>
            <div className="flex justify-end">
              <Button
                type="button"
                className="min-h-[44px]"
                disabled={!savedCodes}
                onClick={() => {
                  setBackupCodes([]);
                  setStep('idle');
                  if (enrollment && enrolledSession) enrollment.onComplete(enrolledSession);
                }}
              >
                {enrollment ? 'Continue' : 'Done'}
              </Button>
            </div>
          </div>
        )}

        {status && enabled && step === 'idle' && !enrollment && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Backup codes left:{' '}
              <span className={status.backup_codes_remaining <= 2 ? 'font-semibold text-destructive' : 'font-semibold text-foreground'}>
                {status.backup_codes_remaining}
              </span>
              {status.backup_codes_remaining <= 2 && ' - turn two-step verification off and on again to get new codes.'}
            </p>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px] border-destructive text-destructive hover:bg-destructive hover:text-destructive-foreground"
                onClick={() => setDisableOpen(true)}
              >
                Turn off
              </Button>
            </div>
          </div>
        )}
      </CardContent>

      {!enrollment && (
      <AlertDialog open={disableOpen} onOpenChange={closeDisableDialog}>
        <AlertDialogContent>
          <form onSubmit={handleDisable} className="space-y-4" noValidate>
            <AlertDialogHeader>
              <AlertDialogTitle>Turn off two-step verification?</AlertDialogTitle>
              <AlertDialogDescription>
                Your account will be protected by your password alone, and you&apos;ll be signed out on your other devices.
                Confirm with your password and a code from your authenticator app (or a backup code).
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="space-y-2">
              <Label htmlFor="disable-2fa-password">Current password</Label>
              <Input
                id="disable-2fa-password"
                type="password"
                maxLength={128}
                autoComplete="current-password"
                className="min-h-[44px]"
                value={disablePassword}
                onChange={(e) => { setDisablePassword(e.target.value); setDisableError(null); }}
                disabled={disabling}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="disable-2fa-code">Code or backup code</Label>
              <Input
                id="disable-2fa-code"
                type="text"
                maxLength={16}
                autoComplete="one-time-code"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="123456"
                className="min-h-[44px] font-mono tracking-widest"
                value={disableCode}
                onChange={(e) => { setDisableCode(e.target.value); setDisableError(null); }}
                disabled={disabling}
              />
            </div>
            {disableError && (
              <p role="alert" className="text-sm text-destructive">{disableError}</p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel type="button" className="min-h-[44px]" disabled={disabling}>Cancel</AlertDialogCancel>
              <Button
                type="submit"
                variant="destructive"
                className="min-h-[44px]"
                disabled={disabling || !disablePassword || !disableCode.trim()}
              >
                {disabling && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {disabling ? 'Turning off…' : 'Turn off'}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
      )}
    </Card>
  );
};

export default TwoFactorSettings;
