import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { NETWORK_ERROR_MESSAGE } from '@/lib/form-errors';
import { LIMITS } from '@/lib/validation';
import { ArrowLeft, Loader2, Mail } from 'lucide-react';
import { hasOidcSignIn, oidcSignInUrl } from '@/lib/sso';

interface SsoSignInFormProps {
  initialEmail?: string;
  /** Back to the password form. */
  onBack: () => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * "Sign in with SSO": the user enters their work email, we check that the organization behind the address has single
 * sign-on turned on, and then send the browser to its identity provider (Microsoft Entra ID, Okta, Keycloak, ...).
 */
export const SsoSignInForm: React.FC<SsoSignInFormProps> = ({ initialEmail = '', onBack }) => {
  const [email, setEmail] = useState(initialEmail);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | undefined>();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = email.trim();
    if (!EMAIL_PATTERN.test(value)) {
      setEmailError(value ? 'Enter a valid email address, like name@company.com.' : 'Enter your work email address.');
      document.getElementById('sso-email')?.focus();
      return;
    }
    setEmailError(undefined);
    setError(null);
    setChecking(true);
    try {
      if (!(await hasOidcSignIn(value))) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setError(NETWORK_ERROR_MESSAGE);
          return;
        }
        setError("Single sign-on isn't set up for that address. Go back and use your password, or ask your administrator.");
        return;
      }
      // Leaves the app: the identity provider sends the browser back to /auth/callback when it is done.
      window.location.assign(oidcSignInUrl(value));
    } finally {
      setChecking(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <div className="space-y-1">
        <h3 className="text-base font-semibold">Sign in with your organization</h3>
        <p className="text-sm text-muted-foreground">
          Enter your work email. We&apos;ll send you to your company&apos;s sign-in page.
        </p>
      </div>

      <FormAlert message={error} />

      <FormField label="Work email" id="sso-email" required error={emailError}>
        {(f) => (
          <div className="relative">
            <Mail aria-hidden="true" className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              {...f}
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={LIMITS.email}
              placeholder="you@company.com"
              className="h-11 pl-10"
              value={email}
              onChange={(e) => { setEmail(e.target.value); if (error) setError(null); if (emailError) setEmailError(undefined); }}
              disabled={checking}
              autoFocus
            />
          </div>
        )}
      </FormField>

      <Button type="submit" className="h-11 w-full" disabled={checking}>
        {checking ? (
          <>
            <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />
            Checking…
          </>
        ) : (
          'Continue'
        )}
      </Button>
      <Button type="button" variant="ghost" className="min-h-[44px] w-full" onClick={onBack} disabled={checking}>
        <ArrowLeft aria-hidden="true" className="mr-2 h-4 w-4" />
        Use email and password
      </Button>
    </form>
  );
};

export default SsoSignInForm;
