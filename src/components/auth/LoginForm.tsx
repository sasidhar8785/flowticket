
import React, { useEffect, useState } from 'react';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { PasswordInput } from '@/components/ui-patterns/PasswordInput';
import { PasswordRequirements } from '@/components/ui-patterns/PasswordRequirements';
import { getErrorMessage, isNetworkError } from '@/lib/form-errors';
import { LIMITS, email as emailError, isBlank, firstError, passwordMeetsPolicy, focusFirstInvalidSoon } from '@/lib/validation';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Separator } from "@/components/ui/separator";
import { TwoFactorStep } from '@/components/auth/TwoFactorStep';
import { TwoFactorSettings } from '@/components/auth/TwoFactorSettings';
import { SsoSignInForm } from '@/components/auth/SsoSignInForm';
import { fetchSsoProviders, googleSignInUrl, ssoErrorMessage } from '@/lib/sso';
import { apiClient } from '@/lib/api-client';
import { consumePostLoginPath, rememberNextPath } from '@/lib/post-login';
import { Loader2, Mail, Lock, User, Building2, Ticket, Shield, Zap, BarChart3, KeyRound } from 'lucide-react';

const GoogleIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className={className}>
    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z" />
    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z" />
    <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84z" />
    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z" />
  </svg>
);

export const LoginForm: React.FC = () => {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSignUp, setIsSignUp] = useState(false);
  // Second step of sign-in (two-step verification): set once the password was accepted for an account that has it on
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  // "Continue with Google" is only offered when the server has it configured (fails quietly to hidden)
  const [googleEnabled, setGoogleEnabled] = useState(false);
  // "Sign in with SSO" (the organization's OpenID Connect provider) is offered when any organization has it enabled
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [ssoMode, setSsoMode] = useState(false);
  // Set when the organization requires two-step verification and this account has none yet: sign-in hands out a
  // limited token that only opens the setup (see TwoFactorSettings `enrollment`)
  const [enrollmentToken, setEnrollmentToken] = useState<string | null>(null);
  // Inline, per-field messages (the banner above the form is only for what the server said)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const formRef = React.useRef<HTMLFormElement>(null);
  const [formData, setFormData] = useState({
    email: '',
    password: '',
    confirmPassword: '',
    firstName: '',
    lastName: '',
    tenantDomain: ''
  });

  useEffect(() => {
    const controller = new AbortController();
    fetchSsoProviders(controller.signal).then((providers) => {
      setGoogleEnabled(providers.google);
      setOidcEnabled(providers.oidc);
    });
    return () => controller.abort();
  }, []);

  // /login?next=/some/page: remember a safe in-app path (kept in sessionStorage so it also survives the Google / OIDC
  // round trip) and go there after sign-in instead of the dashboard.
  useEffect(() => {
    const next = searchParams.get('next');
    if (next) rememberNextPath(next);
  }, [searchParams]);

  // The sso-service sends failed Google sign-ins back here as /login?error=<code>
  useEffect(() => {
    const code = searchParams.get('error');
    if (!code) return;
    setError(ssoErrorMessage(code));
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams]);

  const handleInputChange = (field: string, value: string) => {
    setFormData(prev => ({ ...prev, [field]: value }));
    if (error) setError(null);
    if (fieldErrors[field]) setFieldErrors(prev => ({ ...prev, [field]: '' }));
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    
    const problems: Record<string, string> = {};
    const emailProblem = firstError(formData.email, (v) => (isBlank(v) ? 'Enter your email address.' : undefined), emailError);
    if (emailProblem) problems.email = emailProblem;
    if (!formData.password) problems.password = 'Enter your password.';
    setFieldErrors(problems);
    if (Object.keys(problems).length > 0) {
      focusFirstInvalidSoon(formRef.current);
      return;
    }

    setLoading(true);
    try {
      // apiClient.login stores the tokens itself and throws on failure
      const response = await apiClient.login(formData.email, formData.password);
      if (response?.success === false || response?.error) {
        throw new Error(response.error || response.message || 'Sign in failed');
      }
      if (response?.mfa_required && response.mfa_token) {
        // Password accepted, but no session yet: ask for the code from the authenticator app
        setMfaToken(response.mfa_token);
        setFormData(prev => ({ ...prev, password: '' }));
        return;
      }
      if (response?.mfa_enrollment_required && response.enrollment_token) {
        setEnrollmentToken(response.enrollment_token);
        setFormData(prev => ({ ...prev, password: '' }));
        return;
      }
      navigate(consumePostLoginPath());
    } catch (error: any) {
      const errorMessage = error?.status === 401
        ? 'The email or password is not correct. Check them and try again, or use "Forgot password?".'
        : getErrorMessage(error, 'We could not sign you in. Check your email and password and try again.');
      // One message only: the banner above the form (a second toast would say the same thing twice)
      setError(errorMessage);
      // Keep what they typed; put the cursor where they will fix it (email when the network failed is no help)
      setTimeout(() => document.getElementById(isNetworkError(error) ? 'email' : 'password')?.focus(), 0);
    } finally {
      setLoading(false);
    }
  };

  const resetMfa = () => {
    setMfaToken(null);
    setError(null);
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    
    const problems: Record<string, string> = {};
    if (isBlank(formData.firstName)) problems.firstName = 'Enter your first name.';
    if (isBlank(formData.lastName)) problems.lastName = 'Enter your last name.';
    if (isBlank(formData.tenantDomain)) problems.tenantDomain = 'Enter your organization name.';
    const emailProblem = firstError(formData.email, (v) => (isBlank(v) ? 'Enter your email address.' : undefined), emailError);
    if (emailProblem) problems.email = emailProblem;
    if (!passwordMeetsPolicy(formData.password)) problems.password = 'Choose a password that meets every requirement below.';
    if (formData.password !== formData.confirmPassword) problems.confirmPassword = 'Passwords do not match.';
    setFieldErrors(problems);
    if (Object.keys(problems).length > 0) {
      focusFirstInvalidSoon(formRef.current);
      return;
    }

    setLoading(true);
    try {
      const res: any = await apiClient.register({
        email: formData.email.trim(),
        password: formData.password,
        first_name: formData.firstName.trim(),
        last_name: formData.lastName.trim(),
        company: formData.tenantDomain.trim()
      });

      // The server says what happens next: the account exists (sign in now) or it waits for an administrator.
      const status = res?.data?.status ?? res?.status;
      navigate('/onboarding-success', { state: { status: status === 'pending_approval' ? 'pending_approval' : 'active' } });
      
    } catch (error: any) {
      const errorMessage = getErrorMessage(error, 'We could not send your request. Try again.');
      setError(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  const features = [
    { icon: Ticket, title: "Tickets", desc: "Track and resolve requests" },
    { icon: Shield, title: "Access control", desc: "Roles and tenant isolation" },
    { icon: Zap, title: "Workflows", desc: "Automate routine work" },
    { icon: BarChart3, title: "Reports", desc: "See how your team performs" },
  ];

  return (
    <div className="min-h-screen flex">
      {/* Left Panel - Branding */}
      <div className="hidden lg:flex lg:w-1/2 bg-primary relative overflow-hidden">
                
        <div className="relative z-10 flex flex-col justify-between p-12 text-white w-full">
          {/* Logo */}
          <button
            type="button"
            className="flex items-center gap-3 text-left hover:opacity-90 transition-opacity"
            onClick={() => navigate('/')}
            aria-label="FlowTicket home"
          >
            <div className="h-12 w-12 rounded-xl bg-card/20 backdrop-blur flex items-center justify-center">
              <span className="text-white font-bold text-xl">FT</span>
            </div>
            <div>
              <span className="font-semibold text-2xl">FlowTicket</span>
              <p className="text-white/80 text-sm">Service desk</p>
            </div>
          </button>

          {/* Main Content */}
          <div className="space-y-8">
            <div>
              <h1 className="text-4xl font-semibold mb-4">
                Welcome to FlowTicket
              </h1>
              <p className="text-xl text-white/80 leading-relaxed">
                Open-source ticketing and workflow management for your team.
              </p>
            </div>

            {/* Features */}
            <div className="grid grid-cols-2 gap-4">
              {features.map((feature, i) => (
                <div key={i} className="flex items-start gap-3 p-4 rounded-xl bg-card/10 backdrop-blur-sm">
                  <div className="p-2 rounded-lg bg-card/20">
                    <feature.icon className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="font-semibold">{feature.title}</p>
                    <p className="text-sm text-white/80">{feature.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Footer */}
          <div className="text-white/80 text-sm">
            <p>FlowTicket</p>
            <p className="mt-1">v{import.meta.env.VITE_APP_VERSION || '1.0.0'}</p>
          </div>
        </div>
      </div>

      {/* Right Panel - Form */}
      <div className="w-full lg:w-1/2 flex flex-col">
        {/* Mobile Header */}
        <header className="lg:hidden p-4 flex items-center justify-between border-b">
          <button
            type="button"
            className="flex items-center gap-2"
            onClick={() => navigate('/')}
            aria-label="FlowTicket home"
          >
            <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
              <span className="text-white font-bold text-sm">FT</span>
            </div>
            <span className="font-semibold">FlowTicket</span>
          </button>
          <Button variant="ghost" className="h-11" onClick={() => navigate('/')}>
            ← Home
          </Button>
        </header>

        {/* Desktop Home Link */}
        <div className="hidden lg:flex justify-end p-6">
          <Button variant="ghost" onClick={() => navigate('/')} className="text-muted-foreground hover:text-foreground">
            ← Back to Home
          </Button>
        </div>

        {/* Form Container */}
        <div className="flex-1 flex items-center justify-center p-6 lg:p-12">
          <div className="w-full max-w-md space-y-6">
            {mfaToken ? (
              <TwoFactorStep
                mfaToken={mfaToken}
                onVerified={() => navigate(consumePostLoginPath())}
                onBack={resetMfa}
              />
            ) : enrollmentToken ? (
              <TwoFactorSettings
                enrollment={{
                  token: enrollmentToken,
                  onComplete: (session) => {
                    apiClient.completeSsoLogin(session.accessToken, session.refreshToken);
                    navigate(consumePostLoginPath());
                  },
                  onCancel: () => setEnrollmentToken(null),
                }}
              />
            ) : (
            <>
            <div className="text-center lg:text-left">
              <h2 className="text-2xl font-semibold">
                {isSignUp ? 'Request access' : 'Sign in'}
              </h2>
              <p className="text-muted-foreground mt-2">
                {isSignUp
                  ? 'Tell us about you and an administrator will review your request'
                  : 'Use your email and password to continue'
                }
              </p>
            </div>

            <FormAlert message={error} />

            <Card className="border-0 shadow-none lg:border lg:shadow-sm">
              <CardContent className="p-0 lg:p-6">
                {!isSignUp && ssoMode ? (
                  <SsoSignInForm initialEmail={formData.email} onBack={() => setSsoMode(false)} />
                ) : !isSignUp ? (
                  /* Sign In Form */
                  <form ref={formRef} onSubmit={handleSignIn} noValidate className="space-y-4">
                    <FormField label="Email" id="email" required error={fieldErrors.email}>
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
                            maxLength={LIMITS.email}
                            placeholder="you@example.com"
                            value={formData.email}
                            onChange={(e) => handleInputChange('email', e.target.value)}
                            className="pl-10 h-11"
                            disabled={loading}
                          />
                        </div>
                      )}
                    </FormField>

                    <FormField label="Password" id="password" required error={fieldErrors.password}>
                      {(f) => (
                        <div className="relative">
                          <Lock aria-hidden="true" className="pointer-events-none absolute left-3 top-[22px] -translate-y-1/2 h-4 w-4 text-muted-foreground z-10" />
                          <PasswordInput
                            {...f}
                            autoComplete="current-password"
                            maxLength={LIMITS.passwordMax}
                            value={formData.password}
                            onChange={(e) => handleInputChange('password', e.target.value)}
                            className="pl-10 h-11"
                            disabled={loading}
                          />
                        </div>
                      )}
                    </FormField>

                    <div className="text-right -mt-2">
                      <Link to="/forgot-password" className="text-sm text-primary hover:underline">
                        Forgot password?
                      </Link>
                    </div>

                    <Button type="submit" className="w-full h-11" disabled={loading}>
                      {loading ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Signing in…
                        </>
                      ) : (
                        'Sign in'
                      )}
                    </Button>

                    {(googleEnabled || oidcEnabled) && (
                      <>
                        <div className="flex items-center gap-3" role="separator" aria-label="or">
                          <Separator className="flex-1" />
                          <span aria-hidden="true" className="text-xs text-muted-foreground">or</span>
                          <Separator className="flex-1" />
                        </div>
                        {googleEnabled && (
                          <Button
                            type="button"
                            variant="outline"
                            className="w-full h-11"
                            disabled={loading}
                            onClick={() => window.location.assign(googleSignInUrl())}
                          >
                            <GoogleIcon className="mr-2 h-4 w-4" />
                            Continue with Google
                          </Button>
                        )}
                        {oidcEnabled && (
                          <Button
                            type="button"
                            variant="outline"
                            className="w-full h-11"
                            disabled={loading}
                            onClick={() => setSsoMode(true)}
                          >
                            <KeyRound aria-hidden="true" className="mr-2 h-4 w-4" />
                            Sign in with SSO
                          </Button>
                        )}
                      </>
                    )}
                  </form>
                ) : (
                  /* Sign Up Form */
                  <form ref={formRef} onSubmit={handleSignUp} noValidate className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <FormField label="First name" id="firstName" required error={fieldErrors.firstName}>
                        {(f) => (
                          <Input
                            {...f}
                            autoComplete="given-name"
                            maxLength={LIMITS.short}
                            value={formData.firstName}
                            onChange={(e) => handleInputChange('firstName', e.target.value)}
                            className="h-11"
                            disabled={loading}
                          />
                        )}
                      </FormField>
                      <FormField label="Last name" id="lastName" required error={fieldErrors.lastName}>
                        {(f) => (
                          <Input
                            {...f}
                            autoComplete="family-name"
                            maxLength={LIMITS.short}
                            value={formData.lastName}
                            onChange={(e) => handleInputChange('lastName', e.target.value)}
                            className="h-11"
                            disabled={loading}
                          />
                        )}
                      </FormField>
                    </div>

                    <FormField label="Organization" id="domain" required error={fieldErrors.tenantDomain}>
                      {(f) => (
                        <div className="relative">
                          <Building2 aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                          <Input
                            {...f}
                            autoComplete="organization"
                            maxLength={LIMITS.short}
                            placeholder="Your company or team"
                            value={formData.tenantDomain}
                            onChange={(e) => handleInputChange('tenantDomain', e.target.value)}
                            className="pl-10 h-11"
                            disabled={loading}
                          />
                        </div>
                      )}
                    </FormField>

                    <FormField label="Email" id="signup-email" required error={fieldErrors.email}>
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
                            maxLength={LIMITS.email}
                            placeholder="you@example.com"
                            value={formData.email}
                            onChange={(e) => handleInputChange('email', e.target.value)}
                            className="pl-10 h-11"
                            disabled={loading}
                          />
                        </div>
                      )}
                    </FormField>

                    <FormField label="Password" id="signup-password" required error={fieldErrors.password}>
                      {(f) => (
                        <PasswordInput
                          {...f}
                          autoComplete="new-password"
                          maxLength={LIMITS.passwordMax}
                          value={formData.password}
                          onChange={(e) => handleInputChange('password', e.target.value)}
                          className="h-11"
                          disabled={loading}
                        />
                      )}
                    </FormField>
                    <PasswordRequirements password={formData.password} className="-mt-2" />

                    <FormField label="Confirm password" id="confirmPassword" required error={fieldErrors.confirmPassword}>
                      {(f) => (
                        <PasswordInput
                          {...f}
                          autoComplete="new-password"
                          maxLength={LIMITS.passwordMax}
                          value={formData.confirmPassword}
                          onChange={(e) => handleInputChange('confirmPassword', e.target.value)}
                          className="h-11"
                          disabled={loading}
                        />
                      )}
                    </FormField>

                    <Button type="submit" className="w-full h-11" disabled={loading}>
                      {loading ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Submitting…
                        </>
                      ) : (
                        'Request access'
                      )}
                    </Button>

                    <p className="text-xs text-center text-muted-foreground">
                      Your request will be reviewed by an administrator
                    </p>
                  </form>
                )}
              </CardContent>
            </Card>
            </>
            )}

            {/* Toggle Sign In / Sign Up */}
            <div className={mfaToken || enrollmentToken ? 'hidden' : 'text-center'}>
              <p className="text-sm text-muted-foreground">
                {isSignUp ? 'Already have an account?' : "Don't have an account?"}{' '}
                <button
                  type="button"
                  onClick={() => {
                    setIsSignUp(!isSignUp);
                    setError(null);
                    setFieldErrors({});
                  }}
                  className="font-semibold text-primary hover:underline min-h-[44px] px-1"
                >
                  {isSignUp ? 'Sign in' : 'Request access'}
                </button>
              </p>
            </div>

            {/* Mobile Footer */}
            <div className="lg:hidden text-center text-xs text-muted-foreground pt-4 border-t">
              <p>FlowTicket</p>
              <p className="mt-1">v{import.meta.env.VITE_APP_VERSION || '1.0.0'}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
