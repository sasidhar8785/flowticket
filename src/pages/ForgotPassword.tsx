import React, { useState } from 'react';
import { Link } from 'react-router';
import { Loader2, Mail, MailCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { LIMITS, email as emailFormatError } from '@/lib/validation';
import { AuthPageShell } from '@/components/auth/AuthPageShell';
import { requestPasswordReset } from '@/components/auth/authRequests';

const ForgotPassword: React.FC = () => {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | undefined>();
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmed = email.trim();
    const problem = !trimmed ? 'Enter the email address you sign in with.' : emailFormatError(trimmed);
    setEmailError(problem);
    if (problem) {
      document.getElementById('email')?.focus();
      return;
    }

    setLoading(true);
    const result = await requestPasswordReset(trimmed);
    setLoading(false);

    // The API answers 202 whether or not the address belongs to an account.
    if (result.ok) {
      setSubmitted(true);
    } else if (result.status === 429) {
      setError('Too many requests. Please wait a few minutes and try again.');
    } else {
      setError(result.message || 'We could not send the reset link. Try again in a moment.');
    }
  };

  if (submitted) {
    return (
      <AuthPageShell title="Check your email">
        <div className="space-y-5 text-center" role="status">
          <MailCheck aria-hidden="true" className="mx-auto h-10 w-10 text-primary" />
          <p className="text-sm text-muted-foreground">
            If an account exists for <span className="font-medium text-foreground">{email.trim()}</span>, we've
            sent a link to reset the password. The link works once and expires in 30 minutes.
          </p>
          <Button asChild className="w-full h-11">
            <Link to="/login">Back to sign in</Link>
          </Button>
        </div>
      </AuthPageShell>
    );
  }

  return (
    <AuthPageShell
      title="Forgot your password?"
      description="Enter your email and we'll send you a link to choose a new one."
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <FormAlert message={error} />

        <FormField label="Email" id="email" required error={emailError}>
          {(f) => (
            <div className="relative">
              <Mail aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                {...f}
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                maxLength={LIMITS.email}
                placeholder="you@example.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (error) setError(null);
                  if (emailError) setEmailError(undefined);
                }}
                className="pl-10 h-11"
                disabled={loading}
              />
            </div>
          )}
        </FormField>

        <Button type="submit" className="w-full h-11" disabled={loading}>
          {loading ? (
            <>
              <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />
              Sending…
            </>
          ) : (
            'Send reset link'
          )}
        </Button>

        <p className="text-center text-sm">
          <Link to="/login" className="text-primary hover:underline">
            Back to sign in
          </Link>
        </p>
      </form>
    </AuthPageShell>
  );
};

export default ForgotPassword;
