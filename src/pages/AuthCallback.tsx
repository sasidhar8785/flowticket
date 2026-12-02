import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { TwoFactorStep } from '@/components/auth/TwoFactorStep';
import { TwoFactorSettings } from '@/components/auth/TwoFactorSettings';
import { apiClient } from '@/lib/api-client';
import { consumePostLoginPath } from '@/lib/post-login';
import { parseSsoFragment, type SsoCallbackResult } from '@/lib/sso';
import { AlertCircle, Loader2 } from 'lucide-react';

/**
 * Landing page of the single sign-on round trip (Google or the organization's OpenID Connect provider; public route /auth/callback).
 * The tokens arrive in the URL fragment; it is removed from the address bar before anything else happens.
 */
const AuthCallback: React.FC = () => {
  const navigate = useNavigate();
  // Pure read: the fragment is cleared in the effect below, so a second render (StrictMode) sees the same value.
  const [result, setResult] = useState<SsoCallbackResult>(() => parseSsoFragment(window.location.hash));
  const handled = useRef(false);

  useEffect(() => {
    // Never leave tokens in the address bar, history or a shared screenshot.
    if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
    if (handled.current) return;
    handled.current = true;
    if (result.kind === 'session') {
      apiClient.completeSsoLogin(result.accessToken, result.refreshToken);
      // The protected area mounts AuthProvider, which loads the user from the stored token.
      navigate(consumePostLoginPath(), { replace: true });
    }
  }, [result, navigate]);

  const backToSignIn = () => {
    setResult({ kind: 'invalid' });
    navigate('/login', { replace: true });
  };

  return (
    <main className="min-h-screen flex items-center justify-center bg-background p-6">
      <div className="w-full max-w-md space-y-6">
        {result.kind === 'mfa' ? (
          <TwoFactorStep
            mfaToken={result.mfaToken}
            onVerified={() => navigate(consumePostLoginPath(), { replace: true })}
            onBack={backToSignIn}
          />
        ) : result.kind === 'enroll' ? (
          <TwoFactorSettings
            enrollment={{
              token: result.enrollmentToken,
              onComplete: (session) => {
                apiClient.completeSsoLogin(session.accessToken, session.refreshToken);
                navigate(consumePostLoginPath(), { replace: true });
              },
              onCancel: backToSignIn,
            }}
          />
        ) : result.kind === 'session' ? (
          <div role="status" className="flex flex-col items-center gap-3 text-center">
            <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-muted-foreground" />
            <p className="text-muted-foreground">Signing you in…</p>
          </div>
        ) : (
          <div className="space-y-4 text-center">
            <div role="alert" className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 flex items-center gap-2 text-left">
              <AlertCircle aria-hidden="true" className="h-4 w-4 text-destructive flex-shrink-0" />
              <p className="text-sm text-destructive">
                {result.kind === 'error' ? result.message : "We couldn't complete single sign-on. The link may have expired. Try again."}
              </p>
            </div>
            <Button className="min-h-[44px]" onClick={() => navigate('/login', { replace: true })}>
              Back to sign in
            </Button>
          </div>
        )}
      </div>
    </main>
  );
};

export default AuthCallback;
