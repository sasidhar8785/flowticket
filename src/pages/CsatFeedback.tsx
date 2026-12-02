import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { getErrorMessage } from '@/lib/form-errors';
import { AuthPageShell } from '@/components/auth/AuthPageShell';
import { CsatRatingInput } from '@/components/tickets/CsatRatingInput';
import {
  CSAT_COMMENT_MAX,
  CSAT_LABELS,
  CsatLinkError,
  csatApi,
  type CsatRating,
  type CsatRequest,
} from '@/services/ticketFeaturesService';

const RATINGS: CsatRating[] = ['good', 'neutral', 'bad'];

/** Reads token (and the pre-selected rating) from the e-mail link, then removes them from the address bar. */
const readLink = (): { token: string; rating: CsatRating | null } => {
  const params = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const token = hash.get('token') || params.get('token') || '';
  const rating = (hash.get('rating') || params.get('rating') || '') as CsatRating;
  return { token, rating: RATINGS.includes(rating) ? rating : null };
};

type Phase =
  | { name: 'loading' }
  | { name: 'ready'; request: CsatRequest }
  | { name: 'error'; title: string; message: string }
  | { name: 'done'; rating: CsatRating; already?: boolean };

/**
 * Public CSAT page, opened from the "ticket resolved" e-mail (no login). The signed token in the link is the
 * credential. The rating in the link only pre-selects a button: nothing is recorded until the customer sends it,
 * so mail scanners that open links cannot cast votes.
 */
const CsatFeedback: React.FC = () => {
  const [phase, setPhase] = useState<Phase>({ name: 'loading' });
  const [token, setToken] = useState('');
  const [rating, setRating] = useState<CsatRating | null>(null);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Share your feedback | FlowTicket';
    const link = readLink();
    setToken(link.token);
    setRating(link.rating);
    if (window.location.search || window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
    if (!link.token) {
      setPhase({ name: 'error', title: 'This link is not valid', message: 'Open the link from the e-mail we sent you, or reply to that e-mail and we will help.' });
      return;
    }
    let cancelled = false;
    csatApi
      .getRequest(link.token)
      .then((request) => {
        if (cancelled) return;
        if (request.alreadyRated && request.rating) setPhase({ name: 'done', rating: request.rating, already: true });
        else if (!request.eligible) setPhase({ name: 'error', title: 'Not ready for feedback yet', message: 'This ticket has not been resolved yet. You will get another e-mail when it is.' });
        else setPhase({ name: 'ready', request });
      })
      .catch((e) => {
        if (cancelled) return;
        const expired = e instanceof CsatLinkError && e.code === 'LINK_EXPIRED';
        const invalid = e instanceof CsatLinkError && e.code === 'LINK_INVALID';
        setPhase({
          name: 'error',
          title: expired ? 'This link has expired' : invalid ? 'This link is not valid' : "We couldn't load this page",
          message: expired
            ? 'Feedback links stop working after a while. Reply to the e-mail if you would still like to tell us how we did.'
            : invalid
              ? 'Open the link from the e-mail we sent you, or reply to that e-mail and we will help.'
              : 'Check your connection and try again.',
        });
      });
    return () => { cancelled = true; };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rating) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await csatApi.submit(token, rating, comment.trim());
      setPhase({ name: 'done', rating });
    } catch (err) {
      if (err instanceof CsatLinkError && err.code === 'ALREADY_RATED') {
        setPhase({ name: 'done', rating: rating, already: true });
      } else {
        setSubmitError(getErrorMessage(err, 'We could not send your feedback. Please try again.'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (phase.name === 'loading') {
    return (
      <AuthPageShell title="Share your feedback">
        <p role="status" className="flex items-center justify-center gap-2 py-6 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden={true} /> Loading…
        </p>
      </AuthPageShell>
    );
  }

  if (phase.name === 'error') {
    return (
      <AuthPageShell title={phase.title}>
        <div role="alert" className="flex flex-col items-center gap-3 py-4 text-center">
          <AlertCircle className="h-8 w-8 text-muted-foreground" aria-hidden={true} />
          <p className="text-muted-foreground">{phase.message}</p>
        </div>
      </AuthPageShell>
    );
  }

  if (phase.name === 'done') {
    return (
      <AuthPageShell title={phase.already ? 'Feedback already received' : 'Thank you for your feedback'}>
        <div role="status" className="flex flex-col items-center gap-3 py-4 text-center">
          <CheckCircle2 className="h-8 w-8 text-primary" aria-hidden={true} />
          <p className="text-muted-foreground">
            {phase.already
              ? `We already have your rating (${CSAT_LABELS[phase.rating].toLowerCase()}) for this ticket.`
              : 'Your rating helps us improve our support. You can close this page.'}
          </p>
        </div>
      </AuthPageShell>
    );
  }

  const { request } = phase;
  return (
    <AuthPageShell title="How did we do?" description={`Your request: ${request.ticketTitle}`}>
      <form onSubmit={handleSubmit} className="space-y-5" noValidate>
        <CsatRatingInput value={rating} onChange={setRating} disabled={submitting} label="Rate your support experience" />

        <div className="space-y-2">
          <Label htmlFor="csat-feedback-comment">Anything you would like to add? (optional)</Label>
          <Textarea
            id="csat-feedback-comment"
            rows={4}
            maxLength={CSAT_COMMENT_MAX}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            disabled={submitting}
          />
          <p className="text-right text-xs text-muted-foreground">{comment.length}/{CSAT_COMMENT_MAX}</p>
        </div>

        {submitError && <p role="alert" className="text-sm text-destructive">{submitError}</p>}

        <Button type="submit" className="min-h-[44px] w-full" disabled={!rating || submitting}>
          {submitting ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />Sending…</>) : 'Send feedback'}
        </Button>
        {!rating && <p className="text-center text-xs text-muted-foreground">Choose a rating to continue.</p>}
      </form>
    </AuthPageShell>
  );
};

export default CsatFeedback;
