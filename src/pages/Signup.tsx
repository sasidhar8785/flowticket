import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { apiClient } from '@/lib/api-client';
import { FormField } from '@/components/ui-patterns/FormField';
import { PasswordInput } from '@/components/ui-patterns/PasswordInput';
import { getErrorMessage } from '@/lib/form-errors';
import { LIMITS, email as emailFormatError, focusFirstInvalidSoon } from '@/lib/validation';
import { fetchSsoProviders, googleSignInUrl } from '@/lib/sso';
import { SsoSignInForm } from '@/components/auth/SsoSignInForm';
import { SALES_MAILTO, formatMoney, CURRENCIES, isFree, usePublicPlans } from '@/components/pricing/pricingUtils';
import { AlertCircle, CheckCircle2, Circle, Clock, KeyRound, Loader2, MailCheck } from 'lucide-react';

interface FormState {
  firstName: string;
  lastName: string;
  email: string;
  company: string;
  teamSize: string;
  industry: string;
  password: string;
  confirmPassword: string;
}

type FormErrors = Partial<Record<keyof FormState | 'terms' | 'form', string>>;

const passwordRules = [
  { id: 'length', label: 'At least 10 characters', test: (p: string) => p.length >= 10 },
  { id: 'case', label: 'Upper and lower case letters', test: (p: string) => /[a-z]/.test(p) && /[A-Z]/.test(p) },
  { id: 'number', label: 'A number', test: (p: string) => /\d/.test(p) },
];

const TEAM_SIZES = [
  { value: '1-5', label: '1 to 5 people', suggests: 'free' },
  { value: '6-20', label: '6 to 20 people', suggests: 'starter' },
  { value: '21-50', label: '21 to 50 people', suggests: 'professional' },
  { value: '51-200', label: '51 to 200 people', suggests: 'enterprise' },
  { value: '200+', label: 'More than 200 people', suggests: 'enterprise' },
];

const INDUSTRIES = [
  { value: 'technology', label: 'Technology' },
  { value: 'healthcare', label: 'Healthcare' },
  { value: 'finance', label: 'Finance' },
  { value: 'education', label: 'Education' },
  { value: 'government', label: 'Government' },
  { value: 'retail', label: 'Retail' },
  { value: 'manufacturing', label: 'Manufacturing' },
  { value: 'other', label: 'Other' },
];

const GoogleIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className={className}>
    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z" />
    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z" />
    <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84z" />
    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z" />
  </svg>
);

type Outcome = { status: 'active' | 'pending_approval'; message?: string } | null;

const Signup: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedPlan = (searchParams.get('plan') || 'free').toLowerCase();
  const { plans, state: plansState, reload: reloadPlans } = usePublicPlans();
  const [selectedPlan, setSelectedPlan] = useState(requestedPlan);
  const [loading, setLoading] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const formRef = React.useRef<HTMLFormElement>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [signupDisabled, setSignupDisabled] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [ssoMode, setSsoMode] = useState(false);
  const [form, setForm] = useState<FormState>({
    firstName: '',
    lastName: '',
    email: '',
    company: '',
    teamSize: '',
    industry: '',
    password: '',
    confirmPassword: '',
  });

  useEffect(() => {
    document.title = 'Create an account | FlowTicket';
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchSsoProviders(controller.signal).then((p) => {
      setGoogleEnabled(p.google);
      setOidcEnabled(p.oidc);
    });
    return () => controller.abort();
  }, []);

  // Once the catalog is loaded, fall back to the first free plan when ?plan= is not a plan that exists or needs sales
  useEffect(() => {
    if (plansState !== 'ready' || plans.length === 0) return;
    const wanted = plans.find((p) => p.id === requestedPlan);
    if (wanted && !wanted.contact_sales) setSelectedPlan(wanted.id);
    else setSelectedPlan((plans.find((p) => isFree(p)) ?? plans.find((p) => !p.contact_sales))?.id ?? 'free');
  }, [plansState, plans, requestedPlan]);

  const askedForEnterprise = requestedPlan === 'enterprise' || plans.find((p) => p.id === requestedPlan)?.contact_sales;
  const selfServePlans = useMemo(() => plans.filter((p) => !p.contact_sales), [plans]);
  const enterprisePlan = plans.find((p) => p.contact_sales);
  const usd = CURRENCIES[0];
  const suggestedId = TEAM_SIZES.find((t) => t.value === form.teamSize)?.suggests;
  const suggestedPlan = plans.find((p) => p.id === suggestedId);

  const update = (field: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (errors[field] || errors.form) {
      setErrors((prev) => ({ ...prev, [field]: undefined, form: undefined }));
    }
  };

  const validate = (): boolean => {
    const next: FormErrors = {};
    if (!form.firstName.trim()) next.firstName = 'Enter your first name.';
    if (!form.lastName.trim()) next.lastName = 'Enter your last name.';
    if (!form.email.trim()) next.email = 'Enter your email address.';
    else if (emailFormatError(form.email)) next.email = emailFormatError(form.email);
    if (!form.company.trim()) next.company = 'Enter your organization name.';
    if (!form.teamSize) next.teamSize = 'Choose your team size.';
    if (!passwordRules.every((rule) => rule.test(form.password))) next.password = 'Choose a password that meets every requirement.';
    if (form.password !== form.confirmPassword) next.confirmPassword = 'Passwords do not match.';
    if (!acceptedTerms) next.terms = 'Accept the terms and privacy policy to continue.';
    setErrors(next);
    const ok = Object.keys(next).length === 0;
    if (!ok) focusFirstInvalidSoon(formRef.current);
    return ok;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    setLoading(true);
    setSignupDisabled(false);
    try {
      const res: any = await apiClient.register({
        email: form.email.trim(),
        password: form.password,
        first_name: form.firstName.trim(),
        last_name: form.lastName.trim(),
        company: form.company.trim(),
        plan: selectedPlan,
        team_size: form.teamSize,
        industry: form.industry || undefined,
      });
      const status = res?.status ?? res?.data?.status;
      setOutcome({ status: status === 'pending_approval' ? 'pending_approval' : 'active', message: res?.message });
      window.scrollTo?.({ top: 0 });
    } catch (error: any) {
      const message = getErrorMessage(error, 'We could not create your account. Try again.');
      if (/sign-?up is disabled|SIGNUP_DISABLED/i.test(message)) setSignupDisabled(true);
      setErrors({ form: message }); // shown once, in the banner above the form
      // The fields were disabled while sending, which drops focus to the page: put it back in the form
      window.setTimeout(() => { if (document.activeElement === document.body) document.getElementById('signup-email')?.focus(); }, 50);
    } finally {
      setLoading(false);
    }
  };

  const field = (
    id: keyof FormState,
    label: string,
    opts: { type?: string; autoComplete?: string; maxLength?: number } = {}
  ) => {
    const common = {
      autoComplete: opts.autoComplete,
      value: form[id],
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => update(id, e.target.value),
      disabled: loading,
      className: 'h-11',
      maxLength: opts.maxLength ?? LIMITS.short,
    };
    return (
      <FormField label={label} id={`signup-${id}`} required error={errors[id]}>
        {(f) =>
          opts.type === 'password' ? (
            <PasswordInput {...f} {...common} maxLength={LIMITS.passwordMax} />
          ) : (
            <Input
              {...f}
              {...common}
              type={opts.type || 'text'}
              {...(opts.type === 'email' ? { inputMode: 'email' as const, autoCapitalize: 'none', spellCheck: false } : {})}
            />
          )
        }
      </FormField>
    );
  };

  const brand = (
    <Link to="/" className="mb-4 flex min-h-[44px] items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-xs font-semibold text-primary-foreground">FT</span>
      FlowTicket
    </Link>
  );

  if (outcome) {
    const pending = outcome.status === 'pending_approval';
    return (
      <main className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
        <Card className="w-full max-w-lg text-center">
          <CardHeader className="items-center space-y-4">
            {pending ? (
              <Clock className="h-12 w-12 text-primary" aria-hidden="true" />
            ) : (
              <MailCheck className="h-12 w-12 text-green-600 dark:text-green-400" aria-hidden="true" />
            )}
            <CardTitle className="text-2xl font-semibold" role="status">
              {pending ? 'Your request was received' : 'Account created'}
            </CardTitle>
            <CardDescription className="text-base">
              {pending
                ? 'An administrator needs to approve your account first. You can sign in with the password you chose once it is approved.'
                : 'Your organization is ready. Sign in with the email address and password you just chose.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Button className="h-11" onClick={() => navigate('/login')}>Go to sign in</Button>
            <Button variant="ghost" className="h-11" onClick={() => navigate('/')}>Back to home</Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
      <Card className="w-full max-w-2xl">
        <CardHeader>
          {brand}
          <CardTitle className="text-2xl font-semibold">Create your account</CardTitle>
          <CardDescription>Set up your organization and start tracking tickets.</CardDescription>
        </CardHeader>
        <CardContent>
          {ssoMode ? (
            <SsoSignInForm initialEmail={form.email} onBack={() => setSsoMode(false)} />
          ) : (
            <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-5">
              <fieldset className="space-y-3" disabled={loading}>
                <legend className="text-sm font-medium">Plan</legend>
                {plansState === 'loading' && (
                  <div className="grid gap-3 sm:grid-cols-3" aria-busy="true" aria-label="Loading plans">
                    {[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-lg" />)}
                  </div>
                )}
                {plansState === 'error' && (
                  <p className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-3 text-sm text-muted-foreground">
                    We could not load the plans, so your organization will start on the free plan.
                    <Button type="button" variant="link" className="h-auto min-h-[44px] p-0" onClick={() => void reloadPlans()}>Try again</Button>
                  </p>
                )}
                {plansState === 'ready' && selfServePlans.length > 0 && (
                  <div role="radiogroup" aria-label="Plan" className="grid gap-3 sm:grid-cols-3">
                    {selfServePlans.map((p) => {
                      const selected = p.id === selectedPlan;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => setSelectedPlan(p.id)}
                          className={`min-h-[44px] rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            selected ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-accent'
                          }`}
                        >
                          <span className="flex items-center justify-between gap-2">
                            <span className="font-medium">{p.name}</span>
                            {selected && <CheckCircle2 className="h-4 w-4 text-primary" aria-hidden="true" />}
                          </span>
                          <span className="mt-1 block text-lg font-semibold tabular-nums">
                            {isFree(p) ? 'Free' : <>{formatMoney(Number(p.price_monthly), usd)}<span className="text-sm font-normal text-muted-foreground">/month</span></>}
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {p.max_users != null && p.max_users >= 0 ? `Up to ${p.max_users} users` : 'Unlimited users'}
                            {p.max_tickets_per_month != null && p.max_tickets_per_month >= 0 ? `, ${p.max_tickets_per_month.toLocaleString('en-US')} tickets a month` : ''}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {plansState === 'ready' && (askedForEnterprise || (suggestedPlan?.contact_sales && enterprisePlan)) && (
                  <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
                    Enterprise is arranged with us directly.{' '}
                    <a className="font-medium text-primary underline-offset-4 hover:underline" href={SALES_MAILTO}>Contact us</a>
                    {' '}or start on a plan above and move up later.
                  </p>
                )}
                {plansState === 'ready' && suggestedPlan && !suggestedPlan.contact_sales && suggestedPlan.id !== selectedPlan && (
                  <p className="text-sm text-muted-foreground">
                    For a team of this size we suggest {suggestedPlan.name}.{' '}
                    <Button type="button" variant="link" className="h-auto min-h-[44px] p-0" onClick={() => setSelectedPlan(suggestedPlan.id)}>
                      Switch to {suggestedPlan.name}
                    </Button>
                  </p>
                )}
                <p className="text-xs text-muted-foreground">Self-hosted installs include every feature and do not enforce plan limits. You can change plan later.</p>
              </fieldset>

              <Separator />

              <div className="grid gap-4 sm:grid-cols-2">
                {field('firstName', 'First name', { autoComplete: 'given-name' })}
                {field('lastName', 'Last name', { autoComplete: 'family-name' })}
              </div>
              {field('email', 'Work email', { type: 'email', autoComplete: 'email', maxLength: LIMITS.email })}
              {field('company', 'Organization', { autoComplete: 'organization' })}

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="signup-teamSize">Team size<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></Label>
                  <Select value={form.teamSize} onValueChange={(v) => update('teamSize', v)} disabled={loading}>
                    <SelectTrigger id="signup-teamSize" className="h-11" aria-required="true" aria-invalid={!!errors.teamSize} aria-describedby={errors.teamSize ? 'signup-teamSize-error' : undefined}>
                      <SelectValue placeholder="Choose team size" />
                    </SelectTrigger>
                    <SelectContent>
                      {TEAM_SIZES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {errors.teamSize && <p id="signup-teamSize-error" className="text-sm text-destructive">{errors.teamSize}</p>}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="signup-industry">Industry <span className="font-normal text-muted-foreground">(optional)</span></Label>
                  <Select value={form.industry} onValueChange={(v) => update('industry', v)} disabled={loading}>
                    <SelectTrigger id="signup-industry" className="h-11">
                      <SelectValue placeholder="Choose industry" />
                    </SelectTrigger>
                    <SelectContent>
                      {INDUSTRIES.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {field('password', 'Password', { type: 'password', autoComplete: 'new-password' })}

              <ul className="space-y-1 text-sm" aria-label="Password requirements">
                {passwordRules.map((rule) => {
                  const ok = rule.test(form.password);
                  return (
                    <li key={rule.id} className={`flex items-center gap-2 ${ok ? 'text-green-700 dark:text-green-400' : 'text-muted-foreground'}`}>
                      {ok ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <Circle className="h-4 w-4" aria-hidden="true" />}
                      {rule.label}
                      <span className="sr-only">{ok ? ' (met)' : ' (not met)'}</span>
                    </li>
                  );
                })}
              </ul>

              {field('confirmPassword', 'Confirm password', { type: 'password', autoComplete: 'new-password' })}

              <div className="space-y-1">
                <div className="flex items-start gap-3">
                  <Checkbox
                    id="signup-terms"
                    checked={acceptedTerms}
                    onCheckedChange={(checked) => {
                      setAcceptedTerms(checked === true);
                      setErrors((prev) => ({ ...prev, terms: undefined }));
                    }}
                    disabled={loading}
                    className="mt-1"
                    aria-invalid={!!errors.terms}
                    aria-describedby={errors.terms ? 'signup-terms-error' : undefined}
                  />
                  <Label htmlFor="signup-terms" className="text-sm font-normal leading-relaxed">
                    I agree to the{' '}
                    <Link to="/terms" className="text-primary underline" target="_blank">terms of service</Link>
                    {' '}and{' '}
                    <Link to="/privacy" className="text-primary underline" target="_blank">privacy policy</Link>.
                  </Label>
                </div>
                {errors.terms && <p id="signup-terms-error" className="text-sm text-destructive">{errors.terms}</p>}
              </div>

              {errors.form && (
                <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div className="space-y-1">
                    <p>{errors.form}</p>
                    {signupDisabled && (
                      <p className="text-foreground">
                        Already have an account or an invitation?{' '}
                        <Link to="/login" className="font-medium text-primary underline underline-offset-4">Sign in</Link>
                        {oidcEnabled && ' or use single sign-on below'}.
                      </p>
                    )}
                  </div>
                </div>
              )}

              <Button type="submit" className="h-11 w-full" disabled={loading}>
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {loading ? 'Creating account…' : 'Create account'}
              </Button>

              {(googleEnabled || oidcEnabled) && (
                <>
                  <div className="flex items-center gap-3" role="separator" aria-label="or">
                    <Separator className="flex-1" />
                    <span aria-hidden="true" className="text-xs text-muted-foreground">or sign in to an existing account</span>
                    <Separator className="flex-1" />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {googleEnabled && (
                      <Button type="button" variant="outline" className="h-11" disabled={loading} onClick={() => window.location.assign(googleSignInUrl())}>
                        <GoogleIcon className="mr-2 h-4 w-4" />
                        Continue with Google
                      </Button>
                    )}
                    {oidcEnabled && (
                      <Button type="button" variant="outline" className="h-11" disabled={loading} onClick={() => setSsoMode(true)}>
                        <KeyRound aria-hidden="true" className="mr-2 h-4 w-4" />
                        Sign in with SSO
                      </Button>
                    )}
                  </div>
                </>
              )}

              <p className="text-center text-sm text-muted-foreground">
                Already have an account?{' '}
                <Link to="/login" className="font-medium text-primary hover:underline">
                  Sign in
                </Link>
              </p>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
};

export default Signup;
