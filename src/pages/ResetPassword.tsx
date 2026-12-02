import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { PasswordInput } from '@/components/ui-patterns/PasswordInput';
import { PasswordRequirements } from '@/components/ui-patterns/PasswordRequirements';
import { passwordMeetsPolicy, focusFirstInvalidSoon } from '@/lib/validation';
import { AuthPageShell } from '@/components/auth/AuthPageShell';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, submitPasswordReset } from '@/components/auth/authRequests';

/** The emailed link carries the token in the URL fragment (#token=...) so it is never sent to a server. */
const readTokenFromUrl = (): string => {
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token');
  return fromHash || new URLSearchParams(window.location.search).get('token') || '';
};

const ResetPassword: React.FC = () => {
  const navigate = useNavigate();
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; confirm?: string }>({});
  const formRef = React.useRef<HTMLFormElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [linkInvalid, setLinkInvalid] = useState(false);

  // Read the token once, then remove it from the address bar / history.
  useEffect(() => {
    const found = readTokenFromUrl();
    setToken(found);
    if (!found) setLinkInvalid(true);
    if (window.location.hash || window.location.search.includes('token=')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const problems: { password?: string; confirm?: string } = {};
    if (!password) problems.password = 'Enter a new password.';
    else if (password.length > MAX_PASSWORD_LENGTH) problems.password = `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
    else if (!passwordMeetsPolicy(password)) problems.password = 'Choose a password that meets every requirement below.';
    if (password !== confirm) problems.confirm = 'The two passwords do not match.';
    setFieldErrors(problems);
    if (problems.password || problems.confirm) {
      focusFirstInvalidSoon(formRef.current);
      return;
    }

    setLoading(true);
    const result = await submitPasswordReset(token, password);
    setLoading(false);

    if (result.ok) {
      setDone(true);
    } else if (result.status === 400 && /invalid|expired/i.test(result.message || '')) {
      setLinkInvalid(true);
    } else if (result.status === 429) {
      setError('Too many attempts. Please wait a few minutes and try again.');
    } else {
      setError(result.message || 'We could not update your password. Try again in a moment.');
    }
  };

  if (done) {
    return (
      <AuthPageShell title="Password updated">
        <div className="space-y-5 text-center" role="status">
          <CheckCircle2 aria-hidden="true" className="mx-auto h-10 w-10 text-primary" />
          <p className="text-sm text-muted-foreground">
            Your password has been changed and you've been signed out everywhere. Sign in with your new password.
          </p>
          <Button className="w-full h-11" onClick={() => navigate('/login', { replace: true })}>
            Continue to sign in
          </Button>
        </div>
      </AuthPageShell>
    );
  }

  if (linkInvalid) {
    return (
      <AuthPageShell title="This link isn't valid">
        <div className="space-y-5 text-center">
          <AlertCircle aria-hidden="true" className="mx-auto h-10 w-10 text-destructive" />
          <p className="text-sm text-muted-foreground">
            The reset link has expired or was already used. Request a new one to continue.
          </p>
          <Button asChild className="w-full h-11">
            <Link to="/forgot-password">Request a new link</Link>
          </Button>
          <p className="text-sm">
            <Link to="/login" className="text-primary hover:underline">
              Back to sign in
            </Link>
          </p>
        </div>
      </AuthPageShell>
    );
  }

  return (
    <AuthPageShell title="Choose a new password" description={`Use at least ${MIN_PASSWORD_LENGTH} characters.`}>
      <form ref={formRef} onSubmit={handleSubmit} className="space-y-4" noValidate>
        <FormAlert message={error} />

        <FormField label="New password" id="new-password" required error={fieldErrors.password}>
          {(f) => (
            <PasswordInput
              {...f}
              autoComplete="new-password"
              autoFocus
              maxLength={MAX_PASSWORD_LENGTH}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
                if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
              }}
              className="h-11"
              disabled={loading}
            />
          )}
        </FormField>
        <PasswordRequirements password={password} className="-mt-2" />

        <FormField label="Confirm password" id="confirm-password" required error={fieldErrors.confirm}>
          {(f) => (
            <PasswordInput
              {...f}
              autoComplete="new-password"
              maxLength={MAX_PASSWORD_LENGTH}
              value={confirm}
              onChange={(e) => {
                setConfirm(e.target.value);
                if (error) setError(null);
                if (fieldErrors.confirm) setFieldErrors((p) => ({ ...p, confirm: undefined }));
              }}
              className="h-11"
              disabled={loading}
            />
          )}
        </FormField>

        <Button type="submit" className="w-full h-11" disabled={loading}>
          {loading ? (
            <>
              <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />
              Updating…
            </>
          ) : (
            'Update password'
          )}
        </Button>
      </form>
    </AuthPageShell>
  );
};

export default ResetPassword;
