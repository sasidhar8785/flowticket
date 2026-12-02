import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { AlertCircle, CheckCircle2, Loader2, User } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { PasswordInput } from '@/components/ui-patterns/PasswordInput';
import { PasswordRequirements } from '@/components/ui-patterns/PasswordRequirements';
import { LIMITS, passwordMeetsPolicy, focusFirstInvalidSoon } from '@/lib/validation';
import { AuthPageShell } from '@/components/auth/AuthPageShell';
import {
  MAX_PASSWORD_LENGTH,
  acceptInvite,
  fetchInviteInfo,
  type InviteInfo,
} from '@/components/auth/authRequests';
import { apiClient } from '@/lib/api-client';
import { clearPendingInvite, peekPendingInvite, stashPendingInvite } from '@/lib/post-login';

/** The emailed link carries the token in the URL fragment (#token=...) so it is never sent to a server. */
const readTokenFromUrl = (): string => new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token') || '';

const roleLabel = (role: string) =>
  ({ tenant_admin: 'an administrator', admin: 'an administrator', agent: 'an agent', viewer: 'a customer' } as Record<string, string>)[role] ||
  `a ${role.replace(/_/g, ' ')}`;

type Phase = 'loading' | 'invalid' | 'ready' | 'done';

const AcceptInvite: React.FC = () => {
  const navigate = useNavigate();
  // The link's fragment, or the token carried in sessionStorage across a sign-in round trip (single use).
  const [token] = useState(() => readTokenFromUrl() || peekPendingInvite());
  const [phase, setPhase] = useState<Phase>(token ? 'loading' : 'invalid');
  const [invalidMessage, setInvalidMessage] = useState('The invitation link is incomplete. Open the link from your email again.');
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; password?: string; confirm?: string }>({});
  const formRef = React.useRef<HTMLFormElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [createdAccount, setCreatedAccount] = useState(false);

  useEffect(() => {
    document.title = 'Accept invitation | FlowTicket';
    // The token is now in component state: the sessionStorage copy has done its job (single use).
    clearPendingInvite();
  }, []);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    (async () => {
      const result = await fetchInviteInfo(token);
      if (cancelled) return;
      if (result.ok && result.info) {
        setInfo(result.info);
        setPhase('ready');
      } else {
        setInvalidMessage(
          result.status === 429
            ? 'Too many attempts. Please wait a few minutes and try again.'
            : result.status === 0
              ? result.message || 'Could not reach the server.'
              : 'This invitation has expired, was already used, or was revoked. Ask your administrator to send a new one.'
        );
        setPhase('invalid');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  /** Sign in first, then come back here: the token is carried in sessionStorage because the fragment is lost. */
  const goToSignIn = () => {
    stashPendingInvite(token);
    // A session of a different account would block the right one: end it (the invitation link stays valid).
    if (apiClient.hasToken()) apiClient.clearSession();
    navigate(`/login?next=${encodeURIComponent('/accept-invite')}`);
  };

  const finish = (created: boolean) => {
    // The token is spent: take it out of the address bar and history.
    window.history.replaceState(null, '', window.location.pathname);
    setCreatedAccount(created);
    setPhase('done');
  };

  const handleNewAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const problems: { name?: string; password?: string; confirm?: string } = {};
    if (!name.trim()) problems.name = 'Enter your name.';
    if (!password) problems.password = 'Choose a password.';
    else if (password.length > MAX_PASSWORD_LENGTH) problems.password = `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
    else if (!passwordMeetsPolicy(password)) problems.password = 'Choose a password that meets every requirement below.';
    if (password !== confirm) problems.confirm = 'The two passwords do not match.';
    setFieldErrors(problems);
    if (Object.keys(problems).length > 0) {
      focusFirstInvalidSoon(formRef.current);
      return;
    }

    setSubmitting(true);
    const result = await acceptInvite({ token, name: name.trim(), password });
    setSubmitting(false);

    if (result.ok) {
      finish(true);
    } else if (result.status === 400 && result.code === undefined) {
      setInvalidMessage('This invitation has expired, was already used, or was revoked. Ask your administrator to send a new one.');
      setPhase('invalid');
    } else if (result.status === 401 && result.code === 'SIGN_IN_REQUIRED') {
      // An account for this address appeared in the meantime.
      setNeedsSignIn(true);
    } else if (result.status === 429) {
      setError('Too many attempts. Please wait a few minutes and try again.');
    } else {
      setError(result.message || 'We could not complete this. Try again in a moment.');
    }
  };

  const handleExistingAccount = async () => {
    setError(null);
    setNeedsSignIn(false);
    if (!apiClient.hasToken()) {
      setNeedsSignIn(true);
      return;
    }
    setSubmitting(true);
    const result = await acceptInvite({ token, signedIn: true });
    setSubmitting(false);

    if (result.ok) {
      finish(false);
    } else if (result.status === 401) {
      setNeedsSignIn(true);
    } else if (result.status === 400) {
      setInvalidMessage('This invitation has expired, was already used, or was revoked. Ask your administrator to send a new one.');
      setPhase('invalid');
    } else if (result.status === 429) {
      setError('Too many attempts. Please wait a few minutes and try again.');
    } else {
      setError(result.message || 'We could not complete this. Try again in a moment.');
    }
  };

  if (phase === 'loading') {
    return (
      <AuthPageShell title="Checking your invitation">
        <div role="status" className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
          Just a moment…
        </div>
      </AuthPageShell>
    );
  }

  if (phase === 'invalid') {
    return (
      <AuthPageShell title="This invitation isn't valid">
        <div className="space-y-5 text-center">
          <AlertCircle aria-hidden="true" className="mx-auto h-10 w-10 text-destructive" />
          <p role="alert" className="text-sm text-muted-foreground">{invalidMessage}</p>
          <Button asChild className="h-11 w-full">
            <Link to="/login">Go to sign in</Link>
          </Button>
        </div>
      </AuthPageShell>
    );
  }

  if (phase === 'done' && info) {
    return (
      <AuthPageShell title={createdAccount ? 'Your account is ready' : `You've joined ${info.tenant_name}`}>
        <div className="space-y-5 text-center" role="status">
          <CheckCircle2 aria-hidden="true" className="mx-auto h-10 w-10 text-primary" />
          <p className="text-sm text-muted-foreground">
            {createdAccount
              ? `Sign in with ${info.email} and your new password to open ${info.tenant_name}.`
              : `${info.tenant_name} is now part of your account. You can switch to it from the organization menu.`}
          </p>
          <Button className="h-11 w-full" onClick={() => navigate(createdAccount ? '/login' : '/dashboard', { replace: true })}>
            {createdAccount ? 'Continue to sign in' : 'Go to dashboard'}
          </Button>
        </div>
      </AuthPageShell>
    );
  }

  if (!info) return null;

  const heading = `Join ${info.tenant_name}`;
  const description = `You were invited as ${roleLabel(info.role)} with ${info.email}.`;

  if (info.account_exists) {
    return (
      <AuthPageShell title={heading} description={description}>
        <div className="space-y-4">
          <FormAlert message={error} />
          {needsSignIn ? (
            <div className="space-y-3" role="alert">
              <p className="text-sm text-muted-foreground">
                An account with {info.email} already exists. Sign in with that account and you'll come straight back here to accept.
              </p>
              <Button className="h-11 w-full" onClick={goToSignIn}>
                {apiClient.hasToken() ? 'Sign in with this account' : 'Sign in'}
              </Button>
            </div>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                You already have an account with this email address. Accept to add {info.tenant_name} to it.
              </p>
              <Button className="h-11 w-full" onClick={handleExistingAccount} disabled={submitting}>
                {submitting ? (
                  <>
                    <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />
                    Joining…
                  </>
                ) : (
                  `Join ${info.tenant_name}`
                )}
              </Button>
              {!apiClient.hasToken() && (
                <p className="text-center text-sm text-muted-foreground">
                  You'll be asked to sign in first.
                </p>
              )}
            </>
          )}
        </div>
      </AuthPageShell>
    );
  }

  return (
    <AuthPageShell title={heading} description={description}>
      <form ref={formRef} onSubmit={handleNewAccount} className="space-y-4" noValidate>
        <FormAlert message={error} />
        {needsSignIn && (
          <div role="alert" className="space-y-3">
            <p className="text-sm text-muted-foreground">An account with {info.email} already exists. Sign in with it and you'll come straight back here to accept.</p>
            <Button type="button" className="h-11 w-full" onClick={goToSignIn}>
              Sign in
            </Button>
          </div>
        )}

        <FormField label="Your name" id="invite-name" required error={fieldErrors.name}>
          {(f) => (
            <div className="relative">
              <User aria-hidden="true" className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                {...f}
                autoComplete="name"
                autoFocus
                maxLength={LIMITS.short}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (error) setError(null);
                  if (fieldErrors.name) setFieldErrors((p) => ({ ...p, name: undefined }));
                }}
                className="h-11 pl-10"
                disabled={submitting}
              />
            </div>
          )}
        </FormField>

        <FormField label="Password" id="invite-password" required error={fieldErrors.password}>
          {(f) => (
            <PasswordInput
              {...f}
              autoComplete="new-password"
              maxLength={MAX_PASSWORD_LENGTH}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
                if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
              }}
              className="h-11"
              disabled={submitting}
            />
          )}
        </FormField>
        <PasswordRequirements password={password} className="-mt-2" />

        <FormField label="Confirm password" id="invite-confirm" required error={fieldErrors.confirm}>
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
              disabled={submitting}
            />
          )}
        </FormField>

        <Button type="submit" className="h-11 w-full" disabled={submitting}>
          {submitting ? (
            <>
              <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />
              Creating your account…
            </>
          ) : (
            'Create account and join'
          )}
        </Button>
      </form>
    </AuthPageShell>
  );
};

export default AcceptInvite;
