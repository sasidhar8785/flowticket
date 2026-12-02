import React, { useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { apiClient } from '@/lib/api-client';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { getErrorMessage } from '@/lib/form-errors';
import { Loader2, ShieldCheck } from 'lucide-react';

interface TwoFactorStepProps {
  /** Short-lived token from the first sign-in step (password or Google). */
  mfaToken: string;
  /** Called after the code was accepted and the session tokens are stored. */
  onVerified: () => void;
  /** Called when the user gives up and goes back to the first step. */
  onBack: () => void;
  backLabel?: string;
}

/**
 * Second step of sign-in (two-step verification): heading, error banner and the code form.
 * Shared by the password login (LoginForm) and the Google sign-in return page (AuthCallback).
 */
export const TwoFactorStep: React.FC<TwoFactorStepProps> = ({ mfaToken, onVerified, onBack, backLabel = 'Back to sign in' }) => {
  const { toast } = useToast();
  const [code, setCode] = useState('');
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | undefined>();

  const codeReady = useBackupCode ? code.replace(/[\s-]/g, '').length >= 10 : code.length === 6;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!codeReady) {
      setCodeError(useBackupCode ? 'Enter one of your backup codes.' : 'Enter the 6-digit code from your authenticator app.');
      document.getElementById('mfa-code')?.focus();
      return;
    }
    setCodeError(undefined);
    setLoading(true);
    try {
      const response = await apiClient.verifyTwoFactorLogin(mfaToken, code.trim());
      if (typeof response?.backup_codes_remaining === 'number' && response.backup_codes_remaining <= 2) {
        toast({
          title: 'Backup codes running low',
          description: `You have ${response.backup_codes_remaining} left. Turn two-step verification off and on again in your profile to get new ones.`,
        });
      }
      onVerified();
    } catch (err: any) {
      // One message only, next to the form (a toast would repeat it)
      setError(getErrorMessage(err, 'That code did not work. Try again.'));
      setCode('');
    } finally {
      setLoading(false);
      setTimeout(() => document.getElementById('mfa-code')?.focus(), 0);
    }
  };

  return (
    <>
      <div className="text-center lg:text-left">
        <h2 className="text-2xl font-semibold">Two-step verification</h2>
        <p className="text-muted-foreground mt-2">
          {useBackupCode
            ? 'Enter one of the backup codes you saved when you turned on two-step verification.'
            : 'Enter the 6-digit code from your authenticator app.'}
        </p>
      </div>

      <FormAlert message={error} />

      <Card className="border-0 shadow-none lg:border lg:shadow-sm">
        <CardContent className="p-0 lg:p-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField
              label={useBackupCode ? 'Backup code' : 'Verification code'}
              id="mfa-code"
              required
              error={codeError}
              hint={useBackupCode ? 'Each backup code works once.' : 'The code changes every 30 seconds.'}
            >
              {(f) => (
                <div className="relative">
                  <ShieldCheck aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    {...f}
                    key={useBackupCode ? 'backup' : 'totp'}
                    type="text"
                    inputMode={useBackupCode ? 'text' : 'numeric'}
                    autoComplete="one-time-code"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoFocus
                    maxLength={useBackupCode ? 16 : 6}
                    placeholder={useBackupCode ? 'xxxxx-xxxxx' : '123456'}
                    value={code}
                    onChange={(e) => {
                      setCode(useBackupCode ? e.target.value : e.target.value.replace(/\D/g, '').slice(0, 6));
                      if (error) setError(null);
                      if (codeError) setCodeError(undefined);
                    }}
                    className="pl-10 h-11 font-mono tracking-widest"
                    disabled={loading}
                  />
                </div>
              )}
            </FormField>

            <Button type="submit" className="w-full h-11" disabled={loading}>
              {loading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Verifying…
                </>
              ) : (
                'Verify and sign in'
              )}
            </Button>

            <div className="flex flex-col items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                className="min-h-[44px] text-primary"
                onClick={() => { setUseBackupCode(v => !v); setCode(''); setError(null); setCodeError(undefined); }}
                disabled={loading}
              >
                {useBackupCode ? 'Use your authenticator app instead' : 'Use a backup code'}
              </Button>
              <Button type="button" variant="ghost" className="min-h-[44px] text-muted-foreground" onClick={onBack} disabled={loading}>
                {backLabel}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </>
  );
};
