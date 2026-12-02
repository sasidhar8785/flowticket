import React, { useCallback, useEffect, useState } from 'react';
import { format } from 'date-fns';
import { Loader2, Smile } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from '@/components/common/appToast';
import { CsatRatingInput, CSAT_ICONS, CSAT_TONE } from '@/components/tickets/CsatRatingInput';
import { CSAT_COMMENT_MAX, CSAT_LABELS, csatApi, type CsatRating, type TicketCsat } from '@/services/ticketFeaturesService';
import { cn } from '@/lib/utils';
import { getErrorMessage } from '@/lib/form-errors';

interface CsatPanelProps {
  ticketId: string;
  /** Re-fetch when the ticket status changes (a ticket becomes ratable once it is resolved). */
  ticketStatus: string;
}

/**
 * Customer satisfaction on the ticket.
 *  - Agents and admins see the rating (or that none was given yet).
 *  - The requester can rate once the ticket is resolved, and change their rating later.
 * Hidden when there is nothing to show (ticket not resolved and no rating).
 */
export const CsatPanel: React.FC<CsatPanelProps> = ({ ticketId, ticketStatus }) => {
  const { user } = useAuth();
  const [state, setState] = useState<TicketCsat | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState<CsatRating | null>(null);
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setState(await csatApi.forTicket(ticketId));
    } catch (e) {
      setLoadError(getErrorMessage(e, "The rating couldn't be loaded."));
    }
  }, [ticketId]);

  useEffect(() => {
    void load();
  }, [load, ticketStatus, user?.id]);

  const startEditing = () => {
    setRating(state?.rating?.rating ?? null);
    setComment(state?.rating?.comment ?? '');
    setEditing(true);
  };

  const handleSubmit = async () => {
    if (!rating) return;
    setSaving(true);
    try {
      await csatApi.rateTicket(ticketId, rating, comment.trim());
      toast.success('Thank you for your feedback');
      setEditing(false);
      await load();
    } catch (e) {
      toast.error("Couldn't save your rating", e instanceof Error ? e.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  if (loadError) {
    return (
      <Card className="border-border">
        <CardContent className="flex items-center justify-between gap-3 p-4">
          <p role="alert" className="text-sm text-destructive">{loadError}</p>
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={load}>Try again</Button>
        </CardContent>
      </Card>
    );
  }
  if (!state) return null; // quiet while loading: this card is secondary information
  if (!state.rating && !state.canRate && !state.eligible) return null;

  const given = state.rating;
  const Icon = given ? CSAT_ICONS[given.rating] : null;
  const showForm = state.canRate && (editing || !given);

  return (
    <Card className="border-border">
      <CardHeader className="border-b border-border bg-muted/50">
        <CardTitle className="flex items-center gap-2 text-lg text-foreground">
          <Smile className="h-5 w-5 text-muted-foreground" aria-hidden={true} />
          {state.canRate ? 'How did we do?' : 'Customer satisfaction'}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 p-4">
        {showForm ? (
          <>
            <CsatRatingInput value={rating} onChange={setRating} disabled={saving} />
            <div className="space-y-2">
              <Label htmlFor="csat-comment">Comment (optional)</Label>
              <Textarea
                id="csat-comment"
                rows={3}
                maxLength={CSAT_COMMENT_MAX}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                disabled={saving}
                placeholder="Tell us what went well or what we could improve"
              />
            </div>
            <div className="flex justify-end gap-2">
              {given && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setEditing(false)} disabled={saving}>Cancel</Button>}
              <Button type="button" className="min-h-[44px]" onClick={handleSubmit} disabled={!rating || saving}>
                {saving ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />Sending…</>) : 'Send feedback'}
              </Button>
            </div>
          </>
        ) : given && Icon ? (
          <>
            <div className="flex items-center gap-2">
              <Icon className={cn('h-6 w-6', CSAT_TONE[given.rating])} aria-hidden={true} />
              <span className="text-base font-semibold">{CSAT_LABELS[given.rating]}</span>
            </div>
            {given.comment && <p className="whitespace-pre-wrap text-sm text-foreground">“{given.comment}”</p>}
            <p className="text-xs text-muted-foreground">
              {given.respondent ? `${given.respondent}, ` : ''}
              {format(new Date(given.updatedAt), 'MMM d, yyyy')}
              {given.channel === 'email_link' ? ' (from the e-mail link)' : ''}
            </p>
            {state.canRate && (
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={startEditing}>Change rating</Button>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No rating yet. The requester can rate this ticket from the resolved e-mail or in the app.</p>
        )}
      </CardContent>
    </Card>
  );
};

export default CsatPanel;
