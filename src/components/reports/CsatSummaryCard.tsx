import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Loader2, Smile } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { csatApi, type CsatSummary } from '@/services/ticketFeaturesService';
import { CSAT_ICONS, CSAT_TONE } from '@/components/tickets/CsatRatingInput';
import { cn } from '@/lib/utils';
import { getErrorMessage } from '@/lib/form-errors';

/** CSAT % tile for Reports: share of good ratings in the selected period, with the breakdown and recent comments. */
export const CsatSummaryCard: React.FC<{ days: number }> = ({ days }) => {
  const [summary, setSummary] = useState<CsatSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setSummary(await csatApi.summary(days));
    } catch (e) {
      setError(getErrorMessage(e, "Customer satisfaction couldn't be loaded."));
    }
  }, [days]);

  useEffect(() => {
    setSummary(null);
    void load();
  }, [load]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">Customer satisfaction (CSAT)</CardTitle>
        <Smile className="h-4 w-4 text-muted-foreground" aria-hidden={true} />
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <div className="flex items-center justify-between gap-3">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={load}>Try again</Button>
          </div>
        ) : !summary ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} /> Loading…
          </p>
        ) : summary.total === 0 ? (
          <>
            <div className="text-2xl font-semibold">Not available</div>
            <p className="text-xs text-muted-foreground">No customer has rated a ticket in this period yet.</p>
          </>
        ) : (
          <>
            <div className="text-2xl font-semibold">{summary.csatPercent}%</div>
            <p className="text-xs text-muted-foreground">
              Good ratings out of {summary.total} {summary.total === 1 ? 'response' : 'responses'}, last {summary.days} days
            </p>
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {(['good', 'neutral', 'bad'] as const).map((rating) => {
                const Icon = CSAT_ICONS[rating];
                return (
                  <li key={rating} className="flex items-center gap-1">
                    <Icon className={cn('h-4 w-4', CSAT_TONE[rating])} aria-hidden={true} />
                    <span className="font-medium">{summary[rating]}</span>
                    <span className="sr-only">{rating === 'neutral' ? 'okay' : rating} ratings</span>
                  </li>
                );
              })}
            </ul>
            {summary.recent.length > 0 && (
              <div className="space-y-1 border-t border-border pt-2">
                <p className="text-xs font-medium text-muted-foreground">Recent comments</p>
                <ul className="space-y-1">
                  {summary.recent.slice(0, 3).map((r) => (
                    <li key={`${r.ticketId}-${r.createdAt}`} className="text-sm">
                      <Link to={`/tickets/${r.ticketId}`} className="font-medium hover:underline">{r.ticketId}</Link>
                      <span className="text-muted-foreground">: {r.comment.length > 90 ? `${r.comment.slice(0, 89)}…` : r.comment}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default CsatSummaryCard;
