import React, { useState } from 'react';
import { Link } from 'react-router';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SUPPORT_EMAIL } from '@/components/pricing/pricingUtils';
import {
  DEPLOYMENT_LABELS,
  TEAM_SIZE_LABELS,
  interestService,
  type Deployment,
  type TeamSize,
} from '@/services/interestService';
import { getErrorMessage } from '@/lib/form-errors';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** "Tell us you're interested" form on the landing page. Posts to the public POST /api/interest. */
export const InterestForm: React.FC = () => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [teamSize, setTeamSize] = useState<TeamSize | ''>('');
  const [deployment, setDeployment] = useState<Deployment | ''>('');
  const [message, setMessage] = useState('');
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState(''); // honeypot
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const nameError = touched && !name.trim() ? 'Please tell us your name.' : null;
  const emailError = touched && !EMAIL_PATTERN.test(email.trim()) ? 'Please enter a valid e-mail address.' : null;
  const consentError = touched && !consent ? 'Please confirm so we know we may write to you.' : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setTouched(true);
    setError(null);
    if (!name.trim() || !EMAIL_PATTERN.test(email.trim()) || !consent) return;
    setBusy(true);
    try {
      await interestService.submit({
        name: name.trim(),
        email: email.trim(),
        company: company.trim() || undefined,
        roleTitle: roleTitle.trim() || undefined,
        teamSize: teamSize || undefined,
        deployment: deployment || undefined,
        message: message.trim() || undefined,
        source: 'landing',
        consent,
        website,
      });
      setDone(true);
    } catch (err) {
      setError(getErrorMessage(err, 'Something went wrong. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="mx-auto max-w-xl rounded-3xl border bg-card p-8 text-center md:p-12" role="status">
        <CheckCircle2 className="mx-auto h-10 w-10 text-primary" aria-hidden="true" />
        <h3 className="mt-4 text-2xl font-semibold tracking-tight">Thank you, you are on the list</h3>
        <p className="mt-3 text-muted-foreground">
          We will write to you at <span className="font-medium text-foreground">{email.trim()}</span> when there is news. If you would
          like to be removed at any time, write to{' '}
          <a className="font-medium text-primary underline-offset-4 hover:underline" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="relative mx-auto max-w-2xl space-y-5 rounded-3xl border bg-card p-6 md:p-10" aria-describedby="interest-note">
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="interest-name">Your name</Label>
          <Input id="interest-name" className="h-11" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)}
            aria-invalid={!!nameError} aria-describedby={nameError ? 'interest-name-error' : undefined} maxLength={120} />
          {nameError && <p id="interest-name-error" className="text-sm text-destructive">{nameError}</p>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="interest-email">Work e-mail</Label>
          <Input id="interest-email" type="email" inputMode="email" className="h-11" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
            aria-invalid={!!emailError} aria-describedby={emailError ? 'interest-email-error' : undefined} maxLength={254} />
          {emailError && <p id="interest-email-error" className="text-sm text-destructive">{emailError}</p>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="interest-company">Company or team <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Input id="interest-company" className="h-11" autoComplete="organization" value={company} onChange={(e) => setCompany(e.target.value)} maxLength={160} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="interest-role">Your role <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Input id="interest-role" className="h-11" autoComplete="organization-title" value={roleTitle} onChange={(e) => setRoleTitle(e.target.value)} maxLength={120} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="interest-team">Team size <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Select value={teamSize} onValueChange={(v) => setTeamSize(v as TeamSize)}>
            <SelectTrigger id="interest-team" className="h-11"><SelectValue placeholder="Choose one" /></SelectTrigger>
            <SelectContent>
              {(Object.keys(TEAM_SIZE_LABELS) as TeamSize[]).map((key) => (
                <SelectItem key={key} value={key}>{TEAM_SIZE_LABELS[key]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="interest-deployment">How would you run it? <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Select value={deployment} onValueChange={(v) => setDeployment(v as Deployment)}>
            <SelectTrigger id="interest-deployment" className="h-11"><SelectValue placeholder="Choose one" /></SelectTrigger>
            <SelectContent>
              {(Object.keys(DEPLOYMENT_LABELS) as Deployment[]).map((key) => (
                <SelectItem key={key} value={key}>{DEPLOYMENT_LABELS[key]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="interest-message">What would you use it for? <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <Textarea id="interest-message" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={2000}
          placeholder="For example: IT help desk for 40 people, replacing a tool that charges per agent." />
      </div>

      {/* Honeypot: hidden from people and from assistive technology. */}
      <div className="absolute -left-[9999px] h-0 w-0 overflow-hidden" aria-hidden="true">
        <label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></label>
      </div>

      <div className="space-y-2">
        <div className="flex items-start gap-3">
          <Checkbox id="interest-consent" checked={consent} onCheckedChange={(v) => setConsent(v === true)} className="mt-1 h-5 w-5"
            aria-invalid={!!consentError} />
          <Label htmlFor="interest-consent" className="min-h-[44px] cursor-pointer text-sm font-normal leading-relaxed text-muted-foreground">
            You may e-mail me about FlowTicket: releases, the hosted service and support. I can ask to be removed at any time.
          </Label>
        </div>
        {consentError && <p className="text-sm text-destructive">{consentError}</p>}
      </div>

      {error && <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

      <Button type="submit" className="h-12 w-full rounded-full text-base" disabled={busy}>
        {busy ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Sending</> : 'Keep me posted'}
      </Button>
      <p id="interest-note" className="text-center text-xs text-muted-foreground">
        We store your answers to follow up with you, and nothing else: no tracking, no sharing. See the{' '}
        <Link to="/privacy" className="underline underline-offset-4">privacy policy</Link>.
      </p>
    </form>
  );
};

export default InterestForm;
